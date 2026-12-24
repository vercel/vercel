import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe } from 'vitest';
import { listFiles } from '../../../src/files.ts';
import { projectDir, projectRequests } from '../../../src/link.ts';
import { uniqueName } from '../../../src/names.ts';
import { readProjectJson, writeLink } from '../../../src/project-link.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';
import { seedEnv } from '../env/setup.ts';
import {
  builtIn,
  filesBesideOutput,
  INDEX_HTML,
  STATIC_PROJECT,
  writeRepoJson,
} from './setup.ts';

// How `vercel build` finds its project (src/commands/build/index.ts). It
// reads the local link, resolves `--project` through the API when no local
// link matches, and moves to the repository root when `repo.json` links the
// project. Under `--yes` it then pulls the missing settings through `pull`,
// which links an unlinked folder itself.
//
// Ports the link tests of test/build-integration/index.test.ts. The
// missing-settings branches are in settings.test.ts.

/** The local files a `--yes` pull leaves beside the build output. */
const PULLED = ['.vercel/.env.preview.local', '.vercel/project.json'];

describe('build', () => {
  test('links the folder-name match and pulls its settings under --yes', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const name = uniqueName('build-yes');
    const { team, project } = await login({
      project: {
        name,
        ...STATIC_PROJECT,
      },
    });
    const cwd = projectDir(tmpDir(), name, INDEX_HTML);

    const r = await cli.run(['build', '--yes'], { cwd, scope: null });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(`Linked          ${team.slug}/${name}`);
    expect(r.stderr).toContain('Downloaded project settings');
    expectApiWrites(r, []);
    // `pull` links with `pullEnv: false`, so the link writes `.gitignore`
    // and `README.txt` but no `.env.local`.
    expect(filesBesideOutput(cwd)).toEqual(
      ['.gitignore', '.vercel/README.txt', ...PULLED, 'index.html'].sort()
    );
    expect(readFileSync(join(cwd, '.gitignore'), 'utf8')).toBe('.vercel\n');
    expect(readProjectJson(cwd)).toMatchObject({
      orgId: team.id,
      projectId: project.id,
      settings: { framework: null },
    });
    expect(builtIn(cwd)).toBe(true);
  });

  test('pulls the settings and env of a linked folder under --yes', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: {
        name: uniqueName('build-linked'),
        ...STATIC_PROJECT,
      },
    });
    await seedEnv(api, project.id, {
      key: 'REDIS_CONNECTION_STRING',
      value: 'redis://preview',
      target: ['preview'],
    });
    const cwd = projectDir(tmpDir(), uniqueName('other-folder'), INDEX_HTML);
    writeLink(cwd, { orgId: team.id, projectId: project.id });

    const r = await cli.run(['build', '--yes'], { cwd, scope: null });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).not.toContain('Linked');
    expectApiWrites(r, []);
    expect(filesBesideOutput(cwd)).toEqual([...PULLED, 'index.html']);
    expect(
      readFileSync(join(cwd, '.vercel/.env.preview.local'), 'utf8')
    ).toContain('REDIS_CONNECTION_STRING="redis://preview"');
    expect(readProjectJson(cwd)).toMatchObject({
      orgId: team.id,
      projectId: project.id,
      settings: { framework: null },
    });
    expect(builtIn(cwd)).toBe(true);
  });

  test('links the --project through pull without .gitignore or README.txt', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: {
        name: uniqueName('build-project'),
        ...STATIC_PROJECT,
      },
    });
    const cwd = projectDir(tmpDir(), uniqueName('other-folder'), INDEX_HTML);

    const r = await cli.run(['build', '--yes', `--project=${project.name}`], {
      cwd,
      scope: null,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(
      `Downloading \`preview\` environment variables for ${project.name}`
    );
    expectApiWrites(r, []);
    // `pull` writes `project.json` with the ids, which links the folder,
    // but never adds `.vercel` to `.gitignore` or writes `README.txt`
    // (#2451).
    expect(filesBesideOutput(cwd)).toEqual([...PULLED, 'index.html']);
    expect(readProjectJson(cwd)).toMatchObject({
      orgId: team.id,
      projectId: project.id,
      settings: { framework: null },
    });
    expect(builtIn(cwd)).toBe(true);
  });

  test('resolves --project within an explicit --scope', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: {
        name: uniqueName('build-scope'),
        ...STATIC_PROJECT,
      },
    });
    const cwd = projectDir(tmpDir(), uniqueName('other-folder'), INDEX_HTML);

    // The fixture adds `--scope <team slug>`.
    const r = await cli.run(['build', '--yes', `--project=${project.name}`], {
      cwd,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(projectRequests(r.requests)).toContain(
      `GET /v9/projects/${project.name}?teamId=${team.id}`
    );
    expectApiWrites(r, []);
    expect(filesBesideOutput(cwd)).toEqual([...PULLED, 'index.html']);
    expect(readProjectJson(cwd)).toMatchObject({
      orgId: team.id,
      projectId: project.id,
    });
    expect(builtIn(cwd)).toBe(true);
  });

  test('uses the explicit scope instead of a conflicting local link', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: {
        name: uniqueName('build-stale'),
        ...STATIC_PROJECT,
      },
    });
    const cwd = projectDir(tmpDir(), uniqueName('other-folder'), INDEX_HTML);
    writeLink(cwd, { orgId: 'team_stale', projectId: 'prj_stale' });

    const r = await cli.run(['build', '--yes', `--project=${project.name}`], {
      cwd,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(projectRequests(r.requests)).toContain(
      `GET /v9/projects/${project.name}?teamId=${team.id}`
    );
    expect(projectRequests(r.requests).join('\n')).not.toContain('prj_stale');
    expectApiWrites(r, []);
    expect(filesBesideOutput(cwd)).toEqual([...PULLED, 'index.html']);
    expect(readProjectJson(cwd)).toMatchObject({
      orgId: team.id,
      projectId: project.id,
    });
    expect(builtIn(cwd)).toBe(true);
  });

  test('fails cleanly when --project is not found', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { team } = await login();
    const cwd = projectDir(tmpDir(), uniqueName('other-folder'), INDEX_HTML);
    const missing = uniqueName('does-not-exist');

    const r = await cli.run(['build', `--project=${missing}`], {
      cwd,
      scope: null,
    });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(
      `Error: Project "${missing}" was not found in the current scope (${team.slug}).`
    );
    expect(r.stderr).not.toContain('unexpected error');
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual(['index.html']);
  });

  test('builds from the repository root when repo.json links the project', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: {
        name: uniqueName('build-repo'),
        rootDirectory: 'web',
        ...STATIC_PROJECT,
      },
    });
    const root = tmpDir();
    writeRepoJson(root, {
      id: project.id,
      name: project.name,
      orgId: team.id,
      directory: 'web',
    });
    const cwd = projectDir(root, 'web', INDEX_HTML);

    const r = await cli.run(['build', '--yes'], { cwd, scope: null });
    expect(r.exitCode, r.stderr).toBe(0);
    // Relative to the repository root, not to the folder it ran in.
    expect(r.stderr).toContain('Build Completed in web/.vercel/output');
    expectApiWrites(r, []);
    expect(filesBesideOutput(root)).toEqual([
      '.vercel/repo.json',
      'web/.vercel/.env.preview.local',
      'web/.vercel/project.json',
      'web/index.html',
    ]);
    // The link stays in `repo.json`; `writeProjectSettings` leaves the
    // ids out of a repository-linked folder's `project.json`.
    expect(readProjectJson(cwd)).toEqual({
      settings: expect.objectContaining({
        rootDirectory: 'web',
        framework: null,
      }),
    });
    expect(builtIn(cwd)).toBe(true);
  });

  test('keeps the repo.json directory for --project with an explicit --scope', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: {
        name: uniqueName('build-repo-scope'),
        rootDirectory: 'web',
        ...STATIC_PROJECT,
      },
    });
    const root = tmpDir();
    writeRepoJson(root, {
      id: project.id,
      name: project.name,
      orgId: team.id,
      directory: 'web',
    });
    const cwd = projectDir(root, 'web', INDEX_HTML);

    const r = await cli.run(['build', '--yes', `--project=${project.name}`], {
      cwd,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain('Build Completed in web/.vercel/output');
    expectApiWrites(r, []);
    expect(filesBesideOutput(root)).toEqual([
      '.vercel/repo.json',
      'web/.vercel/.env.preview.local',
      'web/.vercel/project.json',
      'web/index.html',
    ]);
    expect(builtIn(cwd)).toBe(true);
  });
});
