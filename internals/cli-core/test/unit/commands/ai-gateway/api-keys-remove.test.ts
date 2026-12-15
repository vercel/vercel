import { beforeEach, describe, expect, it } from 'vitest';
import { client } from '../../../mocks/client';
import aiGateway from '../../../../src/commands/ai-gateway';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';

function useGetApiKey(id = 'key_1', name = 'prod-key') {
  client.scenario.get(`/v1/api-keys/${id}`, (_req, res) => {
    res.json({ apiKey: { id, name, purpose: 'ai-gateway' } });
  });
}

function useGetNotFound(id = 'missing') {
  client.scenario.get(`/v1/api-keys/${id}`, (_req, res) => {
    res
      .status(404)
      .json({ error: { code: 'not_found', message: 'API key not found.' } });
  });
}

function useDeleteApiKey(id = 'key_1') {
  const deleted: string[] = [];
  client.scenario.delete(`/v1/api-keys/${id}`, (_req, res) => {
    deleted.push(id);
    res.status(204).end();
  });
  return deleted;
}

function useDeleteNotFound(id = 'missing') {
  client.scenario.delete(`/v1/api-keys/${id}`, (_req, res) => {
    res
      .status(404)
      .json({ error: { code: 'not_found', message: 'API key not found.' } });
  });
}

describe('ai-gateway api-keys revoke', () => {
  describe('--help', () => {
    it('returns exit code 0', async () => {
      client.setArgv('ai-gateway', 'api-keys', 'revoke', '--help');
      const exitCode = await aiGateway(client);
      expect(exitCode).toBe(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:api-keys', value: 'api-keys' },
        { key: 'flag:help', value: 'ai-gateway api-keys:revoke' },
      ]);
    });
  });

  it('revokes a key with --confirm-name', async () => {
    const team = useTeam();
    useUser();
    useGetApiKey();
    useDeleteApiKey();
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'api-keys',
      'revoke',
      'key_1',
      '--confirm-name',
      'key_1'
    );

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('revoked');
    expect(await exitCodePromise).toBe(0);
  });

  it.each([
    'remove',
    'rm',
    'delete',
  ])('warns that %s is deprecated', async name => {
    const team = useTeam();
    useUser();
    useGetApiKey();
    useDeleteApiKey();
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'api-keys',
      name,
      'key_1',
      '--confirm-name',
      'key_1'
    );

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput(
      `\`vercel ai-gateway api-keys ${name}\` is deprecated. Use \`vercel ai-gateway api-keys revoke\`.`
    );
    await expect(client.stderr).toOutput('revoked');
    expect(await exitCodePromise).toBe(0);
  });

  it('outputs JSON with --format json', async () => {
    const team = useTeam();
    useUser();
    useGetApiKey();
    useDeleteApiKey();
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'api-keys',
      'revoke',
      'key_1',
      '--confirm-name',
      'key_1',
      '--format',
      'json'
    );

    const exitCodePromise = aiGateway(client);

    await expect(client.stdout).toOutput('"removed": true');
    expect(await exitCodePromise).toBe(0);
  });

  it('requires an id', async () => {
    useUser();
    client.setArgv('ai-gateway', 'api-keys', 'revoke');
    const exitCodePromise = aiGateway(client);
    await expect(client.stderr).toOutput('expects an API key id');
    expect(await exitCodePromise).toBe(2);
  });

  it('fails without a terminal and without approval, with exit 1 as before', async () => {
    const team = useTeam();
    useUser();
    useGetApiKey();
    const deleted = useDeleteApiKey();
    client.config.currentTeam = team.id;
    client.stdin.isTTY = false;
    client.setArgv('ai-gateway', 'api-keys', 'revoke', 'key_1');

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput(
      'vercel ai-gateway api-keys revoke key_1 --confirm-name key_1'
    );
    expect(await exitCodePromise).toBe(1);
    expect(deleted).toEqual([]);
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('reports a key that does not exist before asking for approval', async () => {
    const team = useTeam();
    useUser();
    useGetNotFound();
    useDeleteNotFound();
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'api-keys', 'revoke', 'missing');

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('API key "missing" not found');
    expect(await exitCodePromise).toBe(1);
    expect(client.stderr.getFullOutput()).not.toContain('Revoke API key');
  });

  it('revokes after interactive confirmation', async () => {
    const team = useTeam();
    useUser();
    useGetApiKey();
    useDeleteApiKey();
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'api-keys', 'revoke', 'key_1');

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('Revoke API key key_1?');
    client.stdin.write('y\n');

    await expect(client.stderr).toOutput('revoked');
    expect(await exitCodePromise).toBe(0);
  });

  it('cancels when confirmation is declined', async () => {
    const team = useTeam();
    useUser();
    useGetApiKey();
    const deleted = useDeleteApiKey();
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'api-keys', 'revoke', 'key_1');

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('Revoke API key key_1?');
    client.stdin.write('n\n');

    await expect(client.stderr).toOutput('Canceled');
    expect(await exitCodePromise).toBe(0);
    expect(deleted).toEqual([]);
  });

  describe('approval', () => {
    let deleted: string[];

    beforeEach(() => {
      const team = useTeam();
      useUser();
      useGetApiKey();
      deleted = useDeleteApiKey();
      client.config.currentTeam = team.id;
    });

    const effects = [
      'Revokes API key prod-key.',
      'Requests that use it stop authenticating with AI Gateway.',
      'This cannot be undone.',
    ];

    it('shows a person the key before asking', async () => {
      client.setArgv('ai-gateway', 'api-keys', 'revoke', 'key_1');
      const exitCode = aiGateway(client);

      await expect(client.stderr).toOutput('Revoke API key key_1?');
      expect(client.stderr.getFullOutput()).toContain(effects[0]);
      client.stdin.write('n\n');

      expect(await exitCode).toBe(0);
      expect(deleted).toEqual([]);
    });

    it('keeps --yes working for scripts, with a deprecation warning', async () => {
      client.stdin.isTTY = false;
      client.setArgv('ai-gateway', 'api-keys', 'revoke', 'key_1', '--yes');

      expect(await aiGateway(client)).toBe(0);
      expect(deleted).toEqual(['key_1']);
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name key_1.'
      );
    });

    it('puts the --yes deprecation in the JSON result', async () => {
      client.setArgv(
        'ai-gateway',
        'api-keys',
        'revoke',
        'key_1',
        '--yes',
        '--json'
      );

      expect(await aiGateway(client)).toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        id: 'key_1',
        removed: true,
        warnings: [
          {
            reason: 'deprecated',
            message:
              '--yes is deprecated for this command. Use --confirm-name key_1.',
          },
        ],
      });
    });

    it.each([
      [[]],
      [['--yes']],
    ])('stops an agent passing %j, naming the command to run', async flags => {
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('ai-gateway', 'api-keys', 'revoke', 'key_1', ...flags);

      expect(await aiGateway(client)).toBe(2);
      expect(deleted).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'revoke',
          noun: 'API key',
          target: 'key_1',
          effects,
        },
        next: [
          {
            command:
              'vercel ai-gateway api-keys revoke key_1 --confirm-name key_1',
          },
        ],
      });
    });

    it('revokes the key for an agent with --confirm-name', async () => {
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv(
        'ai-gateway',
        'api-keys',
        'revoke',
        'key_1',
        '--confirm-name',
        'key_1'
      );

      expect(await aiGateway(client)).toBe(0);
      expect(deleted).toEqual(['key_1']);
    });

    it('revokes nothing when --confirm-name names another key', async () => {
      client.setArgv(
        'ai-gateway',
        'api-keys',
        'revoke',
        'key_1',
        '--confirm-name',
        'key_2'
      );

      expect(await aiGateway(client)).toBe(2);
      expect(deleted).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain(
        '--confirm-name is "key_2", not the API key ID "key_1". Nothing was changed.'
      );
    });

    it('tracks the approval and redacts --confirm-name', async () => {
      client.setArgv(
        'ai-gateway',
        'api-keys',
        'revoke',
        'key_1',
        '--confirm-name',
        'key_1'
      );

      expect(await aiGateway(client)).toBe(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:api-keys', value: 'api-keys' },
        { key: 'subcommand:revoke', value: 'revoke' },
        { key: 'argument:id', value: '[REDACTED]' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });
  });
});
