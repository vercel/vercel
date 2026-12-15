import { beforeEach, describe, expect, it, vi } from 'vitest';
import rollingRelease from '../../../../src/commands/rolling-release';
import requestRollingRelease from '../../../../src/commands/rolling-release/request-rolling-release';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';

vi.mock('../../../../src/commands/rolling-release/request-rolling-release');

const mockedRequestRollingRelease = vi.mocked(requestRollingRelease);

// A token that can act on the linked project but is refused `/teams/:id`
// (an app token without `read:team`).
describe('rolling-release with a token that cannot read its team', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedRequestRollingRelease.mockResolvedValue({
      state: 'ACTIVE',
    } as Awaited<ReturnType<typeof requestRollingRelease>>);
  });

  it('resolves the linked project without reading the team', async () => {
    useTeams('team_dummy', { failNoAccess: true, apiVersion: 1 });
    useProject({
      ...defaultProject,
      id: 'vercel-promote',
      name: 'vercel-promote',
    });
    client.cwd = setupUnitFixture('commands/promote/simple-next-site');
    client.setArgv('rolling-release', 'inspect');

    expect(await rollingRelease(client)).toBe(0);
    expect(mockedRequestRollingRelease).toHaveBeenCalledWith({
      client,
      projectId: 'vercel-promote',
      teamId: 'team_dummy',
    });
    expect(client.config.currentTeam).toBe('team_dummy');
  });
});
