import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { runWithJsonOutput, writeJsonResult } from '../../util/json-output';
import { remoteText } from '../../util/output/remote-text';
import { ensureTeam } from '../../util/ai-gateway/ensure-team';
import {
  getGatewayRequest,
  type GatewayRequest,
} from '../../util/ai-gateway/logs';
import {
  formatCost,
  formatDuration,
  formatTokens,
  reportLogsApiError,
} from '../../util/ai-gateway/logs-output';
import {
  formatDetailRows,
  formatTime,
} from '../../util/ai-gateway/private-inference-inspect';
import {
  aiGatewayStep,
  parseLeafArguments,
  reportFailure,
  teamName,
} from '../../util/ai-gateway/private-inference-output';
import { AiGatewayRequestsInspectTelemetryClient } from '../../util/telemetry/commands/ai-gateway/requests-inspect';
import { requestsInspectSubcommand } from './command';

const GENERATION_ID = /^gen_[0-9A-Za-z]{26}$/;

export default function inspect(client: Client, argv: string[]) {
  return argv.includes('--json')
    ? runWithJsonOutput(client, () => inspectRequest(client, argv, true))
    : inspectRequest(client, argv, false);
}

async function inspectRequest(client: Client, argv: string[], json: boolean) {
  const telemetry = new AiGatewayRequestsInspectTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  const { options } = requestsInspectSubcommand;
  const parsed = parseLeafArguments(client, json, argv, options);
  if (typeof parsed === 'number') {
    return parsed;
  }
  const [generationId, ...extra] = parsed.args;
  telemetry.trackCliArgumentRequest(generationId);
  telemetry.trackCliFlagJson(parsed.flags['--json']);

  const list = aiGatewayStep(client, ['requests', 'list'], 'List requests');
  if (extra.length > 0 || !GENERATION_ID.test(generationId ?? '')) {
    return reportFailure(client, json, {
      reason:
        generationId === undefined
          ? AGENT_REASON.MISSING_ARGUMENTS
          : AGENT_REASON.INVALID_ARGUMENTS,
      message:
        'vercel ai-gateway requests inspect takes one Generation ID: gen_ and 26 letters or numbers.',
      next: [list],
    });
  }
  if (!(await ensureTeam(client))) {
    return 1;
  }
  const team = await teamName(client);

  if (!client.nonInteractive) {
    output.spinner(`Fetching request ${generationId}…`);
  }
  let request: GatewayRequest;
  try {
    request = await getGatewayRequest(client, generationId);
  } catch (err) {
    return reportLogsApiError(client, json, err, {
      action: `inspect request ${generationId}`,
      team,
      notFound: {
        message: `Couldn't find request ${generationId} in ${team}.`,
        next: [list],
      },
    });
  }
  output.stopSpinner();
  if (json) {
    return writeJsonResult(client, { request });
  }

  const time = Date.parse(request.timestamp);
  const rate = (perSecond: number) => `${perSecond.toFixed(1)} tokens/s`;
  const positive = (value: number, format: (value: number) => string) =>
    value > 0 ? format(value) : undefined;
  const rows: Array<[string, string | undefined]> = [
    ['Generation ID', request.generationId],
    ['Time', Number.isNaN(time) ? request.timestamp : formatTime(client, time)],
    ['Status', String(request.httpStatus)],
    ['Model', request.aiModel],
    ['Model Type', request.aiModelType],
    ['Provider', request.aiProvider],
    ['Served Speed', request.servedSpeed],
    ['Input Tokens', formatTokens(request.inputTokens)],
    ['Cached Input Tokens', formatTokens(request.cachedInputTokens)],
    ['Cache Write Tokens', formatTokens(request.cacheCreationInputTokens)],
    ['Output Tokens', formatTokens(request.outputTokens)],
    ['Reasoning Tokens', formatTokens(request.reasoningTokens)],
    ['Cost', formatCost(request.billedCost)],
    ['Duration', formatDuration(request.requestDurationMs)],
    ['First Token', positive(request.timeToFirstTokenMs, formatDuration)],
    ['Throughput', positive(request.tokensPerSecond, rate)],
    ['Project ID', request.projectId],
    ['Environment', request.environment],
    ['Key ID', request.keyId],
    ['Auth Method', request.authMethod],
    ['User ID', request.credentialOwnerId],
    ['Spend Attribution', request.spendAttribution],
    ['Session ID', request.clientSessionId],
    ['Agent', request.codingAgent],
    ['Request ID', request.requestId],
  ];
  const details = formatDetailRows(
    rows.map(([label, value]) => [label, value && remoteText(value)])
  );
  client.stdout.write(`${details}\n`);
  return 0;
}
