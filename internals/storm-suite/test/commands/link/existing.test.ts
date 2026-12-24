import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe } from 'vitest';
import { listFiles } from '../../../src/files.ts';
import { readGlobalConfig } from '#storm/testserver/vercel-cli';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';
import { expectLinked, projectDir, readText } from './setup.ts';

// Linking a project that already exists, by the folder's name or by
// `--project <name>` from a folder with another name. Linking writes only
// local files: no POST, PUT, PATCH or DELETE reaches the API.

describe('link to an existing project', () => {
  test('links the folder-name match with --yes', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const name = uniqueName('link-yes');
    const { team, project } = await login({ project: { name } });
    const cwd = projectDir(tmpDir(), name);

    // The fixture adds `--scope <team slug>`.
    const r = await cli.run(['link', '--yes'], { cwd });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(`${team.slug}/${name}`);
    expectApiWrites(r, []);
    expectLinked(cwd, {
      orgId: team.id,
      projectId: project.id,
      projectName: name,
    });
  });

  test('uses the only team when no scope is given', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const name = uniqueName('link-one-team');
    const { team, project } = await login({ project: { name } });
    const cwd = projectDir(tmpDir(), name);

    const r = await cli.run(['link', '--yes'], { cwd, scope: null });
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, []);
    expectLinked(cwd, {
      orgId: team.id,
      projectId: project.id,
      projectName: name,
    });
    // The team is chosen for this run only, not saved as the current team.
    expect(await readGlobalConfig(cli.globalConfigDir)).not.toHaveProperty(
      'currentTeam'
    );
  });

  test('treats the only team as unambiguous under --non-interactive', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const name = uniqueName('link-agent');
    const { team, project } = await login({ project: { name } });
    const cwd = projectDir(tmpDir(), name);

    const r = await cli.run(['link', '--non-interactive', '--yes'], {
      cwd,
      scope: null,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).not.toContain('action_required');
    expectApiWrites(r, []);
    expectLinked(cwd, {
      orgId: team.id,
      projectId: project.id,
      projectName: name,
    });
  });

  test('treats the deprecated --confirm as --yes', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const name = uniqueName('link-confirm');
    const { team, project } = await login({ project: { name } });
    const cwd = projectDir(tmpDir(), name);

    const r = await cli.run(['link', '--confirm'], { cwd });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain('`--confirm` is deprecated');
    expectApiWrites(r, []);
    expectLinked(cwd, {
      orgId: team.id,
      projectId: project.id,
      projectName: name,
    });
  });

  test('links --project without running the repository config', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const name = uniqueName('link-project');
    const { team, project } = await login({ project: { name } });
    const parent = tmpDir();
    const marker = join(parent, 'config-executed');
    const config = `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(marker)}, 'executed');
export default {};
`;
    const cwd = projectDir(parent, uniqueName('other-folder'), {
      'vercel.mjs': config,
    });

    const r = await cli.run(['link', '--project', name, '--yes'], {
      cwd,
      scope: null,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, []);
    expectLinked(
      cwd,
      { orgId: team.id, projectId: project.id, projectName: name },
      { extraFiles: ['vercel.mjs'] }
    );
    expect(readText(cwd, 'vercel.mjs')).toBe(config);
    expect(existsSync(marker)).toBe(false);
  });

  test('resolves --project within an explicit --scope', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const name = uniqueName('link-scoped');
    const { team, project } = await login({ project: { name } });
    const cwd = projectDir(tmpDir(), uniqueName('other-folder'));

    // The fixture adds `--scope <team slug>`.
    const r = await cli.run(['link', '--project', name, '--yes'], { cwd });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).not.toContain('Which team?');
    expectApiWrites(r, []);
    expectLinked(cwd, {
      orgId: team.id,
      projectId: project.id,
      projectName: name,
    });
  });

  test('confirms --project within an explicit --scope with a TTY', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const name = uniqueName('link-scoped-tty');
    const { team, project } = await login({ project: { name } });
    const cwd = projectDir(tmpDir(), uniqueName('other-folder'));

    // The fixture adds `--scope <team slug>`. `--project` skips the picker,
    // so the only prompt is the confirmation, even though the folder has
    // another name.
    const r = await cli.interact(
      ['link', '--project', name],
      { cwd, terminal: true },
      async session => {
        await session.waitFor('Found existing project');
        await session.waitFor('Link directory to project?');
        session.type('y');
        session.press('enter');
      }
    );

    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).not.toContain('Which team?');
    expect(r.stderr).not.toContain('Which project?');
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

  test('replaces an existing link', async ({ login, seed, cli, tmpDir }) => {
    const { team, project: first } = await login({
      project: { name: uniqueName('link-first') },
    });
    const second = await seed.project({
      team,
      name: uniqueName('link-second'),
    });
    const cwd = projectDir(tmpDir(), uniqueName('replace'));

    const r1 = await cli.run(['link', '--project', first.name, '--yes'], {
      cwd,
    });
    expect(r1.exitCode, r1.stderr).toBe(0);
    expectLinked(cwd, {
      orgId: team.id,
      projectId: first.id,
      projectName: first.name,
    });

    const r2 = await cli.run(['link', '--project', second.name, '--yes'], {
      cwd,
    });
    expect(r2.exitCode, r2.stderr).toBe(0);
    expectApiWrites(r2, []);
    // The relink rewrites README.txt after removing the old link, and doesn't
    // repeat the .gitignore entries or the OIDC token.
    expectLinked(cwd, {
      orgId: team.id,
      projectId: second.id,
      projectName: second.name,
    });
  });

  // A repository can ship `.vercel` as a symbolic link. `vercel link` deletes
  // the old link files before it links again. It must not delete or write
  // files through the link.
  test('refuses a symbolic link at .vercel', async ({ login, cli, tmpDir }) => {
    const name = uniqueName('link-symlink');
    await login({ project: { name } });
    const parent = tmpDir();
    const cwd = projectDir(parent, name);
    const outside = join(parent, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'project.json'), '{"keep":true}');
    writeFileSync(join(outside, 'README.txt'), 'keep');
    symlinkSync(outside, join(cwd, '.vercel'));

    const r = await cli.run(['link', '--yes'], { cwd });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain('symbolic link');
    expect(r.stderr).not.toContain('unexpected error');
    expectApiWrites(r, []);

    // Nothing was deleted or written through the link.
    expect(listFiles(outside)).toEqual(['README.txt', 'project.json']);
    expect(readFileSync(join(outside, 'project.json'), 'utf8')).toBe(
      '{"keep":true}'
    );
    expect(readFileSync(join(outside, 'README.txt'), 'utf8')).toBe('keep');
    expect(existsSync(join(cwd, '.env.local'))).toBe(false);
  });

  test('accepts the deprecated directory argument', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const name = uniqueName('link-dir-arg');
    const { team, project } = await login({ project: { name } });
    const dir = projectDir(tmpDir(), name);
    const runDir = tmpDir();

    // The directory argument links that directory, not the cwd.
    const r = await cli.run(['link', dir, '--yes'], { cwd: runDir });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain('deprecated');
    expect(r.stderr).toContain('--cwd');
    expectApiWrites(r, []);
    expectLinked(dir, {
      orgId: team.id,
      projectId: project.id,
      projectName: name,
    });
    expect(listFiles(runDir)).toEqual([]);
  });
});
