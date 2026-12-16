import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import pageIntegrity from '../../../../src/commands/page-integrity';
import { introspectToken } from '../../../../src/util/introspect-token';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';
import { useAppToken } from '../../../mocks/app-token';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';

vi.mock('../../../../src/util/introspect-token', () => ({
  introspectToken: vi.fn(),
}));

const base = '/v1/security/page-integrity';
const teamId = 'team_dummy';
const projectId = 'schedules-test-project';

describe('page-integrity with an app token that cannot read its team', () => {
  let configQueries: Record<string, unknown>[];

  beforeEach(() => {
    vi.stubEnv('VERCEL_ORG_ID', undefined);
    vi.stubEnv('VERCEL_PROJECT_ID', undefined);
    configQueries = [];
    useTeams(teamId, { failNoAccess: true });
    vi.mocked(introspectToken).mockResolvedValue(useAppToken(teamId));
    useProject({
      ...defaultProject,
      id: projectId,
      name: 'schedules-test',
      accountId: teamId,
    });
    client.cwd = setupUnitFixture('commands/schedules');
    client.scenario.get(`${base}/config`, (req, res) => {
      configQueries.push({ ...req.query });
      res.json({ enabled: false, enabledForPaths: [] });
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('shows the status of the linked project', async () => {
    client.setArgv('page-integrity', 'status', '--json');

    const exitCode = await pageIntegrity(client);

    expect(exitCode, client.stderr.getFullOutput()).toBe(0);
    expect(configQueries).toEqual([
      expect.objectContaining({ projectId, teamId }),
    ]);
  });
});
