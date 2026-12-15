import { afterEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import tokens from '../../../../src/commands/tokens';
import { useUser } from '../../../mocks/user';

describe('tokens revoke', () => {
  it('revokes a token', async () => {
    useUser();
    client.scenario.delete('/v3/user/tokens/:tokenId', (req, res) => {
      expect(req.params.tokenId).toBe('tok_abc');
      res.status(200).json({});
    });
    client.setArgv('tokens', 'revoke', 'tok_abc', '--confirm-name', 'tok_abc');

    const exitCode = await tokens(client);
    expect(exitCode).toBe(0);
    await expect(client.stderr).toOutput('Revoked token tok_abc');
    expect(client.stderr.getFullOutput()).not.toContain('is deprecated');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:revoke', value: 'revoke' },
      { key: 'argument:id', value: '[REDACTED]' },
      { key: 'option:confirm-name', value: '[REDACTED]' },
      { key: 'approval', value: 'destructive:approved' },
    ]);
  });

  it.each([
    'remove',
    'rm',
    'delete',
  ])('warns when invoked as the deprecated %s name', async name => {
    useUser();
    client.scenario.delete('/v3/user/tokens/:tokenId', (_req, res) => {
      res.status(200).json({});
    });
    client.setArgv('tokens', name, 'tok_abc', '--confirm-name', 'tok_abc');

    const exitCode = await tokens(client);
    expect(exitCode).toBe(0);
    await expect(client.stderr).toOutput(
      `\`vercel tokens ${name}\` is deprecated. Use \`vercel tokens revoke\`.`
    );
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:revoke', value: name },
      { key: 'argument:id', value: '[REDACTED]' },
      { key: 'option:confirm-name', value: '[REDACTED]' },
      { key: 'approval', value: 'destructive:approved' },
    ]);
  });

  describe('confirmation', () => {
    let revoked: boolean;

    function useRevokeToken() {
      revoked = false;
      useUser();
      client.scenario.delete('/v3/user/tokens/:tokenId', (_req, res) => {
        revoked = true;
        res.status(200).json({});
      });
    }

    it('asks before revoking', async () => {
      useRevokeToken();
      client.setArgv('tokens', 'revoke', 'tok_abc');
      const exitCodePromise = tokens(client);

      await expect(client.stderr).toOutput(
        'Revoke token tok_abc? Anything that uses it will stop working.'
      );
      client.stdin.write('y\n');

      expect(await exitCodePromise).toBe(0);
      expect(revoked).toBe(true);
    });

    it('revokes nothing when the prompt is declined', async () => {
      useRevokeToken();
      client.setArgv('tokens', 'revoke', 'tok_abc');
      const exitCodePromise = tokens(client);

      await expect(client.stderr).toOutput('Revoke token tok_abc?');
      client.stdin.write('n\n');

      expect(await exitCodePromise).toBe(130);
      await expect(client.stderr).toOutput('Canceled. Nothing was changed.');
      expect(revoked).toBe(false);
    });

    it('still revokes without a terminal, with a warning', async () => {
      useRevokeToken();
      client.stdin.isTTY = false;
      client.setArgv('tokens', 'revoke', 'tok_abc');

      expect(await tokens(client)).toBe(0);
      expect(revoked).toBe(true);
      expect(client.stderr.getFullOutput()).toContain(
        'Revoking a token without approval will need --confirm-name in a future major version. Add --confirm-name tok_abc to keep this working.'
      );
      expect(client.stderr.getFullOutput()).not.toContain('without a terminal');
      // Counts the runs that still revoke without approval.
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:revoke', value: 'revoke' },
        { key: 'argument:id', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:unconfirmed' },
      ]);
    });

    it('does not take --json as approval in a terminal', async () => {
      useRevokeToken();
      client.setArgv('tokens', 'revoke', 'tok_abc', '--json');

      expect(await tokens(client)).toBe(0);
      expect(revoked).toBe(true);
      expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
        ok: true,
        id: 'tok_abc',
        warnings: [
          {
            reason: 'deprecated',
            message:
              'Revoking a token without approval will need --confirm-name in a future major version. Add --confirm-name tok_abc to keep this working.',
          },
        ],
      });
      // `--json` never prompts, and its warning goes in the result.
      expect(client.stderr.getFullOutput()).not.toContain('Revoke token');
      expect(client.stderr.getFullOutput()).not.toContain('future major');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:revoke', value: 'revoke' },
        { key: 'argument:id', value: '[REDACTED]' },
        { key: 'flag:json', value: 'TRUE' },
        { key: 'approval', value: 'destructive:unconfirmed' },
      ]);
    });

    it('revokes with --confirm-name and no prompt', async () => {
      useRevokeToken();
      client.setArgv(
        'tokens',
        'revoke',
        'tok_abc',
        '--confirm-name',
        'tok_abc',
        '--json'
      );

      expect(await tokens(client)).toBe(0);
      expect(revoked).toBe(true);
      expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
        ok: true,
        id: 'tok_abc',
      });
      expect(client.stderr.getFullOutput()).not.toContain('Revoke token');
    });

    it('revokes nothing when --confirm-name names another token', async () => {
      useRevokeToken();
      client.setArgv(
        'tokens',
        'revoke',
        'tok_abc',
        '--confirm-name',
        'tok_other'
      );

      expect(await tokens(client)).toBe(2);
      expect(revoked).toBe(false);
      expect(client.stderr.getFullOutput()).toContain(
        '--confirm-name is "tok_other", not the token ID "tok_abc". Nothing was changed.'
      );
    });

    it('keeps --yes working, with a deprecation warning', async () => {
      useRevokeToken();
      client.stdin.isTTY = false;
      client.setArgv('tokens', 'revoke', 'tok_abc', '--yes');

      expect(await tokens(client)).toBe(0);
      expect(revoked).toBe(true);
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name tok_abc.'
      );
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:revoke', value: 'revoke' },
        { key: 'argument:id', value: '[REDACTED]' },
        { key: 'flag:yes', value: 'TRUE' },
        { key: 'approval', value: 'destructive:yes' },
      ]);
    });

    describe('agents', () => {
      afterEach(() => {
        client.isAgent = false;
        client.nonInteractive = false;
      });

      it.each([
        [[]],
        [['--yes']],
        [['--json']],
      ])('stops an agent passing %j, naming the command to run', async flags => {
        useRevokeToken();
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv('tokens', 'revoke', 'tok_abc', ...flags);

        expect(await tokens(client)).toBe(2);
        expect(revoked).toBe(false);
        const payload = JSON.parse(client.stdout.getFullOutput());
        expect(payload).toMatchObject({
          status: 'action_required',
          reason: 'confirmation_required',
          userActionRequired: true,
          data: {
            consequence: 'destructive',
            kind: 'revoke',
            noun: 'token',
            target: 'tok_abc',
          },
        });
        expect(payload.next[0].command).toContain('--confirm-name tok_abc');
        expect(payload.next[0].command).not.toContain('--yes');
      });

      it('revokes for an agent with --confirm-name', async () => {
        useRevokeToken();
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv(
          'tokens',
          'revoke',
          'tok_abc',
          '--confirm-name',
          'tok_abc'
        );

        expect(await tokens(client)).toBe(0);
        expect(revoked).toBe(true);
      });
    });
  });

  it('errors when id is missing', async () => {
    useUser();
    client.setArgv('tokens', 'revoke');

    const exitCode = await tokens(client);
    expect(exitCode).toBe(2);
    await expect(client.stderr).toOutput('Token id is required');
  });

  describe('--non-interactive', () => {
    afterEach(() => {
      vi.restoreAllMocks();
      client.nonInteractive = false;
    });

    it('emits JSON with next when id is missing', async () => {
      useUser();
      vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`exit:${code ?? 0}`);
      }) as () => never);

      client.nonInteractive = true;
      client.setArgv(
        'tokens',
        'revoke',
        '--non-interactive',
        '--cwd=/tmp/proj'
      );

      await expect(tokens(client)).rejects.toThrow('exit:2');

      const payload = JSON.parse(client.stdout.getFullOutput().trim());
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'missing_arguments',
      });
      expect(Array.isArray(payload.next)).toBe(true);
      expect(
        payload.next.some(
          (n: { command?: string }) =>
            String(n.command).includes('tokens ls') &&
            String(n.command).includes('--cwd=/tmp/proj')
        )
      ).toBe(true);
      expect(
        payload.next.some(
          (n: { command?: string }) =>
            String(n.command).includes('tokens revoke <token_id>') &&
            String(n.command).includes('--non-interactive')
        )
      ).toBe(true);
    });
  });

  it('errors when more than one id is passed', async () => {
    useUser();
    client.setArgv('tokens', 'revoke', 'tok_a', 'tok_b');

    const exitCode = await tokens(client);
    expect(exitCode).toBe(2);
    await expect(client.stderr).toOutput('Too many arguments');
  });
});
