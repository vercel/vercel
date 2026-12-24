import { describe, expect, it } from 'vitest';
import { client } from '../../../mocks/client';
import billing from '../../../../src/commands/billing';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import { buildThresholds } from '../../../../src/util/budget/api';

const activeBudget = {
  id: 'budget_1',
  ownerId: 'team_dummy',
  scope: 'team',
  scopeId: 'team_dummy',
  amount: 500,
  status: 'active',
  createdAt: Date.UTC(2026, 8, 1),
  updatedAt: Date.UTC(2026, 8, 1),
  webhook: null,
  thresholds: buildThresholds({ pause: true }),
};

function useBudgets(budgets: unknown[] = [activeBudget]) {
  client.scenario.get('/v2/budgets', (_req, res) => {
    res.json({ data: budgets });
  });
}

// The spend endpoint reports cents: 12_500 cents === $125.00.
function useSpend(currentSpend: number | null = 12_500) {
  client.scenario.get('/teams/:teamId/spend', (_req, res) => {
    res.json({
      data: { currentSpend, avgSpend: 10_000, prevMonthSpend: 9_000 },
    });
  });
}

const recentAlert = {
  id: 'balert_1',
  budgetId: 'budget_1',
  ownerId: 'team_dummy',
  scope: 'team',
  scopeId: 'team_dummy',
  triggeredAt: Date.UTC(2026, 9, 14, 18, 5),
  period: { start: Date.UTC(2026, 9, 1), end: Date.UTC(2026, 10, 1) },
  budgetAmount: 500,
  spent: '375.42',
  threshold: {
    percent: 75,
    amount: '375',
    sendNotifications: true,
    triggerWebhook: false,
    pauseUsage: false,
  },
};

function useAlerts(data: unknown[] = [recentAlert]) {
  const queries: Record<string, string>[] = [];
  client.scenario.get('/v2/budget-alerts', (req, res) => {
    queries.push(req.query as Record<string, string>);
    res.json({ data });
  });
  return queries;
}

describe('budget', () => {
  it('errors when no team is selected', async () => {
    useUser();
    client.config.currentTeam = undefined;
    client.setArgv('billing', 'budgets', 'inspect');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('--scope');
    expect(await exitCodePromise).toBe(2);
  });

  it('rejects an unknown subcommand', async () => {
    client.setArgv('billing', 'budgets', 'foo');
    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput(
      'Unknown command foo for vercel billing budgets.'
    );
    expect(await exitCodePromise).toBe(2);
  });

  it('converts cents to dollars', async () => {
    const team = useTeam();
    useUser();
    useBudgets();
    useSpend();
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'inspect');

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput('$125.00');
    expect(await exitCodePromise).toBe(0);
    expect(client.stdout.getFullOutput()).toMatch(
      /team\s+\S+\s+\$500\s+\$125\.00\s+25%\s+active/
    );
  });

  it('heads the budget table with where the budget is', async () => {
    const team = useTeam();
    useUser();
    useBudgets();
    useSpend();
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'inspect');

    expect(await billing(client)).toBe(0);
    expect(client.stderr.getFullOutput()).toContain(
      `Budget on team ${team.slug}`
    );
  });

  it('reports 25% of a $500 budget for $125 of spend', async () => {
    const team = useTeam();
    useUser();
    useBudgets();
    useSpend();
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'inspect', '--json');

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput('"percentUsed": 25');
    expect(await exitCodePromise).toBe(0);
    const out = JSON.parse(client.stdout.getFullOutput());
    expect(out).toMatchObject({
      teamId: team.id,
      teamSlug: team.slug,
      spend: { currentSpend: 125, percentUsed: 25, unit: 'usd' },
    });
  });

  it('notes that projects pause when the budget has that set', async () => {
    const team = useTeam();
    useUser();
    useBudgets();
    useSpend();
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'inspect');

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput('yes');
    expect(await exitCodePromise).toBe(0);
    const out = client.stdout.getFullOutput();
    expect(out).toContain('pause');
    expect(out).toContain('type');
    expect(out).toContain('team');
  });

  it('emits the v2 budget resource with --json', async () => {
    const team = useTeam('team_dummy');
    useUser();
    useBudgets();
    useSpend();
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'inspect', '--json');

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput('"budget"');
    expect(await exitCodePromise).toBe(0);
    const out = JSON.parse(client.stdout.getFullOutput());
    expect(out.budget).toEqual({ ...activeBudget, scopeName: team.slug });
    expect(out).toHaveProperty('spend');
  });

  it('shows the webhook URL on inspect', async () => {
    const team = useTeam();
    useUser();
    useBudgets([
      {
        ...activeBudget,
        webhook: { id: 'hook_1', url: 'https://example.com/hook' },
        thresholds: buildThresholds({
          pause: true,
          webhookUrl: 'https://example.com/hook',
        }),
      },
    ]);
    useSpend();
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'inspect');

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput('https://example.com/hook');
    expect(await exitCodePromise).toBe(0);
  });

  it('still reports spend when no budget is set', async () => {
    const team = useTeam();
    useUser();
    useBudgets([]);
    useSpend();
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'inspect');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput(
      `No budget set on team ${team.slug}. Current spend is $125.00.`
    );
    expect(await exitCodePromise).toBe(0);
  });

  it('renders a dash when currentSpend is null', async () => {
    const team = useTeam();
    useUser();
    useBudgets();
    useSpend(null);
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'inspect');

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput('$500');
    expect(await exitCodePromise).toBe(0);
    expect(client.stdout.getFullOutput()).toMatch(
      /team\s+\S+\s+\$500\s+—\s+—\s+active/
    );
  });

  it('emits budget: null when none is set', async () => {
    const team = useTeam();
    useUser();
    useBudgets([]);
    useSpend();
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'inspect', '--json');

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput('"budget": null');
    expect(await exitCodePromise).toBe(0);
    expect(client.stdout.getFullOutput()).toContain('"currentSpend": 125');
  });

  it('rejects positional arguments', async () => {
    const team = useTeam();
    useUser();
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'inspect', 'project');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('Unexpected argument "project"');
    expect(await exitCodePromise).toBe(2);
  });

  it('accepts overview as an alias of inspect', async () => {
    const team = useTeam();
    useUser();
    useBudgets();
    useSpend();
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'overview');

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput('$125.00');
    expect(await exitCodePromise).toBe(0);
    expect(client.stdout.getFullOutput()).toMatch(
      /team\s+\S+\s+\$500\s+\$125\.00\s+25%\s+active/
    );
  });

  it('still shows the budget when spend cannot be loaded', async () => {
    const team = useTeam();
    useUser();
    useBudgets();
    useAlerts();
    client.scenario.get('/teams/:teamId/spend', (_req, res) => {
      res.status(500).json({ error: { message: 'spend failed' } });
    });
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'inspect');

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput('team');
    expect(await exitCodePromise).toBe(0);
    expect(client.stdout.getFullOutput()).toMatch(
      /team\s+\S+\s+\$500\s+—\s+—\s+active/
    );
  });

  it('prints — for an alert with no triggeredAt', async () => {
    const team = useTeam();
    useUser();
    useBudgets();
    useSpend();
    useAlerts([{ ...recentAlert, triggeredAt: undefined }]);
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'inspect');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('Recent alerts');
    expect(await exitCodePromise).toBe(0);
    expect(client.stdout.getFullOutput()).toMatch(/\n\s+—\s+team/);
  });

  it('warns when the webhook is configured but its URL cannot be loaded', async () => {
    const team = useTeam();
    useUser();
    useBudgets([
      {
        ...activeBudget,
        webhook: { id: 'hook_missing', url: null },
      },
    ]);
    useSpend();
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'inspect');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('could not be loaded');
    expect(await exitCodePromise).toBe(0);
    expect(client.stdout.getFullOutput()).toContain('configured (unavailable)');
  });

  it("prints the scope's latest three alerts", async () => {
    const team = useTeam();
    useUser();
    useBudgets();
    useSpend();
    const queries = useAlerts();
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'inspect');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('Recent alerts');
    expect(await exitCodePromise).toBe(0);
    expect(queries).toEqual([
      expect.objectContaining({ scope: 'team', limit: '3' }),
    ]);
    expect(queries[0]).not.toHaveProperty('budgetId');
    const err = client.stderr.getFullOutput();
    expect(err).not.toContain('Current spend');
    expect(err).not.toContain('See every alert');
    const out = client.stdout.getFullOutput();
    expect(out).toContain('2026-10-14 18:05 UTC');
    expect(out).toContain('75%');
    expect(out).toContain('$375.42');
  });

  it('includes recentAlerts in --json', async () => {
    const team = useTeam('team_dummy');
    useUser();
    useBudgets();
    useSpend();
    useAlerts();
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'inspect', '--json');

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput('"recentAlerts"');
    expect(await exitCodePromise).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput()).recentAlerts).toEqual([
      { ...recentAlert, scopeName: team.slug },
    ]);
  });

  it('includes alerts of a budget the scope had before', async () => {
    const team = useTeam();
    useUser();
    useBudgets();
    useSpend();
    useAlerts([{ ...recentAlert, budgetId: 'budget_old', budgetAmount: 400 }]);
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'inspect');

    expect(await billing(client)).toBe(0);
    expect(client.stderr.getFullOutput()).toContain('Recent alerts');
    expect(client.stdout.getFullOutput()).toMatch(/75%\s+\$375\.42\s+\$400/);
  });

  it('says when the scope has no alerts yet', async () => {
    const team = useTeam();
    useUser();
    useBudgets();
    useSpend();
    useAlerts([]);
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'inspect');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput(
      `No budget alerts on team ${team.slug} yet.`
    );
    expect(await exitCodePromise).toBe(0);
  });

  it('still succeeds with recentAlerts: null when alerts cannot be loaded', async () => {
    const team = useTeam();
    useUser();
    useBudgets();
    useSpend();
    client.scenario.get('/v2/budget-alerts', (_req, res) => {
      res.status(400).json({ error: { message: 'alerts failed' } });
    });
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'inspect', '--json');

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput('"recentAlerts": null');
    expect(await exitCodePromise).toBe(0);
    expect(client.stderr.getFullOutput()).not.toContain('alerts failed');
  });

  it('points to budgets set on the resolved team, not the argv --scope', async () => {
    const team = useTeam();
    useUser();
    useBudgets([]);
    useSpend();
    client.config.currentTeam = team.id;
    client.setArgv('--scope', 'stale-team', 'billing', 'budgets', 'inspect');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput(
      `Create one with \`vercel --scope ${team.slug} billing budgets set --amount <dollars>\``
    );
    expect(await exitCodePromise).toBe(0);
    expect(client.stderr.getFullOutput()).not.toContain('stale-team');
  });

  it("shows the scope's alerts when no budget is set", async () => {
    const team = useTeam('team_dummy');
    useUser();
    useBudgets([]);
    useSpend();
    useAlerts();
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'inspect');

    expect(await billing(client)).toBe(0);
    const err = client.stderr.getFullOutput();
    expect(err).toContain(`No budget set on team ${team.slug}.`);
    expect(err).toContain('Recent alerts');
    expect(client.stdout.getFullOutput()).toContain('$375.42');
  });

  it('lists recentAlerts in --json when no budget is set', async () => {
    const team = useTeam('team_dummy');
    useUser();
    useBudgets([]);
    useSpend();
    useAlerts();
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'inspect', '--json');

    expect(await billing(client)).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      budget: null,
      recentAlerts: [{ id: 'balert_1', scopeName: team.slug }],
    });
  });

  it('prints no alert line when no budget is set and the scope has no alerts', async () => {
    const team = useTeam();
    useUser();
    useBudgets([]);
    useSpend();
    useAlerts([]);
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'inspect');

    expect(await billing(client)).toBe(0);
    const err = client.stderr.getFullOutput();
    expect(err).toContain(`No budget set on team ${team.slug}.`);
    expect(err).not.toContain('alerts');
  });
});
