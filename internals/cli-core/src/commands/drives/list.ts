import type Client from '../../util/client';
import output from '../../output-manager';
import { writeJsonResult } from '../../util/json-output';
import { scopeFlagPassed } from '../../util/get-scope';
import type { JsonWarning } from '../../util/json-output';
import { formatDriveList } from '../../util/drives/format-list';
import {
  decodeDriveListCursor,
  encodeDriveListCursor,
} from '../../util/drives/list-cursor';
import { printNextPageCommand } from '../../util/pagination';
import { remoteText } from '../../util/output/remote-text';
import { listSubcommand } from './command';
import {
  nextStep,
  parse,
  reportError,
  resolveProject,
  usageError,
  type DriveMetadata,
} from './shared';

// The Drives API rejects a larger page.
const MAX_LIMIT = 50;

export default async function list(client: Client, argv: string[]) {
  const { args, flags } = parse(client, argv, listSubcommand.options);
  if (args.length)
    return usageError(client, 'List does not accept positional arguments.');
  const requestedLimit = flags['--limit'] ?? 50;
  if (!Number.isSafeInteger(requestedLimit) || requestedLimit < 1) {
    return usageError(client, '--limit must be a positive integer.');
  }
  const requestedSortOrder = flags['--sort-order'];
  if (
    requestedSortOrder !== undefined &&
    requestedSortOrder !== 'asc' &&
    requestedSortOrder !== 'desc'
  ) {
    return usageError(client, '--sort-order must be asc or desc.');
  }
  const cursor =
    flags['--next'] === undefined
      ? undefined
      : decodeDriveListCursor(flags['--next']);
  if (flags['--next'] !== undefined && !cursor) {
    return usageError(client, 'Use --next with a cursor from drives list.');
  }
  const namePrefix = flags['--name-prefix'] ?? cursor?.namePrefix ?? '';
  const sortOrder = requestedSortOrder ?? cursor?.sortOrder ?? 'desc';
  if (
    cursor &&
    (namePrefix !== cursor.namePrefix || sortOrder !== cursor.sortOrder)
  ) {
    return usageError(client, 'Keep the same filters and order with --next.');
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
  const query = new URLSearchParams({
    projectId: project.project.id,
    limit: String(limit),
    sortOrder,
  });
  if (cursor) query.set('cursor', cursor.cursor);
  if (namePrefix) {
    query.set('namePrefix', namePrefix);
    query.set('sortBy', 'name');
  }
  output.spinner('Fetching drives');
  let result: {
    drives: DriveMetadata[];
    pagination: { next: string | null };
  };
  try {
    result = await client.fetch(`/v1/drives?${query}`, {
      accountId: project.org.id,
      redactQuery: true,
    });
  } catch (error) {
    return reportError(client, error, {
      action: 'list',
      projectTarget: project.target,
    });
  }
  output.stopSpinner();
  const next =
    result.pagination.next === null
      ? null
      : encodeDriveListCursor({
          cursor: result.pagination.next,
          projectId: project.project.id,
          teamId: project.org.id,
          namePrefix,
          sortOrder,
        });
  if (client.jsonMode)
    return writeJsonResult(client, {
      drives: result.drives,
      pagination: { next },
      ...(warnings.length && { warnings }),
    });
  if (result.drives.length === 0) {
    const message = cursor
      ? 'No more drives.'
      : namePrefix
        ? 'No drives match this filter. Remove --name-prefix to see all drives.'
        : `No drives in ${remoteText(project.target)}.`;
    output.print(`\n  ${message}\n`);
    if (!cursor && !namePrefix) {
      const create = nextStep(
        client,
        [
          'get-or-create',
          '<NAME>',
          '--project',
          project.project.id,
          ...(!scopeFlagPassed(client.argv) ? ['--scope', project.org.id] : []),
        ],
        'Create one'
      );
      output.print(`\n  Create one:\n    ${remoteText(create.command)}\n`);
    }
  }
  const formatted = formatDriveList(client, result.drives);
  if (formatted) client.stdout.write(`${formatted}\n`);
  if (next !== null) {
    // The cursor carries the filters, order, project, and team, so the hint
    // repeats none of the command line beyond the page size, and no remote
    // value outside the encoded cursor.
    const step = nextStep(
      client,
      [
        'list',
        ...(flags['--limit'] === undefined ? [] : ['--limit', String(limit)]),
        '--next',
        next,
      ],
      'Next page',
      { copyProject: false }
    );
    output.print('\n');
    printNextPageCommand(remoteText(step.command));
  }
  return 0;
}
