import type Client from '../client';
import { buildCommandWithGlobalFlags } from '../agent-output';
import { getCommandName, packageName } from '../pkg-name';
import type { BudgetOwner } from './api';

/**
 * Suggest a budgets command pinned to the team this mutation already resolved,
 * plus safe globals (`--cwd`, `--non-interactive`). Argv `--scope` is ignored
 * so a stale default team cannot be inspected or retried against. An
 * organization is already named by the subcommand's `--organization`, so it
 * gets no `--scope`.
 */
export function scopedBudgetCommand(
  client: Client,
  owner: BudgetOwner,
  subcommand: string
): string {
  return getCommandName(scopedBudgetSubcommand(client, owner, subcommand));
}

function scopedBudgetSubcommand(
  client: Client,
  owner: BudgetOwner,
  subcommand: string
): string {
  const full = buildCommandWithGlobalFlags(
    client.argv,
    owner.type === 'organization'
      ? subcommand
      : `--scope ${owner.slug} ${subcommand}`,
    packageName,
    {
      prependGlobalFlags: true,
      excludeFlags: ['--scope', '-S', '--team', '-T'],
    }
  );
  return full.slice(packageName.length + 1);
}
