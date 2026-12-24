import chalk from 'chalk';
import ms from 'ms';
import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { quoteArg } from '../../util/flags/quote-arg';
import { runWithJsonOutput, writeJsonResult } from '../../util/json-output';
import { remoteText } from '../../util/output/remote-text';
import { ensureTeam } from '../../util/ai-gateway/ensure-team';
import {
  getGatewaySession,
  type GatewaySession,
  type GatewaySessionLastTurn,
} from '../../util/ai-gateway/logs';
import {
  formatCost,
  formatDuration,
  formatTokens,
  reportLogsApiError,
  resolveTimeWindow,
} from '../../util/ai-gateway/logs-output';
import {
  formatDetailRows,
  formatTime,
} from '../../util/ai-gateway/private-inference-inspect';
import {
  aiGatewayStep,
  parseLeafArguments,
  printSteps,
  reportFailure,
  teamName,
} from '../../util/ai-gateway/private-inference-output';
import { AiGatewaySessionsInspectTelemetryClient } from '../../util/telemetry/commands/ai-gateway/sessions-inspect';
import { sessionsInspectSubcommand } from './command';

const LISTED = 5;
const LOOKBACK = '7d';
const PLACEHOLDER = /^<[A-Z_]+>$/;

type Row = [label: string, value: string | undefined];

export default function inspect(client: Client, argv: string[]) {
  const end = argv.indexOf('--');
  return (end === -1 ? argv : argv.slice(0, end)).includes('--json')
    ? runWithJsonOutput(client, () => inspectSession(client, argv, true))
    : inspectSession(client, argv, false);
}

async function inspectSession(client: Client, argv: string[], json: boolean) {
  const telemetry = new AiGatewaySessionsInspectTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  const parsed = parseLeafArguments(
    client,
    json,
    argv,
    sessionsInspectSubcommand.options
  );
  if (typeof parsed === 'number') {
    return parsed;
  }
  const { flags } = parsed;
  const [id, ...extra] = parsed.args;
  telemetry.trackCliArgumentSession(id);
  telemetry.trackCliOptionSince(flags['--since']);
  telemetry.trackCliOptionUntil(flags['--until']);
  telemetry.trackCliFlagJson(flags['--json']);

  const step = (args: string[], when: string) =>
    aiGatewayStep(client, ['sessions', ...args], when);
  const window = resolveTimeWindow({
    since: flags['--since'],
    until: flags['--until'],
    defaultWindow: LOOKBACK,
    maxLookback: LOOKBACK,
  });
  const issues = 'issues' in window ? window.issues : [];
  if (!id || extra.length > 0) {
    return reportFailure(client, json, {
      reason: id
        ? AGENT_REASON.INVALID_ARGUMENTS
        : AGENT_REASON.MISSING_ARGUMENTS,
      message: 'vercel ai-gateway sessions inspect takes one session ID.',
      issues,
      next: [step(['list'], 'List sessions')],
    });
  }
  // An ID that starts with `-` or looks like `<ABC>` must follow `--` or `=`.
  const dashed = id.startsWith('-') || PLACEHOLDER.test(id);
  const shown = remoteText(id);
  if ('issues' in window) {
    const invalid =
      issues.length === 1
        ? `The --${issues[0].field} option is invalid.`
        : `${issues.length} options are invalid.`;
    return reportFailure(client, json, {
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message: `Can't inspect session ${shown}. ${invalid}`,
      issues,
      next: [step(['inspect', '--help'], 'See all options')],
    });
  }
  if (!(await ensureTeam(client))) {
    return 1;
  }
  const team = await teamName(client);

  if (!client.nonInteractive) {
    output.spinner('Fetching session…');
  }
  let session: GatewaySession;
  try {
    session = await getGatewaySession(client, {
      clientSessionId: id,
      ...(flags['--since'] ? { since: window.since } : {}),
      until: window.until,
    });
  } catch (err) {
    const widest =
      !flags['--until'] &&
      Date.parse(window.since) <= Date.now() - ms(LOOKBACK);
    const wider = step(
      ['inspect', ...(dashed ? [] : [id])],
      'Look at the last 7 days'
    );
    // A step ends with the global options, which can't follow `--`.
    if (dashed) {
      wider.argv.push('--', id);
      wider.command += ` -- ${quoteArg(id)}`;
    }
    return reportLogsApiError(client, json, err, {
      action: `inspect session ${shown}`,
      team,
      timeRange: true,
      notFound: {
        message: `Couldn't find session ${shown} in ${team}. It has no requests in ${widest ? 'the last 7 days' : 'this time range'}.`,
        recovery:
          'A session can be inspected for 7 days after its last request.',
        next: widest
          ? [step(['list'], 'List recent sessions')]
          : [wider, step(['list'], 'Or list recent sessions')],
      },
    });
  }
  output.stopSpinner();

  const selector = dashed ? [`--session=${id}`] : ['--session', id];
  const first = Date.parse(session.firstTimestamp);
  const lastTime = Date.parse(session.lastTimestamp);
  const since = Number.isNaN(first)
    ? []
    : ['--since', new Date(first).toISOString()];
  const next = [
    aiGatewayStep(
      client,
      ['requests', 'list', ...selector, ...since, '--order', 'asc'],
      "List the session's requests"
    ),
  ];
  if (json) {
    return writeJsonResult(client, { session, next });
  }

  const { last, avgCacheHitRate: hitRate } = session;
  const requests = formatTokens(session.requests);
  const failed = formatTokens(session.failedRequests);
  const details = formatRows([
    ['Session ID', session.clientSessionId],
    [
      'Requests',
      session.failedRequests ? `${requests} (${failed} failed)` : requests,
    ],
    ['First Request', timeOf(client, first, session.firstTimestamp)],
    ['Last Request', timeOf(client, lastTime, session.lastTimestamp)],
    ['Request Time', formatDuration(session.requestDurationMs)],
    ['Cost', formatCost(session.billedCost)],
    ...tokenRows(session),
    [
      'Cache Hit Rate',
      hitRate === null ? '' : `${Math.round(hitRate * 100)}% avg.`,
    ],
    ['Models', listed(session.models)],
    ['Providers', listed(session.providers)],
  ]);
  const lastRequest = formatRows([
    ['Generation ID', last.generationId],
    ['Model', last.aiModel],
    ['Served Speed', last.servedSpeed],
    ['Provider', last.aiProvider],
    ['Status', String(last.httpStatus)],
    ['Agent', last.codingAgent],
    ['Session ID Source', last.clientSessionIdSource],
    ['Auth Method', last.authMethod],
    ['Key ID', last.keyId],
    ['Project ID', last.projectId],
    ['App', last.appName],
    ['User ID', last.credentialOwnerId],
    ['Spend Attribution', last.spendAttribution],
    ['Duration', formatDuration(last.requestDurationMs)],
    ['Cost', formatCost(last.billedCost)],
    ...tokenRows(last),
  ]);
  const heading = chalk.bold('Last request');
  client.stdout.write(`${details}\n\n  ${heading}\n${lastRequest}\n`);
  printSteps(client, next);
  return 0;
}

function formatRows(rows: Row[]): string {
  return formatDetailRows(
    rows.map(([label, value]) => [label, value && remoteText(value)])
  );
}

function timeOf(client: Client, time: number, raw: string): string {
  return Number.isNaN(time) ? raw : formatTime(client, time);
}

function tokenRows(usage: GatewaySession | GatewaySessionLastTurn): Row[] {
  return [
    ['Input Tokens', formatTokens(usage.inputTokens)],
    ['Cached Input Tokens', formatTokens(usage.cachedInputTokens)],
    ['Cache Write Tokens', formatTokens(usage.cacheCreationInputTokens)],
    ['Output Tokens', formatTokens(usage.outputTokens)],
    ['Reasoning Tokens', formatTokens(usage.reasoningTokens)],
  ];
}

function listed(values: string[]): string {
  const more = values.length - LISTED;
  const shown = values.slice(0, LISTED).join(', ');
  return more > 0 ? `${shown}, and ${more} more` : shown;
}
