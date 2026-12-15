import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { runWithJsonOutput, writeJsonResult } from '../../util/json-output';
import { ensureTeam } from '../../util/ai-gateway/ensure-team';
import {
  AUTO_ROUTER_MODEL_ID,
  MAX_AUTO_ROUTERS,
  formatPreference,
  getAutoRouterDefault,
  listAutoRouters,
  namedAutoRoutersEnabled,
  type AutoRouter,
  type AutoRouterDefault,
} from '../../util/ai-gateway/auto-routers';
import {
  autoRoutersReadForbidden,
  autoRoutersStep,
  isAutoRoutersNotEnabled,
  withModelId,
} from '../../util/ai-gateway/auto-routers-output';
import {
  formatTable,
  parseLeafArguments,
  reportApiError,
  reportFailure,
  teamName,
} from '../../util/ai-gateway/private-inference-output';
import { formatTime } from '../../util/ai-gateway/private-inference-inspect';
import { pageByName } from '../../util/ai-gateway/router-page';
import { parseListLimit, printNextPageHint } from '../../util/pagination';
import { AiGatewayRoutersAutoListTelemetryClient } from '../../util/telemetry/commands/ai-gateway/routers-auto-list';
import { routersAutoListSubcommand } from './command';

const HEADERS = ['Model ID', 'Target Models', 'Preference', 'Updated'];

export default function list(client: Client, argv: string[]) {
  return argv.includes('--json')
    ? runWithJsonOutput(client, () => listRouters(client, argv, true))
    : listRouters(client, argv, false);
}

async function listRouters(client: Client, argv: string[], json: boolean) {
  const telemetry = new AiGatewayRoutersAutoListTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  const parsed = parseLeafArguments(
    client,
    json,
    argv,
    routersAutoListSubcommand.options
  );
  if (typeof parsed === 'number') {
    return parsed;
  }
  const limitFlag = parsed.flags['--limit'];
  const next = parsed.flags['--next'];
  telemetry.trackCliOptionLimit(limitFlag);
  telemetry.trackCliOptionNext(next);
  telemetry.trackCliFlagJson(parsed.flags['--json']);
  const help = autoRoutersStep(client, ['list', '--help'], 'See all options');
  if (parsed.args.length > 0) {
    return reportFailure(client, json, {
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message: 'vercel ai-gateway routers auto list takes no arguments.',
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

  const named = namedAutoRoutersEnabled();
  if (!client.nonInteractive) {
    output.spinner(
      named ? 'Fetching auto routers…' : `Fetching ${AUTO_ROUTER_MODEL_ID}…`
    );
  }
  let defaults: AutoRouterDefault;
  let routers: AutoRouter[] | undefined;
  try {
    [defaults, routers] = await Promise.all([
      getAutoRouterDefault(client),
      named ? listAutoRouters(client).catch(unlessNotEnabled) : undefined,
    ]);
  } catch (err) {
    return reportApiError(client, json, err, {
      action: named ? 'list auto routers' : `read ${AUTO_ROUTER_MODEL_ID}`,
      forbidden: autoRoutersReadForbidden(team),
    });
  }
  output.stopSpinner();
  const listed = routers !== undefined;
  if (named && !listed && !json) {
    output.warning(
      `Team auto routers aren't enabled for ${team}, so only ${AUTO_ROUTER_MODEL_ID} is listed.`
    );
  }

  const page = pageByName(routers ?? [], router => router.slug, limit, next);
  const autoRouters = page.items.map(withModelId);
  if (json) {
    const defaultRouter = { modelId: AUTO_ROUTER_MODEL_ID, ...defaults };
    return writeJsonResult(
      client,
      listed
        ? {
            default: defaultRouter,
            autoRouters,
            limit: MAX_AUTO_ROUTERS,
            pagination: { next: page.next },
          }
        : { default: defaultRouter }
    );
  }
  if (next !== undefined && autoRouters.length === 0) {
    output.print('  No more auto routers.\n');
    return 0;
  }
  if (client.stdout.isTTY) {
    output.print(
      listed
        ? `  ${next === undefined ? `${AUTO_ROUTER_MODEL_ID} and ` : ''}${routers?.length ?? 0} of ${MAX_AUTO_ROUTERS} auto routers in ${team}\n\n`
        : `  ${AUTO_ROUTER_MODEL_ID} in ${team}\n\n`
    );
  }
  client.stdout.write(
    formatTable(client, HEADERS, [
      ...(next === undefined
        ? [
            [
              AUTO_ROUTER_MODEL_ID,
              String(defaults.models.length),
              formatPreference(defaults.preference),
              '',
            ],
          ]
        : []),
      ...autoRouters.map(router => [
        router.modelId,
        String(router.models.length),
        formatPreference(router.preference),
        formatTime(client, router.updatedAt),
      ]),
    ])
  );
  printNextPageHint(client, page.next);
  return 0;
}

function unlessNotEnabled(err: unknown): undefined {
  if (isAutoRoutersNotEnabled(err)) {
    return undefined;
  }
  throw err;
}
