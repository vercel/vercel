import chalk from 'chalk';
import type Client from '../client';
import output from '../../output-manager';
import {
  AUTO_ROUTER_MODEL_ID,
  AUTO_ROUTER_TIERS,
  ROUTER_MODEL_PREFIX,
  formatPreference,
  tierLabel,
  type AutoRouterDefault,
  type AutoRouterMember,
} from './auto-routers';
import { MAX_TARGET_MODELS, MIN_TARGET_MODELS } from './auto-routers-write';
import {
  ROUTER_EFFORTS,
  describeRated,
  editList,
  isDecisionType,
  isLanguageType,
  promptModel,
  ratedArg,
  type CatalogEntry,
  type ModelChoice,
} from './router-prompts';

export type TierChoice =
  | { kind: 'builtin' }
  | { kind: 'default' }
  | { kind: 'custom'; descriptions: string[]; file?: string };

export type AutoRouterDraft = {
  start: 'auto' | 'scratch';
  models: AutoRouterMember[];
  decisionModel: string;
  preference: string;
  tiers: TierChoice;
};

export type AutoRouterGuide = {
  defaults: AutoRouterDefault;
  builtInTierDescriptions?: readonly string[];
  catalog: readonly CatalogEntry[];
};

export function promptStart(client: Client): Promise<'auto' | 'scratch'> {
  return client.input.select<'auto' | 'scratch'>({
    message: 'How do you want to start?',
    choices: [
      {
        name: `Start from ${AUTO_ROUTER_MODEL_ID} (default)`,
        value: 'auto',
        description: `Fills in each question with ${AUTO_ROUTER_MODEL_ID}'s settings. Nothing is created until you confirm.`,
      },
      {
        name: 'Start from scratch',
        value: 'scratch',
        description: 'Leaves the target models and tier descriptions empty',
      },
    ],
    default: 'auto',
  });
}

export function promptTargets(
  client: Client,
  guide: AutoRouterGuide,
  models: readonly AutoRouterMember[]
): Promise<AutoRouterMember[]> {
  const suggested = guide.defaults.models.map(member => member.slug);
  const choices: ModelChoice[] = [
    ...suggested.map(slug => ({ slug, note: `In ${AUTO_ROUTER_MODEL_ID}` })),
    ...guide.catalog
      .filter(
        entry =>
          isLanguageType(entry.type) &&
          !entry.slug.startsWith(ROUTER_MODEL_PREFIX) &&
          !suggested.includes(entry.slug)
      )
      .map(entry => ({ slug: entry.slug, note: entry.note })),
  ];
  return editList(client, {
    noun: 'target model',
    title: 'Target models',
    items: [...models],
    min: MIN_TARGET_MODELS,
    max: MAX_TARGET_MODELS,
    describe: describeRated,
    add: others =>
      promptTarget(
        client,
        guide,
        choices,
        others,
        `Target model ${others.length + 1}?`
      ),
    edit: (member, others) =>
      promptTarget(
        client,
        guide,
        choices,
        others,
        `Replace ${member.slug} with?`,
        member
      ),
  });
}

export async function promptDecisionModel(
  client: Client,
  guide: AutoRouterGuide,
  current: string
): Promise<string> {
  const published = guide.catalog
    .filter(entry => isDecisionType(entry.type))
    .map(entry => entry.slug);
  if (published.length === 0) {
    const value = await client.input.text({
      message: 'Decision model?',
      default: current,
      validate: text =>
        text.trim() !== '' ||
        'Name a decision model, like openai/gpt-6-luna-decisions.',
    });
    return value.trim();
  }
  const ordered = [current, ...published.filter(slug => slug !== current)];
  return client.input.search<string>({
    message: 'Decision model?',
    pageSize: 12,
    source: term => {
      const query = term?.trim().toLowerCase();
      return ordered
        .filter(slug => !query || slug.toLowerCase().includes(query))
        .map(slug => ({
          name: slug === current ? `${slug} (default)` : slug,
          value: slug,
        }));
    },
  });
}

export function promptPreference(
  client: Client,
  current: string
): Promise<string> {
  return client.input.select<string>({
    message: 'Preference?',
    choices: PREFERENCES.map(({ value, hint }) => ({
      name: `${formatPreference(value)}${value === current ? ' (default)' : ''}`,
      value,
      description: hint,
    })),
    default: current,
  });
}

export async function promptTierDescriptions(
  client: Client,
  guide: AutoRouterGuide,
  draft: AutoRouterDraft
): Promise<TierChoice> {
  const own = guide.defaults.tierDescriptions;
  const offerOwn = draft.start === 'auto' && own !== null && own.length > 0;
  const current =
    draft.tiers.kind === 'default' && !offerOwn ? 'builtin' : draft.tiers.kind;
  const options: Array<{ name: string; value: TierChoice['kind'] }> = [
    ...(offerOwn
      ? [
          {
            name: `Keep ${AUTO_ROUTER_MODEL_ID}'s descriptions`,
            value: 'default' as const,
          },
        ]
      : []),
    { name: "Use Vercel's built-in descriptions", value: 'builtin' },
    { name: 'Write my own', value: 'custom' },
  ];
  const kind = await client.input.select<TierChoice['kind']>({
    message: 'Tier descriptions?',
    choices: options.map(option => ({
      ...option,
      name: `${option.name}${option.value === current ? ' (default)' : ''}`,
    })),
    default: current,
  });
  if (kind !== 'custom') return { kind };
  const builtIn = guide.builtInTierDescriptions;
  const prefill =
    draft.tiers.kind === 'custom'
      ? draft.tiers.descriptions
      : draft.tiers.kind === 'default'
        ? (own ?? undefined)
        : undefined;
  const descriptions: string[] = [];
  for (const [index, tier] of AUTO_ROUTER_TIERS.entries()) {
    if (builtIn) {
      output.print(`  ${chalk.gray(`Built-in: ${builtIn[index]}`)}\n`);
    }
    const text = await client.input.text({
      message: `${tier.label} (${tier.min * 100}–${tier.max * 100})?`,
      default: prefill?.[index],
      validate: value =>
        value.trim() === ''
          ? 'Describe all four tiers, or use the built-in descriptions.'
          : value.trim().length > MAX_TIER_LENGTH
            ? `Use ${MAX_TIER_LENGTH.toLocaleString('en-US')} characters or fewer.`
            : true,
    });
    descriptions.push(text.trim());
  }
  if (
    builtIn &&
    descriptions.every((text, index) => text === builtIn[index].trim())
  ) {
    return { kind: 'builtin' };
  }
  return { kind: 'custom', descriptions };
}

export function tierDescriptionsInput(
  defaults: AutoRouterDefault,
  tiers: TierChoice
): string[] | undefined {
  if (tiers.kind === 'custom') return tiers.descriptions;
  if (tiers.kind === 'default') return defaults.tierDescriptions ?? undefined;
  return undefined;
}

export function describeTiers(tiers: TierChoice): string[] {
  if (tiers.kind === 'builtin') return ["Vercel's built-in descriptions"];
  if (tiers.kind === 'default') {
    return [`${AUTO_ROUTER_MODEL_ID}'s descriptions`];
  }
  return AUTO_ROUTER_TIERS.map(
    (tier, index) => `${tier.label}: ${tiers.descriptions[index]}`
  );
}

export function autoRouterReplayArgs(
  defaults: AutoRouterDefault,
  draft: AutoRouterDraft
): string[] {
  const all = draft.start === 'scratch';
  return [
    'create',
    '<NAME>',
    ...(all || !sameMembers(draft.models, defaults.models)
      ? draft.models.flatMap(member => ['--model', ratedArg(member)])
      : []),
    ...(all || draft.preference !== defaults.preference
      ? ['--preference', draft.preference]
      : []),
    ...(all || draft.decisionModel !== defaults.decisionModel
      ? ['--decision-model', draft.decisionModel]
      : []),
    ...(draft.tiers.kind === 'custom'
      ? ['--tier-descriptions', draft.tiers.file ?? '<FILE>']
      : []),
    ...(draft.tiers.kind === 'builtin' && defaults.tierDescriptions
      ? ['--no-tier-descriptions']
      : []),
  ];
}

type TierId = (typeof AUTO_ROUTER_TIERS)[number]['id'];

async function promptTarget(
  client: Client,
  guide: AutoRouterGuide,
  choices: readonly ModelChoice[],
  others: readonly AutoRouterMember[],
  message: string,
  current?: AutoRouterMember
): Promise<AutoRouterMember> {
  const ordered = current
    ? [
        { slug: current.slug, note: 'Keep it' },
        ...choices.filter(choice => choice.slug !== current.slug),
      ]
    : choices;
  const open = ordered.filter(choice =>
    effortOptions(guide, choice.slug, current).some(
      effort => !isTaken(others, choice.slug, effort)
    )
  );
  const slug = await promptModel(client, message, open, []);

  const currentTier = current ? tierOf(current.intelligence) : undefined;
  const tier = await client.input.select<TierId>({
    message: `Intelligence for ${slug}?`,
    choices: AUTO_ROUTER_TIERS.map(band => ({
      name: `${band.label} (${band.min * 100}–${band.max * 100})${band.id === currentTier ? ' (default)' : ''}`,
      value: band.id,
      description: `Sets the score to ${band.max * 100}, the top of the band`,
    })),
    default: currentTier,
  });
  const band =
    AUTO_ROUTER_TIERS.find(candidate => candidate.id === tier) ??
    AUTO_ROUTER_TIERS[0];
  const scoreText = await client.input.text({
    message: `Score for ${slug}, 0 to 100?`,
    default:
      current && tier === currentTier
        ? formatScore(current.intelligence)
        : String(band.max * 100),
    transformer: (value, { isFinal }) => {
      const score = parseScore(value);
      return isFinal || score === undefined
        ? value
        : `${value}  ${tierLabel(score / 100)}`;
    },
    validate: value =>
      parseScore(value) !== undefined || 'Enter a score from 0 to 100.',
  });
  const intelligence = Math.round((parseScore(scoreText) ?? 0) * 100) / 10000;

  const options = effortOptions(guide, slug, current);
  const preferred = current?.slug === slug ? (current.effort ?? '') : '';
  const fallback =
    options.find(effort => !isTaken(others, slug, effort)) ?? preferred;
  const initial = isTaken(others, slug, preferred) ? fallback : preferred;
  const effort =
    options.length === 1
      ? options[0]
      : await client.input.select<string>({
          message: `Reasoning effort for ${slug}?`,
          choices: options.map(value => ({
            name: `${value ? EFFORT_LABELS[value] : 'Model default'}${value === initial ? ' (default)' : ''}`,
            value,
            disabled: isTaken(others, slug, value)
              ? 'Already a target model'
              : undefined,
          })),
          default: initial,
        });
  return { slug, intelligence, ...(effort ? { effort } : {}) };
}

function effortOptions(
  guide: AutoRouterGuide,
  slug: string,
  current?: AutoRouterMember
): string[] {
  const entry = guide.catalog.find(candidate => candidate.slug === slug);
  const supported: readonly string[] = entry?.efforts ?? ROUTER_EFFORTS;
  const keep =
    current?.slug === slug &&
    current.effort &&
    !supported.includes(current.effort)
      ? [current.effort]
      : [];
  return [
    '',
    ...ROUTER_EFFORTS.filter(
      effort => supported.includes(effort) || keep.includes(effort)
    ),
  ];
}

function isTaken(
  others: readonly AutoRouterMember[],
  slug: string,
  effort: string
): boolean {
  return others.some(
    member => member.slug === slug && (member.effort ?? '') === effort
  );
}

function tierOf(intelligence: number): TierId {
  const score = Math.round(intelligence * 10000) / 100;
  return (
    AUTO_ROUTER_TIERS.find(band => score <= band.max * 100)?.id ?? 'frontier'
  );
}

function formatScore(intelligence: number): string {
  return String(Math.round(intelligence * 10000) / 100);
}

function parseScore(text: string): number | undefined {
  const trimmed = text.trim();
  if (!DECIMAL.test(trimmed)) return undefined;
  const score = Number(trimmed);
  return score <= 100 ? score : undefined;
}

function sameMembers(
  a: readonly AutoRouterMember[],
  b: readonly AutoRouterMember[]
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (member, index) =>
        member.slug === b[index].slug &&
        member.intelligence === b[index].intelligence &&
        (member.effort ?? '') === (b[index].effort ?? '')
    )
  );
}

const DECIMAL = /^(\d+(\.\d*)?|\.\d+)$/;
const MAX_TIER_LENGTH = 1000;

const EFFORT_LABELS: Record<string, string> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra High',
};

const PREFERENCES = [
  { value: 'balanced', hint: 'Weighs capability first, cost second.' },
  {
    value: 'cost',
    hint: 'Leans toward cheaper models, sometimes one tier below the request.',
  },
  {
    value: 'quality',
    hint: 'Picks the most capable fitting model. Cost barely matters.',
  },
] as const;
