import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { writeLink } from '../../../src/project-link.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';
import { envRequests, listEnv, seedEnv } from './setup.ts';

describe('env rm', () => {
  test('removes the variable from the server', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('env-rm') },
    });
    await seedEnv(api, project.id, {
      key: 'GREETING',
      value: 'hello',
      target: ['production'],
    });
    const [seeded] = await listEnv(api, project.id);
    if (!seeded) throw new Error('the seeded env var is missing');
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });

    const r = await cli.run(
      ['env', 'rm', 'GREETING', '--environment', 'production', '--yes'],
      {
        cwd,
      }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, [
      {
        method: 'DELETE',
        path: '/v10/projects/:idOrName/env/:id',
        params: { idOrName: project.id, id: seeded.id },
      },
    ]);
    expect(await listEnv(api, project.id)).toEqual([]);
  });

  test('fails for a variable that does not exist', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('env-rm') },
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });

    const r = await cli.run(
      ['env', 'rm', 'MISSING', '--environment', 'production', '--yes'],
      {
        cwd,
      }
    );
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain('Environment Variable was not found.');
    expectApiWrites(r, []);
  });
  // https://github.com/vercel/vercel/issues/16622
  test('env rm <name> preview keeps the production target', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('env-rm') },
    });
    await seedEnv(api, project.id, {
      key: 'MULTI',
      value: 'm',
      target: ['production', 'preview'],
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });

    const r = await cli.run(['env', 'rm', 'MULTI', 'preview', '--yes'], {
      cwd,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(await listEnv(api, project.id)).toEqual([
      expect.objectContaining({ key: 'MULTI', target: ['production'] }),
    ]);
  });
});

describe('env rm with a --scope that does not own the linked project', () => {
  test('stops and keeps the variable', async ({ login, cli, api, tmpDir }) => {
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
      key: 'KEEP_ME',
      value: 'a',
      target: ['production'],
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });

    const r = await cli.run(
      [
        'env',
        'rm',
        'KEEP_ME',
        '--confirm-name',
        'KEEP_ME',
        '--scope',
        other.slug,
      ],
      { cwd }
    );

    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(
      `--scope selects ${other.slug}, and the project of this directory (${project.name} in ${team.slug}) is not in ${other.slug}. Add --project.`
    );
    // The approval was for this run. The commands to run instead omit it.
    expect(r.stderr).not.toContain('--confirm-name');
    expect(envRequests(r.requests)).toEqual([]);
    expectApiWrites(r, []);
    expect(await listEnv(api, project.id)).toEqual([
      expect.objectContaining({ key: 'KEEP_ME' }),
    ]);
  });
});
