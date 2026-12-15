import { describe, expect, it, vi } from 'vitest';
import redeploy from '../../../../src/commands/redeploy';
import { introspectToken } from '../../../../src/util/introspect-token';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';
import { useAppToken } from '../../../mocks/app-token';
import { client } from '../../../mocks/client';
import { useDeployment } from '../../../mocks/deployment';
import { defaultProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';

vi.mock('../../../../src/util/introspect-token', () => ({
  introspectToken: vi.fn(),
}));

function useAppTokenRedeploy(projectStatus: 200 | 403) {
  setupUnitFixture('commands/redeploy/simple-static');
  const teams = useTeams('team_dummy', { failNoAccess: true });
  const team = Array.isArray(teams) ? teams[0] : teams.teams[0];
  vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_dummy'));
  const creator = { id: 'app', email: 'a@b.c', name: 'App', username: 'app' };
  const project = {
    ...defaultProject,
    id: 'vercel-redeploy',
    name: 'vercel-redeploy',
  };
  const fromDeployment = useDeployment({ creator, project });
  const toDeployment = useDeployment({ creator, project });
  fromDeployment.team = team;
  toDeployment.team = team;
  const requests: { postQuery?: unknown } = {};
  client.scenario.post('/v13/deployments', (req, res) => {
    requests.postQuery = req.query;
    res.json(toDeployment);
  });
  client.scenario.get(
    '/projects/:projectNameOrId/custom-environments',
    (_req, res) => {
      res.json({ environments: [] });
    }
  );
  client.scenario.get('/v9/projects/:projectNameOrId', (_req, res) => {
    if (projectStatus === 200) {
      res.json(project);
    } else {
      res.status(403).json({ error: { code: 'forbidden', message: 'no' } });
    }
  });
  return { fromDeployment, requests };
}

describe('redeploy with an app token that can’t read its team', () => {
  it('redeploys a deployment in the token’s team', async () => {
    const { fromDeployment, requests } = useAppTokenRedeploy(200);
    client.setArgv('redeploy', fromDeployment.id);

    const exitCode = await redeploy(client);

    expect(exitCode, client.stderr.getFullOutput()).toEqual(0);
    expect(requests.postQuery).toMatchObject({ teamId: 'team_dummy' });
    expect(client.stderr.getFullOutput()).toContain(
      `Fetching deployment "${fromDeployment.id}" in team_dummy`
    );
  });

  it('fails when the project read is refused', async () => {
    const { fromDeployment } = useAppTokenRedeploy(403);
    client.setArgv('redeploy', fromDeployment.id);

    const exitCode = await redeploy(client);

    expect(exitCode).toEqual(1);
    expect(client.stderr.getFullOutput()).toContain('Error: no (403)');
  });
});
