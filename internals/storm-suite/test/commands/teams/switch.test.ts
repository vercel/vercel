import { describe } from 'vitest';
import { readGlobalConfig } from '#storm/testserver/vercel-cli';
import { uniqueName } from '../../../src/names.ts';
import { writeLink } from '../../../src/project-link.ts';
import { expectApiWrites, jsonBody } from '../../../src/requests.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
} from '../../../src/telemetry.ts';
import { expect, type ProxyRequestRecord, test } from '../../../src/test.ts';

// `vercel teams switch` (src/commands/teams/switch.ts) for a user on three
// teams: the main team, an ordinary team and a SAML-enforced team. The token
// is user-wide (`login({ token: 'user' })`), as `vercel login` gives:
// it opens every team that doesn't enforce SAML, and the SAML team shows as
// limited unless the token has a SAML scope for it. The fixture's default
// `--scope <main slug>` makes the main team current. The fixture always
// passes `--token`, so a re-login (src/util/login/reauthenticate.ts) fails
// fast instead of starting the device flow. The last test of that block uses
// the default team-scoped token instead.
//
// The second block switches by slug without a prompt. The picker is in
// switch-picker.test.ts and the `--non-interactive` and agent runs in
// switch-non-interactive.test.ts. Ports test/unit/commands/teams/switch.test.ts.
// Not ported: switching to and from a personal account, since the factories
// seed only northstar users, who have none.

/** The team's entry in the run's `GET /teams` response. */
function listedTeam(
  r: { requests: readonly ProxyRequestRecord[] },
  teamId: string
): Record<string, unknown> | undefined {
  for (const req of r.requests) {
    if (req.method !== 'GET' || !/^\/v\d+\/teams$/.test(req.path)) continue;
    const body = jsonBody(req.responseBody) as {
      teams?: Record<string, unknown>[];
    };
    const team = body?.teams?.find(t => t.id === teamId);
    if (team) return team;
  }
  return undefined;
}

describe('teams switch with several teams', () => {
  test('switches to an ordinary team', async ({ login, cli }) => {
    const {
      teams: [open],
    } = await login({
      token: 'user',
      teams: [{ prefix: 'open' }, { prefix: 'sso', saml: true }],
    });

    const r = await cli.run(['teams', 'switch', open.slug], {
      env: TELEMETRY_DEBUG_ENV,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(
      `The team ${open.name} (${open.slug}) is now active!`
    );
    expectApiWrites(r, []);
    expectTelemetryEvents(r, [
      { key: 'subcommand:switch', value: 'switch' },
      { key: 'argument:slug', value: '[REDACTED]' },
    ]);
    expect((await readGlobalConfig(cli.globalConfigDir))?.currentTeam).toBe(
      open.id
    );
  });

  test('refuses the SSO team without a SAML-scoped token', async ({
    login,
    cli,
  }) => {
    const {
      teams: [, sso],
    } = await login({
      token: 'user',
      teams: [{ prefix: 'open' }, { prefix: 'sso', saml: true }],
    });

    const r = await cli.run(['teams', 'switch', sso.slug]);
    expect(r.exitCode, r.stderr).toBe(1);
    // The seed took effect: the API lists the team as limited by SAML.
    expect(listedTeam(r, sso.id)).toMatchObject({
      limited: true,
      limitedBy: ['scope'],
      saml: { enforced: true, connection: { state: 'active' } },
    });
    // "SAML" means `enforced` came from the real /teams response.
    expect(r.stderr).toContain(
      `SAML re-authentication is required for ${sso.slug} scope, but the token provided via \`--token\` does not have access.`
    );
    // Suspected bug, pinned as printed today: an expected re-login error
    // framed as an unexpected crash, with a stack trace and a Sentry report.
    // https://github.com/vercel/vercel-internal/issues/2218
    expect(r.stderr).toContain('An unexpected error occurred in teams');
    expect(r.stderr).toContain('at reauthenticate');
    expect(r.stdout).toBe('');
    expectApiWrites(r, []);
    expect(r.requests.some(req => req.query.teamId === sso.id)).toBe(false);
    expect((await readGlobalConfig(cli.globalConfigDir))?.currentTeam).not.toBe(
      sso.id
    );
  });

  test('switches to the SSO team with a SAML-scoped token', async ({
    login,
    cli,
  }) => {
    const {
      teams: [, sso],
    } = await login({
      token: 'user',
      teams: [
        { prefix: 'open' },
        { prefix: 'sso', saml: true, samlScope: true },
      ],
    });

    const r = await cli.run(['teams', 'switch', sso.slug]);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(listedTeam(r, sso.id)?.limited).toBeFalsy();
    expect(r.stderr).toContain(
      `The team ${sso.name} (${sso.slug}) is now active!`
    );
    expect(r.stderr).not.toContain('re-authentication');
    expectApiWrites(r, []);
    expect((await readGlobalConfig(cli.globalConfigDir))?.currentTeam).toBe(
      sso.id
    );
  });

  test('switches to another team with a token scoped to the main team', async ({
    login,
    cli,
  }) => {
    const {
      teams: [open],
    } = await login({ teams: [{ prefix: 'open' }] });

    const r = await cli.run(['teams', 'switch', open.slug]);
    expect(r.exitCode, r.stderr).toBe(0);
    // vercel/api doesn't limit the user's other teams for a team-scoped
    // token: `getTeamAccessLimitedState` (packages/user-auth/team-limited.ts)
    // returns early when the user can read the team, before the token's
    // `teamId` is checked.
    expect(listedTeam(r, open.id)?.limited).toBe(false);
    expect(r.stderr).toContain(
      `The team ${open.name} (${open.slug}) is now active!`
    );
    expectApiWrites(r, []);
    expect((await readGlobalConfig(cli.globalConfigDir))?.currentTeam).toBe(
      open.id
    );
  });
});

const STALE_LINK =
  'This directory is linked to a project under a different team/scope';

describe('teams switch by slug', () => {
  test('refuses the user’s personal account', async ({ login, cli }) => {
    const { user } = await login();
    const r = await cli.run(['teams', 'switch', user.username]);
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(
      'You cannot set your Personal Account as the scope.'
    );
    expectApiWrites(r, []);
    expect(
      (await readGlobalConfig(cli.globalConfigDir))?.currentTeam
    ).toBeUndefined();
  });

  test('switches to the team whose slug is the username', async ({
    login,
    seed,
    cli,
  }) => {
    await login();
    const username = uniqueName('zulu');
    const user = await seed.user({ username, team: { slug: username } });
    const other = await seed.team({ owner: user });
    const token = await seed.token({ user });

    const r = await cli.run(['teams', 'switch', username], {
      as: token,
      scope: other,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(
      `Success! The team ${user.defaultTeam.name} (${username}) is now active!`
    );
    expect((await readGlobalConfig(cli.globalConfigDir))?.currentTeam).toBe(
      user.defaultTeam.id
    );
  });

  test('warns when the directory is linked to another team', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const {
      team,
      teams: [other],
    } = await login({ teams: [{ prefix: 'other' }] });

    const elsewhere = tmpDir();
    writeLink(elsewhere, { orgId: team.id, projectId: 'prj_linked' });
    const r = await cli.run(['teams', 'switch', other.slug], {
      cwd: elsewhere,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(
      `The team ${other.name} (${other.slug}) is now active!`
    );
    expect(r.stderr).toContain(STALE_LINK);

    const here = tmpDir();
    writeLink(here, { orgId: other.id, projectId: 'prj_linked' });
    const same = await cli.run(['teams', 'switch', other.slug], { cwd: here });
    expect(same.exitCode, same.stderr).toBe(0);
    expect(same.stderr).toContain(
      `The team ${other.name} (${other.slug}) is now active!`
    );
    expect(same.stderr).not.toContain(STALE_LINK);
  });
});
