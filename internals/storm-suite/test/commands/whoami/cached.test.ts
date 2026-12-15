import { describe } from 'vitest';
import { readAuthConfig, writeAuthConfig } from '#storm/testserver/vercel-cli';
import { SAVED_TEAM } from '../../../src/saved-team.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
} from '../../../src/telemetry.ts';
import { expect, test } from '../../../src/test.ts';

// `vercel whoami --cached` (src/commands/whoami/index.ts and cached.ts): the
// username the last user lookup saved in `auth.json`, without a request.
// The saved name lives next to a saved login, so these runs read the saved
// login (`SAVED_TEAM`), which keeps `auth.json`'s other keys. Ports the
// `--cached` tests of test/unit/commands/whoami/index.test.ts and the
// behavior test/unit/commands/whoami/cached.test.ts checks of
// `getWhoamiCachedAnswer`.

describe('whoami --cached', () => {
  test('prints the saved username without contacting Vercel', async ({
    login,
    cli,
  }) => {
    await login();
    await writeAuthConfig(cli.globalConfigDir, {
      userId: 'user_saved',
      cachedUser: { id: 'user_saved', username: 'saved-name' },
    });

    const r = await cli.run(['whoami', '--cached'], {
      ...SAVED_TEAM,
      env: TELEMETRY_DEBUG_ENV,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toBe('saved-name\n');
    expect(r.requests).toEqual([]);
    expectTelemetryEvents(r, [{ key: 'flag:cached', value: 'TRUE' }]);
  });

  test('marks JSON output as cached', async ({ login, cli }) => {
    await login();
    await writeAuthConfig(cli.globalConfigDir, {
      userId: 'user_saved',
      cachedUser: { id: 'user_saved', username: 'saved-name' },
    });

    const r = await cli.run(['whoami', '--cached', '--json'], SAVED_TEAM);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({
      username: 'saved-name',
      cached: true,
    });
    expect(r.requests).toEqual([]);
  });

  test('marks JSON from Vercel as not cached when nothing is saved', async ({
    login,
    cli,
  }) => {
    const { user } = await login();
    const r = await cli.run(['whoami', '--cached', '--json'], SAVED_TEAM);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({
      username: user.username,
      cached: false,
    });
  });

  test('asks Vercel and saves the username when nothing is saved', async ({
    login,
    cli,
  }) => {
    const { user } = await login();
    const r = await cli.run(['whoami', '--cached'], SAVED_TEAM);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toBe(`${user.username}\n`);
    const auth = await readAuthConfig(cli.globalConfigDir);
    expect(auth?.userId).toBe(user.id);
    expect(auth?.cachedUser).toEqual({ id: user.id, username: user.username });

    // The next run answers from the saved name.
    const again = await cli.run(['whoami', '--cached'], SAVED_TEAM);
    expect(again.exitCode, again.stderr).toBe(0);
    expect(again.stdout).toBe(`${user.username}\n`);
    expect(again.requests).toEqual([]);
  });

  test('ignores a saved name that belongs to another user', async ({
    login,
    cli,
  }) => {
    const { user } = await login();
    // cli-go and older CLIs save a new userId but keep the name.
    await writeAuthConfig(cli.globalConfigDir, {
      userId: user.id,
      cachedUser: { id: 'user_previous', username: 'previous-account' },
    });

    const r = await cli.run(['whoami', '--cached'], SAVED_TEAM);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toBe(`${user.username}\n`);
    expect(r.stdout).not.toContain('previous-account');
  });
});
