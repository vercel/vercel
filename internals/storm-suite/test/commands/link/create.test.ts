import { describe } from 'vitest';
import { readGlobalConfig } from '#storm/testserver/vercel-cli';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';
import { expectLinked, projectDir, readText } from './setup.ts';

// Creating a project from `vercel link`. Without a TTY, `--yes` creates the
// project instead of offering the picker, and the only write is
// `POST /v1/projects`. `expectLinked` also checks the OIDC token written for
// the new project.

describe('link creates a project', () => {
  test('creates a project named after the folder with --yes', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { team } = await login();
    const name = uniqueName('link-new');
    const cwd = projectDir(tmpDir(), name);

    const r = await cli.run(['link', '--yes'], { cwd });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(`${team.slug}/${name}`);
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/v1/projects',
        query: { teamId: team.id },
        body: { name },
      },
    ]);
    const project = await api<{ id: string; accountId: string }>(
      `/v9/projects/${name}`
    );
    expect(project.accountId).toBe(team.id);
    expectLinked(cwd, {
      orgId: team.id,
      projectId: project.id,
      projectName: name,
    });
    // The new project's team is used for this run only.
    expect(await readGlobalConfig(cli.globalConfigDir)).not.toHaveProperty(
      'currentTeam'
    );
  });

  test('creates the project --project names', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { team } = await login();
    const name = uniqueName('link-named');
    const cwd = projectDir(tmpDir(), uniqueName('other-folder'));

    const r = await cli.run(['link', '--project', name, '--yes'], { cwd });
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/v1/projects',
        query: { teamId: team.id },
        body: { name },
      },
    ]);
    const project = await api<{ id: string }>(`/v9/projects/${name}`);
    expectLinked(cwd, {
      orgId: team.id,
      projectId: project.id,
      projectName: name,
    });
  });

  test('applies vercel.json settings to the new project', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { team } = await login();
    const name = uniqueName('link-settings');
    const buildCommand = 'mkdir public && echo "1" > public/index.txt';
    const cwd = projectDir(tmpDir(), name, {
      'vercel.json': JSON.stringify({ buildCommand }),
    });

    const r = await cli.run(['link', '--yes'], { cwd });
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/v1/projects',
        query: { teamId: team.id },
        body: { name, buildCommand },
      },
    ]);
    const project = await api<{ id: string; buildCommand: string | null }>(
      `/v9/projects/${name}`
    );
    expect(project.buildCommand).toBe(buildCommand);
    expectLinked(
      cwd,
      { orgId: team.id, projectId: project.id, projectName: name },
      { extraFiles: ['vercel.json'] }
    );
    expect(readText(cwd, 'vercel.json')).toBe(JSON.stringify({ buildCommand }));
  });

  test('adds .vercel and .env* to .gitignore once', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { team } = await login();
    const name = uniqueName('link-gitignore');
    const cwd = projectDir(tmpDir(), name, {
      'package.json': '{}',
      '.gitignore': '',
    });

    const r1 = await cli.run(['link', '--yes'], { cwd });
    expect(r1.exitCode, r1.stderr).toBe(0);
    const project = await api<{ id: string }>(`/v9/projects/${name}`);
    const link = { orgId: team.id, projectId: project.id, projectName: name };
    expectLinked(cwd, link, { extraFiles: ['package.json'] });

    // The second run links the project the first one created. Relinking the
    // same project must keep project.json and README.txt: setupAndLink
    // removes them before it checks the existing link (#2205).
    const r2 = await cli.run(['link', '--yes'], { cwd });
    expect(r2.exitCode, r2.stderr).toBe(0);
    expectApiWrites(r2, []);
    expectLinked(cwd, link, { extraFiles: ['package.json'] });
    expect(readText(cwd, 'package.json')).toBe('{}');
  });
});
