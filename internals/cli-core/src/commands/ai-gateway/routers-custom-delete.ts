import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { requireApproval } from '../../util/approval';
import { runWithJsonOutput, writeJsonResult } from '../../util/json-output';
import { withWarnings } from '../../util/renamed-option';
import { ensureTeam } from '../../util/ai-gateway/ensure-team';
import {
  namedAutoRoutersEnabled,
  routerModelId,
} from '../../util/ai-gateway/auto-routers';
import {
  reportRouterReadError,
  reportRouterWriteError,
} from '../../util/ai-gateway/auto-routers-write';
import {
  deleteCustomRouter,
  getVirtualModelConfig,
  isAutoRouter,
  parseCustomRouterSlug,
} from '../../util/ai-gateway/custom-routers';
import { printDeleted } from '../../util/ai-gateway/private-inference-delete';
import {
  aiGatewayStep,
  parseLeafArguments,
  reportFailure,
  teamName,
} from '../../util/ai-gateway/private-inference-output';
import { AiGatewayRoutersCustomDeleteTelemetryClient } from '../../util/telemetry/commands/ai-gateway/routers-custom-delete';
import { routersCustomDeleteSubcommand } from './command';

export default function remove(client: Client, argv: string[]) {
  return argv.includes('--json')
    ? runWithJsonOutput(client, () => deleteRouter(client, argv, true))
    : deleteRouter(client, argv, false);
}

async function deleteRouter(client: Client, argv: string[], json: boolean) {
  const telemetry = new AiGatewayRoutersCustomDeleteTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  const parsed = parseLeafArguments(
    client,
    json,
    argv,
    routersCustomDeleteSubcommand.options
  );
  if (typeof parsed === 'number') {
    return parsed;
  }
  const { args, flags } = parsed;
  const [arg, ...extra] = args;
  telemetry.trackCliArgumentRouter(arg);
  telemetry.trackCliOptionConfirmName(flags['--confirm-name']);
  telemetry.trackCliFlagJson(flags['--json']);

  const list = aiGatewayStep(
    client,
    ['routers', 'custom', 'list'],
    'List custom routers'
  );
  const slug = extra.length === 0 ? parseCustomRouterSlug(arg) : undefined;
  if (!slug) {
    return reportFailure(client, json, {
      reason:
        arg === undefined
          ? AGENT_REASON.MISSING_ARGUMENTS
          : AGENT_REASON.INVALID_ARGUMENTS,
      message:
        'vercel ai-gateway routers custom delete takes one custom router: a name or router/<name>.',
      next: [list],
    });
  }
  if (!(await ensureTeam(client))) {
    return 1;
  }
  const team = await teamName(client);
  const modelId = routerModelId(slug);
  const failed = (err: unknown) =>
    reportRouterWriteError(client, json, err, {
      group: 'custom',
      verb: 'delete',
      slug,
      team,
    });

  if (!client.nonInteractive) {
    output.spinner(`Fetching ${modelId}…`);
  }
  let current;
  try {
    current = await getVirtualModelConfig(client, slug);
  } catch (err) {
    return reportRouterReadError(client, json, err, {
      group: 'custom',
      verb: 'delete',
      slug,
      team,
    });
  }
  output.stopSpinner();
  if (current.kind !== 'router' || isAutoRouter(current)) {
    const auto = current.kind === 'router';
    return reportFailure(client, json, {
      reason: AGENT_REASON.NOT_FOUND,
      message: `${auto ? modelId : slug} is ${auto ? 'an auto router' : 'a virtual model'}, not a custom router.`,
      next: auto
        ? namedAutoRoutersEnabled()
          ? [
              aiGatewayStep(
                client,
                ['routers', 'auto', 'delete', slug],
                'Delete it as an auto router'
              ),
            ]
          : []
        : [list],
    });
  }

  const approval = await requireApproval(
    client,
    routersCustomDeleteSubcommand.consequence,
    {
      kind: 'delete',
      noun: 'custom router',
      label: 'Custom Router',
      target: slug,
      team,
      effects: [
        `Deletes the custom router ${modelId}.`,
        `Requests to ${modelId} will fail.`,
        'It stays archived in vercel ai-gateway routers custom list.',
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
    await deleteCustomRouter(client, slug);
  } catch (err) {
    return failed(err);
  }

  if (json) {
    const result = {
      outcome: 'deleted',
      customRouter: { modelId, virtualModelSlug: slug },
      next: [list],
    };
    return writeJsonResult(client, withWarnings(result, approval.warnings));
  }
  printDeleted(client, modelId, [], {
    ...list,
    when: 'List the remaining custom routers',
  });
  return 0;
}
