import { describe, expect, it, vi } from 'vitest';

import { client } from '../../../mocks/client';
import domains from '../../../../src/commands/domains';
import { useUser } from '../../../mocks/user';
import { useTeams } from '../../../mocks/team';
import { useDomain } from '../../../mocks/domains';

describe('domains mv', () => {
  describe('--help', () => {
    it('tracks telemetry', async () => {
      const command = 'domains';
      const subcommand = 'move';

      client.setArgv(command, subcommand, '--help');
      const exitCodePromise = domains(client);
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: `${command}:${subcommand}`,
        },
      ]);
    });
  });

  describe('[name]', () => {
    describe('[destination]', () => {
      describe('--yes', () => {
        it('tracks telemetry data', async () => {
          useUser();
          useTeams('team2');
          client.setArgv('domains', 'move', 'example.com', 'team2', '--yes');
          client.scenario.get('/:version/domains/example.com', (req, res) => {
            res.json({});
          });
          client.scenario.patch('/v4/domains/example.com', (req, res) => {
            res.json({ domain: { name: 'example.com' } });
          });
          const exitCode = await domains(client);
          expect(exitCode, 'exit code for "domains"').toEqual(0);

          expect(client.telemetryEventStore).toHaveTelemetryEvents([
            {
              key: 'subcommand:move',
              value: 'move',
            },
            {
              key: 'flag:yes',
              value: 'TRUE',
            },
            {
              key: 'argument:domain',
              value: '[REDACTED]',
            },
            {
              key: 'argument:destination',
              value: '[REDACTED]',
            },
            { key: 'approval', value: 'destructive:yes' },
          ]);
        });
      });

      describe('northstar', () => {
        it('should prevent moving a domain to a user account', async () => {
          const { username } = useUser({ version: 'northstar' });
          useTeams();
          useDomain('northstar');
          client.setArgv('domains', 'move', 'example-northstar.com', username);
          const exitCodePromise = domains(client);
          await expect(client.stderr).toOutput(
            `Fetching domain example-northstar.com under ${username}
Error: You may not move your domain to your user account.`
          );
          const exitCode = await exitCodePromise;
          expect(exitCode, 'exit code for "domains"').toEqual(1);
        });
      });
    });
  });

  describe('approval', () => {
    const domain = 'example.com';

    /**
     * A domain to move, a team the user is a member of (`team2`), and the
     * aliases the domain has. Returns the move requests the CLI sent.
     */
    function setup({ aliases = 0 } = {}) {
      useUser();
      useTeams('team2');
      client.scenario.get(`/:version/domains/${domain}`, (_req, res) => {
        res.json({ domain: { name: domain } });
      });
      let aliasReads = 0;
      client.scenario.get('/v3/now/aliases', (_req, res) => {
        aliasReads++;
        res.json({
          aliases: Array.from({ length: aliases }, (_, i) => ({
            uid: `al_${i}`,
            alias: `www${i}.${domain}`,
          })),
          pagination: { count: aliases, next: null, prev: null },
        });
      });
      const moves: unknown[] = [];
      client.scenario.patch(`/v4/domains/${domain}`, (req, res) => {
        moves.push(req.body);
        res.json({ moved: true });
      });
      return { moves, aliasReads: () => aliasReads };
    }

    function asAgent() {
      client.isAgent = true;
      client.nonInteractive = true;
    }

    describe('people and scripts', () => {
      it('asks a person about a destination they are not a member of, then about aliases, as before', async () => {
        const { moves } = setup({ aliases: 2 });
        client.setArgv('domains', 'move', domain, 'other-team');
        const exitCode = domains(client);

        await expect(client.stderr).toOutput(
          `Are you sure you want to move "${domain}" to "other-team"? (y/N)`
        );
        expect(client.stderr.getFullOutput()).toContain(
          `You're not a member of "other-team".`
        );
        client.stdin.write('y\n');
        await expect(client.stderr).toOutput(
          `Are you sure you want to move "${domain}"? (y/N)`
        );
        expect(client.stderr.getFullOutput()).toContain('2 aliases');
        client.stdin.write('y\n');

        expect(await exitCode).toEqual(0);
        expect(moves).toEqual([{ op: 'move-out', destination: 'other-team' }]);
        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          { key: 'subcommand:move', value: 'move' },
          { key: 'argument:domain', value: '[REDACTED]' },
          { key: 'argument:destination', value: '[REDACTED]' },
          { key: 'approval', value: 'destructive:prompt' },
        ]);
      });

      it.each([
        ['the first', 'n\n', ''],
        ['the second', 'y\n', 'n\n'],
      ])('moves nothing when a person answers no to %s question, and exits 0', async (_which, first, second) => {
        const { moves } = setup({ aliases: 1 });
        client.setArgv('domains', 'move', domain, 'other-team');
        const exitCode = domains(client);

        await expect(client.stderr).toOutput('to "other-team"? (y/N)');
        client.stdin.write(first);
        if (second) {
          await expect(client.stderr).toOutput(
            `Are you sure you want to move "${domain}"? (y/N)`
          );
          client.stdin.write(second);
        }

        expect(await exitCode).toEqual(0);
        expect(moves).toEqual([]);
        expect(client.stderr.getFullOutput()).toContain('Canceled');
        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          { key: 'subcommand:move', value: 'move' },
          { key: 'argument:domain', value: '[REDACTED]' },
          { key: 'argument:destination', value: '[REDACTED]' },
          { key: 'approval', value: 'destructive:declined' },
        ]);
      });

      it('defaults both questions to no, as before', async () => {
        const confirm = vi
          .spyOn(client.input, 'confirm')
          .mockResolvedValue(true);
        setup({ aliases: 1 });
        client.setArgv('domains', 'move', domain, 'other-team');

        expect(await domains(client)).toEqual(0);
        expect(confirm.mock.calls).toEqual([
          [`Are you sure you want to move "${domain}" to "other-team"?`, false],
          [`Are you sure you want to move "${domain}"?`, false],
        ]);
        confirm.mockRestore();
      });

      it('moves to a team the person is in without asking when it has no aliases, as before', async () => {
        const confirm = vi.spyOn(client.input, 'confirm');
        const { moves } = setup();
        client.setArgv('domains', 'move', domain, 'team2');

        expect(await domains(client)).toEqual(0);
        expect(confirm).not.toHaveBeenCalled();
        expect(moves).toEqual([{ op: 'move-out', destination: 'team2' }]);
        confirm.mockRestore();
      });

      it('keeps reading a piped answer', async () => {
        const { moves } = setup({ aliases: 1 });
        client.stdin.isTTY = false;
        client.setArgv('domains', 'move', domain, 'team2');
        const exitCode = domains(client);

        await expect(client.stderr).toOutput(
          `Are you sure you want to move "${domain}"? (y/N)`
        );
        client.stdin.write('y\n');

        expect(await exitCode).toEqual(0);
        expect(moves).toEqual([{ op: 'move-out', destination: 'team2' }]);
      });

      it('keeps --yes working for scripts, with a deprecation warning and no alias lookup', async () => {
        const { moves, aliasReads } = setup({ aliases: 3 });
        client.stdin.isTTY = false;
        client.setArgv('domains', 'move', domain, 'other-team', '--yes');

        expect(await domains(client)).toEqual(0);
        expect(moves).toEqual([{ op: 'move-out', destination: 'other-team' }]);
        expect(aliasReads()).toEqual(0);
        expect(client.stderr.getFullOutput()).toContain(
          `--yes is deprecated for this command. Use --confirm-name ${domain}.`
        );
      });

      it('moves for a script that names the domain with --confirm-name', async () => {
        const { moves } = setup({ aliases: 1 });
        client.stdin.isTTY = false;
        client.setArgv(
          'domains',
          'move',
          domain,
          'other-team',
          '--confirm-name',
          domain
        );

        expect(await domains(client)).toEqual(0);
        expect(moves).toEqual([{ op: 'move-out', destination: 'other-team' }]);
        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          { key: 'subcommand:move', value: 'move' },
          { key: 'option:confirm-name', value: '[REDACTED]' },
          { key: 'argument:domain', value: '[REDACTED]' },
          { key: 'argument:destination', value: '[REDACTED]' },
          { key: 'approval', value: 'destructive:approved' },
        ]);
      });

      it('moves nothing when --confirm-name names another domain', async () => {
        const { moves } = setup();
        client.setArgv(
          'domains',
          'move',
          domain,
          'team2',
          '--confirm-name',
          'other.com'
        );

        expect(await domains(client)).toEqual(2);
        expect(moves).toEqual([]);
        expect(client.stderr.getFullOutput()).toContain(
          `--confirm-name is "other.com", not the domain name "${domain}". Nothing was changed.`
        );
      });
    });

    describe('agents', () => {
      it.each([
        [[] as string[]],
        [['--yes']],
      ])('stops an agent passing %j, with what the move does and the command to run', async flags => {
        const { moves } = setup({ aliases: 2 });
        asAgent();
        client.setArgv('domains', 'move', domain, 'other-team', ...flags);

        expect(await domains(client)).toEqual(2);
        expect(moves).toEqual([]);
        const payload = JSON.parse(client.stdout.getFullOutput());
        expect(payload).toMatchObject({
          status: 'action_required',
          reason: 'confirmation_required',
          userActionRequired: true,
          data: {
            consequence: 'destructive',
            noun: 'domain',
            target: domain,
            effects: [
              expect.stringMatching(
                new RegExp(
                  `^Moves the domain ${domain} from .+ to other-team\\.$`
                )
              ),
              `You're not a member of other-team, so it has 24 hours to accept the move request before it expires.`,
              'Removes its 2 aliases.',
            ],
          },
          next: [
            {
              command: `vercel domains move ${domain} other-team --confirm-name ${domain}`,
            },
          ],
        });
        expect(payload.next[0].command).not.toContain('--yes');
      });

      it('leaves out the member note and aliases when they do not apply', async () => {
        setup();
        asAgent();
        client.setArgv('domains', 'move', domain, 'team2');

        expect(await domains(client)).toEqual(2);
        const { data } = JSON.parse(client.stdout.getFullOutput());
        expect(data.effects).toHaveLength(1);
        expect(data.effects[0]).toMatch(
          new RegExp(`^Moves the domain ${domain} from .+ to team2\\.$`)
        );
      });

      it('moves for an agent with --confirm-name, to the destination it named', async () => {
        const { moves } = setup({ aliases: 1 });
        asAgent();
        client.setArgv(
          'domains',
          'move',
          domain,
          'team2',
          '--confirm-name',
          domain
        );

        expect(await domains(client)).toEqual(0);
        expect(moves).toEqual([{ op: 'move-out', destination: 'team2' }]);
      });
    });
  });
});
