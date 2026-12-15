import { describe, expect, it } from 'vitest';
import { client } from '../../../mocks/client';
import billing from '../../../../src/commands/billing';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import { buildThresholds } from '../../../../src/util/budget/api';

type Row = Record<string, unknown>;

/**
 * `GET /v2/budgets` lists `existing`; `POST` creates and `PATCH` updates,
 * each returning the saved budget. Rows with `previousPlan` act like the API's
 * budgets from an earlier plan: they don't hold the current plan's slot, and
 * `PATCH` refuses them. `webhookSecret` goes on the saved
 * budget's webhook, as v2 returns it once.
 */
function useSetBudget({
  existing = [],
  webhookSecret,
}: {
  existing?: unknown[];
  webhookSecret?: string;
} = {}) {
  let body: unknown;
  let method: string | undefined;
  let patchedId: string | undefined;
  let gets = 0;
  const methods: string[] = [];
  const rows = [...existing] as Row[];
  client.scenario.get('/v2/budgets', (req, res) => {
    gets += 1;
    const data = rows.filter(
      row => !req.query.status || row.status === req.query.status
    );
    res.json({ data, pagination: { count: data.length, next: null } });
  });
  const save = (prior: Row, posted: Row): Row => {
    const webhookUrl = posted.webhookUrl as string | null | undefined;
    let webhook = (prior.webhook as Row | null | undefined) ?? null;
    if (webhookUrl === null) {
      webhook = null;
    } else if (webhookUrl) {
      webhook = {
        id: (webhook?.id as string | undefined) ?? 'hook_1',
        url: webhookUrl,
        ...(webhookSecret ? { secret: webhookSecret } : {}),
      };
    }
    return {
      ...prior,
      amount: posted.amount,
      thresholds: posted.thresholds,
      status: 'active',
      webhook,
    };
  };
  client.scenario.post('/v2/budgets', (req, res) => {
    method = 'POST';
    methods.push(method);
    body = req.body;
    const posted = req.body as Row;
    const taken = rows.find(
      row => row.scope === posted.scope && !row.previousPlan
    );
    if (taken) {
      res.status(409).json({
        error: {
          code: 'budget_exists',
          message:
            'This slot already has a budget. Update, enable, or delete it instead.',
          budgetId: taken.id,
          status: taken.status,
        },
      });
      return;
    }
    res.status(201).json(
      save(
        {
          id: 'budget_1',
          ownerId: 'team_dummy',
          scope: posted.scope,
          scopeId: 'team_dummy',
          createdAt: Date.UTC(2026, 8, 1),
          updatedAt: Date.UTC(2026, 8, 1),
        },
        posted
      )
    );
  });
  client.scenario.patch('/v2/budgets/:budgetId', (req, res) => {
    method = 'PATCH';
    methods.push(method);
    body = req.body;
    patchedId = req.params.budgetId;
    const prior = rows.find(row => row.id === patchedId) ?? {};
    if (prior.previousPlan) {
      res.status(409).json({
        error: {
          code: 'budget_not_current',
          message:
            "This budget belongs to the team's previous plan. It can be disabled or deleted, but not changed or enabled.",
        },
      });
      return;
    }
    res.json(save(prior, req.body as Row));
  });
  return () => ({ body, method, methods, patchedId, gets });
}

const existingBudget = {
  id: 'budget_1',
  ownerId: 'team_dummy',
  scope: 'team' as const,
  scopeId: 'team_dummy',
  amount: 500,
  status: 'active' as const,
  createdAt: Date.UTC(2026, 8, 1),
  updatedAt: Date.UTC(2026, 8, 1),
  thresholds: buildThresholds({ pause: true }),
  webhook: null,
};

describe('budget set', () => {
  it('errors when no team is selected', async () => {
    useUser();
    client.config.currentTeam = undefined;
    client.setArgv('billing', 'budgets', 'set', '--amount', '500');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('--scope');
    expect(await exitCodePromise).toBe(2);
  });

  it.each([
    ['--amount', '500', 'budgets', 'set'],
    ['budgets', '--amount', '500', 'set'],
    ['budgets', 'set', '--amount', '500'],
  ])('posts the budget request shape: billing %s', async (...args) => {
    const team = useTeam();
    useUser();
    const captured = useSetBudget();
    client.config.currentTeam = team.id;
    client.setArgv('billing', ...args);

    const exitCode = await billing(client);

    expect(exitCode).toBe(0);
    const { body, method } = captured();
    expect(method).toBe('POST');
    expect(body).toMatchObject({
      amount: 500,
      scope: 'team',
    });
    expect(body).not.toHaveProperty('type');
    const thresholds = (body as { thresholds: { pauseUsage: boolean }[] })
      .thresholds;
    expect(thresholds).toHaveLength(3);
    expect(thresholds[0].pauseUsage).toBe(false);
    expect(thresholds[2].pauseUsage).toBe(false);
    expect(client.stderr.getFullOutput()).not.toContain('is deprecated');
  });

  it('accepts update as an alias of set', async () => {
    const team = useTeam();
    useUser();
    const captured = useSetBudget({ existing: [existingBudget] });
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'update', '--no-pause');

    const exitCode = await billing(client);

    expect(exitCode).toBe(0);
    const { body, method, patchedId } = captured() as {
      body: { thresholds: { pauseUsage: boolean }[] };
      method: string;
      patchedId: string;
    };
    expect(method).toBe('PATCH');
    expect(patchedId).toBe('budget_1');
    expect(body.thresholds.every(t => t.pauseUsage === false)).toBe(true);
    expect(client.stderr.getFullOutput()).toContain(
      '`vercel billing budgets update` is deprecated. Use `vercel billing budgets set`.'
    );
  });

  it('replaces a disabled budget instead of reusing its settings', async () => {
    const team = useTeam();
    useUser();
    const captured = useSetBudget({
      existing: [
        {
          ...existingBudget,
          status: 'disabled',
          thresholds: buildThresholds({
            pause: true,
            webhookUrl: 'https://example.com/hook',
          }),
          webhook: { id: 'hook_old', url: 'https://example.com/hook' },
        },
      ],
    });
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set', '--amount', '800', '--json');

    expect(await billing(client)).toBe(0);
    expect(captured().methods).toEqual(['POST', 'PATCH']);
    expect(captured().patchedId).toBe('budget_1');
    expect(captured().body).toEqual({
      amount: 800,
      thresholds: buildThresholds({ pause: false }),
      status: 'active',
      webhookUrl: null,
    });
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      outcome: 'created',
      budget: { id: 'budget_1', status: 'active', webhook: null },
    });
  });

  it("creates the current plan's budget when only the previous plan's is left", async () => {
    const team = useTeam();
    useUser();
    const captured = useSetBudget({
      existing: [
        {
          ...existingBudget,
          id: 'budget_old',
          previousPlan: true,
          webhook: { id: 'hook_old', url: 'https://example.com/hook' },
        },
      ],
    });
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set', '--no-pause', '--json');

    expect(await billing(client)).toBe(0);
    const { body, methods } = captured();
    expect(methods).toEqual(['PATCH', 'POST']);
    expect(body).toMatchObject({
      scope: 'team',
      amount: 500,
      webhookUrl: 'https://example.com/hook',
    });
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      outcome: 'created',
      budget: { id: 'budget_1', amount: 500 },
    });
  });

  it("drops the previous plan's webhook with --no-webhook", async () => {
    const team = useTeam();
    useUser();
    const captured = useSetBudget({
      existing: [
        {
          ...existingBudget,
          id: 'budget_old',
          previousPlan: true,
          webhook: { id: 'hook_old', url: 'https://example.com/hook' },
        },
      ],
    });
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set', '--no-webhook');

    expect(await billing(client)).toBe(0);
    const { body, methods } = captured();
    expect(methods).toEqual(['PATCH', 'POST']);
    expect(body).not.toHaveProperty('webhookUrl');
  });

  it("replaces the current plan's disabled budget when the previous plan's is still active", async () => {
    const team = useTeam();
    useUser();
    const captured = useSetBudget({
      existing: [
        {
          ...existingBudget,
          id: 'budget_old',
          previousPlan: true,
          createdAt: Date.UTC(2026, 9, 1),
        },
        { ...existingBudget, id: 'budget_current', status: 'disabled' },
      ],
    });
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set', '--amount', '700');

    expect(await billing(client)).toBe(0);
    const { body, methods, patchedId } = captured();
    expect(methods).toEqual(['PATCH', 'POST', 'PATCH']);
    expect(patchedId).toBe('budget_current');
    expect(body).toMatchObject({ amount: 700, status: 'active' });
  });

  it('reports a refused update without creating a budget', async () => {
    const team = useTeam();
    useUser();
    client.scenario.patch('/v2/budgets/:budgetId', (_req, res) => {
      res.status(403).json({
        error: { code: 'forbidden', message: 'You can not change this.' },
      });
    });
    const captured = useSetBudget({ existing: [existingBudget] });
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set', '--amount', '700');

    expect(await billing(client)).toBe(1);
    expect(client.stderr.getFullOutput()).toContain('You can not change this.');
    expect(captured().methods).toEqual([]);
  });

  it('needs --amount when the only budget is disabled', async () => {
    const team = useTeam();
    useUser();
    const captured = useSetBudget({
      existing: [{ ...existingBudget, status: 'disabled' }],
    });
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set', '--pause');

    expect(await billing(client)).toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      'No budget to update on team'
    );
    expect(captured().methods).toEqual([]);
  });

  it('sends pauseUsage on the 100% threshold when --pause is passed', async () => {
    const team = useTeam();
    useUser();
    const captured = useSetBudget();
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set', '--amount', '500', '--pause');

    const exitCode = await billing(client);

    expect(exitCode).toBe(0);
    const body = captured().body as {
      amount: number;
      thresholds: { pauseUsage: boolean }[];
    };
    expect(body.amount).toBe(500);
    expect(body.thresholds).toHaveLength(3);
    expect(body.thresholds[2].pauseUsage).toBe(true);
    expect(body.thresholds[0].pauseUsage).toBe(false);
    expect(body).not.toHaveProperty('type');
  });

  it('forwards the webhook URL', async () => {
    const team = useTeam();
    useUser();
    const captured = useSetBudget();
    client.config.currentTeam = team.id;
    client.setArgv(
      'billing',
      'budgets',
      'set',
      '--amount',
      '100',
      '--webhook',
      'https://example.com/hook'
    );

    const exitCode = await billing(client);

    expect(exitCode).toBe(0);
    expect(captured().body).toMatchObject({
      webhookUrl: 'https://example.com/hook',
    });
  });

  it('prints the webhook secret when one is returned', async () => {
    const team = useTeam();
    useUser();
    useSetBudget({ webhookSecret: 'whsec_abc123' });
    client.config.currentTeam = team.id;
    client.setArgv(
      'billing',
      'budgets',
      'set',
      '--amount',
      '100',
      '--webhook',
      'https://example.com/hook'
    );

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('whsec_abc123');
    expect(await exitCodePromise).toBe(0);
    expect(client.stdout.getFullOutput()).toContain('https://example.com/hook');
  });

  it('enables pause on the existing budget without --amount', async () => {
    const team = useTeam();
    useUser();
    const captured = useSetBudget({
      existing: [
        {
          ...existingBudget,
          thresholds: buildThresholds({}),
        },
      ],
    });
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set', '--pause');

    const exitCode = await billing(client);

    expect(exitCode).toBe(0);
    const body = captured().body as {
      amount: number;
      thresholds: { pauseUsage: boolean }[];
    };
    expect(body.amount).toBe(500);
    expect(body.thresholds[2].pauseUsage).toBe(true);
    expect(client.stderr.getFullOutput()).toContain(
      `Pause all projects on team ${team.slug} at 100% ($500)`
    );
    expect(client.stderr.getFullOutput()).toContain(
      'Production deployments become unavailable'
    );
  });

  it('does not pause at a custom 75% threshold', async () => {
    const team = useTeam();
    useUser();
    const custom = [
      {
        percent: 50,
        sendNotifications: false,
        triggerWebhook: false,
        pauseUsage: false,
      },
      {
        percent: 75,
        sendNotifications: false,
        triggerWebhook: false,
        pauseUsage: false,
      },
    ];
    const captured = useSetBudget({
      existing: [{ ...existingBudget, thresholds: custom }],
    });
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set', '--pause');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('no 100% threshold');
    expect(await exitCodePromise).toBe(1);
    expect(captured().body).toBeUndefined();
  });

  it('applies --pause to the 100% row without turning notifications back on', async () => {
    const team = useTeam();
    useUser();
    const custom = [
      {
        percent: 50,
        sendNotifications: false,
        triggerWebhook: false,
        pauseUsage: false,
      },
      {
        percent: 75,
        sendNotifications: false,
        triggerWebhook: false,
        pauseUsage: false,
      },
      {
        percent: 100,
        sendNotifications: false,
        triggerWebhook: false,
        pauseUsage: false,
      },
    ];
    const captured = useSetBudget({
      existing: [{ ...existingBudget, thresholds: custom }],
    });
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set', '--pause');

    const exitCode = await billing(client);

    expect(exitCode).toBe(0);
    expect(captured().body).toMatchObject({
      amount: 500,
      thresholds: [
        { ...custom[0], pauseUsage: false },
        { ...custom[1], pauseUsage: false },
        { ...custom[2], pauseUsage: true },
      ],
    });
  });

  it('sets a webhook on the existing budget without --amount', async () => {
    const team = useTeam();
    useUser();
    const captured = useSetBudget({ existing: [existingBudget] });
    client.config.currentTeam = team.id;
    client.setArgv(
      'billing',
      'budgets',
      'set',
      '--webhook',
      'https://example.com/hook'
    );

    const exitCode = await billing(client);

    expect(exitCode).toBe(0);
    expect(captured().body).toMatchObject({
      amount: 500,
      webhookUrl: 'https://example.com/hook',
    });
    const body = captured().body as { thresholds: { pauseUsage: boolean }[] };
    expect(body.thresholds[2].pauseUsage).toBe(true);
  });

  it('keeps the existing webhook when updating pause', async () => {
    const team = useTeam();
    useUser();
    const captured = useSetBudget({
      existing: [
        {
          ...existingBudget,
          webhook: { id: 'hook_1', url: 'https://example.com/existing' },
          thresholds: buildThresholds({}),
        },
      ],
    });
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set', '--pause');

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput('https://example.com/existing');
    expect(await exitCodePromise).toBe(0);
    expect(captured().body).toMatchObject({ amount: 500 });
    expect(captured().body).not.toHaveProperty('webhookUrl');
  });

  it('keeps pause when only the amount changes', async () => {
    const team = useTeam();
    useUser();
    const captured = useSetBudget({ existing: [existingBudget] });
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set', '--amount', '800');

    const exitCode = await billing(client);

    expect(exitCode).toBe(0);
    const body = captured().body as {
      amount: number;
      thresholds: { pauseUsage: boolean }[];
    };
    expect(body.amount).toBe(800);
    expect(body.thresholds[2].pauseUsage).toBe(true);
  });

  it('does not rebuild custom thresholds when only --amount is passed', async () => {
    const team = useTeam();
    useUser();
    const custom = [
      {
        percent: 50,
        sendNotifications: false,
        triggerWebhook: false,
        pauseUsage: false,
      },
      {
        percent: 75,
        sendNotifications: false,
        triggerWebhook: false,
        pauseUsage: false,
      },
    ];
    const captured = useSetBudget({
      existing: [{ ...existingBudget, thresholds: custom }],
    });
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set', '--amount', '800');

    const exitCode = await billing(client);

    expect(exitCode).toBe(0);
    expect(captured().body).toMatchObject({
      amount: 800,
      thresholds: custom,
    });
  });

  it('rejects an amount-only update that would keep pause below 100%', async () => {
    const team = useTeam();
    useUser();
    const custom = [
      {
        percent: 50,
        sendNotifications: false,
        triggerWebhook: false,
        pauseUsage: false,
      },
      {
        percent: 75,
        sendNotifications: false,
        triggerWebhook: false,
        pauseUsage: true,
      },
    ];
    const captured = useSetBudget({
      existing: [{ ...existingBudget, thresholds: custom }],
    });
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set', '--amount', '800');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('pauses at 75%');
    expect(await exitCodePromise).toBe(1);
    expect(captured().body).toBeUndefined();
    expect(client.stderr.getFullOutput()).toContain('--no-pause');
  });

  it('rejects a webhook-only update that would keep pause below 100%', async () => {
    const team = useTeam();
    useUser();
    const custom = [
      {
        percent: 50,
        sendNotifications: false,
        triggerWebhook: false,
        pauseUsage: false,
      },
      {
        percent: 75,
        sendNotifications: false,
        triggerWebhook: false,
        pauseUsage: true,
      },
    ];
    const captured = useSetBudget({
      existing: [{ ...existingBudget, thresholds: custom }],
    });
    client.config.currentTeam = team.id;
    client.setArgv(
      'billing',
      'budgets',
      'set',
      '--webhook',
      'https://example.com/hook'
    );

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('pauses at 75%');
    expect(await exitCodePromise).toBe(1);
    expect(captured().body).toBeUndefined();
  });

  it('clears a stored pause below 100% with --no-pause', async () => {
    const team = useTeam();
    useUser();
    const custom = [
      {
        percent: 50,
        sendNotifications: false,
        triggerWebhook: false,
        pauseUsage: false,
      },
      {
        percent: 75,
        sendNotifications: false,
        triggerWebhook: false,
        pauseUsage: true,
      },
    ];
    const captured = useSetBudget({
      existing: [{ ...existingBudget, thresholds: custom }],
    });
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set', '--no-pause');

    const exitCode = await billing(client);

    expect(exitCode).toBe(0);
    expect(captured().body).toMatchObject({
      amount: 500,
      thresholds: [
        { ...custom[0], pauseUsage: false },
        { ...custom[1], pauseUsage: false },
      ],
    });
  });

  it('moves a stored pause from 75% to 100% with --pause', async () => {
    const team = useTeam();
    useUser();
    const custom = [
      {
        percent: 50,
        sendNotifications: false,
        triggerWebhook: false,
        pauseUsage: false,
      },
      {
        percent: 75,
        sendNotifications: false,
        triggerWebhook: false,
        pauseUsage: true,
      },
      {
        percent: 100,
        sendNotifications: false,
        triggerWebhook: false,
        pauseUsage: false,
      },
    ];
    const captured = useSetBudget({
      existing: [{ ...existingBudget, thresholds: custom }],
    });
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set', '--pause');

    const exitCode = await billing(client);

    expect(exitCode).toBe(0);
    expect(captured().body).toMatchObject({
      amount: 500,
      thresholds: [
        { ...custom[0], pauseUsage: false },
        { ...custom[1], pauseUsage: false },
        { ...custom[2], pauseUsage: true },
      ],
    });
  });

  it('turns pause off with --no-pause without --amount', async () => {
    const team = useTeam();
    useUser();
    const captured = useSetBudget({ existing: [existingBudget] });
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set', '--no-pause');

    const exitCode = await billing(client);

    expect(exitCode).toBe(0);
    const body = captured().body as { thresholds: { pauseUsage: boolean }[] };
    expect(body.thresholds.every(t => t.pauseUsage === false)).toBe(true);
    expect(client.stdout.getFullOutput()).toMatch(
      /type\s+name\s+amount\s+status\s+pause\s+webhook/
    );
    expect(client.stdout.getFullOutput()).toContain('no');
    expect(client.stdout.getFullOutput()).toContain('team');
  });

  it('clears the webhook with --no-webhook', async () => {
    const team = useTeam();
    useUser();
    const captured = useSetBudget({
      existing: [
        {
          ...existingBudget,
          webhook: { id: 'hook_1', url: 'https://example.com/hook' },
        },
      ],
    });
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set', '--no-webhook');

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput('—');
    expect(await exitCodePromise).toBe(0);
    const body = captured().body as {
      webhookUrl?: string | null;
      thresholds: { triggerWebhook: boolean }[];
    };
    expect(body.webhookUrl).toBeNull();
    expect(body.thresholds.every(t => t.triggerWebhook === false)).toBe(true);
  });

  it('errors when --webhook and --no-webhook are both passed', async () => {
    const team = useTeam();
    useUser();
    client.config.currentTeam = team.id;
    client.setArgv(
      'billing',
      'budgets',
      'set',
      '--webhook',
      'https://example.com/hook',
      '--no-webhook'
    );

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('--webhook and --no-webhook');
    expect(await exitCodePromise).toBe(2);
  });

  it('errors when --pause and --no-pause are both passed', async () => {
    const team = useTeam();
    useUser();
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set', '--pause', '--no-pause');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('--pause and --no-pause');
    expect(await exitCodePromise).toBe(2);
  });

  it('errors when no flags are passed', async () => {
    const team = useTeam();
    useUser();
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('--amount');
    expect(await exitCodePromise).toBe(2);
  });

  it('errors when updating without an existing budget', async () => {
    const team = useTeam();
    useUser();
    useSetBudget();
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set', '--pause');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('No budget to update');
    expect(await exitCodePromise).toBe(1);
  });

  it('errors when --amount is below 1', async () => {
    const team = useTeam();
    useUser();
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set', '--amount', '0');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('at least $1');
    expect(await exitCodePromise).toBe(2);
  });

  it('errors when --amount is not a whole number', async () => {
    const team = useTeam();
    useUser();
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set', '--amount', '10.5');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('whole number');
    expect(await exitCodePromise).toBe(2);
  });

  it('rejects positional arguments instead of setting the team budget', async () => {
    const team = useTeam();
    useUser();
    client.config.currentTeam = team.id;
    client.setArgv(
      'billing',
      'budgets',
      'set',
      'project',
      'my-app',
      '--amount',
      '200',
      '--pause'
    );

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('Unexpected argument "project"');
    expect(await exitCodePromise).toBe(2);
  });

  it('emits the saved budget with --json without listing again', async () => {
    const team = useTeam('team_dummy');
    useUser();
    const captured = useSetBudget({ existing: [existingBudget] });
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set', '--amount', '800', '--json');

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput('"id": "budget_1"');
    expect(await exitCodePromise).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      teamId: team.id,
      teamSlug: team.slug,
      target: { scope: 'team', scopeId: team.id, name: team.slug },
      outcome: 'updated',
      budget: { ...existingBudget, scopeName: team.slug, amount: 800 },
    });
    expect(captured().gets).toBe(1);
  });

  it('emits outcome created with --json when there was no budget', async () => {
    const team = useTeam();
    useUser();
    useSetBudget();
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set', '--amount', '500', '--json');

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput('"outcome": "created"');
    expect(await exitCodePromise).toBe(0);
    const out = JSON.parse(client.stdout.getFullOutput());
    expect(out.budget).toMatchObject({ id: 'budget_1', scope: 'team' });
    expect(out).not.toHaveProperty('webhookSecret');
  });

  it('does not fetch spend', async () => {
    const team = useTeam();
    useUser();
    useSetBudget({ existing: [existingBudget] });
    let spendRequests = 0;
    client.scenario.get('/teams/:teamId/spend', (_req, res) => {
      spendRequests++;
      res.json({ data: { currentSpend: 12_500, avgSpend: null } });
    });
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set', '--amount', '800');

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput('$800');
    expect(await exitCodePromise).toBe(0);
    expect(spendRequests).toBe(0);
  });

  it('accepts --format json', async () => {
    const team = useTeam();
    useUser();
    useSetBudget({ existing: [existingBudget] });
    client.config.currentTeam = team.id;
    client.setArgv(
      'billing',
      'budgets',
      'set',
      '--amount',
      '800',
      '--format',
      'json'
    );

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput('"amount": 800');
    expect(await exitCodePromise).toBe(0);
  });

  it('rejects an empty --webhook and requires --no-webhook to clear', async () => {
    const team = useTeam();
    useUser();
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set', '--webhook', '');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('--no-webhook');
    expect(await exitCodePromise).toBe(2);
  });

  it('includes webhookSecret in --json when the POST created a webhook', async () => {
    const team = useTeam();
    useUser();
    useSetBudget({ webhookSecret: 'whsec_abc123' });
    client.config.currentTeam = team.id;
    client.setArgv(
      'billing',
      'budgets',
      'set',
      '--amount',
      '100',
      '--webhook',
      'https://example.com/hook',
      '--json'
    );

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput('"webhookSecret": "whsec_abc123"');
    expect(await exitCodePromise).toBe(0);
    const out = JSON.parse(client.stdout.getFullOutput());
    expect(out).toMatchObject({
      outcome: 'created',
      webhookSecret: 'whsec_abc123',
    });
    // The secret prints once, at the top level, not inside the budget.
    expect(out.budget.webhook).toEqual({
      id: 'hook_1',
      url: 'https://example.com/hook',
    });
  });

  it('prints the API error when POST fails', async () => {
    const team = useTeam();
    useUser();
    client.scenario.get('/v2/budgets', (_req, res) => {
      res.json({ data: [], pagination: { count: 0, next: null } });
    });
    client.scenario.post('/v2/budgets', (_req, res) => {
      res.status(400).json({ error: { message: 'pause not supported' } });
    });
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'set', '--amount', '500', '--pause');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('pause not supported');
    expect(await exitCodePromise).toBe(1);
    expect(client.stderr.getFullOutput()).not.toContain('before retrying');
  });

  it('tells the user to inspect the resolved team before retrying a 5xx save', async () => {
    const team = useTeam();
    useUser();
    client.scenario.get('/v2/budgets', (_req, res) => {
      res.json({ data: [], pagination: { count: 0, next: null } });
    });
    client.scenario.post('/v2/budgets', (_req, res) => {
      res.status(500).json({ error: { message: 'save failed' } });
    });
    client.config.currentTeam = team.id;
    client.setArgv(
      '--cwd',
      '/tmp',
      '--scope',
      'other-team',
      'billing',
      'budgets',
      'set',
      '--amount',
      '500'
    );

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('save failed');
    expect(await exitCodePromise).toBe(1);
    const err = client.stderr.getFullOutput();
    expect(err).toContain('before retrying');
    expect(err).toContain('--cwd /tmp');
    expect(err).toContain(`--scope ${team.slug}`);
    expect(err).not.toContain('--scope other-team');
  });

  it('errors on an invalid --format', async () => {
    const team = useTeam();
    useUser();
    client.config.currentTeam = team.id;
    client.setArgv(
      'billing',
      'budgets',
      'set',
      '--amount',
      '500',
      '--format',
      'table'
    );

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('Invalid output format');
    expect(await exitCodePromise).toBe(2);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:budgets', value: 'budgets' },
      { key: 'subcommand:set', value: 'set' },
    ]);
  });

  it('records a normalized --format json in telemetry', async () => {
    const team = useTeam();
    useUser();
    useSetBudget({ existing: [existingBudget] });
    client.config.currentTeam = team.id;
    client.setArgv(
      'billing',
      'budgets',
      'set',
      '--amount',
      '800',
      '--format',
      'JSON'
    );

    const exitCode = await billing(client);

    expect(exitCode).toBe(0);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:budgets', value: 'budgets' },
      { key: 'subcommand:set', value: 'set' },
      { key: 'option:amount', value: '[REDACTED]' },
      { key: 'option:format', value: 'json' },
    ]);
  });
});
