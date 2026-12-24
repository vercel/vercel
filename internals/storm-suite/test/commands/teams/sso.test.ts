import { describe } from 'vitest';
import { expectApiWrites } from '../../../src/requests.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
} from '../../../src/telemetry.ts';
import { expect, test } from '../../../src/test.ts';

// `vercel teams sso` (src/commands/teams/sso.ts): the current team's SAML
// settings, for an ordinary team and for a SAML-enforced one the token has a
// SAML scope for. Ports test/unit/commands/teams/sso.test.ts.

describe('teams sso', () => {
  test('says when the team has no SAML configuration', async ({
    login,
    cli,
  }) => {
    const { team } = await login();
    const r = await cli.run(['teams', 'sso'], { env: TELEMETRY_DEBUG_ENV });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(`Team ${team.name} (${team.slug})`);
    expect(r.stderr).toContain(
      'No SAML configuration on this team (or not visible to your token).'
    );
    expectApiWrites(r, []);
    expectTelemetryEvents(r, [{ key: 'subcommand:sso', value: 'sso' }]);
  });

  test('prints the SAML settings of a SAML-enforced team', async ({
    login,
    cli,
  }) => {
    const {
      teams: [sso],
    } = await login({
      token: 'user',
      teams: [{ prefix: 'sso', saml: true, samlScope: true }],
    });
    const r = await cli.run(['teams', 'sso'], { scope: sso });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(`Team ${sso.name} (${sso.slug})`);
    expect(r.stderr).toContain('SAML enforced: true');
    expect(r.stderr).toContain('Connection state: active');
  });

  test('prints the settings as JSON', async ({ login, cli }) => {
    const {
      team,
      teams: [sso],
    } = await login({
      token: 'user',
      teams: [{ prefix: 'sso', saml: true, samlScope: true }],
    });

    const plain = await cli.run(['teams', 'sso', '--format', 'json']);
    expect(plain.exitCode, plain.stderr).toBe(0);
    expect(JSON.parse(plain.stdout)).toEqual({
      teamId: team.id,
      slug: team.slug,
      name: team.name,
      saml: null,
    });

    const enforced = await cli.run(['teams', 'sso', '--format', 'json'], {
      scope: sso,
    });
    expect(enforced.exitCode, enforced.stderr).toBe(0);
    expect(JSON.parse(enforced.stdout)).toMatchObject({
      teamId: sso.id,
      slug: sso.slug,
      name: sso.name,
      saml: { enforced: true, connection: { state: 'active' } },
    });
  });

  test('needs a team', async ({ login, seed, cli }) => {
    await login();
    // A northstar user always has a default team, so only a teamless user
    // has no team context.
    const teamless = await seed.teamlessUser();
    const token = await seed.token({ user: teamless });
    const r = await cli.run(['teams', 'sso'], { as: token, scope: null });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain('No team context');
  });
});
