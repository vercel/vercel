import { describe, expect, it } from 'vitest';
import { client } from '../../../mocks/client';
import { useTeam } from '../../../mocks/team';
import {
  TEAM_BUDGET,
  buildThresholds,
  createBudget,
  findBudget,
  formatUsd,
  formatUsdWhole,
  getTeamSpend,
  listBudgetAlerts,
  listBudgets,
  pausePercentsOutside100,
  removeBudget,
  thresholdsForSet,
  budgetJson,
  removeReceipt,
  setReceipt,
  updateBudget,
  type Budget,
  type BudgetThreshold,
} from '../../../../src/util/budget/api';

const teamRow: Budget = {
  id: 'budget_team',
  ownerId: 'team_dummy',
  scope: 'team',
  scopeId: 'team_dummy',
  amount: 500,
  status: 'active',
  createdAt: 1_788_220_800_000,
  updatedAt: 1_788_220_800_000,
  thresholds: buildThresholds({ pause: true }),
  webhook: null,
};

const customThresholds: BudgetThreshold[] = [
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

describe('budget api helpers', () => {
  it('formats whole dollars and cents', () => {
    expect(formatUsdWhole(5000)).toBe('$5,000');
    expect(formatUsd(125.5)).toBe('$125.50');
  });

  it('keeps custom thresholds when only the amount changes', () => {
    expect(
      thresholdsForSet({
        existing: customThresholds,
        pause: true,
        pauseSpecified: false,
        webhookSpecified: false,
      })
    ).toEqual(customThresholds);
  });

  it('applies dashboard defaults when creating', () => {
    expect(
      thresholdsForSet({
        pause: true,
        pauseSpecified: true,
        webhookUrl: 'https://example.com/hook',
        webhookSpecified: true,
      })
    ).toEqual(
      buildThresholds({
        pause: true,
        webhookUrl: 'https://example.com/hook',
      })
    );
  });

  it('does not enable pause below 100%', () => {
    expect(
      thresholdsForSet({
        existing: customThresholds,
        pause: true,
        pauseSpecified: true,
        webhookSpecified: false,
      })
    ).toEqual(
      customThresholds.map(threshold => ({
        ...threshold,
        pauseUsage: false,
      }))
    );
    expect(pausePercentsOutside100(customThresholds)).toEqual([75]);
    expect(pausePercentsOutside100(buildThresholds({ pause: true }))).toEqual(
      []
    );
  });

  it('moves pause onto the 100% row without resetting notifications', () => {
    const with100: BudgetThreshold[] = [
      ...customThresholds,
      {
        percent: 100,
        sendNotifications: false,
        triggerWebhook: false,
        pauseUsage: false,
      },
    ];
    expect(
      thresholdsForSet({
        existing: with100,
        pause: true,
        pauseSpecified: true,
        webhookSpecified: false,
      })
    ).toEqual([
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
        pauseUsage: true,
      },
    ]);
  });

  it('lists every scope by default and treats missing data as []', async () => {
    const team = useTeam();
    client.config.currentTeam = team.id;
    let query: unknown;
    client.scenario.get('/v2/budgets', (req, res) => {
      query = req.query;
      res.json({});
    });

    expect(await listBudgets(client)).toEqual([]);
    expect(query).not.toHaveProperty('scope');
    expect(query).toMatchObject({ limit: '100' });
  });

  it('follows pagination.next until the last page', async () => {
    const team = useTeam();
    client.config.currentTeam = team.id;
    const queries: Record<string, unknown>[] = [];
    client.scenario.get('/v2/budgets', (req, res) => {
      queries.push(req.query);
      if (!req.query.next) {
        res.json({ data: [teamRow], pagination: { count: 1, next: 'page_2' } });
        return;
      }
      res.json({
        data: [
          { ...teamRow, id: 'budget_2', scope: 'project', scopeId: 'prj_1' },
        ],
        pagination: { count: 1, next: null },
      });
    });

    const budgets = await listBudgets(client);
    expect(budgets.map(b => b.id)).toEqual(['budget_team', 'budget_2']);
    expect(queries).toHaveLength(2);
    expect(queries[1]).toMatchObject({ next: 'page_2' });
  });

  it('sends the selector scope when one is given', async () => {
    const team = useTeam();
    client.config.currentTeam = team.id;
    let query: unknown;
    client.scenario.get('/v2/budgets', (req, res) => {
      query = req.query;
      res.json({ data: [] });
    });

    await listBudgets(client, TEAM_BUDGET);
    expect(query).toMatchObject({ scope: 'team' });
  });

  it('asks for active budgets and keeps the newest per slot', async () => {
    const team = useTeam();
    client.config.currentTeam = team.id;
    let query: Record<string, unknown> = {};
    client.scenario.get('/v2/budgets', (req, res) => {
      query = req.query;
      res.json({
        data: [
          { ...teamRow, id: 'budget_new_plan' },
          { ...teamRow, id: 'budget_old_plan' },
        ],
        pagination: { count: 2, next: null },
      });
    });

    const found = await findBudget(client, TEAM_BUDGET);
    expect(query).toMatchObject({ scope: 'team', status: 'active' });
    expect(found?.id).toBe('budget_new_plan');
  });

  it('keeps project budgets with no scopeId in one slot', async () => {
    const team = useTeam();
    client.config.currentTeam = team.id;
    client.scenario.get('/v2/budgets', (_req, res) => {
      res.json({
        data: [
          { ...teamRow, id: 'budget_a', scope: 'project', scopeId: null },
          { ...teamRow, id: 'budget_b', scope: 'project', scopeId: null },
          { ...teamRow, id: 'budget_c', scope: 'project', scopeId: 'prj_1' },
        ],
      });
    });

    const budgets = await listBudgets(client);
    expect(budgets.map(b => b.id)).toEqual(['budget_a', 'budget_c']);
  });

  it('returns undefined when the team has no budget', async () => {
    const team = useTeam();
    client.config.currentTeam = team.id;
    client.scenario.get('/v2/budgets', (_req, res) => {
      res.json({ data: [], pagination: { count: 0, next: null } });
    });

    expect(await findBudget(client, TEAM_BUDGET)).toBeUndefined();
  });

  it('does not retry POST /v2/budgets', async () => {
    const team = useTeam();
    client.config.currentTeam = team.id;
    let posts = 0;
    client.scenario.post('/v2/budgets', (_req, res) => {
      posts += 1;
      res.status(500).json({ error: { message: 'save failed' } });
    });

    await expect(
      createBudget(client, {
        amount: 500,
        scope: 'team',
        thresholds: buildThresholds({}),
      })
    ).rejects.toThrow(/save failed/);
    expect(posts).toBe(1);
  });

  it('patches by id with status active and does not retry', async () => {
    const team = useTeam();
    client.config.currentTeam = team.id;
    let patches = 0;
    let body: unknown;
    let budgetId: string | undefined;
    client.scenario.patch('/v2/budgets/:budgetId', (req, res) => {
      patches += 1;
      body = req.body;
      budgetId = req.params.budgetId;
      res.status(500).json({ error: { message: 'save failed' } });
    });

    await expect(
      updateBudget(client, 'budget_team', {
        amount: 800,
        thresholds: buildThresholds({}),
        webhookUrl: null,
      })
    ).rejects.toThrow(/save failed/);
    expect(patches).toBe(1);
    expect(budgetId).toBe('budget_team');
    expect(body).toMatchObject({
      amount: 800,
      status: 'active',
      webhookUrl: null,
    });
  });

  it('omits webhookUrl on PATCH when it is not given', async () => {
    const team = useTeam();
    client.config.currentTeam = team.id;
    let body: unknown;
    client.scenario.patch('/v2/budgets/:budgetId', (req, res) => {
      body = req.body;
      res.json(teamRow);
    });

    await updateBudget(client, 'budget_team', {
      amount: 800,
      thresholds: buildThresholds({}),
    });
    expect(body).not.toHaveProperty('webhookUrl');
  });

  it('posts organization scope without inventing project fields', async () => {
    const team = useTeam();
    client.config.currentTeam = team.id;
    let body: unknown;
    client.scenario.post('/v2/budgets', (req, res) => {
      body = req.body;
      res.json({});
    });

    await createBudget(client, {
      amount: 1000,
      scope: 'organization',
      thresholds: buildThresholds({ pause: false }),
    });
    expect(body).toMatchObject({ amount: 1000, scope: 'organization' });
    expect(body).not.toHaveProperty('scopeId');
  });

  it('omits scope on team spend and falls back when data is missing', async () => {
    const team = useTeam();
    client.config.currentTeam = team.id;
    let query: unknown;
    client.scenario.get('/teams/:teamId/spend', (req, res) => {
      query = req.query;
      res.json({});
    });

    const spend = await getTeamSpend(client, team.id, TEAM_BUDGET);
    expect(spend).toEqual({ currentSpend: null, avgSpend: null });
    expect(query).toMatchObject({ include: 'current' });
    expect(query).not.toHaveProperty('scope');
  });

  it('sends scope on organization spend', async () => {
    const team = useTeam();
    client.config.currentTeam = team.id;
    let query: unknown;
    client.scenario.get('/teams/:teamId/spend', (req, res) => {
      query = req.query;
      res.json({ data: { currentSpend: 1, avgSpend: 1 } });
    });

    await getTeamSpend(client, team.id, { scope: 'organization' });
    expect(query).toMatchObject({ scope: 'organization', include: 'current' });
  });

  it('reads organization spend by orgId without the current team', async () => {
    const team = useTeam();
    client.config.currentTeam = team.id;
    let query: unknown;
    client.scenario.get(
      '/v2/organizations/:organizationId/budget-spend',
      (req, res) => {
        expect(req.params.organizationId).toBe('org_acme');
        query = req.query;
        res.json({ data: { currentSpend: 30_200, avgSpend: null } });
      }
    );

    const spend = await getTeamSpend(client, team.id, {
      scope: 'organization',
      orgId: 'org_acme',
    });
    expect(spend).toEqual({ currentSpend: 30_200, avgSpend: null });
    expect(query).toEqual({ scope: 'organization', include: 'current' });
  });

  it('sends orgId instead of the current team for an organization selector', async () => {
    const team = useTeam();
    client.config.currentTeam = team.id;
    const selector = { scope: 'organization' as const, orgId: 'org_acme' };
    const queries: unknown[] = [];
    const orgRow = { ...teamRow, scope: 'organization', scopeId: 'org_acme' };
    client.scenario.get('/v2/budgets', (req, res) => {
      queries.push(req.query);
      res.json({ data: [orgRow], pagination: { count: 1, next: null } });
    });
    client.scenario.post('/v2/budgets', (req, res) => {
      queries.push(req.query);
      res.status(201).json(orgRow);
    });
    client.scenario.patch('/v2/budgets/:budgetId', (req, res) => {
      queries.push(req.query);
      res.json(orgRow);
    });
    client.scenario.delete('/v2/budgets/:budgetId', (req, res) => {
      queries.push(req.query);
      res.json({ ...orgRow, status: 'deleted' });
    });
    client.scenario.get('/v2/budget-alerts', (req, res) => {
      queries.push(req.query);
      res.json({ data: [], pagination: { count: 0, next: null } });
    });
    const input = { amount: 100, thresholds: buildThresholds({}) };

    await listBudgets(client, selector);
    await createBudget(client, { ...input, ...selector });
    await updateBudget(client, 'budget_org', input, selector);
    await removeBudget(client, 'budget_org', selector);
    await listBudgetAlerts(client, selector);

    expect(queries).toEqual([
      expect.objectContaining({ scope: 'organization', orgId: 'org_acme' }),
      { orgId: 'org_acme' },
      { orgId: 'org_acme' },
      { orgId: 'org_acme' },
      { scope: 'organization', orgId: 'org_acme' },
    ]);
    for (const query of queries) {
      expect(query).not.toHaveProperty('teamId');
    }
  });

  it('drops only the webhook secret from budget JSON', () => {
    const withSecret: Budget = {
      ...teamRow,
      webhook: { id: 'hook_1', url: 'https://example.com/ok', secret: 's' },
    };
    expect(budgetJson(withSecret, 'dummy')).toEqual({
      ...teamRow,
      scopeName: 'dummy',
      webhook: { id: 'hook_1', url: 'https://example.com/ok' },
    });
    expect(budgetJson(teamRow, null)).toEqual({ ...teamRow, scopeName: null });
  });

  it('puts scopeName right after scopeId', () => {
    const keys = Object.keys(budgetJson(teamRow, 'dummy'));
    expect(keys.indexOf('scopeName')).toBe(keys.indexOf('scopeId') + 1);
  });

  it('nests the budget in receipts and puts the secret at the top level', () => {
    const team = { id: 'team_dummy', slug: 'dummy', type: 'team' as const };
    expect(
      setReceipt({
        owner: team,
        target: { scope: 'team', scopeId: 'team_dummy', name: 'dummy' },
        outcome: 'created',
        budget: {
          ...teamRow,
          webhook: { id: 'hook_1', url: null, secret: 'whsec_1' },
        },
      })
    ).toEqual({
      teamId: 'team_dummy',
      teamSlug: 'dummy',
      target: { scope: 'team', scopeId: 'team_dummy', name: 'dummy' },
      outcome: 'created',
      budget: {
        ...teamRow,
        scopeName: 'dummy',
        webhook: { id: 'hook_1', url: null },
      },
      webhookSecret: 'whsec_1',
    });
    const target = {
      scope: 'project' as const,
      scopeId: 'prj_1',
      name: 'web',
    };
    expect(removeReceipt({ owner: team, target, budget: null })).toEqual({
      teamId: 'team_dummy',
      teamSlug: 'dummy',
      target,
      outcome: 'unchanged',
      alreadyAbsent: true,
      budget: null,
    });
  });

  it('names an organization owner in receipts', () => {
    const target = {
      scope: 'organization' as const,
      scopeId: 'org_acme',
      name: 'acme',
    };
    expect(
      removeReceipt({
        owner: { id: 'org_acme', slug: 'acme', type: 'organization' },
        target,
        budget: null,
      })
    ).toEqual({
      organizationId: 'org_acme',
      organizationSlug: 'acme',
      target,
      outcome: 'unchanged',
      alreadyAbsent: true,
      budget: null,
    });
  });

  it('deletes by id', async () => {
    const team = useTeam();
    client.config.currentTeam = team.id;
    let deletedId: string | undefined;
    client.scenario.delete('/v2/budgets/:budgetId', (req, res) => {
      deletedId = req.params.budgetId;
      res.json({ ...teamRow, status: 'deleted' });
    });

    const deleted = await removeBudget(client, 'budget_team');
    expect(deletedId).toBe('budget_team');
    expect(deleted.status).toBe('deleted');
  });

  it('sends only the alert filters that are set', async () => {
    const team = useTeam();
    client.config.currentTeam = team.id;
    let query: unknown;
    client.scenario.get('/v2/budget-alerts', (req, res) => {
      query = req.query;
      res.json({ data: [], pagination: { count: 0, next: 'cur_2' } });
    });

    const page = await listBudgetAlerts(client, TEAM_BUDGET, {
      since: 1_000,
      limit: 5,
    });

    expect(page).toEqual({ data: [], next: 'cur_2' });
    expect(query).toEqual({
      teamId: team.id,
      scope: 'team',
      since: '1000',
      limit: '5',
    });
  });

  it('treats a missing alerts list as []', async () => {
    const team = useTeam();
    client.config.currentTeam = team.id;
    let query: unknown;
    client.scenario.get('/v2/budget-alerts', (req, res) => {
      query = req.query;
      res.json({});
    });

    expect(await listBudgetAlerts(client, TEAM_BUDGET)).toEqual({
      data: [],
      next: null,
    });
    expect(query).toEqual({ teamId: team.id, scope: 'team' });
  });
});
