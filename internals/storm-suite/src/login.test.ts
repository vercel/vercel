import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readGlobalConfig, type VercelCli } from '#storm/testserver/vercel-cli';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { DPOP_CREDENTIALS_FILE, DPOP_ENV } from './dpop-login.ts';
import { createLogin } from './login.ts';
import type { Login, LoginOptions, Seeder } from './seed/seeder.ts';

// The `login` fixture's wiring over a fake seeder and a fake CLI driver.

/** Stands in for a seeded login: only identity, the user, the token and the team matter here. */
const fakeLogin = (n: number) =>
  ({
    n,
    user: { id: `user_${n}` },
    token: { secretString: `token-${n}` },
    team: { id: `team_${n}` },
  }) as unknown as Login;

type DpopTokenInput = Parameters<Seeder['dpopToken']>[0];

function fakes(answer: () => Promise<Login>) {
  const options: (LoginOptions | undefined)[] = [];
  const dpopTokens: DpopTokenInput[] = [];
  const seed = {
    login: (async (opts?: LoginOptions) => {
      options.push(opts);
      return answer();
    }) as unknown as Seeder['login'],
    dpopToken: async (input: DpopTokenInput) => {
      dpopTokens.push(input);
      return { token: 'bound-token', expiresAt: 4102444800 };
    },
  };
  const actAs = vi.fn<VercelCli['actAs']>();
  // Stands in for the derived handle: only identity matters here.
  const dpopCli = { dpopCli: true } as unknown as VercelCli;
  const withEnv = vi.fn<VercelCli['withEnv']>(() => dpopCli);
  // A new temporary directory. When the test ends, it deletes that directory,
  // and nothing else.
  const globalConfigDir = mkdtempSync(join(tmpdir(), 'login-test-'));
  onTestFinished(() =>
    rmSync(globalConfigDir, { recursive: true, force: true })
  );
  return {
    seed,
    cli: { actAs, withEnv, globalConfigDir },
    options,
    dpopTokens,
    actAs,
    withEnv,
    dpopCli,
  };
}

/** `credentials.json` as the fake CLI's global config dir holds it. */
const savedDpopLogin = (cli: { globalConfigDir: string }) =>
  JSON.parse(
    readFileSync(join(cli.globalConfigDir, DPOP_CREDENTIALS_FILE), 'utf8')
  );

describe('createLogin', () => {
  test('seeds through seed.login and acts as the result', async () => {
    const first = fakeLogin(1);
    const { seed, cli, options, actAs } = fakes(async () => first);
    const login = createLogin(seed, cli);

    const result = await login({ project: true, token: 'user' });
    expect(result).toBe(first);
    expect(options).toEqual([{ project: true, token: 'user' }]);
    expect(actAs).toHaveBeenCalledExactlyOnceWith(first);
  });

  test('passes no options to seed.login when given none', async () => {
    const { seed, cli, options } = fakes(async () => fakeLogin(1));
    await createLogin(seed, cli)();
    expect(options).toEqual([undefined]);
  });

  test('current is undefined before the first login and the latest after', async () => {
    let n = 0;
    const { seed, cli } = fakes(async () => fakeLogin(++n));
    const login = createLogin(seed, cli);
    expect(login.current).toBeUndefined();

    const first = await login();
    expect(login.current).toBe(first);
    const second = await login();
    expect(login.current).toBe(second);
  });

  test('a rejected seed.login leaves current and the CLI identity alone', async () => {
    const first = fakeLogin(1);
    let fail = false;
    const { seed, cli, actAs } = fakes(async () => {
      if (fail) throw new Error('seed failed');
      return first;
    });
    const login = createLogin(seed, cli);
    await login();

    fail = true;
    await expect(login()).rejects.toThrow('seed failed');
    expect(login.current).toBe(first);
    expect(actAs).toHaveBeenCalledTimes(1);
  });

  describe('login.dpop', () => {
    test('seeds, saves the DPoP login, then acts as the login with no token', async () => {
      const first = fakeLogin(1);
      const { seed, cli, options, dpopTokens, actAs, withEnv, dpopCli } = fakes(
        async () => first
      );
      const login = createLogin(seed, cli);

      const result = await login.dpop({ token: 'unbound' }, { project: true });
      expect(options).toEqual([{ project: true }]);
      expect(actAs).toHaveBeenCalledExactlyOnceWith(first, { auth: 'none' });
      // The result's `cli` is the fixture with the DPoP flag on.
      expect(withEnv).toHaveBeenCalledExactlyOnceWith(DPOP_ENV);
      expect(result.cli).toBe(dpopCli);
      // `api()` keeps the classic login.
      expect(login.current).toBe(first);
      expect(result).toEqual({
        ...first,
        dpop: expect.any(Object),
        cli: dpopCli,
      });

      const saved = savedDpopLogin(cli);
      expect(saved).toEqual(result.dpop);
      expect(saved.token).toBe('token-1');
      expect(dpopTokens).toEqual([]);
      expect(await readGlobalConfig(cli.globalConfigDir)).toEqual({
        currentTeam: 'team_1',
      });
    });

    test('passes no seed options to seed.login when given none', async () => {
      const { seed, cli, options, withEnv, dpopCli } = fakes(async () =>
        fakeLogin(1)
      );
      const result = await createLogin(seed, cli).dpop({ token: 'bound' });
      expect(options).toEqual([undefined]);
      // A bound login's `cli` has the DPoP flag on too.
      expect(withEnv).toHaveBeenCalledExactlyOnceWith(DPOP_ENV);
      expect(result.cli).toBe(dpopCli);
    });

    test('a rejected seed.dpopToken saves nothing and leaves the CLI identity alone', async () => {
      const { seed, cli, actAs, withEnv } = fakes(async () => fakeLogin(1));
      const login = createLogin(
        {
          ...seed,
          dpopToken: async () => {
            throw new Error('no oauth2 factory');
          },
        },
        cli
      );
      await expect(login.dpop({ token: 'bound' })).rejects.toThrow(
        'no oauth2 factory'
      );
      expect(actAs).not.toHaveBeenCalled();
      expect(withEnv).not.toHaveBeenCalled();
      expect(login.current).toBeUndefined();
      expect(() => savedDpopLogin(cli)).toThrow(/ENOENT/);
    });

    test('a rejected seed.login saves nothing', async () => {
      const { seed, cli, actAs, withEnv } = fakes(async () => {
        throw new Error('seed failed');
      });
      const login = createLogin(seed, cli);
      await expect(login.dpop({ token: 'unbound' })).rejects.toThrow(
        'seed failed'
      );
      expect(actAs).not.toHaveBeenCalled();
      expect(withEnv).not.toHaveBeenCalled();
      expect(() => savedDpopLogin(cli)).toThrow(/ENOENT/);
    });
  });
});
