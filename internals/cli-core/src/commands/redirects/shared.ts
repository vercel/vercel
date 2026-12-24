import type Client from '../../util/client';
import { printError } from '../../util/error';
import output from '../../output-manager';
import type { Command } from '../help';
import {
  parseSubcommandArguments,
  type ParsedSubcommandArguments,
} from '../../util/command-arguments';
import {
  getGlobalFlagsFromArgs,
  getSameSubcommandSuggestionFlags,
} from '../../util/arg-common';
import {
  outputAgentError,
  withGlobalFlags as withClientGlobalFlags,
} from '../../util/agent-output';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import type { LegacyBehavior } from '../../util/approval/types';
import { quoteShellArg } from '../../util/pagination';

export function withGlobalFlags(
  client: Client,
  commandTemplate: string
): string {
  return withClientGlobalFlags(client, commandTemplate, {
    preserveProject: true,
  });
}

/**
 * What people and scripts got before `redirects remove` and `restore` took an
 * approval: `action_required` JSON with exit 1 in non-interactive mode, exit 0
 * when they answer no, and a piped answer.
 */
export const REDIRECTS_LEGACY: LegacyBehavior = {
  stopExitCode: 1,
  stopStatus: 'action_required',
  declineExitCode: 0,
  pipedAnswer: true,
};

/**
 * Whether a stored redirects version ID can name an approval. The ID ends up
 * in a command for the operator to run, and one that would need quoting can't
 * be made safe for every shell, so such a version is refused instead.
 */
export function validateRedirectVersionIdForApproval(
  client: Client,
  id: string
): boolean {
  if (quoteShellArg(id) === id) return true;

  const message =
    'The selected redirects version has an unsafe ID and cannot be restored.';
  if (client.nonInteractive) {
    outputAgentError(
      client,
      {
        status: AGENT_STATUS.ERROR,
        reason: AGENT_REASON.INVALID_REQUEST,
        message,
      },
      1
    );
  }
  output.error(message);
  return false;
}

export async function parseSubcommandArgs(
  argv: string[],
  command: Command
): Promise<ParsedSubcommandArguments | number> {
  let parsedArgs;

  try {
    parsedArgs = parseSubcommandArguments(argv, command);
  } catch (err) {
    printError(err);
    return 2;
  }

  return parsedArgs;
}

export async function confirmAction(
  client: Client,
  skipConfirmation: boolean,
  message: string,
  details?: string
): Promise<boolean> {
  if (skipConfirmation) return true;

  if (details) {
    output.print(`  ${details}\n`);
  }

  return await client.input.confirm(message, false);
}

export function isValidUrl(url: string): boolean {
  if (url.startsWith('/')) {
    return true;
  }

  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Slice argv after `vercel` (i.e. client.argv.slice(2)) starting after the
 * given redirects subcommand name.
 */
export function getArgsAfterRedirectsSubcommand(
  fullArgs: string[],
  subcommand: string
): string[] {
  const idx = fullArgs.indexOf(subcommand);
  return idx >= 0 ? fullArgs.slice(idx + 1) : [];
}

/**
 * Returns only global/safe flags from args after a redirects subcommand.
 * Use for suggested `redirects list` / `redirects list-versions` commands.
 */
export function getRedirectGlobalFlagsOnly(
  afterSubcommandArgs: string[]
): string[] {
  return getGlobalFlagsFromArgs(afterSubcommandArgs, {
    preserveProject: true,
  });
}

/**
 * Global flags plus --yes for suggested `redirects promote` commands.
 */
export function getRedirectPromoteSuggestionFlags(
  afterSubcommandArgs: string[]
): string[] {
  const parts = getRedirectGlobalFlagsOnly(afterSubcommandArgs);
  if (!parts.some(p => p === '--yes' || p === '-y')) {
    parts.push('--yes');
  }
  return parts;
}

/**
 * Builds flag parts for suggested redirects commands (e.g. missing args or confirm).
 * Uses args after the given subcommand, keeps only flags, and optionally ensures --yes.
 * Use when building next[] commands like `redirects import <file> ...` or `redirects add <source> <dest> ...`.
 */
export function buildRedirectsSuggestionFlags(
  fullArgs: string[],
  subcommand: string,
  options: { ensureYes?: boolean } = {}
): string[] {
  const after = getArgsAfterRedirectsSubcommand(fullArgs, subcommand);
  const flagParts = getSameSubcommandSuggestionFlags(after);
  if (
    options.ensureYes !== false &&
    !flagParts.some(a => a === '--yes' || a === '-y')
  ) {
    flagParts.push('--yes');
  }
  return flagParts;
}
