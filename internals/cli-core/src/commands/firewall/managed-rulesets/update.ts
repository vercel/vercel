import chalk from 'chalk';
import type Client from '../../../util/client';
import output from '../../../output-manager';
import { canPrompt } from '../../../util/can-prompt';
import { AGENT_REASON } from '../../../util/agent-output-constants';
import { managedRulesetsUpdateSubcommand } from '../command';
import {
  failFirewall,
  failFirewallApi,
  failOwaspPlanGate,
  failPriorityProjectGate,
  mapFirewallApiError,
  offerAutoPublish,
  parseSubcommandArgs,
  resolveFirewallScope,
  withGlobalFlags,
} from '../shared';
import patchFirewallDraft from '../../../util/firewall/patch-firewall-draft';
import {
  aiBotsGroupAction,
  getAiBotsCategoryActionAfterEdit,
  getAiBotsCategoryActionForEdit,
} from '../../../util/firewall/ai-bots';
import {
  aiBotsEnableWarning,
  buildManagedBotPatch,
} from '../../../util/firewall/managed-bot-rules';
import {
  buildManagedRuleGroupPatch,
  formatManagedRuleGroupAction,
  isWholeRuleset,
  managedRuleGroupArg,
  parseManagedRuleGroupAction,
  type ManagedRuleGroupAction,
  type ManagedRuleGroupState,
  type ManagedRulesetState,
  type WholeRuleset,
} from '../../../util/firewall/managed-rulesets';
import type { FirewallConfigPatch } from '../../../util/firewall/types';
import type { FirewallScope } from '../../../util/firewall/scope';
import { formatManagedRulesetPreview } from '../../../util/firewall/format-managed-rulesets';
import stamp from '../../../util/output/stamp';
import {
  confirmMutation,
  firewallOffWarning,
  loadManagedRulesets,
  outputMutationResult,
  resolveRulesetArgument,
  trafficWarning,
  type LoadedManagedRulesets,
  type MutationWarning,
} from './shared';

export default async function update(client: Client, argv: string[]) {
  const parsed = await parseSubcommandArgs(
    argv,
    managedRulesetsUpdateSubcommand,
    client,
    'managed-rulesets update'
  );
  if (typeof parsed === 'number') return parsed;
  const json = Boolean(parsed.flags['--json']);
  const yes = Boolean(parsed.flags['--yes']);

  const scope = await resolveFirewallScope(client, parsed.flags, { json });
  if (typeof scope === 'number') return scope;

  if (!json) {
    output.spinner(
      `Fetching managed rulesets for ${chalk.bold(scope.displayName)}`
    );
  }
  let loaded: LoadedManagedRulesets;
  try {
    loaded = await loadManagedRulesets(client, scope, parsed.args[0]);
  } catch (e: unknown) {
    return failFirewallApi(client, e, {
      fallback: 'Failed to fetch managed rulesets',
      nextCommand: 'firewall managed-rulesets update',
      permissionAction: 'read firewall config',
      projectName: scope.displayName,
      timeoutJob: 'managed rulesets',
      json,
    });
  } finally {
    output.stopSpinner();
  }

  const ruleset = await resolveRulesetArgument(client, scope, parsed.args[0], {
    verb: 'update',
    rulesets: loaded.rulesets,
    choices: loaded.rulesets.filter(
      r => editableWhileOff(r) || (r.enabled && r.groups.length > 0)
    ),
    json,
  });
  if (typeof ruleset === 'number') return ruleset;

  // Editing the groups of a ruleset that is off would turn it on too,
  // skipping the plan check `enable` goes through.
  if (!ruleset.enabled && !editableWhileOff(ruleset)) {
    const command = `firewall managed-rulesets enable ${ruleset.id}`;
    return failFirewall(client, {
      message: `${ruleset.name} is off. Turn it on before changing its rule groups.`,
      // The arguments are valid; the remote state blocks it.
      reason: AGENT_REASON.CONFLICT,
      fix: {
        command,
        hint: `Run ${chalk.cyan(withGlobalFlags(client, command, scope))} first.`,
        when: 'turn the ruleset on first',
      },
      json,
    });
  }

  const flags = {
    group: parsed.flags['--group'] as string | undefined,
    action: parsed.flags['--action'] as string | undefined,
  };
  const change = isWholeRuleset(ruleset)
    ? await resolveRulesetChange(client, scope, ruleset, flags, json)
    : await resolveGroupChange(client, scope, loaded, ruleset, flags, json);
  if (typeof change === 'number') return change;
  return stageChange(client, scope, loaded, change, { json, yes });
}

/** As in the dashboard: Off is an action, or a category edit turns it on. No plan check to skip. */
function editableWhileOff(ruleset: ManagedRulesetState): boolean {
  return isWholeRuleset(ruleset) || ruleset.id === 'ai-bots';
}

interface Change {
  ruleset: ManagedRulesetState;
  after: ManagedRulesetState;
  /** What the change is to: a rule group, or the ruleset itself. */
  name: string;
  /** `name`, or the group ID in machine output: catalog names are remote text. */
  label: string;
  from: ManagedRuleGroupAction;
  to: ManagedRuleGroupAction;
  patch: FirewallConfigPatch;
  command: string;
  /** Whether the prompts already printed the ruleset. */
  previewShown: boolean;
  warnings?: MutationWarning[];
  /** Turns the ruleset on, so it's a change even when the action matches. */
  turnsOn?: boolean;
}

interface ChangeFlags {
  group?: string;
  action?: string;
}

/** One action for the whole ruleset: Off turns it off, any other action turns it on. */
async function resolveRulesetChange(
  client: Client,
  scope: FirewallScope,
  ruleset: WholeRuleset,
  flags: ChangeFlags,
  json: boolean
): Promise<Change | number> {
  // Echo --action only when valid, so the suggested command runs.
  const flagAction = flags.action
    ? parseManagedRuleGroupAction(ruleset, flags.action)
    : undefined;
  const usage = `firewall managed-rulesets update ${ruleset.id} --action ${flagAction && 'action' in flagAction ? flagAction.action : '<action>'}`;
  if (flags.group) {
    return failFirewall(client, {
      message: `${ruleset.name} has no rule groups. Set --action alone.`,
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      fix: {
        command: usage,
        hint: `Use ${chalk.cyan(withGlobalFlags(client, usage, scope))}.`,
        when: 'drop --group',
      },
      json,
    });
  }

  let rawAction = flags.action;
  const previewShown = !rawAction;
  if (!rawAction) {
    if (json || !canPrompt(client)) {
      return failFirewall(client, {
        message: `Specify --action (${[...ruleset.actions, 'off'].join(', ')}) for ${ruleset.name}.`,
        reason: AGENT_REASON.MISSING_ARGUMENTS,
        fix: {
          command: usage,
          hint: `Use ${chalk.cyan(withGlobalFlags(client, usage, scope))}.`,
          when: 'set --action',
        },
        json,
      });
    }
    output.print(`\n${formatManagedRulesetPreview(ruleset, [])}\n\n`);
    rawAction = await client.input.select({
      message: 'Action?',
      choices: [...ruleset.actions, 'off' as const].map(action => ({
        value: action,
        name: formatManagedRuleGroupAction(action),
      })),
    });
  }

  const parsedAction = parseManagedRuleGroupAction(ruleset, rawAction);
  if ('error' in parsedAction) {
    const command = `firewall managed-rulesets update ${ruleset.id} --action <action>`;
    return failFirewall(client, {
      message: parsedAction.error,
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      fix: {
        command,
        hint: `Use ${chalk.cyan(withGlobalFlags(client, command, scope))}.`,
        when: 'set a valid --action',
      },
      json,
    });
  }
  const to = parsedAction.action;
  return {
    ruleset,
    after:
      to === 'off'
        ? { ...ruleset, enabled: false }
        : { ...ruleset, enabled: true, action: to },
    name: ruleset.name,
    label: ruleset.name,
    from: ruleset.enabled ? ruleset.action : 'off',
    to,
    patch: buildManagedBotPatch(ruleset.id, to),
    command: `firewall managed-rulesets update ${ruleset.id} --action ${to}`,
    previewShown,
  };
}

async function resolveGroupChange(
  client: Client,
  scope: FirewallScope,
  loaded: LoadedManagedRulesets,
  ruleset: ManagedRulesetState,
  flags: ChangeFlags,
  json: boolean
): Promise<Change | number> {
  if (ruleset.groups.length === 0) {
    return failFirewall(client, {
      message: `${ruleset.name} has no rule groups to change.`,
      reason: AGENT_REASON.NOT_FOUND,
      json,
    });
  }

  const groupIds = ruleset.groups.map(group => group.id).join(', ');
  const saved = loaded.config?.managedRules?.ai_bots;
  // Any category edit turns AI Bots on in the API, Off included.
  const aiBotsOff = ruleset.id === 'ai-bots' && !ruleset.enabled;
  // While AI Bots is off, compare against what the edit keeps, not what
  // `enable` would run: an unsaved category is Off until then.
  const currentAction = (group: ManagedRuleGroupState) =>
    aiBotsOff
      ? aiBotsGroupAction(
          getAiBotsCategoryActionForEdit(saved, group.ruleGroupId)
        )
      : group.action;
  const actionChoices: ManagedRuleGroupAction[] = [...ruleset.actions, 'off'];
  let rawGroup = flags.group;
  let rawAction = flags.action;
  const prompting = !rawGroup || !rawAction;
  if (prompting) {
    if (json || !canPrompt(client)) {
      const command = `firewall managed-rulesets update ${ruleset.id} --group ${rawGroup ?? '<group>'} --action ${rawAction ?? '<action>'}`;
      return failFirewall(client, {
        message: `Specify ${[!rawGroup && `--group (${groupIds})`, !rawAction && `--action (${actionChoices.join(', ')})`].filter(Boolean).join(' and ')} for ${ruleset.name}.`,
        reason: AGENT_REASON.MISSING_ARGUMENTS,
        fix: {
          command,
          hint: `Use ${chalk.cyan(withGlobalFlags(client, command, scope))}.`,
          when: 'set --group and --action',
        },
        json,
      });
    }
    output.print(
      `\n${formatManagedRulesetPreview(ruleset, ruleset.groups)}\n\n`
    );
  }

  if (!rawGroup) {
    rawGroup = await client.input.select({
      message: 'Rule group?',
      choices: ruleset.groups.map(group => ({
        value: group.id,
        name: `${group.name} — ${formatManagedRuleGroupAction(currentAction(group))}${aiBotsOff ? ' (AI Bots is off)' : ''}`,
      })),
    });
  }
  const group = ruleset.groups.find(
    item => item.id === managedRuleGroupArg(rawGroup ?? '')
  );
  if (!group) {
    return failFirewall(client, {
      message: `Invalid rule group "${rawGroup}" for ${ruleset.name}. Use ${groupIds}.`,
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      json,
    });
  }

  if (!rawAction) {
    rawAction = await client.input.select({
      message: 'Action?',
      choices: actionChoices.map(action => ({
        value: action,
        name: formatManagedRuleGroupAction(action),
      })),
    });
  }
  const parsedAction = parseManagedRuleGroupAction(ruleset, rawAction);
  if ('error' in parsedAction) {
    const command = `firewall managed-rulesets update ${ruleset.id} --group ${group.id} --action <action>`;
    return failFirewall(client, {
      message: parsedAction.error,
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      fix: {
        command,
        hint: `Use ${chalk.cyan(withGlobalFlags(client, command, scope))}.`,
        when: 'set a valid --action',
      },
      json,
    });
  }
  const action = parsedAction.action;
  // A category edit turns AI Bots on, and the API fills in the others the way
  // `firewall rules update` previews them.
  // Machine output names categories by ID: catalog names are remote text.
  const machine = json || client.nonInteractive;
  const enableWarning = aiBotsOff
    ? aiBotsEnableWarning(
        saved,
        machine
          ? ruleset.groups.map(item => ({ ...item, name: item.id }))
          : ruleset.groups,
        group
      )
    : undefined;
  return {
    ruleset,
    after: {
      ...ruleset,
      enabled: true,
      groups: ruleset.groups.map(item =>
        item.id === group.id
          ? { ...item, action }
          : aiBotsOff
            ? {
                ...item,
                action: aiBotsGroupAction(
                  getAiBotsCategoryActionAfterEdit(saved, item.ruleGroupId)
                ),
              }
            : item
      ),
    },
    name: group.name,
    label: machine ? group.id : group.name,
    from: currentAction(group),
    to: action,
    patch: buildManagedRuleGroupPatch(ruleset.id, group, action),
    command: `firewall managed-rulesets update ${ruleset.id} --group ${group.id} --action ${action}`,
    // The prompt showed the state before; turning AI Bots on changes the
    // other categories too, so show the state after.
    previewShown: prompting && !aiBotsOff,
    warnings: enableWarning
      ? [{ reason: 'traffic', message: enableWarning }]
      : undefined,
    turnsOn: aiBotsOff && action !== 'off',
  };
}

async function stageChange(
  client: Client,
  scope: FirewallScope,
  loaded: LoadedManagedRulesets,
  change: Change,
  { json, yes }: { json: boolean; yes: boolean }
): Promise<number> {
  const { ruleset, after, label, to } = change;
  if (to === change.from && !change.turnsOn) {
    if (json) {
      outputMutationResult(client, scope, { ruleset, outcome: 'unchanged' });
    } else {
      output.log(
        `No changes detected. ${change.name} is already ${formatManagedRuleGroupAction(to)}.`
      );
    }
    return 0;
  }

  if (!change.previewShown && !json) {
    output.print(`\n${formatManagedRulesetPreview(after, after.groups)}\n\n`);
  }

  const warnings = [
    trafficWarning(ruleset, label, to),
    ...(change.warnings ?? []),
    firewallOffWarning(loaded),
  ].filter((w): w is MutationWarning => w !== undefined);
  const confirmed = await confirmMutation(client, {
    question: `Save ${label} → ${formatManagedRuleGroupAction(to)}?`,
    warnings,
    yes,
    json,
    command: change.command,
  });
  if (typeof confirmed === 'number') return confirmed;
  if (!confirmed) {
    output.log('Canceled');
    return 0;
  }

  const updateStamp = stamp();
  if (!json) output.spinner('Staging changes');

  try {
    await patchFirewallDraft(client, scope, change.patch);
    if (json) {
      outputMutationResult(client, scope, {
        ruleset: after,
        outcome: 'staged',
        warnings,
      });
      return 0;
    }
    output.log(
      `${chalk.cyan('Success!')} ${change.name} updated to ${chalk.bold(formatManagedRuleGroupAction(to))} and staged ${chalk.gray(updateStamp())}`
    );
  } catch (e: unknown) {
    output.stopSpinner();
    const owasp = failOwaspPlanGate(client, e, scope, json);
    if (owasp !== null) return owasp;
    const priority = failPriorityProjectGate(client, e, scope, { json });
    if (priority !== null) return priority;
    return failFirewall(client, {
      message: mapFirewallApiError(
        e,
        scope,
        'Failed to stage managed ruleset changes'
      ),
      nextCommand: change.command,
      reason: AGENT_REASON.API_ERROR,
      json,
    });
  }

  // Outside the try: the change is staged, so a failed or aborted publish
  // prompt is not a staging failure.
  return offerAutoPublish(client, scope, loaded.staged, {
    skipPrompts: yes,
  });
}
