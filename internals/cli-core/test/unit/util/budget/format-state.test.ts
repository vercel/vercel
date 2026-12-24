import { describe, expect, it } from 'vitest';
import stripAnsi from 'strip-ansi';
import {
  alertActionsLabel,
  formatAlertTime,
  printBudgetAlertsTable,
} from '../../../../src/util/budget/format-state';
import type { BudgetAlert } from '../../../../src/util/budget/api';

const threshold = {
  percent: 100,
  amount: '500.00',
  sendNotifications: false,
  triggerWebhook: false,
  pauseUsage: false,
};

function alert(overrides: Partial<BudgetAlert> = {}): BudgetAlert {
  return {
    id: 'alert_1',
    budgetId: 'budget_1',
    ownerId: 'team_1',
    scope: 'team',
    scopeId: 'team_1',
    triggeredAt: Date.UTC(2026, 9, 14, 18, 5),
    period: { start: Date.UTC(2026, 9, 1), end: Date.UTC(2026, 10, 1) },
    budgetAmount: 500,
    spent: '512.25',
    threshold,
    ...overrides,
  };
}

describe('budget alert formatting', () => {
  it.each([
    [{}, '—'],
    [{ sendNotifications: true }, 'notify'],
    [
      { sendNotifications: true, triggerWebhook: true, pauseUsage: true },
      'notify, webhook, pause',
    ],
  ])('labels the actions %j as %s', (actions, label) => {
    expect(alertActionsLabel({ threshold: { ...threshold, ...actions } })).toBe(
      label
    );
  });

  it('prints times in UTC, and a dash for an unusable time', () => {
    expect(formatAlertTime(Date.UTC(2026, 9, 14, 18, 5))).toBe(
      '2026-10-14 18:05 UTC'
    );
    expect(formatAlertTime(Number.NaN)).toBe('—');
  });

  it('formats spend as dollars, and prints it as-is when it does not parse', () => {
    const out = stripAnsi(
      printBudgetAlertsTable([alert(), alert({ id: 'a2', spent: 'n/a' })])
    );
    expect(out).toContain('$512.25');
    expect(out).toContain('n/a');
  });
});
