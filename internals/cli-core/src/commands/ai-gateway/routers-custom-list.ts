import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { runWithJsonOutput, writeJsonResult } from '../../util/json-output';
import { remoteText } from '../../util/output/remote-text';
import { ensureTeam } from '../../util/ai-gateway/ensure-team';
import { routerModelId } from '../../util/ai-gateway/auto-routers';
import {
  MAX_CUSTOM_ROUTERS,
  formatRouterStatus,
  formatSelector,
  listCustomRouters,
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
import { formatTime } from '../../util/ai-gateway/private-inference-inspect';
import { pageByName } from '../../util/ai-gateway/router-page';
import { parseListLimit, printNextPageHint } from '../../util/pagination';
import { AiGatewayRoutersCustomListTelemetryClient } from '../../util/telemetry/commands/ai-gateway/routers-custom-list';
import { routersCustomListSubcommand } from './command';

const HEADERS = ['Model ID', 'Selector', 'Members', 'Status', 'Updated'];

export default function list(client: Client, argv: string[]) {
  return argv.includes('--json')
    ? runWithJsonOutput(client, () => listRouters(client, argv, true))
    : listRouters(client, argv, false);
}

async function listRouters(client: Client, argv: string[], json: boolean) {
  const telemetry = new AiGatewayRoutersCustomListTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  const parsed = parseLeafArguments(
    client,
    json,
    argv,
    routersCustomListSubcommand.options
  );
  if (typeof parsed === 'number') {
    return parsed;
  }
  const limitFlag = parsed.flags['--limit'];
  const next = parsed.flags['--next'];
  telemetry.trackCliOptionLimit(limitFlag);
  telemetry.trackCliOptionNext(next);
  telemetry.trackCliFlagJson(parsed.flags['--json']);
  const help = aiGatewayStep(
    client,
    ['routers', 'custom', 'list', '--help'],
    'See all options'
  );
  if (parsed.args.length > 0) {
    return reportFailure(client, json, {
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message: 'vercel ai-gateway routers custom list takes no arguments.',
      next: [help],
    });
  }
  let limit: number;
  try {
    limit = parseListLimit(limitFlag);
  } catch (err) {
    return reportFailure(client, json, {
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message: (err as Error).message,
      next: [help],
    });
  }
  if (!(await ensureTeam(client))) {
    return 1;
  }
  const team = await teamName(client);

  if (!client.nonInteractive) {
    output.spinner('Fetching custom routers…');
  }
  let routers: CustomRouter[];
  try {
    routers = await listCustomRouters(client);
  } catch (err) {
    return reportApiError(client, json, err, {
      action: 'list custom routers',
      forbidden: {
        message: `Your role on ${team} can't read custom routers.`,
        recovery: 'Ask a team owner for a role that can, such as Developer.',
      },
    });
  }
  output.stopSpinner();

  const page = pageByName(
    routers,
    router => router.virtualModelSlug,
    limit,
    next
  );
  const customRouters = page.items.map(router => ({
    modelId: routerModelId(router.virtualModelSlug),
    ...router,
  }));
  if (json) {
    return writeJsonResult(client, {
      customRouters,
      limit: MAX_CUSTOM_ROUTERS,
      pagination: { next: page.next },
    });
  }
  if (customRouters.length === 0) {
    output.print(
      next === undefined
        ? `  No custom routers in ${team}.\n`
        : '  No more custom routers.\n'
    );
    return 0;
  }
  if (client.stdout.isTTY) {
    output.print(
      `  ${routers.length} of ${MAX_CUSTOM_ROUTERS} custom routers in ${team}\n\n`
    );
  }
  client.stdout.write(
    formatTable(
      client,
      HEADERS,
      customRouters.map(router => [
        router.modelId,
        formatSelector(router.selector && remoteText(router.selector)),
        String(router.models?.length ?? 0),
        remoteText(formatRouterStatus(router)),
        formatTime(client, router.updatedAt),
      ])
    )
  );
  printNextPageHint(client, page.next);
  return 0;
}
