import { describe } from 'vitest';
import { listFiles } from '../../../src/files.ts';
import { writeGlobalConfig } from '#storm/testserver/vercel-cli';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';
import { expectLinked, projectDir, projectRequests } from './setup.ts';

// The searchable `Which team?` picker in `vercel link` with a TTY
// (`terminal: true`), for a user on several teams with a user-wide token
// (`login({ token: 'user' })`). `scope: null` drops the fixture's
// `--scope` so the CLI asks. Tests pick a team by typing its unique slug and
// waiting for the filtered list to point at it (`❯`), not by list order.
//
// Ports from test/unit/commands/link/index.test.ts: "filters teams by name or
// slug and cancels with Escape", "returns to team selection from the project
// picker", and the `multiple matches` tests.

describe('link team picker', () => {
  test('searches teams by slug and cancels with Escape', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const {
      team,
      teams: [open],
    } = await login({ token: 'user', teams: [{ prefix: 'open' }] });
    const cwd = projectDir(tmpDir(), uniqueName('link-search'));

    const r = await cli.interact(
      ['link'],
      { cwd, scope: null, terminal: true },
      async session => {
        await session.waitFor('Which team?');
        session.type(open.slug);
        await session.waitFor(`❯ ${open.name} (${open.slug})`);
        session.press('enter');
        await session.waitFor('Which project?');
        session.press('escape');
      }
    );

    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain('Canceled.');
    const lookups = r.requests.filter(req => /\/projects(\/|$)/.test(req.path));
    expect(lookups.length).toBeGreaterThan(0);
    expect(lookups.map(req => req.query.teamId)).not.toContain(team.id);
    expect(new Set(lookups.map(req => req.query.teamId))).toEqual(
      new Set([open.id])
    );
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual([]);
  });

  test('returns to the team picker from the project picker', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const {
      teams: [open],
    } = await login({ token: 'user', teams: [{ prefix: 'open' }] });
    const cwd = projectDir(tmpDir(), uniqueName('link-back'));

    const r = await cli.interact(
      ['link'],
      { cwd, scope: null, terminal: true },
      async session => {
        await session.waitFor('Which team?');
        session.type(open.slug);
        await session.waitFor(`❯ ${open.name} (${open.slug})`);
        session.press('enter');
        await session.waitFor('Which project?');
        await session.waitFor('Choose a different team');
        session.press('down');
        session.press('down');
        await session.waitFor('❯ Choose a different team');
        session.press('enter');
        await session.waitFor('Which team?');
        session.press('escape');
      }
    );

    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain('Canceled.');
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual([]);
  });

  test('ignores the saved team under --token, so Enter picks the default team', async ({
    login,
    seed,
    cli,
    tmpDir,
  }) => {
    const {
      team,
      teams: [open],
    } = await login({ token: 'user', teams: [{ prefix: 'open' }] });
    const name = uniqueName('link-saved-team');
    const mainProject = await seed.project({ team, name });
    await seed.project({ team: open, name });
    const cwd = projectDir(tmpDir(), name);
    await writeGlobalConfig(cli.globalConfigDir, { currentTeam: open.id });

    // src/index.ts drops `currentTeam` when `--token` is passed, which the
    // fixture always does. The picker then starts at the user's default
    // team, the main one, with no `(current)` label. That order comes from a
    // comparator in `selectOrg` that ignores its second argument, so it isn't
    // guaranteed (suspected bug): https://github.com/vercel/vercel-internal/issues/2221
    const r = await cli.interact(
      ['link', '--yes'],
      { cwd, scope: null, terminal: true },
      async session => {
        await session.waitFor('Which team?');
        await session.waitFor(`❯ ${team.name} (${team.slug})`);
        session.press('enter');
      }
    );

    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).not.toContain('(current)');
    expectApiWrites(r, []);
    expectLinked(cwd, {
      orgId: team.id,
      projectId: mainProject.id,
      projectName: name,
    });
  });

  test('links the chosen team match when several teams have one', async ({
    login,
    seed,
    cli,
    tmpDir,
  }) => {
    const {
      team,
      teams: [open],
    } = await login({ token: 'user', teams: [{ prefix: 'open' }] });
    const name = uniqueName('link-matches');
    await seed.project({ team, name });
    const openProject = await seed.project({ team: open, name });
    const cwd = projectDir(tmpDir(), name);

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
    expect(r.stderr).toContain(`${open.slug}/${name}`);
    expect(projectRequests(r.requests).join('\n')).not.toContain(team.id);
    expectApiWrites(r, []);
    expectLinked(cwd, {
      orgId: open.id,
      projectId: openProject.id,
      projectName: name,
    });
  });
});
