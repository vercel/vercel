import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe } from 'vitest';
import { listFiles } from '../../../src/files.ts';
import { projectDir, projectRequests } from '../../../src/link.ts';
import { uniqueName } from '../../../src/names.ts';
import {
  readLink,
  readProjectJson,
  writeLink,
} from '../../../src/project-link.ts';
import { expectApiWrites, requestLines } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';

// How `vercel pull` finds its project. `pull` calls `ensureLink`
// (src/util/link/ensure-link.ts) with `pullEnv: false` and
// `skipOwnerLookup`, then writes `.vercel/.env.<environment>.local` and
// `.vercel/project.json` itself (src/commands/pull/index.ts).
//
// Ports the link tests of test/unit/commands/pull/index.test.ts. The
// multi-team `missing_scope` case is in commands/link/callers.test.ts.

/** The files a successful `pull` of the development environment writes. */
const PULLED_FILES = ['.vercel/.env.development.local', '.vercel/project.json'];

describe('pull', () => {
  test('pulls a linked project without looking up the owner', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('pull-linked') },
    });
    const cwd = tmpDir();
    writeLink(cwd, { orgId: team.id, projectId: project.id });

    const r = await cli.run(['pull', '--yes'], { cwd, scope: null });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(
      `Downloading \`development\` environment variables for ${project.name}`
    );
    expect(r.stderr).not.toContain('Could not retrieve Project Settings');
    // No team lookup: the project and the env pull. `GET /v2/user` is the
    // telemetry user lookup in src/index.ts, not `pull`'s.
    expect(requestLines(r.requests)).toEqual([
      'GET /v2/user 200',
      `GET /v9/projects/${project.id} 200`,
      `GET /v3/env/pull/${project.id}/development 200`,
    ]);
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual(PULLED_FILES);
    expect(readProjectJson(cwd)).toMatchObject({
      orgId: team.id,
      projectId: project.id,
      settings: expect.any(Object),
    });
  });

  test('writes the link from the env pair', async ({ login, cli, tmpDir }) => {
    const { team, project } = await login({
      project: { name: uniqueName('pull-env-pair') },
    });
    const cwd = tmpDir();

    const r = await cli.run(['pull'], {
      cwd,
      scope: null,
      env: { VERCEL_ORG_ID: team.id, VERCEL_PROJECT_ID: project.id },
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(
      `Downloading \`development\` environment variables for ${project.name}`
    );
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual(PULLED_FILES);
    expect(readProjectJson(cwd)).toMatchObject({
      orgId: team.id,
      projectId: project.id,
      projectName: project.name,
      settings: expect.any(Object),
    });
  });

  test('pulls the repository-linked project for a subdirectory', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: {
        name: uniqueName('pull-repo'),
        rootDirectory: 'web',
      },
    });
    const root = tmpDir();
    mkdirSync(join(root, '.vercel'));
    writeFileSync(
      join(root, '.vercel', 'repo.json'),
      JSON.stringify({
        remoteName: 'origin',
        projects: [
          {
            id: project.id,
            name: project.name,
            directory: 'web',
            orgId: team.id,
          },
        ],
      })
    );
    const cwd = projectDir(root, 'web');

    const r = await cli.run(['pull'], { cwd, scope: null });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(
      `Downloading \`development\` environment variables for ${project.name}`
    );
    expectApiWrites(r, []);
    expect(listFiles(root)).toEqual([
      '.vercel/repo.json',
      'web/.vercel/.env.development.local',
      'web/.vercel/project.json',
    ]);
  });

  test('refuses a Root Directory that a symbolic link takes out of the repository', async ({
    login,
    cli,
    tmpDir,
  }) => {
    // The API gives the Root Directory of the project: `web`.
    const { team, project } = await login({
      project: {
        name: uniqueName('pull-repo-link'),
        rootDirectory: 'web',
      },
    });
    const root = tmpDir();
    mkdirSync(join(root, '.vercel'));
    // `directory: "."` matches each path in the repository, so the pull
    // selects the project with no question from the root.
    writeFileSync(
      join(root, '.vercel', 'repo.json'),
      JSON.stringify({
        remoteName: 'origin',
        projects: [
          {
            id: project.id,
            name: project.name,
            directory: '.',
            orgId: team.id,
          },
        ],
      })
    );
    // `<root>/web` is a link to a directory that is not in the repository.
    const outside = tmpDir();
    symlinkSync(outside, join(root, 'web'), 'dir');

    const r = await cli.run(['pull', '--yes'], { cwd: root, scope: null });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(
      "Can't pull the project. Its Root Directory does not resolve to a directory in the repository."
    );
    expectApiWrites(r, []);
    // No env file and no settings, in the other directory or in the repository.
    expect(listFiles(outside)).toEqual([]);
    expect(listFiles(root)).toEqual(['.vercel/repo.json', 'web']);
  });

  test('pulls the --project in an unlinked folder', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('pull-project') },
    });
    const cwd = projectDir(tmpDir(), uniqueName('other-folder'));

    const r = await cli.run(
      [
        'pull',
        '--yes',
        `--project=${project.name}`,
        '--environment=production',
      ],
      { cwd }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(
      `Downloading \`production\` environment variables for ${project.name}`
    );
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual([
      '.vercel/.env.production.local',
      '.vercel/project.json',
    ]);
    expect(readProjectJson(cwd)).toMatchObject({
      orgId: team.id,
      projectId: project.id,
    });
  });

  test('fails cleanly when --project is not found', async ({
    login,
    cli,
    tmpDir,
  }) => {
    await login();
    const cwd = projectDir(tmpDir(), uniqueName('other-folder'));
    const missing = uniqueName('does-not-exist');

    const r = await cli.run(['pull', '--yes', `--project=${missing}`], {
      cwd,
    });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(`Project "${missing}" was not found`);
    expect(r.stderr).not.toContain('unexpected error');
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual([]);
  });

  test('creates a project under --yes when the link names a missing project', async ({
    login,
    cli,
    tmpDir,
  }) => {
    // The unit test ("should fail without message to pull without a link and
    // with --env") ends with exit 1 because its mock answers nothing after
    // the 404. The real CLI says the project is gone, relinks, finds no
    // project named after the folder, and creates one, as other callers do
    // under --yes (https://github.com/vercel/vercel-internal/issues/2261).
    const { team } = await login();
    const name = uniqueName('pull-stale');
    const cwd = projectDir(tmpDir(), name);
    writeLink(cwd, { orgId: team.id, projectId: `prj_${name}` });

    const r = await cli.run(['pull', '--yes'], { cwd, scope: null });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(
      'Your Project was either deleted, transferred to a new Team, or you don’t have access to it anymore.'
    );
    expect(r.stderr).not.toContain('requires confirmation');
    expect(r.stderr).toContain(`Created         ${team.slug}/${name}`);
    expect(projectRequests(r.requests)).toEqual([
      `GET /v9/projects/prj_${name}?teamId=${team.id}`,
      `GET /v9/projects/${name}?teamId=${team.id}`,
      `POST /v1/projects?teamId=${team.id}`,
    ]);
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/v1/projects',
        query: { teamId: team.id },
        body: { name },
      },
    ]);
    const created = readProjectJson(cwd);
    expect(created).toMatchObject({ orgId: team.id, projectName: name });
    expect(created.projectId).not.toBe(`prj_${name}`);
    // The relink adds `.gitignore` and `README.txt`; `pullEnv: false` keeps
    // the OIDC refresh's `.env.local` out.
    expect(listFiles(cwd)).toEqual([
      '.gitignore',
      '.vercel/.env.development.local',
      '.vercel/README.txt',
      '.vercel/project.json',
    ]);
  });

  test('requires --yes to link an unlinked folder without a TTY', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const name = uniqueName('pull-unlinked');
    await login({ project: { name } });
    const cwd = projectDir(tmpDir(), name);

    const r = await cli.run(['pull'], { cwd });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(
      'Command `vercel pull` requires confirmation. Use option "--yes" to confirm.'
    );
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual([]);
  });
});

describe('pull', () => {
  // https://github.com/vercel/vercel/issues/10842
  test('link --yes then pull --yes work in a fresh directory', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { project } = await login({
      project: { name: uniqueName('pull') },
    });
    const cwd = tmpDir();

    const link = await cli.run(['link', '--yes', '--project', project.name], {
      cwd,
    });
    expect(link.exitCode, link.stderr).toBe(0);
    expect(readLink(cwd)?.projectId).toBe(project.id);

    const pull = await cli.run(['pull', '--yes'], { cwd });
    expect(pull.exitCode, pull.stderr).toBe(0);
    expect(pull.stderr).not.toContain('Cannot read properties of undefined');
  });
});
