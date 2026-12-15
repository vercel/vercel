import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { VercelCli } from '#storm/testserver/vercel-cli';
import { saveCurrentTeam } from './saved-team.ts';
import type { Seeder } from './seed/seeder.ts';

// The opt-in DPoP login (RFC 9449 sender-constrained tokens), as
// `login.dpop(...)` saves it (`login.ts`).
//
// `__VERCEL_FF_DPOP=1` (`isDpopLoginEnabled`, src/util/dpop.ts in
// internals/cli-core) is the only gate. With it set, the CLI reads its login
// only from `credentials.json` in the global config dir, and only when that
// login has a `dpop` key. Without it, the CLI reads only `auth.json`. storm's
// driver knows only `auth.json`, so this file writes `credentials.json`.
//
// The OAuth issuer is fixed to https://vercel.com (src/util/oauth.ts), whatever
// `--api` says. A refresh or a revocation would reach production. So a saved
// login here never has a `refreshToken`, and its `expiresAt` is an hour away.
// The CLI refreshes a login only once `expiresAt` has passed
// (`isValidAccessToken`, src/util/client.ts). No test may run `login` or
// `logout`.

/**
 * The environment that turns on the DPoP login. The `cli` that
 * `login.dpop(...)` returns already runs with it. Pass it on one call only to
 * turn the flag on without a DPoP login: `cli.run(args, { env: DPOP_ENV })`.
 * A call without it runs with the flag off, so the CLI reads only `auth.json`.
 */
export const DPOP_ENV = { __VERCEL_FF_DPOP: '1' } as const;

/** The file a DPoP login is saved in (`getDpopAuthConfigFilePath`). */
export const DPOP_CREDENTIALS_FILE = 'credentials.json';

/**
 * The key a DPoP login signs its proofs with, as the CLI saves it
 * (`DpopPrivateKey` in packages/cli-config). The CLI can also keep the key in
 * a security chip. Here it is always a software key: a P-256 private JWK.
 */
export interface DpopPrivateKey {
  readonly kty: 'EC';
  readonly crv: 'P-256';
  readonly x: string;
  readonly y: string;
  readonly d: string;
}

/**
 * A saved DPoP login: `credentials.json` as `vercel login` leaves it
 * (`saveDeviceCodeTokens`, src/commands/login/future.ts in internals/cli-core),
 * with no `refreshToken` and no `userId`.
 */
export interface DpopLogin {
  /** The access token, sent as `Authorization: DPoP <token>`. */
  readonly token: string;
  /** Seconds since the epoch the token expires at. */
  readonly expiresAt: number;
  readonly dpop: { readonly key: DpopPrivateKey };
}

/**
 * The DPoP login `login.dpop(...)` saves. `token` says which token it holds:
 *
 * - `'bound'`: a CLI app token bound to the saved key (`seed.dpopToken`, in
 *   `src/seed/seeder.ts`). With `key: 'mismatched'`, the saved key isn't the
 *   bound one, so the server rejects the proof (`jkt_mismatch`).
 * - `'unbound'`: the login's classic token. It isn't bound to the key, so a
 *   server that enforces DPoP rejects it (`unbound_token_as_dpop`).
 * - `'unknown'`: a token Testserver doesn't know. A run that reads it gets a
 *   401, so a test can show that a run didn't read it.
 */
export type LoginDpopOption =
  | {
      readonly token: 'bound';
      /**
       * The key the login saves: the bound key (the default), or another key,
       * whose thumbprint doesn't match the token's (`jkt_mismatch`).
       */
      readonly key?: 'bound' | 'mismatched';
    }
  | { readonly token: 'unbound' | 'unknown'; readonly key?: never };

/** The token a `token: 'unknown'` DPoP login holds. */
const UNKNOWN_DPOP_TOKEN = 'dpop_token_testserver_does_not_know';

/** How long a saved DPoP login counts as valid: an hour, as the CLI app's tokens. */
const DPOP_LOGIN_TTL_SECONDS = 60 * 60;

/**
 * A new software P-256 key, as `vercel login` makes one without a security
 * chip (`createSoftwareDpopKey`, src/util/dpop.ts in internals/cli-core).
 */
function createSoftwareDpopKey(): DpopPrivateKey {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x, y, d } = privateKey.export({ format: 'jwk' });
  if (!x || !y || !d) throw new Error('P-256 JWK export lacks x, y or d');
  return { kty: 'EC', crv: 'P-256', x, y, d };
}

/**
 * A DPoP login that holds `token`, a token that isn't bound to `key`: the
 * login's classic token, or `UNKNOWN_DPOP_TOKEN`. It expires in an hour.
 */
function unboundDpopLogin(token: string, key: DpopPrivateKey): DpopLogin {
  return {
    token,
    expiresAt: Math.floor(Date.now() / 1000) + DPOP_LOGIN_TTL_SECONDS,
    dpop: { key },
  };
}

/** The login fields `saveDpopLogin` needs from a seeded login. */
export interface DpopSeededLogin {
  readonly user: { readonly id: string };
  readonly team: { readonly id: string };
  readonly token: { readonly secretString: string };
}

/**
 * The DPoP login `option` asks for, for `login`: a new software key, and the
 * token `option.token` names. A `'bound'` token is seeded, bound to that key.
 */
async function dpopLoginFor(
  seed: Pick<Seeder, 'dpopToken'>,
  login: DpopSeededLogin,
  option: LoginDpopOption
): Promise<DpopLogin> {
  const key = createSoftwareDpopKey();
  switch (option.token) {
    case 'bound': {
      const bound = await seed.dpopToken({ user: login.user, key });
      // `'mismatched'` saves another key, so the server rejects its proofs.
      const saved = option.key === 'mismatched' ? createSoftwareDpopKey() : key;
      return { ...bound, dpop: { key: saved } };
    }
    case 'unbound':
      return unboundDpopLogin(login.token.secretString, key);
    case 'unknown':
      return unboundDpopLogin(UNKNOWN_DPOP_TOKEN, key);
  }
}

/**
 * Create and save the DPoP login `option` asks for, as `vercel login` saves
 * one: choose or seed the token, write `credentials.json` (mode `0600`), and
 * save `login.team` as `currentTeam` in `config.json`, which replaces that
 * file. If `seed.dpopToken` rejects, nothing is written.
 */
export async function saveDpopLogin(
  seed: Pick<Seeder, 'dpopToken'>,
  cli: Pick<VercelCli, 'globalConfigDir'>,
  login: DpopSeededLogin,
  option: LoginDpopOption
): Promise<DpopLogin> {
  const saved = await dpopLoginFor(seed, login, option);
  mkdirSync(cli.globalConfigDir, { recursive: true });
  writeFileSync(
    join(cli.globalConfigDir, DPOP_CREDENTIALS_FILE),
    `${JSON.stringify(saved, null, 2)}\n`,
    { mode: 0o600 }
  );
  await saveCurrentTeam(cli, login.team);
  return saved;
}
