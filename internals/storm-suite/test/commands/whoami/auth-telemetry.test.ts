import { describe } from 'vitest';
import { SAVED_TEAM } from '../../../src/saved-team.ts';
import {
  commandTraceTags,
  TELEMETRY_DEBUG_ENV,
} from '../../../src/telemetry.ts';
import { expect, test } from '../../../src/test.ts';

// The `auth` and `dpop_challenge` tags of the command span
// (src/util/telemetry/command-trace.ts): what a command authenticated with,
// and the DPoP challenge that ended a request of a failed command. The DPoP
// logins are the ones of dpop-bound-token.test.ts.

describe('whoami telemetry by login', () => {
  test('a saved login without DPoP is recorded as `login`', async ({
    login,
    cli,
  }) => {
    await login();

    // The fixture passes `--token` by default, which is recorded as `token`.
    const r = await cli.run(['whoami'], {
      ...SAVED_TEAM,
      env: TELEMETRY_DEBUG_ENV,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    const tags = commandTraceTags(r.stderr);
    expect(tags).toMatchObject({ auth: 'login', outcome: 'success' });
    expect(tags).not.toHaveProperty('dpop_challenge');
  });

  test('a DPoP login is recorded as `dpop`', async ({ login }) => {
    const { cli } = await login.dpop({ token: 'bound' });

    const r = await cli.run(['whoami'], { env: TELEMETRY_DEBUG_ENV });
    expect(r.exitCode, r.stderr).toBe(0);
    const tags = commandTraceTags(r.stderr);
    expect(tags).toMatchObject({ auth: 'dpop', outcome: 'success' });
    expect(tags).not.toHaveProperty('dpop_challenge');
  });

  test('a refused proof is recorded with its challenge', async ({ login }) => {
    // The login signs with a key the token isn't bound to (`jkt_mismatch`).
    const { cli } = await login.dpop({ token: 'bound', key: 'mismatched' });

    const r = await cli.run(['whoami'], { env: TELEMETRY_DEBUG_ENV });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(commandTraceTags(r.stderr)).toMatchObject({
      auth: 'dpop',
      outcome: 'failure',
      dpop_challenge: 'invalid_token',
    });
  });

  test('a bound token passed with --token is recorded as `token`, with its challenge', async ({
    login,
  }) => {
    const { dpop, cli } = await login.dpop({ token: 'bound' });

    const r = await cli.run(['whoami'], {
      auth: 'flag',
      as: dpop.token,
      scope: null,
      env: TELEMETRY_DEBUG_ENV,
    });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(commandTraceTags(r.stderr)).toMatchObject({
      auth: 'token',
      outcome: 'failure',
      dpop_challenge: 'invalid_token',
    });
  });
});
