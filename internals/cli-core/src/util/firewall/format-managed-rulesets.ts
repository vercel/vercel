import chalk from 'chalk';
import { ACTION_COLORS } from './format-utils';
import {
  formatManagedRuleGroupAction,
  isWholeRuleset,
  type ManagedRuleGroupAction,
  type ManagedRuleGroupState,
  type ManagedRulesetState,
} from './managed-rulesets';

function colorGroupAction(action: ManagedRuleGroupAction): string {
  const label = formatManagedRuleGroupAction(action);
  if (action === 'off') return chalk.dim(label);
  const color = ACTION_COLORS[action];
  return color ? color(label) : label;
}

interface Row {
  name: string;
  /** Uncolored, for padding. */
  label: string;
  value: string;
  id: string;
}

function rulesetRows(
  ruleset: ManagedRulesetState,
  groups: ManagedRuleGroupState[] | null
): Row[] {
  // A ruleset without groups shows its own action, as a group row does.
  const action: ManagedRuleGroupAction | null = !ruleset.enabled
    ? 'off'
    : isWholeRuleset(ruleset)
      ? ruleset.action
      : null;
  const label = action ? formatManagedRuleGroupAction(action) : 'On';
  return [
    {
      name: ruleset.name,
      label,
      value: action ? colorGroupAction(action) : chalk.green(label),
      id: ruleset.id,
    },
    ...(groups ?? []).map(group => ({
      name: `  ${group.name}`,
      label: formatManagedRuleGroupAction(group.action),
      value: colorGroupAction(group.action),
      id: group.id,
    })),
  ];
}

function renderRows(rows: Row[]): string[] {
  const gap = 3;
  const nameWidth = Math.max('Name'.length, ...rows.map(r => r.name.length));
  const valueWidth = Math.max(
    'Action'.length,
    ...rows.map(r => r.label.length)
  );
  return [
    `  ${chalk.dim('Name'.padEnd(nameWidth + gap))}${chalk.dim('Action'.padEnd(valueWidth + gap))}${chalk.dim('ID')}`,
    ...rows.map(row => {
      // Padded off the uncolored label, since the color codes carry no width.
      const pad = ' '.repeat(Math.max(0, valueWidth + gap - row.label.length));
      return `  ${row.name.padEnd(nameWidth + gap)}${row.value}${pad}${chalk.dim(row.id)}`;
    }),
  ];
}

/**
 * Every ruleset, with its groups indented beneath it while it is on. An off
 * ruleset runs none of its groups, so listing them would read as active.
 */
export function formatManagedRulesetsTable(
  rulesets: ManagedRulesetState[]
): string {
  const rows = rulesets.flatMap(ruleset =>
    rulesetRows(ruleset, ruleset.enabled ? ruleset.groups : null)
  );
  return [
    `  ${chalk.bold('WAF Managed Rulesets')}`,
    '',
    ...renderRows(rows),
  ].join('\n');
}

/** One ruleset with the given groups, for a confirmation preview. */
export function formatManagedRulesetPreview(
  ruleset: ManagedRulesetState,
  groups: ManagedRuleGroupState[]
): string {
  return renderRows(rulesetRows(ruleset, ruleset.enabled ? groups : null)).join(
    '\n'
  );
}
