import { beforeEach, describe, it, expect } from 'vitest';
import { client } from '../../../mocks/client';
import alias from '../../../../src/commands/alias';
import { useUser } from '../../../mocks/user';

describe('alias rm', () => {
  describe('--help', () => {
    it('tracks telemetry', async () => {
      const command = 'alias';
      const subcommand = 'rm';

      client.setArgv(command, subcommand, '--help');
      const exitCodePromise = alias(client);
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: `${command}:${subcommand}`,
        },
      ]);
    });
  });

  describe('no argument', () => {
    it.todo('errors');
  });

  describe('[ALIAS]', () => {
    it('tracks argument', async () => {
      useUser();
      client.scenario.get(`/now/aliases/:aliasOrId`, (request, response) => {
        response.json({});
      });
      client.scenario.delete(`/now/aliases/:id`, (request, response) => {
        response.json({});
      });
      client.setArgv('alias', 'rm', 'custom', '--yes');
      const exitCode = await alias(client);
      expect(exitCode, 'exit code for "alias"').toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:rm',
          value: 'rm',
        },
        {
          key: 'flag:yes',
          value: 'TRUE',
        },
        {
          key: 'argument:alias',
          value: '[REDACTED]',
        },
        { key: 'approval', value: 'destructive:yes' },
      ]);
    });

    describe('invalid alias', () => {
      it.todo('errors');
    });

    describe('the alias cannot be found', () => {
      it.todo('errors');
    });
  });

  describe('approval', () => {
    let deleted: string[];

    beforeEach(() => {
      useUser();
      deleted = [];
      client.scenario.get('/now/aliases/:aliasOrId', (_req, res) => {
        res.json({
          uid: 'al_1',
          alias: 'my-api.vercel.app',
          createdAt: Date.now(),
          deployment: { id: 'dpl_1', url: 'my-api-abc123.vercel.app' },
        });
      });
      client.scenario.delete('/now/aliases/:id', (req, res) => {
        deleted.push(req.params.id);
        res.json({});
      });
    });

    it('shows a person what it removes and asks y/N', async () => {
      client.setArgv('alias', 'rm', 'my-api.vercel.app');
      const exitCode = alias(client);

      await expect(client.stderr).toOutput('Remove alias my-api.vercel.app?');
      expect(client.stderr.getFullOutput()).toContain(
        'Removes the alias https://my-api.vercel.app from deployment my-api-abc123.vercel.app.'
      );
      client.stdin.write('y\n');

      expect(await exitCode).toEqual(0);
      expect(deleted).toEqual(['al_1']);
    });

    it('removes nothing and exits 0 when a person answers no', async () => {
      client.setArgv('alias', 'rm', 'my-api.vercel.app');
      const exitCode = alias(client);

      await expect(client.stderr).toOutput('Remove alias my-api.vercel.app?');
      client.stdin.write('n\n');

      expect(await exitCode).toEqual(0);
      expect(deleted).toEqual([]);
    });

    it('keeps --yes working for scripts, with a deprecation warning', async () => {
      client.stdin.isTTY = false;
      client.setArgv('alias', 'rm', 'my-api.vercel.app', '--yes');

      expect(await alias(client)).toEqual(0);
      expect(deleted).toEqual(['al_1']);
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name my-api.vercel.app.'
      );
    });

    it.each([
      ['y', 0, ['al_1']],
      ['n', 0, []],
    ])('keeps reading a piped %s', async (answer, code, removed) => {
      client.stdin.isTTY = false;
      client.setArgv('alias', 'rm', 'my-api.vercel.app');
      const exitCode = alias(client);

      await expect(client.stderr).toOutput(
        'Remove alias my-api.vercel.app? (y/N)'
      );
      client.stdin.write(`${answer}\n`);

      expect(await exitCode).toEqual(code);
      expect(deleted).toEqual(removed);
    });

    it.each([
      [[]],
      [['--yes']],
    ])('stops an agent passing %j, naming the command to run', async flags => {
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('alias', 'rm', 'my-api.vercel.app', ...flags);

      expect(await alias(client)).toEqual(2);
      expect(deleted).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'remove',
          noun: 'alias',
          target: 'my-api.vercel.app',
          effects: [
            'Removes the alias https://my-api.vercel.app from deployment my-api-abc123.vercel.app.',
          ],
        },
        next: [
          {
            command:
              'vercel alias rm my-api.vercel.app --confirm-name my-api.vercel.app',
          },
        ],
      });
    });

    it('removes the alias for an agent with --confirm-name', async () => {
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv(
        'alias',
        'rm',
        'my-api.vercel.app',
        '--confirm-name',
        'my-api.vercel.app'
      );

      expect(await alias(client)).toEqual(0);
      expect(deleted).toEqual(['al_1']);
    });

    it('names the hostname, not the ID the alias was given by', async () => {
      client.setArgv('alias', 'rm', 'al_1', '--confirm-name', 'al_1');

      expect(await alias(client)).toEqual(2);
      expect(deleted).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain(
        'Can\'t remove alias my-api.vercel.app. --confirm-name is "al_1", not the alias name "my-api.vercel.app". Nothing was changed.'
      );
    });
  });
});
