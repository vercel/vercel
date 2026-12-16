import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { writeLink } from '../../../src/project-link.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';
import { envRequests, listEnv, pulledEnv } from './setup.ts';

describe('env add', () => {
  test('adds a config variable to one environment', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('env-add') },
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });

    const r = await cli.run(
      [
        'env',
        'add',
        'GREETING',
        '--environment',
        'production',
        '--value',
        'hello',
        '--type',
        'config',
        '--yes',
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
        body: {
          key: 'GREETING',
          value: 'hello',
          type: 'encrypted',
          visibility: 'config',
          target: ['production'],
        },
      },
    ]);

    const envs = await listEnv(api, project.id);
    expect(envs).toEqual([
      expect.objectContaining({
        key: 'GREETING',
        type: 'encrypted',
        target: ['production'],
      }),
    ]);
    expect(await pulledEnv(api, project.id, 'production')).toMatchObject({
      GREETING: 'hello',
    });
  });

  test('stores a secret variable by default', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('env-add') },
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });

    const r = await cli.run(
      [
        'env',
        'add',
        'API_KEY',
        '--environment',
        'production',
        '--value',
        'shh',
        '--yes',
      ],
      { cwd }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/v10/projects/:idOrName/env',
        params: { idOrName: project.id },
        body: { key: 'API_KEY', type: 'sensitive', target: ['production'] },
      },
    ]);

    const envs = await listEnv(api, project.id);
    expect(envs).toEqual([
      expect.objectContaining({
        key: 'API_KEY',
        type: 'sensitive',
        target: ['production'],
      }),
    ]);
  });
  // https://github.com/vercel/vercel/issues/16232
  // https://github.com/vercel/vercel/issues/17636
  test('env add --value keeps config values readable and explains the Secret default', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('env-add') },
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });

    const config = await cli.run(
      [
        'env',
        'add',
        'CONFIG_VAL',
        '--environment',
        'production',
        '--value',
        'visible',
        '--type',
        'config',
        '--yes',
      ],
      { cwd }
    );
    expect(config.exitCode, config.stderr).toBe(0);
    expect(await pulledEnv(api, project.id, 'production')).toMatchObject({
      CONFIG_VAL: 'visible',
    });

    const secret = await cli.run(
      [
        'env',
        'add',
        'SECRET_VAL',
        '--environment',
        'production',
        '--value',
        'hidden',
        '--yes',
      ],
      { cwd }
    );
    expect(secret.exitCode, secret.stderr).toBe(0);
    expect(secret.stderr).toContain('Stored as Secret by default');
    expect(secret.stderr).toContain('--type config');

    const pull = await cli.run(
      ['env', 'pull', '.env.prod', '--environment', 'production', '--yes'],
      { cwd }
    );
    expect(pull.exitCode, pull.stderr).toBe(0);
    const file = readFileSync(join(cwd, '.env.prod'), 'utf8');
    expect(file).toContain('CONFIG_VAL="visible"');
    expect(file).toContain('SECRET_VAL="[SENSITIVE]"');
    expect(file).not.toContain('SECRET_VAL=""');
  });

  // https://github.com/vercel/vercel/issues/16111
  test('env add <name> preview without a git branch adds an all-branches preview variable', async ({
    login,
    cli,
    api,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: { name: uniqueName('env-add') },
    });
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });

    const plain = await cli.run(
      ['env', 'add', 'P1', 'preview', '--value', 'v1', '--yes'],
      { cwd }
    );
    expect(plain.exitCode, plain.stderr).toBe(0);
    const nonInteractive = await cli.run(
      [
        'env',
        'add',
        'P2',
        'preview',
        '--value',
        'v2',
        '--yes',
        '--non-interactive',
      ],
      { cwd }
    );
    expect(nonInteractive.exitCode, nonInteractive.stderr).toBe(0);
    const agent = await cli.run(
      ['env', 'add', 'P3', 'preview', '--value', 'v3', '--yes'],
      {
        cwd,
        env: { CLAUDECODE: '1' },
      }
    );
    expect(agent.exitCode, agent.stderr).toBe(0);
    for (const r of [plain, nonInteractive, agent]) {
      expect(r.stdout + r.stderr).not.toContain('git_branch_required');
    }

    const envs = await listEnv(api, project.id);
    expect(envs.map(e => ({ key: e.key, target: e.target }))).toEqual(
      expect.arrayContaining([
        { key: 'P1', target: ['preview'] },
        { key: 'P2', target: ['preview'] },
        { key: 'P3', target: ['preview'] },
      ])
    );
    expect(envs).toHaveLength(3);
  });
});

describe('env add with a --scope that does not own the linked project', () => {
  test('stops and adds no variable', async ({ login, cli, api, tmpDir }) => {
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
    const cwd = tmpDir();
    writeLink(cwd, { projectId: project.id, orgId: team.id });

    const r = await cli.run(
      [
        'env',
        'add',
        'NOT_ADDED',
        '--environment',
        'production',
        '--value',
        'not-added-value',
        '--scope',
        other.slug,
      ],
      { cwd }
    );

    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(
      `Can't run vercel env add without a project. --scope selects ${other.slug}, and the project of this directory (${project.name} in ${team.slug}) is not in ${other.slug}. Add --project.`
    );
    // The value stays out of the commands to run instead.
    expect(r.stderr).not.toContain('not-added-value');
    expect(envRequests(r.requests)).toEqual([]);
    expectApiWrites(r, []);
    expect(await listEnv(api, project.id)).toEqual([]);
  });
});
