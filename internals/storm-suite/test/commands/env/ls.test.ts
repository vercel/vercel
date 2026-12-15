import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { writeLink } from '../../../src/project-link.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';
import { envRequests, seedEnv } from './setup.ts';

describe('env ls', () => {
  test('lists variables across environments', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('env-ls') },
    });
    await seedEnv(api, project.id, {
      key: 'PROD_ONLY',
      value: 'a',
      target: ['production'],
    });
    await seedEnv(api, project.id, {
      key: 'PREVIEW_ONLY',
      value: 'b',
      target: ['preview'],
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });

    const r = await cli.run(['env', 'ls'], { cwd });
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, []);
    expect(r.stdout).toContain('PROD_ONLY');
    expect(r.stdout).toContain('PREVIEW_ONLY');
  });

  test('filters by environment', async ({ login, cli, api, tmpDir }) => {
    const { team, project } = await login({
      project: { name: uniqueName('env-ls') },
    });
    await seedEnv(api, project.id, {
      key: 'PROD_ONLY',
      value: 'a',
      target: ['production'],
    });
    await seedEnv(api, project.id, {
      key: 'PREVIEW_ONLY',
      value: 'b',
      target: ['preview'],
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });

    const r = await cli.run(['env', 'ls', '--environment', 'production'], {
      cwd,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toContain('PROD_ONLY');
    expect(r.stdout).not.toContain('PREVIEW_ONLY');
  });
});

// A directory linked to a project in one team, and `--scope` for another team
// of the same user. The link must not replace the team that the run names.
describe('env ls with a --scope that does not own the linked project', () => {
  test('stops before it reads the variables', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const {
      team,
      project,
      teams: [other],
    } = await login({
      // A user-wide token, so the user can use both teams.
      token: 'user',
      teams: [{ prefix: 'other' }],
      project: { name: uniqueName('env-conflict') },
    });
    await seedEnv(api, project.id, {
      key: 'LINKED_ONLY',
      value: 'a',
      target: ['production'],
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });

    const r = await cli.run(['env', 'ls', '--scope', other.slug], { cwd });

    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(
      `Can't run vercel env ls without a project. --scope selects ${other.slug}, and the project of this directory (${project.name} in ${team.slug}) is not in ${other.slug}. Add --project.`
    );
    // The commands to run instead: two name the team and the project
    // together, and one lists the projects of the selected team.
    expect(r.stderr).toContain(
      `--scope ${team.slug} --project ${project.name}\n`
    );
    expect(r.stderr).toContain(`--scope ${other.slug} --project <PROJECT>\n`);
    expect(r.stderr).toContain(`vercel project ls --scope ${other.slug}\n`);
    expect(r.stdout).not.toContain('LINKED_ONLY');
    expect(envRequests(r.requests)).toEqual([]);
    expectApiWrites(r, []);
  });
});
