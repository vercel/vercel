import { readGlobalConfig } from '#storm/testserver/vercel-cli';
import { describe } from 'vitest';
import { listFiles } from '../../../src/files.ts';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test, type VercelResult } from '../../../src/test.ts';
import { expectLinked, projectDir } from './setup.ts';

// `vercel link` at a terminal (`terminal: true`): the `Which project?` picker in
// `setupAndLink` (src/util/link/setup-and-link.ts) and `inputProject`
// (src/util/input/input-project.ts). A single team auto-selects, so the
// picker is the first prompt. `Search all projects` opens a second prompt
// with the same `Which project?` message, so tests wait for a row only one
// of them shows: `Search all projects` for the picker, `Back to project
// options` for the search.
//
// Ports from test/unit/commands/link/index.test.ts: "should prompt for link",
// "cancels from the searchable project picker with Escape", "returns to
// project options from project search", "shows only the back option when a
// project search has no matches", "returns to the project picker from the
// name prompt with Up", "suggests a suffixed name when the folder name is
// already a project" and "keeps the plain folder name when it is available".
// "links a project chosen through project search" has no unit counterpart.

/** Escape in a prompt cancels: exit 0, no API writes, nothing written. */
async function expectCanceled(
  r: VercelResult,
  cwd: string,
  globalConfigDir: string
): Promise<void> {
  expect(r.exitCode, r.stderr).toBe(0);
  expect(r.stderr).toContain('Canceled.');
  expectApiWrites(r, []);
  expect(listFiles(cwd)).toEqual([]);
  expect(await readGlobalConfig(globalConfigDir)).not.toHaveProperty(
    'currentTeam'
  );
}

describe('link with a TTY', () => {
  test('picks the folder-name match from the project picker', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const name = uniqueName('link-picker');
    const { team, project } = await login({ project: { name } });
    const cwd = projectDir(tmpDir(), name);

    // A single team auto-selects, so the first prompt is the project picker.
    const r = await cli.interact(
      ['link'],
      { cwd, scope: null, terminal: true },
      async session => {
        await session.waitFor('Which project?');
        await session.waitFor(`${name} (folder name)`);
        session.press('enter');
      }
    );

    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).not.toContain('Which team?');
    expect(r.stderr).toContain('Search all projects');
    expect(r.stderr).toContain('Create a new project');
    expect(r.stderr).toContain(`${team.slug}/${name}`);
    expectApiWrites(r, []);
    expectLinked(cwd, {
      orgId: team.id,
      projectId: project.id,
      projectName: name,
    });
    expect(await readGlobalConfig(cli.globalConfigDir)).not.toHaveProperty(
      'currentTeam'
    );
  });

  test('cancels from project search with Escape', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const name = uniqueName('link-search-cancel');
    await login({ project: { name } });
    const cwd = projectDir(tmpDir(), name);

    const r = await cli.interact(
      ['link'],
      { cwd, scope: null, terminal: true },
      async session => {
        await session.waitFor('Which project?');
        await session.waitFor('Search all projects');
        // Down skips the separator after the folder-name match.
        session.press('down');
        await session.waitFor('❯ Search all projects');
        session.press('enter');
        await session.waitFor('Back to project options');
        session.press('escape');
      }
    );

    await expectCanceled(r, cwd, cli.globalConfigDir);
    expect(
      r.requests.filter(
        req =>
          req.method === 'GET' &&
          req.path === '/v9/projects' &&
          req.query.limit === '100'
      )
    ).toHaveLength(1);
  });

  test('returns to project options from project search', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const name = uniqueName('link-search-back');
    await login({ project: { name } });
    const cwd = projectDir(tmpDir(), name);

    const r = await cli.interact(
      ['link'],
      { cwd, scope: null, terminal: true },
      async session => {
        await session.waitFor('Which project?');
        await session.waitFor('Search all projects');
        session.press('down');
        await session.waitFor('❯ Search all projects');
        session.press('enter');
        // One project: `<name>`, a separator, then the way back.
        await session.waitFor('Back to project options');
        session.press('down');
        await session.waitFor('❯ Back to project options');
        session.press('enter');
        await session.waitFor('Which project?');
        await session.waitFor('Search all projects');
        session.press('escape');
      }
    );

    await expectCanceled(r, cwd, cli.globalConfigDir);
  });

  test('shows only the back option when a search has no matches', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const name = uniqueName('link-search-none');
    await login({ project: { name } });
    const cwd = projectDir(tmpDir(), name);
    const term = 'zzz-no-such-project';

    const r = await cli.interact(
      ['link'],
      { cwd, scope: null, terminal: true },
      async session => {
        await session.waitFor('Which project?');
        await session.waitFor('Search all projects');
        session.press('down');
        await session.waitFor('❯ Search all projects');
        session.press('enter');
        await session.waitFor('Back to project options');
        session.type(term);
        await session.waitFor('❯ Back to project options');
        session.press('enter');
        await session.waitFor('Which project?');
        await session.waitFor('Search all projects');
        session.press('escape');
      }
    );

    await expectCanceled(r, cwd, cli.globalConfigDir);
    // The render that points at the way back lists no project.
    const { stderr } = r;
    const backAt = stderr.indexOf('❯ Back to project options');
    const filtered = stderr.slice(stderr.lastIndexOf(term, backAt), backAt);
    expect(filtered).not.toContain(name);
  });

  test('returns to the picker from the name prompt with Up', async ({
    login,
    cli,
    tmpDir,
  }) => {
    await login();
    const cwd = projectDir(tmpDir(), uniqueName('link-name-back'));

    // No folder-name match: `Search all projects` comes first.
    const r = await cli.interact(
      ['link'],
      { cwd, scope: null, terminal: true },
      async session => {
        await session.waitFor('Which project?');
        await session.waitFor('Create a new project');
        session.press('down');
        await session.waitFor('❯ Create a new project');
        session.press('enter');
        await session.waitFor('Name?');
        await session.waitFor('Press ↑ to return to project options');
        session.press('up');
        await session.waitFor('Which project?');
        await session.waitFor('Search all projects');
        session.press('down');
        await session.waitFor('❯ Create a new project');
        session.press('enter');
        await session.waitFor('Name?');
        session.press('escape');
      }
    );

    await expectCanceled(r, cwd, cli.globalConfigDir);
  });

  test('suggests a suffixed name when the folder name is taken', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const name = uniqueName('link-name-taken');
    await login({ project: { name } });
    const cwd = projectDir(tmpDir(), name);

    const r = await cli.interact(
      ['link'],
      { cwd, scope: null, terminal: true },
      async session => {
        await session.waitFor('Which project?');
        await session.waitFor('Create a new project');
        // Folder-name match, (separator), Search all projects, Create.
        session.press('down');
        session.press('down');
        await session.waitFor('❯ Create a new project');
        session.press('enter');
        // `uniqueName` is `[a-z0-9-]` only, so `name` needs no regex escaping.
        // The suffix is random; assert its shape.
        await session.waitFor(new RegExp(`Name\\?.*\\(${name}-[a-z0-9]{4}\\)`));
        session.press('escape');
      }
    );

    await expectCanceled(r, cwd, cli.globalConfigDir);
    expect(r.stderr).not.toContain(`(${name})`);
  });

  test('keeps the plain folder name when it is free', async ({
    login,
    cli,
    tmpDir,
  }) => {
    await login();
    const name = uniqueName('link-name-free');
    const cwd = projectDir(tmpDir(), name);

    const r = await cli.interact(
      ['link'],
      { cwd, scope: null, terminal: true },
      async session => {
        await session.waitFor('Which project?');
        await session.waitFor('Create a new project');
        session.press('down');
        await session.waitFor('❯ Create a new project');
        session.press('enter');
        await session.waitFor('Name?');
        await session.waitFor(`(${name})`);
        session.press('escape');
      }
    );

    await expectCanceled(r, cwd, cli.globalConfigDir);
  });

  test('links a project chosen through project search', async ({
    login,
    seed,
    cli,
    tmpDir,
  }) => {
    const { team } = await login();
    const otherName = uniqueName('link-search-other');
    const other = await seed.project({ team, name: otherName });
    // Seeded last, so the unfiltered search list (newest first) points at
    // the folder-name project, and `❯ <otherName>` shows the filter applied.
    const name = uniqueName('link-search-pick');
    await seed.project({ team, name });
    const cwd = projectDir(tmpDir(), name);

    const r = await cli.interact(
      ['link'],
      { cwd, scope: null, terminal: true },
      async session => {
        await session.waitFor('Which project?');
        await session.waitFor('Search all projects');
        session.press('down');
        await session.waitFor('❯ Search all projects');
        session.press('enter');
        await session.waitFor('Back to project options');
        session.type(otherName);
        await session.waitFor(`❯ ${otherName}`);
        session.press('enter');
      }
    );

    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(`${team.slug}/${otherName}`);
    expectApiWrites(r, []);
    expectLinked(cwd, {
      orgId: team.id,
      projectId: other.id,
      projectName: otherName,
    });
    expect(await readGlobalConfig(cli.globalConfigDir)).not.toHaveProperty(
      'currentTeam'
    );
  });
});
