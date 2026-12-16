import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import kms from '../../../../src/commands/kms';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import {
  createIssuer,
  createSigningKey,
  useIssuer,
  useIssuerNotFound,
  useRevokeSigningKey,
} from '../../../mocks/kms';

function useRevokingIssuer(issuerId: string, keyId: string) {
  return useIssuer(issuerId, {
    name: 'my-issuer',
    signingKeys: [
      createSigningKey({
        issuerId,
        keyId,
        status: 'revoking',
        revokeAt: new Date(Date.now() + 3_600_000).toISOString(),
      }),
    ],
  });
}

describe('kms revoke-key', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('--help', () => {
    it('tracks telemetry', async () => {
      client.setArgv('kms', 'revoke-key', '--help');
      const exitCodePromise = kms(client);
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'flag:help', value: 'kms:revoke-key' },
      ]);
    });
  });

  it('revokes a key that is already retiring', async () => {
    useUser();
    useRevokingIssuer('iss_test', 'key_old');
    useRevokeSigningKey('iss_test', 'key_old');
    client.setArgv(
      'kms',
      'revoke-key',
      'iss_test',
      'key_old',
      '--confirm-name',
      'key_old'
    );
    const exitCode = await kms(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput('Revoked');
  });

  it('confirms before revoking', async () => {
    useUser();
    useRevokingIssuer('iss_test', 'key_old');
    useRevokeSigningKey('iss_test', 'key_old');
    client.setArgv('kms', 'revoke-key', 'iss_test', 'key_old');
    const exitCodePromise = kms(client);
    await expect(client.stderr).toOutput('Revoke signing key key_old?');
    client.stdin.write('y\n');
    await expect(exitCodePromise).resolves.toEqual(0);
  });

  it('refuses to revoke an active key', async () => {
    useUser();
    useIssuer('iss_test', {
      signingKeys: [createSigningKey({ issuerId: 'iss_test', keyId: 'key_1' })],
    });
    client.setArgv('kms', 'revoke-key', 'iss_test', 'key_1', '--yes');
    const exitCode = await kms(client);
    expect(exitCode).toEqual(1);
    await expect(client.stderr).toOutput('not scheduled for revocation');
  });

  it('reports a key that is not on the issuer', async () => {
    useUser();
    useIssuer('iss_test');
    client.setArgv('kms', 'revoke-key', 'iss_test', 'key_missing', '--yes');
    const exitCode = await kms(client);
    expect(exitCode).toEqual(1);
    await expect(client.stderr).toOutput('Key not found: key_missing');
  });

  describe('non-interactive', () => {
    it('emits a success payload with --confirm-name', async () => {
      useUser();
      useRevokingIssuer('iss_test', 'key_old');
      useRevokeSigningKey('iss_test', 'key_old');
      client.nonInteractive = true;
      client.setArgv(
        'kms',
        'revoke-key',
        'iss_test',
        'key_old',
        '--confirm-name',
        'key_old'
      );
      const exitCode = await kms(client);
      expect(exitCode).toEqual(0);

      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({ status: 'ok' });
      expect(payload.message).toContain('key_old');
    });
  });

  describe('approval', () => {
    let revoked: string[];

    beforeEach(() => {
      revoked = [];
      useUser();
      useRevokingIssuer('iss_test', 'key_old');
      client.scenario.post(
        '/v1/kms/issuers/iss_test/keys/key_old/revoke',
        (_req, res) => {
          revoked.push('key_old');
          res.json(createIssuer('iss_test', { name: 'my-issuer' }));
        }
      );
    });

    const effects = [
      'Revokes signing key key_old of issuer my-issuer now and ends its grace period.',
      'Tokens it signed stop verifying.',
      'This cannot be undone.',
    ];

    it('shows a person the key, and exits 0 when they answer no', async () => {
      client.setArgv('kms', 'revoke-key', 'iss_test', 'key_old');
      const exitCode = kms(client);

      await expect(client.stderr).toOutput('Revoke signing key key_old?');
      expect(client.stderr.getFullOutput()).toContain(effects[0]);
      client.stdin.write('n\n');

      expect(await exitCode).toEqual(0);
      expect(revoked).toEqual([]);
    });

    it('needs approval in non-interactive mode, with exit 1 as before', async () => {
      client.nonInteractive = true;
      client.setArgv(
        'kms',
        'revoke-key',
        'iss_test',
        'key_old',
        '--non-interactive'
      );

      expect(await kms(client)).toEqual(1);
      expect(revoked).toEqual([]);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'confirmation_required',
        next: [
          {
            command:
              'vercel kms revoke-key iss_test key_old --non-interactive --confirm-name key_old',
          },
        ],
      });
      expect(payload.next[0].command).not.toContain('--yes');
    });

    it('keeps --yes working for scripts, with a deprecation warning', async () => {
      client.stdin.isTTY = false;
      client.setArgv('kms', 'revoke-key', 'iss_test', 'key_old', '--yes');

      expect(await kms(client)).toEqual(0);
      expect(revoked).toEqual(['key_old']);
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name key_old.'
      );
    });

    it.each([
      ['y', ['key_old']],
      ['n', []],
    ])('keeps reading a piped %s', async (answer, expected) => {
      client.stdin.isTTY = false;
      client.setArgv('kms', 'revoke-key', 'iss_test', 'key_old');
      const exitCode = kms(client);

      await expect(client.stderr).toOutput('Revoke signing key key_old? (y/N)');
      client.stdin.write(`${answer}\n`);

      expect(await exitCode).toEqual(0);
      expect(revoked).toEqual(expected);
    });

    it.each([
      [[]],
      [['--yes']],
    ])('stops an agent passing %j, naming the command to run', async flags => {
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('kms', 'revoke-key', 'iss_test', 'key_old', ...flags);

      expect(await kms(client)).toEqual(2);
      expect(revoked).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'revoke',
          noun: 'signing key',
          target: 'key_old',
          effects,
        },
        next: [
          {
            command:
              'vercel kms revoke-key iss_test key_old --confirm-name key_old',
          },
        ],
      });
    });

    it('revokes the key for an agent with --confirm-name', async () => {
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv(
        'kms',
        'revoke-key',
        'iss_test',
        'key_old',
        '--confirm-name',
        'key_old'
      );

      expect(await kms(client)).toEqual(0);
      expect(revoked).toEqual(['key_old']);
    });

    it('revokes nothing when --confirm-name names another key', async () => {
      client.setArgv(
        'kms',
        'revoke-key',
        'iss_test',
        'key_old',
        '--confirm-name',
        'key_other'
      );

      expect(await kms(client)).toEqual(2);
      expect(revoked).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain(
        '--confirm-name is "key_other", not the signing key ID "key_old". Nothing was changed.'
      );
    });

    it('checks the issuer exists before asking for approval', async () => {
      useIssuerNotFound('iss_missing');
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('kms', 'revoke-key', 'iss_missing', 'key_old');
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('exit');
      }) as () => never);

      await expect(kms(client)).rejects.toThrow('exit');
      expect(exitSpy).toHaveBeenCalledWith(1);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.reason).not.toBe('confirmation_required');
    });

    it('checks the key is retiring before asking for approval', async () => {
      useIssuer('iss_active', {
        signingKeys: [
          createSigningKey({ issuerId: 'iss_active', keyId: 'key_1' }),
        ],
      });
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('kms', 'revoke-key', 'iss_active', 'key_1');
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('exit');
      }) as () => never);

      await expect(kms(client)).rejects.toThrow('exit');
      expect(exitSpy).toHaveBeenCalledWith(1);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.reason).toBe('key_not_revoking');
    });

    it('tracks the approval and redacts --confirm-name', async () => {
      client.setArgv(
        'kms',
        'revoke-key',
        'iss_test',
        'key_old',
        '--confirm-name',
        'key_old'
      );

      expect(await kms(client)).toEqual(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:revoke-key', value: 'revoke-key' },
        { key: 'argument:issuerId', value: '[REDACTED]' },
        { key: 'argument:keyId', value: '[REDACTED]' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });
  });
});
