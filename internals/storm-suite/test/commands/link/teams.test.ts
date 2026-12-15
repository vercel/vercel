import { describe } from 'vitest';
import { listFiles } from '../../../src/files.ts';
import {
  readGlobalConfig,
  writeGlobalConfig,
} from '#storm/testserver/vercel-cli';
import { uniqueName } from '../../../src/names.ts';
import { readLink, writeLink } from '../../../src/project-link.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';
import {
  expectLinked,
  parseActionRequired,
  projectDir,
  projectRequests,
} from './setup.ts';

// `vercel link` without a TTY for a user on several teams. The token is
// user-wide (`login({ token: 'user' })`), so every team is open to it,
// as after `vercel login`. `scope: null` drops the fixture's `--scope`, so
// the CLI has to pick the team itself: `selectOrg`
// (src/util/input/select-org.ts) takes only an explicit signal or a single
// team, and otherwise fails before any project discovery.
//
// Ports from test/unit/commands/link/index.test.ts: the `--non-interactive`
// block, "non-TTY without --non-interactive", "should only search the
// explicit scope when --scope is provided", and the multi-team env pair.

describe('link with several teams and no TTY', () => {
  test('asks for --scope under --non-interactive', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const {
      team,
      teams: [open],
    } = await login({ token: 'user', teams: [{ prefix: 'open' }] });
    const cwd = projectDir(tmpDir(), uniqueName('link-scope'));

    const r = await cli.run(['link', '--non-interactive'], {
      cwd,
      scope: null,
    });
    expect(r.exitCode, r.stderr).toBe(1);
    const payload = parseActionRequired(r.stdout);
    expect(payload).toMatchObject({
      status: 'action_required',
      reason: 'missing_scope',
      message:
        'Provide --scope explicitly. No default is applied in non-interactive mode.',
    });
    expect(payload.choices.map(c => c.name).sort()).toEqual(
      [team.slug, open.slug].sort()
    );
    // Only the `Link first` entry is checked. Suspected bug: for `link`, the
    // second entry per team, labeled "Run this command with scope (no link)",
    // is also a link command, and carries different flags.
    // https://github.com/vercel/vercel-internal/issues/2220
    expect(payload.next.map(n => n.command)).toContain(
      `vercel link --non-interactive --scope ${open.slug}`
    );
    expect(projectRequests(r.requests)).toEqual([]);
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual([]);
  });

  test('keeps the existing link under --non-interactive --yes with several teams', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const {
      teams: [open],
    } = await login({ token: 'user', teams: [{ prefix: 'open' }] });
    const cwd = projectDir(tmpDir(), uniqueName('link-saved'));
    const before = { orgId: 'org_before', projectId: 'proj_before' };
    writeLink(cwd, before);
    // Ports a unit test with a globally selected team. Here src/index.ts
    // drops this `currentTeam` before `link` runs, because the fixture always
    // passes `--token`, so the saved team itself goes untested.
    await writeGlobalConfig(cli.globalConfigDir, { currentTeam: open.id });

    const r = await cli.run(['link', '--non-interactive', '--yes'], {
      cwd,
      scope: null,
    });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(parseActionRequired(r.stdout)).toMatchObject({
      status: 'action_required',
      reason: 'missing_scope',
    });
    expect(projectRequests(r.requests)).toEqual([]);
    expectApiWrites(r, []);
    expect(readLink(cwd)).toEqual(before);
    expect(listFiles(cwd)).toEqual(['.vercel/project.json']);
    expect((await readGlobalConfig(cli.globalConfigDir))?.currentTeam).toBe(
      open.id
    );
  });

  test('asks for --scope with a token scoped to the main team', async ({
    login,
    cli,
    tmpDir,
  }) => {
    // The default team-scoped token, like a team access token in CI. vercel/api
    // doesn't limit the user's other teams for it (teams/switch.test.ts), so
    // `link` offers both teams, as with the user-wide token.
    const {
      team,
      teams: [open],
    } = await login({ teams: [{ prefix: 'open' }] });
    const cwd = projectDir(tmpDir(), uniqueName('link-team-token'));

    const r = await cli.run(['link', '--non-interactive'], {
      cwd,
      scope: null,
    });
    expect(r.exitCode, r.stderr).toBe(1);
    const payload = parseActionRequired(r.stdout);
    expect(payload.reason).toBe('missing_scope');
    expect(payload.choices.map(c => c.name).sort()).toEqual(
      [team.slug, open.slug].sort()
    );
    expect(projectRequests(r.requests)).toEqual([]);
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual([]);
  });

  test('fails with a human error under --yes without --non-interactive', async ({
    login,
    cli,
    tmpDir,
  }) => {
    await login({ token: 'user', teams: [{ prefix: 'open' }] });
    const cwd = projectDir(tmpDir(), uniqueName('link-yes'));

    const r = await cli.run(['link', '--yes'], { cwd, scope: null });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain('Multiple teams found');
    expect(r.stderr).toContain('--scope <slug>');
    expect(r.stderr).toContain('teams ls');
    expect(r.stdout).toBe('');
    expect(projectRequests(r.requests)).toEqual([]);
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual([]);
  });

  test('searches only the explicit --scope', async ({
    login,
    seed,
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
    const name = uniqueName('link-across');
    await seed.project({ team, name });
    const openProject = await seed.project({ team: open, name });
    const cwd = projectDir(tmpDir(), uniqueName('other-folder'));

    const r = await cli.run(
      ['link', '--yes', '--scope', open.slug, '--project', name],
      { cwd }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(`${open.slug}/${name}`);
    const teamIds = r.requests.map(req => req.query.teamId);
    expect(teamIds).not.toContain(team.id);
    expect(teamIds).not.toContain(sso.id);
    expectApiWrites(r, []);
    expectLinked(cwd, {
      orgId: open.id,
      projectId: openProject.id,
      projectName: name,
    });
  });

  test('accepts the deprecated --team as the scope', async ({
    login,
    seed,
    cli,
    tmpDir,
  }) => {
    const {
      teams: [open],
    } = await login({ token: 'user', teams: [{ prefix: 'open' }] });
    const name = uniqueName('link-team-flag');
    const project = await seed.project({ team: open, name });
    const cwd = projectDir(tmpDir(), name);

    const r = await cli.run(
      ['link', '--team', open.slug, '--non-interactive', '--yes'],
      { cwd, scope: null }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain('--team is deprecated. Use --scope.');
    expect(r.stderr).not.toContain('Which team?');
    expect(r.stdout).not.toContain('action_required');
    expectApiWrites(r, []);
    expectLinked(cwd, {
      orgId: open.id,
      projectId: project.id,
      projectName: name,
    });
  });

  test('links to the env pair without --scope', async ({
    login,
    seed,
    cli,
    tmpDir,
  }) => {
    const {
      teams: [open],
    } = await login({ token: 'user', teams: [{ prefix: 'open' }] });
    const name = uniqueName('link-env-pair');
    const project = await seed.project({ team: open, name });
    const cwd = projectDir(tmpDir(), uniqueName('other-folder'));

    const r = await cli.run(['link'], {
      cwd,
      scope: null,
      env: { VERCEL_ORG_ID: open.id, VERCEL_PROJECT_ID: project.id },
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain('VERCEL_ORG_ID and VERCEL_PROJECT_ID');
    expect(r.stderr).toContain(`${open.slug}/${name}`);
    expect(r.stderr).not.toContain('Multiple teams found');
    expectApiWrites(r, []);
    // As with one team: no .vercel files, but the OIDC refresh still runs.
    expect(listFiles(cwd)).toEqual(['.env.local', '.gitignore']);
  });
});
