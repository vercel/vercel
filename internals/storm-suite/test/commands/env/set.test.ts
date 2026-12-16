import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { writeLink } from '../../../src/project-link.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';
import { listEnv, pulledEnv, seedEnv } from './setup.ts';

describe('env set', () => {
  test('sets two variables with one request', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('env-set') },
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });

    const r = await cli.run(
      [
        'env',
        'set',
        'GREETING=hello',
        'FAREWELL=good bye',
        '--environment',
        'production',
        '--type',
        'config',
      ],
      { cwd }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/v10/projects/:idOrName/env',
        params: { idOrName: project.id },
        query: { teamId: team.id },
        body: [
          {
            key: 'GREETING',
            value: 'hello',
            type: 'encrypted',
            visibility: 'config',
            target: ['production'],
          },
          { key: 'FAREWELL', value: 'good bye', target: ['production'] },
        ],
      },
    ]);
    expect(r.stdout).toBe('GREETING\nFAREWELL\n');
    expect(r.stderr).toContain('2 Environment Variables');
    expect(r.stdout + r.stderr).not.toContain('good bye');

    const envs = await listEnv(api, project.id);
    expect(envs.map(env => env.key).sort()).toEqual(['FAREWELL', 'GREETING']);
    expect(await pulledEnv(api, project.id, 'production')).toMatchObject({
      GREETING: 'hello',
      FAREWELL: 'good bye',
    });
  });

  test('stops for a variable that exists, and replaces it with --force', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('env-set') },
    });
    await seedEnv(api, project.id, {
      key: 'GREETING',
      value: 'hello',
      target: ['production'],
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });
    const args = [
      'env',
      'set',
      'GREETING=changed',
      'ADDED=new',
      '--environment',
      'production',
      '--type',
      'config',
    ];

    const refused = await cli.run(args, { cwd });
    expect(refused.exitCode, refused.stderr).toBe(1);
    expect(refused.stderr).toContain('without --force');
    expect(refused.stderr).toContain('already has: GREETING');
    expect(refused.stdout).toBe('');
    expectApiWrites(refused, []);
    expect(await pulledEnv(api, project.id, 'production')).toMatchObject({
      GREETING: 'hello',
    });
    expect(await listEnv(api, project.id)).toHaveLength(1);

    const forced = await cli.run([...args, '--force'], { cwd });
    expect(forced.exitCode, forced.stderr).toBe(0);
    expectApiWrites(forced, [
      {
        method: 'POST',
        path: '/v10/projects/:idOrName/env',
        params: { idOrName: project.id },
        query: { upsert: 'true' },
        body: [
          { key: 'GREETING', value: 'changed' },
          { key: 'ADDED', value: 'new' },
        ],
      },
    ]);
    expect(forced.stderr).toMatch(/Added\s+ADDED/);
    expect(forced.stderr).toMatch(/Replaced\s+GREETING/);
    expect(await pulledEnv(api, project.id, 'production')).toMatchObject({
      GREETING: 'changed',
      ADDED: 'new',
    });
    expect(await listEnv(api, project.id)).toHaveLength(2);
  });
});
