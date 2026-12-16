import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import { canPromptOnTerminal } from '../../util/can-prompt';
import { runWithJsonOutput } from '../../util/json-output';
import { ensureTeam } from '../../util/ai-gateway/ensure-team';
import { routerModelId } from '../../util/ai-gateway/auto-routers';
import {
  checkRouterName,
  isRouterNameConflict,
  isRouterNameTaken,
  reportRouterWriteError,
  routerNameTakenPrompt,
} from '../../util/ai-gateway/auto-routers-write';
import {
  createCustomRouter,
  formatSelector,
  parseCustomRouterSlug,
  type CustomRouterInput,
} from '../../util/ai-gateway/custom-routers';
import {
  capabilitiesInput,
  parseMembers,
  printCustomRouterResult,
  selectorInput,
  validateCustomRouterSettings,
} from '../../util/ai-gateway/custom-routers-write';
import {
  customRouterReplayArgs,
  describeCapabilities,
  describeCompliance,
  describeMember,
  isSelectorSupported,
  promptCapabilities,
  promptCompliance,
  promptMembers,
  promptOptionalText,
  promptSelector,
  routerType,
  type CustomRouterDraft,
} from '../../util/ai-gateway/custom-router-guide';
import {
  aiGatewayStep,
  parseLeafArguments,
  printSteps,
  reportFailure,
  teamName,
} from '../../util/ai-gateway/private-inference-output';
import {
  confirmOrChange,
  loadRouterCatalog,
  printCanceled,
  printSummary,
} from '../../util/ai-gateway/router-prompts';
import { AiGatewayRoutersCustomCreateTelemetryClient } from '../../util/telemetry/commands/ai-gateway/routers-custom-create';
import { routersCustomCreateSubcommand } from './command';

export default function create(client: Client, argv: string[]) {
  return argv.includes('--json')
    ? runWithJsonOutput(client, () => createRouter(client, argv, true))
    : createRouter(client, argv, false);
}

async function createRouter(client: Client, argv: string[], json: boolean) {
  const telemetry = new AiGatewayRoutersCustomCreateTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  const parsed = parseLeafArguments(
    client,
    json,
    argv,
    routersCustomCreateSubcommand.options
  );
  if (typeof parsed === 'number') {
    return parsed;
  }
  const { args, flags } = parsed;
  const [arg, ...extra] = args;
  telemetry.trackCliArgumentName(arg);
  telemetry.trackCliOptionModel(flags['--model']);
  telemetry.trackCliOptionSelector(flags['--selector']);
  telemetry.trackCliOptionDisplayName(flags['--display-name']);
  telemetry.trackCliOptionDescription(flags['--description']);
  telemetry.trackCliOptionHas(flags['--has']);
  telemetry.trackCliFlagZeroDataRetention(flags['--zero-data-retention']);
  telemetry.trackCliFlagDisallowPromptTraining(
    flags['--disallow-prompt-training']
  );
  telemetry.trackCliFlagJson(flags['--json']);

  const help = aiGatewayStep(
    client,
    ['routers', 'custom', 'create', '--help'],
    'See all options'
  );
  const interactive = !json && canPromptOnTerminal(client);
  const namePrompted = arg === undefined && extra.length === 0 && interactive;
  if (namePrompted && !(await ensureTeam(client))) {
    return 1;
  }
  const promptTeam = namePrompted ? await teamName(client) : undefined;
  const name =
    promptTeam !== undefined ? await promptName(client, promptTeam) : arg;
  const slug = extra.length === 0 ? parseCustomRouterSlug(name) : undefined;
  if (!slug) {
    return reportFailure(client, json, {
      reason:
        arg === undefined
          ? AGENT_REASON.MISSING_ARGUMENTS
          : AGENT_REASON.INVALID_ARGUMENTS,
      message:
        'vercel ai-gateway routers custom create takes one name: letters, numbers, periods, underscores, or hyphens.',
      next: [help],
    });
  }
  const members = parseMembers(flags['--model'] ?? []);
  if ('failure' in members) {
    return reportFailure(client, json, { ...members.failure, next: [help] });
  }
  const membersPrompted = members.models.length === 0 && interactive;
  const guided = namePrompted || membersPrompted;
  const selector: string | undefined = flags['--selector'];
  const invalidOptions = validateCustomRouterSettings(
    `create ${routerModelId(slug)}`,
    {
      selector,
      displayName: flags['--display-name'],
      description: flags['--description'],
      has: flags['--has'],
    }
  );
  if (invalidOptions) {
    return reportFailure(client, json, { ...invalidOptions, next: [help] });
  }
  if (!guided && members.models.length === 0) {
    return reportFailure(client, json, {
      status: AGENT_STATUS.ACTION_REQUIRED,
      reason: AGENT_REASON.MISSING_ARGUMENTS,
      message: `Can't create ${routerModelId(slug)} without a member. Pass --model for each one.`,
      next: [
        aiGatewayStep(
          client,
          ['routers', 'custom', 'create', slug, '--model', '<MODEL>'],
          'Name its members'
        ),
      ],
    });
  }
  const invalid = validateCustomRouterSettings(
    `create ${routerModelId(slug)}`,
    members.models.length > 0 ? { models: members.models } : {}
  );
  if (invalid) {
    return reportFailure(client, json, { ...invalid, next: [help] });
  }
  if (!(await ensureTeam(client))) {
    return 1;
  }
  if (!namePrompted) {
    const taken = await checkRouterName(client, json, {
      group: 'custom',
      slug,
    });
    if (taken !== undefined) {
      return taken;
    }
  }
  const team = promptTeam ?? (await teamName(client));
  const draft: CustomRouterDraft = {
    displayName: flags['--display-name'],
    description: flags['--description'],
    models: members.models,
    selector,
    has: capabilitiesInput(flags['--has']) ?? [],
    zeroDataRetention: flags['--zero-data-retention'] ?? false,
    disallowPromptTraining: flags['--disallow-prompt-training'] ?? false,
  };

  if (guided) {
    return createGuided(client, {
      slug,
      team,
      draft,
      namePrompted,
      given: {
        displayName: flags['--display-name'] !== undefined,
        description: flags['--description'] !== undefined,
        models: members.models.length > 0,
        selector: selector !== undefined,
        has: flags['--has'] !== undefined,
        compliance:
          flags['--zero-data-retention'] !== undefined ||
          flags['--disallow-prompt-training'] !== undefined,
      },
    });
  }

  if (!client.nonInteractive) {
    output.spinner(`Creating ${routerModelId(slug)}…`);
  }
  try {
    const router = await createCustomRouter(client, slug, routerInput(draft));
    return printCustomRouterResult(client, json, 'created', router);
  } catch (err) {
    return reportRouterWriteError(client, json, err, {
      group: 'custom',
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
    draft: CustomRouterDraft;
    namePrompted: boolean;
    given: Record<Setting, boolean>;
  }
): Promise<number> {
  const { team, draft, namePrompted, given } = opts;
  let { slug } = opts;
  output.spinner('Fetching models…');
  const catalog = await loadRouterCatalog(client, {
    aliases: true,
    routers: true,
  })();
  output.stopSpinner();
  const typed = { displayName: false, description: false };
  const ask: Record<Setting, () => Promise<void>> = {
    displayName: async () => {
      draft.displayName = await promptOptionalText(
        client,
        'Display name?',
        draft.displayName
      );
      typed.displayName = draft.displayName !== undefined;
    },
    description: async () => {
      draft.description = await promptOptionalText(
        client,
        'Description?',
        draft.description
      );
      typed.description = draft.description !== undefined;
    },
    models: async () => {
      draft.models = await promptMembers(client, catalog, slug, draft.models);
      const { selector } = draft;
      if (
        selector &&
        !isSelectorSupported(routerType(draft.models, catalog), selector)
      ) {
        output.warning(
          `${formatSelector(selector)} doesn't work with these members.`
        );
        await ask.selector();
      }
    },
    selector: async () => {
      draft.selector = await promptSelector(
        client,
        routerType(draft.models, catalog),
        draft.selector
      );
    },
    has: async () => {
      draft.has = await promptCapabilities(client, draft.has);
    },
    compliance: async () => {
      Object.assign(draft, await promptCompliance(client, draft));
    },
  };
  for (const setting of SETTING_ORDER) {
    if (!given[setting]) await ask[setting]();
  }

  for (;;) {
    printSummary([
      ['Custom router', [routerModelId(slug)]],
      ['Display name', [draft.displayName ?? 'None']],
      ['Description', [draft.description ?? 'None']],
      ['Members', draft.models.map(describeMember)],
      ['Selector', [formatSelector(draft.selector)]],
      ['Capabilities', describeCapabilities(draft.has)],
      ['Compliance', describeCompliance(draft)],
    ]);
    const next = await confirmOrChange(
      client,
      `Create ${routerModelId(slug)}?`,
      SETTINGS.filter(setting => namePrompted || setting.value !== 'name')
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
    output.spinner(`Creating ${routerModelId(slug)}…`);
    try {
      const router = await createCustomRouter(client, slug, routerInput(draft));
      const exitCode = printCustomRouterResult(
        client,
        false,
        'created',
        router
      );
      printSteps(client, [
        aiGatewayStep(
          client,
          customRouterReplayArgs(namePrompted ? '<NAME>' : slug, draft, typed),
          'Run this again without prompts'
        ),
      ]);
      return exitCode;
    } catch (err) {
      if (namePrompted && isRouterNameConflict(err)) {
        output.stopSpinner();
        output.warning(routerNameTakenPrompt(slug, team));
        slug = await promptName(client, team);
        continue;
      }
      return reportRouterWriteError(client, false, err, {
        group: 'custom',
        verb: 'create',
        slug,
        team,
      });
    }
  }
}

function routerInput(draft: CustomRouterDraft): CustomRouterInput {
  const has = capabilitiesInput(draft.has);
  return {
    models: draft.models,
    selector: selectorInput(draft.selector) ?? undefined,
    displayName: draft.displayName,
    description: draft.description,
    ...(has && { has }),
    ...(draft.zeroDataRetention && { zeroDataRetention: true }),
    ...(draft.disallowPromptTraining && { disallowPromptTraining: true }),
  };
}

async function promptName(client: Client, team: string): Promise<string> {
  const name = await client.input.text({
    message: 'Name? Requests call it as router/<name>',
    validate: async value => {
      const slug = parseCustomRouterSlug(value.trim());
      if (slug === undefined) {
        return 'Use letters, numbers, periods, underscores, or hyphens.';
      }
      return (await isRouterNameTaken(client, slug))
        ? routerNameTakenPrompt(slug, team)
        : true;
    },
  });
  return parseCustomRouterSlug(name.trim()) ?? name.trim();
}

type Setting =
  | 'displayName'
  | 'description'
  | 'models'
  | 'selector'
  | 'has'
  | 'compliance';

const SETTING_ORDER: readonly Setting[] = [
  'displayName',
  'description',
  'models',
  'selector',
  'has',
  'compliance',
];

const SETTINGS = [
  { name: 'Name', value: 'name' },
  { name: 'Display name', value: 'displayName' },
  { name: 'Description', value: 'description' },
  { name: 'Members', value: 'models' },
  { name: 'Selector', value: 'selector' },
  { name: 'Required capabilities', value: 'has' },
  { name: 'Compliance', value: 'compliance' },
] as const;
