import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import list from '../../../../src/commands/list';
import { introspectToken } from '../../../../src/util/introspect-token';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { useAppToken } from '../../../mocks/app-token';
import { client } from '../../../mocks/client';
import { useDeployment } from '../../../mocks/deployment';
import { defaultProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

vi.mock('../../../../src/util/introspect-token', () => ({
  introspectToken: vi.fn(),
}));

function linkProject() {
  const cwd = setupTmpDir();
  mkdirSync(join(cwd, '.vercel'));
  writeFileSync(
    join(cwd, '.vercel', 'project.json'),
    JSON.stringify({
      orgId: 'team_dummy',
      projectId: 'prj_linked',
      projectName: 'linked',
    })
  );
  client.cwd = cwd;
}

function refuseProjectRead(status: 403 | 404) {
  let projectReads = 0;
  client.scenario.get('/v9/projects/:id', (_req, res) => {
    projectReads++;
    if (status === 404) {
      res
        .status(404)
        .json({ error: { code: 'not_found', message: 'Project not found' } });
    } else {
      res.status(403).json({ error: { code: 'forbidden', message: 'no' } });
    }
  });
  return () => projectReads;
}

describe('list with an app token that can read neither its team nor the project', () => {
  beforeEach(() => {
    useTeams('team_dummy', { failNoAccess: true });
    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_dummy'));
  });

  it.each([
    404, 403,
  ] as const)('lists deployments of the linked project when the project read returns %i', async status => {
    linkProject();
    const getProjectReads = refuseProjectRead(status);
    const deployment = useDeployment({
      creator: { id: 'user', email: 'a@b.c', name: 'A', username: 'a' },
      project: { ...defaultProject, id: 'prj_linked', name: 'linked' },
    });
    client.setArgv('list');

    const exitCode = await list(client);

    const stderr = client.stderr.getFullOutput();
    expect(exitCode, stderr).toEqual(0);
    expect(getProjectReads()).toBeGreaterThan(0);
    expect(stderr).toContain('Fetching deployments in team_dummy');
    expect(stderr).toContain(deployment.url);
  });

  it.each([
    404, 403,
  ] as const)('lists deployments of a project argument it can’t read (project read %i)', async status => {
    client.cwd = setupTmpDir();
    refuseProjectRead(status);
    let projectIdQuery: unknown;
    client.scenario.get('/v6/deployments', (req, res) => {
      projectIdQuery = req.query.projectId;
      res.json({ deployments: [], pagination: { count: 0 } });
    });
    client.setArgv('list', 'linked');

    const exitCode = await list(client);

    expect(exitCode, client.stderr.getFullOutput()).toEqual(0);
    expect(projectIdQuery).toEqual('linked');
  });

  it('does not list a project argument for an app token bound to another team', async () => {
    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_other'));
    client.cwd = setupTmpDir();
    client.config.currentTeam = 'team_dummy';
    refuseProjectRead(403);
    client.setArgv('list', 'linked');

    await expect(list(client)).rejects.toMatchObject({ status: 403 });
  });
});

describe('list with a user token that can’t read the linked project', () => {
  beforeEach(() => {
    vi.mocked(introspectToken).mockReset();
    useUser();
    useTeams('team_dummy');
  });

  it('fails on a 403 without falling back to the local link', async () => {
    linkProject();
    refuseProjectRead(403);
    client.setArgv('list');

    await expect(list(client)).rejects.toThrow(
      'Could not retrieve Project Settings'
    );
    expect(introspectToken).not.toHaveBeenCalled();
  });

  it('lists all deployments on a 404, as when the directory is not linked', async () => {
    linkProject();
    refuseProjectRead(404);
    let projectIdQuery: unknown;
    client.scenario.get('/v6/deployments', (req, res) => {
      projectIdQuery = req.query.projectId;
      res.json({ deployments: [], pagination: { count: 0 } });
    });
    client.setArgv('list');

    const exitCode = await list(client);

    expect(exitCode, client.stderr.getFullOutput()).toEqual(0);
    expect(projectIdQuery).toBeUndefined();
    expect(introspectToken).not.toHaveBeenCalled();
  });

  it('fails on a 403 for a project argument', async () => {
    client.cwd = setupTmpDir();
    refuseProjectRead(403);
    client.setArgv('list', 'linked');

    await expect(list(client)).rejects.toMatchObject({ status: 403 });
  });
});
