import chalk from 'chalk';
import ms from 'ms';
import type Client from '../client';
import type { Command } from '../../commands/help';
import { AGENT_REASON } from '../agent-output-constants';
import { isInvalidTokenApiError } from '../error-recovery';
import { type APIError, isAPIError } from '../errors-ts';
import { runWithJsonOutput } from '../json-output';
import { formatAlignedLabel } from '../output/print-aligned-label';
import { remoteText } from '../output/remote-text';
import { ensureTeam } from './ensure-team';
import { type ConnectionType, isValidPrivateSlug } from './private-inference';
import {
  type Failure,
  parseLeafArguments,
  privateInferenceStep,
  readForbidden,
  reportApiError,
  reportFailure,
  teamName,
} from './private-inference-output';

/**
 * A read of one slug: `path` follows `private-inference`, `noun` names what
 * the slug selects, `action` completes "Failed to <action> <slug>", and an
 * argument that starts with `idPrefix` has exactly that prefix removed.
 */
export interface SlugLeaf {
  command: Command;
  path: string[];
  noun: string;
  action: string;
  idPrefix?: string;
}

type Flags = Record<string, unknown>;

/**
 * Parses a slug leaf strictly and checks its slug before any request, then
 * resolves the team and calls `run`. With `--json`, every outcome keeps the
 * JSON contract.
 */
export function runSlugLeaf(
  client: Client,
  argv: string[],
  leaf: SlugLeaf,
  track: (slug: string | undefined, flags: Flags) => void,
  run: (slug: string, flags: Flags, json: boolean) => Promise<number>
): Promise<number> {
  const json = argv.includes('--json');
  const go = async () => {
    const parsed = parseLeafArguments(client, json, argv, leaf.command.options);
    if (typeof parsed === 'number') {
      return parsed;
    }
    track(parsed.args[0], parsed.flags);
    const slug = readSlugArgument(client, json, parsed.args, leaf);
    if (typeof slug === 'number') {
      return slug;
    }
    if (!(await ensureTeam(client))) {
      return 1;
    }
    return run(slug, parsed.flags, json);
  };
  return json ? runWithJsonOutput(client, go) : go();
}

/** The leaf's one slug argument without `idPrefix`, or a usage error's exit code. */
export function readSlugArgument(
  client: Client,
  json: boolean,
  args: string[],
  leaf: Pick<SlugLeaf, 'path' | 'noun' | 'idPrefix'>
): string | number {
  const [arg, ...extra] = args;
  const { idPrefix } = leaf;
  const slug =
    idPrefix && arg?.startsWith(idPrefix) ? arg.slice(idPrefix.length) : arg;
  if (slug !== undefined && extra.length === 0 && isValidPrivateSlug(slug)) {
    return slug;
  }
  const name = `vercel ai-gateway private-inference ${leaf.path.join(' ')}`;
  const forms = idPrefix ? ` or ${idPrefix}<slug>` : '';
  return reportFailure(client, json, {
    reason:
      arg === undefined
        ? AGENT_REASON.MISSING_ARGUMENTS
        : AGENT_REASON.INVALID_ARGUMENTS,
    message: `${name} takes one ${leaf.noun} slug${forms}. A slug is up to 64 letters, numbers, periods, underscores, or hyphens.`,
    next: [listStep(client, leaf)],
  });
}

function listStep(client: Client, leaf: Pick<SlugLeaf, 'path' | 'noun'>) {
  const list = [leaf.path[0], 'list'];
  return privateInferenceStep(client, list, `List ${leaf.noun}s`);
}

/**
 * Reports a failed request of a slug leaf: `map` words the codes the leaf
 * documents, a 404 names the missing resource, and anything else gets the
 * shared API error copy.
 */
export async function reportSlugLeafError(
  client: Client,
  json: boolean,
  err: unknown,
  leaf: SlugLeaf,
  slug: string,
  map?: (err: APIError, data: Failure['data']) => Failure | undefined
): Promise<number> {
  if (!isAPIError(err)) {
    throw err;
  }
  const team = await teamName(client);
  const code = typeof err.code === 'string' ? { code: err.code } : {};
  const data = { httpStatus: err.status, ...code };
  const failure = !isInvalidTokenApiError(err) && map?.(err, data);
  if (failure) {
    return reportFailure(client, json, failure);
  }
  if (err.status === 404) {
    return reportFailure(client, json, {
      reason: AGENT_REASON.NOT_FOUND,
      message: `Couldn't find ${leaf.noun} ${slug} in ${team}.`,
      next: [listStep(client, leaf)],
      data,
    });
  }
  return reportApiError(client, json, err, {
    action: `${leaf.action} ${slug}`,
    forbidden: readForbidden(team),
  });
}

export const CONNECTION_TYPE_LABELS: Record<ConnectionType, string> = {
  openai: 'OpenAI Chat Completions',
  'openai-responses': 'OpenAI Responses',
  'open-responses': 'Open Responses',
  anthropic: 'Anthropic Messages',
};

/** The dashboard's name with the value, as `OpenAI Chat Completions (openai)`. */
export function formatConnectionType(compat: string): string {
  const label = CONNECTION_TYPE_LABELS[compat as ConnectionType];
  return label ? `${label} (${compat})` : remoteText(compat);
}

/** Local time with its zone and age on a terminal; ISO 8601 UTC otherwise. */
export function formatTime(client: Client, at: number): string {
  const date = new Date(at);
  if (!client.stdout.isTTY) {
    return date.toISOString();
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  const zone = date
    .toLocaleTimeString('en-US', { timeZoneName: 'short' })
    .split(' ')
    .pop();
  const age = Date.now() - at;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())} ${zone}${age < 0 ? '' : ` (${ms(age)} ago)`}`;
}

/** Aligned rows of a detail view, leaving out rows without a value. */
export function formatDetailRows(rows: Array<[string, string | undefined]>) {
  const shown = rows.filter((row): row is [string, string] => !!row[1]);
  const labelWidth = Math.max(16, ...shown.map(([label]) => label.length + 1));
  const indent = ' '.repeat(labelWidth + 2);
  // A value's later lines line up under its first.
  return shown
    .map(([label, value]) =>
      value
        .split('\n')
        .map((line, i) =>
          i
            ? indent + chalk.bold(line)
            : formatAlignedLabel(label, line, { labelWidth })
        )
        .join('\n')
    )
    .join('\n');
}
