import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { requireApproval } from '../../util/approval';
import { runWithJsonOutput, writeJsonResult } from '../../util/json-output';
import { withWarnings } from '../../util/renamed-option';
import { ensureTeam } from '../../util/ai-gateway/ensure-team';
import {
  AUTO_ROUTER_MODEL_ID,
  deleteAutoRouter,
  getAutoRouter,
  parseAutoRouterTarget,
  routerModelId,
} from '../../util/ai-gateway/auto-routers';
import { autoRoutersStep } from '../../util/ai-gateway/auto-routers-output';
import {
  reportRouterReadError,
  reportRouterWriteError,
} from '../../util/ai-gateway/auto-routers-write';
import { printDeleted } from '../../util/ai-gateway/private-inference-delete';
import {
  parseLeafArguments,
  reportFailure,
  teamName,
} from '../../util/ai-gateway/private-inference-output';
import { AiGatewayRoutersAutoDeleteTelemetryClient } from '../../util/telemetry/commands/ai-gateway/routers-auto-delete';
import { routersAutoDeleteSubcommand } from './command';

export default function remove(client: Client, argv: string[]) {
  return argv.includes('--json')
    ? runWithJsonOutput(client, () => deleteRouter(client, argv, true))
    : deleteRouter(client, argv, false);
}

async function deleteRouter(client: Client, argv: string[], json: boolean) {
  const telemetry = new AiGatewayRoutersAutoDeleteTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  const parsed = parseLeafArguments(
    client,
    json,
    argv,
    routersAutoDeleteSubcommand.options
  );
  if (typeof parsed === 'number') {
    return parsed;
  }
  const { args, flags } = parsed;
  const [arg, ...extra] = args;
  telemetry.trackCliArgumentRouter(arg);
  telemetry.trackCliOptionConfirmName(flags['--confirm-name']);
  telemetry.trackCliFlagJson(flags['--json']);

  const list = autoRoutersStep(client, ['list'], 'List auto routers');
  const target = extra.length === 0 ? parseAutoRouterTarget(arg) : undefined;
  if (!target || target.kind === 'default') {
    return reportFailure(client, json, {
      reason:
        arg === undefined
          ? AGENT_REASON.MISSING_ARGUMENTS
          : AGENT_REASON.INVALID_ARGUMENTS,
      message:
        target?.kind === 'default'
          ? `Can't delete ${AUTO_ROUTER_MODEL_ID}. Vercel manages it.`
          : 'vercel ai-gateway routers auto delete takes one auto router: a name or router/<name>.',
      next: [list],
    });
  }
  if (!(await ensureTeam(client))) {
    return 1;
  }
  const team = await teamName(client);
  const { slug } = target;
  const modelId = routerModelId(slug);
  const failed = (err: unknown) =>
    reportRouterWriteError(client, json, err, {
      group: 'auto',
      verb: 'delete',
      slug,
      team,
    });

  if (!client.nonInteractive) {
    output.spinner(`Fetching ${modelId}…`);
  }
  try {
    await getAutoRouter(client, slug);
  } catch (err) {
    return reportRouterReadError(client, json, err, {
      group: 'auto',
      verb: 'delete',
      slug,
      team,
    });
  }
  output.stopSpinner();

  const approval = await requireApproval(
    client,
    routersAutoDeleteSubcommand.consequence,
    {
      kind: 'delete',
      noun: 'auto router',
      label: 'Auto Router',
      target: slug,
      team,
      effects: [
        `Deletes the auto router ${modelId}.`,
        `Requests to ${modelId} will fail.`,
      ],
    },
    flags
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  if (!client.nonInteractive) {
    output.spinner(`Deleting ${modelId}…`);
  }
  try {
    await deleteAutoRouter(client, slug);
  } catch (err) {
    return failed(err);
  }

  const remaining = { ...list, when: 'List the remaining auto routers' };
  if (json) {
    const result = {
      outcome: 'deleted',
      autoRouter: { modelId, slug },
      next: [remaining],
    };
    return writeJsonResult(client, withWarnings(result, approval.warnings));
  }
  printDeleted(client, modelId, [], remaining);
  return 0;
}
