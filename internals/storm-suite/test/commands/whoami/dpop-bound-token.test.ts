import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { writeLink } from '../../../src/project-link.ts';
import {
  expectApiWrites,
  jsonBody,
  requestLines,
} from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';
import { listEnv } from '../env/setup.ts';
import { expectDpopLoginUnchanged, readDpopLoginText } from './dpop-setup.ts';

// DPoP login tests with a DPoP-bound token. They rely on two parts of
// Testserver:
//
// - The `oauth2/apps` and `oauth2/dpopTokens` factories, which seed the Vercel
//   CLI's app and a token bound to a key the test gives
//   (`login.dpop({ token: 'bound' })`, `seed.dpopToken` in
//   src/seed/seeder.ts).
// - Testserver's acceptance of a proof whose `htu` is a loopback address, such
//   as the proxy's `http://127.0.0.1:<port>` (`rewriteLoopbackHtu` in
//   vercel/api's `packages/dpop/src/loopback-htu.ts`). Without it vercel/api
//   accepts only an `htu` under its own addresses, so a proof signed for the
//   proxy fails with `htu_mismatch`.
//
// The DPoP tests with a classic token are in dpop.test.ts.
//
// A test logs in with `login.dpop(...)` in one step: it seeds the bound
// token and saves the DPoP login, and later runs pass no token. The result's
// `cli` runs with `__VERCEL_FF_DPOP=1`. A test that sends a token another way
// changes one run only, with `auth: 'flag'`.

/**
 * The `htu` claim of a DPoP proof: the address the proof was signed for. A
 * proof is a JWT, so its claims are its second part, in base64url.
 */
function proofHtu(proof: string | undefined): unknown {
  const payload = proof?.split('.')[1];
  if (payload === undefined) return undefined;
  const claims = JSON.parse(
    Buffer.from(payload, 'base64url').toString('utf8')
  ) as { htu?: unknown };
  return claims.htu;
}

describe('whoami with a DPoP-bound token', () => {
  test('a bound DPoP login reads and writes across services', async ({
    login,
    api,
    tmpDir,
  }) => {
    const { user, team, project, cli } = await login.dpop(
      { token: 'bound' },
      { project: { name: uniqueName('dpop') } }
    );
    // `api()` still reads with the login's classic token.

    const whoami = await cli.run(['whoami']);
    expect(whoami.exitCode, whoami.stderr).toBe(0);
    expect(whoami.stdout).toBe(`${user.username}\n`);

    const teams = await cli.run(['teams', 'ls']);
    expect(teams.exitCode, teams.stderr).toBe(0);
    // `teams ls` prints its table to stderr.
    expect(teams.stderr).toContain(team.slug);

    const projects = await cli.run(['project', 'ls']);
    expect(projects.exitCode, projects.stderr).toBe(0);
    // Off a terminal, `project ls` prints its table to stdout.
    expect(projects.stdout).toContain(project.name);

    const created = uniqueName('dpop-created');
    const create = await cli.run(['project', 'create', created]);
    expect(create.exitCode, create.stderr).toBe(0);
    expectApiWrites(create, [
      { method: 'POST', path: '/v1/projects', body: { name: created } },
    ]);

    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });
    const envAdd = await cli.run(
      [
        'env',
        'add',
        'DPOP_GREETING',
        '--environment',
        'production',
        '--value',
        'hello',
        '--type',
        'config',
        '--yes',
      ],
      { cwd }
    );
    expect(envAdd.exitCode, envAdd.stderr).toBe(0);
    expect(await listEnv(api, project.id)).toEqual([
      expect.objectContaining({ key: 'DPOP_GREETING' }),
    ]);

    // No request was rejected, so none was resent.
    for (const r of [whoami, teams, projects, create, envAdd]) {
      expect(requestLines(r.requests)).not.toContainEqual(
        expect.stringMatching(/ 401$/)
      );
    }
  });

  test('a bound token passed with --token is rejected as Bearer', async ({
    login,
  }) => {
    const { dpop, cli } = await login.dpop({ token: 'bound' });

    // `--token` always sends `Bearer`, which vercel/api refuses for a bound
    // token (`bound_token_as_bearer`).
    const r = await cli.run(['whoami'], {
      auth: 'flag',
      as: dpop.token,
      scope: null,
    });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(requestLines(r.requests)).toEqual(['GET /v2/user 401']);
    expect(r.requests[0]?.requestHeaders.authorization).toBe('Bearer <token>');
    // vercel/api answers every sender-check failure with the same body.
    expect(jsonBody(r.requests[0]?.responseBody)).toEqual({
      error: { code: 'unauthorized', message: 'Not authorized' },
    });
  });

  test('a proof from another key is rejected without a resend', async ({
    login,
  }) => {
    // The login signs with a key the token isn't bound to (`jkt_mismatch`).
    const { cli } = await login.dpop({ token: 'bound', key: 'mismatched' });
    const before = readDpopLoginText(cli);

    const r = await cli.run(['whoami']);
    expect(r.exitCode, r.stderr).toBe(1);
    expect(requestLines(r.requests)).toEqual(['GET /v2/user 401']);
    const sent = r.requests[0]?.requestHeaders;
    expect(sent?.authorization).toBe('DPoP <token>');
    expect(sent).toHaveProperty('dpop');
    // vercel/api answers every sender-check failure with the same body.
    expect(jsonBody(r.requests[0]?.responseBody)).toEqual({
      error: { code: 'unauthorized', message: 'Not authorized' },
    });
    expectDpopLoginUnchanged(cli, before);
  });

  // Flag control already exists: storm's adapter sets a container's feature
  // flags (`featureFlags`), and vercel/api reads `dpop-nonce-mode` with an
  // empty context, which the `all` client answers.
  describe('with dpop-nonce-mode required', () => {
    test.override({
      featureFlags: { all: { 'dpop-nonce-mode': 'required' } },
    });

    test('answers the server nonce challenge and succeeds', async ({
      login,
    }) => {
      const { user, cli } = await login.dpop({ token: 'bound' });

      const r = await cli.run(['whoami']);
      expect(r.exitCode, r.stderr).toBe(0);
      expect(r.stdout).toBe(`${user.username}\n`);
      // The first proof has no nonce; the server answers `use_dpop_nonce`
      // with one, and the CLI resends once with it.
      expect(requestLines(r.requests)).toEqual([
        'GET /v2/user 401',
        'GET /v2/user 200',
      ]);
      expect(r.requests[0]?.responseHeaders).toHaveProperty('dpop-nonce');
      expect(r.requests.map(req => req.requestHeaders.authorization)).toEqual([
        'DPoP <token>',
        'DPoP <token>',
      ]);
    });
  });

  // A proxy record shows the value of a default list of standard headers,
  // and the scheme of `authorization`, which dpop.test.ts checks. It hides
  // the value of each other header. `dpop` is not a default, so this test
  // adds it with `recordHeaders` to read the proof. A proof is signed for one
  // request, and does not hold the token. The test asserts on the address it
  // reads from the proof, never on the proof, so a failure prints no proof.
  describe('with the dpop header recorded', () => {
    test.override({ recordHeaders: ['dpop'] });

    // Testserver accepts a proof for any loopback port. So it can't catch a
    // CLI that signs a proof for an address other than the one it calls. This
    // test does.
    test('signs the proof for the address it calls', async ({
      login,
      proxy,
    }) => {
      const { user, cli } = await login.dpop({ token: 'bound' });

      const r = await cli.run(['whoami']);
      expect(r.exitCode, r.stderr).toBe(0);
      expect(r.stdout).toBe(`${user.username}\n`);
      expect(requestLines(r.requests)).toEqual(['GET /v2/user 200']);
      const sent = r.requests[0]?.requestHeaders;
      expect(sent?.authorization).toBe('DPoP <token>');
      // The CLI called the proxy, and signed for the proxy's address.
      expect(proofHtu(sent?.dpop)).toBe(`${proxy.url}/v2/user`);
    });
  });
});
