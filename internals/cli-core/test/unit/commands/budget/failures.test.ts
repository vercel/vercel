import { afterEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import billing from '../../../../src/commands/billing';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import { buildThresholds } from '../../../../src/util/budget/api';
import { encodeBudgetAlertsCursor } from '../../../../src/util/budget/alerts-cursor';
import alerts from '../../../../src/commands/budget/alerts';
import inspect from '../../../../src/commands/budget/inspect';
import list from '../../../../src/commands/budget/list';
import remove from '../../../../src/commands/budget/remove';
import set from '../../../../src/commands/budget/set';

const teamBudget = {
  id: 'budget_1',
  ownerId: 'team_dummy',
  scope: 'team',
  scopeId: 'team_dummy',
  amount: 500,
  status: 'active',
  createdAt: Date.UTC(2026, 8, 1),
  updatedAt: Date.UTC(2026, 8, 1),
  webhook: null,
  thresholds: buildThresholds({ pause: false }),
};

function setup() {
  const team = useTeam();
  useUser();
  client.config.currentTeam = team.id;
  return team;
}

function forbidden(res: {
  status: (code: number) => { json: (body: unknown) => void };
}) {
  res.status(403).json({
    error: { code: 'forbidden', message: 'You can not manage budgets.' },
  });
}

describe('budget failures', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe.each([
    ['inspect'],
    ['ls'],
    ['set'],
    ['rm'],
    ['alerts'],
  ])('%s', subcommand => {
    it('rejects an unknown option', async () => {
      setup();
      client.setArgv('billing', 'budgets', subcommand, '--bogus');

      expect(await billing(client)).toBe(2);
      expect(client.stderr.getFullOutput()).toContain('--bogus');
    });
  });

  it.each([
    ['inspect', '--amount', '5'],
    ['ls', '--amount', '5'],
    ['set', '--limit', '5'],
    ['rm', '--amount', '5'],
    ['alerts', '--amount', '5'],
  ])("%s rejects another subcommand's option", async (subcommand, ...rest) => {
    setup();
    client.setArgv('billing', 'budgets', subcommand, ...rest);

    expect(await billing(client)).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(rest[0]);
  });

  it.each([
    ['inspect', inspect],
    ['ls', list],
    ['set', set],
    ['rm', remove],
    ['alerts', alerts],
  ])('%s rejects an option it does not take when called directly', async (_name, run) => {
    setup();

    expect(await run(client, ['--bogus'])).toBe(2);
    expect(client.stderr.getFullOutput()).toContain('--bogus');
  });

  it.each([
    [['inspect'], '/v2/budgets'],
    [['ls'], '/v2/budgets'],
    [['rm', '--yes'], '/v2/budgets'],
    [['alerts'], '/v2/budget-alerts'],
  ])('%j leaves a failure that is not an API error to the billing command', async (argv, path) => {
    setup();
    client.scenario.get(path, req => {
      req.socket.destroy();
    });
    client.scenario.get('/teams/:teamId/spend', (_req, res) => {
      res.json({ data: { currentSpend: 1, avgSpend: null } });
    });
    client.setArgv('billing', 'budgets', ...argv);

    expect(await billing(client)).toBe(1);
    expect(client.stderr.getFullOutput()).toContain('fetch failed');
  });

  it('leaves a delete that fails without a response to the billing command', async () => {
    setup();
    client.scenario.get('/v2/budgets', (_req, res) => {
      res.json({ data: [teamBudget] });
    });
    client.scenario.delete('/v2/budgets/:budgetId', req => {
      req.socket.destroy();
    });
    client.setArgv('billing', 'budgets', 'rm', '--yes');

    expect(await billing(client)).toBe(1);
    expect(client.stderr.getFullOutput()).toContain('fetch failed');
  });

  describe.each([['inspect'], ['ls'], ['rm'], ['alerts']])('%s', subcommand => {
    it('rejects an unknown --format', async () => {
      setup();
      client.setArgv('billing', 'budgets', subcommand, '--format', 'xml');

      expect(await billing(client)).toBe(2);
      expect(client.stderr.getFullOutput()).toContain('xml');
    });
  });

  describe.each([['inspect'], ['ls'], ['rm', '--yes']])('%s', (...argv) => {
    it('reports a failed budget list', async () => {
      setup();
      client.scenario.get('/v2/budgets', (_req, res) => forbidden(res));
      client.scenario.get('/teams/:teamId/spend', (_req, res) => {
        res.json({ data: { currentSpend: 1, avgSpend: null } });
      });
      client.setArgv('billing', 'budgets', ...argv);

      expect(await billing(client)).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        'You can not manage budgets.'
      );
    });
  });

  it('reports a failed delete', async () => {
    setup();
    client.scenario.get('/v2/budgets', (_req, res) => {
      res.json({ data: [teamBudget] });
    });
    client.scenario.delete('/v2/budgets/:budgetId', (_req, res) =>
      forbidden(res)
    );
    client.setArgv('billing', 'budgets', 'rm', '--yes');

    expect(await billing(client)).toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      'You can not manage budgets.'
    );
  });

  it('leaves the spend out of the inspect hint when spend fails to load', async () => {
    const team = setup();
    client.scenario.get('/v2/budgets', (_req, res) => {
      res.json({ data: [] });
    });
    client.scenario.get('/teams/:teamId/spend', (_req, res) => forbidden(res));
    client.setArgv('billing', 'budgets', 'inspect');

    expect(await billing(client)).toBe(0);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(`No budget set on team ${team.slug}. Create one`);
    expect(stderr).not.toContain('Current spend');
  });

  it('names the team by id when the team lookup fails', async () => {
    useUser();
    client.config.currentTeam = 'team_unknown';
    client.scenario.get('/teams/:teamId', (_req, res) => {
      res.status(404).json({ error: { code: 'not_found', message: 'nope' } });
    });
    client.scenario.get('/v2/budgets', (_req, res) => {
      res.json({ data: [] });
    });
    client.setArgv('billing', 'budgets', 'ls');

    expect(await billing(client)).toBe(0);
    expect(client.stderr.getFullOutput()).toContain('on team team_unknown');
  });

  it.each([
    ['inspect'],
    ['ls'],
    ['rm', '--yes'],
  ])('%s prints JSON with --format json', async (...argv) => {
    setup();
    client.scenario.get('/v2/budgets', (_req, res) => {
      res.json({ data: [] });
    });
    client.scenario.get('/teams/:teamId/spend', (_req, res) => {
      res.json({ data: { currentSpend: 1, avgSpend: null } });
    });
    client.setArgv('billing', 'budgets', ...argv, '--format', 'json');

    expect(await billing(client)).toBe(0);
    expect(() => JSON.parse(client.stdout.getFullOutput())).not.toThrow();
  });

  it('removes the budget when the user confirms', async () => {
    setup();
    client.scenario.get('/v2/budgets', (_req, res) => {
      res.json({ data: [teamBudget] });
    });
    let deleted: string | undefined;
    client.scenario.delete('/v2/budgets/:budgetId', (req, res) => {
      deleted = req.params.budgetId;
      res.json({ ...teamBudget, status: 'deleted' });
    });
    client.stdin.isTTY = true;
    client.input.confirm = async () => true;
    client.setArgv('billing', 'budgets', 'rm');

    expect(await billing(client)).toBe(0);
    expect(deleted).toBe('budget_1');
  });

  describe('set', () => {
    it('suggests inspect before retrying after a server error', async () => {
      const team = setup();
      client.scenario.get('/v2/budgets', (_req, res) => {
        res.json({ data: [] });
      });
      client.scenario.post('/v2/budgets', (_req, res) => {
        res.status(500).json({ error: { message: 'save failed' } });
      });
      client.setArgv('billing', 'budgets', 'set', '--amount', '100');

      expect(await billing(client)).toBe(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('save failed');
      expect(stderr).toContain(
        `If the budget may already exist, run \`vercel --scope ${team.slug} billing budgets\` before retrying.`
      );
    });

    it('does not suggest inspect after a client error', async () => {
      setup();
      client.scenario.get('/v2/budgets', (_req, res) => {
        res.json({ data: [] });
      });
      client.scenario.post('/v2/budgets', (_req, res) => forbidden(res));
      client.setArgv('billing', 'budgets', 'set', '--amount', '100');

      expect(await billing(client)).toBe(1);
      expect(client.stderr.getFullOutput()).not.toContain(
        'If the budget may already exist'
      );
    });

    it('suggests inspect when the save fails without a response', async () => {
      setup();
      client.scenario.get('/v2/budgets', (_req, res) => {
        res.json({ data: [] });
      });
      client.scenario.post('/v2/budgets', req => {
        req.socket.destroy();
      });
      client.setArgv('billing', 'budgets', 'set', '--amount', '100');

      expect(await billing(client)).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        'If the budget may already exist'
      );
    });

    it('reports a save that fails with something other than an Error', async () => {
      setup();
      client.scenario.get('/v2/budgets', (_req, res) => {
        res.json({ data: [] });
      });
      const fetch = client.fetch.bind(client);
      vi.spyOn(client, 'fetch').mockImplementation((url, opts) =>
        opts?.method === 'POST' ? Promise.reject('boom') : fetch(url, opts)
      );
      client.setArgv('billing', 'budgets', 'set', '--amount', '100');

      expect(await billing(client)).toBe(1);
      expect(client.stderr.getFullOutput()).toContain('Failed to save budget.');
    });

    it('leaves an active budget created since the lookup alone', async () => {
      setup();
      client.scenario.get('/v2/budgets', (_req, res) => {
        res.json({ data: [] });
      });
      let patched = false;
      client.scenario.post('/v2/budgets', (_req, res) => {
        res.status(409).json({
          error: {
            code: 'budget_exists',
            message:
              'This slot already has a budget. Update, enable, or delete it instead.',
            budgetId: 'budget_theirs',
            status: 'active',
          },
        });
      });
      client.scenario.patch('/v2/budgets/:budgetId', (_req, res) => {
        patched = true;
        res.json(teamBudget);
      });
      client.setArgv('billing', 'budgets', 'set', '--amount', '100');

      expect(await billing(client)).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        'This slot already has a budget.'
      );
      expect(patched).toBe(false);
    });

    it('reports a 409 that names no budget', async () => {
      setup();
      client.scenario.get('/v2/budgets', (_req, res) => {
        res.json({ data: [] });
      });
      let patched = false;
      client.scenario.post('/v2/budgets', (_req, res) => {
        res.status(409).json({
          error: {
            code: 'budget_exists',
            message: 'This slot already has a budget.',
            status: 'disabled',
          },
        });
      });
      client.scenario.patch('/v2/budgets/:budgetId', (_req, res) => {
        patched = true;
        res.json(teamBudget);
      });
      client.setArgv('billing', 'budgets', 'set', '--amount', '100');

      expect(await billing(client)).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        'This slot already has a budget.'
      );
      expect(patched).toBe(false);
    });
  });

  describe('alerts', () => {
    it('rejects an unparseable --until', async () => {
      setup();
      client.setArgv('billing', 'budgets', 'alerts', '--until', 'someday');

      expect(await billing(client)).toBe(2);
    });

    it('reports a failed alert list', async () => {
      setup();
      client.scenario.get('/v2/budget-alerts', (_req, res) => forbidden(res));
      client.setArgv('billing', 'budgets', 'alerts');

      expect(await billing(client)).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        'You can not manage budgets.'
      );
    });

    it('reports an API error that has no code', async () => {
      setup();
      client.scenario.get('/v2/budget-alerts', (_req, res) => {
        res.status(403).json({ error: { message: 'Not allowed.' } });
      });
      client.setArgv('billing', 'budgets', 'alerts', '--json');

      expect(await billing(client)).toBe(1);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        error: { code: 'API_ERROR', message: 'Not allowed. (403)' },
      });
    });

    it('treats a cursor the API rejects as an invalid --next', async () => {
      const team = setup();
      client.scenario.get('/v2/budget-alerts', (_req, res) => {
        res.status(400).json({
          error: { code: 'invalid_cursor', message: 'Bad cursor' },
        });
      });
      client.setArgv(
        'billing',
        'budgets',
        'alerts',
        '--next',
        encodeBudgetAlertsCursor({ cursor: 'stale', teamId: team.id }),
        '--json'
      );

      expect(await billing(client)).toBe(2);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        error: { code: 'INVALID_NEXT' },
      });
    });
  });
});
