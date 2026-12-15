import { describe, expect, it } from 'vitest';
import { client } from '../../../mocks/client';
import project from '../../../../src/commands/project';
import { defaultProject, useProject } from '../../../mocks/project';
import { useUser } from '../../../mocks/user';

describe('project keep', () => {
  it("removes the scheduled deletion in the project's own team", async () => {
    useUser();
    useProject({
      ...defaultProject,
      id: 'prj_keep',
      name: 'my-project',
      accountId: 'team_project_owner',
    });

    let deletedFor: string | undefined;
    let teamId: unknown;
    client.scenario.delete('/v1/projects/:projectId/expiration', (req, res) => {
      deletedFor = req.params.projectId;
      teamId = req.query.teamId;
      res.status(204).end();
    });

    client.setArgv('project', 'keep', 'my-project');
    await expect(project(client)).resolves.toEqual(0);
    expect(deletedFor).toBe('prj_keep');
    expect(teamId).toBe('team_project_owner');
    await expect(client.stderr).toOutput(
      'my-project will no longer be deleted automatically'
    );
  });

  it('succeeds when the project is not scheduled for deletion', async () => {
    useUser();
    useProject({ ...defaultProject, id: 'prj_keep', name: 'my-project' });

    client.scenario.delete(
      '/v1/projects/:projectId/expiration',
      (_req, res) => {
        res.status(404).json({
          error: {
            code: 'project_expiration_not_found',
            message: 'Project has no expiration.',
          },
        });
      }
    );

    client.setArgv('project', 'keep', 'my-project');
    await expect(project(client)).resolves.toEqual(0);
    await expect(client.stderr).toOutput(
      'my-project is not scheduled for deletion'
    );
  });
});
