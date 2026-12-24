import type { VercelCli } from '#storm/testserver/vercel-cli';
import {
  DPOP_ENV,
  type DpopLogin,
  type LoginDpopOption,
  saveDpopLogin,
} from './dpop-login.ts';
import type {
  Login,
  LoginOptions,
  LoginProjectOption,
  LoginTeamOptions,
  Seeder,
} from './seed/seeder.ts';

/**
 * A `login.dpop()` result: `seed.login`'s, the DPoP login it saved, and a
 * `cli` that runs with the DPoP flag on.
 */
export type DpopLoginResult<
  Teams extends readonly LoginTeamOptions[] = readonly LoginTeamOptions[],
  Project extends LoginProjectOption | undefined =
    | LoginProjectOption
    | undefined,
> = Login<Teams, Project> & {
  readonly dpop: DpopLogin;
  /**
   * The `cli` fixture with `DPOP_ENV` (`__VERCEL_FF_DPOP=1`), so its runs
   * read the saved DPoP login. It shares the fixture's session: a later
   * `login()` in the test changes the identity of both.
   */
  readonly cli: VercelCli;
};

/**
 * Seeds a login with `seed.login`, then logs the CLI in as it in one step,
 * and makes it `api()`'s current login.
 *
 * - `login(options?)` passes the login's token with `--token`.
 * - `login.dpop(dpop, options?)` saves a DPoP login (`saveDpopLogin`), and
 *   `cli`'s later calls default to `auth: 'none'`. The result's `cli` runs
 *   with `__VERCEL_FF_DPOP=1`, so the CLI reads the saved login. The `cli`
 *   fixture runs with the flag off. A call can still pass the classic token
 *   with `auth: 'flag'`, or save it in `auth.json` with `auth: 'saved'`.
 *
 * `api()` always sends the classic token as `Bearer`: vercel/api rejects a
 * DPoP-bound token sent that way.
 */
export type LoginFixture = Seeder['login'] & {
  /**
   * Seeds a login and saves a DPoP login for the CLI in place of `--token`
   * (`dpop-login.ts`). The CLI's later calls pass no token. Use the result's
   * `cli` to run with the DPoP login.
   */
  dpop<
    const Teams extends readonly LoginTeamOptions[] = readonly [],
    const Project extends LoginProjectOption | undefined = undefined,
  >(
    dpop: LoginDpopOption,
    options?: LoginOptions<Teams, Project>
  ): Promise<DpopLoginResult<Teams, Project>>;
  /** The latest login, or `undefined` before the first. */
  readonly current: CurrentLogin | undefined;
};

/**
 * A login of any options, without `project`: `Login`'s default type wants a
 * project when the key is present, which `Login<[], undefined>`'s
 * `project?: undefined` is not under `exactOptionalPropertyTypes`.
 */
export type CurrentLogin = Omit<Login, 'project'>;

export function createLogin(
  seed: Pick<Seeder, 'login' | 'dpopToken'>,
  cli: Pick<VercelCli, 'actAs' | 'globalConfigDir' | 'withEnv'>
): LoginFixture {
  let current: CurrentLogin | undefined;
  const login: Seeder['login'] = async options => {
    const result = await seed.login(options);
    cli.actAs(result);
    current = result;
    return result;
  };
  const dpop: LoginFixture['dpop'] = async (option, options) => {
    const result = await seed.login(options);
    const saved = await saveDpopLogin(seed, cli, result, option);
    cli.actAs(result, { auth: 'none' });
    current = result;
    return { ...result, dpop: saved, cli: cli.withEnv(DPOP_ENV) };
  };
  // A getter, so `current` reads the latest login on every access.
  return Object.defineProperty(Object.assign(login, { dpop }), 'current', {
    get: () => current,
  }) as LoginFixture;
}
