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
  listGatewaySessions,
  type GatewayPage,
  type GatewaySession,
} from '../../util/ai-gateway/logs';
import {
  formatCost,
  formatSpendAttribution,
  formatTimestamp,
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
  type Failure,
} from '../../util/ai-gateway/private-inference-output';
import { AiGatewaySessionsListTelemetryClient } from '../../util/telemetry/commands/ai-gateway/sessions-list';
import { sessionsListSubcommand } from './command';

const PATH = ['sessions', 'list'];
const HEADERS = [
  'Session ID',
  'Last Request',
  'Requests',
  'Failed',
  'Input Tokens',
  'Output Tokens',
  'Cost',
  'Agent',
  'Last Model',
  'Auth Method',
  'Spend Attribution',
];
const FILTERS = [
  '--project',
  '--key',
  '--agent',
  '--auth-method',
  '--user',
] as const;

export default function list(client: Client, argv: string[]) {
  return argv.includes('--json')
    ? runWithJsonOutput(client, () => listSessions(client, argv, true))
    : listSessions(client, argv, false);
}

async function listSessions(client: Client, argv: string[], json: boolean) {
  const telemetry = new AiGatewaySessionsListTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });
  const parsed = parseLeafArguments(
    client,
    json,
    argv,
    sessionsListSubcommand.options
  );
  if (typeof parsed === 'number') {
    return parsed;
  }
  const { flags } = parsed;
  const projectName = flags['--project'];
  telemetry.trackCliOptionSince(flags['--since']);
  telemetry.trackCliOptionUntil(flags['--until']);
  telemetry.trackCliOptionProject(projectName);
  telemetry.trackCliOptionKey(flags['--key']);
  telemetry.trackCliOptionAgent(flags['--agent']);
  telemetry.trackCliOptionAuthMethod(flags['--auth-method']);
  telemetry.trackCliOptionUser(flags['--user']);
  telemetry.trackCliOptionLimit(flags['--limit']);
  telemetry.trackCliOptionNext(flags['--next']);
  telemetry.trackCliFlagJson(flags['--json']);

  const usage = (failure: Omit<Failure, 'reason'>) =>
    reportFailure(client, json, {
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      next: [aiGatewayStep(client, [...PATH, '--help'], 'See all options')],
      ...failure,
    });
  const range = resolveTimeWindow({
    since: flags['--since'],
    until: flags['--until'],
    defaultWindow: '24h',
    maxLookback: '7d',
  });
  const window: typeof range | { since?: never } =
    flags['--next'] === undefined ? range : {};
  const limit = resolveLimit(flags['--limit']);
  const carried = ['since', 'until', ...FILTERS.map(name => name.slice(2))];
  const { start, issues: nextIssues } = resolveNext(flags, 'sessions', carried);
  const issues: Array<{ field: string; message: string }> = [
    ...('issues' in window ? window.issues : []),
    ...('issues' in limit ? limit.issues : []),
    ...nextIssues,
  ];
  for (const name of flags['--next'] === undefined ? FILTERS : []) {
    const value = flags[name];
    if (
      value === '' ||
      (Array.isArray(value) &&
        normalizeRepeatableStringFilters(value).length === 0)
    ) {
      const message = `Use a value, or leave out ${name}.`;
      issues.push({ field: name.slice(2), message });
    }
  }
  const extra = parsed.args.length > 0;
  if (extra || 'issues' in window || 'issues' in limit || issues.length > 0) {
    const invalid =
      issues.length === 1
        ? `The --${issues[0].field} option is invalid.`
        : `${issues.length} options are invalid.`;
    return usage({
      message: extra
        ? 'vercel ai-gateway sessions list takes no arguments.'
        : `Can't list sessions. ${invalid}`,
      issues,
    });
  }
  if (!(await ensureTeam(client))) {
    return 1;
  }
  const teamId = client.config.currentTeam as string;
  if (start && start.teamId !== teamId) {
    const failure = otherTeamFailure('list sessions', start.teamId);
    return reportFailure(client, json, failure);
  }
  const team = await teamName(client);

  if (!client.nonInteractive) {
    output.spinner('Fetching sessions…');
  }
  const projectId =
    projectName === undefined
      ? undefined
      : await resolveProjectId(client, json, team, projectName);
  if (typeof projectId === 'number') {
    return projectId;
  }
  const users = normalizeRepeatableStringFilters(flags['--user']);
  const userIds = await resolveUserIds(client, json, team, users);
  if (typeof userIds === 'number') {
    return userIds;
  }
  const query = start?.query ?? {
    projectId: projectId === undefined ? undefined : [projectId],
    keyId: normalizeRepeatableStringFilters(flags['--key']),
    codingAgent: normalizeRepeatableStringFilters(flags['--agent']),
    authMethod: normalizeRepeatableStringFilters(flags['--auth-method']),
    credentialOwnerId: userIds,
  };
  let page: GatewayPage<GatewaySession>;
  const fetched: GatewayPage<GatewaySession> = { rows: [], nextCursor: null };
  let report: (() => number) | undefined;
  try {
    page = await fetchGatewayPages(
      { limit: limit.limit, cursor: start?.cursor, fetched },
      async part => {
        const params = { ...window, ...query, ...part };
        const res = await listGatewaySessions(client, params);
        return { rows: res.sessions, nextCursor: res.nextCursor };
      }
    );
  } catch (err) {
    const rowsFetched = fetched.rows.length;
    const failed = {
      action: 'list sessions',
      team,
      timeRange: true,
      progress: { rowsFetched, next: flags['--next'] ?? null },
    };
    if (json || rowsFetched === 0) {
      return reportLogsApiError(client, json, err, failed);
    }
    report = () =>
      reportLogsApiError(client, json, err, { ...failed, printed: 'session' });
    page = fetched;
  }
  const lasts = json ? [] : page.rows.map(row => row.last);
  const labels = await resolveAttributionLabels(client, lasts);
  output.stopSpinner();

  const { rows: sessions, nextCursor: cursor } = page;
  const continuation = listContinuation(
    client,
    { list: 'sessions', teamId, query, cursor },
    {
      limit: flags['--limit'] && limit.limit,
      json,
      when: report && 'Retry the failed page',
    }
  );
  if (json) {
    return writeJsonResult(client, {
      sessions,
      ...continuation,
      ...(limit.warnings.length > 0 && { warnings: limit.warnings }),
    });
  }
  for (const warning of limit.warnings) {
    output.warning(warning.message);
  }
  if (sessions.length === 0) {
    const used = FILTERS.filter(name => flags[name] !== undefined);
    const widen = !used.length && !flags['--since'] && !flags['--until'];
    const copy = flags['--next']
      ? 'No more sessions.'
      : used.length === 1
        ? `No sessions match this filter. Remove ${used[0]} to see all sessions.`
        : used.length > 1
          ? 'No sessions match these filters. Remove one to see more sessions.'
          : `No sessions in ${team} in ${widen ? 'the last 24 hours' : 'this time range'}.`;
    output.print(`  ${copy}\n`);
    if (widen && !flags['--next']) {
      const args = [...PATH, '--since', '7d'];
      printSteps(client, [aiGatewayStep(client, args, 'Look further back')]);
    }
  } else if (client.stdout.isTTY) {
    output.print(`${formatAlignedLabel('Team', team)}\n\n`);
  }
  if (sessions.length > 0 || !client.stdout.isTTY) {
    client.stdout.write(
      formatTable(
        client,
        HEADERS,
        sessions.map(session => [
          session.clientSessionId,
          formatTimestamp(client, session.lastTimestamp),
          formatTokens(session.requests),
          formatTokens(session.failedRequests),
          formatTokens(session.inputTokens),
          formatTokens(session.outputTokens),
          formatCost(session.billedCost),
          session.last.codingAgent,
          session.last.aiModel,
          session.last.authMethod ?? '',
          formatSpendAttribution(session.last, labels),
        ])
      )
    );
  }
  const exitCode = report ? report() : 0;
  printSteps(client, continuation.next ?? []);
  return exitCode;
}

/** The ID of the project `nameOrId` selects, or a reported failure's exit code. */
async function resolveProjectId(
  client: Client,
  json: boolean,
  team: string,
  nameOrId: string
): Promise<string | number> {
  try {
    const project = await getProjectByNameOrId(client, nameOrId);
    if (!(project instanceof ProjectNotFound)) {
      return project.id;
    }
  } catch (err) {
    return reportApiError(client, json, err, {
      action: `find project ${nameOrId}`,
      forbidden: {
        message: `Your role on ${team} can't read project ${nameOrId}.`,
        recovery: 'Ask a team owner for access to the project.',
      },
    });
  }
  return reportFailure(client, json, {
    reason: AGENT_REASON.PROJECT_NOT_FOUND,
    message: `Couldn't find project ${nameOrId} in ${team}.`,
  });
}
