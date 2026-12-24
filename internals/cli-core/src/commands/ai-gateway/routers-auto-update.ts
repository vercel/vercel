import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { runWithJsonOutput } from '../../util/json-output';
import { ensureTeam } from '../../util/ai-gateway/ensure-team';
import {
  AUTO_ROUTER_MODEL_ID,
  getAutoRouter,
  parseAutoRouterTarget,
  routerModelId,
  updateAutoRouter,
  type AutoRouterInput,
  type AutoRouterMember,
} from '../../util/ai-gateway/auto-routers';
import { autoRoutersStep } from '../../util/ai-gateway/auto-routers-output';
import {
  parseModelOptions,
  printAutoRouterResult,
  readTierDescriptions,
  reportRouterReadError,
  reportRouterWriteError,
  validateAutoRouterSettings,
} from '../../util/ai-gateway/auto-routers-write';
import {
  type Failure,
  parseLeafArguments,
  reportFailure,
  teamName,
} from '../../util/ai-gateway/private-inference-output';
import { AiGatewayRoutersAutoUpdateTelemetryClient } from '../../util/telemetry/commands/ai-gateway/routers-auto-update';
import { routersAutoUpdateSubcommand } from './command';

export default function update(client: Client, argv: string[]) {
  return argv.includes('--json')
    ? runWithJsonOutput(client, () => updateRouter(client, argv, true))
    : updateRouter(client, argv, false);
}

async function updateRouter(client: Client, argv: string[], json: boolean) {
  const telemetry = new AiGatewayRoutersAutoUpdateTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  const parsed = parseLeafArguments(
    client,
    json,
    argv,
    routersAutoUpdateSubcommand.options
  );
  if (typeof parsed === 'number') {
    return parsed;
  }
  const { args, flags } = parsed;
  const [arg, ...extra] = args;
  telemetry.trackCliArgumentRouter(arg);
  telemetry.trackCliOptionModel(flags['--model']);
  telemetry.trackCliOptionAddModel(flags['--add-model']);
  telemetry.trackCliOptionRemoveModel(flags['--remove-model']);
  telemetry.trackCliOptionDecisionModel(flags['--decision-model']);
  telemetry.trackCliOptionPreference(flags['--preference']);
  telemetry.trackCliOptionTierDescriptions(flags['--tier-descriptions']);
  telemetry.trackCliFlagNoTierDescriptions(flags['--no-tier-descriptions']);
  telemetry.trackCliFlagJson(flags['--json']);

  const help = autoRoutersStep(client, ['update', '--help'], 'See all options');
  const usage = (message: string, rest: Partial<Failure> = {}) =>
    reportFailure(client, json, {
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message,
      next: [help],
      ...rest,
    });
  const target = extra.length === 0 ? parseAutoRouterTarget(arg) : undefined;
  if (target?.kind === 'default') {
    return usage(
      `Can't update ${AUTO_ROUTER_MODEL_ID}. Vercel manages it. Copy it into an auto router of your own.`,
      {
        next: [autoRoutersStep(client, ['create', '<NAME>'], 'Copy it')],
      }
    );
  }
  if (!target) {
    return usage(
      'vercel ai-gateway routers auto update takes one auto router: a name or router/<name>.',
      {
        reason:
          arg === undefined
            ? AGENT_REASON.MISSING_ARGUMENTS
            : AGENT_REASON.INVALID_ARGUMENTS,
      }
    );
  }
  const replace = parseModelOptions(flags['--model'] ?? []);
  const add = parseModelOptions(flags['--add-model'] ?? []);
  const remove = flags['--remove-model'] ?? [];
  if ('failure' in replace) {
    return reportFailure(client, json, { ...replace.failure, next: [help] });
  }
  if ('failure' in add) {
    return reportFailure(client, json, { ...add.failure, next: [help] });
  }
  if (replace.models.length > 0 && (add.models.length || remove.length)) {
    return usage(
      "--model replaces every target model, so it can't be combined with --add-model or --remove-model."
    );
  }
  if (flags['--tier-descriptions'] && flags['--no-tier-descriptions']) {
    return usage(
      "--tier-descriptions and --no-tier-descriptions can't be combined."
    );
  }
  const tiers = await readTierDescriptions(
    client,
    flags['--tier-descriptions']
  );
  if ('failure' in tiers) {
    return reportFailure(client, json, { ...tiers.failure, next: [help] });
  }
  const changes: AutoRouterInput = {
    models: replace.models.length > 0 ? replace.models : undefined,
    decisionModel: flags['--decision-model'],
    preference: flags['--preference'],
    tierDescriptions: flags['--no-tier-descriptions']
      ? null
      : tiers.tierDescriptions,
  };
  const invalid = validateAutoRouterSettings(
    `update ${routerModelId(target.slug)}`,
    {
      models: changes.models,
      decisionModel: changes.decisionModel,
      preference: changes.preference,
      tierDescriptions: tiers.tierDescriptions,
    }
  );
  if (invalid) {
    return reportFailure(client, json, { ...invalid, next: [help] });
  }
  const edits = add.models.length > 0 || remove.length > 0;
  if (Object.values(changes).every(value => value === undefined) && !edits) {
    return usage(
      `Can't update ${routerModelId(target.slug)}. Pass a setting to change.`
    );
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
      verb: 'update',
      slug,
      team,
    });

  if (edits) {
    if (!client.nonInteractive) {
      output.spinner(`Fetching ${modelId}…`);
    }
    let current: AutoRouterMember[];
    try {
      current = (await getAutoRouter(client, slug)).models;
    } catch (err) {
      return reportRouterReadError(client, json, err, {
        group: 'auto',
        verb: 'update',
        slug,
        team,
      });
    }
    const missing = remove.find(model => !current.some(m => m.slug === model));
    if (missing) {
      return usage(
        `Can't update ${modelId}. It has no target model ${missing}.`,
        {
          next: [
            autoRoutersStep(client, ['inspect', slug], 'See its target models'),
          ],
        }
      );
    }
    changes.models = merge(current, add.models, remove);
    const merged = validateAutoRouterSettings(`update ${modelId}`, {
      models: changes.models,
    });
    if (merged) {
      return reportFailure(client, json, {
        ...merged,
        next: [
          autoRoutersStep(client, ['inspect', slug], 'See its target models'),
        ],
      });
    }
  }

  if (!client.nonInteractive) {
    output.spinner(`Updating ${modelId}…`);
  }
  try {
    const router = await updateAutoRouter(client, slug, changes);
    return printAutoRouterResult(client, json, 'updated', router);
  } catch (err) {
    return failed(err);
  }
}

function merge(
  current: AutoRouterMember[],
  add: AutoRouterMember[],
  remove: string[]
): AutoRouterMember[] {
  const models = current.filter(member => !remove.includes(member.slug));
  for (const member of add) {
    const same = models.findIndex(
      m => m.slug === member.slug && m.effort === member.effort
    );
    if (same === -1) {
      models.push(member);
    } else {
      models[same] = member;
    }
  }
  return models;
}
