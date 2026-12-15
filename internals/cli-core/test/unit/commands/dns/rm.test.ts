import { describe, beforeEach, expect, it } from 'vitest';
import { client } from '../../../mocks/client';
import dns from '../../../../src/commands/dns';
import chars from '../../../../src/util/output/chars';
import { useUser } from '../../../mocks/user';
import { useDns } from '../../../mocks/dns';

describe('dns rm', () => {
  beforeEach(() => {
    useUser();
    useDns();
  });

  describe('--help', () => {
    it('tracks telemetry', async () => {
      const command = 'dns';
      const subcommand = 'rm';

      client.setArgv(command, subcommand, '--help');
      const exitCodePromise = dns(client);
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: `${command}:rm`,
        },
      ]);
    });
  });

  describe('[id]', () => {
    it('tracks the use of the argument', async () => {
      const recordId = '1';
      client.scenario.get(`/v5/domains/records/${recordId}`, (req, res) => {
        res.json({
          id: '1',
          type: 'A',
          value: '',
          mxPriority: '1',
          domain: {
            domainName: 'example.com',
          },
          createdAt: '1729878610745',
          name: 'Example',
        });
      });
      client.scenario.delete(
        `/v3/domains/:domain?/records/${recordId}`,
        (req, res) => {
          res.json({});
        }
      );
      client.setArgv('dns', 'rm', recordId);
      const exitCodePromise = dns(client);

      await expect(client.stderr).toOutput('Remove DNS record 1?');

      client.stdin.write('y\n');
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:remove',
          value: 'rm',
        },
        {
          key: 'argument:recordId',
          value: '[REDACTED]',
        },
        { key: 'approval', value: 'destructive:prompt' },
      ]);
    });
  });

  describe('approval', () => {
    let deleted: string[];

    beforeEach(() => {
      deleted = [];
      client.scenario.get('/v5/domains/records/rec_1', (_req, res) => {
        res.json({
          id: 'rec_1',
          type: 'A',
          value: '1.2.3.4',
          mxPriority: '',
          domain: 'example.com',
          createdAt: '1729878610745',
          name: 'www',
        });
      });
      client.scenario.delete(
        '/v3/domains/example.com/records/rec_1',
        (_req, res) => {
          deleted.push('rec_1');
          res.json({});
        }
      );
    });

    it('shows a person the record, and exits 0 when they answer no', async () => {
      client.setArgv('dns', 'rm', 'rec_1');
      const exitCode = dns(client);

      await expect(client.stderr).toOutput('Remove DNS record rec_1?');
      expect(client.stderr.getFullOutput()).toContain(
        'Removes the DNS record www.example.com A 1.2.3.4.'
      );
      client.stdin.write('n\n');

      expect(await exitCode).toEqual(0);
      expect(deleted).toEqual([]);
    });

    it('needs approval in non-interactive mode, with exit 1 as before', async () => {
      client.nonInteractive = true;
      client.setArgv('dns', 'rm', 'rec_1', '--non-interactive');

      expect(await dns(client)).toEqual(1);
      expect(deleted).toEqual([]);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        next: [
          {
            command:
              'vercel dns rm rec_1 --non-interactive --confirm-name rec_1',
          },
        ],
      });
      expect(payload.next[0].command).not.toContain('--yes');
    });

    it('keeps --yes working for scripts, with a deprecation warning', async () => {
      client.stdin.isTTY = false;
      client.setArgv('dns', 'rm', 'rec_1', '--yes');

      expect(await dns(client)).toEqual(0);
      expect(deleted).toEqual(['rec_1']);
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name rec_1.'
      );
    });

    it.each([
      ['y', ['rec_1']],
      ['n', []],
    ])('keeps reading a piped %s', async (answer, expected) => {
      client.stdin.isTTY = false;
      client.setArgv('dns', 'rm', 'rec_1');
      const exitCode = dns(client);

      await expect(client.stderr).toOutput('Remove DNS record rec_1? (y/N)');
      client.stdin.write(`${answer}\n`);

      expect(await exitCode).toEqual(0);
      expect(deleted).toEqual(expected);
    });

    it.each([
      [[]],
      [['--yes']],
    ])('stops an agent passing %j, naming the command to run', async flags => {
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('dns', 'rm', 'rec_1', ...flags);

      expect(await dns(client)).toEqual(2);
      expect(deleted).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'remove',
          noun: 'DNS record',
          target: 'rec_1',
          effects: ['Removes the DNS record www.example.com A 1.2.3.4.'],
        },
        next: [{ command: 'vercel dns rm rec_1 --confirm-name rec_1' }],
      });
    });

    it('removes the record for an agent with --confirm-name', async () => {
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('dns', 'rm', 'rec_1', '--confirm-name', 'rec_1');

      expect(await dns(client)).toEqual(0);
      expect(deleted).toEqual(['rec_1']);
    });

    it('removes nothing when --confirm-name names another record', async () => {
      client.setArgv('dns', 'rm', 'rec_1', '--confirm-name', 'rec_2');

      expect(await dns(client)).toEqual(2);
      expect(deleted).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain(
        '--confirm-name is "rec_2", not the DNS record name "rec_1". Nothing was changed.'
      );
    });
  });

  describe('--yes', () => {
    it('skips the confirmation prompt', async () => {
      const recordId = '1';
      client.scenario.get(`/v5/domains/records/${recordId}`, (req, res) => {
        res.json({
          id: '1',
          type: 'A',
          value: '',
          mxPriority: '1',
          domain: {
            domainName: 'example.com',
          },
          createdAt: '1729878610745',
          name: 'Example',
        });
      });
      client.scenario.delete(
        `/v3/domains/:domain?/records/${recordId}`,
        (req, res) => {
          res.json({});
        }
      );
      client.setArgv('dns', 'rm', recordId, '--yes');
      const exitCode = await dns(client);
      expect(exitCode).toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:remove',
          value: 'rm',
        },
        {
          key: 'argument:recordId',
          value: '[REDACTED]',
        },
        {
          key: 'flag:yes',
          value: 'TRUE',
        },
        { key: 'approval', value: 'destructive:yes' },
      ]);
    });

    it('supports -y shorthand', async () => {
      const recordId = '1';
      client.scenario.get(`/v5/domains/records/${recordId}`, (req, res) => {
        res.json({
          id: '1',
          type: 'A',
          value: '',
          mxPriority: '1',
          domain: {
            domainName: 'example.com',
          },
          createdAt: '1729878610745',
          name: 'Example',
        });
      });
      client.scenario.delete(
        `/v3/domains/:domain?/records/${recordId}`,
        (req, res) => {
          res.json({});
        }
      );
      client.setArgv('dns', 'rm', recordId, '-y');
      const exitCode = await dns(client);
      expect(exitCode).toEqual(0);
    });
  });

  describe('errors', () => {
    it('rejects unknown flags', async () => {
      client.setArgv('dns', 'rm', 'rec_123', '--unknown');
      const exitCode = await dns(client);
      expect(exitCode).toEqual(2);
      await expect(client.stderr).toOutput(
        `${chars.fatal} unknown or unexpected option: --unknown`
      );
      expect(client.stderr.getFullOutput()).toContain('accepts:');
      expect(client.stderr.getFullOutput()).toContain('--yes');
      expect(client.stderr.getFullOutput()).not.toContain('Error:');
      expect(client.stdout.getFullOutput()).toBe('');
    });
  });
});
