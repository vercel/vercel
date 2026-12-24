import type Client from '../client';
import output from '../../output-manager';
import { formatAlignedLabel } from '../output/print-aligned-label';
import {
  type AutoRouterMember,
  ROUTER_MODEL_PREFIX,
  tierLabel,
} from './auto-routers';
import { isAutoRouter, listCustomRouters, memberSlug } from './custom-routers';
import { listModels, type Model } from './models';
import { listVirtualModels } from './virtual-models';

export const ROUTER_EFFORTS = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
] as const;

export type CatalogEntry = {
  slug: string;
  note?: string;
  type?: string;
  efforts?: readonly string[];
};

export type ModelChoice = { slug: string; note?: string };

export function loadRouterCatalog(
  client: Client,
  include: { aliases: boolean; routers: boolean }
): () => Promise<CatalogEntry[]> {
  let catalog: Promise<CatalogEntry[]> | undefined;
  return () => {
    catalog ??= Promise.all([
      listModels(client).catch(() => []),
      include.aliases
        ? listVirtualModels(client).catch(() => [])
        : Promise.resolve([]),
      include.routers
        ? listCustomRouters(client).catch(() => [])
        : Promise.resolve([]),
    ]).then(([models, virtualModels, routers]) => {
      const bySlug = new Map(models.map(model => [model.id, model]));
      const types = new Map<string, string | undefined>(
        models.map(model => [model.id, model.type])
      );
      const aliases = virtualModels
        .filter(
          model =>
            !model.deleted &&
            model.status !== 'archived' &&
            (model.kind === undefined || model.kind === 'alias')
        )
        .map(model => {
          const target = model.modelSlug
            ? bySlug.get(model.modelSlug)
            : undefined;
          const slug = `vmc/${model.virtualModelSlug}`;
          types.set(slug, target?.type);
          return {
            slug,
            note: 'Virtual model',
            type: target?.type,
            efforts: target ? supportedEfforts(target) : undefined,
          };
        });
      const live = routers.filter(
        router => !router.deleted && router.status !== 'archived'
      );
      const routerModels = new Map(
        live.map(router => [
          router.virtualModelSlug,
          (router.models ?? []).map(memberSlug),
        ])
      );
      const routerType = (
        slug: string,
        seen: ReadonlySet<string>
      ): string | undefined => {
        for (const member of routerModels.get(slug) ?? []) {
          const nested = member.startsWith(ROUTER_MODEL_PREFIX)
            ? member.slice(ROUTER_MODEL_PREFIX.length)
            : undefined;
          const type =
            nested === undefined || !routerModels.has(nested)
              ? types.get(member)
              : seen.has(nested)
                ? undefined
                : routerType(nested, new Set([...seen, nested]));
          if (type) return type;
        }
        return undefined;
      };
      return [
        ...aliases,
        ...live.map(router => ({
          slug: `${ROUTER_MODEL_PREFIX}${router.virtualModelSlug}`,
          note: isAutoRouter(router) ? 'Auto router' : 'Router',
          type: isAutoRouter(router)
            ? 'language'
            : routerType(
                router.virtualModelSlug,
                new Set([router.virtualModelSlug])
              ),
        })),
        ...models.map(model => ({
          slug: model.id,
          type: model.type,
          efforts: supportedEfforts(model),
        })),
      ];
    });
    return catalog;
  };
}

export function isLanguageType(type: string | undefined): boolean {
  return type === undefined || LANGUAGE_TYPES.includes(type);
}

export function isDecisionType(type: string | undefined): boolean {
  return type === 'decision' || type === 'evaluation';
}

export async function promptModel(
  client: Client,
  message: string,
  choices: readonly ModelChoice[],
  exclude: readonly string[]
): Promise<string> {
  const available = choices.filter(choice => !exclude.includes(choice.slug));
  if (available.length === 0) {
    return (
      await client.input.text({
        message,
        validate: value =>
          value.trim() === ''
            ? 'Name a model, like openai/gpt-6.1-sol.'
            : exclude.includes(value.trim())
              ? `${value.trim()} is already listed.`
              : true,
      })
    ).trim();
  }
  return client.input.search<string>({
    message,
    pageSize: 12,
    source: term => {
      const query = term?.trim().toLowerCase();
      return available
        .filter(choice => !query || choice.slug.toLowerCase().includes(query))
        .map(choice => ({
          name: choice.note ? `${choice.slug}  ${choice.note}` : choice.slug,
          value: choice.slug,
        }));
    },
  });
}

export async function editList<T>(
  client: Client,
  opts: {
    noun: string;
    title: string;
    items: T[];
    min: number;
    max: number;
    describe: (item: T) => string;
    add: (others: readonly T[]) => Promise<T>;
    edit: (item: T, others: readonly T[]) => Promise<T>;
    movable?: boolean;
  }
): Promise<T[]> {
  const items = [...opts.items];
  const { noun, min, max } = opts;
  while (items.length < min) {
    items.push(await opts.add(items));
  }
  for (;;) {
    printSummary([
      [opts.title, items.map((item, i) => `${i + 1}. ${opts.describe(item)}`)],
    ]);
    const action = await client.input.select<ListAction>({
      message: `Change the ${noun}s?`,
      choices: [
        {
          name: `No, keep ${items.length === 1 ? `this ${noun}` : `these ${items.length}`} (default)`,
          value: 'done',
        },
        {
          name: `Add a ${noun}`,
          value: 'add',
          disabled: items.length >= max ? `Up to ${max} ${noun}s` : undefined,
        },
        { name: `Edit a ${noun}`, value: 'edit' },
        {
          name: `Remove a ${noun}`,
          value: 'remove',
          disabled:
            items.length <= min
              ? `At least ${min} ${min === 1 ? noun : `${noun}s`}`
              : undefined,
        },
        ...(opts.movable && items.length > 1
          ? [{ name: `Move a ${noun}`, value: 'move' as const }]
          : []),
      ],
      default: 'done',
    });
    if (action === 'done') return items;
    if (action === 'add') {
      items.push(await opts.add(items));
      continue;
    }
    const index = await pickItem(
      client,
      `Which ${noun}?`,
      items,
      opts.describe
    );
    if (index === undefined) continue;
    const others = items.filter((_, i) => i !== index);
    if (action === 'edit') {
      items[index] = await opts.edit(items[index], others);
    } else if (action === 'remove') {
      items.splice(index, 1);
    } else {
      const position = await client.input.select<number>({
        message: `Move ${opts.describe(items[index])} to?`,
        choices: items.map((_, i) => ({
          name: `Position ${i + 1}${i === index ? ' (current)' : ''}`,
          value: i,
        })),
        default: index,
      });
      const [moved] = items.splice(index, 1);
      items.splice(position, 0, moved);
    }
  }
}

export async function confirmOrChange<S extends string>(
  client: Client,
  question: string,
  settings: ReadonlyArray<{ name: string; value: S }>
): Promise<S | 'create' | 'cancel'> {
  if (await client.input.confirm(question, true)) return 'create';
  const next = await client.input.select<S | 'cancel'>({
    message: 'What do you want to change?',
    choices: [
      ...settings,
      { name: 'Nothing, cancel without creating', value: 'cancel' },
    ],
  });
  return next;
}

export function printCanceled(): number {
  output.print('  Canceled. Nothing was changed.\n');
  return 130;
}

export function ratedArg(member: AutoRouterMember): string {
  const score = Math.round(member.intelligence * 10000) / 100;
  return `${member.slug}=${score}${member.effort ? `:${member.effort}` : ''}`;
}

export function describeRated(member: AutoRouterMember): string {
  const score = Math.round(member.intelligence * 10000) / 100;
  return `${member.slug} (${tierLabel(member.intelligence)} ${score}${member.effort ? `, ${member.effort} effort` : ''})`;
}

export function printSummary(rows: Array<[string, string[]]>): void {
  output.print('\n');
  for (const [label, values] of rows) {
    values.forEach((value, index) => {
      output.print(`${formatAlignedLabel(index === 0 ? label : '', value)}\n`);
    });
  }
  output.print('\n');
}

type ListAction = 'done' | 'add' | 'edit' | 'remove' | 'move';

const LANGUAGE_TYPES: readonly string[] = ['language', 'chat', 'code'];

async function pickItem<T>(
  client: Client,
  message: string,
  items: readonly T[],
  describe: (item: T) => string
): Promise<number | undefined> {
  const picked = await client.input.select<number>({
    message,
    choices: [
      ...items.map((item, i) => ({
        name: `${i + 1}. ${describe(item)}`,
        value: i,
      })),
      { name: 'Back', value: -1 },
    ],
  });
  return picked === -1 ? undefined : picked;
}

function supportedEfforts(model: Model): readonly string[] {
  const effort = model.reasoning_options?.find(
    option => option.type === 'effort'
  );
  return (effort?.values ?? []).filter(value =>
    (ROUTER_EFFORTS as readonly string[]).includes(value)
  );
}
