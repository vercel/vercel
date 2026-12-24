import { beforeEach, describe, expect, it } from 'vitest';
import { client } from '../../../mocks/client';
import aiGateway from '../../../../src/commands/ai-gateway';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';

function useDeleteRule() {
  let query: unknown;
  client.scenario.delete('/ai-gateway/rules', (req, res) => {
    query = req.query;
    res.status(204).end();
  });
  return () => query;
}

function useDeleteNotFound() {
  client.scenario.delete('/ai-gateway/rules', (_req, res) => {
    res
      .status(404)
      .json({ error: { code: 'not_found', message: 'Rule not found.' } });
  });
}

describe('ai-gateway rules remove', () => {
  describe('--help', () => {
    it('returns exit code 2', async () => {
      client.setArgv('ai-gateway', 'rules', 'remove', '--help');
      const exitCode = await aiGateway(client);
      expect(exitCode).toBe(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:rules', value: 'rules' },
        { key: 'flag:help', value: 'ai-gateway rules:remove' },
      ]);
    });
  });

  it('removes a rule with --confirm-name', async () => {
    const team = useTeam();
    useUser();
    const getQuery = useDeleteRule();
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'rules',
      'rm',
      'rule_1',
      '--confirm-name',
      'rule_1'
    );

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('removed');
    expect(await exitCodePromise).toBe(0);
    expect(getQuery()).toMatchObject({ ruleId: 'rule_1' });
  });

  it('removes a rule via the deprecated delete alias', async () => {
    const team = useTeam();
    useUser();
    const getQuery = useDeleteRule();
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'rules',
      'delete',
      'rule_1',
      '--confirm-name',
      'rule_1'
    );

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput(
      '`vercel ai-gateway rules delete` is deprecated. Use `vercel ai-gateway rules remove`.'
    );
    await expect(client.stderr).toOutput('removed');
    expect(await exitCodePromise).toBe(0);
    expect(getQuery()).toMatchObject({ ruleId: 'rule_1' });
  });

  it('outputs JSON with --format json', async () => {
    const team = useTeam();
    useUser();
    useDeleteRule();
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'rules',
      'rm',
      'rule_1',
      '--confirm-name',
      'rule_1',
      '--format',
      'json'
    );

    const exitCodePromise = aiGateway(client);

    await expect(client.stdout).toOutput('"removed": true');
    expect(await exitCodePromise).toBe(0);
  });

  it('requires a rule id', async () => {
    useUser();
    client.setArgv('ai-gateway', 'rules', 'rm');
    const exitCodePromise = aiGateway(client);
    await expect(client.stderr).toOutput('expects a rule id');
    expect(await exitCodePromise).toBe(2);
  });

  it('fails without a terminal and without approval, with exit 1 as before', async () => {
    const team = useTeam();
    useUser();
    const getQuery = useDeleteRule();
    client.config.currentTeam = team.id;
    client.stdin.isTTY = false;
    client.setArgv('ai-gateway', 'rules', 'rm', 'rule_1');

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput(
      'vercel ai-gateway rules rm rule_1 --confirm-name rule_1'
    );
    expect(await exitCodePromise).toBe(1);
    expect(getQuery()).toBeUndefined();
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('reports a 404 as not found', async () => {
    const team = useTeam();
    useUser();
    useDeleteNotFound();
    client.config.currentTeam = team.id;
    client.setArgv(
      'ai-gateway',
      'rules',
      'rm',
      'missing',
      '--confirm-name',
      'missing'
    );

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('Routing rule "missing" not found');
    expect(await exitCodePromise).toBe(1);
  });

  it('removes after interactive confirmation', async () => {
    const team = useTeam();
    useUser();
    useDeleteRule();
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'rules', 'rm', 'rule_1');

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('Remove routing rule rule_1?');
    client.stdin.write('y\n');

    await expect(client.stderr).toOutput('removed');
    expect(await exitCodePromise).toBe(0);
  });

  it('cancels when confirmation is declined', async () => {
    const team = useTeam();
    useUser();
    const getQuery = useDeleteRule();
    client.config.currentTeam = team.id;
    client.setArgv('ai-gateway', 'rules', 'rm', 'rule_1');

    const exitCodePromise = aiGateway(client);

    await expect(client.stderr).toOutput('Remove routing rule rule_1?');
    client.stdin.write('n\n');

    await expect(client.stderr).toOutput('Canceled');
    expect(await exitCodePromise).toBe(0);
    expect(getQuery()).toBeUndefined();
  });

  describe('approval', () => {
    let getQuery: () => unknown;

    beforeEach(() => {
      const team = useTeam();
      useUser();
      getQuery = useDeleteRule();
      client.config.currentTeam = team.id;
    });

    const effects = [
      'Removes routing rule rule_1.',
      'Requests it matched are no longer rewritten or denied.',
      'This cannot be undone.',
    ];

    it('keeps --yes working for scripts, with a deprecation warning', async () => {
      client.stdin.isTTY = false;
      client.setArgv('ai-gateway', 'rules', 'rm', 'rule_1', '--yes');

      expect(await aiGateway(client)).toBe(0);
      expect(getQuery()).toMatchObject({ ruleId: 'rule_1' });
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name rule_1.'
      );
    });

    it('puts the --yes deprecation in the JSON result', async () => {
      client.setArgv('ai-gateway', 'rules', 'rm', 'rule_1', '--yes', '--json');

      expect(await aiGateway(client)).toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        ruleId: 'rule_1',
        removed: true,
        warnings: [
          {
            reason: 'deprecated',
            message:
              '--yes is deprecated for this command. Use --confirm-name rule_1.',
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
      client.setArgv('ai-gateway', 'rules', 'rm', 'rule_1', ...flags);

      expect(await aiGateway(client)).toBe(2);
      expect(getQuery()).toBeUndefined();
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'remove',
          noun: 'routing rule',
          target: 'rule_1',
          effects,
        },
        next: [
          {
            command: 'vercel ai-gateway rules rm rule_1 --confirm-name rule_1',
          },
        ],
      });
    });

    it('removes the rule for an agent with --confirm-name', async () => {
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv(
        'ai-gateway',
        'rules',
        'rm',
        'rule_1',
        '--confirm-name',
        'rule_1'
      );

      expect(await aiGateway(client)).toBe(0);
      expect(getQuery()).toMatchObject({ ruleId: 'rule_1' });
    });

    it('removes nothing when --confirm-name names another rule', async () => {
      client.setArgv(
        'ai-gateway',
        'rules',
        'rm',
        'rule_1',
        '--confirm-name',
        'rule_2'
      );

      expect(await aiGateway(client)).toBe(2);
      expect(getQuery()).toBeUndefined();
      expect(client.stderr.getFullOutput()).toContain(
        '--confirm-name is "rule_2", not the routing rule ID "rule_1". Nothing was changed.'
      );
    });

    it('tracks the approval and redacts --confirm-name', async () => {
      client.setArgv(
        'ai-gateway',
        'rules',
        'rm',
        'rule_1',
        '--confirm-name',
        'rule_1'
      );

      expect(await aiGateway(client)).toBe(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:rules', value: 'rules' },
        { key: 'subcommand:remove', value: 'rm' },
        { key: 'argument:ruleId', value: '[REDACTED]' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });
  });
});
