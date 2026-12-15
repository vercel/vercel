import chalk from 'chalk';
import table from '../output/table';
import output from '../../output-manager';
import {
  budgetPauses,
  formatUsd,
  formatUsdWhole,
  percentUsed,
  type Budget,
  type BudgetAlert,
} from './api';
import type { ScopeNames } from './scope-names';

export function webhookLabel(budget: Pick<Budget, 'webhook'>): string {
  if (!budget.webhook) {
    return '—';
  }
  return budget.webhook.url ?? 'configured (unavailable)';
}

/** The `type` and `name` cells: what the budget covers, by name or else by id. */
function scopeCells(
  budget: Pick<Budget | BudgetAlert, 'scope' | 'scopeId'>,
  names?: ScopeNames
): [string, string] {
  const { scope, scopeId } = budget;
  return [scope, scopeId ? (names?.get(scopeId) ?? scopeId) : '—'];
}

/**
 * Same table `ls`, `set`, and inspect use. Each budget scope has its own
 * spend, so `spentFor` returns one row's spend in dollars, or `null` when it
 * couldn't be loaded. Without `spentFor` the table has no spend columns.
 */
export function printBudgetsTable(
  budgets: Budget[],
  spentFor?: (budget: Budget) => number | null,
  names?: ScopeNames
): string {
  const spendHeaders = spentFor ? ['spent', 'used'] : [];
  const spendAlign: ('l' | 'r')[] = spentFor ? ['r', 'r'] : [];
  return `${table(
    [
      [
        'type',
        'name',
        'amount',
        ...spendHeaders,
        'status',
        'pause',
        'webhook',
      ].map(header => chalk.gray(header)),
      ...budgets.map(budget => {
        const spendCells: string[] = [];
        if (spentFor) {
          const spent = spentFor(budget);
          const used = percentUsed(spent, budget.amount);
          spendCells.push(
            spent === null ? '—' : formatUsd(spent),
            used === null ? '—' : `${used}%`
          );
        }
        return [
          ...scopeCells(budget, names),
          formatUsdWhole(budget.amount),
          ...spendCells,
          budget.status,
          budgetPauses(budget) ? 'yes' : 'no',
          webhookLabel(budget),
        ];
      }),
    ],
    { align: ['l', 'l', 'r', ...spendAlign, 'l', 'l', 'l'], hsep: 4 }
  ).replace(/^/gm, '  ')}\n\n`;
}

export function warnUnavailableWebhooks(budgets: Budget[]) {
  if (budgets.some(budget => budget.webhook && budget.webhook.url === null)) {
    output.warn(
      'A webhook is configured, but its URL could not be loaded. That is not the same as having no webhook.'
    );
  }
}

/** `2026-10-14 18:05 UTC`, so alert history reads the same on every machine. */
export function formatAlertTime(ms: number): string {
  if (!Number.isFinite(ms)) {
    return '—';
  }
  return `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** `spent` is a USD decimal string; print it as-is if it does not parse. */
function formatUsdString(value: string): string {
  const dollars = Number(value);
  return Number.isFinite(dollars) ? formatUsd(dollars) : value;
}

export function alertThresholdLabel(
  alert: Pick<BudgetAlert, 'threshold'>
): string {
  return `${alert.threshold.percent}%`;
}

export function alertActionsLabel(
  alert: Pick<BudgetAlert, 'threshold'>
): string {
  const { sendNotifications, triggerWebhook, pauseUsage } = alert.threshold;
  const actions = [
    sendNotifications && 'notify',
    triggerWebhook && 'webhook',
    pauseUsage && 'pause',
  ].filter(Boolean);
  return actions.length > 0 ? actions.join(', ') : '—';
}

/** Shared by `budgets alerts` and the recent-alerts tail in inspect. */
export function printBudgetAlertsTable(
  alerts: BudgetAlert[],
  names?: ScopeNames
): string {
  return `${table(
    [
      [
        'date',
        'type',
        'name',
        'threshold',
        'spent',
        'budget amount',
        'actions configured',
      ].map(header => chalk.gray(header)),
      ...alerts.map(alert => [
        formatAlertTime(alert.triggeredAt),
        ...scopeCells(alert, names),
        alertThresholdLabel(alert),
        formatUsdString(alert.spent),
        formatUsdWhole(alert.budgetAmount),
        alertActionsLabel(alert),
      ]),
    ],
    { align: ['l', 'l', 'l', 'r', 'r', 'r', 'l'], hsep: 4 }
  ).replace(/^/gm, '  ')}\n\n`;
}
