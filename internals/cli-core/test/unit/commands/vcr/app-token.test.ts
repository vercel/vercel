import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import execa from 'execa';
import which from 'which';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import vcr from '../../../../src/commands/vcr';
import { introspectToken } from '../../../../src/util/introspect-token';
import { VERCEL_CLI_CLIENT_ID } from '../../../../src/util/oauth';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { useAppToken } from '../../../mocks/app-token';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeam, useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

vi.mock('../../../../src/util/introspect-token', () => ({
  introspectToken: vi.fn(),
}));
vi.mock('execa', () => ({ default: vi.fn() }));
vi.mock('which', () => ({ default: { sync: vi.fn() } }));

function link(projectName: string) {
  mkdirSync(join(client.cwd, '.vercel'));
  writeFileSync(
    join(client.cwd, '.vercel', 'project.json'),
    JSON.stringify({
      orgId: 'team_dummy',
      projectId: 'prj_vcr',
      projectName,
    })
  );
}

/** Pushes with docker, returning the image ref it pushed. */
async function push(...extraArgs: string[]): Promise<string | undefined> {
  vi.mocked(which.sync).mockImplementation(((name: string) =>
    name === 'docker' ? '/usr/bin/docker' : null) as any);
  vi.mocked(execa).mockImplementation((() => {
    const subprocess: any = Promise.resolve({ exitCode: 0, stderr: '' });
    subprocess.stderr = { pipe: vi.fn() };
    return subprocess;
  }) as any);
  client.setArgv('vcr', 'push', 'docker', ...extraArgs);

  const exitCode = await vcr(client);

  expect(exitCode, client.stderr.getFullOutput()).toBe(0);
  const args = vi.mocked(execa).mock.lastCall?.[1] as string[] | undefined;
  return args?.[args.length - 1];
}

describe('vcr with an app token that cannot read its team', () => {
  let seenQuery: Record<string, unknown> | undefined;

  beforeEach(() => {
    useTeams('team_dummy', { failNoAccess: true });
    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_dummy'));
    seenQuery = undefined;
    client.scenario.get('/v1/vcr/repository', (req, res) => {
      seenQuery = req.query;
      res.json({ repositories: [] });
    });
    client.cwd = setupTmpDir();
  });

  it.each([
    [404, { code: 'not_found', message: 'Project not found' }],
    [403, { code: 'forbidden', message: 'no' }],
  ])('lists repositories of a project linked with its name (project read %i)', async (status, error) => {
    client.scenario.get('/v9/projects/:id', (_req, res) => {
      res.status(status).json({ error });
    });
    link('vcr-project');
    client.setArgv('vcr', 'ls');

    const exitCode = await vcr(client);

    expect(exitCode, client.stderr.getFullOutput()).toBe(0);
    expect(seenQuery).toMatchObject({
      projectId: 'prj_vcr',
      teamId: 'team_dummy',
    });
  });

  it('pushes to the team slug introspection reports', async () => {
    vi.mocked(introspectToken).mockResolvedValue(
      useAppToken('team_dummy', { slug: 'dummy' })
    );
    client.scenario.get('/v9/projects/:id', (_req, res) => {
      res
        .status(404)
        .json({ error: { code: 'not_found', message: 'Project not found' } });
    });
    link('vcr-project');

    expect(await push()).toEqual(
      'vcr.vercel.com/dummy/vcr-project/vcr-project:latest'
    );
  });

  it('resolves --project in the token’s team', async () => {
    useProject({
      ...defaultProject,
      id: 'prj_other',
      name: 'other-app',
      accountId: 'team_dummy',
    });
    client.setArgv('vcr', 'ls', '--project', 'other-app');

    const exitCode = await vcr(client);

    expect(exitCode, client.stderr.getFullOutput()).toBe(0);
    expect(seenQuery).toMatchObject({
      projectId: 'prj_other',
      teamId: 'team_dummy',
    });
  });

  it.each([
    [404, { code: 'not_found', message: 'Project not found' }],
    [403, { code: 'forbidden', message: 'no' }],
  ])('lists repositories of --project <name> by name (project read %i)', async (status, error) => {
    client.scenario.get('/v9/projects/:id', (_req, res) => {
      res.status(status).json({ error });
    });
    client.config.currentTeam = 'team_dummy';
    client.setArgv('vcr', 'ls', '--project', 'other-app');

    const exitCode = await vcr(client);

    expect(exitCode, client.stderr.getFullOutput()).toBe(0);
    expect(seenQuery).toMatchObject({
      projectId: 'other-app',
      teamId: 'team_dummy',
    });
  });

  it('does not stand in --project <id> for the name when the project read returns 403', async () => {
    client.scenario.get('/v9/projects/:id', (_req, res) => {
      res.status(403).json({ error: { code: 'forbidden', message: 'no' } });
    });
    client.config.currentTeam = 'team_dummy';
    client.setArgv('vcr', 'ls', '--project', 'prj_other');

    const exitCode = await vcr(client);

    expect(exitCode).not.toBe(0);
    expect(seenQuery).toBeUndefined();
  });
});

describe('vcr with a user token', () => {
  beforeEach(() => {
    useUser();
    vi.mocked(introspectToken).mockResolvedValue({
      active: true,
      client_id: VERCEL_CLI_CLIENT_ID,
    });
    client.cwd = setupTmpDir();
  });

  it('pushes to the team slug and project name the API reports', async () => {
    const team = useTeam('team_dummy');
    useProject({
      ...defaultProject,
      id: 'prj_vcr',
      name: 'vcr-project',
      accountId: 'team_dummy',
    });
    link('stale-name');

    expect(await push()).toEqual(
      `vcr.vercel.com/${team.slug}/vcr-project/vcr-project:latest`
    );
  });

  it('pushes --project to the team slug the API reports, not a cached one', async () => {
    const team = useTeam('team_dummy');
    useProject({
      ...defaultProject,
      id: 'prj_vcr',
      name: 'vcr-project',
      accountId: 'team_dummy',
    });
    client.config.currentTeam = 'team_dummy';
    // The saved slug is used only for a saved login, not a passed token.
    client.authConfig.tokenSource = undefined;
    Object.assign(client.config, {
      cachedTeamSlugs: {
        team_dummy: { slug: 'old-slug', savedAt: Date.now() },
      },
    });

    expect(await push('--project', 'vcr-project')).toEqual(
      `vcr.vercel.com/${team.slug}/vcr-project/vcr-project:latest`
    );
  });
});

describe('vcr with an app token linked only by IDs', () => {
  it('does not use the project ID as the image ref project name', async () => {
    useTeams('team_dummy', { failNoAccess: true });
    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_dummy'));
    client.scenario.get('/v9/projects/:id', (_req, res) => {
      res
        .status(404)
        .json({ error: { code: 'not_found', message: 'Project not found' } });
    });
    client.cwd = setupTmpDir();
    vi.stubEnv('VERCEL_ORG_ID', 'team_dummy');
    vi.stubEnv('VERCEL_PROJECT_ID', 'prj_vcr');
    client.setArgv('vcr', 'ls');

    const exitCode = await vcr(client);

    expect(exitCode).not.toBe(0);
  });
});
