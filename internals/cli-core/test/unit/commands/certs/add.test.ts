import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { client } from '../../../mocks/client';
import certs from '../../../../src/commands/certs';

describe('certs add', () => {
  describe('--help', () => {
    it('tracks telemetry', async () => {
      const command = 'certs';
      const subcommand = 'add';

      client.setArgv(command, subcommand, '--help');
      const exitCodePromise = certs(client);
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: `${command}:${subcommand}`,
        },
      ]);
    });
  });

  it('exit code 1 for missing options', async () => {
    client.setArgv('certs', 'add');
    const exitCodePromise = certs(client);
    await expect(client.stderr).toOutput(
      'Invalid number of arguments to create a custom certificate entry. Usage:'
    );
    await expect(exitCodePromise).resolves.toEqual(2);
  });

  it('should track subcommand usage', async () => {
    client.setArgv('certs', 'add');
    const exitCode = await certs(client);
    expect(exitCode, 'exit code for "certs"').toEqual(2);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'subcommand:add',
        value: 'add',
      },
    ]);
  });

  describe('--overwrite', () => {
    it('exit code 1 for deprecated `--overwrite` flag', async () => {
      client.setArgv('certs', 'add', '--overwrite');
      const exitCodePromise = certs(client);
      await expect(client.stderr).toOutput('Overwrite option is deprecated');
      await expect(exitCodePromise).resolves.toEqual(1);
    });

    it('should track usage of deprecated `--overwrite` flag', async () => {
      client.setArgv('certs', 'add', '--overwrite');
      const exitCode = await certs(client);
      expect(exitCode, 'exit code for "certs"').toEqual(1);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:add',
          value: 'add',
        },
        {
          key: 'flag:overwrite',
          value: 'TRUE',
        },
      ]);
    });
  });

  describe('--crt', () => {
    it('should track usage of `--crt` flag', async () => {
      client.setArgv('certs', 'add', '--crt', 'path/to/crt');
      const exitCode = await certs(client);
      expect(exitCode, 'exit code for "certs"').toEqual(1);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:add',
          value: 'add',
        },
        {
          key: 'option:crt',
          value: '[REDACTED]',
        },
      ]);
    });
  });

  describe('--key', () => {
    it('should track usage of `--key` flag', async () => {
      client.setArgv('certs', 'add', '--key', 'path/to/key');
      const exitCode = await certs(client);
      expect(exitCode, 'exit code for "certs"').toEqual(1);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:add',
          value: 'add',
        },
        {
          key: 'option:key',
          value: '[REDACTED]',
        },
      ]);
    });
  });

  describe('--ca', () => {
    it('should track usage of `--ca` flag', async () => {
      client.setArgv('certs', 'add', '--ca', 'path/to/ca');
      const exitCode = await certs(client);
      expect(exitCode, 'exit code for "certs"').toEqual(1);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:add',
          value: 'add',
        },
        {
          key: 'option:ca',
          value: '[REDACTED]',
        },
      ]);
    });
  });

  describe('custom certificate files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'certs-add-'));
    const key =
      '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG\n-----END PRIVATE KEY-----\n';
    const cert =
      '-----BEGIN CERTIFICATE-----\nMIIBszCCAVmgAwIBAgIU\n-----END CERTIFICATE-----\n';
    const write = (name: string, contents: string) => {
      const file = join(dir, name);
      writeFileSync(file, contents);
      return file;
    };
    let uploads: unknown[];

    beforeEach(() => {
      uploads = [];
      client.scenario.put('/v3/certs', (req, res) => {
        uploads.push(req.body);
        res.json({ uid: 'cert_123', cns: ['example.com'] });
      });
    });

    afterAll(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it('uploads the certificate-only chain once with the key only in the key field', async () => {
      const ca =
        '-----BEGIN CERTIFICATE-----\nQ0Ex\n-----END CERTIFICATE-----\n' +
        '-----BEGIN CERTIFICATE-----\nQ0Ey\n-----END CERTIFICATE-----\n';
      client.setArgv(
        'certs',
        'add',
        '--crt',
        write('leaf.crt', cert),
        '--key',
        write('domain.key', key),
        '--ca',
        write('chain.crt', ca)
      );

      await expect(certs(client)).resolves.toEqual(0);
      expect(uploads).toEqual([{ cert, ca, key }]);
    });

    it('refuses a certificate file that carries the key, without a PUT', async () => {
      client.setArgv(
        'certs',
        'add',
        '--crt',
        write('bundle.crt', cert + key),
        '--key',
        write('domain.key', key),
        '--ca',
        write('chain.crt', cert)
      );
      const exitCodePromise = certs(client);

      await expect(client.stderr).toOutput(
        'The file given to --crt contains a private key. Pass the domain certificate in --crt, the CA chain in --ca, and the private key in --key.'
      );
      await expect(exitCodePromise).resolves.toEqual(1);
      expect(uploads).toHaveLength(0);
    });

    it('refuses a CA file that carries the key, without a PUT', async () => {
      client.setArgv(
        'certs',
        'add',
        '--crt',
        write('leaf.crt', cert),
        '--key',
        write('domain.key', key),
        '--ca',
        write('bundle-ca.crt', cert + key)
      );
      const exitCodePromise = certs(client);

      await expect(client.stderr).toOutput(
        'The file given to --ca contains a private key. Pass the domain certificate in --crt, the CA chain in --ca, and the private key in --key.'
      );
      await expect(exitCodePromise).resolves.toEqual(1);
      expect(uploads).toHaveLength(0);
    });
  });
});
