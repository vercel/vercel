import chalk from 'chalk';
import type Client from '../../../util/client';
import output from '../../../output-manager';
import { AGENT_REASON } from '../../../util/agent-output-constants';
import {
  managedRulesetsDisableSubcommand,
  managedRulesetsEnableSubcommand,
} from '../command';
import {
  failFirewall,
  failFirewallApi,
  failOwaspPlanGate,
  failPriorityProjectGate,
  mapFirewallApiError,
  offerAutoPublish,
  parseSubcommandArgs,
  resolveFirewallScope,
} from '../shared';
import patchFirewallDraft from '../../../util/firewall/patch-firewall-draft';
import {
  buildManagedRulesetTogglePatch,
  groupsAfterToggle,
  groupsLostOnToggle,
  isWholeRuleset,
} from '../../../util/firewall/managed-rulesets';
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

export function enable(client: Client, argv: string[]) {
  return setRulesetActive(client, argv, true);
}

export function disable(client: Client, argv: string[]) {
  return setRulesetActive(client, argv, false);
}

async function setRulesetActive(
  client: Client,
  argv: string[],
  active: boolean
): Promise<number> {
  const verb = active ? 'enable' : 'disable';
  const parsed = await parseSubcommandArgs(
    argv,
    active ? managedRulesetsEnableSubcommand : managedRulesetsDisableSubcommand,
    client,
    `managed-rulesets ${verb}`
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
      nextCommand: `firewall managed-rulesets ${verb}`,
      permissionAction: 'read firewall config',
      projectName: scope.displayName,
      timeoutJob: 'managed rulesets',
      json,
    });
  } finally {
    output.stopSpinner();
  }
  const { catalog, config, rulesets } = loaded;

  const ruleset = await resolveRulesetArgument(client, scope, parsed.args[0], {
    verb,
    rulesets,
    choices: rulesets.filter(r => r.enabled !== active),
    json,
  });
  if (typeof ruleset === 'number') return ruleset;

  if (ruleset.enabled === active) {
    if (json) {
      outputMutationResult(client, scope, { ruleset, outcome: 'unchanged' });
    } else {
      output.log(
        `No changes detected. ${ruleset.name} is already ${active ? 'on' : 'off'}.`
      );
    }
    return 0;
  }

  const after = {
    ...ruleset,
    enabled: active,
    groups: groupsAfterToggle(ruleset, catalog, config),
  };
  const warnings: MutationWarning[] = [];
  const lost = groupsLostOnToggle(ruleset, catalog, config);
  if (!active && lost.length > 0) {
    warnings.push({
      reason: 'groups_reset',
      // Machine output names groups by ID: catalog names are remote text.
      message: `Turning ${ruleset.name} off resets ${lost.map(g => (json || client.nonInteractive ? g.id : g.name)).join(', ')} to ${lost.length === 1 ? 'its default' : 'their defaults'}.`,
    });
  }
  if (active) {
    // Turning on starts the saved actions, which may challenge or block.
    if (isWholeRuleset(after)) {
      const warning = trafficWarning(after, after.name, after.action);
      if (warning) warnings.push(warning);
    } else {
      for (const to of ['deny', 'challenge'] as const) {
        const names = after.groups
          .filter(group => group.action === to)
          // Machine output names groups by ID: catalog names are remote text.
          .map(group =>
            json || client.nonInteractive ? group.id : group.name
          );
        const warning = names.length
          ? trafficWarning(after, names.join(', '), to)
          : undefined;
        if (warning) warnings.push(warning);
      }
    }
  }
  const firewallOff = active ? firewallOffWarning(loaded) : undefined;
  if (firewallOff) warnings.push(firewallOff);

  if (active && !json) {
    output.print(`\n${formatManagedRulesetPreview(after, after.groups)}\n\n`);
  }

  const confirmed = await confirmMutation(client, {
    question: `Turn ${active ? 'on' : 'off'} ${ruleset.name}?`,
    warnings,
    yes,
    json,
    command: `firewall managed-rulesets ${verb} ${ruleset.id}`,
  });
  if (typeof confirmed === 'number') return confirmed;
  if (!confirmed) {
    output.log('Canceled');
    return 0;
  }

  const toggleStamp = stamp();
  if (!json) output.spinner('Staging changes');

  try {
    await patchFirewallDraft(
      client,
      scope,
      buildManagedRulesetTogglePatch(ruleset, active)
    );
    if (json) {
      outputMutationResult(client, scope, {
        ruleset: after,
        outcome: 'staged',
        warnings,
      });
      return 0;
    }
    output.log(
      `${chalk.cyan('Success!')} ${ruleset.name} turned ${chalk.bold(active ? 'on' : 'off')} and staged ${chalk.gray(toggleStamp())}`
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
        `Failed to ${verb} ${ruleset.name}`
      ),
      nextCommand: `firewall managed-rulesets ${verb} ${ruleset.id}`,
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
