import type { DriveFsStat } from '../../util/drives/fs-stat';
import type Client from '../../util/client';
import output from '../../output-manager';
import {
  decodeDriveFilesListCursor,
  encodeDriveFilesListCursor,
} from '../../util/drives/files-list-cursor';
import { formatDriveFileList } from '../../util/drives/format-files';
import { writeJsonResult, type JsonWarning } from '../../util/json-output';
import { printNextPageCommand } from '../../util/pagination';
import { remoteText } from '../../util/output/remote-text';
import { filesListSubcommand } from './command';
import {
  driveFsPath,
  reportFsError,
  validateDriveArguments,
  validateSnapshot,
} from './files-shared';
import { nextStep, parse, resolveProject, usageError } from './shared';

const DEFAULT_LIMIT = 1000;
const MAX_LIMIT = 10_000;
// The Drives API rejects a larger page.
const MAX_PAGE = 1000;

export default async function filesList(client: Client, argv: string[]) {
  const { args, flags, telemetry } = parse(
    client,
    argv,
    filesListSubcommand.options
  );
  telemetry.trackCliArgumentDrive(args[0]);
  telemetry.trackCliArgumentPath(args[1]);
  const target = validateDriveArguments(client, args, { pathRequired: false });
  if (typeof target === 'number') return target;
  const requestedLimit = flags['--limit'] ?? DEFAULT_LIMIT;
  if (!Number.isSafeInteger(requestedLimit) || requestedLimit < 1) {
    return usageError(client, '--limit must be a positive integer.');
  }
  const requestedSnapshot = validateSnapshot(
    client,
    '--snapshot',
    flags['--snapshot']
  );
  if (typeof requestedSnapshot === 'number') return requestedSnapshot;
  const cursor =
    flags['--next'] === undefined
      ? undefined
      : decodeDriveFilesListCursor(flags['--next']);
  if (flags['--next'] !== undefined && !cursor) {
    return usageError(
      client,
      'Use --next with a cursor from drives files list.'
    );
  }
  const recursive = flags['--recursive'] ?? cursor?.recursive ?? false;
  const snapshot = requestedSnapshot ?? cursor?.snapshot ?? undefined;
  if (
    cursor &&
    (cursor.drive !== target.drive ||
      cursor.path !== target.path ||
      cursor.recursive !== recursive ||
      (cursor.snapshot ?? undefined) !== snapshot)
  ) {
    return usageError(
      client,
      'Keep the same drive, path, --recursive, and --snapshot with --next.'
    );
  }
  const limit = Math.min(requestedLimit, MAX_LIMIT);
  const warnings: JsonWarning[] =
    requestedLimit > limit
      ? [
          {
            reason: 'limit_clamped',
            message: `The maximum limit is ${MAX_LIMIT}. Using --limit ${MAX_LIMIT}.`,
          },
        ]
      : [];
  if (!client.jsonMode) {
    for (const warning of warnings) output.warning(warning.message);
  }
  const project = await resolveProject(
    client,
    flags['--project'] ?? cursor?.projectId
  );
  if (typeof project === 'number') return project;
  if (
    cursor &&
    (project.project.id !== cursor.projectId ||
      project.org.id !== cursor.teamId)
  ) {
    return usageError(client, 'Keep the same project and scope with --next.');
  }

  const encode = (apiCursor: string | undefined) =>
    apiCursor
      ? encodeDriveFilesListCursor({
          cursor: apiCursor,
          projectId: project.project.id,
          teamId: project.org.id,
          drive: target.drive,
          path: target.path,
          recursive,
          snapshot: snapshot ?? null,
        })
      : null;
  const printNext = (next: string) => {
    const step = nextStep(
      client,
      [
        'files',
        'list',
        target.drive,
        target.path,
        ...(flags['--limit'] === undefined ? [] : ['--limit', String(limit)]),
        '--next',
        next,
      ],
      'Next page',
      { copyProject: false }
    );
    output.print('\n');
    printNextPageCommand(remoteText(step.command), step.when);
  };

  output.spinner('Fetching files');
  const entries: DriveFsStat[] = [];
  let apiCursor = cursor?.cursor;
  do {
    let page: { entries: DriveFsStat[]; pagination: { next: string | null } };
    try {
      page = await client.fetch(
        driveFsPath(project, target.drive, 'list', {
          path: target.path,
          recursive: recursive ? 'true' : undefined,
          ref: snapshot,
          limit: String(Math.min(MAX_PAGE, limit - entries.length)),
          cursor: apiCursor,
        }),
        { accountId: project.org.id, redactUrl: true }
      );
    } catch (error) {
      // A person gets the rows already fetched and a cursor after them; JSON
      // never shows a partial list, so it restarts from the input cursor.
      if (entries.length && !client.jsonMode) {
        output.stopSpinner();
        client.stdout.write(`${formatDriveFileList(client, entries)}\n`);
        const resume = encode(apiCursor);
        if (resume) printNext(resume);
      }
      return reportFsError(client, error, {
        action: 'list',
        drive: target.drive,
        path: target.path,
        project,
        snapshot,
        data: entries.length
          ? {
              rowsFetched: entries.length,
              pagination: { next: flags['--next'] ?? null },
            }
          : undefined,
      });
    }
    entries.push(...page.entries);
    const previous = apiCursor;
    apiCursor = page.pagination.next ?? undefined;
    // A page that repeats its cursor can't make progress.
    if (apiCursor === previous) apiCursor = undefined;
  } while (apiCursor && entries.length < limit);
  output.stopSpinner();

  const next = encode(apiCursor);
  if (client.jsonMode) {
    return writeJsonResult(client, {
      files: entries,
      pagination: { next },
      ...(warnings.length && { warnings }),
    });
  }
  if (entries.length === 0) {
    output.print(
      `\n  ${cursor ? 'No more files.' : `No files in ${target.path} of drive ${target.drive}.`}\n`
    );
  }
  const formatted = formatDriveFileList(client, entries);
  if (formatted) client.stdout.write(`${formatted}\n`);
  if (next !== null) printNext(next);
  return 0;
}
