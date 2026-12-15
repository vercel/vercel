import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe } from 'vitest';
import { SAVED_TEAM } from '../../../src/saved-team.ts';
import {
  expectApiWrites,
  jsonBody,
  requestLines,
} from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';
import { DPOP_CREDENTIALS_FILE, DPOP_ENV } from '../../../src/dpop-login.ts';
import { expectDpopLoginUnchanged, readDpopLoginText } from './dpop-setup.ts';

// The opt-in DPoP login (`__VERCEL_FF_DPOP=1`, RFC 9449) with a classic
// token: which saved login the flag selects, that `--token` wins over it,
// what Testserver answers a DPoP request, and when the CLI resends a rejected
// one.
//
// A test logs in with `login.dpop(...)` in one step: it saves the DPoP login,
// and later runs pass no token. The result's `cli` runs with
// `__VERCEL_FF_DPOP=1`; the `cli` fixture runs with the flag off.
// src/dpop-login.ts says how the login is saved, and why no test refreshes it
// or logs out. A test that checks which login the CLI reads changes one run
// only: `auth: 'flag'` passes the classic token with `--token`, and
// `auth: 'saved'` saves it in `auth.json`.
//
// The DPoP logins here hold a classic token, or one Testserver doesn't know.
// vercel/api rejects a classic token under the `DPoP` scheme (`unbound_token_as_dpop`, `enforceSenderConstraint` in
// `packages/user-auth/sender-constraint.ts`). The tests that need a bound
// token are in dpop-bound-token.test.ts.
//
// A proxy record keeps the name of each request header (`requestHeaders`).
// It hides the value of each header that can hold a secret, and shows the
// scheme of `authorization`, as `DPoP <token>` or `Bearer <token>`. So these
// tests check the scheme, and that a `dpop` proof header was sent. What a
// proof holds, and nonces, are covered by the unit tests in
// internals/cli-core (test/unit/util/login/dpop.test.ts) and packages/client
// (tests/unit.auth-headers.test.ts).

describe('whoami with a DPoP login', () => {
  describe('the flag selects the login', () => {
    test('with the flag, a login only in auth.json is logged out', async ({
      login,
      cli,
    }) => {
      await login();
      const r = await cli.run(['whoami'], { ...SAVED_TEAM, env: DPOP_ENV });
      expect(r.exitCode, r.stderr).toBe(1);
      expect(r.stderr).toContain('Logged out.');
      expect(r.stdout).toBe('');
      expect(r.requests).toEqual([]);
      expect(existsSync(join(cli.globalConfigDir, DPOP_CREDENTIALS_FILE))).toBe(
        false
      );
    });

    test('without the flag, a login only in credentials.json is logged out', async ({
      login,
      cli,
    }) => {
      await login.dpop({ token: 'unbound' });
      const before = readDpopLoginText(cli);

      // No `env`: the flag is off.
      const r = await cli.run(['whoami']);
      expect(r.exitCode, r.stderr).toBe(1);
      expect(r.stderr).toContain('Logged out.');
      expect(r.stdout).toBe('');
      expect(r.requests).toEqual([]);
      expectDpopLoginUnchanged(cli, before);
    });

    test('without the flag, auth.json is used and credentials.json is left alone', async ({
      login,
      cli,
    }) => {
      // A token Testserver doesn't know: a run that read it would get a 401.
      const { user } = await login.dpop({ token: 'unknown' });
      const before = readDpopLoginText(cli);

      // The classic token, saved in auth.json, with the flag off.
      const r = await cli.run(['whoami'], SAVED_TEAM);
      expect(r.exitCode, r.stderr).toBe(0);
      expect(r.stdout).toBe(`${user.username}\n`);
      expect(requestLines(r.requests)).toEqual(['GET /v2/user 200']);
      expectDpopLoginUnchanged(cli, before);
    });
  });

  test('--token wins over a saved DPoP login and leaves it alone', async ({
    login,
  }) => {
    // A token Testserver doesn't know: a run that read it would get a 401.
    const { user, cli } = await login.dpop({ token: 'unknown' });
    const before = readDpopLoginText(cli);

    // `auth: 'flag'` passes the classic token with `--token`, which the CLI
    // sends as `Bearer`, with no proof. The flag is on.
    const r = await cli.run(['whoami'], { auth: 'flag', scope: null });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toBe(`${user.username}\n`);
    expect(requestLines(r.requests)).toEqual(['GET /v2/user 200']);
    const sent = r.requests[0]?.requestHeaders;
    expect(sent?.authorization).toBe('Bearer <token>');
    expect(sent).not.toHaveProperty('dpop');
    expectDpopLoginUnchanged(cli, before);
  });

  test('Testserver rejects a classic token sent as DPoP, and the CLI does not resend', async ({
    login,
  }) => {
    const { cli } = await login.dpop({ token: 'unbound' });
    const before = readDpopLoginText(cli);

    const r = await cli.run(['whoami']);
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stdout).toBe('');
    // vercel/api's 401 `invalid_token` gets no resend: only a nonce or a
    // clock challenge does.
    expect(requestLines(r.requests)).toEqual(['GET /v2/user 401']);
    expectApiWrites(r, []);
    // The CLI sent the `DPoP` scheme, with a proof.
    const sent = r.requests[0]?.requestHeaders;
    expect(sent?.authorization).toBe('DPoP <token>');
    expect(sent).toHaveProperty('dpop');
    // `enforceSenderConstraint`'s answer (`unbound_token_as_dpop`). A server
    // that didn't take the `DPoP` scheme would answer 403 "The request is
    // missing an authentication token" (`credentialFromRequest`).
    expect(jsonBody(r.requests[0]?.responseBody)).toEqual({
      error: { code: 'unauthorized', message: 'Not authorized' },
    });
    expect(r.stderr).toContain('Error: Not authorized');
    // A 401 doesn't remove the login.
    expectDpopLoginUnchanged(cli, before);
  });

  // The CLI resends a request once when the server rejects its proof for
  // something a new proof fixes (`shouldResendDpopRequest`,
  // packages/client/src/utils/dpop.ts). Testserver doesn't send those
  // challenges for a classic token, so a fault rule answers the first
  // `GET /v2/user` with one; the resend reaches Testserver, which rejects the
  // classic token. dpop-bound-token.test.ts has the real nonce challenge.
  describe('resends', () => {
    test('once after a use_dpop_nonce challenge', async ({ login, proxy }) => {
      const { cli } = await login.dpop({ token: 'unbound' });
      proxy.fault({
        method: 'GET',
        path: '/v2/user',
        action: 'respond',
        response: {
          status: 401,
          headers: {
            'www-authenticate': 'DPoP error="use_dpop_nonce"',
            'dpop-nonce': 'storm-nonce-1',
          },
          body: {
            error: {
              code: 'use_dpop_nonce',
              message: 'Resource server requires nonce in DPoP proof',
            },
          },
        },
      });

      const r = await cli.run(['whoami']);
      expect(r.exitCode, r.stderr).toBe(1);
      expect(requestLines(r.requests)).toEqual([
        'GET /v2/user 401',
        'GET /v2/user 401',
      ]);
      expect(r.requests.map(req => req.fault?.action)).toEqual([
        'respond',
        undefined,
      ]);
      // The resend is a DPoP request too.
      expect(r.requests.map(req => req.requestHeaders.authorization)).toEqual([
        'DPoP <token>',
        'DPoP <token>',
      ]);
    });

    test('once after invalid_dpop_proof from a server whose clock is off', async ({
      login,
      proxy,
    }) => {
      const { cli } = await login.dpop({ token: 'unbound' });
      // Ten minutes ahead: past the 30 seconds the CLI allows.
      const serverDate = new Date(Date.now() + 10 * 60_000).toUTCString();
      proxy.fault({
        method: 'GET',
        path: '/v2/user',
        action: 'respond',
        response: {
          status: 401,
          headers: {
            'www-authenticate': 'DPoP error="invalid_dpop_proof"',
            date: serverDate,
          },
          body: {
            error: {
              code: 'invalid_dpop_proof',
              message: 'DPoP proof is not valid',
            },
          },
        },
      });

      const r = await cli.run(['whoami']);
      expect(r.exitCode, r.stderr).toBe(1);
      expect(requestLines(r.requests)).toEqual([
        'GET /v2/user 401',
        'GET /v2/user 401',
      ]);
      expect(r.requests.map(req => req.fault?.action)).toEqual([
        'respond',
        undefined,
      ]);
      // The resend is a DPoP request too.
      expect(r.requests.map(req => req.requestHeaders.authorization)).toEqual([
        'DPoP <token>',
        'DPoP <token>',
      ]);
    });

    test('never for a Bearer login', async ({ login, cli, proxy }) => {
      await login();
      proxy.fault({
        method: 'GET',
        path: '/v2/user',
        action: 'respond',
        response: {
          status: 401,
          headers: {
            'www-authenticate': 'DPoP error="use_dpop_nonce"',
            'dpop-nonce': 'storm-nonce-1',
          },
          body: {
            error: {
              code: 'use_dpop_nonce',
              message: 'Resource server requires nonce in DPoP proof',
            },
          },
        },
      });

      const r = await cli.run(['whoami'], SAVED_TEAM);
      expect(r.exitCode, r.stderr).toBe(1);
      expect(requestLines(r.requests)).toEqual(['GET /v2/user 401']);
      expect(r.requests[0]?.requestHeaders.authorization).toBe(
        'Bearer <token>'
      );
    });
  });
});
