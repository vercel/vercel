import chalk from 'chalk';
import type Client from '../../../util/client';
import output from '../../../output-manager';
import { managedRulesetsListSubcommand } from '../command';
import {
  failFirewallApi,
  outputJson,
  parseSubcommandArgs,
  resolveFirewallScope,
  withGlobalFlags,
} from '../shared';
import { formatManagedRulesetsTable } from '../../../util/firewall/format-managed-rulesets';
import {
  isWholeRuleset,
  managedRulesetJson,
  suggestedGroupAction,
  suggestedRulesetAction,
} from '../../../util/firewall/managed-rulesets';
import { loadManagedRulesets } from './shared';

export default async function list(client: Client, argv: string[]) {
  const parsed = await parseSubcommandArgs(
    argv,
    managedRulesetsListSubcommand,
    client,
    'managed-rulesets list'
  );
  if (typeof parsed === 'number') return parsed;

  const scope = await resolveFirewallScope(client, parsed.flags, {
    json: Boolean(parsed.flags['--json']),
  });
  if (typeof scope === 'number') return scope;

  if (!parsed.flags['--json']) {
    output.spinner(
      `Fetching managed rulesets for ${chalk.bold(scope.displayName)}`
    );
  }

  try {
    const { rulesets, staged, firewallEnabled } = await loadManagedRulesets(
      client,
      scope
    );

    if (parsed.flags['--json']) {
      outputJson(client, {
        rulesets: rulesets.map(managedRulesetJson),
        staged,
        firewallEnabled,
      });
      return 0;
    }

    output.stopSpinner();
    if (firewallEnabled === false) {
      output.warning(
        "The firewall is off for this project, so these managed rulesets don't run until it's turned back on in the dashboard."
      );
    }
    output.print(`\n${formatManagedRulesetsTable(rulesets)}\n`);
    if (staged) {
      output.print(
        `\n  ${chalk.gray(`Includes staged changes that aren't live yet. Run ${chalk.cyan(withGlobalFlags(client, 'firewall diff', scope))} to review them.`)}\n`
      );
    }

    const steps: Array<readonly [string, string]> = rulesets.map(ruleset => {
      const group = ruleset.groups[0];
      if (!ruleset.enabled) {
        return [
          `Turn on ${ruleset.name}`,
          `firewall managed-rulesets enable ${ruleset.id}`,
        ] as const;
      }
      if (isWholeRuleset(ruleset)) {
        return [
          `Change ${ruleset.name}`,
          `firewall managed-rulesets update ${ruleset.id} --action ${suggestedRulesetAction(ruleset)}`,
        ] as const;
      }
      // On with no groups to change, so turning it off is the only step.
      if (!group) {
        return [
          `Turn off ${ruleset.name}`,
          `firewall managed-rulesets disable ${ruleset.id}`,
        ] as const;
      }
      return [
        `Change ${group.name}`,
        `firewall managed-rulesets update ${ruleset.id} --group ${group.id} --action ${suggestedGroupAction(group)}`,
      ] as const;
    });
    output.print(
      `\n  ${chalk.bold('Next steps:')}\n${steps
        .flatMap(([why, command]) => [
          chalk.dim(`  ${why}`),
          `  ${withGlobalFlags(client, command)}`,
        ])
        .join('\n')}\n\n`
    );
    return 0;
  } catch (e: unknown) {
    return failFirewallApi(client, e, {
      fallback: 'Failed to fetch managed rulesets',
      nextCommand: 'firewall managed-rulesets list',
      permissionAction: 'read firewall config',
      projectName: scope.displayName,
      timeoutJob: 'managed rulesets',
      json: Boolean(parsed.flags['--json']),
    });
  } finally {
    output.stopSpinner();
  }
}
