import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Client, { type FetchOptions } from '../../../../src/util/client';
import { client } from '../../../mocks/client';
import aiGateway from '../../../../src/commands/ai-gateway';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import { useProject, defaultProject } from '../../../mocks/project';
import { expectDeprecationInJson } from '../../../helpers/deprecation-warning';

const teamBudget = {
  quotaEntityId: 'team_abc',
  scopeType: 'team',
  scopeId: 'team_abc',
  limitAmount: 500,
  currentSpend: 0,
  currentByokSpend: 0,
  includeByokInQuota: false,
  refreshPeriod: 'monthly',
  active: true,
  archived: false,
  createdAt: 1,
  updatedAt: 2,
};

function useSetBudget(response: unknown = teamBudget) {
  let body: unknown;
  client.scenario.put('/ai-gateway/budgets', (req, res) => {
    body = req.body;
    res.json(response);
  });
  return () => body;
}

const apiKey = {
  id: 'key_123',
  name: 'prod-key',
  purpose: 'ai-gateway',
};

const apiKeyQuota = {
  quotaEntityId: 'api_key_id_key_123',
  limitAmount: 50,
  currentSpend: 0,
  currentByokSpend: 0,
  includeByokInQuota: false,
  refreshPeriod: 'monthly',
  active: true,
  archived: false,
  createdAt: 1,
  updatedAt: 2,
};

function useGetApiKey(key = apiKey) {
  client.scenario.get(`/v1/api-keys/${key.id}`, (_req, res) => {
    res.json({ apiKey: key });
  });
}

function useApiKeyNotFound(id: string) {
  client.scenario.get(`/v1/api-keys/${id}`, (_req, res) => {
    res.statusCode = 404;
    res.json({ error: { code: 'not_found', message: 'API key not found' } });
  });
}

function useListApiKeys(apiKeys: unknown[]) {
  client.scenario.get('/v1/api-keys', (_req, res) => {
    res.json({ apiKeys, pagination: { count: apiKeys.length, next: null } });
  });
}

function useUpdateApiKeyQuota(quota: unknown = apiKeyQuota) {
  let body: unknown;
  client.scenario.patch('/v1/api-keys/:id/quota', (req, res) => {
    body = req.body;
    res.json({ apiKey, quota });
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

function useListDefaults(defaults: unknown[]) {
  client.scenario.get('/ai-gateway/budgets/defaults/list', (_req, res) => {
    res.json({ defaults });
  });
}

function useUpsertDefault(response: unknown) {
  let captured: unknown;
  client.scenario.put('/ai-gateway/budgets/defaults', (req, res) => {
    captured = req.body;
    res.json(response);
  });
  return () => captured;
}

const userDefaultRow = {
  scopeType: 'user',
  limitAmount: 50,
  refreshPeriod: 'monthly',
  active: true,
  createdAt: 1,
  updatedAt: 2,
};

describe('ai-gateway budgets set', () => {
  describe('--help', () => {
    it('returns exit code 2', async () => {
      client.setArgv('ai-gateway', 'budgets', 'set', '--help');
      const exitCode = await aiGateway(client);
      expect(exitCode).toBe(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:budgets', value: 'budgets' },
        { key: 'flag:help', value: 'ai-gateway budgets:set' },
      ]);
    });
  });

  it('sets a team budget', async () => {
    const team = useTeam();
    useUser();
    const getBody = useSetBudget();
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'budgets',
      'set',
      'team',
      '--limit',
      '500',
      '--refresh-period',
      'monthly'
    );

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('Set budget');
    expect(await exitCodePromise).toBe(0);
    expect(getBody()).toMatchObject({
      scopeType: 'team',
      limitAmount: 500,
      refreshPeriod: 'monthly',
    });
  });

  it('points at --message when the team requires a reason', async () => {
    const team = useTeam();
    useUser();
    client.scenario.put('/ai-gateway/budgets', (_req, res) => {
      res.statusCode = 400;
      res.json({
        error: {
          code: 'justification_required',
          message:
            'A reason (justification) is required to change your budget.',
        },
      });
    });
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'budgets', 'set', 'team', '--limit', '500');

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput(
      "Can't set this budget without a reason."
    );
    await expect(client.stderr).toOutput(
      'API: A reason (justification) is required to change your budget.'
    );
    await expect(client.stderr).toOutput(
      'ai-gateway budgets set team --limit 500 --message <TEXT>'
    );
    expect(await exitCodePromise).toBe(2);
  });

  it.each([
    [['--token', 'secret-token-value']],
    [['--token=secret-token-value']],
    [['-t', 'secret-token-value']],
  ])('never echoes the token in the rerun hint (%j)', async tokenArgs => {
    const team = useTeam();
    useUser();
    client.scenario.put('/ai-gateway/budgets', (_req, res) => {
      res.statusCode = 400;
      res.json({
        error: {
          code: 'justification_required',
          message: 'A reason is required.',
        },
      });
    });
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'budgets',
      'set',
      'team',
      '--limit',
      '500',
      ...tokenArgs
    );

    const exitCode = await aiGateway(client);

    expect(exitCode).toBe(2);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      'ai-gateway budgets set team --limit 500 --message <TEXT>'
    );
    expect(stderr).not.toContain('secret-token-value');
  });

  it('sets a project budget, resolving the project name to an id', async () => {
    const team = useTeam();
    useUser();
    useProject({ ...defaultProject });
    const getBody = useSetBudget({
      ...teamBudget,
      quotaEntityId: defaultProject.id,
      scopeType: 'project',
      scopeId: defaultProject.id,
      limitAmount: 200,
    });
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'budgets',
      'set',
      'project',
      defaultProject.name!,
      '--limit',
      '200'
    );

    const exitCode = await aiGateway(client);

    expect(exitCode).toBe(0);
    expect(getBody()).toMatchObject({
      scopeType: 'project',
      projectId: defaultProject.id,
      limitAmount: 200,
    });
  });

  it('requires a --limit of at least 1', async () => {
    client.setArgv('ai-gateway', 'budgets', 'set', 'team', '--limit', '0');

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('--limit');
    expect(await exitCodePromise).toBe(2);
  });

  it('rejects an invalid --refresh-period', async () => {
    client.setArgv(
      'ai-gateway',
      'budgets',
      'set',
      'team',
      '--limit',
      '100',
      '--refresh-period',
      'hourly'
    );

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('--refresh-period');
    expect(await exitCodePromise).toBe(2);
  });

  it('outputs JSON with --format json', async () => {
    const team = useTeam();
    useUser();
    useSetBudget();
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'budgets',
      'set',
      'team',
      '--limit',
      '500',
      '--format',
      'json'
    );

    const exitCodePromise = aiGateway(client);

    await expect(client.stdout).toOutput('"quotaEntityId"');
    expect(await exitCodePromise).toBe(0);
  });

  it('requires a scope', async () => {
    client.setArgv('ai-gateway', 'budgets', 'set', '--limit', '100');

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('Expected a scope');
    expect(await exitCodePromise).toBe(2);
  });

  it('rejects an unknown scope', async () => {
    client.setArgv('ai-gateway', 'budgets', 'set', 'org', '--limit', '100');

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('Unknown scope');
    expect(await exitCodePromise).toBe(2);
  });

  it('sets an api-key budget via the key id', async () => {
    const team = useTeam();
    useUser();
    useGetApiKey();
    const getBody = useUpdateApiKeyQuota();
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'budgets',
      'set',
      'api-key',
      'key_123',
      '--limit',
      '50'
    );

    const exitCode = await aiGateway(client);

    expect(exitCode).toBe(0);
    expect(getBody()).toMatchObject({
      limitAmount: 50,
      active: true,
      archived: false,
    });
  });

  it('sets an api-key budget, resolving the key name to an id', async () => {
    const team = useTeam();
    useUser();
    useApiKeyNotFound('prod-key');
    useListApiKeys([apiKey]);
    const getBody = useUpdateApiKeyQuota();
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'budgets',
      'set',
      'api-key',
      'prod-key',
      '--limit',
      '50'
    );

    const exitCode = await aiGateway(client);

    expect(exitCode).toBe(0);
    expect(getBody()).toMatchObject({ limitAmount: 50 });
  });

  it('errors when the api key cannot be resolved', async () => {
    const team = useTeam();
    useUser();
    useApiKeyNotFound('ghost');
    useListApiKeys([]);
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'budgets',
      'set',
      'api-key',
      'ghost',
      '--limit',
      '50'
    );

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('API key not found');
    expect(await exitCodePromise).toBe(1);
  });

  it('sets a user budget, resolving the identifier to a user id', async () => {
    const team = useTeam();
    useUser();
    useTeamMembers(team.id);
    const getBody = useSetBudget({
      ...teamBudget,
      quotaEntityId: `api_key_id_${teamMember.uid}`,
      scopeType: 'user',
      scopeId: teamMember.uid,
      limitAmount: 100,
    });
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'budgets',
      'set',
      'user',
      teamMember.email,
      '--limit',
      '100'
    );

    const exitCode = await aiGateway(client);

    expect(exitCode).toBe(0);
    expect(getBody()).toMatchObject({
      scopeType: 'user',
      userId: teamMember.uid,
      limitAmount: 100,
    });
  });

  describe('--increase', () => {
    it('raises a user budget by an amount', async () => {
      const team = useTeam();
      useUser();
      useTeamMembers(team.id);
      const getBody = useSetBudget({
        ...teamBudget,
        scopeType: 'user',
        scopeId: teamMember.uid,
        limitAmount: 15000,
      });
      client.config.currentTeam = team.id;
      client.setArgv(
        'ai-gateway',
        'budgets',
        'set',
        'user',
        teamMember.email,
        '--increase',
        '5000',
        '--message',
        'Eval run for the launch'
      );

      const exitCodePromise = aiGateway(client);

      await expect(client.stderr).toOutput('$15000 (+$5000)');
      expect(await exitCodePromise).toBe(0);
      const body = getBody() as Record<string, unknown>;
      expect(body).toMatchObject({
        scopeType: 'user',
        userId: teamMember.uid,
        increaseBy: 5000,
        justification: 'Eval run for the launch',
      });
      expect(body).not.toHaveProperty('limitAmount');
      expect(body).not.toHaveProperty('refreshPeriod');
    });

    it.each([
      [
        ['team', '--increase', '5', '--amount', '5'],
        "Can't use --amount with --increase.",
      ],
      [
        ['team', '--increase', '5', '--limit', '5'],
        "Can't use --limit with --increase.",
      ],
      [
        ['team', '--increase', '0'],
        'The --increase option must be at least 1.',
      ],
      [
        ['team', '--increase', '-5'],
        'The --increase option must be at least 1.',
      ],
      [
        ['team', '--increase', 'abc'],
        'The --increase option must be at least 1.',
      ],
      [
        ['team', '--increase', 'Infinity'],
        'The --increase option must be at least 1.',
      ],
      [
        ['user', '--default', '--increase', '5'],
        "Can't use --increase with --default. Use --amount.",
      ],
      [
        ['api-key', 'my-key', '--increase', '5'],
        "Can't use --increase with an api-key budget. Use --amount.",
      ],
    ])('rejects %j before any request', async (args, message) => {
      const team = useTeam();
      useUser();
      const getBody = useSetBudget();
      client.config.currentTeam = team.id;
      client.setArgv('ai-gateway', 'budgets', 'set', ...args);

      const exitCodePromise = aiGateway(client);

      await expect(client.stderr).toOutput(message);
      expect(await exitCodePromise).toBe(2);
      expect(getBody()).toBeUndefined();
    });

    it('sends --refresh-period with the increase and redacts the amount', async () => {
      const team = useTeam();
      useUser();
      const getBody = useSetBudget({ ...teamBudget, refreshPeriod: 'weekly' });
      client.config.currentTeam = team.id;
      client.setArgv(
        'ai-gateway',
        'budgets',
        'set',
        'team',
        '--increase',
        '500',
        '--refresh-period',
        'weekly'
      );

      expect(await aiGateway(client)).toBe(0);
      expect(getBody()).toEqual({
        scopeType: 'team',
        increaseBy: 500,
        refreshPeriod: 'weekly',
      });
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:budgets', value: 'budgets' },
        { key: 'subcommand:set', value: 'set' },
        { key: 'argument:scope', value: 'team' },
        { key: 'option:increase', value: '[REDACTED]' },
        { key: 'option:refresh-period', value: 'weekly' },
      ]);
    });

    it('prints the bare budget with --json', async () => {
      const team = useTeam();
      useUser();
      useSetBudget({ ...teamBudget, limitAmount: 1000 });
      client.config.currentTeam = team.id;
      client.setArgv(
        'ai-gateway',
        'budgets',
        'set',
        'team',
        '--increase',
        '500',
        '--json'
      );

      expect(await aiGateway(client)).toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
        ...teamBudget,
        limitAmount: 1000,
      });
    });

    describe('with the real client retries', () => {
      // The mock client turns retries off unless a request sets them.
      beforeEach(() => {
        vi.spyOn(client, 'fetch').mockImplementation(
          (url: string, opts?: FetchOptions) =>
            Client.prototype.fetch.call(client, url, opts)
        );
      });
      afterEach(() => {
        vi.restoreAllMocks();
      });

      it("doesn't retry, and says the outcome is unknown", async () => {
        const team = useTeam();
        useUser();
        let puts = 0;
        client.scenario.put('/ai-gateway/budgets', (_req, res) => {
          puts++;
          res.statusCode = 502;
          res.json({ error: { code: 'bad_gateway', message: 'Bad gateway' } });
        });
        client.config.currentTeam = team.id;
        client.setArgv(
          'ai-gateway',
          'budgets',
          'set',
          'team',
          '--increase',
          '500',
          '--scope',
          'acme'
        );

        const exitCodePromise = aiGateway(client);

        await expect(client.stderr).toOutput(
          "Can't confirm whether the budget increase was applied."
        );
        await expect(client.stderr).toOutput(
          'ai-gateway budgets inspect team --scope acme'
        );
        expect(await exitCodePromise).toBe(1);
        expect(puts).toBe(1);
      });

      it('resends once after a SAML rejection', async () => {
        const team = useTeam();
        useUser();
        let puts = 0;
        client.scenario.put('/ai-gateway/budgets', (_req, res) => {
          puts++;
          if (puts === 1) {
            res.statusCode = 403;
            res.json({
              error: { code: 'forbidden', message: 'SAML', saml: true },
            });
            return;
          }
          res.json({ ...teamBudget, limitAmount: 1000 });
        });
        client.config.currentTeam = team.id;
        client.setArgv(
          'ai-gateway',
          'budgets',
          'set',
          'team',
          '--increase',
          '500'
        );

        expect(await aiGateway(client)).toBe(0);
        expect(puts).toBe(2);
      });
    });

    describe('recovery hints for a member picked by email', () => {
      function failWith(status: number, code: string) {
        client.scenario.put('/ai-gateway/budgets', (_req, res) => {
          res.statusCode = status;
          res.json({ error: { code, message: 'Nope' } });
        });
      }

      it.each([
        [502, 'bad_gateway', 'ai-gateway budgets inspect user usr_member'],
        [
          400,
          'no_budget_to_increase',
          'ai-gateway budgets set user usr_member --amount <USD>',
        ],
        [
          400,
          'justification_required',
          'ai-gateway budgets set user usr_member --increase 500 --message <TEXT>',
        ],
      ])('uses the user id, not the email (%i %s)', async (status, code, hint) => {
        const team = useTeam();
        useUser();
        useTeamMembers(team.id);
        failWith(status, code);
        client.config.currentTeam = team.id;
        client.setArgv(
          'ai-gateway',
          'budgets',
          'set',
          'user',
          teamMember.email,
          '--increase',
          '500'
        );

        const exitCodePromise = aiGateway(client);

        await expect(client.stderr).toOutput(hint);
        await exitCodePromise;
        expect(client.stderr.getFullOutput()).not.toContain(teamMember.email);
      });
    });

    it('suggests --amount when there is nothing to increase', async () => {
      const team = useTeam();
      useUser();
      client.scenario.put('/ai-gateway/budgets', (_req, res) => {
        res.statusCode = 400;
        res.json({
          error: {
            code: 'no_budget_to_increase',
            message: 'There is no budget or default budget to increase.',
          },
        });
      });
      client.config.currentTeam = team.id;
      client.setArgv(
        'ai-gateway',
        'budgets',
        'set',
        'team',
        '--increase',
        '500',
        '--message',
        'Launch'
      );

      const exitCodePromise = aiGateway(client);

      await expect(client.stderr).toOutput(
        "There's no budget or default budget to increase."
      );
      await expect(client.stderr).toOutput(
        'ai-gateway budgets set team --amount <USD> --message Launch'
      );
      expect(await exitCodePromise).toBe(1);
    });
  });

  it('errors when the user identifier cannot be resolved', async () => {
    const team = useTeam();
    useUser();
    useTeamMembers(team.id, []);
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'budgets',
      'set',
      'user',
      'nobody@example.com',
      '--limit',
      '100'
    );

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('Team member not found');
    expect(await exitCodePromise).toBe(1);
  });

  it('does not set a budget for a partial email match', async () => {
    const team = useTeam();
    useUser();
    useTeamMembers(team.id, [
      { ...teamMember, email: 'joann@example.com', username: 'joann' },
    ]);
    const getBody = useSetBudget();
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'budgets',
      'set',
      'user',
      'ann@example.com',
      '--limit',
      '100'
    );

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('Team member not found');
    expect(await exitCodePromise).toBe(1);
    expect(getBody()).toBeUndefined();
  });

  it('requires a user identifier', async () => {
    client.setArgv('ai-gateway', 'budgets', 'set', 'user', '--limit', '100');

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('user scope requires');
    expect(await exitCodePromise).toBe(2);
  });

  it('rejects a name on the team scope', async () => {
    client.setArgv(
      'ai-gateway',
      'budgets',
      'set',
      'team',
      'oops',
      '--limit',
      '100'
    );

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('team scope does not take a name');
    expect(await exitCodePromise).toBe(2);
  });

  it('requires a project name', async () => {
    client.setArgv('ai-gateway', 'budgets', 'set', 'project', '--limit', '100');

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('project scope requires');
    expect(await exitCodePromise).toBe(2);
  });

  describe('--default', () => {
    it('points at --message when the default change needs a reason', async () => {
      const team = useTeam();
      useUser();
      useListDefaults([]);
      client.scenario.put('/ai-gateway/budgets/defaults', (_req, res) => {
        res.statusCode = 400;
        res.json({
          error: {
            code: 'justification_required',
            message: 'A reason (justification) is required.',
          },
        });
      });
      client.config.currentTeam = team.id;
      client.setArgv(
        'ai-gateway',
        'budgets',
        'set',
        'user',
        '--default',
        '--limit',
        '50'
      );

      const exitCodePromise = aiGateway(client);

      await expect(client.stderr).toOutput(
        "Can't set this budget without a reason."
      );
      await expect(client.stderr).toOutput(
        '--default --limit 50 --message <TEXT>'
      );
      expect(await exitCodePromise).toBe(2);
    });

    it('sets the per-user default budget', async () => {
      const team = useTeam();
      useUser();
      useListDefaults([]);
      const getBody = useUpsertDefault(userDefaultRow);
      client.config.currentTeam = team.id;
      client.setArgv(
        'ai-gateway',
        'budgets',
        'set',
        'user',
        '--default',
        '--limit',
        '50',
        '--refresh-period',
        'monthly'
      );

      const exitCodePromise = aiGateway(client);

      await expect(client.stderr).toOutput('Set default');
      await expect(client.stderr).toOutput('every team member');
      expect(await exitCodePromise).toBe(0);
      expect(getBody()).toMatchObject({
        scopeType: 'user',
        limitAmount: 50,
        refreshPeriod: 'monthly',
      });
    });

    it('omits refreshPeriod when not passed (the server preserves the cadence)', async () => {
      const team = useTeam();
      useUser();
      const getBody = useUpsertDefault(userDefaultRow);
      client.config.currentTeam = team.id;
      client.setArgv(
        'ai-gateway',
        'budgets',
        'set',
        'user',
        '--default',
        '--limit',
        '75'
      );

      const exitCode = await aiGateway(client);

      expect(exitCode).toBe(0);
      expect(getBody()).toMatchObject({
        scopeType: 'user',
        limitAmount: 75,
      });
      expect(getBody()).not.toHaveProperty('refreshPeriod');
    });

    it('sets the per-api-key default budget', async () => {
      const team = useTeam();
      useUser();
      useListDefaults([]);
      const getBody = useUpsertDefault({
        ...userDefaultRow,
        scopeType: 'api-key',
      });
      client.config.currentTeam = team.id;
      client.setArgv(
        'ai-gateway',
        'budgets',
        'set',
        'api-key',
        '--default',
        '--limit',
        '25'
      );

      const exitCode = await aiGateway(client);

      expect(exitCode).toBe(0);
      expect(getBody()).toMatchObject({
        scopeType: 'api-key',
        limitAmount: 25,
      });
    });

    it('rejects --default on the team scope', async () => {
      client.setArgv(
        'ai-gateway',
        'budgets',
        'set',
        'team',
        '--default',
        '--limit',
        '100'
      );

      const exitCodePromise = aiGateway(client);

      await expect(client.stderr).toOutput(
        'team scope does not support --default'
      );
      expect(await exitCodePromise).toBe(2);
    });

    it('rejects --default together with a name', async () => {
      client.setArgv(
        'ai-gateway',
        'budgets',
        'set',
        'user',
        teamMember.email,
        '--default',
        '--limit',
        '50'
      );

      const exitCodePromise = aiGateway(client);

      await expect(client.stderr).toOutput('either a name or --default');
      expect(await exitCodePromise).toBe(2);
    });

    it('points a bare named scope at --default', async () => {
      client.setArgv('ai-gateway', 'budgets', 'set', 'user', '--limit', '50');

      const exitCodePromise = aiGateway(client);

      await expect(client.stderr).toOutput('Pass --default');
      expect(await exitCodePromise).toBe(2);
    });
  });
});

describe('ai-gateway budgets set --message', () => {
  it('sends a normalized reason with the budget and prints it', async () => {
    const team = useTeam();
    useUser();
    const getBody = useSetBudget();
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'budgets',
      'set',
      'team',
      '--amount',
      '500',
      '--message',
      '  Launch\n eval run  '
    );

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('Launch eval run');
    expect(await exitCodePromise).toBe(0);
    expect(getBody()).toMatchObject({
      scopeType: 'team',
      limitAmount: 500,
      justification: 'Launch eval run',
    });
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:budgets', value: 'budgets' },
      { key: 'subcommand:set', value: 'set' },
      { key: 'argument:scope', value: 'team' },
      { key: 'option:amount', value: '[REDACTED]' },
      { key: 'option:message', value: '[REDACTED]' },
    ]);
  });

  it('omits the reason when --message is not passed', async () => {
    const team = useTeam();
    useUser();
    const getBody = useSetBudget();
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'budgets', 'set', 'team', '--amount', '500');

    expect(await aiGateway(client)).toBe(0);
    expect(getBody()).not.toHaveProperty('justification');
    expect(client.stderr.getFullOutput()).not.toContain('Reason');
  });

  it('accepts 500 characters counted as code points', async () => {
    const team = useTeam();
    useUser();
    const getBody = useSetBudget();
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'budgets',
      'set',
      'team',
      '--amount',
      '500',
      '--message',
      '🚀'.repeat(500)
    );

    expect(await aiGateway(client)).toBe(0);
    expect(getBody()).toMatchObject({ justification: '🚀'.repeat(500) });
  });

  it('sends the reason on an api-key budget', async () => {
    const team = useTeam();
    useUser();
    useGetApiKey();
    const getBody = useUpdateApiKeyQuota();
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'budgets',
      'set',
      'api-key',
      apiKey.id,
      '--amount',
      '50',
      '--message',
      'Load test'
    );

    expect(await aiGateway(client)).toBe(0);
    expect(getBody()).toMatchObject({ justification: 'Load test' });
  });

  it('sends the reason on a default budget', async () => {
    const team = useTeam();
    useUser();
    useListDefaults([]);
    const getBody = useUpsertDefault(userDefaultRow);
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'budgets',
      'set',
      'user',
      '--default',
      '--amount',
      '50',
      '--message',
      'Raising for Q4'
    );

    expect(await aiGateway(client)).toBe(0);
    expect(getBody()).toMatchObject({ justification: 'Raising for Q4' });
  });

  it.each([
    ['blank', '   ', '--message must be 1 to 500 characters.'],
    ['too long', 'x'.repeat(501), '--message must be 1 to 500 characters.'],
    [
      'control character',
      'ok\u0000',
      "--message can't contain control characters or bidirectional formatting characters.",
    ],
    [
      'bidi controls',
      '$50\u202Eto $5000',
      "--message can't contain control characters or bidirectional formatting characters.",
    ],
  ])('rejects a %s message before any request', async (_case, message, error) => {
    const team = useTeam();
    useUser();
    const getBody = useSetBudget();
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'budgets',
      'set',
      'team',
      '--amount',
      '500',
      '--message',
      message
    );

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput(error);
    expect(await exitCodePromise).toBe(2);
    expect(getBody()).toBeUndefined();
  });
});

describe('ai-gateway budgets set --amount', () => {
  async function run(...args: string[]) {
    client.reset();
    const team = useTeam();
    useUser();
    const getBody = useSetBudget();
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'budgets', 'set', 'team', ...args);
    const exitCode = await aiGateway(client);
    return {
      exitCode,
      body: getBody(),
      stdout: client.stdout.getFullOutput(),
      stderr: client.stderr.getFullOutput(),
    };
  }

  it('still accepts --limit, with one warning that names --amount', async () => {
    const now = await run('--amount', '500');
    const before = await run('--limit', '500');

    expect(now.exitCode).toBe(0);
    expect(now.body).toMatchObject({ limitAmount: 500 });
    expect(now.stderr).not.toContain('deprecated');
    expect(before.exitCode).toBe(now.exitCode);
    expect(before.body).toEqual(now.body);
    expect(before.stdout).toBe(now.stdout);
    expect(before.stderr.match(/deprecated/g)).toHaveLength(1);
    expect(before.stderr).toContain('! --limit is deprecated. Use --amount.\n');

    const nowJson = await run('--amount', '500', '--json');
    const beforeJson = await run('--limit', '500', '--json');
    expectDeprecationInJson(
      beforeJson.stdout,
      nowJson.stdout,
      '--limit is deprecated. Use --amount.'
    );
    expect(beforeJson.stderr).not.toContain('deprecated');
  });

  it('requires an amount', async () => {
    const result = await run();

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('Missing --amount or --increase.');
  });

  it.each([
    [['user', '--default'], 'Missing --amount.\n'],
    [['api-key', 'my-key'], 'Missing --amount.\n'],
  ])('asks only for --amount where --increase does not apply (%j)', async (args, message) => {
    const team = useTeam();
    useUser();
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'budgets', 'set', ...args);

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput(message);
    expect(await exitCodePromise).toBe(2);
  });

  it('rejects an amount below 1', async () => {
    const result = await run('--amount', '0');

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('The --amount option must be at least 1.');
    expect(result.body).toBeUndefined();
  });

  it('rejects --amount with --limit before any request', async () => {
    const result = await run('--amount', '500', '--limit', '500');

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("Can't use --amount with --limit.");
    expect(result.body).toBeUndefined();
  });
});
