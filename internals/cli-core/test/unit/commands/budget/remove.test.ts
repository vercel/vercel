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

function useDeleteBudget() {
  let deletedId: string | undefined;
  client.scenario.delete('/v2/budgets/:budgetId', (req, res) => {
    deletedId = req.params.budgetId;
    res.json({ ...activeBudget, id: deletedId, status: 'deleted' });
  });
  return () => deletedId;
}

describe('budget rm', () => {
  it('errors when no team is selected', async () => {
    useUser();
    client.config.currentTeam = undefined;
    client.setArgv('billing', 'budgets', 'rm', '--yes');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('--scope');
    expect(await exitCodePromise).toBe(2);
  });

  it('removes the active budget with --yes', async () => {
    const team = useTeam();
    useUser();
    useBudgets();
    const deleted = useDeleteBudget();
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'rm', '--confirm-name', team.slug);

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('Removed the $500 budget');
    expect(await exitCodePromise).toBe(0);
    expect(deleted()).toBe('budget_1');
    expect(client.stderr.getFullOutput()).not.toContain('is deprecated');
  });

  it.each(['delete', 'disable'])('warns that %s is deprecated', async name => {
    const team = useTeam();
    useUser();
    useBudgets();
    const deleted = useDeleteBudget();
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', name, '--yes');

    const exitCode = await billing(client);

    expect(exitCode).toBe(0);
    expect(deleted()).toBe('budget_1');
    expect(client.stderr.getFullOutput()).toContain(
      `\`vercel billing budgets ${name}\` is deprecated. Use \`vercel billing budgets remove\`.`
    );
  });

  it('exits cleanly when there is no budget', async () => {
    const team = useTeam();
    useUser();
    useBudgets([]);
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'rm', '--yes');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('No budget to remove');
    expect(await exitCodePromise).toBe(0);
  });

  it('emits an already-absent receipt with --json when there is no budget', async () => {
    const team = useTeam();
    useUser();
    useBudgets([]);
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'rm', '--yes', '--json');

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput('"alreadyAbsent": true');
    expect(await exitCodePromise).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      teamId: team.id,
      teamSlug: team.slug,
      target: { scope: 'team', scopeId: team.id, name: team.slug },
      outcome: 'unchanged',
      alreadyAbsent: true,
      budget: null,
    });
  });

  it('refuses to delete non-interactively without --yes', async () => {
    const team = useTeam();
    team.slug = 'acme';
    useUser();
    useBudgets();
    client.config.currentTeam = team.id;
    client.stdin.isTTY = false;
    client.setArgv('billing', 'budgets', 'rm');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput(
      `vercel billing budgets rm --confirm-name ${team.slug}`
    );
    expect(await exitCodePromise).toBe(2);
    expect(client.stdout.getFullOutput()).toBe('');

    client.stdin.isTTY = true;
  });

  it('refuses to delete with --non-interactive on a TTY without --yes', async () => {
    const team = useTeam();
    team.slug = 'acme';
    useUser();
    useBudgets();
    client.config.currentTeam = team.id;
    client.stdin.isTTY = true;
    client.nonInteractive = true;
    client.setArgv('billing', 'budgets', 'rm');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput(
      `vercel billing budgets rm --confirm-name ${team.slug}`
    );
    expect(await exitCodePromise).toBe(2);
  });

  it('rejects positional arguments', async () => {
    const team = useTeam();
    useUser();
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'rm', 'budget_1', '--yes');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('Unexpected argument "budget_1"');
    expect(await exitCodePromise).toBe(2);
  });

  it('emits the deleted budget with --json', async () => {
    const team = useTeam('team_dummy');
    useUser();
    useBudgets();
    useDeleteBudget();
    client.config.currentTeam = team.id;
    client.setArgv(
      'billing',
      'budgets',
      'rm',
      '--confirm-name',
      team.slug,
      '--json'
    );

    const exitCodePromise = billing(client);

    await expect(client.stdout).toOutput('"outcome": "deleted"');
    expect(await exitCodePromise).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      teamId: team.id,
      teamSlug: team.slug,
      target: { scope: 'team', scopeId: team.id, name: team.slug },
      outcome: 'deleted',
      alreadyAbsent: false,
      budget: { ...activeBudget, scopeName: team.slug, status: 'deleted' },
    });
  });

  it('cancels when the user declines the confirm', async () => {
    const team = useTeam();
    useUser();
    useBudgets();
    client.config.currentTeam = team.id;
    client.stdin.isTTY = true;
    client.input.confirm = async () => false;
    client.setArgv('billing', 'budgets', 'rm');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('Canceled');
    expect(await exitCodePromise).toBe(0);
  });

  it('prints the API error when list fails', async () => {
    const team = useTeam();
    useUser();
    client.scenario.get('/v2/budgets', (_req, res) => {
      res.status(400).json({ error: { message: 'list failed' } });
    });
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'rm', '--yes');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('list failed');
    expect(await exitCodePromise).toBe(1);
  });

  describe('approval', () => {
    it('shows a person the budget before asking', async () => {
      const team = useTeam();
      team.slug = 'acme';
      useUser();
      useBudgets();
      const deleted = useDeleteBudget();
      client.config.currentTeam = team.id;
      client.stdin.isTTY = true;
      let question: string | undefined;
      client.input.confirm = async (message: string) => {
        question = message;
        return false;
      };
      client.setArgv('billing', 'budgets', 'rm');

      expect(await billing(client)).toBe(0);
      expect(question).toBe(`Remove budget ${team.slug}?`);
      expect(client.stderr.getFullOutput()).toContain(
        `Removes the $500 budget on team ${team.slug}.`
      );
      expect(deleted()).toBeUndefined();
    });

    it('keeps --yes working for scripts, with a deprecation warning', async () => {
      const team = useTeam();
      team.slug = 'acme';
      useUser();
      useBudgets();
      const deleted = useDeleteBudget();
      client.config.currentTeam = team.id;
      client.stdin.isTTY = false;
      client.setArgv('billing', 'budgets', 'rm', '--yes');

      expect(await billing(client)).toBe(0);
      expect(deleted()).toBe('budget_1');
      expect(client.stderr.getFullOutput()).toContain(
        `--yes is deprecated for this command. Use --confirm-name ${team.slug}.`
      );
      client.stdin.isTTY = true;
    });

    it('puts the --yes deprecation in the JSON result', async () => {
      const team = useTeam();
      team.slug = 'acme';
      useUser();
      useBudgets();
      useDeleteBudget();
      client.config.currentTeam = team.id;
      client.setArgv('billing', 'budgets', 'rm', '--yes', '--json');

      expect(await billing(client)).toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        outcome: 'deleted',
        warnings: [
          {
            reason: 'deprecated',
            message: `--yes is deprecated for this command. Use --confirm-name ${team.slug}.`,
          },
        ],
      });
    });

    it.each([
      [[]],
      [['--yes']],
    ])('stops an agent passing %j, naming the command to run', async flags => {
      const team = useTeam();
      team.slug = 'acme';
      useUser();
      useBudgets();
      const deleted = useDeleteBudget();
      client.config.currentTeam = team.id;
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('billing', 'budgets', 'rm', ...flags);

      expect(await billing(client)).toBe(2);
      expect(deleted()).toBeUndefined();
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'remove',
          noun: 'budget',
          target: team.slug,
          effects: [
            `Removes the $500 budget on team ${team.slug}.`,
            'Its alerts and spend limit no longer apply.',
          ],
        },
        next: [
          {
            command: `vercel billing budgets rm --confirm-name ${team.slug}`,
          },
        ],
      });
    });

    it('removes the budget for an agent with --confirm-name', async () => {
      const team = useTeam();
      team.slug = 'acme';
      useUser();
      useBudgets();
      const deleted = useDeleteBudget();
      client.config.currentTeam = team.id;
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('billing', 'budgets', 'rm', '--confirm-name', team.slug);

      expect(await billing(client)).toBe(0);
      expect(deleted()).toBe('budget_1');
    });

    it('removes nothing when --confirm-name names another scope', async () => {
      const team = useTeam();
      team.slug = 'acme';
      useUser();
      useBudgets();
      const deleted = useDeleteBudget();
      client.config.currentTeam = team.id;
      client.setArgv(
        'billing',
        'budgets',
        'rm',
        '--confirm-name',
        'other-team'
      );

      expect(await billing(client)).toBe(2);
      expect(deleted()).toBeUndefined();
      expect(client.stderr.getFullOutput()).toContain(
        `--confirm-name is "other-team", not the budget team name "${team.slug}". Nothing was changed.`
      );
    });

    it('tracks the approval and redacts --confirm-name', async () => {
      const team = useTeam();
      team.slug = 'acme';
      useUser();
      useBudgets();
      useDeleteBudget();
      client.config.currentTeam = team.id;
      client.setArgv('billing', 'budgets', 'rm', '--confirm-name', team.slug);

      expect(await billing(client)).toBe(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:budgets', value: 'budgets' },
        { key: 'subcommand:remove', value: 'rm' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });
  });

  it('prints the API error when delete fails', async () => {
    const team = useTeam();
    useUser();
    useBudgets();
    client.scenario.delete('/v2/budgets/:budgetId', (_req, res) => {
      res.status(400).json({ error: { message: 'delete failed' } });
    });
    client.config.currentTeam = team.id;
    client.setArgv('billing', 'budgets', 'rm', '--yes');

    const exitCodePromise = billing(client);

    await expect(client.stderr).toOutput('delete failed');
    expect(await exitCodePromise).toBe(1);
  });
});
