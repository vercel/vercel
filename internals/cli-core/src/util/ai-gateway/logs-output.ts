import ms from 'ms';
import plural from 'pluralize';
import type Client from '../client';
import output from '../../output-manager';
import { AGENT_REASON } from '../agent-output-constants';
import { formatCurrency } from '../billing/format';
import { isAPIError, ProjectNotFound } from '../errors-ts';
import type { JsonWarning } from '../json-output';
import { PaginationError } from '../pagination';
import { remoteText } from '../output/remote-text';
import getProjectByNameOrId from '../projects/get-project-by-id-or-name';
import { teamMemberLabel } from '../teams/get-team-member';
import { resolveUserId, UnknownMemberError } from './resolve-user-id';
import { parseTimeFlag } from '../time-utils';
import {
  isDirectoryEnabledByEnv,
  mapConcurrent,
  resolveDirectoryIdentities,
  resolveMembersByIds,
} from './directory';
import type { GatewayLogsErrorCode } from './logs';
import {
  decodeLogsContinuation,
  encodeLogsContinuation,
  type LogsContinuation,
} from './logs-continuation';
import {
  aiGatewayStep,
  type Failure,
  type NextStep,
  reportApiError,
  reportFailure,
} from './private-inference-output';

export type TimeIssue = { field: 'since' | 'until'; message: string };
export type LimitIssue = { field: 'limit'; message: string };

export const DEFAULT_LOGS_LIMIT = 100;
export const MAX_LOGS_LIMIT = 1000;

const TIME_FORMATS =
  'Use a relative duration (1h, 7d), an ISO 8601 datetime, or now.';
const WEEK = ms('7d');
// The API accepts a start this much older than its lookback.
const LOOKBACK_TOLERANCE = ms('5m');

function parseBound(value: string, now: number): Date | undefined {
  try {
    const date = parseTimeFlag(value, now);
    return Number.isNaN(date.getTime()) ? undefined : date;
  } catch {
    return undefined;
  }
}

function outsideLookback(field: TimeIssue['field'], lookback: string) {
  const range = ms(ms(lookback), { long: true });
  return { field, message: `Use a time within the last ${range}.` };
}

/**
 * Resolves `--since` and `--until` against `now`, as ISO 8601 UTC. An omitted
 * start is `defaultWindow` (like `1h`) before the end, but no earlier than
 * `maxLookback` before now.
 */
export function resolveTimeWindow({
  since,
  until,
  defaultWindow,
  maxLookback,
  now = Date.now(),
}: {
  since?: string;
  until?: string;
  defaultWindow: string;
  maxLookback?: string;
  now?: number;
}): { since: string; until: string } | { issues: TimeIssue[] } {
  const end = until === undefined ? new Date(now) : parseBound(until, now);
  const floor = maxLookback === undefined ? -Infinity : now - ms(maxLookback);
  if (since === undefined && maxLookback && end && end.getTime() <= floor) {
    return { issues: [outsideLookback('until', maxLookback)] };
  }
  const start =
    since === undefined
      ? end && new Date(Math.max(end.getTime() - ms(defaultWindow), floor))
      : parseBound(since, now);
  const issues: TimeIssue[] = [];
  if (since !== undefined && !start) {
    issues.push({ field: 'since', message: TIME_FORMATS });
  }
  if (!end) {
    issues.push({ field: 'until', message: TIME_FORMATS });
  }
  if (maxLookback && start && start.getTime() < floor - LOOKBACK_TOLERANCE) {
    issues.push(outsideLookback('since', maxLookback));
  } else if (start && end && start.getTime() >= end.getTime()) {
    const bound = until === undefined ? 'now' : '--until';
    issues.push({ field: 'since', message: `Use a time before ${bound}.` });
  }
  if (!start || !end || issues.length > 0) {
    return { issues };
  }
  return { since: start.toISOString(), until: end.toISOString() };
}

/** `--limit` as the total wanted. A value above the cap is clamped to it. */
export function resolveLimit(
  value: number | undefined
): { limit: number; warnings: JsonWarning[] } | { issues: LimitIssue[] } {
  if (value === undefined) {
    return { limit: DEFAULT_LOGS_LIMIT, warnings: [] };
  }
  if (!Number.isInteger(value) || value < 1) {
    const message = 'Use a whole number of at least 1.';
    return { issues: [{ field: 'limit', message }] };
  }
  if (value <= MAX_LOGS_LIMIT) {
    return { limit: value, warnings: [] };
  }
  const message = `--limit ${value} is above the maximum of ${MAX_LOGS_LIMIT}. Using ${MAX_LOGS_LIMIT}.`;
  return {
    limit: MAX_LOGS_LIMIT,
    warnings: [{ reason: AGENT_REASON.LIMIT_CLAMPED, message }],
  };
}

const NEXT_KEEPS: Record<string, string> = {
  since: 'time range',
  until: 'time range',
  order: 'sort order',
};

/** Decodes `--next` for `list`. The query `options` can't be given with it. */
export function resolveNext(
  flags: Record<string, unknown>,
  list: LogsContinuation['list'],
  options: readonly string[]
): {
  start?: LogsContinuation;
  issues: Array<{ field: string; message: string }>;
} {
  const next = flags['--next'];
  if (typeof next !== 'string') {
    return { issues: [] };
  }
  const start = decodeLogsContinuation(next, list);
  const issues = options
    .filter(option => flags[`--${option}`] !== undefined)
    .map(field => ({
      field,
      message: `Can't be combined with --next. The cursor keeps the ${NEXT_KEEPS[field] ?? 'filters'} of its page.`,
    }));
  if (!start) {
    const message =
      'Use the cursor from the previous page, or leave out --next to start over.';
    issues.push({ field: 'next', message });
  }
  return { start, issues };
}

/** The user IDs that `users` select, or a reported failure's exit code. */
export async function resolveUserIds(
  client: Client,
  json: boolean,
  team: string,
  users: string[]
): Promise<string[] | number> {
  const ids: string[] = [];
  for (const user of users) {
    try {
      ids.push(await resolveUserId(client, user));
    } catch (err) {
      if (err instanceof UnknownMemberError) {
        return reportFailure(client, json, {
          reason: AGENT_REASON.NOT_FOUND,
          message: `Couldn't find member ${user} in ${team}.`,
          recovery: 'Use the email or username of a team member, or a user ID.',
        });
      }
      return reportApiError(client, json, err, {
        action: `find member ${user}`,
        forbidden: {
          message: `Your role on ${team} can't read its members.`,
          recovery: 'Ask a team owner for a role that can.',
        },
      });
    }
  }
  return [...new Set(ids)];
}

/** The usernames of the users `ids`, by ID. A user who can't be found has none. */
export async function resolveUserLabels(
  client: Client,
  ids: string[]
): Promise<Map<string, string>> {
  const userIds = [...new Set(ids)].filter(Boolean);
  let users = null;
  if (userIds.length > 0 && isDirectoryEnabledByEnv()) {
    try {
      ({ users } = await resolveDirectoryIdentities(client, { userIds }));
    } catch (err) {
      output.debug(`Skipping AI Gateway user labels: ${err}`);
    }
  }
  const members = await resolveMembersByIds(client, userIds, users);
  return new Map(
    [...members].map(([uid, member]) => [uid, teamMemberLabel(member)])
  );
}

type Attributed = {
  authMethod?: string;
  projectId?: string;
  spendAttribution?: string;
  credentialOwnerId: string;
};

/** The project of a project's OIDC token, when no attribution is recorded. */
function tokenProject(request: Attributed): string | undefined {
  const recorded = request.spendAttribution || request.credentialOwnerId;
  const project = request.authMethod === 'oidc' && request.projectId;
  return (!recorded && project) || undefined;
}

/** The names `formatSpendAttribution` shows for `requests`, by user or project ID. */
export async function resolveAttributionLabels(
  client: Client,
  requests: Attributed[]
): Promise<Map<string, string>> {
  const owners = requests.map(request => request.credentialOwnerId);
  const projectIds = new Set(requests.flatMap(row => tokenProject(row) ?? []));
  const [users, projects] = await Promise.all([
    resolveUserLabels(client, owners),
    mapConcurrent([...projectIds], async (id): Promise<[string, string]> => {
      const project = await getProjectByNameOrId(client, id).catch(err => {
        output.debug(`Skipping the name of project ${id}: ${err}`);
      });
      const found = project && !(project instanceof ProjectNotFound);
      return [id, (found && project.name) || id];
    }),
  ]);
  return new Map([...users, ...projects]);
}

export function formatSpendAttribution(
  request: Attributed,
  labels: Map<string, string>
): string {
  const owner = request.credentialOwnerId;
  const attribution = request.spendAttribution || (owner && 'user');
  if (attribution === 'user') {
    return owner ? `user (${labels.get(owner) ?? owner})` : 'user';
  }
  const project = tokenProject(request);
  if (project) {
    return `project (${labels.get(project) ?? project})`;
  }
  return attribution === 'team' ? 'team' : '';
}

export function otherTeamFailure(action: string, teamId: string): Failure {
  return {
    reason: AGENT_REASON.INVALID_ARGUMENTS,
    message: `Can't ${action}. The --next cursor belongs to another team.`,
    recovery: `Pass --scope ${teamId} to continue in that team, or leave out --next to start over.`,
    data: { teamId },
  };
}

/** A list's JSON `pagination` and, when a page follows, its `next` step. */
export function listContinuation(
  client: Client,
  page: Omit<LogsContinuation, 'cursor'> & { cursor: string | null },
  opts: { limit?: number; json: boolean; when?: string }
): { pagination: { next: string | null }; next?: NextStep[] } {
  if (!page.cursor) {
    return { pagination: { next: null } };
  }
  const token = encodeLogsContinuation({ ...page, cursor: page.cursor });
  const args = [page.list, 'list', '--next', token];
  if (opts.limit !== undefined) {
    args.push('--limit', `${opts.limit}`);
  }
  if (opts.json) {
    args.push('--json');
  }
  const step = aiGatewayStep(client, args, opts.when ?? 'Next page');
  return { pagination: { next: token }, next: [step] };
}

export function formatCost(usd: number): string {
  return usd > 0 && usd < 0.00005 ? '<$0.0001' : formatCurrency(usd);
}

export function formatTokens(count: number): string {
  return count.toLocaleString('en-US');
}

export function formatDuration(durationMs: number): string {
  if (durationMs < 999.5) {
    return `${Math.round(durationMs)}ms`;
  }
  if (durationMs < 59_950) {
    return `${(durationMs / 1000).toFixed(1)}s`;
  }
  const seconds = Math.round(durationMs / 1000);
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? `${minutes}m ${seconds % 60}s`
    : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** A time as ISO 8601 UTC, or as it is when it isn't one. */
export function formatIsoTimestamp(timestamp: string): string {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? timestamp : date.toISOString();
}

/** A table cell's time: an age, or a date after 7 days. ISO 8601 UTC off a terminal. */
export function formatTimestamp(
  client: Client,
  timestamp: string,
  now: number = Date.now()
): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime()) || !client.stdout.isTTY) {
    return formatIsoTimestamp(timestamp);
  }
  const age = now - date.getTime();
  return age < WEEK
    ? ms(Math.max(age, 1000))
    : date.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      });
}

export interface LogsApiFailure {
  /** Completes "Failed to <action>." and "Can't <action>." */
  action: string;
  team: string;
  /** Reported for a 404, which only reads of one resource return. */
  notFound?: Omit<Failure, 'reason'>;
  /** The read covers a time range, so a shorter one is a lighter query. */
  timeRange?: boolean;
  /** A list's rows fetched before the failed page, and its `--next` or null. */
  progress?: { rowsFetched: number; next: string | null };
  /** The noun, like `request`, of those rows when human output printed them. */
  printed?: string;
}

function logsFailure(
  err: unknown,
  { action, notFound, timeRange }: LogsApiFailure
): Failure | undefined {
  if (err instanceof PaginationError) {
    return {
      reason: AGENT_REASON.API_ERROR,
      message: `Failed to ${action}. The Vercel API returned the same page twice.`,
    };
  }
  if (!isAPIError(err)) {
    return undefined;
  }
  switch (err.code as GatewayLogsErrorCode | undefined) {
    case 'invalid_time_range':
      return {
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message: `Can't ${action}. The time range is invalid.`,
        recovery:
          'Use a --since before --until, within the last 32 days for requests or the last 7 days for sessions.',
      };
    case 'invalid_cursor':
      return {
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message: `Can't ${action}. The --next cursor is invalid or has expired.`,
        recovery: 'To start over, leave out --next.',
      };
    case 'bad_request': {
      const remote = err.serverMessage ? remoteText(err.serverMessage) : '';
      return {
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message: `Can't ${action}. The Vercel API rejected a value.`,
        detail: [
          [
            'Vercel API',
            remote ? `${remote} (${err.status})` : `${err.status}`,
          ],
        ],
        data: {
          httpStatus: err.status,
          ...(remote && { remoteMessage: remote }),
        },
      };
    }
    case 'logs_unavailable': {
      const retryAfter =
        typeof err.retryAfterMs === 'number' && err.retryAfterMs > 0
          ? Math.ceil(err.retryAfterMs / 1000)
          : undefined;
      const wait = retryAfter && `in ${plural('second', retryAfter, true)}`;
      return {
        reason: AGENT_REASON.API_ERROR,
        message: `Failed to ${action}. AI Gateway logs are temporarily unavailable.`,
        recovery: timeRange
          ? `Use a shorter time range${wait ? `, or try again ${wait}` : ''}.`
          : wait
            ? `Try again ${wait}.`
            : undefined,
        data: { httpStatus: err.status },
        retryable: true,
        retryAfter,
      };
    }
  }
  return err.status === 404 && notFound
    ? { reason: AGENT_REASON.NOT_FOUND, ...notFound }
    : undefined;
}

export function reportLogsApiError(
  client: Client,
  json: boolean,
  err: unknown,
  failed: LogsApiFailure
): number {
  const { rowsFetched, next } = failed.progress ?? {};
  const data = rowsFetched ? { rowsFetched, pagination: { next } } : undefined;
  const detail: Array<[string, string]> = [];
  if (!json && rowsFetched && failed.printed) {
    const rows = `${formatTokens(rowsFetched)} ${plural(failed.printed, rowsFetched)}`;
    const were = rowsFetched === 1 ? 'was' : 'were';
    const value = `Incomplete: ${rows} ${were} printed before the failure.`;
    detail.push(['Output', value]);
    output.print('\n');
  }
  const failure = logsFailure(err, failed);
  if (failure) {
    const merged = { ...failure, data: { ...failure.data, ...data } };
    merged.detail = [...(failure.detail ?? []), ...detail];
    return reportFailure(client, json, merged);
  }
  return reportApiError(client, json, err, {
    action: failed.action,
    forbidden: {
      message: `Your role on ${failed.team} can't read AI Gateway usage.`,
      recovery: 'Ask a team owner for a role that can read usage.',
    },
    data,
    detail,
  });
}
