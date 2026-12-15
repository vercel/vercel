import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { canPromptOnTerminal } from '../../util/can-prompt';
import { runWithJsonOutput } from '../../util/json-output';
import { ensureTeam } from '../../util/ai-gateway/ensure-team';
import {
  AUTO_ROUTER_MODEL_ID,
  RESERVED_AUTO_ROUTER_NAMES,
  createAutoRouter,
  getAutoRouterDefaults,
  isReservedAutoRouterSlug,
  parseAutoRouterTarget,
  formatPreference,
  routerModelId,
  type AutoRouterDefault,
  type AutoRouterInput,
} from '../../util/ai-gateway/auto-routers';
import {
  autoRoutersReadForbidden,
  autoRoutersStep,
} from '../../util/ai-gateway/auto-routers-output';
import {
  checkRouterName,
  isRouterNameConflict,
  isRouterNameTaken,
  parseModelOptions,
  printAutoRouterResult,
  readTierDescriptions,
  reportRouterWriteError,
  routerNameTakenPrompt,
  validateAutoRouterSettings,
} from '../../util/ai-gateway/auto-routers-write';
import {
  autoRouterReplayArgs,
  describeTiers,
  promptDecisionModel,
  promptPreference,
  promptStart,
  promptTargets,
  promptTierDescriptions,
  tierDescriptionsInput,
  type AutoRouterDraft,
  type AutoRouterGuide,
} from '../../util/ai-gateway/auto-router-guide';
import {
  parseLeafArguments,
  printSteps,
  reportApiError,
  reportFailure,
  teamName,
} from '../../util/ai-gateway/private-inference-output';
import {
  confirmOrChange,
  describeRated,
  loadRouterCatalog,
  printCanceled,
  printSummary,
} from '../../util/ai-gateway/router-prompts';
import { AiGatewayRoutersAutoCreateTelemetryClient } from '../../util/telemetry/commands/ai-gateway/routers-auto-create';
import { routersAutoCreateSubcommand } from './command';

export default function create(client: Client, argv: string[]) {
  return argv.includes('--json')
    ? runWithJsonOutput(client, () => createRouter(client, argv, true))
    : createRouter(client, argv, false);
}

async function createRouter(client: Client, argv: string[], json: boolean) {
  const telemetry = new AiGatewayRoutersAutoCreateTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  const parsed = parseLeafArguments(
    client,
    json,
    argv,
    routersAutoCreateSubcommand.options
  );
  if (typeof parsed === 'number') {
    return parsed;
  }
  const { args, flags } = parsed;
  const [arg, ...extra] = args;
  telemetry.trackCliArgumentName(arg);
  telemetry.trackCliOptionModel(flags['--model']);
  telemetry.trackCliOptionDecisionModel(flags['--decision-model']);
  telemetry.trackCliOptionPreference(flags['--preference']);
  telemetry.trackCliOptionTierDescriptions(flags['--tier-descriptions']);
  telemetry.trackCliFlagNoTierDescriptions(flags['--no-tier-descriptions']);
  telemetry.trackCliFlagJson(flags['--json']);

  const help = autoRoutersStep(client, ['create', '--help'], 'See all options');
  const guided =
    arg === undefined &&
    extra.length === 0 &&
    !json &&
    canPromptOnTerminal(client);
  if (guided && !(await ensureTeam(client))) {
    return 1;
  }
  const promptTeam = guided ? await teamName(client) : undefined;
  const name =
    promptTeam !== undefined ? await promptName(client, promptTeam) : arg;
  const target = extra.length === 0 ? parseAutoRouterTarget(name) : undefined;
  if (target?.kind === 'default') {
    return reportFailure(client, json, {
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message: `Can't create ${AUTO_ROUTER_MODEL_ID}. Vercel manages it. Name an auto router of your own.`,
      next: [
        autoRoutersStep(client, ['create', '<NAME>'], 'Copy it into your own'),
      ],
    });
  }
  if (!target) {
    return reportFailure(client, json, {
      reason:
        arg === undefined
          ? AGENT_REASON.MISSING_ARGUMENTS
          : AGENT_REASON.INVALID_ARGUMENTS,
      message:
        'vercel ai-gateway routers auto create takes one name: up to 64 letters, numbers, periods, underscores, or hyphens.',
      next: [help],
    });
  }
  if (isReservedAutoRouterSlug(target.slug)) {
    return reportFailure(client, json, {
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message: `Can't create ${routerModelId(target.slug)}. ${RESERVED_AUTO_ROUTER_NAMES}`,
      next: [help],
    });
  }
  const builtInTiers = flags['--no-tier-descriptions'] ?? false;
  if (flags['--tier-descriptions'] && builtInTiers) {
    return reportFailure(client, json, {
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message:
        "--tier-descriptions and --no-tier-descriptions can't be combined.",
      next: [help],
    });
  }
  const models = parseModelOptions(flags['--model'] ?? []);
  if ('failure' in models) {
    return reportFailure(client, json, { ...models.failure, next: [help] });
  }
  const tiers = await readTierDescriptions(
    client,
    flags['--tier-descriptions']
  );
  if ('failure' in tiers) {
    return reportFailure(client, json, { ...tiers.failure, next: [help] });
  }
  const invalid = validateAutoRouterSettings(
    `create ${routerModelId(target.slug)}`,
    {
      ...(models.models.length > 0 && { models: models.models }),
      decisionModel: flags['--decision-model'],
      preference: flags['--preference'],
      tierDescriptions: tiers.tierDescriptions,
    }
  );
  if (invalid) {
    return reportFailure(client, json, { ...invalid, next: [help] });
  }
  if (!(await ensureTeam(client))) {
    return 1;
  }
  const team = promptTeam ?? (await teamName(client));
  const { slug } = target;
  if (!guided) {
    const taken = await checkRouterName(client, json, { group: 'auto', slug });
    if (taken !== undefined) {
      return taken;
    }
  }

  const decisionModel = flags['--decision-model'];
  const preference = flags['--preference'];
  const needsDefaults =
    guided || models.models.length === 0 || !decisionModel || !preference;
  let defaults: AutoRouterDefault | undefined;
  let builtInTierDescriptions: string[] | undefined;
  if (needsDefaults) {
    if (!client.nonInteractive) {
      output.spinner(`Fetching ${AUTO_ROUTER_MODEL_ID}…`);
    }
    try {
      ({ defaults, builtInTierDescriptions } =
        await getAutoRouterDefaults(client));
    } catch (err) {
      return reportApiError(client, json, err, {
        action: `read ${AUTO_ROUTER_MODEL_ID}`,
        forbidden: autoRoutersReadForbidden(team),
      });
    }
  }

  if (guided && defaults) {
    return createGuided(client, {
      slug,
      team,
      defaults,
      builtInTierDescriptions,
      flagged: {
        models: models.models,
        decisionModel,
        preference,
        tierDescriptions: tiers.tierDescriptions,
        tierFile: flags['--tier-descriptions'],
        builtInTiers,
      },
    });
  }

  if (!client.nonInteractive) {
    output.spinner(`Creating ${routerModelId(slug)}…`);
  }
  try {
    const router = await createAutoRouter(client, slug, {
      models:
        models.models.length > 0 ? models.models : (defaults?.models ?? []),
      decisionModel: decisionModel ?? defaults?.decisionModel ?? '',
      preference: preference ?? defaults?.preference ?? '',
      ...(tiers.tierDescriptions
        ? { tierDescriptions: tiers.tierDescriptions }
        : !builtInTiers &&
          defaults?.tierDescriptions && {
            tierDescriptions: defaults.tierDescriptions,
          }),
    });
    return printAutoRouterResult(client, json, 'created', router);
  } catch (err) {
    return reportRouterWriteError(client, json, err, {
      group: 'auto',
      verb: 'create',
      slug,
      team,
    });
  }
}

async function createGuided(
  client: Client,
  opts: {
    slug: string;
    team: string;
    defaults: AutoRouterDefault;
    builtInTierDescriptions?: string[];
    flagged: {
      models: AutoRouterDraft['models'];
      decisionModel?: string;
      preference?: string;
      tierDescriptions?: string[];
      tierFile?: string;
      builtInTiers: boolean;
    };
  }
): Promise<number> {
  const { team, defaults, flagged } = opts;
  let { slug } = opts;
  output.spinner('Fetching models…');
  const catalog = await loadRouterCatalog(client, {
    aliases: true,
    routers: false,
  })();
  output.stopSpinner();
  const guide: AutoRouterGuide = {
    defaults,
    builtInTierDescriptions: opts.builtInTierDescriptions,
    catalog,
  };
  const given = {
    models: flagged.models.length > 0,
    decisionModel: flagged.decisionModel !== undefined,
    preference: flagged.preference !== undefined,
    tiers: flagged.tierDescriptions !== undefined || flagged.builtInTiers,
  };
  const start = Object.values(given).every(Boolean)
    ? 'auto'
    : await promptStart(client);
  const draft: AutoRouterDraft = {
    start,
    models: given.models
      ? flagged.models
      : start === 'auto'
        ? defaults.models
        : [],
    decisionModel: flagged.decisionModel ?? defaults.decisionModel,
    preference: flagged.preference ?? defaults.preference,
    tiers: flagged.builtInTiers
      ? { kind: 'builtin' }
      : flagged.tierDescriptions
        ? {
            kind: 'custom',
            descriptions: flagged.tierDescriptions,
            file: flagged.tierFile,
          }
        : start === 'auto' && defaults.tierDescriptions
          ? { kind: 'default' }
          : { kind: 'builtin' },
  };
  const ask = {
    models: async () => {
      draft.models = await promptTargets(client, guide, draft.models);
    },
    decisionModel: async () => {
      draft.decisionModel = await promptDecisionModel(
        client,
        guide,
        draft.decisionModel
      );
    },
    preference: async () => {
      draft.preference = await promptPreference(client, draft.preference);
    },
    tiers: async () => {
      draft.tiers = await promptTierDescriptions(client, guide, draft);
    },
  };
  for (const key of [
    'models',
    'decisionModel',
    'preference',
    'tiers',
  ] as const) {
    if (!given[key]) await ask[key]();
  }

  for (;;) {
    printSummary([
      ['Auto router', [routerModelId(slug)]],
      ['Target models', draft.models.map(describeRated)],
      ['Decision model', [draft.decisionModel]],
      ['Preference', [formatPreference(draft.preference)]],
      ['Tiers', describeTiers(draft.tiers)],
    ]);
    const next = await confirmOrChange(
      client,
      `Create ${routerModelId(slug)}?`,
      SETTINGS
    );
    if (next === 'cancel') {
      return printCanceled();
    }
    if (next === 'name') {
      slug = await promptName(client, team);
      continue;
    }
    if (next !== 'create') {
      await ask[next]();
      continue;
    }
    const tierDescriptions = tierDescriptionsInput(defaults, draft.tiers);
    const input: AutoRouterInput = {
      models: draft.models,
      decisionModel: draft.decisionModel,
      preference: draft.preference,
      ...(tierDescriptions && { tierDescriptions }),
    };
    output.spinner(`Creating ${routerModelId(slug)}…`);
    try {
      const router = await createAutoRouter(client, slug, input);
      const exitCode = printAutoRouterResult(client, false, 'created', router);
      printSteps(client, [
        autoRoutersStep(
          client,
          autoRouterReplayArgs(defaults, draft),
          'Run this again without prompts'
        ),
      ]);
      return exitCode;
    } catch (err) {
      if (isRouterNameConflict(err)) {
        output.stopSpinner();
        output.warning(routerNameTakenPrompt(slug, team));
        slug = await promptName(client, team);
        continue;
      }
      return reportRouterWriteError(client, false, err, {
        group: 'auto',
        verb: 'create',
        slug,
        team,
      });
    }
  }
}

async function promptName(client: Client, team: string): Promise<string> {
  const name = await client.input.text({
    message: 'Name? Requests call it as router/<name>',
    validate: async value => {
      const target = parseAutoRouterTarget(value.trim());
      if (target?.kind === 'default') {
        return `${AUTO_ROUTER_MODEL_ID} is Vercel's. Name an auto router of your own.`;
      }
      if (target?.kind !== 'router') {
        return 'Use up to 64 letters, numbers, periods, underscores, or hyphens.';
      }
      if (isReservedAutoRouterSlug(target.slug)) {
        return RESERVED_AUTO_ROUTER_NAMES;
      }
      return (await isRouterNameTaken(client, target.slug))
        ? routerNameTakenPrompt(target.slug, team)
        : true;
    },
  });
  const target = parseAutoRouterTarget(name.trim());
  return target?.kind === 'router' ? target.slug : name.trim();
}

const SETTINGS = [
  { name: 'Name', value: 'name' },
  { name: 'Target models', value: 'models' },
  { name: 'Decision model', value: 'decisionModel' },
  { name: 'Preference', value: 'preference' },
  { name: 'Tier descriptions', value: 'tiers' },
] as const;
