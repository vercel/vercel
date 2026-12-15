import type Client from '../../util/client';
import output from '../../output-manager';
import { listPageIntegrityResources } from '../../util/page-integrity/api';
import {
  formatBlocking,
  formatMonitoring,
  formatPageIntegrityTable,
  getPageIntegrityEnabledState,
} from '../../util/page-integrity/format';
import type {
  PageIntegrityKind,
  PageIntegrityResourcesPage,
  PageIntegrityTarget,
} from '../../util/page-integrity/types';
import type { PageIntegrityResource as Collection } from '../../util/telemetry/commands/page-integrity';
import {
  parseListLimit,
  printNextPageCommand,
  printNextPageHint,
} from '../../util/pagination';
import { buildCommandWithGlobalFlags } from '../../util/agent-output';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { remoteText } from '../../util/output/remote-text';
import { normalizeRepeatableStringFilters } from '../../util/command-validation';
import { listStatuses } from './command';
import {
  pageIntegrityApiError,
  pageIntegrityError,
  kinds,
  resolvePageIntegrityContext,
} from './shared';

interface ListFlags {
  '--project'?: string;
  '--json'?: boolean;
  '--all'?: boolean;
  '--limit'?: number;
  '--next'?: string;
  '--status'?: string[];
}

// Returns the usage error to show, or undefined when --status is fine. --all
// and --status both decide which statuses show, so only one is allowed.
function validateStatusFlags(
  collection: Collection,
  flags: ListFlags,
  statuses: string[]
): string | undefined {
  if (!flags['--status']?.length) return undefined;
  if (flags['--all']) return "Can't use --status with --all.";
  const allowed: readonly string[] = listStatuses[collection];
  // `--status ""` or `--status ,` normalizes to nothing. Reject it rather
  // than silently listing with the default filter.
  const invalid =
    statuses.length === 0
      ? flags['--status'].join(',')
      : statuses.find(status => !allowed.includes(status));
  if (invalid === undefined) return undefined;
  return `Invalid --status "${remoteText(invalid)}". Use ${allowed.slice(0, -1).join(', ')}, or ${allowed.at(-1)}.`;
}

/**
 * The statuses to ask the API for, or null for every status. Scripts and
 * connections hide auto-approved items unless --all is set. Headers are never
 * auto-approved, so they have no default filter. Naming every status the list
 * accepts is also null, so a cursor from that page works with --all or, on
 * headers, with no filter.
 */
function requestedStatuses(
  collection: Collection,
  statuses: string[],
  all: boolean | undefined
): string[] | null {
  if (statuses.length > 0) {
    const isEveryStatus = listStatuses[collection].every(status =>
      statuses.includes(status)
    );
    return isEveryStatus ? null : statuses;
  }
  if (all || collection === 'headers') return null;
  return ['pending', 'approved', 'rejected'];
}

/**
 * `--next` wraps the API's cursor with the project, list, and statuses it was
 * made for. The API's cursor is only a position, so without this a later page
 * fetched without --status would quietly use a different filter, and one
 * fetched for another project would skip that project's first items.
 */
interface ListCursor extends PageIntegrityTarget {
  kind: PageIntegrityKind;
  cursor: string;
  statuses: string[] | null;
}

function encodeCursor(cursor: ListCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

function decodeCursor(
  value: string,
  kind: PageIntegrityKind
): ListCursor | undefined {
  const known: readonly string[] = listStatuses.scripts;
  try {
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString());
    const isValid =
      decoded?.kind === kind &&
      typeof decoded.teamId === 'string' &&
      typeof decoded.projectId === 'string' &&
      typeof decoded.cursor === 'string' &&
      (decoded.statuses === null ||
        (Array.isArray(decoded.statuses) &&
          decoded.statuses.every((status: unknown) =>
            known.includes(status as string)
          )));
    return isValid ? decoded : undefined;
  } catch {
    return undefined;
  }
}

function isSameFilter(a: string[] | null, b: string[] | null): boolean {
  return [...(a ?? [])].sort().join() === [...(b ?? [])].sort().join();
}

export default async function list(
  client: Client,
  collection: Collection,
  flags: ListFlags
): Promise<number> {
  const json = Boolean(flags['--json']);
  let limit: number;
  try {
    limit = parseListLimit(flags['--limit']);
  } catch (error) {
    return pageIntegrityError(
      client,
      json,
      {
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message: (error as Error).message,
      },
      2
    );
  }

  const usageError = (message: string) =>
    pageIntegrityError(
      client,
      json,
      {
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message,
        next: [{ command: `vercel page-integrity ${collection} list --help` }],
      },
      2
    );

  const statuses = normalizeRepeatableStringFilters(flags['--status']);
  const statusError = validateStatusFlags(collection, flags, statuses);
  if (statusError) return usageError(statusError);

  // A later page keeps the first page's filter. Repeating the same --status
  // or --all is fine, since the next-page hint does that.
  let filter = requestedStatuses(collection, statuses, flags['--all']);
  let start: ListCursor | undefined;
  // An empty --next is the first page, so a loop can pass `--next "$CURSOR"`
  // before it has a cursor.
  if (flags['--next']) {
    start = decodeCursor(flags['--next'], kinds[collection]);
    if (!start) {
      return usageError(
        `--next must be a cursor from a previous vercel page-integrity ${collection} list.`
      );
    }
    const isFilterGiven = statuses.length > 0 || Boolean(flags['--all']);
    if (isFilterGiven && !isSameFilter(filter, start.statuses)) {
      return usageError(
        "Can't change --status or --all with --next. The cursor keeps the first page's filter."
      );
    }
    filter = start.statuses;
  }

  const failureMessage = `Couldn't list Page Integrity ${collection}.`;
  const context = await resolvePageIntegrityContext(client, {
    json,
    project: flags['--project'],
    helpCommand: `vercel page-integrity ${collection} list --help`,
    failureMessage,
  });
  if (typeof context === 'number') return context;
  const {
    project: { target, displayName },
    config,
  } = context;
  if (
    start &&
    (start.teamId !== target.teamId || start.projectId !== target.projectId)
  ) {
    return usageError(
      `--next is a cursor from a different project. Run vercel page-integrity ${collection} list without --next to start from the first page.`
    );
  }

  let page: PageIntegrityResourcesPage;
  try {
    page = await listPageIntegrityResources(client, {
      ...target,
      kind: kinds[collection],
      limit,
      next: start?.cursor,
      statuses: filter ?? undefined,
    });
  } catch (error) {
    return pageIntegrityApiError(client, json, failureMessage, error);
  }
  const next = page.next
    ? encodeCursor({
        teamId: target.teamId,
        projectId: target.projectId,
        kind: kinds[collection],
        cursor: page.next,
        statuses: filter,
      })
    : null;

  const enabledState = getPageIntegrityEnabledState(config);
  if (json) {
    client.stdout.write(
      `${JSON.stringify({
        [collection]: page.items,
        configuration: enabledState,
        pagination: { next },
      })}\n`
    );
    return 0;
  }
  printAlignedLabel('Project', displayName);
  printAlignedLabel('Monitoring', formatMonitoring(enabledState));
  printAlignedLabel('Blocking', formatBlocking(enabledState));
  const { rendered, empty } = formatPageIntegrityTable(
    client,
    collection,
    page.items
  );
  if (rendered) client.stdout.write(`${rendered}\n`);
  if (empty) {
    // An empty later page isn't an empty list, and its filter came from the
    // first page, so the flags on this run say nothing about what's hidden.
    if (start) {
      output.print(`\n  No more ${collection}.\n`);
      return 0;
    }
    if (filter !== null && statuses.length > 0) {
      // Without --status, scripts and connections still hide auto-approved
      // items, so only --all shows everything.
      const widen =
        collection === 'headers'
          ? 'Remove --status'
          : 'Use --all instead of --status';
      output.print(
        `\n  No ${collection} match this filter. ${widen} to see all ${collection}.\n`
      );
      return 0;
    }
    output.print(`\n  No ${collection} in ${displayName}.`);
    if (filter === null) {
      output.print('\n');
      return 0;
    }
    output.print(` Auto-approved ${collection} are hidden.\n\n`);
    printNextPageCommand(
      buildCommandWithGlobalFlags(
        client.argv,
        `page-integrity ${collection} list --all`,
        undefined,
        { preserveProject: true }
      ),
      'Include them'
    );
    return 0;
  }
  printNextPageHint(client, next);
  return 0;
}
