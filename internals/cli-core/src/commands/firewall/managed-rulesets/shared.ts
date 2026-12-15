import chalk from 'chalk';
import type Client from '../../../util/client';
import output from '../../../output-manager';
import { canPrompt } from '../../../util/can-prompt';
import { AGENT_REASON } from '../../../util/agent-output-constants';
import listFirewallConfigs from '../../../util/firewall/list-firewall-configs';
import getManagedRulesets, {
  type ManagedRulesetCatalog,
} from '../../../util/firewall/get-managed-rulesets';
import {
  managedBotTrafficWarning,
  resolveManagedBotRuleId,
} from '../../../util/firewall/managed-bot-rules';
import {
  getManagedRulesetStates,
  managedRulesetJson,
  managedRulesetName,
  MANAGED_RULESET_IDS,
  resolveManagedRulesetId,
  type ManagedRuleGroupAction,
  type ManagedRulesetState,
} from '../../../util/firewall/managed-rulesets';
import type { FirewallConfigResponse } from '../../../util/firewall/types';
import type { FirewallScope } from '../../../util/firewall/scope';
import {
  confirmAction,
  failFirewall,
  outputJson,
  withGlobalFlags,
} from '../shared';

export interface LoadedManagedRulesets {
  config: FirewallConfigResponse | null;
  catalog: ManagedRulesetCatalog;
  rulesets: ManagedRulesetState[];
  /** Whether the shown state includes unpublished changes. */
  staged: boolean;
  /**
   * `false` when the firewall itself is off, which runs no managed ruleset.
   * `null` for a project that has never had a firewall config.
   */
  firewallEnabled: boolean | null;
}

/**
 * The draft when there is one, since that is what the next publish ships.
 * `rulesetArg` naming Bot Protection lets a failed catalog request through:
 * its actions and default are known, as `rules update bot-protection` assumes.
 */
export async function loadManagedRulesets(
  client: Client,
  scope: FirewallScope,
  rulesetArg?: string
): Promise<LoadedManagedRulesets> {
  const catalogOptional =
    resolveManagedRulesetId(rulesetArg) === 'bot-protection';
  const [{ active, draft }, catalog] = await Promise.all([
    listFirewallConfigs(client, scope),
    getManagedRulesets(client, scope).catch((error: unknown) => {
      if (catalogOptional) return {} as ManagedRulesetCatalog;
      throw error;
    }),
  ]);
  const config = draft ?? active;
  return {
    config,
    catalog,
    rulesets: getManagedRulesetStates(config, catalog),
    staged: Boolean(draft && draft.changes.length > 0),
    firewallEnabled: config ? config.firewallEnabled : null,
  };
}

/**
 * The ruleset a mutation names. Prompts for it on a TTY when it is missing;
 * refuses a flagged ruleset the team does not have.
 */
export async function resolveRulesetArgument(
  client: Client,
  scope: FirewallScope,
  identifier: string | undefined,
  opts: {
    verb: 'enable' | 'disable' | 'update';
    rulesets: ManagedRulesetState[];
    /** What the prompt offers when the ruleset is omitted on a TTY. */
    choices: ManagedRulesetState[];
    json?: boolean;
  }
): Promise<ManagedRulesetState | number> {
  const { verb, rulesets, choices, json } = opts;
  const usage = `firewall managed-rulesets ${verb} <ruleset>${verb === 'update' ? ' [--group <group>] --action <action>' : ''}`;

  if (!identifier) {
    if (json || !canPrompt(client)) {
      return failFirewall(client, {
        json,
        message: `Specify a ruleset: ${rulesets.map(r => r.id).join(', ')}.`,
        reason: AGENT_REASON.MISSING_ARGUMENTS,
        fix: {
          command: usage,
          hint: `Use ${chalk.cyan(withGlobalFlags(client, usage, scope))}.`,
          when: 'replace <ruleset>',
        },
      });
    }
    if (choices.length === 0) {
      output.log(
        verb === 'disable'
          ? 'No managed rulesets are on.'
          : verb === 'enable'
            ? 'Every managed ruleset is already on.'
            : 'No managed rulesets are on. Turn one on first.'
      );
      return 0;
    }
    const id = await client.input.select({
      message: 'Ruleset?',
      choices: choices.map(r => ({ value: r.id, name: r.name })),
    });
    return choices.find(r => r.id === id) ?? 1;
  }

  // BotID isn't a managed ruleset and `list` doesn't show it, so point at the command that changes it.
  if (resolveManagedBotRuleId(identifier) === 'bot-id') {
    const command = 'firewall rules update bot-id --action <ACTION>';
    return failFirewall(client, {
      json,
      message: 'BotID is a managed bot rule, not a WAF managed ruleset.',
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      fix: {
        command,
        hint: `Use ${chalk.cyan(withGlobalFlags(client, command, scope))} to change it.`,
        when: 'change BotID instead',
      },
    });
  }

  const id = resolveManagedRulesetId(identifier);
  if (!id) {
    return failFirewall(client, {
      json,
      message: `Unknown managed ruleset "${identifier}". Use ${MANAGED_RULESET_IDS.join(', ')}.`,
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      fix: {
        command: 'firewall managed-rulesets list',
        hint: `Run ${chalk.cyan(withGlobalFlags(client, 'firewall managed-rulesets list', scope))} to see the rulesets for ${scope.displayName}.`,
        when: 'list available rulesets',
      },
    });
  }

  const ruleset = rulesets.find(r => r.id === id);
  if (!ruleset) {
    return failFirewall(client, {
      json,
      message: `${managedRulesetName(id)} isn't available for this team.`,
      reason: AGENT_REASON.NOT_FOUND,
    });
  }
  return ruleset;
}

export interface MutationWarning {
  reason: 'traffic' | 'groups_reset' | 'firewall_off';
  message: string;
}

/** The firewall itself being off means no managed ruleset runs. */
export function firewallOffWarning(
  loaded: LoadedManagedRulesets
): MutationWarning | undefined {
  if (loaded.firewallEnabled !== false) return undefined;
  return {
    reason: 'firewall_off',
    message:
      "The firewall is off for this project, so managed rulesets don't run until it's turned back on in the dashboard.",
  };
}

/**
 * Consent for a staged change. `--json` never prompts, so without `--yes` it
 * fails with the command to re-run. `--yes` alone skips the prompt that would
 * have shown the warnings, so they print as warnings instead.
 */
export async function confirmMutation(
  client: Client,
  opts: {
    question: string;
    warnings: MutationWarning[];
    yes: boolean;
    json: boolean;
    command: string;
  }
): Promise<boolean | number> {
  const details = opts.warnings.map(w => w.message).join(' ');
  if (opts.json) {
    if (opts.yes) return true;
    return failFirewall(client, {
      json: true,
      message: `${opts.question} Re-run with --yes to confirm.${details ? ` ${details}` : ''}`,
      reason: AGENT_REASON.CONFIRMATION_REQUIRED,
      fix: {
        command: `${opts.command} --json --yes`,
        hint: 'Re-run with --yes to confirm.',
        when: 're-run with --yes to confirm',
      },
    });
  }
  if (details && opts.yes) output.warning(details);
  return confirmAction(client, opts.yes, opts.question, details || undefined);
}

export function outputMutationResult(
  client: Client,
  scope: FirewallScope,
  opts: {
    ruleset: ManagedRulesetState;
    outcome: 'staged' | 'unchanged';
    warnings?: MutationWarning[];
  }
): void {
  outputJson(client, {
    managedRuleset: managedRulesetJson(opts.ruleset),
    outcome: opts.outcome,
    ...(opts.warnings?.length ? { warnings: opts.warnings } : {}),
    next: [
      ...(opts.outcome === 'staged'
        ? [
            {
              command: withGlobalFlags(client, 'firewall publish', scope),
              when: 'make the staged change live',
            },
          ]
        : []),
      {
        command: withGlobalFlags(
          client,
          'firewall managed-rulesets list',
          scope
        ),
      },
    ],
  });
}

/** What the change starts doing to live traffic, read before it's accepted. */
export function trafficWarning(
  ruleset: ManagedRulesetState,
  name: string,
  to: ManagedRuleGroupAction
): MutationWarning | undefined {
  if (to !== 'deny' && to !== 'challenge') return undefined;
  // Bot rulesets use the `rules update` wording where it has one, so a saved
  // Deny on Bot Protection or Challenge on AI Bots still warns.
  const bot =
    ruleset.id === 'bot-protection' || ruleset.id === 'ai-bots'
      ? managedBotTrafficWarning(
          ruleset.id,
          to,
          // `name` is a category when AI Bots has them.
          ruleset.groups.length > 0 ? name : undefined
        )
      : undefined;
  const message =
    bot ??
    (to === 'deny'
      ? `Publishing blocks requests that match ${name}.`
      : `Publishing challenges requests that match ${name}.`);
  return { reason: 'traffic', message };
}
