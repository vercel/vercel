import { beforeEach, describe, expect, it } from 'vitest';
import billing from '../../../../src/commands/billing';
import { billingCommand } from '../../../../src/commands/billing/command';
import { help } from '../../../../src/commands/help';
import { client } from '../../../mocks/client';
import { useTeam } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

describe('billing routing', () => {
  beforeEach(() => {
    client.reset();
  });

  it.each([
    [['--until', '7d', 'usage'], '--until requires --since'],
    [['--format', 'zz', 'budgets', 'list'], 'Invalid output format: "zz"'],
  ])('accepts options before the subcommand: billing %s', async (args, error) => {
    client.setArgv('billing', ...args);
    expect(await billing(client)).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(error);
    expect(client.stderr.getFullOutput()).not.toContain(
      'unknown or unexpected option'
    );
  });

  it.each([
    ['--json', 'budgets', 'list'],
    ['--format', 'json', 'budgets', 'list'],
    ['--format=json', 'budgets', 'list'],
    ['budgets', '--json', 'list'],
    ['budgets', '--format', 'json', 'list'],
    ['budgets', 'list', '--json'],
    ['--json', 'budgets'],
    ['--format', 'json', 'budgets'],
    ['--json', 'budget', 'ls'],
  ])('preserves budget options: billing %s', async (...args) => {
    const team = useTeam();
    useUser();
    client.config.currentTeam = team.id;
    client.scenario.get('/v2/budgets', (_req, res) => {
      res.json({ data: [], pagination: { count: 0, next: null } });
    });
    client.setArgv('billing', ...args);

    expect(await billing(client)).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      teamId: team.id,
      teamSlug: team.slug,
      budgets: [],
    });
    expect(client.stderr.getFullOutput()).not.toContain('is deprecated');
  });

  it('rejects an unknown budget action after options', async () => {
    client.setArgv('billing', '--format', 'json', 'budgets', 'unknown');

    expect(await billing(client)).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      'Unknown command unknown for vercel billing budgets.'
    );
  });

  it.each([
    ['--json', 'budgets', 'alerts', 'list'],
    ['budgets', '--format=json', 'alerts', 'ls'],
    ['budgets', 'alerts', '--format', 'json', 'list'],
    ['budgets', 'alerts', '--limit', '2', 'ls', '--json'],
  ])('preserves budget alert options: billing %s', async (...args) => {
    const team = useTeam();
    useUser();
    client.config.currentTeam = team.id;
    client.scenario.get('/v2/budget-alerts', (_req, res) => {
      res.json({ data: [], pagination: { count: 0, next: null } });
    });
    client.setArgv('billing', ...args);

    expect(await billing(client)).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      teamId: team.id,
      teamSlug: team.slug,
      alerts: [],
      pagination: { next: null },
    });
    expect(client.stderr.getFullOutput()).not.toContain('is deprecated');
  });

  it('leaves action-specific option validation to the budget action', async () => {
    client.setArgv('billing', '--amount', '500', 'budgets', 'list');

    expect(await billing(client)).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      'unknown or unexpected option: --amount'
    );
  });

  it('preserves the end-of-options marker for the budget action', async () => {
    client.setArgv('billing', '--json', 'budgets', 'list', '--', '--format');

    expect(await billing(client)).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      'Unexpected argument "--format"'
    );
  });

  it('keeps the beta label on budgets in billing help', () => {
    const lines = help(billingCommand, {
      stream: { isTTY: false },
      columns: 120,
    }).split('\n');
    expect(lines.find(line => /^\s+budgets\s/.test(line))).toContain('[beta]');
    expect(lines.find(line => /^\s+usage\s/.test(line))).not.toContain(
      '[beta]'
    );
  });

  it.each([
    [['--limit', '5', 'usage', '--json'], '--limit'],
    [['usage', '--limit', '5', '--json'], '--limit'],
    [['usage', '--amount', '5', '--json'], '--amount'],
    [['budgets', 'list', '--amount', '5', '--json'], '--amount'],
  ])('reports an option the selected subcommand rejects as JSON: billing %s', async (args, option) => {
    client.setArgv('billing', ...args);

    expect(await billing(client)).toBe(2);
    expect(JSON.parse(client.stderr.getFullOutput())).toEqual({
      status: 'error',
      reason: 'invalid_arguments',
      message: `unknown or unexpected option: ${option}`,
    });
  });
});
