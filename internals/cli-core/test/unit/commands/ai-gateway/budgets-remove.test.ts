import { describe, expect, it } from 'vitest';
import { client } from '../../../mocks/client';
import aiGateway from '../../../../src/commands/ai-gateway';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import { useProject, defaultProject } from '../../../mocks/project';

function useRemoveBudget() {
  let query: unknown;
  client.scenario.delete('/ai-gateway/budgets', (req, res) => {
    query = req.query;
    res.json({});
  });
  return () => query;
}

function useListDefaults(defaults: unknown[]) {
  client.scenario.get('/ai-gateway/budgets/defaults/list', (_req, res) => {
    res.json({ defaults });
  });
}

function useDeleteDefault() {
  let query: unknown;
  client.scenario.delete('/ai-gateway/budgets/defaults', (req, res) => {
    query = req.query;
    res.json({});
  });
  return () => query;
}

const apiKey = { id: 'key_123', name: 'prod-key', purpose: 'ai-gateway' };

function useGetApiKey(key = apiKey) {
  client.scenario.get(`/v1/api-keys/${key.id}`, (_req, res) => {
    res.json({ apiKey: key });
  });
}

function useUpdateApiKeyQuota() {
  let body: unknown;
  client.scenario.patch('/v1/api-keys/:id/quota', (req, res) => {
    body = req.body;
    res.json({ apiKey, quota: { ...apiKey, archived: true } });
  });
  return () => body;
}

const teamMember = {
  uid: 'usr_member',
  email: 'teammate@example.com',
  username: 'teammate',
  role: 'MEMBER',
};

function useTeamMembers(teamId: string, members = [teamMember]) {
  client.scenario.get(`/v2/teams/${teamId}/members`, (_req, res) => {
    res.json({ members, pagination: { count: members.length, next: null } });
  });
}

describe('ai-gateway budgets remove', () => {
  describe('--help', () => {
    it('returns exit code 2', async () => {
      client.setArgv('ai-gateway', 'budgets', 'remove', '--help');
      const exitCode = await aiGateway(client);
      expect(exitCode).toBe(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:budgets', value: 'budgets' },
        { key: 'flag:help', value: 'ai-gateway budgets:remove' },
      ]);
    });
  });

  it('removes the team budget with --yes', async () => {
    const team = useTeam();
    useUser();
    const getQuery = useRemoveBudget();
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'budgets', 'remove', 'team', '--yes');

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('team budget');
    expect(await exitCodePromise).toBe(0);
    expect(getQuery()).toMatchObject({ scopeType: 'team' });
  });

  it('warns that delete is deprecated', async () => {
    const team = useTeam();
    useUser();
    useRemoveBudget();
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'budgets', 'delete', 'team', '--yes');

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput(
      '`vercel ai-gateway budgets delete` is deprecated. Use `vercel ai-gateway budgets remove`.'
    );
    expect(await exitCodePromise).toBe(0);
  });

  it('removes a project budget, resolving the project name to an id', async () => {
    const team = useTeam();
    useUser();
    useProject({ ...defaultProject });
    const getQuery = useRemoveBudget();
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'budgets',
      'rm',
      'project',
      defaultProject.name!,
      '--yes'
    );

    const exitCode = await aiGateway(client);

    expect(exitCode).toBe(0);
    expect(getQuery()).toMatchObject({
      scopeType: 'project',
      projectId: defaultProject.id,
    });
  });

  it('requires approval in non-interactive mode, with exit 1 as before', async () => {
    const team = useTeam();
    team.slug = 'acme';
    useUser();
    const getQuery = useRemoveBudget();
    client.config.currentTeam = team.id;
    client.nonInteractive = true;
    client.setArgv('ai-gateway', 'budgets', 'remove', 'team');

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput(
      `vercel ai-gateway budgets remove team --confirm-name ${team.slug}`
    );
    expect(await exitCodePromise).toBe(1);
    expect(getQuery()).toBeUndefined();
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('requires approval when stdin is not a TTY', async () => {
    const team = useTeam();
    team.slug = 'acme';
    useUser();
    const getQuery = useRemoveBudget();
    client.config.currentTeam = team.id;
    client.stdin.isTTY = false;
    client.setArgv('ai-gateway', 'budgets', 'remove', 'team');

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput(
      `vercel ai-gateway budgets remove team --confirm-name ${team.slug}`
    );
    expect(await exitCodePromise).toBe(1);
    expect(getQuery()).toBeUndefined();
  });

  it('outputs JSON with --format json', async () => {
    const team = useTeam();
    useUser();
    useRemoveBudget();
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'budgets',
      'remove',
      'team',
      '--yes',
      '--format',
      'json'
    );

    const exitCodePromise = aiGateway(client);

    await expect(client.stdout).toOutput('"removed": true');
    expect(await exitCodePromise).toBe(0);
  });

  it('requires a scope', async () => {
    client.setArgv('ai-gateway', 'budgets', 'remove', '--yes');

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('Expected a scope');
    expect(await exitCodePromise).toBe(2);
  });

  it('rejects an unknown scope', async () => {
    client.setArgv('ai-gateway', 'budgets', 'remove', 'org', '--yes');

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('Unknown scope');
    expect(await exitCodePromise).toBe(2);
  });

  it('names the project default the budget falls back to', async () => {
    const team = useTeam();
    useUser();
    useProject({ ...defaultProject });
    useListDefaults([
      {
        scopeType: 'project',
        limitAmount: 200,
        refreshPeriod: 'monthly',
        active: true,
        createdAt: 1,
        updatedAt: 2,
      },
    ]);
    useRemoveBudget();
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'budgets',
      'remove',
      'project',
      defaultProject.name!
    );

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('falls back to the project default');
    client.stdin.write('y\n');

    await expect(client.stderr).toOutput('Falls back to');
    expect(await exitCodePromise).toBe(0);
  });

  it('says the team will have no spend cap when no default exists', async () => {
    const team = useTeam();
    useUser();
    useListDefaults([]);
    const getQuery = useRemoveBudget();
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'budgets', 'remove', 'team');

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('The team will have no spend cap');
    client.stdin.write('n\n');

    await expect(client.stderr).toOutput('Canceled');
    expect(await exitCodePromise).toBe(130);
    expect(getQuery()).toBeUndefined();
  });

  it('removes an api-key budget by archiving its quota', async () => {
    const team = useTeam();
    useUser();
    useGetApiKey();
    const getBody = useUpdateApiKeyQuota();
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'budgets',
      'rm',
      'api-key',
      'key_123',
      '--yes'
    );

    const exitCode = await aiGateway(client);

    expect(exitCode).toBe(0);
    expect(getBody()).toMatchObject({ archived: true });
  });

  it('removes a user budget, resolving the identifier to a user id', async () => {
    const team = useTeam();
    useUser();
    useTeamMembers(team.id);
    const getQuery = useRemoveBudget();
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'budgets',
      'rm',
      'user',
      teamMember.email,
      '--yes'
    );

    const exitCode = await aiGateway(client);

    expect(exitCode).toBe(0);
    expect(getQuery()).toMatchObject({
      scopeType: 'user',
      userId: teamMember.uid,
    });
  });

  it("hints a reason with the user id, not the member's email", async () => {
    const team = useTeam();
    useUser();
    useTeamMembers(team.id);
    client.scenario.delete('/ai-gateway/budgets', (_req, res) => {
      res.statusCode = 400;
      res.json({
        error: { code: 'justification_required', message: 'Reason needed' },
      });
    });
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'budgets',
      'rm',
      'user',
      teamMember.email,
      '--yes'
    );

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput(
      'ai-gateway budgets rm user usr_member --yes --message <TEXT>'
    );
    expect(await exitCodePromise).toBe(2);
    expect(client.stderr.getFullOutput()).not.toContain(teamMember.email);
  });

  describe('--default', () => {
    it('removes the per-user default with --yes', async () => {
      const team = useTeam();
      useUser();
      useListDefaults([
        {
          scopeType: 'user',
          limitAmount: 50,
          refreshPeriod: 'monthly',
          active: true,
          createdAt: 1,
          updatedAt: 2,
        },
      ]);
      const getQuery = useDeleteDefault();
      client.config.currentTeam = team.id;
      client.setArgv(
        'ai-gateway',
        'budgets',
        'rm',
        'user',
        '--default',
        '--yes'
      );

      const exitCode = await aiGateway(client);

      expect(exitCode).toBe(0);
      const err = client.stderr.getFullOutput();
      expect(err).toContain('Removed');
      expect(err).toContain('user default');
      expect(getQuery()).toMatchObject({ scopeType: 'user' });
    });

    it('exits 130 and keeps the default when the confirmation is declined', async () => {
      const team = useTeam();
      useUser();
      useListDefaults([
        {
          scopeType: 'user',
          limitAmount: 50,
          refreshPeriod: 'monthly',
          active: true,
          createdAt: 1,
          updatedAt: 2,
        },
      ]);
      const getQuery = useDeleteDefault();
      client.config.currentTeam = team.id;
      client.setArgv('ai-gateway', 'budgets', 'remove', 'user', '--default');

      const exitCodePromise = aiGateway(client);

      await expect(client.stderr).toOutput('Remove budget default user?');
      expect(client.stderr.getFullOutput()).toContain(
        'Team members without their own budget will have no default cap.'
      );
      client.stdin.write('n\n');

      await expect(client.stderr).toOutput('Canceled');
      expect(await exitCodePromise).toBe(130);
      expect(getQuery()).toBeUndefined();
    });

    it('requires approval in non-interactive mode for a default', async () => {
      const team = useTeam();
      useUser();
      useListDefaults([
        {
          scopeType: 'project',
          limitAmount: 50,
          refreshPeriod: 'monthly',
          active: true,
          createdAt: 1,
          updatedAt: 2,
        },
      ]);
      const getQuery = useDeleteDefault();
      client.config.currentTeam = team.id;
      client.nonInteractive = true;
      client.setArgv('ai-gateway', 'budgets', 'rm', 'project', '--default');

      const exitCodePromise = aiGateway(client);

      await expect(client.stderr).toOutput(
        'vercel ai-gateway budgets rm project --default --confirm-name project'
      );
      expect(await exitCodePromise).toBe(1);
      expect(getQuery()).toBeUndefined();
    });

    it('reports a missing default before asking for approval', async () => {
      const team = useTeam();
      useUser();
      useListDefaults([]);
      client.config.currentTeam = team.id;
      client.nonInteractive = true;
      client.setArgv('ai-gateway', 'budgets', 'rm', 'project', '--default');

      expect(await aiGateway(client)).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        'No project budget default set'
      );
      expect(client.stderr.getFullOutput()).not.toContain('--confirm-name');
    });

    it('rejects --default on the team scope', async () => {
      client.setArgv(
        'ai-gateway',
        'budgets',
        'rm',
        'team',
        '--default',
        '--yes'
      );

      const exitCodePromise = aiGateway(client);

      await expect(client.stderr).toOutput(
        'team scope does not support --default'
      );
      expect(await exitCodePromise).toBe(2);
    });

    it('errors instead of reporting success when no default exists', async () => {
      const team = useTeam();
      useUser();
      useListDefaults([]);
      useDeleteDefault();
      client.config.currentTeam = team.id;
      client.setArgv(
        'ai-gateway',
        'budgets',
        'rm',
        'project',
        '--default',
        '--yes'
      );

      const exitCode = await aiGateway(client);

      expect(exitCode).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        'No project budget default set'
      );
    });
  });

  describe('approval', () => {
    function setup(defaults: unknown[] = []) {
      const team = useTeam();
      team.slug = 'acme';
      useUser();
      useListDefaults(defaults);
      useProject({ ...defaultProject });
      useTeamMembers(team.id);
      useGetApiKey();
      client.config.currentTeam = team.id;
      return team;
    }

    const scopes: [string[], string, string][] = [
      [['team'], 'acme', 'team name'],
      [['project', defaultProject.name!], defaultProject.name!, 'project name'],
      [['user', 'teammate@example.com'], 'teammate', 'user'],
      [['api-key', 'key_123'], 'key_123', 'API key ID'],
    ];
    // Windows quoting puts an argument with an @ in double quotes.
    const typed = (args: string[]) =>
      args
        .map(arg =>
          process.platform === 'win32' && arg.includes('@') ? `"${arg}"` : arg
        )
        .join(' ');

    it.each(
      scopes
    )('names what the budget is on for %j', async (args, target) => {
      setup();
      const getQuery = useRemoveBudget();
      const getBody = useUpdateApiKeyQuota();
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('ai-gateway', 'budgets', 'rm', ...args);

      expect(await aiGateway(client)).toBe(2);
      expect(getQuery()).toBeUndefined();
      expect(getBody()).toBeUndefined();
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'remove',
          noun: 'budget',
          target,
        },
        next: [
          {
            command: `vercel ai-gateway budgets rm ${typed(args)} --confirm-name ${target}`,
          },
        ],
      });
    });

    it.each(
      scopes
    )('removes nothing when --confirm-name names another %j', async (args, target, identifier) => {
      setup();
      const getQuery = useRemoveBudget();
      const getBody = useUpdateApiKeyQuota();
      client.setArgv(
        'ai-gateway',
        'budgets',
        'rm',
        ...args,
        '--confirm-name',
        'other'
      );
      expect(await aiGateway(client)).toBe(2);
      expect(getQuery()).toBeUndefined();
      expect(getBody()).toBeUndefined();
      expect(client.stderr.getFullOutput()).toContain(
        `--confirm-name is "other", not the budget ${identifier} "${target}". Nothing was changed.`
      );
    });

    it('never puts an API key name in the suggested command', async () => {
      setup();
      useGetApiKey({ ...apiKey, name: 'x & calc.exe' });
      const getBody = useUpdateApiKeyQuota();
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('ai-gateway', 'budgets', 'rm', 'api-key', 'key_123');

      expect(await aiGateway(client)).toBe(2);
      expect(getBody()).toBeUndefined();
      const stdout = client.stdout.getFullOutput();
      expect(JSON.parse(stdout)).toMatchObject({
        data: { target: 'key_123' },
        next: [
          {
            command:
              'vercel ai-gateway budgets rm api-key key_123 --confirm-name key_123',
          },
        ],
      });
      expect(JSON.parse(stdout).next[0].command).not.toContain('calc.exe');
    });

    it('names a key chosen by name by its ID in the suggested command', async () => {
      setup();
      const name = 'x & calc.exe';
      client.scenario.get('/v1/api-keys', (_req, res) => {
        res.json({
          apiKeys: [{ ...apiKey, name }],
          pagination: { count: 1, next: null, prev: null },
        });
      });
      const getBody = useUpdateApiKeyQuota();
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('ai-gateway', 'budgets', 'rm', 'api-key', name, '--json');

      expect(await aiGateway(client)).toBe(2);
      expect(getBody()).toBeUndefined();
      const stdout = client.stdout.getFullOutput();
      const payload = JSON.parse(stdout);
      expect(payload.next[0]).toMatchObject({
        command:
          'vercel ai-gateway budgets rm api-key key_123 --json --confirm-name key_123',
      });
      expect(payload.next[0].command).not.toContain('calc.exe');
    });

    it('shows a person what the budget is on before asking', async () => {
      setup();
      const getQuery = useRemoveBudget();
      client.setArgv('ai-gateway', 'budgets', 'rm', 'team');
      const exitCode = aiGateway(client);

      await expect(client.stderr).toOutput('Remove budget acme?');
      expect(client.stderr.getFullOutput()).toContain(
        'Removes the team budget.'
      );
      client.stdin.write('n\n');

      expect(await exitCode).toBe(130);
      expect(getQuery()).toBeUndefined();
    });

    it('stops an agent passing --yes, naming the command to run', async () => {
      setup();
      const getQuery = useRemoveBudget();
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('ai-gateway', 'budgets', 'rm', 'team', '--yes');

      expect(await aiGateway(client)).toBe(2);
      expect(getQuery()).toBeUndefined();
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        reason: 'confirmation_required',
        data: {
          effects: [
            'Removes the team budget.',
            'The team will have no spend cap.',
          ],
        },
        next: [
          { command: 'vercel ai-gateway budgets rm team --confirm-name acme' },
        ],
      });
    });

    it('removes the budget for an agent with --confirm-name', async () => {
      setup();
      const getQuery = useRemoveBudget();
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv(
        'ai-gateway',
        'budgets',
        'rm',
        'team',
        '--confirm-name',
        'acme'
      );

      expect(await aiGateway(client)).toBe(0);
      expect(getQuery()).toMatchObject({ scopeType: 'team' });
    });

    it('names the scope for a default', async () => {
      setup([
        {
          scopeType: 'project',
          limitAmount: 50,
          refreshPeriod: 'monthly',
          active: true,
          createdAt: 1,
          updatedAt: 2,
        },
      ]);
      const getQuery = useDeleteDefault();
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('ai-gateway', 'budgets', 'rm', 'project', '--default');

      expect(await aiGateway(client)).toBe(2);
      expect(getQuery()).toBeUndefined();
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        data: {
          kind: 'remove',
          noun: 'budget default',
          target: 'project',
          effects: [
            'Removes the project budget default.',
            'Projects without their own budget will have no default cap.',
          ],
        },
        next: [
          {
            command:
              'vercel ai-gateway budgets rm project --default --confirm-name project',
          },
        ],
      });
    });

    it('puts the --yes deprecation in the JSON result', async () => {
      setup();
      useRemoveBudget();
      client.setArgv('ai-gateway', 'budgets', 'rm', 'team', '--yes', '--json');

      expect(await aiGateway(client)).toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        scopeType: 'team',
        removed: true,
        warnings: [
          {
            reason: 'deprecated',
            message:
              '--yes is deprecated for this command. Use --confirm-name acme.',
          },
        ],
      });
    });

    it('tracks the approval and redacts --confirm-name', async () => {
      setup();
      useRemoveBudget();
      client.setArgv(
        'ai-gateway',
        'budgets',
        'rm',
        'team',
        '--confirm-name',
        'acme'
      );

      expect(await aiGateway(client)).toBe(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:budgets', value: 'budgets' },
        { key: 'subcommand:remove', value: 'rm' },
        { key: 'argument:scope', value: 'team' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });
  });

  describe('--message', () => {
    it('sends the reason as a query parameter and prints it', async () => {
      const team = useTeam();
      useUser();
      const getQuery = useRemoveBudget();
      client.config.currentTeam = team.id;
      client.setArgv(
        'ai-gateway',
        'budgets',
        'remove',
        'team',
        '--yes',
        '--message',
        'Moving to per-user budgets'
      );

      const exitCodePromise = aiGateway(client);

      await expect(client.stderr).toOutput('Moving to per-user budgets');
      expect(await exitCodePromise).toBe(0);
      expect(getQuery()).toMatchObject({
        scopeType: 'team',
        justification: 'Moving to per-user budgets',
      });
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:budgets', value: 'budgets' },
        { key: 'subcommand:remove', value: 'remove' },
        { key: 'argument:scope', value: 'team' },
        { key: 'flag:yes', value: 'TRUE' },
        { key: 'option:message', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:yes' },
      ]);
    });

    it('prints the reason after the fallback default', async () => {
      const team = useTeam();
      useUser();
      useGetApiKey();
      useListDefaults([
        {
          scopeType: 'api-key',
          limitAmount: 25,
          refreshPeriod: 'monthly',
          active: true,
          createdAt: 1,
          updatedAt: 2,
        },
      ]);
      useUpdateApiKeyQuota();
      client.config.currentTeam = team.id;
      client.setArgv(
        'ai-gateway',
        'budgets',
        'remove',
        'api-key',
        apiKey.id,
        '--yes',
        '--message',
        'Key retired'
      );

      expect(await aiGateway(client)).toBe(0);
      const err = client.stderr.getFullOutput();
      expect(err.indexOf('Falls back to')).toBeGreaterThan(-1);
      expect(err.indexOf('Reason')).toBeGreaterThan(
        err.indexOf('Falls back to')
      );
    });

    it('sends the reason when archiving an api-key budget', async () => {
      const team = useTeam();
      useUser();
      useGetApiKey();
      useListDefaults([]);
      const getBody = useUpdateApiKeyQuota();
      client.config.currentTeam = team.id;
      client.setArgv(
        'ai-gateway',
        'budgets',
        'remove',
        'api-key',
        apiKey.id,
        '--yes',
        '--message',
        'Key retired'
      );

      expect(await aiGateway(client)).toBe(0);
      expect(getBody()).toMatchObject({
        archived: true,
        justification: 'Key retired',
      });
    });

    it('sends the reason when removing a default', async () => {
      const team = useTeam();
      useUser();
      useListDefaults([
        {
          scopeType: 'user',
          limitAmount: 50,
          refreshPeriod: 'monthly',
          active: true,
          createdAt: 1,
          updatedAt: 2,
        },
      ]);
      const getQuery = useDeleteDefault();
      client.config.currentTeam = team.id;
      client.setArgv(
        'ai-gateway',
        'budgets',
        'remove',
        'user',
        '--default',
        '--yes',
        '--message',
        'Cleanup'
      );

      expect(await aiGateway(client)).toBe(0);
      expect(getQuery()).toMatchObject({
        scopeType: 'user',
        justification: 'Cleanup',
      });
    });

    it('rejects an invalid message before any request', async () => {
      const team = useTeam();
      useUser();
      const getQuery = useRemoveBudget();
      client.config.currentTeam = team.id;
      client.setArgv(
        'ai-gateway',
        'budgets',
        'remove',
        'team',
        '--yes',
        '--message',
        ''
      );

      const exitCodePromise = aiGateway(client);

      await expect(client.stderr).toOutput(
        '--message must be 1 to 500 characters.'
      );
      expect(await exitCodePromise).toBe(2);
      expect(getQuery()).toBeUndefined();
    });
  });
});
