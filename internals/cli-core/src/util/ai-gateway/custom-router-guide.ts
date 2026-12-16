import type Client from '../client';
import { ROUTER_MODEL_PREFIX } from './auto-routers';
import {
  ROUTER_CAPABILITIES,
  formatSelector,
  memberSlug,
  type CustomRouterMember,
} from './custom-routers';
import { MAX_ROUTER_MEMBERS } from './custom-routers-write';
import {
  editList,
  isLanguageType,
  promptModel,
  type CatalogEntry,
  type ModelChoice,
} from './router-prompts';

export type CustomRouterDraft = {
  displayName?: string;
  description?: string;
  models: CustomRouterMember[];
  selector?: string;
  has: string[];
  zeroDataRetention: boolean;
  disallowPromptTraining: boolean;
};

export async function promptOptionalText(
  client: Client,
  message: string,
  current: string | undefined
): Promise<string | undefined> {
  const value = await client.input.text({
    message: `${message} Optional, press Enter to skip`,
    default: current,
  });
  return value.trim() === '' ? undefined : value.trim();
}

export function promptMembers(
  client: Client,
  catalog: readonly CatalogEntry[],
  self: string,
  members: readonly CustomRouterMember[]
): Promise<CustomRouterMember[]> {
  return editList<CustomRouterMember>(client, {
    noun: 'member',
    title: 'Members',
    items: [...members],
    min: 1,
    max: MAX_ROUTER_MEMBERS,
    movable: true,
    describe: describeMember,
    add: others =>
      promptModel(
        client,
        `Member ${others.length + 1}?`,
        memberChoices(catalog, self, others),
        []
      ),
    edit: (member, others) =>
      promptModel(
        client,
        `Replace ${memberSlug(member)} with?`,
        [
          { slug: memberSlug(member), note: 'Keep it' },
          ...memberChoices(catalog, self, others).filter(
            choice => choice.slug !== memberSlug(member)
          ),
        ],
        []
      ).then(slug => (slug === memberSlug(member) ? member : slug)),
  });
}

export function routerType(
  members: readonly CustomRouterMember[],
  catalog: readonly CatalogEntry[]
): string | undefined {
  for (const member of members) {
    const type = catalog.find(entry => entry.slug === memberSlug(member))?.type;
    if (type && type !== 'realtime') return typeGroup(type);
  }
  return undefined;
}

export function isSelectorSupported(
  type: string | undefined,
  selector: string
): boolean {
  if (selector === 'declared' || type === undefined) return true;
  return (SELECTOR_SUPPORT[type] ?? ALL_SELECTORS).includes(selector);
}

export async function promptSelector(
  client: Client,
  type: string | undefined,
  current: string | undefined
): Promise<string> {
  const supported =
    type === undefined
      ? ALL_SELECTORS
      : (SELECTOR_SUPPORT[type] ?? ALL_SELECTORS);
  if (supported.length === 0) return 'declared';
  const initial = current && supported.includes(current) ? current : 'declared';
  return client.input.select<string>({
    message: 'How should it order its members?',
    choices: SELECTORS.filter(
      ({ value }) => value === 'declared' || supported.includes(value)
    ).map(({ value, hint }) => ({
      name: `${formatSelector(value)}${value === initial ? ' (default)' : ''}`,
      value,
      description: hint,
    })),
    default: initial,
  });
}

export async function promptCapabilities(
  client: Client,
  current: readonly string[]
): Promise<string[]> {
  const picked = await client.input.checkbox<string>({
    message:
      'Required capabilities? Only members with a provider that supports every one get requests',
    choices: ROUTER_CAPABILITIES.map(capability => ({
      name: CAPABILITY_LABELS[capability],
      value: capability,
      checked: current.includes(capability),
    })),
  });
  return ROUTER_CAPABILITIES.filter(capability => picked.includes(capability));
}

export async function promptCompliance(
  client: Client,
  current: { zeroDataRetention: boolean; disallowPromptTraining: boolean }
): Promise<{ zeroDataRetention: boolean; disallowPromptTraining: boolean }> {
  const picked = await client.input.checkbox<ComplianceField>({
    message: 'Compliance? Limits which providers can handle its requests',
    choices: COMPLIANCE.map(({ field, label }) => ({
      name: label,
      value: field,
      checked: current[field],
    })),
  });
  return {
    zeroDataRetention: picked.includes('zeroDataRetention'),
    disallowPromptTraining: picked.includes('disallowPromptTraining'),
  };
}

export function describeCapabilities(has: readonly string[]): string[] {
  return has.length > 0
    ? has.map(capability => CAPABILITY_LABELS[capability] ?? capability)
    : ['None'];
}

export function describeCompliance(draft: CustomRouterDraft): string[] {
  const rows = COMPLIANCE.filter(({ field }) => draft[field]).map(
    ({ title }) => title
  );
  return rows.length > 0 ? rows : ['None'];
}

export function describeMember(member: CustomRouterMember): string {
  return typeof member === 'string' || member.effort === undefined
    ? memberSlug(member)
    : `${memberSlug(member)} ${member.effort}`;
}

export function memberArg(member: CustomRouterMember): string {
  return typeof member === 'string' || member.effort === undefined
    ? memberSlug(member)
    : `${memberSlug(member)}:${member.effort}`;
}

export function customRouterReplayArgs(
  name: string,
  draft: CustomRouterDraft,
  typed: { displayName: boolean; description: boolean }
): string[] {
  return [
    'routers',
    'custom',
    'create',
    name,
    ...draft.models.flatMap(member => ['--model', memberArg(member)]),
    ...(draft.selector && draft.selector !== 'declared'
      ? ['--selector', draft.selector]
      : []),
    ...(draft.displayName
      ? ['--display-name', typed.displayName ? '<TEXT>' : draft.displayName]
      : []),
    ...(draft.description
      ? ['--description', typed.description ? '<TEXT>' : draft.description]
      : []),
    ...draft.has.flatMap(capability => ['--has', capability]),
    ...(draft.zeroDataRetention ? ['--zero-data-retention'] : []),
    ...(draft.disallowPromptTraining ? ['--disallow-prompt-training'] : []),
  ];
}

type ComplianceField = 'zeroDataRetention' | 'disallowPromptTraining';

function memberChoices(
  catalog: readonly CatalogEntry[],
  self: string,
  others: readonly CustomRouterMember[]
): ModelChoice[] {
  const listed = others.map(memberSlug);
  const type = routerType(others, catalog);
  return catalog
    .filter(
      entry =>
        entry.type !== 'realtime' &&
        entry.slug !== `${ROUTER_MODEL_PREFIX}${self}` &&
        !listed.includes(entry.slug) &&
        (type === undefined ||
          entry.type === undefined ||
          typeGroup(entry.type) === type)
    )
    .map(entry => ({
      slug: entry.slug,
      note:
        entry.note ??
        (isLanguageType(entry.type) || !entry.type
          ? undefined
          : (TYPE_LABELS[typeGroup(entry.type)] ?? `${entry.type} model`)),
    }));
}

function typeGroup(type: string): string {
  if (type === 'evaluation') return 'decision';
  return isLanguageType(type) ? 'language' : type;
}

const ALL_SELECTORS: readonly string[] = ['cost', 'ttft', 'tps'];

const SELECTOR_SUPPORT: Record<string, readonly string[]> = {
  language: ALL_SELECTORS,
  embedding: ['cost'],
  decision: ['cost'],
  image: [],
  video: [],
  speech: [],
  transcription: [],
  reranking: [],
};

const SELECTORS = [
  { value: 'declared', hint: 'Members in the order you list them' },
  { value: 'cost', hint: 'Lowest estimated request cost first' },
  {
    value: 'ttft',
    hint: 'Fastest time to first token first, weighted by recent success rate',
  },
  {
    value: 'tps',
    hint: 'Highest tokens per second first, weighted by recent success rate',
  },
] as const;

const CAPABILITY_LABELS: Record<string, string> = {
  'implicit-caching': 'Implicit caching',
  reasoning: 'Reasoning',
  'structured-output': 'Structured output',
  'tool-use': 'Tool use',
  vision: 'Vision',
};

const COMPLIANCE: ReadonlyArray<{
  field: ComplianceField;
  title: string;
  label: string;
}> = [
  {
    field: 'zeroDataRetention',
    title: 'Zero data retention',
    label: "Zero data retention: only providers that don't retain data",
  },
  {
    field: 'disallowPromptTraining',
    title: 'Block prompt training',
    label:
      "Block prompt training: only providers that don't train on request data",
  },
];

const TYPE_LABELS: Record<string, string> = {
  embedding: 'Embedding model',
  decision: 'Decision model',
  image: 'Image model',
  video: 'Video model',
  speech: 'Speech model',
  transcription: 'Transcription model',
  reranking: 'Reranking model',
};
