import { afterEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import billing from '../../../../src/commands/billing';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import {
  decodeBudgetAlertsCursor,
  encodeBudgetAlertsCursor,
} from '../../../../src/util/budget/alerts-cursor';
import { INVALID_NEXT_MESSAGE } from '../../../../src/util/get-pagination-opts';

const teamAlert = {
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
    triggerWebhook: true,
    pauseUsage: false,
  },
};

const overBudgetAlert = {
  ...teamAlert,
  id: 'balert_2',
  triggeredAt: Date.UTC(2026, 9, 18, 9, 30),
  spent: '612',
  threshold: {
    percent: 120,
    amount: '600',
    sendNotifications: true,
    triggerWebhook: false,
    pauseUsage: false,
  },
};

function useAlerts(
  page: { data: unknown[]; next?: string } = {
    data: [overBudgetAlert, teamAlert],
  }
) {
  const queries: Record<string, string>[] = [];
  client.scenario.get('/v2/budget-alerts', (req, res) => {
    queries.push(req.query as Record<string, string>);
    res.json({
      data: page.data,
      pagination: { count: page.data.length, next: page.next ?? null },
    });
  });
  return queries;
}

function setup(teamId?: string) {
  const team = useTeam(teamId);
  useUser();
  client.config.currentTeam = team.id;
  return team;
}

describe('budget alerts', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('prints date, budget, threshold, spend, amount, and configured actions', async () => {
    const team = setup();
    const queries = useAlerts();
    client.setArgv('billing', 'budgets', 'alerts');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput(
      `2 budget alerts on team ${team.slug}`
    );
    expect(await exitCodePromise).toBe(0);

    expect(queries).toHaveLength(1);
    expect(queries[0]).not.toHaveProperty('scope');
    expect(queries[0]).not.toHaveProperty('next');

    const out = client.stdout.getFullOutput();
    expect(out).toContain('actions configured');
    expect(out).toContain('budget amount');
    expect(out).toContain('2026-10-14 18:05 UTC');
    expect(out).toContain('75%');
    expect(out).toContain('$375.42');
    expect(out).toContain('$500');
    expect(out).toContain('notify, webhook');
    expect(out).toContain('120%');
    expect(out).not.toContain('overage');
    expect(out).toContain('$612.00');
    expect(client.stderr.getFullOutput()).not.toContain('next page');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:budgets', value: 'budgets' },
      { key: 'subcommand:alerts', value: 'alerts' },
    ]);
  });

  it('emits the v2 alert resources and their scopeName with --json', async () => {
    const team = setup('team_dummy');
    useAlerts({ data: [teamAlert] });
    client.setArgv('billing', 'budgets', 'alerts', '--json');

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput('"alerts"');
    expect(await exitCodePromise).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      teamId: team.id,
      teamSlug: team.slug,
      alerts: [{ ...teamAlert, scopeName: team.slug }],
      pagination: { next: null },
    });
  });

  it('accepts --format json', async () => {
    setup();
    useAlerts({ data: [teamAlert] });
    client.setArgv('billing', 'budgets', 'alerts', '--format', 'json');

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput('"balert_1"');
    expect(await exitCodePromise).toBe(0);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:budgets', value: 'budgets' },
      { key: 'subcommand:alerts', value: 'alerts' },
      { key: 'option:format', value: 'json' },
    ]);
  });

  it('prints the next-page command with --next=<cursor> and the other flags kept', async () => {
    const team = setup();
    useAlerts({ data: [overBudgetAlert, teamAlert], next: 'cur_2' });
    client.setArgv('billing', 'budgets', 'alerts', '--limit', '2');

    const exitCodePromise = billing(client);

    const next = encodeBudgetAlertsCursor({ cursor: 'cur_2', teamId: team.id });
    await expect(client.stderr).toOutput(
      `Next page:\n    vercel billing budgets alerts --limit 2 --next=${next}`
    );
    expect(await exitCodePromise).toBe(0);
  });

  it('puts the window the first page resolved in the cursor, not the next-page command', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.UTC(2026, 9, 21, 12));
    const team = setup();
    useAlerts({ data: [teamAlert], next: 'cur_2' });
    client.setArgv(
      'billing',
      'budgets',
      'alerts',
      '--since',
      '30 days',
      '--limit',
      '1'
    );

    const exitCodePromise = billing(client);

    const next = encodeBudgetAlertsCursor({
      cursor: 'cur_2',
      teamId: team.id,
      since: Date.UTC(2026, 8, 21, 12),
    });
    await expect(client.stderr).toOutput(
      `Next page:\n    vercel billing budgets alerts --limit 1 --next=${next}`
    );
    expect(await exitCodePromise).toBe(0);
  });

  it('queries the cursor window on later pages, even if --since is passed again', async () => {
    const team = setup();
    const queries = useAlerts({ data: [teamAlert], next: 'cur_3' });
    const since = Date.UTC(2026, 8, 21, 12);
    const next = encodeBudgetAlertsCursor({
      cursor: 'cur_2',
      teamId: team.id,
      since,
    });
    client.setArgv(
      'billing',
      'budgets',
      'alerts',
      '--since',
      '1d',
      '--next',
      next,
      '--json'
    );

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput('"next"');
    expect(await exitCodePromise).toBe(0);
    expect(queries[0]).toMatchObject({ next: 'cur_2', since: String(since) });
    const out = JSON.parse(client.stdout.getFullOutput());
    expect(decodeBudgetAlertsCursor(out.pagination.next)).toEqual({
      valid: true,
      value: { cursor: 'cur_3', teamId: team.id, since, until: undefined },
    });
  });

  it('keeps global flags in the next-page command', async () => {
    const team = setup();
    useAlerts({ data: [teamAlert], next: 'cur_2' });
    client.setArgv(
      '--api',
      'https://api.example.test',
      '--cwd',
      '/tmp/app',
      'billing',
      'budgets',
      'alerts'
    );

    const exitCodePromise = billing(client);

    const next = encodeBudgetAlertsCursor({ cursor: 'cur_2', teamId: team.id });
    await expect(client.stderr).toOutput(
      `Next page:\n    vercel --api https://api.example.test --cwd /tmp/app billing budgets alerts --next=${next}`
    );
    expect(await exitCodePromise).toBe(0);
  });

  it('rejects a cursor from another team as a usage error', async () => {
    setup();
    const queries = useAlerts();
    const next = encodeBudgetAlertsCursor({
      cursor: 'cur_2',
      teamId: 'team_other',
    });
    client.setArgv('billing', 'budgets', 'alerts', '--next', next);

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('from another team');
    expect(await exitCodePromise).toBe(2);
    expect(queries).toHaveLength(0);
  });

  it('rejects a --next value the CLI did not print as a usage error', async () => {
    setup();
    const queries = useAlerts();
    client.setArgv('billing', 'budgets', 'alerts', '--next', 'bogus');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput(INVALID_NEXT_MESSAGE);
    expect(await exitCodePromise).toBe(2);
    expect(queries).toHaveLength(0);
  });

  it('sends the API cursor from --next and reports the next cursor in --json', async () => {
    const team = setup();
    const queries = useAlerts({ data: [teamAlert], next: 'cur_3' });
    const next = encodeBudgetAlertsCursor({ cursor: 'cur_2', teamId: team.id });
    client.setArgv('billing', 'budgets', 'alerts', '--next', next, '--json');

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput(
      `"next": "${encodeBudgetAlertsCursor({ cursor: 'cur_3', teamId: team.id })}"`
    );
    expect(await exitCodePromise).toBe(0);
    expect(queries[0]).toMatchObject({ next: 'cur_2' });
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:budgets', value: 'budgets' },
      { key: 'subcommand:alerts', value: 'alerts' },
      { key: 'option:next', value: '[REDACTED]' },
      { key: 'flag:json', value: 'TRUE' },
    ]);
  });

  it('sends --since and --until as epoch milliseconds', async () => {
    setup();
    const queries = useAlerts({ data: [] });
    client.setArgv(
      'billing',
      'budgets',
      'alerts',
      '--since',
      '2026-10-01T00:00:00Z',
      '--until',
      '2026-10-15T00:00:00Z'
    );

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('No budget alerts found');
    expect(await exitCodePromise).toBe(0);
    expect(queries[0]).toMatchObject({
      since: String(Date.UTC(2026, 9, 1)),
      until: String(Date.UTC(2026, 9, 15)),
    });
  });

  it('rejects --since after --until', async () => {
    setup();
    const queries = useAlerts();
    client.setArgv(
      'billing',
      'budgets',
      'alerts',
      '--since',
      '2026-10-15T00:00:00Z',
      '--until',
      '2026-10-01T00:00:00Z'
    );

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('must be earlier than');
    expect(await exitCodePromise).toBe(2);
    expect(queries).toHaveLength(0);
  });

  it('clamps --limit above 100 with a warning', async () => {
    setup();
    const queries = useAlerts({ data: [teamAlert] });
    client.setArgv('billing', 'budgets', 'alerts', '--limit', '500');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput(
      '--limit 500 is above the maximum of 100. Using 100.'
    );
    expect(await exitCodePromise).toBe(0);
    expect(queries[0]).toMatchObject({ limit: '100' });
  });

  it('reports a clamped --limit in the --json warnings', async () => {
    setup();
    useAlerts({ data: [teamAlert] });
    client.setArgv('billing', 'budgets', 'alerts', '--limit', '500', '--json');

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput('"warnings"');
    expect(await exitCodePromise).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput()).warnings).toEqual([
      {
        reason: 'limit_clamped',
        message: '--limit 500 is above the maximum of 100. Using 100.',
      },
    ]);
  });

  it('reports a bad --limit as a JSON usage error with --json', async () => {
    setup();
    const queries = useAlerts();
    client.setArgv('billing', 'budgets', 'alerts', '--limit', '0', '--json');

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput('INVALID_LIMIT');
    expect(await exitCodePromise).toBe(2);
    expect(queries).toHaveLength(0);
  });

  it('rejects a malformed --since as a usage error', async () => {
    setup();
    const queries = useAlerts();
    client.setArgv('billing', 'budgets', 'alerts', '--since', 'yesterday-ish');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('Invalid time format');
    expect(await exitCodePromise).toBe(2);
    expect(queries).toHaveLength(0);
  });

  it('says when there are no alerts', async () => {
    const team = setup();
    useAlerts({ data: [] });
    client.setArgv('billing', 'budgets', 'alerts');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput(
      `No budget alerts found on team ${team.slug}.`
    );
    expect(await exitCodePromise).toBe(0);
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('says there are no more alerts on an empty later page', async () => {
    const team = setup();
    useAlerts({ data: [] });
    client.setArgv(
      'billing',
      'budgets',
      'alerts',
      '--next',
      encodeBudgetAlertsCursor({ cursor: 'cursor_1', teamId: team.id })
    );

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput(
      `No more budget alerts on team ${team.slug}.`
    );
    expect(await exitCodePromise).toBe(0);
  });

  it('emits an empty alerts array with --json', async () => {
    setup();
    useAlerts({ data: [] });
    client.setArgv('billing', 'budgets', 'alerts', '--json');

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput('"alerts": []');
    expect(await exitCodePromise).toBe(0);
  });

  it('treats a cursor the API rejects as a usage error', async () => {
    const team = setup();
    client.scenario.get('/v2/budget-alerts', (_req, res) => {
      res.status(400).json({
        error: { code: 'invalid_cursor', message: 'Invalid cursor.' },
      });
    });
    client.setArgv(
      'billing',
      'budgets',
      'alerts',
      '--next',
      encodeBudgetAlertsCursor({ cursor: 'cur_gone', teamId: team.id })
    );

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput(INVALID_NEXT_MESSAGE);
    expect(await exitCodePromise).toBe(2);
  });

  it('prints the API error when the list fails', async () => {
    setup();
    client.scenario.get('/v2/budget-alerts', (_req, res) => {
      res
        .status(403)
        .json({ error: { code: 'forbidden', message: 'Not allowed' } });
    });
    client.setArgv('billing', 'budgets', 'alerts');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('Not allowed');
    expect(await exitCodePromise).toBe(1);
  });

  it('reports an API error as a JSON error with --json', async () => {
    setup();
    client.scenario.get('/v2/budget-alerts', (_req, res) => {
      res
        .status(403)
        .json({ error: { code: 'forbidden', message: 'Not allowed' } });
    });
    client.setArgv('billing', 'budgets', 'alerts', '--json');

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput('"code": "forbidden"');
    expect(await exitCodePromise).toBe(1);
  });

  it('errors when no team is selected', async () => {
    useUser();
    client.config.currentTeam = undefined;
    client.setArgv('billing', 'budgets', 'alerts');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('--scope');
    expect(await exitCodePromise).toBe(2);
  });

  it.each(['list', 'ls'])('accepts %s as the default action', async action => {
    setup();
    const queries = useAlerts({ data: [] });
    client.setArgv(
      'billing',
      'budgets',
      'alerts',
      action,
      '--since',
      '2026-10-01T00:00:00Z'
    );

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('No budget alerts found');
    expect(await exitCodePromise).toBe(0);
    expect(queries[0]).toMatchObject({ since: String(Date.UTC(2026, 9, 1)) });
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:budgets', value: 'budgets' },
      { key: 'subcommand:alerts', value: 'alerts' },
      { key: 'subcommand:list', value: action },
      { key: 'option:since', value: '[REDACTED]' },
    ]);
  });

  it('rejects positional arguments after list', async () => {
    setup();
    client.setArgv('billing', 'budgets', 'alerts', 'list', 'my-app');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('Unexpected argument "my-app"');
    expect(await exitCodePromise).toBe(2);
  });

  it.each([
    'list',
    'ls',
  ])('accepts global and local options before the legacy %s action', async action => {
    const team = setup('team_dummy');
    const queries = useAlerts({ data: [teamAlert] });
    client.setArgv(
      '--scope',
      team.slug,
      'billing',
      'budgets',
      'alerts',
      '--limit',
      '2',
      action,
      '--json'
    );

    expect(await billing(client)).toBe(0);
    expect(queries).toHaveLength(1);
    expect(queries[0]).toMatchObject({ limit: '2' });
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      teamId: team.id,
      teamSlug: team.slug,
      alerts: [{ ...teamAlert, scopeName: team.slug }],
      pagination: { next: null },
    });
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:budgets', value: 'budgets' },
      { key: 'subcommand:alerts', value: 'alerts' },
      { key: 'subcommand:list', value: action },
      { key: 'option:limit', value: '2' },
      { key: 'flag:json', value: 'TRUE' },
    ]);
  });

  it.each([
    ['--json', 'list', '--', '--limit'],
    ['--json', '--', 'list', '--limit'],
    ['--json', '--', '--limit'],
  ])('preserves the end-of-options marker in alerts %j', async (...args) => {
    setup();
    const queries = useAlerts();
    client.setArgv('billing', 'budgets', 'alerts', ...args);

    expect(await billing(client)).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      'Unexpected argument "--limit"'
    );
    expect(queries).toHaveLength(0);
  });

  it('rejects positional arguments', async () => {
    setup();
    client.setArgv('billing', 'budgets', 'alerts', 'my-app');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('Unexpected argument "my-app"');
    expect(await exitCodePromise).toBe(2);
  });
});
