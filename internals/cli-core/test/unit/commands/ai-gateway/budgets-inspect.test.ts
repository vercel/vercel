import { describe, expect, it } from 'vitest';
import { client } from '../../../mocks/client';
import aiGateway from '../../../../src/commands/ai-gateway';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import { useProject, defaultProject } from '../../../mocks/project';

const userBudget = {
  quotaEntityId: 'usr_member',
  scopeType: 'user',
  scopeId: 'usr_member',
  limitAmount: 100,
  currentSpend: 12.34,
  currentByokSpend: 0,
  includeByokInQuota: false,
  refreshPeriod: 'monthly',
  active: true,
  archived: false,
  createdAt: 1,
  updatedAt: 2,
};

function useListBudgets(budgets: unknown[]) {
  let query: unknown;
  client.scenario.get('/ai-gateway/budgets/list', (req, res) => {
    query = req.query;
    res.json({ budgets });
  });
  return () => query;
}

function useTeamMembers(teamId: string) {
  client.scenario.get(`/v2/teams/${teamId}/members`, (_req, res) => {
    res.json({
      members: [
        { uid: 'member', email: 'teammate@example.com', username: 'teammate' },
      ],
    });
  });
}

describe('ai-gateway budgets inspect', () => {
  describe('--help', () => {
    it('returns exit code 2', async () => {
      client.setArgv('ai-gateway', 'budgets', 'inspect', '--help');
      const exitCode = await aiGateway(client);
      expect(exitCode).toBe(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:budgets', value: 'budgets' },
        { key: 'flag:help', value: 'ai-gateway budgets:inspect' },
      ]);
    });
  });

  it('shows a user budget resolved from an email', async () => {
    const team = useTeam();
    useUser();
    useTeamMembers(team.id);
    const getQuery = useListBudgets([userBudget]);
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'budgets',
      'inspect',
      'user',
      'teammate@example.com'
    );

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('teammate');
    await expect(client.stderr).toOutput('$100');
    await expect(client.stderr).toOutput('$12.34');
    expect(await exitCodePromise).toBe(0);
    expect(getQuery()).toMatchObject({ scopeType: 'user' });
  });

  it('shows a default-inherited budget with its source', async () => {
    const team = useTeam();
    useUser();
    useTeamMembers(team.id);
    useListBudgets([{ ...userBudget, source: 'default' }]);
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'budgets', 'inspect', 'user', 'teammate');

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('user default');
    expect(await exitCodePromise).toBe(0);
  });

  it('shows a project budget by name', async () => {
    const team = useTeam();
    useUser();
    useProject({ ...defaultProject });
    useListBudgets([
      {
        ...userBudget,
        quotaEntityId: defaultProject.id,
        scopeType: 'project',
        scopeId: defaultProject.id,
      },
    ]);
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'budgets',
      'inspect',
      'project',
      defaultProject.name!
    );

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput(defaultProject.name!);
    expect(await exitCodePromise).toBe(0);
  });

  it('outputs the raw budget with --format json', async () => {
    const team = useTeam();
    useUser();
    useTeamMembers(team.id);
    useListBudgets([userBudget]);
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'budgets',
      'inspect',
      'user',
      'teammate',
      '--format',
      'json'
    );

    const exitCodePromise = aiGateway(client);

    await expect(client.stdout).toOutput('"quotaEntityId": "usr_member"');
    expect(await exitCodePromise).toBe(0);
  });

  it('outputs JSON for a non-interactive caller without --json', async () => {
    const team = useTeam();
    useUser();
    useTeamMembers(team.id);
    useListBudgets([userBudget]);
    client.config.currentTeam = team.id;
    client.nonInteractive = true;
    client.setArgv('ai-gateway', 'budgets', 'inspect', 'user', 'teammate');

    expect(await aiGateway(client)).toBe(0);
    expect(client.stderr.getFullOutput()).toBe('');
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      quotaEntityId: 'usr_member',
    });
  });

  it('writes nothing to stderr with --json', async () => {
    const team = useTeam();
    useUser();
    useTeamMembers(team.id);
    useListBudgets([userBudget]);
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'budgets',
      'inspect',
      'user',
      'teammate',
      '--json'
    );

    expect(await aiGateway(client)).toBe(0);
    expect(client.stderr.getFullOutput()).toBe('');
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      quotaEntityId: 'usr_member',
    });
  });

  it('writes one error document when --json finds no budget', async () => {
    const team = useTeam();
    useUser();
    useTeamMembers(team.id);
    useListBudgets([]);
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'budgets',
      'inspect',
      'user',
      'teammate',
      '--json'
    );

    expect(await aiGateway(client)).toBe(1);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      status: 'error',
      reason: 'command_failed',
    });
  });

  it('errors when no budget exists for the scope', async () => {
    const team = useTeam();
    useUser();
    useTeamMembers(team.id);
    useListBudgets([]);
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'budgets', 'inspect', 'user', 'teammate');

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('No budget found for teammate');
    expect(await exitCodePromise).toBe(1);
  });

  it('rejects an unknown scope', async () => {
    client.setArgv('ai-gateway', 'budgets', 'inspect', 'org');

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('Unknown scope');
    expect(await exitCodePromise).toBe(2);
  });

  describe('--default', () => {
    function useListDefaults(defaults: unknown[]) {
      client.scenario.get('/ai-gateway/budgets/defaults/list', (_req, res) => {
        res.json({ defaults });
      });
    }

    const userDefaultRow = {
      scopeType: 'user',
      limitAmount: 50,
      refreshPeriod: 'monthly',
      active: true,
      createdAt: 1,
      updatedAt: 2,
    };

    it('shows the per-user default budget', async () => {
      const team = useTeam();
      useUser();
      useListDefaults([userDefaultRow]);
      client.config.currentTeam = team.id;
      client.setArgv('ai-gateway', 'budgets', 'inspect', 'user', '--default');

      const exitCodePromise = aiGateway(client);

      await expect(client.stderr).toOutput('$50');
      await expect(client.stderr).toOutput('monthly');
      await expect(client.stderr).toOutput('every team member');
      expect(await exitCodePromise).toBe(0);
    });

    it('outputs the default row with --format json', async () => {
      const team = useTeam();
      useUser();
      useListDefaults([userDefaultRow]);
      client.config.currentTeam = team.id;
      client.setArgv(
        'ai-gateway',
        'budgets',
        'inspect',
        'user',
        '--default',
        '--format',
        'json'
      );

      const exitCodePromise = aiGateway(client);

      await expect(client.stdout).toOutput('"scopeType": "user"');
      expect(await exitCodePromise).toBe(0);
    });

    it('errors when no default is set for the scope', async () => {
      const team = useTeam();
      useUser();
      useListDefaults([]);
      client.config.currentTeam = team.id;
      client.setArgv('ai-gateway', 'budgets', 'inspect', 'user', '--default');

      const exitCodePromise = aiGateway(client);

      await expect(client.stderr).toOutput('No user budget default set');
      expect(await exitCodePromise).toBe(1);
    });
  });
});
