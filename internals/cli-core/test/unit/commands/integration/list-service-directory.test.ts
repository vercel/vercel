import { beforeEach, describe, expect, it, vi } from 'vitest';
import { outputFile } from 'fs-extra';
import { join } from 'path';
import integrationCommand from '../../../../src/commands/integration';
import {
  isExperimentalServicesEnabled,
  tryDetectServices,
} from '../../../../src/util/projects/detect-services';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import { type Team, useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

vi.mock('../../../../src/util/projects/detect-services');

describe('integration list in a service directory', () => {
  let team: Team;
  let projectRoot: string;
  let storesRequested: boolean;

  beforeEach(async () => {
    vi.mocked(isExperimentalServicesEnabled).mockResolvedValue(true);
    vi.mocked(tryDetectServices).mockResolvedValue({
      services: [{ name: 'api', slug: 'api', directory: 'services/api' }],
    } as unknown as Awaited<ReturnType<typeof tryDetectServices>>);

    useUser();
    const teams = useTeams('team_dummy');
    team = Array.isArray(teams) ? teams[0] : teams.teams[0];
    client.config.currentTeam = team.id;

    projectRoot = setupTmpDir();
    await outputFile(
      join(projectRoot, 'services', 'api', 'package.json'),
      '{}'
    );
    client.cwd = join(projectRoot, 'services', 'api');

    storesRequested = false;
    client.scenario.get('/:version/storage/stores', (_req, res) => {
      storesRequested = true;
      res.json({ stores: [] });
    });
  });

  it('should error when the linked project of the parent directory is not found', async () => {
    await outputFile(
      join(projectRoot, '.vercel', 'project.json'),
      JSON.stringify({ projectId: 'prj_gone', orgId: team.id })
    );
    client.scenario.get('/v9/projects/:projectName', (_req, res) => {
      return res.status(404).json({});
    });

    client.setArgv('integration', 'list');
    const exitCode = await integrationCommand(client);
    expect(exitCode, 'exit code for "integration"').toEqual(1);
    await expect(client.stderr).toOutput(
      'Error: No project linked. Either use `vc link` to link a project, or the `--all` option to list all resources.'
    );
    expect(storesRequested).toBe(false);
  });

  it('lists the team when the parent directory has no link', async () => {
    await outputFile(join(projectRoot, 'vercel.json'), '{}');

    client.setArgv('integration', 'list');
    const exitCode = await integrationCommand(client);
    expect(exitCode, 'exit code for "integration"').toEqual(0);
    await expect(client.stderr).toOutput(
      `No resources in ${team.slug} (no project linked).`
    );
    expect(storesRequested).toBe(true);
  });
});
