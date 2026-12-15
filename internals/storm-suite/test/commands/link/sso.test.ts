import { describe } from 'vitest';
import { listFiles } from '../../../src/files.ts';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites, jsonBody, statusOf } from '../../../src/requests.ts';
import { expect, type ProxyRequestRecord, test } from '../../../src/test.ts';
import {
  expectLinked,
  parseActionRequired,
  projectDir,
  projectRequests,
} from './setup.ts';

// `vercel link` for a user whose teams include a SAML-enforced one. The token
// is user-wide (`login({ token: 'user' })`) with no SAML scope, so the
// API lists the SSO team as limited and refuses team-scoped requests with a
// SAML 403. The fixture always passes `--token`, so the CLI's re-login
// (src/util/login/reauthenticate.ts) fails fast with an error instead of
// starting the device flow.
//
// Ports from test/unit/commands/link/index.test.ts: "should never query
// other teams (including SAML-limited) under --yes", and a rewrite of
// "should select a team that requires SSO before project discovery", whose
// mock serves a project read the real API refuses.

const SAML_ERROR = (slug: string) =>
  `SAML re-authentication is required for ${slug} scope, but the token provided via \`--token\` does not have access.`;

/** The run's 403s, which should all be the API's SAML refusal for `team`. */
function expectOnlySamlRefusals(
  requests: readonly ProxyRequestRecord[],
  team: { id: string; slug: string }
): ProxyRequestRecord[] {
  const refusals = requests.filter(r => statusOf(r) === 403);
  expect(refusals.length).toBeGreaterThan(0);
  for (const refusal of refusals) {
    expect(jsonBody(refusal.responseBody)).toMatchObject({
      error: {
        code: 'forbidden',
        saml: true,
        teamId: team.id,
        scope: team.slug,
        enforced: true,
      },
    });
  }
  return refusals;
}

describe('link with an SSO team', () => {
  test('fails with the re-login error for --scope <sso team>', async ({
    login,
    seed,
    cli,
    tmpDir,
  }) => {
    const {
      teams: [sso],
    } = await login({
      token: 'user',
      teams: [{ prefix: 'sso', saml: true }],
    });
    const name = uniqueName('link-sso-scope');
    await seed.project({ team: sso, name });
    const cwd = projectDir(tmpDir(), name);

    const r = await cli.run(['link', '--yes', '--scope', sso.slug], { cwd });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(SAML_ERROR(sso.slug));
    // The scope lookup, not a project read, gets the SAML 403: `link`
    // resolves `--scope` before any project discovery.
    const refusals = expectOnlySamlRefusals(r.requests, sso);
    expect(refusals.map(q => q.path)).toEqual([`/teams/${sso.slug}`]);
    expect(projectRequests(r.requests)).toEqual([]);
    // Suspected bug, pinned as printed today: an expected re-login error
    // framed as an unexpected crash, with a stack trace and a Sentry report.
    // https://github.com/vercel/vercel-internal/issues/2218
    expect(r.stderr).toContain('An unexpected error occurred!');
    expect(r.stderr).toContain('at reauthenticate');
    expect(r.stdout).toBe('');
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual([]);
  });

  test('lists the SSO team as a --scope choice under --non-interactive', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const {
      team,
      teams: [open, sso],
    } = await login({
      token: 'user',
      teams: [{ prefix: 'open' }, { prefix: 'sso', saml: true }],
    });
    const cwd = projectDir(tmpDir(), uniqueName('link-sso-choice'));

    const r = await cli.run(['link', '--non-interactive'], {
      cwd,
      scope: null,
    });
    expect(r.exitCode, r.stderr).toBe(1);
    const payload = parseActionRequired(r.stdout);
    expect(payload.reason).toBe('missing_scope');
    // Suspected bug, pinned as today: limited teams stay in `choices` and
    // `next`, and following `next` for the SSO team fails.
    // https://github.com/vercel/vercel-internal/issues/2219
    expect(payload.choices.map(c => c.name).sort()).toEqual(
      [team.slug, open.slug, sso.slug].sort()
    );
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual([]);
  });

  test('shows the SSO team locked and searches only the chosen team under --yes', async ({
    login,
    seed,
    cli,
    tmpDir,
  }) => {
    const {
      teams: [open, sso],
    } = await login({
      token: 'user',
      teams: [{ prefix: 'open' }, { prefix: 'sso', saml: true }],
    });
    const name = uniqueName('link-sso-yes');
    const project = await seed.project({ team: open, name });
    const cwd = projectDir(tmpDir(), name);

    // `--yes` answers confirmations, not the team question.
    const r = await cli.interact(
      ['link', '--yes'],
      { cwd, scope: null, terminal: true },
      async session => {
        await session.waitFor('Which team?');
        session.type(open.slug);
        await session.waitFor(`❯ ${open.name} (${open.slug})`);
        session.press('enter');
      }
    );

    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(`${sso.name} (${sso.slug}) 🔒`);
    expect(r.requests.map(req => req.query.teamId)).not.toContain(sso.id);
    expectApiWrites(r, []);
    expectLinked(cwd, {
      orgId: open.id,
      projectId: project.id,
      projectName: name,
    });
  });

  test('fails with the re-login error when the SSO team is picked', async ({
    login,
    seed,
    cli,
    tmpDir,
  }) => {
    const {
      teams: [, sso],
    } = await login({
      token: 'user',
      teams: [{ prefix: 'open' }, { prefix: 'sso', saml: true }],
    });
    const name = uniqueName('link-sso-pick');
    await seed.project({ team: sso, name });
    const cwd = projectDir(tmpDir(), name);

    const r = await cli.interact(
      ['link'],
      { cwd, scope: null, terminal: true },
      async session => {
        await session.waitFor('Which team?');
        // Suspected bug, pinned as today: the locked team can be selected even
        // though it can only fail under `--token`.
        // https://github.com/vercel/vercel-internal/issues/2219
        session.type(sso.slug);
        await session.waitFor(`❯ ${sso.name} (${sso.slug}) 🔒`);
        session.press('enter');
      }
    );

    expect(r.exitCode, r.stderr).toBe(1);
    const { stderr } = r;
    expect(stderr).toContain(SAML_ERROR(sso.slug));
    // Discovery in the chosen team gets the SAML 403.
    const refusals = expectOnlySamlRefusals(r.requests, sso);
    expect(refusals.map(q => q.path)).toEqual([`/v9/projects/${name}`]);
    // Suspected bug, pinned as printed today: crash framing, a stack trace
    // and a Sentry report. https://github.com/vercel/vercel-internal/issues/2218
    expect(stderr).toContain('An unexpected error occurred in link');
    expect(stderr).toContain('at reauthenticate');
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual([]);
  });
});
