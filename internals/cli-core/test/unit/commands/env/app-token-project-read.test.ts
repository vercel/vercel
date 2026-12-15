import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import env from '../../../../src/commands/env';
import { introspectToken } from '../../../../src/util/introspect-token';
import { VERCEL_CLI_CLIENT_ID } from '../../../../src/util/oauth';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { useAppToken } from '../../../mocks/app-token';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

vi.mock('../../../../src/util/introspect-token', () => ({
  introspectToken: vi.fn(),
}));

const projectId = 'prj_envapp';

/** Answers a read of the linked project the way the API does when the token can't read it. */
function refuseProjectRead(status: 403 | 404) {
  client.scenario.get(`/v9/projects/${projectId}`, (_req, res) => {
    if (status === 404) {
      res
        .status(404)
        .json({ error: { code: 'not_found', message: 'Project not found' } });
    } else {
      res
        .status(403)
        .json({ error: { code: 'forbidden', message: 'Not allowed' } });
    }
  });
  useProject(
    {
      ...defaultProject,
      id: projectId,
      name: 'env-app',
      accountId: 'team_dummy',
    },
    [
      {
        id: 'env_preview_url',
        key: 'PREVIEW_URL',
        value: 'preview.example',
        type: 'encrypted',
        target: ['preview'],
        createdAt: 1557241361455,
      },
    ]
  );
}

function link(projectIdInLink: string) {
  client.cwd = setupTmpDir();
  mkdirSync(join(client.cwd, '.vercel'));
  writeFileSync(
    join(client.cwd, '.vercel', 'project.json'),
    JSON.stringify({
      orgId: 'team_dummy',
      projectId: projectIdInLink,
      projectName: 'env-app',
    })
  );
}

describe('env with a token that cannot read its project', () => {
  beforeEach(() => {
    useTeams('team_dummy', { failNoAccess: true });
  });

  it.each([
    404, 403,
  ] as const)('lists the variables from the local link for an app token (project read %i)', async status => {
    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_dummy'));
    refuseProjectRead(status);
    link(projectId);
    client.setArgv('env', 'ls');

    const exitCode = await env(client);

    expect(exitCode, client.stderr.getFullOutput()).toEqual(0);
    expect(client.stdout.getFullOutput()).toContain('PREVIEW_URL');
    expect(client.stderr.getFullOutput()).toContain('team_dummy/env-app');
  });

  it('names the team of the local link by the slug introspection reports', async () => {
    vi.mocked(introspectToken).mockResolvedValue(
      useAppToken('team_dummy', { slug: 'dummy' })
    );
    refuseProjectRead(404);
    link(projectId);
    client.setArgv('env', 'ls');

    const exitCode = await env(client);

    expect(exitCode, client.stderr.getFullOutput()).toEqual(0);
    expect(client.stderr.getFullOutput()).toContain('dummy/env-app');
    expect(client.stderr.getFullOutput()).not.toContain('team_dummy/env-app');
  });

  it('does not use the local link for an app token bound to another team', async () => {
    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_other'));
    refuseProjectRead(404);
    link(projectId);
    client.setArgv('env', 'ls');

    const exitCode = await env(client);

    expect(exitCode).not.toEqual(0);
    expect(client.stdout.getFullOutput()).not.toContain('PREVIEW_URL');
  });

  it('does not use the local link for a user token', async () => {
    useUser();
    vi.mocked(introspectToken).mockResolvedValue({ active: false });
    refuseProjectRead(404);
    link(projectId);
    client.setArgv('env', 'ls');

    const exitCode = await env(client);

    expect(exitCode).not.toEqual(0);
    expect(client.stdout.getFullOutput()).not.toContain('PREVIEW_URL');
  });

  it('does not use the local link for a CLI login, which introspects with a client ID', async () => {
    useUser();
    vi.mocked(introspectToken).mockResolvedValue({
      active: true,
      client_id: VERCEL_CLI_CLIENT_ID,
      client_name: 'Vercel CLI',
    });
    refuseProjectRead(404);
    link(projectId);
    client.setArgv('env', 'ls');

    const exitCode = await env(client);

    expect(exitCode).not.toEqual(0);
    expect(client.stdout.getFullOutput()).not.toContain('PREVIEW_URL');
  });

  it('still reports PROJECT_UNAUTHORIZED for a user token refused the project', async () => {
    useUser();
    vi.mocked(introspectToken).mockResolvedValue({
      active: true,
      client_id: VERCEL_CLI_CLIENT_ID,
      client_name: 'Vercel CLI',
    });
    refuseProjectRead(403);
    link(projectId);
    client.setArgv('env', 'ls');

    await expect(env(client)).rejects.toMatchObject({
      code: 'PROJECT_UNAUTHORIZED',
    });
    expect(client.stdout.getFullOutput()).not.toContain('PREVIEW_URL');
  });

  it('does not use a local link whose project ID is unsafe in a URL', async () => {
    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_dummy'));
    refuseProjectRead(404);
    link('../prj_envapp');
    client.setArgv('env', 'ls');

    const exitCode = await env(client);

    expect(exitCode).not.toEqual(0);
    expect(client.stdout.getFullOutput()).not.toContain('PREVIEW_URL');
  });

  it.each([
    404, 403,
  ] as const)('lists the variables for an app token linked by VERCEL_ORG_ID and VERCEL_PROJECT_ID (project read %i)', async status => {
    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_dummy'));
    refuseProjectRead(status);
    client.cwd = setupTmpDir();
    vi.stubEnv('VERCEL_ORG_ID', 'team_dummy');
    vi.stubEnv('VERCEL_PROJECT_ID', projectId);
    client.setArgv('env', 'ls');

    const exitCode = await env(client);

    expect(exitCode, client.stderr.getFullOutput()).toEqual(0);
    expect(client.stdout.getFullOutput()).toContain('PREVIEW_URL');
    expect(client.stderr.getFullOutput()).toContain(`team_dummy/${projectId}`);
  });

  it.each([
    [403, 'team_dummy'],
    [403, undefined],
    [404, 'team_dummy'],
    [404, undefined],
  ] as const)('lists the variables of an app token given --project <id> (project read %i, current team %s)', async (status, currentTeam) => {
    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_dummy'));
    refuseProjectRead(status);
    client.cwd = setupTmpDir();
    client.config.currentTeam = currentTeam;
    client.setArgv('env', 'ls', '--project', projectId);

    const exitCode = await env(client);

    expect(exitCode, client.stderr.getFullOutput()).toEqual(0);
    expect(client.stdout.getFullOutput()).toContain('PREVIEW_URL');
  });

  it('does not use --project <id> for an app token bound to another team', async () => {
    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_other'));
    refuseProjectRead(403);
    client.cwd = setupTmpDir();
    client.config.currentTeam = 'team_dummy';
    client.setArgv('env', 'ls', '--project', projectId);

    await expect(env(client)).rejects.toMatchObject({ status: 403 });
    expect(client.stdout.getFullOutput()).not.toContain('PREVIEW_URL');
  });

  it('does not use --project <id> for a user token refused the project', async () => {
    useUser();
    vi.mocked(introspectToken).mockResolvedValue({
      active: true,
      client_id: VERCEL_CLI_CLIENT_ID,
      client_name: 'Vercel CLI',
    });
    refuseProjectRead(403);
    client.cwd = setupTmpDir();
    client.config.currentTeam = 'team_dummy';
    client.setArgv('env', 'ls', '--project', projectId);

    await expect(env(client)).rejects.toMatchObject({ status: 403 });
    expect(client.stdout.getFullOutput()).not.toContain('PREVIEW_URL');
  });
});
