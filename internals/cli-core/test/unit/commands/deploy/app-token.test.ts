import { beforeEach, describe, expect, it, vi } from 'vitest';
import deploy from '../../../../src/commands/deploy';
import { introspectToken } from '../../../../src/util/introspect-token';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';
import { useAppToken } from '../../../mocks/app-token';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';

vi.mock('../../../../src/util/introspect-token', () => ({
  introspectToken: vi.fn(),
}));

const deploymentId = 'dpl_app_token_init';

describe('deploy init with an app token that cannot read its team', () => {
  let created = 0;

  beforeEach(() => {
    created = 0;
    useTeams('team_dummy', { failNoAccess: true });
    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_dummy'));
    useProject({ ...defaultProject, name: 'static', id: 'static' });
    const deployment = {
      creator: { uid: 'cl_app', username: 'App' },
      id: deploymentId,
      url: 'static-app-token.vercel.app',
      inspectorUrl: `https://vercel.com/team_dummy/static/${deploymentId}`,
      readyState: 'INITIALIZING',
      target: 'production',
    };
    client.scenario.post('/v13/deployments', (_req, res) => {
      created++;
      res.json(deployment);
    });
    client.scenario.get(`/v13/deployments/${deploymentId}`, (_req, res) => {
      res.json({ ...deployment, aliasAssigned: false, alias: [] });
    });
  });

  it('creates the deployment in the linked project', async () => {
    client.cwd = setupUnitFixture('commands/deploy/static');
    client.setArgv('deploy', 'init', '--json');

    const exitCode = await deploy(client);

    expect(exitCode, client.stderr.getFullOutput()).toEqual(0);
    expect(created).toEqual(1);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      id: deploymentId,
    });
  });
});
