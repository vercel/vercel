import type { DriveSnapshotMetadata } from '@vercel/drives';
import output from '../../output-manager';
import type Client from '../../util/client';
import { formatSnapshotList } from '../../util/drives/format-list';
import {
  decodeSnapshotListCursor,
  encodeSnapshotListCursor,
} from '../../util/drives/list-cursor';
import { hasExplicitScopeValue } from '../../util/get-scope';
import { writeJsonResult, type JsonWarning } from '../../util/json-output';
import { remoteText } from '../../util/output/remote-text';
import { printNextPageCommand } from '../../util/pagination';
import { snapshotListSubcommand } from './command';
import {
  isValidDriveName,
  nextStep,
  parse,
  reportError,
  resolveProject,
  snapshotPath,
  usageError,
} from './shared';

const MAX_LIMIT = 50;

export default async function listSnapshots(client: Client, argv: string[]) {
  const { args, flags, telemetry } = parse(
    client,
    argv,
    snapshotListSubcommand.options
  );
  const [driveName] = args;
  telemetry.trackCliArgumentDrive(driveName);
  if (args.length !== 1 || !isValidDriveName(driveName)) {
    return usageError(
      client,
      'Specify a drive name with 1 to 64 letters, digits, underscores, or hyphens.'
    );
  }
  const requestedLimit = flags['--limit'] ?? MAX_LIMIT;
  if (!Number.isSafeInteger(requestedLimit) || requestedLimit < 1) {
    return usageError(client, '--limit must be a positive integer.');
  }
  const cursor =
    flags['--next'] === undefined
      ? undefined
      : decodeSnapshotListCursor(flags['--next']);
  if (flags['--next'] !== undefined && !cursor) {
    return usageError(
      client,
      'Use --next with a cursor from drives snapshots list.'
    );
  }
  const namePrefix = flags['--name-prefix'] ?? cursor?.namePrefix ?? '';
  const sortBy = flags['--sort-by'] ?? cursor?.sortBy ?? 'name';
  const sortOrder = flags['--sort-order'] ?? cursor?.sortOrder ?? 'desc';
  if (sortBy !== 'name' && sortBy !== 'createdAt') {
    return usageError(client, '--sort-by must be name or createdAt.');
  }
  if (sortOrder !== 'asc' && sortOrder !== 'desc') {
    return usageError(client, '--sort-order must be asc or desc.');
  }
  if (
    cursor &&
    (driveName !== cursor.driveName ||
      namePrefix !== cursor.namePrefix ||
      sortBy !== cursor.sortBy ||
      sortOrder !== cursor.sortOrder)
  ) {
    return usageError(
      client,
      'Keep the same drive, filter, and sort order with --next.'
    );
  }
  const explicitScope = cursor && hasExplicitScopeValue(client);
  if (
    explicitScope &&
    client.config.currentTeam !==
      (cursor.teamId.startsWith('team_') ? cursor.teamId : undefined)
  ) {
    return usageError(client, 'Keep the same project and scope with --next.');
  }
  const project = await resolveProject(
    client,
    flags['--project'] ?? cursor?.projectId,
    explicitScope ? undefined : cursor?.teamId
  );
  if (typeof project === 'number') return project;
  const { id: projectId } = project.project;
  const { id: teamId } = project.org;
  if (cursor && (projectId !== cursor.projectId || teamId !== cursor.teamId)) {
    return usageError(client, 'Keep the same project and scope with --next.');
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

  output.spinner('Fetching snapshots');
  const snapshots: DriveSnapshotMetadata[] = [];
  let next = cursor?.cursor ?? null;
  try {
    // The API has no prefix filter. Fill the page from matching snapshots.
    do {
      const query = new URLSearchParams({
        projectId,
        limit: String(limit - snapshots.length),
        sortBy,
        sortOrder,
      });
      if (next !== null) query.set('cursor', next);
      const page = await client.fetch<{
        snapshots: DriveSnapshotMetadata[];
        pagination: { next: string | null };
      }>(`${snapshotPath(driveName)}?${query}`, {
        accountId: teamId,
        redactUrl: true,
      });
      snapshots.push(
        ...page.snapshots.filter(snapshot =>
          snapshot.name.startsWith(namePrefix)
        )
      );
      next = page.pagination.next;
    } while (namePrefix && next !== null && snapshots.length < limit);
  } catch (error) {
    return reportError(client, error, {
      action: 'list snapshots for',
      name: driveName,
      projectTarget: project.target,
    });
  }
  output.stopSpinner();

  const nextCursor =
    next === null
      ? null
      : encodeSnapshotListCursor({
          cursor: next,
          projectId,
          teamId,
          driveName,
          namePrefix,
          sortBy,
          sortOrder,
        });
  const step =
    nextCursor === null
      ? undefined
      : nextStep(
          client,
          [
            'snapshots',
            'list',
            ...(driveName.startsWith('-') ? [] : [driveName]),
            ...(flags['--limit'] === undefined
              ? []
              : ['--limit', String(limit)]),
            '--next',
            nextCursor,
            '--project',
            projectId,
            ...(client.jsonMode ? ['--json'] : []),
            ...(driveName.startsWith('-') ? ['--', driveName] : []),
          ],
          'Next page',
          { copyProject: false, scopeId: teamId }
        );
  if (client.jsonMode) {
    return writeJsonResult(client, {
      snapshots,
      pagination: { next: nextCursor },
      ...(step && { next: [step] }),
      ...(warnings.length && { warnings }),
    });
  }
  if (!snapshots.length) {
    const message = cursor
      ? 'No more snapshots.'
      : namePrefix
        ? 'No snapshots match this filter. Remove --name-prefix to see all snapshots.'
        : `No snapshots for drive ${driveName} in ${remoteText(project.target)}.`;
    output.print(`\n  ${message}\n`);
  }
  const formatted = formatSnapshotList(client, snapshots);
  if (formatted) client.stdout.write(`${formatted}\n`);
  if (step) {
    output.print('\n');
    printNextPageCommand(remoteText(step.command));
  }
  return 0;
}
