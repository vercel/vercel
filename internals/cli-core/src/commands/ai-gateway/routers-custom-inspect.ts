import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { isAPIError } from '../../util/errors-ts';
import { runWithJsonOutput, writeJsonResult } from '../../util/json-output';
import { remoteText } from '../../util/output/remote-text';
import { ensureTeam } from '../../util/ai-gateway/ensure-team';
import {
  formatIntelligence,
  namedAutoRoutersEnabled,
  routerModelId,
} from '../../util/ai-gateway/auto-routers';
import {
  formatRouterStatus,
  formatSelector,
  getVirtualModelConfig,
  isAutoRouter,
  memberSlug,
  parseCustomRouterSlug,
  type CustomRouter,
} from '../../util/ai-gateway/custom-routers';
import {
  aiGatewayStep,
  formatTable,
  parseLeafArguments,
  reportApiError,
  reportFailure,
  teamName,
} from '../../util/ai-gateway/private-inference-output';
import {
  formatDetailRows,
  formatTime,
} from '../../util/ai-gateway/private-inference-inspect';
import { AiGatewayRoutersCustomInspectTelemetryClient } from '../../util/telemetry/commands/ai-gateway/routers-custom-inspect';
import { routersCustomInspectSubcommand } from './command';

export default function inspect(client: Client, argv: string[]) {
  return argv.includes('--json')
    ? runWithJsonOutput(client, () => inspectRouter(client, argv, true))
    : inspectRouter(client, argv, false);
}

async function inspectRouter(client: Client, argv: string[], json: boolean) {
  const telemetry = new AiGatewayRoutersCustomInspectTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  const parsed = parseLeafArguments(
    client,
    json,
    argv,
    routersCustomInspectSubcommand.options
  );
  if (typeof parsed === 'number') {
    return parsed;
  }
  const [arg, ...extra] = parsed.args;
  telemetry.trackCliArgumentRouter(arg);
  telemetry.trackCliFlagJson(parsed.flags['--json']);
  const listStep = aiGatewayStep(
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
        'vercel ai-gateway routers custom inspect takes one custom router: a name or router/<name>.',
      next: [listStep],
    });
  }
  if (!(await ensureTeam(client))) {
    return 1;
  }
  const team = await teamName(client);
  const modelId = routerModelId(slug);

  if (!client.nonInteractive) {
    output.spinner(`Fetching ${modelId}…`);
  }
  let router: CustomRouter;
  try {
    router = await getVirtualModelConfig(client, slug);
  } catch (err) {
    if (isAPIError(err) && err.status === 404) {
      return reportFailure(client, json, {
        reason: AGENT_REASON.NOT_FOUND,
        message: `Couldn't find custom router ${modelId} in ${team}.`,
        next: [listStep],
      });
    }
    return reportApiError(client, json, err, {
      action: `inspect ${modelId}`,
      forbidden: {
        message: `Your role on ${team} can't read custom routers.`,
        recovery: 'Ask a team owner for a role that can, such as Developer.',
      },
    });
  }
  output.stopSpinner();

  if (router.kind !== 'router' || isAutoRouter(router)) {
    const auto = router.kind === 'router';
    return reportFailure(client, json, {
      reason: AGENT_REASON.NOT_FOUND,
      message: auto
        ? `${modelId} is an auto router, not a custom router.`
        : `${slug} is a virtual model, not a custom router.`,
      next: auto
        ? namedAutoRoutersEnabled()
          ? [
              aiGatewayStep(
                client,
                ['routers', 'auto', 'inspect', slug],
                'Inspect it as an auto router'
              ),
            ]
          : []
        : [
            aiGatewayStep(
              client,
              ['virtual-models', 'inspect', slug],
              'Inspect it as a virtual model'
            ),
          ],
    });
  }

  if (json) {
    return writeJsonResult(client, { customRouter: { modelId, ...router } });
  }
  const members = router.models ?? [];
  const rated = members.some(
    member => typeof member !== 'string' && member.intelligence !== undefined
  );
  const effort = members.some(
    member => typeof member !== 'string' && Boolean(member.effort)
  );
  const details = formatDetailRows([
    ['Model ID', modelId],
    [
      'Name',
      router.displayName && router.displayName !== slug
        ? remoteText(router.displayName)
        : undefined,
    ],
    ['Description', router.description && remoteText(router.description)],
    [
      'Selector',
      formatSelector(router.selector && remoteText(router.selector)),
    ],
    ['Status', remoteText(formatRouterStatus(router))],
    ['Created', formatTime(client, router.createdAt)],
    ['Updated', formatTime(client, router.updatedAt)],
  ]);
  client.stdout.write(`${details}\n\n`);
  client.stdout.write(
    formatTable(
      client,
      [
        'Member',
        ...(rated ? ['Intelligence'] : []),
        ...(effort ? ['Effort'] : []),
      ],
      members.map(member => {
        const name = remoteText(memberSlug(member));
        const attributes = typeof member === 'string' ? { slug: name } : member;
        return [
          name,
          ...(rated
            ? [
                attributes.intelligence === undefined
                  ? ''
                  : formatIntelligence(attributes.intelligence),
              ]
            : []),
          ...(effort
            ? [attributes.effort ? remoteText(attributes.effort) : '']
            : []),
        ];
      })
    )
  );
  return 0;
}
