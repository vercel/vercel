import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { isAPIError } from '../../util/errors-ts';
import { runWithJsonOutput, writeJsonResult } from '../../util/json-output';
import { remoteText } from '../../util/output/remote-text';
import { ensureTeam } from '../../util/ai-gateway/ensure-team';
import {
  AUTO_ROUTER_MODEL_ID,
  AUTO_ROUTER_TIERS,
  formatIntelligence,
  formatPreference,
  getAutoRouter,
  getAutoRouterDefault,
  namedAutoRoutersEnabled,
  parseAutoRouterTarget,
  providerFamilies,
  routerModelId,
  tierLabel,
  type AutoRouter,
  type AutoRouterDefault,
} from '../../util/ai-gateway/auto-routers';
import {
  autoRoutersReadForbidden,
  autoRoutersStep,
  isAutoRoutersNotEnabled,
  reportAutoRoutersNotEnabled,
} from '../../util/ai-gateway/auto-routers-output';
import {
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
import { AiGatewayRoutersAutoInspectTelemetryClient } from '../../util/telemetry/commands/ai-gateway/routers-auto-inspect';
import { routersAutoInspectSubcommand } from './command';

const MEMBER_HEADERS = ['Target Model', 'Tier', 'Intelligence', 'Effort'];

export default function inspect(client: Client, argv: string[]) {
  return argv.includes('--json')
    ? runWithJsonOutput(client, () => inspectRouter(client, argv, true))
    : inspectRouter(client, argv, false);
}

async function inspectRouter(client: Client, argv: string[], json: boolean) {
  const telemetry = new AiGatewayRoutersAutoInspectTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  const parsed = parseLeafArguments(
    client,
    json,
    argv,
    routersAutoInspectSubcommand.options
  );
  if (typeof parsed === 'number') {
    return parsed;
  }
  const [arg, ...extra] = parsed.args;
  telemetry.trackCliArgumentRouter(arg);
  telemetry.trackCliFlagJson(parsed.flags['--json']);
  const named = namedAutoRoutersEnabled();
  const listStep = autoRoutersStep(
    client,
    ['list'],
    named ? 'List auto routers' : `Show ${AUTO_ROUTER_MODEL_ID}`
  );
  const parsedTarget =
    extra.length === 0 ? parseAutoRouterTarget(arg) : undefined;
  const target =
    named || parsedTarget?.kind === 'default' ? parsedTarget : undefined;
  if (!target) {
    return reportFailure(client, json, {
      reason:
        arg === undefined
          ? AGENT_REASON.MISSING_ARGUMENTS
          : AGENT_REASON.INVALID_ARGUMENTS,
      message: named
        ? `vercel ai-gateway routers auto inspect takes one auto router: ${AUTO_ROUTER_MODEL_ID}, a name, or router/<name>. A name is up to 64 letters, numbers, periods, underscores, or hyphens.`
        : `vercel ai-gateway routers auto inspect takes ${AUTO_ROUTER_MODEL_ID}.`,
      next: [listStep],
    });
  }
  if (!(await ensureTeam(client))) {
    return 1;
  }
  const team = await teamName(client);
  const modelId =
    target.kind === 'default'
      ? AUTO_ROUTER_MODEL_ID
      : routerModelId(target.slug);

  if (!client.nonInteractive) {
    output.spinner(`Fetching ${modelId}…`);
  }
  let router: AutoRouterDefault | AutoRouter;
  try {
    router =
      target.kind === 'default'
        ? await getAutoRouterDefault(client)
        : await getAutoRouter(client, target.slug);
  } catch (err) {
    if (isAPIError(err) && err.status === 404 && target.kind === 'router') {
      return reportFailure(client, json, {
        reason: AGENT_REASON.NOT_FOUND,
        message: `Couldn't find auto router ${modelId} in ${team}.`,
        next: [listStep],
      });
    }
    if (target.kind === 'router' && isAutoRoutersNotEnabled(err)) {
      return reportAutoRoutersNotEnabled(client, json, {
        action: `inspect ${modelId}`,
        team,
      });
    }
    return reportApiError(client, json, err, {
      action: `inspect ${modelId}`,
      forbidden: autoRoutersReadForbidden(team),
    });
  }
  output.stopSpinner();

  if (json) {
    return writeJsonResult(client, { autoRouter: { modelId, ...router } });
  }
  const managed = 'providerOnly' in router ? router : undefined;
  const owned = 'slug' in router ? router : undefined;
  const tiers = router.tierDescriptions
    ? router.tierDescriptions
        .map(
          (text, i) =>
            `${AUTO_ROUTER_TIERS[i]?.label ?? `Tier ${i + 1}`}: ${remoteText(text)}`
        )
        .join('\n')
    : 'Vercel built-in';
  const details = formatDetailRows([
    ['Model ID', modelId],
    ['Managed By', managed && 'Vercel'],
    [
      'Started From',
      owned && `Vercel default, version ${owned.defaultVersion}`,
    ],
    ['Decision Model', remoteText(router.decisionModel)],
    ['Preference', formatPreference(remoteText(router.preference))],
    ['Tier Descriptions', tiers],
    [
      'Providers',
      managed &&
        providerFamilies(managed.providerOnly).map(remoteText).join(', '),
    ],
    ['Created', owned && formatTime(client, owned.createdAt)],
    ['Updated', owned && formatTime(client, owned.updatedAt)],
  ]);
  client.stdout.write(`${details}\n\n`);
  client.stdout.write(
    formatTable(
      client,
      MEMBER_HEADERS,
      router.models.map(member => [
        member.slug,
        tierLabel(member.intelligence),
        formatIntelligence(member.intelligence),
        member.effort ?? '',
      ])
    )
  );
  return 0;
}
