import { afterEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import getProjectByDeployment from '../../../../src/util/projects/get-project-by-deployment';
import { useTeam, useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import { useDeployment } from '../../../mocks/deployment';
import { defaultProject, useProject } from '../../../mocks/project';
import { introspectToken } from '../../../../src/util/introspect-token';

vi.mock('../../../../src/util/introspect-token', () => ({
  introspectToken: vi.fn(),
}));

const introspectTokenMock = vi.mocked(introspectToken);

describe('getProjectByDeployment', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    introspectTokenMock.mockReset();
  });

  it('should get project and deployment', async () => {
    const user = useUser();
    const { project: p } = useProject({
      ...defaultProject,
      id: 'foo',
      name: 'foo',
    });
    const d = useDeployment({
      creator: user,
      createdAt: Date.now(),
      project: p,
    });

    const { deployment, project } = await getProjectByDeployment({
      client,
      deployId: d.id,
    });

    expect(project.id).toBe(p.id);
    expect(deployment.id).toBe(d.id);
  });

  it('should get project and deployment associated to a team', async () => {
    const team = useTeam('team_dummy');
    const user = useUser();
    const { project: p } = useProject({
      ...defaultProject,
      id: 'foo',
      name: 'foo',
    });
    const d = useDeployment({
      creator: {
        id: team.id,
        name: team.name,
        email: user.email,
        username: team.slug,
      },
      createdAt: Date.now(),
      project: p,
    });

    client.config.currentTeam = team.id;
    d.team = team;

    const { deployment, project } = await getProjectByDeployment({
      client,
      deployId: d.id,
    });

    expect(project.id).toBe(p.id);
    expect(deployment.id).toBe(d.id);
  });

  it("should error if deployment team doesn't match current user's team", async () => {
    const team = useTeam('team_dummy');
    const user = useUser();
    const { project: p } = useProject({
      ...defaultProject,
      id: 'foo',
      name: 'foo',
    });
    const d = useDeployment({
      creator: {
        id: team.id,
        name: team.name,
        email: user.email,
        username: team.slug,
      },
      createdAt: Date.now(),
      project: p,
    });

    client.config.currentTeam = team.id;

    await expect(
      getProjectByDeployment({
        client,
        deployId: d.id,
      })
    ).rejects.toThrowError("Deployment doesn't belong to current team");

    client.config.currentTeam = undefined;
    d.team = team;

    await expect(
      getProjectByDeployment({
        client,
        deployId: d.id,
      })
    ).rejects.toThrowError('Deployment belongs to a different team');
  });

  describe('with an app token', () => {
    const creator = {
      id: 'user_app',
      email: 'app@example.com',
      name: 'App',
      username: 'app',
    };

    /** A team whose `/teams/:id` lookup the token is refused. */
    function useUnreadableTeam(
      options: Parameters<typeof useTeams>[1] = { failNoAccess: true }
    ) {
      const teams = useTeams('team_app', { ...options, apiVersion: 1 });
      return (Array.isArray(teams) ? teams : teams.teams)[0];
    }

    function useAppToken(team: { id: string; slug: string }) {
      client.scenario.get('/v2/user', (_req, res) => {
        res.status(403).json({ error: { message: 'forbidden' } });
      });
      introspectTokenMock.mockResolvedValue({
        active: true,
        client_id: 'app_dummy',
        client_name: 'Dummy App',
        team,
      });
    }

    it('should get the deployment when the token cannot read its team', async () => {
      // Project-level permissions only: `/teams/:id` is refused, but the
      // deployment and project are readable.
      const team = useUnreadableTeam();
      useAppToken(team);
      const { project: p } = useProject({
        ...defaultProject,
        id: 'foo',
        name: 'foo',
      });
      const d = useDeployment({ creator, project: p });
      d.team = team;

      const { contextName, deployment, project } = await getProjectByDeployment(
        { client, deployId: d.id }
      );

      // Introspection reports the token's team slug.
      expect(contextName).toBe(team.slug);
      expect(project.id).toBe(p.id);
      expect(deployment.id).toBe(d.id);
      expect(client.config.currentTeam).toBe(team.id);
    });

    it('names the team by ID when introspection has no slug', async () => {
      const team = useUnreadableTeam();
      useAppToken({ id: team.id } as { id: string; slug: string });
      const { project: p } = useProject({
        ...defaultProject,
        id: 'foo',
        name: 'foo',
      });
      const d = useDeployment({ creator, project: p });
      d.team = team;

      const { contextName } = await getProjectByDeployment({
        client,
        deployId: d.id,
      });

      expect(contextName).toBe(team.id);
    });

    it("should error if the deployment isn't in the token's team", async () => {
      const team = useUnreadableTeam();
      useAppToken(team);
      const { project: p } = useProject({
        ...defaultProject,
        id: 'foo',
        name: 'foo',
      });
      const d = useDeployment({ creator, project: p });
      d.team = { id: 'team_other', name: 'other', slug: 'other' };

      await expect(
        getProjectByDeployment({ client, deployId: d.id })
      ).rejects.toThrowError("Deployment doesn't belong to current team");
    });

    it('should still fail when the team lookup is refused for another reason', async () => {
      const team = useUnreadableTeam({ failWithCustom403Code: true });
      useAppToken(team);
      const { project: p } = useProject({
        ...defaultProject,
        id: 'foo',
        name: 'foo',
      });
      const d = useDeployment({ creator, project: p });
      d.team = team;

      await expect(
        getProjectByDeployment({ client, deployId: d.id })
      ).rejects.toMatchObject({ status: 403, code: 'custom_error_code' });
    });
  });
});
