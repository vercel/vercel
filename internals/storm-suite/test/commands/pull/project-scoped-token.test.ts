import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe } from 'vitest';
import { listFiles } from '../../../src/files.ts';
import { projectDir } from '../../../src/link.ts';
import { uniqueName } from '../../../src/names.ts';
import { readProjectJson, writeLink } from '../../../src/project-link.ts';
import { expectApiWrites, requestLines } from '../../../src/requests.ts';
import { expect, test, type VercelRunOptions } from '../../../src/test.ts';
import { seedEnv } from '../env/setup.ts';

// `pull` and `env pull` with a token bound to one project
// (`projectScope: 'project-only'`), as a project's CI would have. vercel/api
// denies such a token team and user resources: `GET /v2/user` returns 404.
// Both commands then resolve the project without an owner lookup, through
// different resolvers (`ensureLink` with `skipOwnerLookup` for `pull`,
// `resolveProjectContext` for `env pull`).
//
// Ports test/unit/commands/pull/project-scoped-token.test.ts. The unit tests
// mock both 404 and 403 for `GET /v2/user`, since the API may move to 403;
// both lead the CLI to skip the owner. Not ported: the `staging` row, which needs a seeded custom
// environment; the personal-account rows (Testserver users have no personal
// projects); the forced 401 and 403 rows; and the denied env request.

type Command = 'pull' | 'env pull';
type Source =
  | 'directory'
  | 'environment'
  | 'project-id'
  | 'project-name'
  | 'repository';

const ROWS: {
  command: Command;
  source: Source;
  environment: 'development' | 'preview' | 'production';
  tty?: boolean;
}[] = (['pull', 'env pull'] as const).flatMap(command => [
  { command, source: 'directory' as const, environment: 'preview' as const },
  { command, source: 'environment' as const, environment: 'preview' as const },
  { command, source: 'project-id' as const, environment: 'preview' as const },
  {
    command,
    source: 'project-name' as const,
    environment: 'preview' as const,
  },
  { command, source: 'repository' as const, environment: 'preview' as const },
  {
    command,
    source: 'directory' as const,
    environment: 'preview' as const,
    tty: true,
  },
  {
    command,
    source: 'directory' as const,
    environment: 'development' as const,
  },
  {
    command,
    source: 'directory' as const,
    environment: 'production' as const,
  },
]);

/** Where each command writes the pulled variables. */
function envFile(command: Command, environment: string): string {
  return command === 'pull'
    ? `.vercel/.env.${environment}.local`
    : '.env.local';
}

describe('pull with a project-scoped token', () => {
  test.for(
    ROWS
  )('$command pulls using $source context ($environment, tty=$tty)', async ({
    command,
    source,
    environment,
    tty,
  }, { login, seed, cli, api, tmpDir }) => {
    const { user, team } = await login();
    const project = await seed.project({
      team,
      name: uniqueName('scoped'),
      framework: 'nextjs',
      buildCommand: 'npm run build',
      ...(source === 'repository' ? { rootDirectory: 'apps/web' } : {}),
    });
    await seedEnv(api, project.id, {
      key: 'TEST_VAR',
      value: 'test-only-value',
      target: [environment],
    });
    const token = await seed.token({
      user,
      team,
      project,
      projectScope: 'project-only',
    });

    const root = tmpDir();
    let cwd = root;
    const args = [
      ...command.split(' '),
      '--yes',
      `--environment=${environment}`,
    ];
    let env: Record<string, string> | undefined;
    if (source === 'directory') {
      writeLink(root, { orgId: team.id, projectId: project.id });
    } else if (source === 'environment') {
      env = { VERCEL_ORG_ID: team.id, VERCEL_PROJECT_ID: project.id };
    } else if (source === 'repository') {
      mkdirSync(join(root, '.vercel'));
      writeFileSync(
        join(root, '.vercel', 'repo.json'),
        JSON.stringify({
          remoteName: 'origin',
          projects: [
            {
              id: project.id,
              name: project.name,
              orgId: team.id,
              directory: 'apps/web',
            },
          ],
        })
      );
      cwd = projectDir(root, 'apps/web');
    } else {
      args.push(
        '--project',
        source === 'project-id' ? project.id : project.name
      );
    }
    const opts: VercelRunOptions = {
      as: token,
      scope: null,
      cwd,
      ...(env === undefined ? {} : { env }),
    };

    const r = await cli.run(args, { ...opts, terminal: tty === true });
    expect(r.exitCode, r.stderr).toBe(0);
    const projectRef = source === 'project-name' ? project.name : project.id;
    expect(requestLines(r.requests)).toEqual([
      'GET /v2/user 404',
      `GET /v9/projects/${projectRef} 200`,
      `GET /v3/env/pull/${project.id}/${environment} 200`,
    ]);
    expectApiWrites(r, []);
    expect(
      readFileSync(join(cwd, envFile(command, environment)), 'utf8')
    ).toContain('TEST_VAR="test-only-value"');
    expect(r.stderr).toContain(`environment variables for ${project.name}`);
    expect(r.stderr).not.toContain(`/${project.name}`);
    expect(r.stderr).not.toContain(team.id);
    expect(r.stderr).not.toContain('Could not retrieve Project Settings');
    expect(r.stderr).not.toContain('test-only-value');
    expect(r.stdout).toBe('');
    if (command === 'pull') {
      const written = readProjectJson(cwd);
      expect(written.settings).toMatchObject({
        framework: 'nextjs',
        buildCommand: 'npm run build',
      });
      if (source === 'repository') {
        expect(written).not.toHaveProperty('projectId');
        expect(written).not.toHaveProperty('orgId');
      } else {
        expect(written).toMatchObject({
          orgId: team.id,
          projectId: project.id,
        });
      }
    }
  });

  // The entry point resolves `--scope` before the command runs, without the
  // user or the team list, which this token can't read. A team ID is used as
  // it is. A slug it can't turn into an ID is sent as the team, which the API
  // reads as an ID or slug, both with a link and with `--project`.
  test.for(
    (['pull', 'env pull'] as const).flatMap(command =>
      (['id', 'slug'] as const).flatMap(scope =>
        (['link', '--project'] as const).map(source => ({
          command,
          scope,
          source,
        }))
      )
    )
  )('$command pulls with --scope set to the team $scope ($source)', async ({
    command,
    scope,
    source,
  }, { login, seed, cli, api, tmpDir }) => {
    const { user, team } = await login();
    const project = await seed.project({ team, name: uniqueName('scoped') });
    await seedEnv(api, project.id, {
      key: 'TEST_VAR',
      value: 'test-only-value',
      target: ['preview'],
    });
    const token = await seed.token({
      user,
      team,
      project,
      projectScope: 'project-only',
    });
    const cwd = tmpDir();
    const args = [
      ...command.split(' '),
      '--yes',
      '--environment=preview',
      '--scope',
      scope === 'id' ? team.id : team.slug,
    ];
    if (source === 'link') {
      writeLink(cwd, { orgId: team.id, projectId: project.id });
    } else {
      args.push('--project', project.name);
    }

    const r = await cli.run(args, { as: token, scope: null, cwd });
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, []);
    expect(
      readFileSync(join(cwd, envFile(command, 'preview')), 'utf8')
    ).toContain('TEST_VAR="test-only-value"');
    expect(r.stderr).not.toContain('Not able to load user');
    expect(r.stderr).not.toContain('not valid');
  });

  test.for([
    'pull',
    'env pull',
  ] as const)('%s does not pull when the env pair names another project', async (command, {
    login,
    seed,
    cli,
    tmpDir,
  }) => {
    const { user, team, project } = await login({
      project: { name: uniqueName('scoped') },
    });
    const token = await seed.token({
      user,
      team,
      project,
      projectScope: 'project-only',
    });
    const cwd = tmpDir();

    const r = await cli.run([...command.split(' '), '--yes'], {
      cwd,
      as: token,
      scope: null,
      env: { VERCEL_ORG_ID: team.id, VERCEL_PROJECT_ID: 'prj_missing' },
    });
    expect(r.exitCode, r.stderr).toBe(1);
    // After the 404, `env pull` checks whether the token is an app token bound
    // to the linked team, which may use the link instead. This token can't
    // read the user either, so the pull still fails.
    expect(requestLines(r.requests)).toEqual([
      'GET /v2/user 404',
      'GET /v9/projects/prj_missing 404',
      ...(command === 'env pull' ? ['GET /v2/user 404'] : []),
    ]);
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual([]);
  });
});
