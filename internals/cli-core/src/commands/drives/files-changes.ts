import type { Readable } from 'node:stream';
import type { DriveFsStat } from '../../util/drives/fs-stat';
import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { isAPIError } from '../../util/errors-ts';
import {
  writeJsonResult,
  type JsonNextStep,
  type JsonWarning,
} from '../../util/json-output';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import { warnRetryAfterWait } from '../../util/rate-limit-retry';
import sleep from '../../util/sleep';
import type { DrivesFlags } from '../../util/telemetry/commands/drives';
import { driveFsPath, parentOf, reportFsError } from './files-shared';
import {
  describeError,
  failure,
  projectStep,
  usageError,
  type DriveProject,
} from './shared';

/** The longest `Retry-After` a change waits out before failing. */
const MAX_RATE_LIMIT_WAIT_MS = 20_000;
const MAX_RATE_LIMIT_RETRIES = 3;
/** The first wait for a 429 without a usable `Retry-After`, doubled each time. */
const RATE_LIMIT_BACKOFF_MS = 1_000;

export interface ChangeOptions {
  ifRevision?: string;
  flush: boolean;
}

export function validateChangeOptions(
  client: Client,
  flags: DrivesFlags
): ChangeOptions | number {
  const ifRevision = flags['--if-revision'];
  if (ifRevision !== undefined && !/^[\x21-\x7e]{1,256}$/.test(ifRevision)) {
    return usageError(
      client,
      '--if-revision must be a revision printed by an earlier flush of the drive.'
    );
  }
  return { ifRevision, flush: !flags['--no-flush'] };
}

/**
 * Sends a change to the drive's files. A change may have been made before a
 * 5xx or a dropped connection, so it's sent once; only a 429, which the API
 * returns before it changes anything, is sent again, unless `resend` is
 * false. A body that is a function is called for each attempt, for a stream
 * that can only be read once.
 */
export async function sendChange<T = unknown>(
  client: Client,
  project: DriveProject,
  drive: string,
  operation: 'write' | 'rm' | 'rename' | 'import',
  {
    query = {},
    body,
    headers,
    resend = true,
  }: {
    query?: Record<string, string | undefined>;
    body:
      | Buffer
      | Record<string, string | boolean | undefined>
      | (() => Readable);
    headers?: Record<string, string>;
    resend?: boolean;
  }
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const sent = typeof body === 'function' ? body() : body;
    try {
      return await client.fetch<T>(
        driveFsPath(project, drive, operation, query),
        {
          method: 'POST',
          body: sent,
          headers,
          accountId: project.org.id,
          redactUrl: true,
          retry: { retries: 0 },
        }
      );
    } catch (error) {
      if (
        !resend ||
        client.noRetry ||
        attempt >= MAX_RATE_LIMIT_RETRIES ||
        !isAPIError(error) ||
        error.status !== 429 ||
        typeof error.retryAfterMs !== 'number' ||
        error.retryAfterMs > MAX_RATE_LIMIT_WAIT_MS
      ) {
        throw error;
      }
      // A missing or malformed Retry-After reads as 0, as the API sends for
      // DynamoDB throttling, so the change isn't sent again at once.
      const waitMs =
        error.retryAfterMs ||
        Math.min(RATE_LIMIT_BACKOFF_MS * 2 ** attempt, MAX_RATE_LIMIT_WAIT_MS);
      warnRetryAfterWait({
        status: 429,
        waitMs,
        retryAfterMs: error.retryAfterMs,
        attempt: attempt + 1,
        maxRetries: MAX_RATE_LIMIT_RETRIES,
      });
      await sleep(waitMs);
    }
  }
}

/**
 * Commits the drive's pending changes and returns its revision, `null` for a
 * drive that was never flushed. Flushing again is harmless, so it's retried.
 */
export async function flushDrive(
  client: Client,
  project: DriveProject,
  drive: string
): Promise<string | null> {
  const { revision } = await client.fetch<{ revision?: unknown }>(
    driveFsPath(project, drive, 'flush', {}),
    { method: 'POST', accountId: project.org.id, redactUrl: true }
  );
  return typeof revision === 'string' ? revision : null;
}

export interface DestinationCheck {
  /** `null` when live reads aren't available, so nothing was checked. */
  replaced: boolean | null;
  warnings: JsonWarning[];
}

/**
 * Looks for a file at the path a change writes to, with the same request as
 * `files inspect`, and refuses to replace one without `--force`. It's best
 * effort: another writer can create a file between this check and the change,
 * and live reads can lag the drive by up to about a minute, so it can miss a
 * file written in the last minute or refuse one deleted in it. A drive
 * without live reads can't be checked, so the change goes ahead with a
 * warning.
 */
export async function checkDestination(
  client: Client,
  project: DriveProject,
  {
    action,
    drive,
    path,
    force,
    retry,
    allowDirectory,
  }: {
    action: string;
    drive: string;
    path: string;
    force: boolean;
    retry: string[];
    /** A rename can replace a directory; a file upload can't. */
    allowDirectory: boolean;
  }
): Promise<DestinationCheck | number> {
  output.spinner('Checking the drive');
  let stat: DriveFsStat;
  try {
    ({ stat } = await client.fetch<{ stat: DriveFsStat }>(
      driveFsPath(project, drive, 'stat', { path }),
      { accountId: project.org.id, redactUrl: true }
    ));
  } catch (error) {
    output.stopSpinner();
    const code = isAPIError(error) ? error.code : undefined;
    if (code === 'ENOENT') return { replaced: false, warnings: [] };
    if (code === 'ENOTSUP') {
      const warning = {
        reason: 'replace_unchecked',
        message: `Couldn't check for a file at ${path}, since live reads aren't available for drive ${drive} yet. A file there will be replaced.`,
      };
      if (!client.jsonMode) output.warning(warning.message);
      return { replaced: null, warnings: [warning] };
    }
    return reportFsError(client, error, { action, drive, path, project });
  }
  output.stopSpinner();
  if (!allowDirectory && stat?.type === 'dir') {
    return failure(
      client,
      AGENT_REASON.INVALID_ARGUMENTS,
      `Can't ${action} ${path} in drive ${drive}. It's a directory.`,
      1
    );
  }
  if (!force) {
    return failure(
      client,
      AGENT_REASON.CONFLICT,
      `Can't ${action} ${path} in drive ${drive}. A file or directory already exists there.`,
      1,
      undefined,
      [projectStep(client, project, [...retry, '--force'], 'Replace it')]
    );
  }
  return { replaced: true, warnings: [] };
}

interface ChangeErrorContext {
  action: string;
  drive: string;
  path?: string;
  /** The destination of a rename. */
  to?: string;
  project: DriveProject;
  data?: Record<string, unknown>;
  options?: ChangeOptions;
  /** Next steps for a drive that's busy or not ready yet. */
  next?: JsonNextStep[];
}

export function changeFlags({ ifRevision, flush }: ChangeOptions) {
  return [
    ...(ifRevision === undefined ? [] : ['--if-revision', ifRevision]),
    ...(flush ? [] : ['--no-flush']),
  ];
}

export function flushStep(
  client: Client,
  project: DriveProject,
  drive: string
) {
  return projectStep(
    client,
    project,
    ['files', 'flush', drive],
    'Flush the drive'
  );
}

/**
 * Reports a failed change to the drive's files, or a failed flush. The API's
 * message names the cause where the code alone doesn't, so it's shown too.
 */
export function reportChangeError(
  client: Client,
  error: unknown,
  {
    action,
    drive,
    path,
    to,
    project,
    data,
    options,
    next = [],
  }: ChangeErrorContext
) {
  const apiError = isAPIError(error) ? error : undefined;
  const code = apiError?.code;
  const status = apiError?.status;
  const where = path
    ? `${path}${to ? ` to ${to}` : ''} in drive ${drive}`
    : `drive ${drive}`;
  const base = { ...(status !== undefined && { httpStatus: status }), ...data };
  const explained = {
    ...base,
    ...(apiError &&
      status !== undefined &&
      status < 500 &&
      apiError.serverMessage && {
        remoteMessage: remoteText(apiError.serverMessage),
      }),
  };
  const fail = (
    reason: (typeof AGENT_REASON)[keyof typeof AGENT_REASON],
    cause: string,
    next: JsonNextStep[] = [],
    exitData: Record<string, unknown> = explained
  ) =>
    failure(
      client,
      reason,
      `Can't ${action} ${where}. ${cause}`,
      1,
      exitData,
      next
    );

  switch (code) {
    case 'ENOENT':
      if (!path) break;
      return failure(
        client,
        AGENT_REASON.NOT_FOUND,
        `Couldn't find ${path} in drive ${drive}.`,
        1,
        base,
        [
          projectStep(
            client,
            project,
            ['files', 'list', drive, parentOf(path)],
            'List the directory'
          ),
        ]
      );
    case 'EISDIR':
      return fail(
        AGENT_REASON.INVALID_ARGUMENTS,
        to ? 'The destination is a directory.' : "It's a directory."
      );
    case 'ENOTDIR':
      return fail(
        AGENT_REASON.INVALID_ARGUMENTS,
        'Part of the path is a file, not a directory.'
      );
    case 'EEXIST':
      return fail(AGENT_REASON.CONFLICT, 'The destination already exists.');
    case 'ENOTEMPTY':
      return fail(
        AGENT_REASON.CONFLICT,
        to
          ? "The destination is a directory that isn't empty."
          : "It's a directory that isn't empty.",
        action === 'delete' && path && options
          ? [
              projectStep(
                client,
                project,
                [
                  'files',
                  'delete',
                  drive,
                  path,
                  '--recursive',
                  ...changeFlags(options),
                ],
                'Delete it with everything in it'
              ),
            ]
          : []
      );
    case 'ENOSPC':
      return fail(AGENT_REASON.CONFLICT, 'The drive is full.');
    case 'EACCES':
      return fail(
        AGENT_REASON.PERMISSION_DENIED,
        "The file's permissions don't allow it."
      );
    case 'EROFS':
      return fail(AGENT_REASON.INVALID_REQUEST, 'The drive is read-only.');
    case 'ENOTSUP':
      return fail(
        AGENT_REASON.INVALID_REQUEST,
        "The Vercel API doesn't support this change."
      );
    case 'EFBIG':
      return fail(
        AGENT_REASON.INVALID_ARGUMENTS,
        'The file is larger than 3.5 MiB, the most one upload takes.'
      );
    case 'revision_conflict': {
      const pending = apiError?.pending === true;
      return fail(
        AGENT_REASON.CONFLICT,
        pending
          ? "The drive has changes that aren't flushed. Flush it, then pass its revision as --if-revision."
          : 'The drive is no longer at the revision passed as --if-revision.',
        pending ? [flushStep(client, project, drive)] : [],
        { ...explained, pending }
      );
    }
    case 'drive_busy':
      return fail(
        AGENT_REASON.CONFLICT,
        'Another change to the drive is running, or a sandbox has it attached as read-write. Try again once it finishes.',
        next
      );
  }
  // A dropped connection or a 5xx may come after the change was made.
  if (
    action !== 'flush' &&
    code !== 'not_ready' &&
    (status === undefined ? apiError === undefined : status >= 500)
  ) {
    return failure(
      client,
      AGENT_REASON.UNKNOWN_OUTCOME,
      `Can't confirm whether the request to ${action} ${where} finished. Check the drive before you send it again.`,
      1,
      { ...base, remote: 'unknown' },
      path
        ? [
            projectStep(
              client,
              project,
              ['files', 'inspect', drive, to ?? path],
              'Check the drive before you send it again'
            ),
          ]
        : []
    );
  }
  // A flush that failed for a moment can be sent again as is.
  if (
    next.length &&
    code !== 'not_ready' &&
    status !== 503 &&
    (status === undefined
      ? apiError === undefined
      : status >= 500 || status === 429)
  ) {
    const described = describeError(error, {
      action,
      name: drive,
      projectTarget: project.target,
    });
    return failure(
      client,
      described.reason,
      described.message,
      1,
      { ...described.data, ...data },
      next
    );
  }
  return reportFsError(client, error, {
    action,
    drive,
    path,
    project,
    data,
    next,
  });
}

export interface ChangeReceipt {
  drive: string;
  /** The JSON result's `outcome` and the receipt's label: `uploaded`. */
  outcome: string;
  /** The path the receipt names. */
  target: string;
  rows: Array<[string, string]>;
  /** The JSON result, before `flushed`, `revision`, and `outcome`. */
  result: Record<string, unknown>;
}

/**
 * Flushes the drive after a change, unless `--no-flush` leaves it pending,
 * and prints the receipt with the drive's revision.
 */
export async function finishChange(
  client: Client,
  project: DriveProject,
  options: ChangeOptions,
  receipt: ChangeReceipt
): Promise<number> {
  let revision: string | null = null;
  if (options.flush) {
    output.spinner('Flushing drive');
    try {
      revision = await flushDrive(client, project, receipt.drive);
    } catch (error) {
      output.stopSpinner();
      const flushed = flushOutcome(error);
      if (!client.jsonMode) {
        printReceipt(receipt, null, flushed === false ? 'pending' : 'unknown');
      }
      return reportChangeError(client, error, {
        action: 'flush',
        drive: receipt.drive,
        project,
        data: { outcome: receipt.outcome, flushed },
        next: [flushStep(client, project, receipt.drive)],
      });
    }
  }
  return writeChangeReceipt(client, project, options.flush, receipt, revision);
}

/** Prints the receipt of a change, flushed or left pending. */
export function writeChangeReceipt(
  client: Client,
  project: DriveProject,
  flushed: boolean,
  receipt: ChangeReceipt,
  revision: string | null
): number {
  output.stopSpinner();
  const next = flushed ? [] : [flushStep(client, project, receipt.drive)];
  if (client.jsonMode) {
    return writeJsonResult(client, {
      ...receipt.result,
      flushed,
      revision,
      outcome: receipt.outcome,
      ...(next.length && { next }),
    });
  }
  printReceipt(receipt, revision, flushed ? 'flushed' : 'pending');
  for (const step of next) {
    output.print(`\n  ${step.when}:\n    ${remoteText(step.command)}\n`);
  }
  // The revision is the answer for a script; on a terminal the receipt shows it.
  if (revision && (!client.stdout.isTTY || client.nonInteractive)) {
    client.stdout.write(`${revision}\n`);
  }
  return 0;
}

/** A flush that failed with a 5xx or a dropped connection may have committed. */
function flushOutcome(error: unknown): false | 'unknown' {
  const status = isAPIError(error) ? error.status : undefined;
  return status === undefined || status >= 500 ? 'unknown' : false;
}

function printReceipt(
  receipt: ChangeReceipt,
  revision: string | null,
  flush: 'flushed' | 'pending' | 'unknown'
) {
  const label = receipt.outcome[0].toUpperCase() + receipt.outcome.slice(1);
  printAlignedLabel(label, receipt.target, { gutter: '✓' });
  printAlignedLabel('Drive', receipt.drive);
  for (const [name, value] of receipt.rows) printAlignedLabel(name, value);
  if (flush === 'pending') {
    printAlignedLabel('Pending', 'until the drive is flushed');
  } else if (flush === 'unknown') {
    printAlignedLabel('Flushed', "can't confirm, check the drive's revision");
  } else if (revision) {
    printAlignedLabel('Revision', remoteText(revision));
  }
}
