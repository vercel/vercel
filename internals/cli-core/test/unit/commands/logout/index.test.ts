import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import logout from '../../../../src/commands/logout';
import * as configFiles from '../../../../src/util/config/files';
import { client } from '../../../mocks/client';

const writeConfigSpy = vi.spyOn(configFiles, 'writeToConfigFile');
const persistAuthSpy = vi.spyOn(configFiles, 'persistAuthConfig');

describe('logout', () => {
  let deleteHits: number;

  beforeEach(() => {
    writeConfigSpy.mockImplementation(() => {});
    persistAuthSpy.mockImplementation(() => {});
    deleteHits = 0;
    client.scenario.delete('/v3/user/tokens/current', (_req, res) => {
      deleteHits++;
      res.json({});
    });
  });

  afterEach(() => {
    writeConfigSpy.mockReset();
    persistAuthSpy.mockReset();
  });

  describe('--help', () => {
    it('tracks telemetry', async () => {
      client.setArgv('logout', '--help');
      await expect(logout(client)).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'flag:help', value: 'logout' },
      ]);
    });
  });

  it('logs out of the saved login', async () => {
    client.authConfig = { token: 'saved_token' };
    client.config = { currentTeam: 'team_saved' };
    client.setArgv('logout');

    const exitCode = await logout(client);

    expect(exitCode).toBe(0);
    expect(deleteHits).toBe(1);
    expect(client.authConfig.token).toBeUndefined();
    expect(client.config.currentTeam).toBeUndefined();
    expect(writeConfigSpy).toHaveBeenCalledTimes(1);
    expect(persistAuthSpy).toHaveBeenCalledTimes(1);
    expect(client.stderr.getFullOutput()).toContain('Logged out');
  });

  describe('with a passed token', () => {
    it('refuses --token, revokes nothing, and writes nothing', async () => {
      client.authConfig = {
        token: 'ci_token',
        skipWrite: true,
        tokenSource: 'flag',
      };
      client.setArgv('logout', '--token', 'ci_token');

      const exitCode = await logout(client);

      expect(exitCode).toBe(2);
      expect(deleteHits).toBe(0);
      expect(writeConfigSpy).not.toHaveBeenCalled();
      expect(persistAuthSpy).not.toHaveBeenCalled();
      expect(client.authConfig.token).toBe('ci_token');
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        "Can't use --token with vercel logout. It would revoke that token and keep your saved login."
      );
      expect(stderr).toContain(
        '\n  To log out of your saved login, run:\n    vercel logout\n'
      );
      expect(stderr).not.toContain('tokens revoke');
      expect(stderr).not.toContain('Logged out');
    });

    it('refuses VERCEL_TOKEN, revokes nothing, and writes nothing', async () => {
      client.authConfig = {
        token: 'ci_token',
        skipWrite: true,
        tokenSource: 'env',
      };
      client.setArgv('logout');

      const exitCode = await logout(client);

      expect(exitCode).toBe(2);
      expect(deleteHits).toBe(0);
      expect(writeConfigSpy).not.toHaveBeenCalled();
      expect(persistAuthSpy).not.toHaveBeenCalled();
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        "Can't use VERCEL_TOKEN with vercel logout. It would revoke that token and keep your saved login."
      );
      expect(stderr).toContain(
        '\n  Unset VERCEL_TOKEN, then run:\n    vercel logout\n'
      );
      expect(stderr).not.toContain('Logged out');
    });

    it('writes an invalid_arguments error for agents with --token', async () => {
      client.authConfig = {
        token: 'ci_token',
        skipWrite: true,
        tokenSource: 'flag',
      };
      client.nonInteractive = true;
      client.setArgv('logout', '--token', 'ci_token');

      const exitCode = await logout(client);

      expect(exitCode).toBe(2);
      expect(deleteHits).toBe(0);
      expect(writeConfigSpy).not.toHaveBeenCalled();
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'invalid_arguments',
        message:
          "Can't use --token with vercel logout. It would revoke that token and keep your saved login.",
        hint: 'To log out of your saved login, run vercel logout.',
      });
      expect(payload.next).toEqual([
        { command: 'vercel logout', argv: ['vercel', 'logout'] },
      ]);
      expect(JSON.stringify(payload)).not.toContain('ci_token');
    });

    it('writes an invalid_arguments error for agents with VERCEL_TOKEN', async () => {
      client.authConfig = {
        token: 'ci_token',
        skipWrite: true,
        tokenSource: 'env',
      };
      client.nonInteractive = true;
      client.setArgv('logout');

      const exitCode = await logout(client);

      expect(exitCode).toBe(2);
      expect(deleteHits).toBe(0);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'invalid_arguments',
        message:
          "Can't use VERCEL_TOKEN with vercel logout. It would revoke that token and keep your saved login.",
        hint: 'Unset VERCEL_TOKEN, then run vercel logout.',
      });
      expect(payload.next).toEqual([
        {
          command: 'vercel logout',
          argv: ['vercel', 'logout'],
          when: 'After unsetting VERCEL_TOKEN',
        },
      ]);
      expect(JSON.stringify(payload)).not.toContain('ci_token');
    });
  });
});
