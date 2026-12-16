import { relative, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { isErrnoException } from '@vercel/error-utils';
import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { isAPIError, UnsafeWritePathError } from '../../util/errors-ts';
import { escapeForTerminal } from '../../util/drives/escape-terminal';
import { resolveDownloadPath } from '../../util/drives/save-stream';
import type { JsonNextStep } from '../../util/json-output';
import { remoteText } from '../../util/output/remote-text';
import type { DrivesFlags } from '../../util/telemetry/commands/drives';
import {
  failure,
  isValidDriveName,
  nextStep,
  projectStep,
  reportError,
  usageError,
  type DriveProject,
} from './shared';

type DriveFsOperation =
  | 'stat'
  | 'list'
  | 'read'
  | 'export'
  | 'write'
  | 'import'
  | 'rm'
  | 'rename'
  | 'flush';

/** The largest file one write takes. */
export const MAX_DRIVE_WRITE_BYTES = 3.5 * 1024 * 1024;

/**
 * A path in a drive, made absolute, without a trailing slash. The root is
 * `/`. Returns `undefined` for a path the API can't take.
 */
function normalizeDrivePath(input: string): string | undefined {
  if (!input || remoteText(input) !== input || input.includes('\\')) {
    return undefined;
  }
  const segments = input.split('/').filter(Boolean);
  if (segments.some(segment => segment === '.' || segment === '..')) {
    return undefined;
  }
  return `/${segments.join('/')}`;
}

export function validateDriveArguments(
  client: Client,
  args: string[],
  { pathRequired }: { pathRequired: boolean }
): { drive: string; path: string } | number {
  const [drive, path] = args;
  if (
    args.length < (pathRequired ? 2 : 1) ||
    args.length > 2 ||
    drive === undefined
  ) {
    return usageError(
      client,
      pathRequired
        ? 'Specify the drive name and the path of a file in it.'
        : 'Specify the drive name and, optionally, a path in it.'
    );
  }
  if (!isValidDriveName(drive)) {
    return usageError(
      client,
      'The drive name must have 1 to 64 letters, digits, underscores, or hyphens.'
    );
  }
  const normalized = path === undefined ? '/' : normalizeDrivePath(path);
  if (normalized === undefined) {
    return usageError(
      client,
      'The path must be a path in the drive, such as /data/report.csv, without . or .. segments or control characters.'
    );
  }
  return { drive, path: normalized };
}

export function isSnapshotId(value: string) {
  return /^drive_snap_[A-Za-z0-9]{28}$/.test(value);
}

export function validateSnapshot(
  client: Client,
  option: string,
  value: string | undefined
): string | undefined | number {
  if (value === undefined) return undefined;
  if (!isSnapshotId(value)) {
    return usageError(
      client,
      `${option} must be a drive snapshot ID, such as drive_snap_HKlJGbQeM5mivwf8QcJU8Ab6JalY.`
    );
  }
  return value;
}

export function driveFsPath(
  project: DriveProject,
  drive: string,
  operation: DriveFsOperation,
  query: Record<string, string | undefined>
) {
  const params = new URLSearchParams({ projectId: project.project.id });
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, value);
  }
  return `/v1/drives/${encodeURIComponent(drive)}/fs/${operation}?${params}`;
}

interface DriveFsErrorContext {
  action: string;
  drive: string;
  path?: string;
  project: DriveProject;
  snapshot?: string;
  since?: string;
  data?: Record<string, unknown>;
  /** Next steps for a drive that isn't ready yet. */
  next?: JsonNextStep[];
}

/**
 * Reports a failed request to the Drives file API. Its errors carry a code,
 * such as `ENOENT` for a missing path; others fall back to the drive errors.
 */
export function reportFsError(
  client: Client,
  error: unknown,
  {
    action,
    drive,
    path = '/',
    project,
    snapshot,
    since,
    data,
    next = [],
  }: DriveFsErrorContext
) {
  const code = isAPIError(error) ? error.code : undefined;
  const where =
    action === 'flush' ? `drive ${drive}` : `${path} in drive ${drive}`;
  const status = isAPIError(error) ? error.status : undefined;
  const serverMessage =
    isAPIError(error) && status !== undefined && status < 500
      ? error.serverMessage
      : undefined;
  const base = { ...(status !== undefined && { httpStatus: status }), ...data };
  // The API's message names the cause where the code alone doesn't.
  const explained = {
    ...base,
    ...(serverMessage && { remoteMessage: remoteText(serverMessage) }),
  };
  switch (code) {
    case 'ENOENT':
      return failure(
        client,
        AGENT_REASON.NOT_FOUND,
        `Couldn't find ${where}.`,
        1,
        base,
        [
          projectStep(
            client,
            project,
            [
              'files',
              'list',
              drive,
              parentOf(path),
              ...(snapshot ? ['--snapshot', snapshot] : []),
            ],
            'List the directory'
          ),
        ]
      );
    case 'EISDIR':
      return failure(
        client,
        AGENT_REASON.INVALID_ARGUMENTS,
        `Can't ${action} ${where}. It's a directory.`,
        1,
        base,
        [
          fileStep(
            client,
            project,
            ['export', drive, path, '--output', '<FILE>'],
            snapshot
              ? 'Download the directory as it is now, from a new snapshot, as a tar archive'
              : 'Download the directory as a tar archive'
          ),
        ]
      );
    case 'ENOTDIR':
      return failure(
        client,
        AGENT_REASON.INVALID_ARGUMENTS,
        `Can't ${action} ${where}. Part of the path is a file, not a directory.`,
        1,
        base
      );
    case 'ENOTSUP':
      return failure(
        client,
        AGENT_REASON.INVALID_REQUEST,
        action === 'export'
          ? `Can't export ${where}. The Vercel API doesn't support this export.`
          : snapshot
            ? `Can't ${action} ${where}. The Vercel API doesn't support this request.`
            : `Can't ${action} ${where}. Live reads aren't available for this drive yet. Pass a drive snapshot with --snapshot.`,
        1,
        explained,
        snapshot || action === 'export'
          ? []
          : [
              fileStep(
                client,
                project,
                ['export', drive, '--output', '<FILE>'],
                'Download the whole drive as a tar archive. The export prints a snapshot ID to pass as --snapshot'
              ),
            ]
      );
    case 'not_found':
      if (action === 'export') {
        return failure(
          client,
          AGENT_REASON.NOT_FOUND,
          `Couldn't find drive ${drive}, or export isn't enabled for this team.`,
          1,
          explained,
          [projectStep(client, project, ['list'], 'List drives')]
        );
      }
      if (!snapshot) break;
      return failure(
        client,
        AGENT_REASON.NOT_FOUND,
        `Couldn't find drive ${drive} or its snapshot ${snapshot}.`,
        1,
        base,
        [projectStep(client, project, ['list'], 'List drives')]
      );
  }
  if (code === 'forbidden' && status === 403) {
    // Drive files are in private beta; the API says how to get access.
    return failure(
      client,
      AGENT_REASON.PERMISSION_DENIED,
      `Can't ${action} ${where}. The Vercel API denied access to drive files for this team.`,
      1,
      explained
    );
  }
  if (code === 'snapshot_deleted' && since) {
    return failure(
      client,
      AGENT_REASON.NOT_FOUND,
      `Can't export the changes since snapshot ${since}. It has expired or was deleted. Export again without --since-snapshot and replace your copy with that archive.`,
      1,
      base,
      [
        fileStep(
          client,
          project,
          [
            'export',
            drive,
            ...(path === '/' ? [] : [path]),
            '--output',
            '<FILE>',
          ],
          'Export everything again'
        ),
      ]
    );
  }
  if (status === 503 || code === 'not_ready' || code === 'drive_busy') {
    const retryAfter =
      isAPIError(error) && typeof error.retryAfterMs === 'number'
        ? Math.ceil(error.retryAfterMs / 1000)
        : undefined;
    return failure(
      client,
      AGENT_REASON.API_ERROR,
      `Couldn't ${action} ${where}. The drive isn't ready. Try again in ${
        retryAfter
          ? `${retryAfter} second${retryAfter === 1 ? '' : 's'}`
          : 'a few seconds'
      }.`,
      1,
      { ...base, ...(retryAfter && { retryAfter }) },
      next
    );
  }
  return reportError(
    client,
    error,
    { action, name: drive, projectTarget: project.target },
    data
  );
}

/**
 * A next step with a `<FILE>` placeholder, shown bare like `env pull` shows
 * it, so it reads as something to replace rather than a literal name.
 */
export function fileStep(
  client: Client,
  project: DriveProject,
  args: string[],
  when: string
) {
  const step = projectStep(client, project, args, when);
  return { ...step, command: step.command.replace("'<FILE>'", '<FILE>') };
}

export function parentOf(path: string) {
  const index = path.lastIndexOf('/');
  return index <= 0 ? '/' : path.slice(0, index);
}

const SAVE_FAILURE_CAUSES: Record<string, string> = {
  EACCES: 'Permission denied.',
  EPERM: 'Permission denied.',
  ENOENT: "The directory doesn't exist.",
  ENOTDIR: 'Part of the path is a file, not a directory.',
  EISDIR: "It's a directory.",
  ENOSPC: 'The disk is full.',
  ENAMETOOLONG: 'The file name is too long.',
  EROFS: 'The file system is read-only.',
};

/**
 * Reports a local file that couldn't be written. An error without a known
 * cause is reported with its code.
 */
export function reportSaveError(
  client: Client,
  error: unknown,
  {
    displayPath,
    retry,
    project,
  }: { displayPath: string; retry: string[]; project?: DriveProject }
) {
  if (error instanceof UnsafeWritePathError) {
    return failure(client, AGENT_REASON.UNSAFE_WRITE_PATH, error.message, 1);
  }
  const errno = isErrnoException(error) ? error : undefined;
  if (errno?.code === 'EEXIST') {
    return fileExists(client, displayPath, retry, project);
  }
  if (errno?.code && Object.hasOwn(SAVE_FAILURE_CAUSES, errno.code)) {
    return failure(
      client,
      AGENT_REASON.WRITE_FAILED,
      `Failed to save to ${displayPath}. ${SAVE_FAILURE_CAUSES[errno.code]}`,
      1
    );
  }
  output.debug(`Save failed: ${error}`);
  return failure(
    client,
    AGENT_REASON.WRITE_FAILED,
    `Failed to save to ${displayPath}${errno?.code ? ` (${errno.code})` : ''}.`,
    1
  );
}

function fileExists(
  client: Client,
  displayPath: string,
  retry: string[],
  project?: DriveProject
) {
  const args = [
    ...retry,
    '--output',
    resolve(client.cwd, displayPath),
    '--force',
  ];
  return failure(
    client,
    AGENT_REASON.CONFLICT,
    `Can't save to ${displayPath}. The file already exists.`,
    1,
    undefined,
    [
      project
        ? projectStep(client, project, args, 'Replace it')
        : nextStep(client, args, 'Replace it'),
    ]
  );
}

/**
 * Fails for an existing file without `--force`. It runs once the project is
 * resolved, so the step names the project, which a `--cwd` link doesn't carry.
 */
export function reportExistingFile(
  client: Client,
  flags: DrivesFlags,
  destination: DownloadDestination,
  { retry, project }: { retry: string[]; project: DriveProject }
): number | undefined {
  if (destination.type !== 'file' || !destination.replaces || flags['--force'])
    return undefined;
  const displayPath =
    relative(client.cwd, destination.path) || destination.path;
  return fileExists(client, displayPath, retry, project);
}

type DownloadDestination =
  | { type: 'stdout'; raw: boolean }
  | { type: 'file'; path: string; replaces: boolean };

/**
 * Checks `--output` before any request. Bytes go to stdout by default, escaped
 * on a terminal unless `--output -` asks for them raw. A directory gets a
 * file named `name`. An existing file needs `--force`, which
 * `reportExistingFile` checks.
 */
export async function validateOutput(
  client: Client,
  flags: DrivesFlags,
  {
    name,
    archive = false,
    retry,
  }: { name: string; archive?: boolean; retry: string[] }
): Promise<DownloadDestination | number> {
  const value = flags['--output'];
  if (value === '') {
    return usageError(
      client,
      '--output must be a file or directory path, or - for stdout.'
    );
  }
  if (value === undefined || value === '-') {
    if (client.jsonMode) {
      return usageError(
        client,
        "Can't write the file to stdout with --json. Pass --output <PATH>."
      );
    }
    if (flags['--force']) {
      return usageError(client, '--force only applies with --output <PATH>.');
    }
    if (archive && value === undefined && client.stdout.isTTY) {
      return usageError(
        client,
        "Can't write a tar archive to a terminal. Pass --output <PATH>, or --output - to write it anyway."
      );
    }
    return { type: 'stdout', raw: value === '-' || !client.stdout.isTTY };
  }
  const requested = resolve(client.cwd, value);
  let destination: { path: string; exists: boolean };
  try {
    destination = await resolveDownloadPath(requested, name, client.cwd);
  } catch (error) {
    const displayPath = relative(client.cwd, requested) || requested;
    return reportSaveError(client, error, { displayPath, retry });
  }
  return { type: 'file', path: destination.path, replaces: destination.exists };
}

export function responseStream(response: Response): Readable {
  return response.body
    ? Readable.fromWeb(response.body as NodeReadableStream)
    : Readable.from([]);
}

/**
 * Writes bytes to stdout, escaped unless `raw`. Returns `false` when the
 * reader closed the pipe before the end, as `head` does.
 */
export async function writeToStdout(
  client: Client,
  stream: Readable,
  raw: boolean
): Promise<boolean> {
  // The process guard (epipebomb) exits 0 on EPIPE before the pipeline sees
  // it, so an export could look complete. Its listener waits until the end,
  // including the bytes stdout still buffers when the pipeline resolves.
  const listeners = client.stdout.rawListeners('error') as ((
    error: Error
  ) => void)[];
  client.stdout.removeAllListeners('error');
  // A write's own callback reports its error. Without a listener, the error
  // event that follows would crash the CLI once the pipeline is done.
  const ignore = () => {};
  client.stdout.on('error', ignore);
  try {
    if (raw) await pipeline(stream, client.stdout, { end: false });
    else
      await pipeline(stream, escapeForTerminal(), client.stdout, {
        end: false,
      });
    await new Promise<void>((resolve, reject) =>
      client.stdout.write('', error => (error ? reject(error) : resolve()))
    );
    return true;
  } catch (error) {
    if (isErrnoException(error) && error.code === 'EPIPE') return false;
    throw error;
  } finally {
    client.stdout.off('error', ignore);
    for (const listener of listeners) client.stdout.on('error', listener);
  }
}
