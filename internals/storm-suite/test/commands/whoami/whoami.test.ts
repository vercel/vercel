import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { writeLink } from '../../../src/project-link.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { SAVED_TEAM, saveCurrentTeam } from '../../../src/saved-team.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
} from '../../../src/telemetry.ts';
import { expect, test } from '../../../src/test.ts';

// `vercel whoami` (src/commands/whoami/index.ts): the username when piped,
// the user and team at a terminal, and a missing login. `--cached` is in
// cached.test.ts and `--format json` in json.test.ts. Ports
// test/unit/commands/whoami/index.test.ts. Not ported: the app principal
// tests, since the factories can't seed an app token and Testserver has no
// token introspection to mock.

const TEAM_LOOKUP = /^\/v\d+\/teams\/[^/]+$/;

describe('whoami', () => {
  test('prints the logged-in username', async ({ login, cli }) => {
    const { user } = await login();
    const r = await cli.run(['whoami'], { scope: null });
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, []);
    expect(r.stdout.trim()).toBe(user.username);
  });

  test('prints the username with --scope set to the team', async ({
    login,
    cli,
  }) => {
    const { user } = await login();
    const r = await cli.run(['whoami']);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe(user.username);
  });

  test('--help records the flag', async ({ login, cli }) => {
    await login();
    const r = await cli.run(['whoami', '--help'], { env: TELEMETRY_DEBUG_ENV });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toContain('vercel whoami');
    expectApiWrites(r, []);
    expectTelemetryEvents(r, [{ key: 'flag:help', value: 'whoami' }]);
  });

  test('rejects an unknown option', async ({ login, cli }) => {
    await login();
    const r = await cli.run(['whoami', '--invalid']);
    expect(r.exitCode, r.stderr).toBe(2);
    expect(r.stdout).toBe('');
  });

  test('reports being logged out instead of starting a login', async ({
    login,
    cli,
  }) => {
    await login();
    const r = await cli.run(['whoami'], { auth: 'none' });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain('Logged out.');
    expect(r.stderr).toContain('vercel deploy --temporary');
    expect(r.stdout).toBe('');
    expect(r.requests).toEqual([]);
  });

  test('prints the user, team and plan at a terminal', async ({
    login,
    cli,
  }) => {
    const { user, team } = await login();
    const r = await cli.run(['whoami'], { terminal: true });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(`Logged in as ${user.username}`);
    // Seeded teams are named for their slugs, so no name follows the slug.
    expect(r.stderr).toContain(`Active team: ${team.slug}\n`);
    expect(r.stderr).toContain('Active team plan: Pro');
    expect(r.stderr).not.toContain('Local override');
  });

  test('prints the personal account for a teamless user at a terminal', async ({
    login,
    seed,
    cli,
  }) => {
    await login();
    const teamless = await seed.teamlessUser();
    const token = await seed.token({ user: teamless });
    const r = await cli.run(['whoami'], {
      as: token,
      scope: null,
      terminal: true,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(`Logged in as ${teamless.username}`);
    expect(r.stderr).toContain('Active team: Personal Account');
  });

  test('flags a linked project of another team as a local override', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const {
      team,
      teams: [local],
    } = await login({ teams: [{ prefix: 'local' }] });
    await saveCurrentTeam(cli, team);
    const cwd = tmpDir();
    writeLink(cwd, { orgId: local.id, projectId: 'prj_local' });

    const r = await cli.run(['whoami'], {
      ...SAVED_TEAM,
      cwd,
      terminal: true,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(`Active team: ${local.slug}`);
    expect(r.stderr).toContain('Local override:');
    expect(r.stderr).toContain(`globally selected: ${team.slug}`);
  });

  test('looks up only the user when piped, even for a saved team that is gone', async ({
    login,
    cli,
  }) => {
    const { user, team } = await login();
    await saveCurrentTeam(cli, { id: uniqueName('team_deleted') });

    const gone = await cli.run(['whoami'], SAVED_TEAM);
    expect(gone.exitCode, gone.stderr).toBe(0);
    expect(gone.stdout).toBe(`${user.username}\n`);
    expect(gone.requests.filter(req => TEAM_LOOKUP.test(req.path))).toEqual([]);

    await saveCurrentTeam(cli, team);
    const saved = await cli.run(['whoami'], SAVED_TEAM);
    expect(saved.exitCode, saved.stderr).toBe(0);
    expect(saved.stdout).toBe(`${user.username}\n`);
    expect(saved.requests.filter(req => TEAM_LOOKUP.test(req.path))).toEqual(
      []
    );
  });
});
