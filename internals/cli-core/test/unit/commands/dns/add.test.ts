import { describe, beforeEach, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import dns from '../../../../src/commands/dns';
import { useUser } from '../../../mocks/user';
import { useDns } from '../../../mocks/dns';

describe('dns add', () => {
  beforeEach(() => {
    useUser();
    useDns();
  });

  describe('--help', () => {
    it('tracks telemetry', async () => {
      const command = 'dns';
      const subcommand = 'add';

      client.setArgv(command, subcommand, '--help');
      const exitCodePromise = dns(client);
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: `${command}:${subcommand}`,
        },
      ]);
    });
  });

  describe('non-interactive mode', () => {
    it('errors when only domain is provided (no record details)', async () => {
      client.nonInteractive = true;
      const logSpy = vi
        .spyOn(console, 'log')
        .mockImplementation(() => undefined as unknown as void);
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('exit');
      }) as () => never);

      client.setArgv('dns', 'add', 'example.com');
      await expect(dns(client)).rejects.toThrow('exit');

      const payload = JSON.parse(logSpy.mock.calls[0][0] as string);
      expect(payload.status).toBe('action_required');
      expect(payload.reason).toBe('missing_arguments');
      expect(payload.message).toContain('full record details');
      expect(payload.next[0].command).toContain('dns add');
      expect(payload.next[0].command).toContain('<domain>');

      logSpy.mockRestore();
      exitSpy.mockRestore();
      client.nonInteractive = false;
    });

    it('succeeds when full record details are provided', async () => {
      client.nonInteractive = true;
      client.scenario.post(`/v3/domains/:domain?/records`, (_req, res) => {
        res.json({ uid: 'rec_123' });
      });
      client.setArgv('dns', 'add', 'example.com', 'www', 'A', '1.2.3.4');
      const exitCode = await dns(client);
      expect(exitCode).toBe(0);
      await expect(client.stderr).toOutput(
        'Success! DNS record for domain example.com (rec_123) created'
      );
    });
  });

  describe('interactive mode', () => {
    it('accepts 0 as MX priority', async () => {
      let postedBody: Record<string, unknown> | null = null;
      client.scenario.post(`/v3/domains/:domain?/records`, (req, res) => {
        postedBody = JSON.parse(req.body as string) as Record<string, unknown>;
        res.json({ uid: 'rec_mx0' });
      });
      client.setArgv('dns', 'add', 'example.com');
      const exitCodePromise = dns(client);

      client.stdin.write('MX\n');
      await expect(client.stderr).toOutput('MX name:');
      client.stdin.write('@\n');
      await expect(client.stderr).toOutput('MX priority:');
      client.stdin.write('0\n');
      await expect(client.stderr).toOutput('MX host:');
      client.stdin.write('mx0.example.net.\n');
      await expect(client.stderr).toOutput('Is this correct?');
      client.stdin.write('y\n');

      const exitCode = await exitCodePromise;
      expect(exitCode).toEqual(0);
      expect(postedBody).toMatchObject({ type: 'MX', mxPriority: 0 });
      await expect(client.stderr).toOutput(
        'Success! DNS record for domain example.com (rec_mx0) created'
      );
    });

    it('accepts 0 as SRV weight', async () => {
      let postedBody: Record<string, unknown> | null = null;
      client.scenario.post(`/v3/domains/:domain?/records`, (req, res) => {
        postedBody = JSON.parse(req.body as string) as Record<string, unknown>;
        res.json({ uid: 'rec_srv0' });
      });
      client.setArgv('dns', 'add', 'example.com');
      const exitCodePromise = dns(client);

      client.stdin.write('SRV\n');
      await expect(client.stderr).toOutput('SRV name:');
      client.stdin.write('_imaps._tcp\n');
      await expect(client.stderr).toOutput('SRV priority:');
      client.stdin.write('10\n');
      await expect(client.stderr).toOutput('SRV weight:');
      client.stdin.write('0\n');
      await expect(client.stderr).toOutput('SRV port:');
      client.stdin.write('993\n');
      await expect(client.stderr).toOutput('SRV target:');
      client.stdin.write('mail.example.net.\n');
      await expect(client.stderr).toOutput('Is this correct?');
      client.stdin.write('y\n');

      const exitCode = await exitCodePromise;
      expect(exitCode).toEqual(0);
      expect(postedBody).toMatchObject({
        type: 'SRV',
        srv: expect.objectContaining({ priority: 10, weight: 0, port: 993 }),
      });
      await expect(client.stderr).toOutput(
        'Success! DNS record for domain example.com (rec_srv0) created'
      );
    });
  });

  it('tracks arguments', async () => {
    const recordId = '1';
    client.scenario.get(`/v5/domains/records/${recordId}`, (_req, res) => {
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
    client.scenario.post(`/v3/domains/:domain?/records`, (_req, res) => {
      res.json({
        uid: recordId,
      });
    });
    client.setArgv(
      'dns',
      'add',
      'some-domain',
      'some-name.com',
      'SRV',
      '10',
      '5',
      '5223',
      'example.some-name.com'
    );
    const exitCodePromise = dns(client);

    await expect(client.stderr).toOutput(
      `Success! DNS record for domain some-domain (${recordId}) created`
    );

    client.stdin.write('y\n');

    const exitCode = await exitCodePromise;
    expect(exitCode).toEqual(0);

    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'subcommand:add',
        value: 'add',
      },
      {
        key: 'argument:domain',
        value: '[REDACTED]',
      },
      {
        key: 'argument:name',
        value: '[REDACTED]',
      },
      {
        key: 'argument:type',
        value: 'SRV',
      },
      {
        key: 'argument:values',
        value: '[REDACTED]',
      },
      { key: 'output:dns-record-id', value: recordId },
    ]);
  });
});
