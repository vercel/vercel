import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { normalizeRepeatableStringFilters } from '../../util/command-validation';
import { ProjectNotFound } from '../../util/errors-ts';
import { runWithJsonOutput, writeJsonResult } from '../../util/json-output';
import { formatAlignedLabel } from '../../util/output/print-aligned-label';
import getProjectByNameOrId from '../../util/projects/get-project-by-id-or-name';
import { ensureTeam } from '../../util/ai-gateway/ensure-team';
import {
  fetchGatewayPages,
  listGatewayRequests,
  type GatewayPage,
  type GatewayRequest,
  type ListGatewayRequestsParams,
} from '../../util/ai-gateway/logs';
import {
  formatCost,
  formatDuration,
  formatSpendAttribution,
  formatIsoTimestamp,
  formatTokens,
  listContinuation,
  otherTeamFailure,
  reportLogsApiError,
  resolveAttributionLabels,
  resolveLimit,
  resolveNext,
  resolveTimeWindow,
  resolveUserIds,
} from '../../util/ai-gateway/logs-output';
import {
  aiGatewayStep,
  formatTable,
  parseLeafArguments,
  printSteps,
  reportApiError,
  reportFailure,
  teamName,
} from '../../util/ai-gateway/private-inference-output';
import { AiGatewayRequestsListTelemetryClient } from '../../util/telemetry/commands/ai-gateway/requests-list';
import { requestsListSubcommand } from './command';

type Cell = (row: GatewayRequest, labels: Map<string, string>) => string;
const COLUMNS: [string, Cell][] = [
  ['Time', row => formatIsoTimestamp(row.timestamp)],
  ['Generation ID', row => row.generationId],
  ['Model', row => row.aiModel],
  ['Provider', row => row.aiProvider],
  ['Status', row => String(row.httpStatus)],
  ['Input Tokens', row => formatTokens(row.inputTokens)],
  ['Output Tokens', row => formatTokens(row.outputTokens)],
  ['Cost', row => formatCost(row.billedCost)],
  ['Duration', row => formatDuration(row.requestDurationMs)],
  ['Auth Method', row => row.authMethod ?? ''],
  ['Spend Attribution', formatSpendAttribution],
];
const LIST = ['requests', 'list'];

// Each repeatable filter option with the API parameter that takes its values.
const FILTERS = [
  ['environment', 'environment'],
  ['model', 'aiModel'],
  ['provider', 'aiProvider'],
  ['key', 'keyId'],
  ['status', 'httpStatus'],
  ['agent', 'codingAgent'],
  ['auth-method', 'authMethod'],
  ['user', 'credentialOwnerId'],
] as const;
const FILTER_OPTIONS = [
  'project',
  'session',
  ...FILTERS.map(([option]) => option),
] as const;
const STATUS = /^(?:[1-5]\d\d|[2-5]xx)$/;
const WINDOW = ['since', 'until'] as const;

type Text = 'since' | 'until' | 'project' | 'session' | 'order' | 'next';
type Flags = Partial<
  Record<`--${(typeof FILTERS)[number][0]}`, string[]> &
    Record<`--${Text}`, string> & { '--limit': number; '--json': boolean }
>;

export default function list(client: Client, argv: string[]) {
  return argv.includes('--json')
    ? runWithJsonOutput(client, () => listRequests(client, argv, true))
    : listRequests(client, argv, false);
}

async function listRequests(client: Client, argv: string[], json: boolean) {
  const telemetry = new AiGatewayRequestsListTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  const { options } = requestsListSubcommand;
  const parsed = parseLeafArguments(client, json, argv, options);
  if (typeof parsed === 'number') {
    return parsed;
  }
  const flags: Flags = parsed.flags;
  const { '--project': project, '--order': order = 'desc' } = flags;
  telemetry.trackCliOptionSince(flags['--since']);
  telemetry.trackCliOptionUntil(flags['--until']);
  telemetry.trackCliOptionProject(project);
  telemetry.trackCliOptionEnvironment(flags['--environment']);
  telemetry.trackCliOptionModel(flags['--model']);
  telemetry.trackCliOptionProvider(flags['--provider']);
  telemetry.trackCliOptionKey(flags['--key']);
  telemetry.trackCliOptionStatus(flags['--status']);
  telemetry.trackCliOptionSession(flags['--session']);
  telemetry.trackCliOptionAgent(flags['--agent']);
  telemetry.trackCliOptionAuthMethod(flags['--auth-method']);
  telemetry.trackCliOptionUser(flags['--user']);
  telemetry.trackCliOptionOrder(flags['--order']);
  telemetry.trackCliOptionLimit(flags['--limit']);
  telemetry.trackCliOptionNext(flags['--next']);
  telemetry.trackCliFlagJson(flags['--json']);

  const next = flags['--next'];
  const window: ReturnType<typeof resolveTimeWindow> | { since?: never } =
    next === undefined
      ? resolveTimeWindow({
          since: flags['--since'],
          until: flags['--until'],
          defaultWindow: '1h',
          maxLookback: '32d',
        })
      : {};
  const limit = resolveLimit(flags['--limit']);
  const carried = [...WINDOW, ...FILTER_OPTIONS, 'order'];
  const { start, issues: nextIssues } = resolveNext(flags, 'requests', carried);
  const issues: Array<{ field: string; message: string }> = [
    ...('issues' in window ? window.issues : []),
    ...('issues' in limit ? limit.issues : []),
    ...nextIssues,
  ];
  const query: ListGatewayRequestsParams = {
    clientSessionId: flags['--session'],
  };
  if (order === 'asc' || order === 'desc') {
    query.order = order;
  } else if (next === undefined) {
    issues.push({ field: 'order', message: 'Use asc or desc.' });
  }
  for (const [option, param] of next === undefined ? FILTERS : []) {
    query[param] = normalizeRepeatableStringFilters(flags[`--${option}`]);
    if (flags[`--${option}`] && query[param]?.length === 0) {
      issues.push({
        field: option,
        message: `Use a value, or leave out --${option}.`,
      });
    }
  }
  for (const option of ['project', 'session'] as const) {
    if (next === undefined && flags[`--${option}`] === '') {
      issues.push({
        field: option,
        message: `Use a value, or leave out --${option}.`,
      });
    }
  }
  if (query.httpStatus?.some(status => !STATUS.test(status))) {
    const message = 'Use a status code like 429 or a class from 2xx to 5xx.';
    issues.push({ field: 'status', message });
  }
  const extra = parsed.args.length > 0;
  if (extra || 'issues' in window || 'issues' in limit || issues.length > 0) {
    const invalid =
      issues.length === 1
        ? `The --${issues[0].field} option is invalid.`
        : `${issues.length} options are invalid.`;
    return reportFailure(client, json, {
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message: extra
        ? 'vercel ai-gateway requests list takes no arguments.'
        : `Can't list requests. ${invalid}`,
      issues,
      next: [aiGatewayStep(client, [...LIST, '--help'], 'See all options')],
    });
  }
  if (!(await ensureTeam(client))) {
    return 1;
  }
  const teamId = client.config.currentTeam as string;
  if (start && start.teamId !== teamId) {
    const failure = otherTeamFailure('list requests', start.teamId);
    return reportFailure(client, json, failure);
  }
  const team = await teamName(client);

  if (!client.nonInteractive) {
    output.spinner('Fetching requests…');
  }
  if (project) {
    let found;
    try {
      found = await getProjectByNameOrId(client, project);
    } catch (err) {
      return reportApiError(client, json, err, {
        action: `find project ${project}`,
        forbidden: {
          message: `Your role on ${team} can't read project ${project}.`,
          recovery: 'Ask a team owner for access to the project.',
        },
      });
    }
    if (found instanceof ProjectNotFound) {
      return reportFailure(client, json, {
        reason: AGENT_REASON.PROJECT_NOT_FOUND,
        message: `Couldn't find project ${project} in ${team}.`,
      });
    }
    query.projectId = [found.id];
  }
  const users = query.credentialOwnerId ?? [];
  const userIds = await resolveUserIds(client, json, team, users);
  if (typeof userIds === 'number') {
    return userIds;
  }
  query.credentialOwnerId = userIds;
  const sent = start?.query ?? query;
  let page: GatewayPage<GatewayRequest>;
  const fetched: GatewayPage<GatewayRequest> = { rows: [], nextCursor: null };
  let report: (() => number) | undefined;
  try {
    page = await fetchGatewayPages(
      { limit: limit.limit, cursor: start?.cursor, fetched },
      async pageParams => {
        const params = { ...sent, ...window, ...pageParams };
        const result = await listGatewayRequests(client, params);
        return { rows: result.requests, nextCursor: result.nextCursor };
      }
    );
  } catch (err) {
    const progress = { rowsFetched: fetched.rows.length, next: next ?? null };
    const failed = { action: 'list requests', team, timeRange: true, progress };
    if (json || fetched.rows.length === 0) {
      return reportLogsApiError(client, json, err, failed);
    }
    report = () =>
      reportLogsApiError(client, json, err, { ...failed, printed: 'request' });
    page = fetched;
  }
  const labels = await resolveAttributionLabels(client, json ? [] : page.rows);
  output.stopSpinner();

  const { rows, nextCursor } = page;
  const continuation = listContinuation(
    client,
    { list: 'requests', teamId, query: sent, cursor: nextCursor },
    {
      limit: flags['--limit'] && limit.limit,
      json,
      when: report && 'Retry the failed page',
    }
  );
  if (json) {
    return writeJsonResult(client, {
      requests: rows,
      ...continuation,
      ...(limit.warnings.length > 0 && { warnings: limit.warnings }),
    });
  }
  for (const warning of limit.warnings) {
    output.warning(warning.message);
  }
  const filtered = FILTER_OPTIONS.filter(option => flags[`--${option}`]);
  if (rows.length > 0) {
    if (client.stdout.isTTY) {
      output.print(`${formatAlignedLabel('Team', team)}\n\n`);
    }
  } else if (next) {
    output.print('  No more requests.\n');
  } else if (filtered.length === 1) {
    output.print(
      `  No requests match this filter. Remove --${filtered[0]} to see all requests.\n`
    );
  } else if (filtered.length > 1) {
    output.print(
      '  No requests match these filters. Remove one to see more requests.\n'
    );
  } else if (flags['--since'] || flags['--until']) {
    output.print(`  No requests in ${team} in this time range.\n`);
  } else {
    output.print(`  No requests in ${team} in the last hour.\n`);
    const earlier = [...LIST, '--since', '24h'];
    printSteps(client, [aiGatewayStep(client, earlier, 'Look further back')]);
  }
  if (rows.length > 0 || !client.stdout.isTTY) {
    const headers = COLUMNS.map(([header]) => header);
    const cells = rows.map(row => COLUMNS.map(([, cell]) => cell(row, labels)));
    client.stdout.write(formatTable(client, headers, cells));
  }
  const exitCode = report ? report() : 0;
  printSteps(client, continuation.next ?? []);
  return exitCode;
}
