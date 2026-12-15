import { describe, expect, it, vi } from 'vitest';
import login from '../../../../src/commands/login';
import { client } from '../../../mocks/client';
import * as loginFuture from '../../../../src/commands/login/future';

vi.setConfig({ testTimeout: 10000 });

describe('login', () => {
  describe('--help', () => {
    it('tracks telemetry', async () => {
      const command = 'login';

      client.setArgv(command, '--help');
      const exitCodePromise = login(client, { shouldParseArgs: true });
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: command,
        },
      ]);
    });
  });

  describe('with a passed token', () => {
    it('refuses --token', async () => {
      client.authConfig = {
        token: 'ci_token',
        skipWrite: true,
        tokenSource: 'flag',
      };
      client.setArgv('login', '--token', 'ci_token');
      const futureSpy = vi.spyOn(loginFuture, 'login');

      const exitCode = await login(client, { shouldParseArgs: true });

      expect(exitCode).toBe(2);
      expect(futureSpy).not.toHaveBeenCalled();
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain("Can't use --token with vercel login.");
      expect(stderr).toContain('\n  To log in, run:\n    vercel login\n');
      expect(stderr).not.toContain('may not be used');
      futureSpy.mockRestore();
    });

    it('refuses VERCEL_TOKEN', async () => {
      client.authConfig = {
        token: 'ci_token',
        skipWrite: true,
        tokenSource: 'env',
      };
      client.setArgv('login');

      const exitCode = await login(client, { shouldParseArgs: true });

      expect(exitCode).toBe(2);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain("Can't use VERCEL_TOKEN with vercel login.");
      expect(stderr).toContain(
        '\n  Unset VERCEL_TOKEN, then run:\n    vercel login\n'
      );
    });

    it('writes an invalid_arguments error for agents with --token', async () => {
      client.authConfig = {
        token: 'ci_token',
        skipWrite: true,
        tokenSource: 'flag',
      };
      client.nonInteractive = true;
      client.setArgv('login', '--token', 'ci_token');

      const exitCode = await login(client, { shouldParseArgs: true });

      expect(exitCode).toBe(2);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'invalid_arguments',
        message: "Can't use --token with vercel login.",
        hint: 'To log in, run vercel login.',
        next: [{ command: 'vercel login', argv: ['vercel', 'login'] }],
      });
    });

    it('writes an invalid_arguments error for agents with VERCEL_TOKEN', async () => {
      client.authConfig = {
        token: 'ci_token',
        skipWrite: true,
        tokenSource: 'env',
      };
      client.nonInteractive = true;
      client.setArgv('login');

      const exitCode = await login(client, { shouldParseArgs: true });

      expect(exitCode).toBe(2);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'invalid_arguments',
        message: "Can't use VERCEL_TOKEN with vercel login.",
        hint: 'Unset VERCEL_TOKEN, then run vercel login.',
        next: [
          {
            command: 'vercel login',
            argv: ['vercel', 'login'],
            when: 'After unsetting VERCEL_TOKEN',
          },
        ],
      });
    });
  });

  it('continues to login flow in non-interactive mode with no args', async () => {
    client.setArgv('login');
    (client as { nonInteractive: boolean }).nonInteractive = true;

    const futureSpy = vi.spyOn(loginFuture, 'login').mockResolvedValue(0);
    const exitCode = await login(client, { shouldParseArgs: true });
    expect(exitCode).toBe(0);
    expect(futureSpy).toHaveBeenCalledTimes(1);

    futureSpy.mockRestore();
    (client as { nonInteractive: boolean }).nonInteractive = false;
  });
});
