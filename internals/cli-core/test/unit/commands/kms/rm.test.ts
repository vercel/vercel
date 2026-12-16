import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import kms from '../../../../src/commands/kms';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import {
  createSigningKey,
  useDeleteIssuer,
  useIssuer,
  useIssuerForbidden,
  useIssuerNotFound,
} from '../../../mocks/kms';

describe('kms rm', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('--help', () => {
    it('tracks telemetry', async () => {
      client.setArgv('kms', 'rm', '--help');
      const exitCodePromise = kms(client);
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'flag:help', value: 'kms:rm' },
      ]);
    });
  });

  it('confirms before deleting', async () => {
    useUser();
    useIssuer('iss_test', { name: 'my-issuer' });
    useDeleteIssuer('iss_test');
    client.setArgv('kms', 'rm', 'iss_test');
    const exitCodePromise = kms(client);
    await expect(client.stderr).toOutput('Delete issuer iss_test?');
    client.stdin.write('y\n');
    await expect(exitCodePromise).resolves.toEqual(0);
    await expect(client.stderr).toOutput('✓ Deleted');
  });

  it('cancels when the prompt is declined', async () => {
    useUser();
    useIssuer('iss_test');
    client.setArgv('kms', 'rm', 'iss_test');
    const exitCodePromise = kms(client);
    await expect(client.stderr).toOutput('Delete issuer iss_test?');
    client.stdin.write('n\n');
    await expect(exitCodePromise).resolves.toEqual(0);
    await expect(client.stderr).toOutput('Canceled');
  });

  it('skips the prompt with --yes and tracks the flag', async () => {
    useUser();
    useIssuer('iss_test');
    useDeleteIssuer('iss_test');
    client.setArgv('kms', 'rm', 'iss_test', '--yes');
    const exitCode = await kms(client);
    expect(exitCode).toEqual(0);

    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:delete', value: 'rm' },
      { key: 'argument:issuerId', value: '[REDACTED]' },
      { key: 'flag:yes', value: 'TRUE' },
      { key: 'approval', value: 'destructive:yes' },
    ]);
  });

  it.each([
    ['delete', false],
    ['del', false],
    ['remove', true],
  ])('runs as %s (deprecated: %s)', async (name, deprecated) => {
    useUser();
    useIssuer('iss_test');
    useDeleteIssuer('iss_test');
    client.setArgv('kms', name, 'iss_test', '--confirm-name', 'iss_test');
    expect(await kms(client)).toEqual(0);
    expect(client.stderr.getFullOutput()).toContain('Deleted');
    expect(client.stderr.getFullOutput()).not.toContain('Removed');
    const warning =
      '`vercel kms remove` is deprecated. Use `vercel kms delete`.';
    if (deprecated) {
      expect(client.stderr.getFullOutput()).toContain(warning);
    } else {
      expect(client.stderr.getFullOutput()).not.toContain('is deprecated');
    }
  });

  it('explains a 403 as a permissions problem', async () => {
    useUser();
    useIssuer('iss_test');
    useIssuerForbidden('iss_test');
    client.setArgv('kms', 'rm', 'iss_test', '--yes');
    const exitCode = await kms(client);
    expect(exitCode).toEqual(1);
    await expect(client.stderr).toOutput('requires the Owner role');
  });

  describe('non-interactive', () => {
    it('emits a success payload with --confirm-name', async () => {
      useUser();
      useIssuer('iss_test', { name: 'my-issuer' });
      useDeleteIssuer('iss_test');
      client.nonInteractive = true;
      client.setArgv('kms', 'rm', 'iss_test', '--confirm-name', 'iss_test');
      const exitCode = await kms(client);
      expect(exitCode).toEqual(0);

      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'ok',
        issuer: { id: 'iss_test', name: 'my-issuer' },
      });
    });
  });

  describe('approval', () => {
    let deleted: string[];

    beforeEach(() => {
      deleted = [];
      useUser();
      useIssuer('iss_test', {
        name: 'my-issuer',
        signingKeys: [
          createSigningKey({ issuerId: 'iss_test', keyId: 'key_1' }),
          createSigningKey({ issuerId: 'iss_test', keyId: 'key_2' }),
        ],
      });
      client.scenario.delete('/v1/kms/issuers/iss_test', (_req, res) => {
        deleted.push('iss_test');
        res.status(204).end();
      });
    });

    const effects = [
      'Deletes issuer my-issuer and its 2 signing keys.',
      'Tokens it signed stop verifying.',
      'This cannot be undone.',
    ];

    it('shows a person the issuer, and exits 0 when they answer no', async () => {
      client.setArgv('kms', 'rm', 'iss_test');
      const exitCode = kms(client);

      await expect(client.stderr).toOutput('Delete issuer iss_test?');
      expect(client.stderr.getFullOutput()).toContain(effects[0]);
      client.stdin.write('n\n');

      expect(await exitCode).toEqual(0);
      expect(deleted).toEqual([]);
    });

    it('needs approval in non-interactive mode, with exit 1 as before', async () => {
      client.nonInteractive = true;
      client.setArgv('kms', 'rm', 'iss_test', '--non-interactive');

      expect(await kms(client)).toEqual(1);
      expect(deleted).toEqual([]);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'confirmation_required',
        next: [
          {
            command:
              'vercel kms rm iss_test --non-interactive --confirm-name iss_test',
          },
        ],
      });
      expect(payload.next[0].command).not.toContain('--yes');
    });

    it('keeps --yes working for scripts, with a deprecation warning', async () => {
      client.stdin.isTTY = false;
      client.setArgv('kms', 'rm', 'iss_test', '--yes');

      expect(await kms(client)).toEqual(0);
      expect(deleted).toEqual(['iss_test']);
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name iss_test.'
      );
    });

    it.each([
      ['y', ['iss_test']],
      ['n', []],
    ])('keeps reading a piped %s', async (answer, expected) => {
      client.stdin.isTTY = false;
      client.setArgv('kms', 'rm', 'iss_test');
      const exitCode = kms(client);

      await expect(client.stderr).toOutput('Delete issuer iss_test? (y/N)');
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
      client.setArgv('kms', 'rm', 'iss_test', ...flags);

      expect(await kms(client)).toEqual(2);
      expect(deleted).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'delete',
          noun: 'issuer',
          target: 'iss_test',
          effects,
        },
        next: [{ command: 'vercel kms rm iss_test --confirm-name iss_test' }],
      });
    });

    it('deletes the issuer for an agent with --confirm-name', async () => {
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('kms', 'rm', 'iss_test', '--confirm-name', 'iss_test');

      expect(await kms(client)).toEqual(0);
      expect(deleted).toEqual(['iss_test']);
    });

    it('deletes nothing when --confirm-name names another issuer', async () => {
      client.setArgv('kms', 'rm', 'iss_test', '--confirm-name', 'iss_other');

      expect(await kms(client)).toEqual(2);
      expect(deleted).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain(
        '--confirm-name is "iss_other", not the issuer ID "iss_test". Nothing was changed.'
      );
    });

    it('checks the issuer exists before asking for approval', async () => {
      useIssuerNotFound('iss_missing');
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('kms', 'rm', 'iss_missing');
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('exit');
      }) as () => never);

      await expect(kms(client)).rejects.toThrow('exit');
      expect(exitSpy).toHaveBeenCalledWith(1);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.reason).not.toBe('confirmation_required');
    });

    it('tracks the approval and redacts --confirm-name', async () => {
      client.setArgv('kms', 'rm', 'iss_test', '--confirm-name', 'iss_test');

      expect(await kms(client)).toEqual(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:delete', value: 'rm' },
        { key: 'argument:issuerId', value: '[REDACTED]' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });
  });
});
