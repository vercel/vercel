import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readGlobalConfig } from '#storm/testserver/vercel-cli';
import { describe, expect, onTestFinished, test } from 'vitest';
import { DPOP_CREDENTIALS_FILE, saveDpopLogin } from './dpop-login.ts';
import type { Seeder } from './seed/seeder.ts';

// `saveDpopLogin`: choosing or seeding the token, generating the software
// P-256 key, and writing `credentials.json` and `config.json`. login.test.ts
// covers how `login.dpop()` wires it to `seed.login` and `cli.actAs`, and
// src/seed/seeder.test.ts covers `seed.dpopToken`.

type DpopTokenInput = Parameters<Seeder['dpopToken']>[0];

/**
 * A global config dir that doesn't exist yet, in a new temporary directory.
 * When the test ends, it deletes that temporary directory, and nothing else.
 */
function globalConfigDir(): string {
  const home = mkdtempSync(join(tmpdir(), 'dpop-login-test-'));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  return join(home, 'global-config');
}

const fakeLogin = {
  user: { id: 'user_1' },
  team: { id: 'team_1' },
  token: { secretString: 'classic-token' },
};

function fakeSeed() {
  const dpopTokens: DpopTokenInput[] = [];
  const seed: Pick<Seeder, 'dpopToken'> = {
    dpopToken: async input => {
      dpopTokens.push(input);
      return { token: 'bound-token', expiresAt: 4102444800 };
    },
  };
  return { seed, dpopTokens };
}

describe('saveDpopLogin', () => {
  test('for unbound, saves the classic token with a new P-256 key, owner-only credentials.json and currentTeam', async () => {
    const { seed, dpopTokens } = fakeSeed();
    const cli = { globalConfigDir: globalConfigDir() };
    const before = Math.floor(Date.now() / 1000);

    const saved = await saveDpopLogin(seed, cli, fakeLogin, {
      token: 'unbound',
    });

    expect(dpopTokens).toEqual([]);
    expect(saved.token).toBe('classic-token');
    expect(saved.dpop.key).toEqual({
      kty: 'EC',
      crv: 'P-256',
      x: expect.any(String),
      y: expect.any(String),
      d: expect.any(String),
    });
    expect(saved.expiresAt - before).toBeGreaterThanOrEqual(3600);
    expect(saved.expiresAt - before).toBeLessThan(3610);
    // As `vercel login` saves it: no refresh token, which would reach production.
    expect(Object.keys(saved).sort()).toEqual(['dpop', 'expiresAt', 'token']);

    const path = join(cli.globalConfigDir, DPOP_CREDENTIALS_FILE);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(saved);
    // Windows has no owner-only mode: a new file there reports `0o666`.
    if (process.platform !== 'win32') {
      expect(statSync(path).mode & 0o777).toBe(0o600);
    }
    expect(await readGlobalConfig(cli.globalConfigDir)).toEqual({
      currentTeam: 'team_1',
    });

    const second = await saveDpopLogin(seed, cli, fakeLogin, {
      token: 'unbound',
    });
    expect(second.dpop.key.d).not.toBe(saved.dpop.key.d);
  });

  test('for unknown, saves a token Testserver does not know without seeding', async () => {
    const { seed, dpopTokens } = fakeSeed();
    const cli = { globalConfigDir: globalConfigDir() };

    const saved = await saveDpopLogin(seed, cli, fakeLogin, {
      token: 'unknown',
    });

    expect(dpopTokens).toEqual([]);
    expect(saved.token).toBe('dpop_token_testserver_does_not_know');
    expect(
      JSON.parse(
        readFileSync(join(cli.globalConfigDir, DPOP_CREDENTIALS_FILE), 'utf8')
      )
    ).toEqual(saved);
  });

  test('for bound, seeds a token bound to the saved key', async () => {
    const { seed, dpopTokens } = fakeSeed();
    const cli = { globalConfigDir: globalConfigDir() };

    const saved = await saveDpopLogin(seed, cli, fakeLogin, { token: 'bound' });

    expect(dpopTokens).toEqual([
      { user: { id: 'user_1' }, key: saved.dpop.key },
    ]);
    expect(saved).toMatchObject({
      token: 'bound-token',
      expiresAt: 4102444800,
    });
    expect(
      JSON.parse(
        readFileSync(join(cli.globalConfigDir, DPOP_CREDENTIALS_FILE), 'utf8')
      )
    ).toEqual(saved);
  });

  test("for bound with key: 'mismatched', saves a key other than the token's", async () => {
    const { seed, dpopTokens } = fakeSeed();
    const cli = { globalConfigDir: globalConfigDir() };

    const saved = await saveDpopLogin(seed, cli, fakeLogin, {
      token: 'bound',
      key: 'mismatched',
    });

    expect(saved.token).toBe('bound-token');
    expect(dpopTokens[0]?.key.x).not.toBe(saved.dpop.key.x);
  });

  test('a rejected seed.dpopToken writes nothing', async () => {
    const cli = { globalConfigDir: globalConfigDir() };
    const seed: Pick<Seeder, 'dpopToken'> = {
      dpopToken: async () => {
        throw new Error('no oauth2 factory');
      },
    };

    await expect(
      saveDpopLogin(seed, cli, fakeLogin, { token: 'bound' })
    ).rejects.toThrow('no oauth2 factory');
    expect(() =>
      readFileSync(join(cli.globalConfigDir, DPOP_CREDENTIALS_FILE), 'utf8')
    ).toThrow(/ENOENT/);
  });
});
