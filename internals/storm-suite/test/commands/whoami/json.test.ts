import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe } from 'vitest';
import { writeLink } from '../../../src/project-link.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
  withoutTelemetry,
} from '../../../src/telemetry.ts';
import { expect, test } from '../../../src/test.ts';

// `vercel whoami --format json` (src/commands/whoami/index.ts): the user,
// the active team, every team with the user's role in it, the CLI version
// and the linked project.
// Ports the `--format` and `--json preflight fields` tests of
// test/unit/commands/whoami/index.test.ts.

/** The version of the `vercel` the tests run. */
const CLI_VERSION = (
  createRequire(import.meta.url)('vercel/package.json') as { version: string }
).version;

describe('whoami --format json', () => {
  test('prints the user and active team, and records the option', async ({
    login,
    cli,
  }) => {
    const { user, team } = await login();
    const r = await cli.run(['whoami', '--format', 'json'], {
      env: TELEMETRY_DEBUG_ENV,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    const json = JSON.parse(r.stdout);
    expect(json).toMatchObject({
      username: user.username,
      email: user.email,
      name: user.name,
      team: {
        id: team.id,
        slug: team.slug,
        name: team.name,
        plan: 'pro',
        role: 'OWNER',
      },
      plan: 'pro',
    });
    expect(json.localOverride).toBeUndefined();
    expect(withoutTelemetry(r.stderr)).not.toContain('{"id"');
    expectApiWrites(r, []);
    expectTelemetryEvents(r, [{ key: 'option:format', value: 'json' }]);
  });

  test('prints no team for a teamless user', async ({ login, seed, cli }) => {
    await login();
    const teamless = await seed.teamlessUser();
    const token = await seed.token({ user: teamless });
    const r = await cli.run(['whoami', '--format', 'json'], {
      as: token,
      scope: null,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    const json = JSON.parse(r.stdout);
    expect(json).toMatchObject({
      username: teamless.username,
      email: teamless.email,
      team: null,
      teams: [],
    });
    expect(json.localOverride).toBeUndefined();
  });

  test('lists every team, the CLI version and the linked project', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const {
      team,
      teams: [other],
    } = await login({ teams: [{ prefix: 'other' }] });
    const cwd = tmpDir();
    writeLink(cwd, {
      orgId: team.id,
      projectId: 'prj_1',
      projectName: 'q3-report',
    });

    const r = await cli.run(['whoami', '--json'], { cwd });
    expect(r.exitCode, r.stderr).toBe(0);
    const json = JSON.parse(r.stdout);
    expect(json.teams).toEqual(
      expect.arrayContaining([
        { id: team.id, slug: team.slug, name: team.name, role: 'OWNER' },
        { id: other.id, slug: other.slug, name: other.name, role: 'OWNER' },
      ])
    );
    expect(json.teams).toHaveLength(2);
    expect(json.cliVersion).toBe(CLI_VERSION);
    expect(json.linkedProject).toEqual({
      id: 'prj_1',
      name: 'q3-report',
      orgId: team.id,
    });
  });

  test('prints the user’s role in a team another user owns', async ({
    login,
    seed,
    cli,
    tmpDir,
  }) => {
    const { user, team } = await login();
    const owner = await seed.user();
    const joined = await seed.team({
      owner,
      members: [{ user, role: 'DEVELOPER' }],
    });

    const r = await cli.run(['whoami', '--json'], {
      cwd: tmpDir(),
      scope: joined,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    const json = JSON.parse(r.stdout);
    expect(json.team).toMatchObject({ id: joined.id, role: 'DEVELOPER' });
    expect(json.teams).toEqual(
      expect.arrayContaining([
        { id: team.id, slug: team.slug, name: team.name, role: 'OWNER' },
        {
          id: joined.id,
          slug: joined.slug,
          name: joined.name,
          role: 'DEVELOPER',
        },
      ])
    );
    expect(json.teams).toHaveLength(2);
    expectApiWrites(r, []);
  });

  test('uses null when the teams can’t be listed and nothing is linked', async ({
    login,
    cli,
    proxy,
    tmpDir,
  }) => {
    await login();
    proxy.fault({
      method: 'GET',
      path: '/v1/teams',
      action: 'respond',
      response: {
        status: 400,
        body: { error: { code: 'bad_request', message: 'No teams today' } },
      },
    });

    // No `--scope`, so only whoami lists the teams.
    const r = await cli.run(['whoami', '--json'], {
      cwd: tmpDir(),
      scope: null,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    const json = JSON.parse(r.stdout);
    expect(json.teams).toBeNull();
    expect(json.linkedProject).toBeNull();
    expect(json.cliVersion).toBe(CLI_VERSION);
  });

  test('reads the link from VERCEL_ORG_ID and VERCEL_PROJECT_ID', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { team } = await login();
    const r = await cli.run(['whoami', '--json'], {
      cwd: tmpDir(),
      env: { VERCEL_ORG_ID: team.id, VERCEL_PROJECT_ID: 'prj_env' },
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout).linkedProject).toEqual({
      id: 'prj_env',
      name: null,
      orgId: team.id,
    });
  });

  test('reads the repository link for a project’s directory only', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { team } = await login();
    const root = tmpDir();
    mkdirSync(join(root, '.vercel'));
    writeFileSync(
      join(root, '.vercel', 'repo.json'),
      JSON.stringify({
        remoteName: 'origin',
        projects: [
          { id: 'prj_web', name: 'web', directory: 'apps/web', orgId: team.id },
          { id: 'prj_api', name: 'api', directory: 'apps/api', orgId: team.id },
        ],
      })
    );
    const web = join(root, 'apps', 'web');
    mkdirSync(web, { recursive: true });
    writeFileSync(join(web, 'index.html'), '');

    const inWeb = await cli.run(['whoami', '--json'], { cwd: web });
    expect(inWeb.exitCode, inWeb.stderr).toBe(0);
    expect(JSON.parse(inWeb.stdout).linkedProject).toEqual({
      id: 'prj_web',
      name: 'web',
      orgId: team.id,
    });

    // The root holds several projects, so whoami can't tell which.
    const atRoot = await cli.run(['whoami', '--json'], { cwd: root });
    expect(atRoot.exitCode, atRoot.stderr).toBe(0);
    expect(JSON.parse(atRoot.stdout).linkedProject).toBeNull();
  });

  test('adds the CLI version and linked project when logged out', async ({
    login,
    cli,
    tmpDir,
  }) => {
    await login();
    const cwd = tmpDir();
    writeLink(cwd, { orgId: 'team_1', projectId: 'prj_1' });

    const r = await cli.run(['whoami', '--json'], { auth: 'none', cwd });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(JSON.parse(r.stdout)).toEqual({
      loggedIn: false,
      cliVersion: CLI_VERSION,
      linkedProject: { id: 'prj_1', name: null, orgId: 'team_1' },
    });
    expect(r.requests).toEqual([]);
  });
});
