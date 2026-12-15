import type Client from '../../util/client';
import { globalCommandOptions } from '../../util/arg-common';
import { getContextName } from '../../util/get-scope';

export interface GlobalConfigListEntry {
  id: string;
  slug: string;
}

/**
 * Resolves a Global Config id (`ecfg_…`) or slug to an id by listing configs in the current team.
 */
export async function resolveGlobalConfigId(
  client: Client,
  idOrSlug: string
): Promise<string | null> {
  if (!idOrSlug) {
    return null;
  }
  if (idOrSlug.startsWith('ecfg_')) {
    return idOrSlug;
  }
  const list = await client.fetch<GlobalConfigListEntry[]>('/v1/global-config');
  const match = list.find(c => c.slug === idOrSlug);
  return match?.id ?? null;
}

/**
 * Finds a Global Config in the current team by its exact id, then by its
 * slug, so an id always wins over a store whose slug looks like one.
 */
export async function findGlobalConfig(
  client: Client,
  idOrSlug: string
): Promise<GlobalConfigListEntry | null> {
  const list = await client.fetch<GlobalConfigListEntry[]>('/v1/global-config');
  return (
    list.find(c => c.id === idOrSlug) ??
    list.find(c => c.slug === idOrSlug) ??
    null
  );
}

/**
 * What `--confirm-name` takes for a Global Config: its slug, or its id when
 * the slug isn't one plain word, so a suggested command never carries text a
 * shell could run.
 */
export function globalConfigApprovalTarget(config: GlobalConfigListEntry): {
  target: string;
  identifier: string;
} {
  return isPlainWord(config.slug)
    ? { target: config.slug, identifier: 'slug' }
    : { target: config.id, identifier: 'ID' };
}

function isPlainWord(value: string): boolean {
  return /^[A-Za-z0-9_-]+$/.test(value);
}

/** An option as `command.ts` declares it. */
interface OptionSpec {
  readonly name: string;
  readonly shorthand: string | null;
  readonly type: unknown;
}

/**
 * `argv` for an approval's next step, with the store argument after the
 * subcommand replaced by the store's ID when it was typed as something other
 * than one plain word, so a suggested command never carries text a shell could
 * run. `command`'s options say which ones take a value, so an option's value
 * that matches the store argument isn't taken for it. Returns `undefined` when
 * `argv` can be repeated as it is.
 *
 * The same search as `argvSelectingResourceId` in `integration-resource`; both
 * belong in `util/approval` once it has a shared helper.
 */
export function argvNamingGlobalConfigId(
  argv: string[],
  command: {
    readonly name: string;
    readonly aliases: readonly string[];
    readonly options: readonly OptionSpec[];
  },
  idOrSlug: string,
  config: GlobalConfigListEntry
): string[] | undefined {
  if (isPlainWord(idOrSlug) || idOrSlug === config.id) {
    return undefined;
  }
  const takesValue = new Set<string>();
  for (const option of [...globalCommandOptions, ...command.options]) {
    if (option.type !== Boolean) {
      takesValue.add(`--${option.name}`);
      if (option.shorthand) {
        takesValue.add(`-${option.shorthand}`);
      }
    }
  }
  const verbs = [command.name, ...command.aliases];
  const verb = argv.findIndex(arg => verbs.includes(arg));
  if (verb === -1) {
    return undefined;
  }
  for (let i = verb + 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      const index = argv.indexOf(idOrSlug, i + 1);
      return index === -1 ? undefined : withArg(argv, index, config.id);
    }
    if (arg.startsWith('-') && arg !== '-') {
      // `--option value` skips its value; `--option=value` is one argument.
      if (!arg.includes('=') && takesValue.has(arg)) {
        i++;
      }
      continue;
    }
    if (arg === idOrSlug) {
      return withArg(argv, i, config.id);
    }
  }
  return undefined;
}

function withArg(argv: string[], index: number, value: string): string[] {
  const replaced = [...argv];
  replaced[index] = value;
  return replaced;
}

/**
 * The team an approval preview names. A token that may manage Global Config
 * but not read its team still gets a name, so the preview never fails.
 */
export async function previewTeamName(client: Client): Promise<string> {
  try {
    return await getContextName(client, { allowOwnerLookupFallback: true });
  } catch {
    return client.config.currentTeam ?? 'the current team';
  }
}
