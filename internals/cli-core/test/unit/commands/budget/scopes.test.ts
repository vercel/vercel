import { afterEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import billing from '../../../../src/commands/billing';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import { buildThresholds } from '../../../../src/util/budget/api';
import {
  decodeBudgetAlertsCursor,
  encodeBudgetAlertsCursor,
} from '../../../../src/util/budget/alerts-cursor';

type Row = Record<string, unknown>;

const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const project = { id: 'prj_web', name: 'web' };
const products = [
  { id: 'prod_fn', name: 'Function Duration', budgetId: null },
  { id: 'prod_edge', name: 'Edge Requests', budgetId: 'budget_edge' },
  { id: 'prod_ci', name: 'Vercel CI', budgetId: null, pausable: true },
];

function setup() {
  const team = useTeam();
  useUser();
  client.config.currentTeam = team.id;
  client.scenario.get(`/v9/projects/${project.name}`, (_req, res) => {
    res.json(project);
  });
  client.scenario.get(`/v9/projects/${project.id}`, (_req, res) => {
    res.json(project);
  });
  client.scenario.get('/v2/budget-products', (_req, res) => {
    res.json({ data: products, pagination: { count: 3, next: null } });
  });
  return team;
}

function budget(overrides: Row = {}): Row {
  return {
    id: 'budget_1',
    ownerId: 'team_dummy',
    scope: 'team',
    scopeId: 'team_dummy',
    amount: 500,
    status: 'active',
    createdAt: Date.UTC(2026, 8, 1),
    updatedAt: Date.UTC(2026, 8, 1),
    thresholds: buildThresholds({}),
    webhook: null,
    ...overrides,
  };
}

/** Lists `existing`, and records every list query and write. */
function useBudgetsApi(existing: Row[] = []) {
  const lists: Record<string, string>[] = [];
  const writes: { method: string; path: string; body: Row }[] = [];
  const writeQueries: Record<string, string>[] = [];
  client.scenario.get('/v2/budgets', (req, res) => {
    const query = req.query as Record<string, string>;
    lists.push(query);
    const data = existing.filter(
      row =>
        (!query.status || row.status === query.status) &&
        (!query.scope || query.scope.split(',').includes(String(row.scope))) &&
        (!query.scopeId || row.scopeId === query.scopeId)
    );
    res.json({ data, pagination: { count: data.length, next: null } });
  });
  client.scenario.post('/v2/budgets', (req, res) => {
    const body = req.body as Row;
    writes.push({ method: 'POST', path: req.path, body });
    writeQueries.push(req.query as Record<string, string>);
    res.status(201).json(
      budget({
        id: 'budget_new',
        scope: body.scope,
        scopeId: body.scopeId ?? 'team_dummy',
        amount: body.amount,
        thresholds: body.thresholds,
      })
    );
  });
  client.scenario.patch('/v2/budgets/:budgetId', (req, res) => {
    const body = req.body as Row;
    writes.push({ method: 'PATCH', path: req.path, body });
    writeQueries.push(req.query as Record<string, string>);
    const prior = existing.find(row => row.id === req.params.budgetId) ?? {};
    res.json({ ...prior, ...body });
  });
  client.scenario.delete('/v2/budgets/:budgetId', (req, res) => {
    writes.push({ method: 'DELETE', path: req.path, body: {} });
    writeQueries.push(req.query as Record<string, string>);
    const prior = existing.find(row => row.id === req.params.budgetId) ?? {};
    res.json({ ...prior, status: 'deleted' });
  });
  return { lists, writes, writeQueries };
}

const acme = {
  organizationId: 'org_acme',
  slug: 'acme',
  name: 'Acme',
  teamId: 'team_root',
  teamCount: 2,
  createdAt: '2026-09-01T00:00:00.000Z',
  updatedAt: '2026-09-01T00:00:00.000Z',
};

/** Organization acme, which the user is an admin of. */
function useOrganization() {
  client.scenario.get('/v1/organizations', (_req, res) => {
    res.json({ organizations: [acme] });
  });
  client.scenario.get('/v1/organizations/org_acme', (_req, res) => {
    res.json(acme);
  });
}

describe('budget scopes', () => {
  describe('options', () => {
    it.each([
      [
        ['--project', 'web', '--product', 'prod_fn'],
        "Can't use --project with --product.",
      ],
      [
        ['--organization', 'acme', '--project', 'web'],
        "Can't use --organization with --project.",
      ],
      [['--project', ' '], 'Provide a project name or ID with --project.'],
      [
        ['--organization', ''],
        'Provide an organization slug or ID with --organization.',
      ],
    ])('rejects %j before any request', async (options, message) => {
      setup();
      const api = useBudgetsApi();
      client.setArgv(
        'billing',
        'budgets',
        'set',
        ...options,
        '--amount',
        '100'
      );

      expect(await billing(client)).toBe(2);
      expect(client.stderr.getFullOutput()).toContain(message);
      expect(api.lists).toHaveLength(0);
    });
  });

  describe('set', () => {
    it('creates a project budget that pauses the project', async () => {
      setup();
      const api = useBudgetsApi();
      client.setArgv(
        'billing',
        'budgets',
        'set',
        '--project',
        'web',
        '--amount',
        '200',
        '--pause'
      );

      expect(await billing(client)).toBe(0);
      expect(api.lists).toEqual([
        expect.objectContaining({ scope: 'project', scopeId: 'prj_web' }),
      ]);
      expect(api.writes).toHaveLength(1);
      expect(api.writes[0].method).toBe('POST');
      expect(api.writes[0].body).toMatchObject({
        scope: 'project',
        scopeId: 'prj_web',
        amount: 200,
      });
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Pause project web at 100% ($200).');
      expect(stderr).toContain('Budget created on project web.');
      expect(client.stdout.getFullOutput()).toMatch(/project\s+web/);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:budgets', value: 'budgets' },
        { key: 'subcommand:set', value: 'set' },
        { key: 'option:project', value: '[REDACTED]' },
        { key: 'option:amount', value: '[REDACTED]' },
        { key: 'flag:pause', value: 'TRUE' },
      ]);
    });

    it('updates the project budget that already exists, selected with -p and an ID', async () => {
      setup();
      const api = useBudgetsApi([
        budget({ id: 'budget_web', scope: 'project', scopeId: 'prj_web' }),
      ]);
      client.setArgv(
        'billing',
        'budgets',
        'set',
        '-p',
        'prj_web',
        '--amount',
        '300'
      );

      expect(await billing(client)).toBe(0);
      expect(api.writes).toEqual([
        expect.objectContaining({
          method: 'PATCH',
          path: '/v2/budgets/budget_web',
        }),
      ]);
      expect(client.stderr.getFullOutput()).toContain(
        'Budget updated on project web.'
      );
    });

    it('errors when the project is not on the team', async () => {
      const team = setup();
      client.scenario.get('/v9/projects/nope', (_req, res) => {
        res.status(404).json({
          error: { code: 'not_found', message: 'Project not found' },
        });
      });
      const api = useBudgetsApi();
      client.setArgv(
        'billing',
        'budgets',
        'set',
        '--project',
        'nope',
        '--amount',
        '200'
      );

      expect(await billing(client)).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        `Project "nope" was not found on team ${team.slug}.`
      );
      expect(api.writes).toHaveLength(0);
    });

    it.each([
      'acme',
      'org_acme',
    ])('creates the organization budget by orgId with --organization %s', async organization => {
      setup();
      useOrganization();
      const api = useBudgetsApi();
      client.setArgv(
        'billing',
        'budgets',
        'set',
        '--organization',
        organization,
        '--amount',
        '10000',
        '--json'
      );

      expect(await billing(client)).toBe(0);
      expect(api.lists).toEqual([
        expect.objectContaining({ scope: 'organization', orgId: 'org_acme' }),
      ]);
      expect(api.lists[0]).not.toHaveProperty('scopeId');
      expect(api.lists[0]).not.toHaveProperty('teamId');
      expect(api.writes[0].body).toMatchObject({
        scope: 'organization',
        amount: 10000,
      });
      expect(api.writes[0].body).not.toHaveProperty('scopeId');
      expect(api.writeQueries).toEqual([{ orgId: 'org_acme' }]);
      const json = JSON.parse(client.stdout.getFullOutput());
      expect(json).toMatchObject({
        organizationId: 'org_acme',
        organizationSlug: 'acme',
        target: { scope: 'organization', scopeId: 'org_acme', name: 'acme' },
        outcome: 'created',
      });
      expect(json).not.toHaveProperty('teamId');
    });

    it('updates the organization budget by orgId', async () => {
      setup();
      useOrganization();
      const api = useBudgetsApi([
        budget({
          id: 'budget_org',
          ownerId: null,
          scope: 'organization',
          scopeId: 'org_acme',
        }),
      ]);
      client.setArgv(
        'billing',
        'budgets',
        'set',
        '--organization',
        'acme',
        '--amount',
        '7000'
      );

      expect(await billing(client)).toBe(0);
      expect(api.writes).toEqual([
        expect.objectContaining({
          method: 'PATCH',
          path: '/v2/budgets/budget_org',
        }),
      ]);
      expect(api.writeQueries).toEqual([{ orgId: 'org_acme' }]);
      expect(client.stderr.getFullOutput()).toContain(
        'Budget updated on organization acme.'
      );
    });

    it('names the organization in the saved budget table', async () => {
      setup();
      useOrganization();
      useBudgetsApi();
      client.setArgv(
        'billing',
        'budgets',
        'set',
        '--organization',
        'acme',
        '--amount',
        '10000'
      );

      expect(await billing(client)).toBe(0);
      expect(client.stdout.getFullOutput()).toMatch(
        /organization\s+acme\s+\$10,000/
      );
    });

    it("reports an organization slug that isn't one of the user's", async () => {
      setup();
      useOrganization();
      const api = useBudgetsApi();
      client.setArgv(
        'billing',
        'budgets',
        'set',
        '--organization',
        'other',
        '--amount',
        '100'
      );

      expect(await billing(client)).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        "Couldn't find organization other. List yours with `vercel organizations list`."
      );
      expect(api.lists).toHaveLength(0);
    });

    it('reports an organization ID the API does not find', async () => {
      setup();
      client.scenario.get('/v1/organizations/org_missing', (_req, res) => {
        res.status(404).json({
          error: { code: 'not_found', message: 'Organization not found' },
        });
      });
      const api = useBudgetsApi();
      client.setArgv(
        'billing',
        'budgets',
        'inspect',
        '--organization',
        'org_missing'
      );

      expect(await billing(client)).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        "Couldn't find organization org_missing."
      );
      expect(api.lists).toHaveLength(0);
    });

    it('inspects the organization budget without a current team', async () => {
      setup();
      client.config.currentTeam = undefined;
      useOrganization();
      const api = useBudgetsApi([
        budget({
          id: 'budget_org',
          ownerId: null,
          scope: 'organization',
          scopeId: 'org_acme',
          amount: 5000,
        }),
      ]);
      const alertQueries: Record<string, string>[] = [];
      client.scenario.get('/v2/budget-alerts', (req, res) => {
        alertQueries.push(req.query as Record<string, string>);
        res.json({ data: [], pagination: { count: 0, next: null } });
      });
      const spendQueries: Record<string, string>[] = [];
      client.scenario.get(
        '/v2/organizations/org_acme/budget-spend',
        (req, res) => {
          spendQueries.push(req.query as Record<string, string>);
          res.json({ data: { currentSpend: 30_200, avgSpend: null } });
        }
      );
      client.setArgv(
        'billing',
        'budgets',
        'inspect',
        '--organization',
        'acme',
        '--json'
      );

      expect(await billing(client)).toBe(0);
      expect(api.lists[0]).toMatchObject({
        scope: 'organization',
        orgId: 'org_acme',
      });
      expect(alertQueries[0]).toMatchObject({
        scope: 'organization',
        orgId: 'org_acme',
      });
      expect(spendQueries).toEqual([
        { scope: 'organization', include: 'current' },
      ]);
      for (const query of [...api.lists, ...alertQueries]) {
        expect(query).not.toHaveProperty('teamId');
      }
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        organizationId: 'org_acme',
        organizationSlug: 'acme',
        target: { scope: 'organization', scopeId: 'org_acme', name: 'acme' },
        spend: { currentSpend: 302, percentUsed: 6 },
        budget: { id: 'budget_org', scopeName: 'acme' },
      });
    });

    it('suggests a command without --scope when the organization has no budget', async () => {
      setup();
      useOrganization();
      useBudgetsApi();
      client.setArgv('billing', 'budgets', 'inspect', '--organization', 'acme');

      expect(await billing(client)).toBe(0);
      expect(client.stderr.getFullOutput()).toContain(
        'No budget set on organization acme. Create one with `vercel billing budgets set --organization acme --amount <dollars>`.'
      );
    });

    it.each([
      ['--project', 'web', { scope: 'project', scopeId: 'prj_web' }],
      ['--product', 'prod_fn', { scope: 'product', scopeId: 'prod_fn' }],
      ['--organization', 'acme', { scope: 'organization' }],
    ])('replaces the disabled budget holding the %s slot', async (option, value, selector) => {
      setup();
      useOrganization();
      const posts: Row[] = [];
      client.scenario.post('/v2/budgets', (req, res) => {
        posts.push(req.body as Row);
        res.status(409).json({
          error: {
            code: 'budget_exists',
            message: 'This slot already has a budget.',
            budgetId: 'budget_old',
            status: 'disabled',
          },
        });
      });
      const api = useBudgetsApi([
        budget({ id: 'budget_old', ...selector, status: 'disabled' }),
      ]);
      client.setArgv(
        'billing',
        'budgets',
        'set',
        option,
        value,
        '--amount',
        '300'
      );

      expect(await billing(client)).toBe(0);
      expect(posts).toEqual([expect.objectContaining(selector)]);
      expect(api.writes).toEqual([
        {
          method: 'PATCH',
          path: '/v2/budgets/budget_old',
          body: expect.objectContaining({
            amount: 300,
            status: 'active',
            webhookUrl: null,
          }),
        },
      ]);
    });

    it('rejects --pause with --organization before any request', async () => {
      setup();
      const api = useBudgetsApi();
      client.setArgv(
        'billing',
        'budgets',
        'set',
        '--organization',
        'acme',
        '--amount',
        '100',
        '--pause'
      );

      expect(await billing(client)).toBe(2);
      expect(client.stderr.getFullOutput()).toContain(
        "Organization budgets can't pause usage."
      );
      expect(api.lists).toHaveLength(0);
    });

    it('rejects --pause on a product that can’t pause before saving', async () => {
      setup();
      const api = useBudgetsApi();
      client.setArgv(
        'billing',
        'budgets',
        'set',
        '--product',
        'prod_fn',
        '--amount',
        '100',
        '--pause'
      );

      expect(await billing(client)).toBe(2);
      expect(client.stderr.getFullOutput()).toContain(
        "Budgets on product Function Duration can't pause usage."
      );
      expect(api.lists).toHaveLength(0);
      expect(api.writes).toHaveLength(0);
    });

    it('pauses a product the API reports as pausable', async () => {
      setup();
      const api = useBudgetsApi();
      client.setArgv(
        'billing',
        'budgets',
        'set',
        '--product',
        'Vercel CI',
        '--amount',
        '100',
        '--pause'
      );

      expect(await billing(client)).toBe(0);
      expect(client.stderr.getFullOutput()).toContain(
        'Pause Vercel CI usage at 100% ($100).'
      );
      expect(client.stderr.getFullOutput()).not.toContain(
        'Production deployments'
      );
      expect(api.writes[0].body).toMatchObject({
        scope: 'product',
        scopeId: 'prod_ci',
        thresholds: buildThresholds({ pause: true }),
      });
    });

    it('creates a product budget by product name', async () => {
      setup();
      const api = useBudgetsApi();
      client.setArgv(
        'billing',
        'budgets',
        'set',
        '--product',
        'function duration',
        '--amount',
        '100',
        '--json'
      );

      expect(await billing(client)).toBe(0);
      expect(api.writes[0].body).toMatchObject({
        scope: 'product',
        scopeId: 'prod_fn',
        amount: 100,
      });
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        target: {
          scope: 'product',
          scopeId: 'prod_fn',
          name: 'Function Duration',
        },
        outcome: 'created',
        budget: { scope: 'product', scopeId: 'prod_fn' },
      });
    });

    it.each([
      ['Edge', 'Did you mean "Edge Requests"?'],
      [
        'Blob',
        'Products that can have one: Edge Requests, Function Duration, Vercel CI.',
      ],
    ])('suggests products when %s does not match', async (name, hint) => {
      const team = setup();
      const api = useBudgetsApi();
      client.setArgv(
        'billing',
        'budgets',
        'set',
        '--product',
        name,
        '--amount',
        '100'
      );

      expect(await billing(client)).toBe(2);
      expect(client.stderr.getFullOutput()).toContain(
        `Product "${name}" can't have a budget on team ${team.slug}. ${hint}`
      );
      expect(api.lists).toHaveLength(0);
    });

    it('repeats the scope option in the create hint', async () => {
      const team = setup();
      useBudgetsApi();
      client.setArgv(
        'billing',
        'budgets',
        'set',
        '--project',
        'web',
        '--no-pause'
      );

      expect(await billing(client)).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        `No budget to update on project web. Create one with \`vercel --scope ${team.slug} billing budgets set --project web --amount <dollars>\`.`
      );
    });

    it('quotes a product name in the missing-amount hint', async () => {
      setup();
      client.setArgv(
        'billing',
        'budgets',
        'set',
        '--product',
        'Function Duration'
      );

      expect(await billing(client)).toBe(2);
      expect(client.stderr.getFullOutput()).toContain(
        'billing budgets set --product "Function Duration" --amount <dollars>'
      );
    });
  });

  describe('remove', () => {
    it('deletes the project budget', async () => {
      setup();
      const api = useBudgetsApi([
        budget(),
        budget({ id: 'budget_web', scope: 'project', scopeId: 'prj_web' }),
      ]);
      client.setArgv(
        'billing',
        'budgets',
        'remove',
        '--project',
        'web',
        '--yes'
      );

      expect(await billing(client)).toBe(0);
      expect(api.writes).toEqual([
        expect.objectContaining({
          method: 'DELETE',
          path: '/v2/budgets/budget_web',
        }),
      ]);
      expect(client.stderr.getFullOutput()).toContain(
        'Removed the $500 budget on project web.'
      );
    });

    it('says when the product has no budget', async () => {
      setup();
      useBudgetsApi([budget()]);
      client.setArgv(
        'billing',
        'budgets',
        'rm',
        '--product',
        'prod_fn',
        '--yes',
        '--json'
      );

      expect(await billing(client)).toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        target: { scope: 'product', scopeId: 'prod_fn' },
        outcome: 'unchanged',
        budget: null,
      });
    });
    it('removes a product budget by id after the product leaves the plan', async () => {
      setup();
      const api = useBudgetsApi([
        budget({ id: 'budget_gone', scope: 'product', scopeId: 'prod_gone' }),
      ]);
      client.setArgv(
        'billing',
        'budgets',
        'rm',
        '--product',
        'prod_gone',
        '--yes',
        '--json'
      );

      expect(await billing(client)).toBe(0);
      expect(api.lists[0]).toMatchObject({
        scope: 'product',
        scopeId: 'prod_gone',
      });
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        target: { scope: 'product', scopeId: 'prod_gone', name: null },
        outcome: 'deleted',
      });
    });
  });

  describe('inspect', () => {
    it('says which other scopes have budgets when the team has none', async () => {
      const team = setup();
      const api = useBudgetsApi([
        budget({ id: 'budget_web', scope: 'project', scopeId: 'prj_web' }),
        budget({ id: 'budget_api', scope: 'project', scopeId: 'prj_api' }),
        budget({ id: 'budget_fn', scope: 'product', scopeId: 'prod_fn' }),
      ]);
      client.setArgv('billing', 'budgets', 'inspect');

      expect(await billing(client)).toBe(0);
      expect(api.lists).toHaveLength(1);
      expect(api.lists[0]).not.toHaveProperty('scope');
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(`No budget set on team ${team.slug}.`);
      expect(stderr).toContain(
        `Team ${team.slug} also has 3 budgets on other scopes (2 project, 1 product). List them with \`vercel --scope ${team.slug} billing budgets list\`.`
      );
    });

    it('shows the team budget and counts the others by scope', async () => {
      const team = setup();
      useBudgetsApi([
        budget(),
        budget({ id: 'budget_web', scope: 'project', scopeId: 'prj_web' }),
        budget({ id: 'budget_api', scope: 'project', scopeId: 'prj_api' }),
        budget({ id: 'budget_fn', scope: 'product', scopeId: 'prod_fn' }),
      ]);
      client.setArgv('billing', 'budgets', 'inspect', '--json');

      expect(await billing(client)).toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        target: { scope: 'team', scopeId: team.id },
        budget: { id: 'budget_1', scope: 'team' },
        otherBudgets: { count: 3, byScope: { project: 2, product: 1 } },
      });
    });

    it('leaves out other budgets when a scope option is given', async () => {
      setup();
      useBudgetsApi([
        budget(),
        budget({ id: 'budget_web', scope: 'project', scopeId: 'prj_web' }),
      ]);
      client.setArgv(
        'billing',
        'budgets',
        'inspect',
        '--project',
        'web',
        '--json'
      );

      expect(await billing(client)).toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput())).not.toHaveProperty(
        'otherBudgets'
      );
      expect(client.stderr.getFullOutput()).not.toContain('other scopes');
    });

    it('reads spend and alerts for the product budget', async () => {
      setup();
      useBudgetsApi([
        budget({ id: 'budget_fn', scope: 'product', scopeId: 'prod_fn' }),
      ]);
      const spendQueries: Record<string, string>[] = [];
      client.scenario.get('/teams/:teamId/spend', (req, res) => {
        spendQueries.push(req.query as Record<string, string>);
        res.json({ data: { currentSpend: 5_000, avgSpend: null } });
      });
      const alertQueries: Record<string, string>[] = [];
      client.scenario.get('/v2/budget-alerts', (req, res) => {
        alertQueries.push(req.query as Record<string, string>);
        res.json({ data: [], pagination: { count: 0, next: null } });
      });
      client.setArgv(
        'billing',
        'budgets',
        'inspect',
        '--product',
        'prod_fn',
        '--json'
      );

      expect(await billing(client)).toBe(0);
      expect(spendQueries[0]).toMatchObject({
        scope: 'product',
        scopeId: 'prod_fn',
      });
      expect(alertQueries[0]).toMatchObject({
        scope: 'product',
        scopeId: 'prod_fn',
      });
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        target: { scope: 'product', name: 'Function Duration' },
        spend: { currentSpend: 50, percentUsed: 10 },
        budget: { id: 'budget_fn' },
      });
    });
  });

  describe('list', () => {
    it.each([
      [['--type', 'team'], 'team', ['budget_1']],
      [
        ['--type', 'product', '--type', 'project'],
        'project,product',
        ['budget_web', 'budget_fn'],
      ],
      [
        ['--type', 'project,product'],
        'project,product',
        ['budget_web', 'budget_fn'],
      ],
    ])('lists whole scopes with %j', async (options, scope, ids) => {
      setup();
      const api = useBudgetsApi([
        budget(),
        budget({ id: 'budget_web', scope: 'project', scopeId: 'prj_web' }),
        budget({ id: 'budget_fn', scope: 'product', scopeId: 'prod_fn' }),
      ]);
      client.setArgv('billing', 'budgets', 'list', ...options, '--json');

      expect(await billing(client)).toBe(0);
      expect(api.lists).toHaveLength(1);
      expect(api.lists[0].scope).toBe(scope);
      expect(api.lists[0]).not.toHaveProperty('scopeId');
      const out = JSON.parse(client.stdout.getFullOutput());
      expect(out.filter).toEqual({ type: scope.split(',') });
      expect(out.budgets.map((b: Row) => b.id)).toEqual(ids);
    });

    it('names the project and product of each budget', async () => {
      setup();
      useBudgetsApi([
        budget(),
        budget({ id: 'budget_web', scope: 'project', scopeId: 'prj_web' }),
        budget({ id: 'budget_fn', scope: 'product', scopeId: 'prod_fn' }),
      ]);
      client.setArgv('billing', 'budgets', 'list');

      expect(await billing(client)).toBe(0);
      const out = client.stdout.getFullOutput();
      expect(out).toMatch(/project\s+web/);
      expect(out).toMatch(/product\s+Function Duration/);
      expect(out).not.toContain('prj_web');
      expect(out).not.toContain('prod_fn');
    });

    it('names the team and organization of their budgets', async () => {
      const team = setup();
      useOrganization();
      useBudgetsApi([
        budget({ scopeId: team.id }),
        budget({
          id: 'budget_org',
          scope: 'organization',
          scopeId: 'org_acme',
        }),
      ]);
      client.setArgv('billing', 'budgets', 'list');

      expect(await billing(client)).toBe(0);
      const out = client.stdout.getFullOutput();
      expect(out).toMatch(/type\s+name\s+amount/);
      expect(out).toMatch(
        new RegExp(`team\\s+${escapeRegExp(team.slug)}\\s+\\$500`)
      );
      expect(out).toMatch(/organization\s+acme\s+\$500/);
    });

    it('prints the ids it cannot name', async () => {
      setup();
      client.scenario.get('/v9/projects/prj_gone', (_req, res) => {
        res.status(404).json({
          error: { code: 'not_found', message: 'Project not found' },
        });
      });
      useBudgetsApi([
        budget({ id: 'budget_gone', scope: 'project', scopeId: 'prj_gone' }),
        budget({ id: 'budget_old', scope: 'product', scopeId: 'prod_old' }),
      ]);
      client.setArgv('billing', 'budgets', 'list');

      expect(await billing(client)).toBe(0);
      const out = client.stdout.getFullOutput();
      expect(out).toMatch(/project\s+prj_gone/);
      expect(out).toMatch(/product\s+prod_old/);
    });

    it('adds scopeName to each budget with --json, or null when unknown', async () => {
      setup();
      client.scenario.get('/v9/projects/prj_gone', (_req, res) => {
        res.status(404).json({
          error: { code: 'not_found', message: 'Project not found' },
        });
      });
      useBudgetsApi([
        budget({ id: 'budget_web', scope: 'project', scopeId: 'prj_web' }),
        budget({ id: 'budget_fn', scope: 'product', scopeId: 'prod_fn' }),
        budget({ id: 'budget_gone', scope: 'project', scopeId: 'prj_gone' }),
      ]);
      client.setArgv('billing', 'budgets', 'list', '--json');

      expect(await billing(client)).toBe(0);
      const { budgets } = JSON.parse(client.stdout.getFullOutput());
      expect(budgets.map((b: Row) => [b.scopeId, b.scopeName])).toEqual([
        ['prj_web', 'web'],
        ['prod_fn', 'Function Duration'],
        ['prj_gone', null],
      ]);
    });

    it('names the types when none match', async () => {
      const team = setup();
      useBudgetsApi([budget()]);
      client.setArgv('billing', 'budgets', 'list', '--type', 'organization');

      expect(await billing(client)).toBe(0);
      expect(client.stderr.getFullOutput()).toContain(
        `No budgets found on team ${team.slug} (type organization). Set one with \`vercel --scope ${team.slug} billing budgets set --organization <ORGANIZATION> --amount <dollars>\`.`
      );
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:budgets', value: 'budgets' },
        { key: 'subcommand:list', value: 'list' },
        { key: 'option:type', value: 'organization' },
      ]);
    });

    it.each([
      [
        ['--type', 'teams'],
        'Unknown budget type "teams". Expected one of: team, organization, project, product.',
      ],
      [
        ['--type', 'project', '--project', 'web'],
        "Can't use --type with --project.",
      ],
    ])('rejects %j before any request', async (options, message) => {
      setup();
      const api = useBudgetsApi();
      client.setArgv('billing', 'budgets', 'list', ...options);

      expect(await billing(client)).toBe(2);
      expect(client.stderr.getFullOutput()).toContain(message);
      expect(api.lists).toHaveLength(0);
    });

    it('does not take --type on set', async () => {
      setup();
      const api = useBudgetsApi();
      client.setArgv(
        'billing',
        'budgets',
        'set',
        '--type',
        'team',
        '--amount',
        '100'
      );

      expect(await billing(client)).toBe(2);
      expect(api.lists).toHaveLength(0);
    });

    it("lists one project's budget", async () => {
      setup();
      const api = useBudgetsApi([
        budget(),
        budget({ id: 'budget_web', scope: 'project', scopeId: 'prj_web' }),
      ]);
      client.setArgv(
        'billing',
        'budgets',
        'list',
        '--project',
        'web',
        '--json'
      );

      expect(await billing(client)).toBe(0);
      expect(api.lists[0]).toMatchObject({
        scope: 'project',
        scopeId: 'prj_web',
      });
      const out = JSON.parse(client.stdout.getFullOutput());
      expect(out.filter).toEqual({
        scope: 'project',
        scopeId: 'prj_web',
        name: 'web',
      });
      expect(out.budgets.map((b: Row) => b.id)).toEqual(['budget_web']);
    });
  });

  describe('alerts', () => {
    it('lists the alerts of several types and keeps them on the next page', async () => {
      const team = setup();
      const queries = useAlertPages();
      client.setArgv(
        'billing',
        'budgets',
        'alerts',
        '--type',
        'team',
        '--type',
        'project',
        '--json'
      );

      expect(await billing(client)).toBe(0);
      expect(queries[0].scope).toBe('team,project');
      const { pagination, filter } = JSON.parse(client.stdout.getFullOutput());
      expect(filter).toEqual({ type: ['team', 'project'] });
      expect(decodeBudgetAlertsCursor(pagination.next)).toMatchObject({
        valid: true,
        value: { selector: { scope: ['team', 'project'] } },
      });

      const next = encodeBudgetAlertsCursor({
        cursor: 'cur_2',
        teamId: team.id,
        selector: { scope: ['team', 'project'] },
      });
      client.reset();
      client.config.currentTeam = team.id;
      client.setArgv(
        'billing',
        'budgets',
        'alerts',
        '--next',
        next,
        '--type',
        'team',
        '--json'
      );
      expect(await billing(client)).toBe(2);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        error: {
          code: 'INVALID_NEXT',
          message: expect.stringContaining('a different --type'),
        },
      });
    });

    it('names the product and project each alert is on', async () => {
      setup();
      const alert = (id: string, scope: string, scopeId: string) => ({
        id,
        budgetId: `budget_${id}`,
        ownerId: 'team_dummy',
        scope,
        scopeId,
        triggeredAt: Date.UTC(2026, 9, 25),
        period: { start: Date.UTC(2026, 9, 1), end: Date.UTC(2026, 10, 1) },
        budgetAmount: 600,
        spent: '333.33',
        threshold: {
          percent: 50,
          amount: '300',
          sendNotifications: true,
          triggerWebhook: false,
          pauseUsage: false,
        },
      });
      client.scenario.get('/v2/budget-alerts', (_req, res) => {
        res.json({
          data: [
            alert('fn', 'product', 'prod_fn'),
            alert('web', 'project', 'prj_web'),
            alert('team', 'team', 'team_dummy'),
          ],
          pagination: { count: 3, next: null },
        });
      });
      client.setArgv('billing', 'budgets', 'alerts');

      expect(await billing(client)).toBe(0);
      const out = client.stdout.getFullOutput();
      expect(out).toMatch(/product\s+Function Duration/);
      expect(out).toMatch(/project\s+web/);
      expect(out).not.toContain('prod_fn');
    });

    it('adds scopeName to each alert with --json', async () => {
      setup();
      client.scenario.get('/v2/budget-alerts', (_req, res) => {
        res.json({
          data: [
            {
              id: 'alert_fn',
              budgetId: 'budget_fn',
              ownerId: 'team_dummy',
              scope: 'product',
              scopeId: 'prod_fn',
              triggeredAt: Date.UTC(2026, 9, 25),
              period: {
                start: Date.UTC(2026, 9, 1),
                end: Date.UTC(2026, 10, 1),
              },
              budgetAmount: 600,
              spent: '333.33',
              threshold: {
                percent: 50,
                amount: '300',
                sendNotifications: true,
                triggerWebhook: false,
                pauseUsage: false,
              },
            },
          ],
          pagination: { count: 1, next: null },
        });
      });
      client.setArgv('billing', 'budgets', 'alerts', '--json');

      expect(await billing(client)).toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput()).alerts).toMatchObject([
        { scopeId: 'prod_fn', scopeName: 'Function Duration' },
      ]);
    });

    function useAlertPages() {
      const queries: Record<string, string>[] = [];
      client.scenario.get('/v2/budget-alerts', (req, res) => {
        const query = req.query as Record<string, string>;
        queries.push(query);
        res.json({
          data: [],
          pagination: { count: 0, next: query.next ? null : 'cur_2' },
        });
      });
      return queries;
    }

    it('binds the scope filter into the next-page cursor', async () => {
      setup();
      useAlertPages();
      client.setArgv(
        'billing',
        'budgets',
        'alerts',
        '--project',
        'web',
        '--json'
      );

      expect(await billing(client)).toBe(0);
      const { pagination } = JSON.parse(client.stdout.getFullOutput());
      expect(decodeBudgetAlertsCursor(pagination.next)).toMatchObject({
        valid: true,
        value: {
          cursor: 'cur_2',
          selector: { scope: 'project', scopeId: 'prj_web' },
        },
      });
    });

    it('applies the cursor scope filter when --next has no scope option', async () => {
      const team = setup();
      const queries = useAlertPages();
      const next = encodeBudgetAlertsCursor({
        cursor: 'cur_2',
        teamId: team.id,
        selector: { scope: 'project', scopeId: 'prj_web' },
      });
      client.setArgv('billing', 'budgets', 'alerts', '--next', next, '--json');

      expect(await billing(client)).toBe(0);
      expect(queries[0]).toMatchObject({
        scope: 'project',
        scopeId: 'prj_web',
        next: 'cur_2',
      });
      expect(JSON.parse(client.stdout.getFullOutput()).filter).toEqual({
        scope: 'project',
        scopeId: 'prj_web',
        name: null,
      });
    });

    it.each([
      ['an every-scope cursor', undefined],
      ['a project cursor', { scope: 'project' as const, scopeId: 'prj_web' }],
    ])('rejects --product with %s', async (_label, selector) => {
      const team = setup();
      const queries = useAlertPages();
      const next = encodeBudgetAlertsCursor({
        cursor: 'cur_2',
        teamId: team.id,
        selector,
      });
      client.setArgv(
        'billing',
        'budgets',
        'alerts',
        '--next',
        next,
        '--product',
        'prod_fn',
        '--json'
      );

      expect(await billing(client)).toBe(2);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        error: {
          code: 'INVALID_NEXT',
          message: expect.stringContaining('a different --type'),
        },
      });
      expect(queries).toHaveLength(0);
    });

    it("lists one project budget's alerts", async () => {
      setup();
      const queries: Record<string, string>[] = [];
      client.scenario.get('/v2/budget-alerts', (req, res) => {
        queries.push(req.query as Record<string, string>);
        res.json({
          data: [
            {
              id: 'balert_1',
              budgetId: 'budget_web',
              ownerId: 'team_dummy',
              scope: 'project',
              scopeId: 'prj_web',
              triggeredAt: Date.UTC(2026, 9, 14, 18, 5),
              period: {
                start: Date.UTC(2026, 9, 1),
                end: Date.UTC(2026, 10, 1),
              },
              budgetAmount: 200,
              spent: '150',
              threshold: {
                percent: 75,
                amount: '150',
                sendNotifications: true,
                triggerWebhook: false,
                pauseUsage: false,
              },
            },
          ],
          pagination: { count: 1, next: null },
        });
      });
      client.setArgv('billing', 'budgets', 'alerts', '--project', 'web');

      expect(await billing(client)).toBe(0);
      expect(queries[0]).toMatchObject({
        scope: 'project',
        scopeId: 'prj_web',
      });
      expect(client.stdout.getFullOutput()).toMatch(/project\s+web/);
      expect(client.stderr.getFullOutput()).toContain(
        '1 budget alert on project web'
      );
    });
  });
  describe('a scope the API adds later', () => {
    const environmentBudgets = () => [
      budget({ id: 'budget_env1', scope: 'environment', scopeId: 'env_1' }),
      budget({ id: 'budget_env2', scope: 'environment', scopeId: 'env_2' }),
    ];

    it('lists each of its budgets with its scopeId', async () => {
      setup();
      useBudgetsApi(environmentBudgets());
      client.setArgv('billing', 'budgets', 'list');

      expect(await billing(client)).toBe(0);
      const out = client.stdout.getFullOutput();
      expect(out).toMatch(/environment\s+env_1/);
      expect(out).toMatch(/environment\s+env_2/);
    });

    it('counts its budgets in the inspect hint', async () => {
      const team = setup();
      useBudgetsApi(environmentBudgets());
      client.setArgv('billing', 'budgets', 'inspect');

      expect(await billing(client)).toBe(0);
      expect(client.stderr.getFullOutput()).toContain(
        `Team ${team.slug} also has 2 budgets on other scopes (2 environment).`
      );
    });

    it('labels its alerts', async () => {
      setup();
      client.scenario.get('/v2/budget-alerts', (_req, res) => {
        res.json({
          data: [
            {
              id: 'alert_env',
              budgetId: 'budget_env1',
              ownerId: 'team_dummy',
              scope: 'environment',
              scopeId: 'env_1',
              triggeredAt: Date.UTC(2026, 10, 1),
              period: {
                start: Date.UTC(2026, 10, 1),
                end: Date.UTC(2026, 11, 1),
              },
              budgetAmount: 100,
              spent: '50.00',
              threshold: {
                percent: 50,
                amount: '50.00',
                sendNotifications: true,
                triggerWebhook: false,
                pauseUsage: false,
              },
            },
          ],
          pagination: { count: 1, next: null },
        });
      });
      client.setArgv('billing', 'budgets', 'alerts');

      expect(await billing(client)).toBe(0);
      expect(client.stdout.getFullOutput()).toMatch(/environment\s+env_1/);
    });

    it('is not a --type value until the CLI knows it', async () => {
      setup();
      const api = useBudgetsApi(environmentBudgets());
      client.setArgv('billing', 'budgets', 'list', '--type', 'environment');

      expect(await billing(client)).toBe(2);
      expect(client.stderr.getFullOutput()).toContain(
        'Unknown budget type "environment". Expected one of: team, organization, project, product.'
      );
      expect(api.lists).toHaveLength(0);
    });
  });
  describe('failures', () => {
    const forbidden = {
      error: { code: 'forbidden', message: 'You can not see this.' },
    };

    function useMissingProject() {
      client.scenario.get('/v9/projects/nope', (_req, res) => {
        res.status(404).json({
          error: { code: 'not_found', message: 'Project not found' },
        });
      });
    }

    it.each([
      [['inspect']],
      [['rm', '--yes']],
      [['ls']],
      [['alerts']],
    ])('%j rejects two scope options before any request', async argv => {
      setup();
      const api = useBudgetsApi();
      client.setArgv(
        'billing',
        'budgets',
        ...argv,
        '--project',
        'web',
        '--product',
        'prod_fn'
      );

      expect(await billing(client)).toBe(2);
      expect(client.stderr.getFullOutput()).toContain(
        "Can't use --project with --product."
      );
      expect(api.lists).toHaveLength(0);
    });

    it.each([
      [['inspect']],
      [['rm', '--yes']],
      [['ls']],
      [['alerts']],
    ])('%j reports a project that is not on the team', async argv => {
      const team = setup();
      useMissingProject();
      const api = useBudgetsApi();
      client.setArgv('billing', 'budgets', ...argv, '--project', 'nope');

      expect(await billing(client)).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        `Project "nope" was not found on team ${team.slug}.`
      );
      expect(api.lists).toHaveLength(0);
    });

    it.each([
      ['--project', 'web', `/v9/projects/web`],
      ['--organization', 'acme', '/v1/organizations'],
      ['--product', 'Blob', '/v2/budget-products'],
    ])('leaves a %s lookup that fails without a response to the billing command', async (option, value, path) => {
      const team = useTeam();
      useUser();
      client.config.currentTeam = team.id;
      client.scenario.get(path, req => {
        req.socket.destroy();
      });
      client.setArgv('billing', 'budgets', 'inspect', option, value);

      expect(await billing(client)).toBe(1);
      expect(client.stderr.getFullOutput()).toContain('fetch failed');
    });

    it('reports a project lookup the API refuses', async () => {
      setup();
      client.scenario.get('/v9/projects/secret', (_req, res) => {
        res.status(403).json(forbidden);
      });
      client.setArgv('billing', 'budgets', 'inspect', '--project', 'secret');

      expect(await billing(client)).toBe(1);
      expect(client.stderr.getFullOutput()).toContain('You can not see this.');
    });

    it('reports an organization lookup the API refuses', async () => {
      setup();
      client.scenario.get('/v1/organizations', (_req, res) => {
        res.status(403).json(forbidden);
      });
      client.setArgv('billing', 'budgets', 'inspect', '--organization', 'acme');

      expect(await billing(client)).toBe(1);
      expect(client.stderr.getFullOutput()).toContain('You can not see this.');
    });

    describe('products', () => {
      function useProducts(respond: (res: any) => void) {
        const team = useTeam();
        useUser();
        client.config.currentTeam = team.id;
        client.scenario.get('/v2/budget-products', (_req, res) => respond(res));
        return team;
      }

      it('reports a product list the API refuses', async () => {
        useProducts(res => res.status(403).json(forbidden));
        client.setArgv('billing', 'budgets', 'inspect', '--product', 'Blob');

        expect(await billing(client)).toBe(1);
        expect(client.stderr.getFullOutput()).toContain(
          'You can not see this.'
        );
      });

      it.each([
        ['an empty list', { data: [], pagination: { count: 0, next: null } }],
        ['no data', {}],
      ])('says when the team has no products, given %s', async (_name, body) => {
        const team = useProducts(res => res.json(body));
        client.setArgv('billing', 'budgets', 'inspect', '--product', 'Blob');

        expect(await billing(client)).toBe(2);
        expect(client.stderr.getFullOutput()).toContain(
          `Team ${team.slug} has no products that can have a budget.`
        );
      });
    });

    it('repeats the scope option in the retry hint after a server error', async () => {
      const team = setup();
      client.scenario.get('/v2/budgets', (_req, res) => {
        res.json({ data: [] });
      });
      client.scenario.post('/v2/budgets', (_req, res) => {
        res.status(500).json({ error: { message: 'save failed' } });
      });
      client.setArgv(
        'billing',
        'budgets',
        'set',
        '--project',
        'web',
        '--amount',
        '100'
      );

      expect(await billing(client)).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        `run \`vercel --scope ${team.slug} billing budgets list --project web\` before retrying`
      );
    });
  });

  describe('organization option on list, rm, and alerts', () => {
    it('lists the organization budget', async () => {
      setup();
      useOrganization();
      const api = useBudgetsApi([
        budget({
          id: 'budget_org',
          scope: 'organization',
          scopeId: 'org_acme',
        }),
      ]);
      client.setArgv(
        'billing',
        'budgets',
        'ls',
        '--organization',
        'acme',
        '--format',
        'json'
      );

      expect(await billing(client)).toBe(0);
      expect(api.lists[0]).toMatchObject({
        scope: 'organization',
        orgId: 'org_acme',
      });
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        organizationId: 'org_acme',
        organizationSlug: 'acme',
        filter: { scope: 'organization', scopeId: 'org_acme', name: 'acme' },
        budgets: [{ id: 'budget_org' }],
      });
    });

    it('removes the organization budget', async () => {
      setup();
      useOrganization();
      const api = useBudgetsApi([
        budget({
          id: 'budget_org',
          scope: 'organization',
          scopeId: 'org_acme',
        }),
      ]);
      client.setArgv(
        'billing',
        'budgets',
        'rm',
        '--organization',
        'acme',
        '--yes'
      );

      expect(await billing(client)).toBe(0);
      expect(api.writes).toEqual([
        expect.objectContaining({
          method: 'DELETE',
          path: '/v2/budgets/budget_org',
        }),
      ]);
      expect(api.writeQueries).toEqual([{ orgId: 'org_acme' }]);
    });

    it('lists one product budget', async () => {
      setup();
      const api = useBudgetsApi([
        budget({ id: 'budget_fn', scope: 'product', scopeId: 'prod_fn' }),
      ]);
      client.setArgv(
        'billing',
        'budgets',
        'ls',
        '--product',
        'prod_fn',
        '--json'
      );

      expect(await billing(client)).toBe(0);
      expect(api.lists[0]).toMatchObject({
        scope: 'product',
        scopeId: 'prod_fn',
      });
      expect(JSON.parse(client.stdout.getFullOutput()).budgets).toEqual([
        expect.objectContaining({ id: 'budget_fn' }),
      ]);
    });

    it.each([
      ['list', ['ls']],
      ['remove', ['rm', '--yes']],
      ['inspect', ['inspect']],
    ])("exits 1 on %s for an organization the user can't find", async (_name, argv) => {
      setup();
      useOrganization();
      const api = useBudgetsApi();
      client.setArgv('billing', 'budgets', ...argv, '--organization', 'other');

      expect(await billing(client)).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        "Couldn't find organization other."
      );
      expect(api.lists).toHaveLength(0);
      expect(api.writes).toHaveLength(0);
    });

    it('reports an unknown organization in alerts JSON', async () => {
      setup();
      useOrganization();
      client.setArgv(
        'billing',
        'budgets',
        'alerts',
        '--organization',
        'other',
        '--json'
      );

      expect(await billing(client)).toBe(1);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        error: {
          code: 'API_ERROR',
          message: expect.stringContaining("Couldn't find organization other."),
        },
      });
    });

    it('lists the organization budget alerts', async () => {
      setup();
      useOrganization();
      const queries: Record<string, string>[] = [];
      client.scenario.get('/v2/budget-alerts', (req, res) => {
        queries.push(req.query as Record<string, string>);
        res.json({ data: [], pagination: { count: 0, next: null } });
      });
      client.setArgv('billing', 'budgets', 'alerts', '--organization', 'acme');

      expect(await billing(client)).toBe(0);
      expect(queries[0]).toMatchObject({
        scope: 'organization',
        orgId: 'org_acme',
      });
      expect(queries[0]).not.toHaveProperty('teamId');
    });
  });

  describe('a project that is gone', () => {
    function useGoneProject(nameOrId: string) {
      client.scenario.get(`/v9/projects/${nameOrId}`, (_req, res) => {
        res.status(404).json({
          error: { code: 'not_found', message: 'Project not found' },
        });
      });
    }

    it('reads its alerts by id', async () => {
      setup();
      useGoneProject('prj_gone');
      const queries: Record<string, string>[] = [];
      client.scenario.get('/v2/budget-alerts', (req, res) => {
        queries.push(req.query as Record<string, string>);
        res.json({ data: [], pagination: { count: 0, next: null } });
      });
      client.setArgv(
        'billing',
        'budgets',
        'alerts',
        '--project',
        'prj_gone',
        '--json'
      );

      expect(await billing(client)).toBe(0);
      expect(queries[0]).toMatchObject({
        scope: 'project',
        scopeId: 'prj_gone',
      });
      expect(JSON.parse(client.stdout.getFullOutput()).filter).toEqual({
        scope: 'project',
        scopeId: 'prj_gone',
        name: null,
      });
    });

    it('lists its budgets by id', async () => {
      setup();
      useGoneProject('prj_gone');
      const api = useBudgetsApi();
      client.setArgv('billing', 'budgets', 'ls', '--project', 'prj_gone');

      expect(await billing(client)).toBe(0);
      expect(api.lists[0]).toMatchObject({
        scope: 'project',
        scopeId: 'prj_gone',
      });
    });

    it.each([
      ['alerts by name', ['alerts', '--project', 'gone']],
      ['set by id', ['set', '--project', 'prj_gone', '--amount', '200']],
      ['inspect by id', ['inspect', '--project', 'prj_gone']],
      ['rm by id', ['rm', '--project', 'prj_gone', '--yes']],
    ])('is not found for %s', async (_label, argv) => {
      const team = setup();
      const value = argv[2];
      useGoneProject(value);
      const api = useBudgetsApi();
      client.setArgv('billing', 'budgets', ...argv);

      expect(await billing(client)).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        `Project "${value}" was not found on team ${team.slug}.`
      );
      expect(api.lists).toHaveLength(0);
      expect(api.writes).toHaveLength(0);
    });
  });

  describe('alerts --next with --type', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it.each([
      ['an every-scope cursor', undefined],
      ['a project cursor', { scope: 'project' as const, scopeId: 'prj_web' }],
      ['a cursor of other types', { scope: ['team' as const] }],
    ])('rejects %s before any request', async (_label, selector) => {
      const team = setup();
      const fetch = vi.spyOn(client, 'fetch');
      const next = encodeBudgetAlertsCursor({
        cursor: 'cur_2',
        teamId: team.id,
        selector,
      });
      client.setArgv(
        'billing',
        'budgets',
        'alerts',
        '--next',
        next,
        '--type',
        'project',
        '--json'
      );

      expect(await billing(client)).toBe(2);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        error: { code: 'INVALID_NEXT' },
      });
      expect(fetch).not.toHaveBeenCalled();
    });
  });

  describe('alerts --next on its own', () => {
    function useAlerts() {
      const queries: Record<string, string>[] = [];
      client.scenario.get('/v2/budget-alerts', (req, res) => {
        queries.push(req.query as Record<string, string>);
        res.json({ data: [], pagination: { count: 0, next: null } });
      });
      return queries;
    }

    it('keeps the types the first page listed', async () => {
      const team = setup();
      const queries = useAlerts();
      const next = encodeBudgetAlertsCursor({
        cursor: 'cur_2',
        teamId: team.id,
        selector: { scope: ['team', 'project'] },
      });
      client.setArgv('billing', 'budgets', 'alerts', '--next', next, '--json');

      expect(await billing(client)).toBe(0);
      expect(queries[0]).toMatchObject({
        scope: 'team,project',
        next: 'cur_2',
      });
      expect(JSON.parse(client.stdout.getFullOutput()).filter).toEqual({
        type: ['team', 'project'],
      });
    });

    it('keeps the budget the first page selected', async () => {
      const team = setup();
      const queries = useAlerts();
      const next = encodeBudgetAlertsCursor({
        cursor: 'cur_2',
        teamId: team.id,
        selector: { scope: 'project', scopeId: 'prj_web' },
      });
      client.setArgv('billing', 'budgets', 'alerts', '--next', next, '--json');

      expect(await billing(client)).toBe(0);
      expect(queries[0]).toMatchObject({
        scope: 'project',
        scopeId: 'prj_web',
      });
      expect(JSON.parse(client.stdout.getFullOutput()).filter).toEqual({
        scope: 'project',
        scopeId: 'prj_web',
        name: null,
      });
    });

    it('keeps a whole-scope selector the first page used', async () => {
      const team = setup();
      const queries = useAlerts();
      const next = encodeBudgetAlertsCursor({
        cursor: 'cur_2',
        teamId: team.id,
        selector: { scope: 'organization' },
      });
      client.setArgv('billing', 'budgets', 'alerts', '--next', next, '--json');

      expect(await billing(client)).toBe(0);
      expect(queries[0]).toMatchObject({ scope: 'organization' });
      expect(JSON.parse(client.stdout.getFullOutput()).filter).toEqual({
        scope: 'organization',
        scopeId: null,
        name: null,
      });
    });

    it.each([
      ['no current team', false],
      ['an unrelated current team', true],
    ])('continues an organization list with %s', async (_label, withCurrentTeam) => {
      setup();
      if (!withCurrentTeam) {
        client.config.currentTeam = undefined;
      }
      useOrganization();
      const queries: Record<string, string>[] = [];
      client.scenario.get('/v2/budget-alerts', (req, res) => {
        const query = req.query as Record<string, string>;
        queries.push(query);
        res.json({
          data: [],
          pagination: { count: 0, next: query.next ? null : 'cur_2' },
        });
      });
      client.setArgv(
        'billing',
        'budgets',
        'alerts',
        '--organization',
        'acme',
        '--json'
      );
      expect(await billing(client)).toBe(0);
      const firstPage = client.stdout.getFullOutput();
      const { pagination } = JSON.parse(firstPage);

      client.setArgv(
        'billing',
        'budgets',
        'alerts',
        '--next',
        pagination.next,
        '--json'
      );

      expect(await billing(client)).toBe(0);
      expect(queries[1]).toMatchObject({
        scope: 'organization',
        orgId: 'org_acme',
        next: 'cur_2',
      });
      expect(queries[1]).not.toHaveProperty('teamId');
      expect(
        JSON.parse(client.stdout.getFullOutput().slice(firstPage.length))
      ).toMatchObject({
        organizationId: 'org_acme',
        organizationSlug: 'acme',
        filter: { scope: 'organization', scopeId: 'org_acme', name: 'acme' },
      });
    });

    it('rejects an organization cursor with --project', async () => {
      setup();
      useOrganization();
      const queries = useAlerts();
      const next = encodeBudgetAlertsCursor({
        cursor: 'cur_2',
        teamId: 'org_acme',
        owner: 'organization',
        selector: { scope: 'organization', orgId: 'org_acme' },
      });
      client.setArgv(
        'billing',
        'budgets',
        'alerts',
        '--next',
        next,
        '--project',
        'web',
        '--json'
      );

      expect(await billing(client)).toBe(2);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        error: { code: 'INVALID_NEXT' },
      });
      expect(queries).toHaveLength(0);
    });
  });
});
