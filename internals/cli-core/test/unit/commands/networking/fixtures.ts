import { afterEach, beforeEach, vi } from 'vitest';
import networking from '../../../../src/commands/networking';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';

beforeEach(() => {
  client.cwd = setupTmpDir();
  // CI blocks prompts, so a test's result must not depend on the runner. A
  // test that needs CI stubs it again.
  vi.stubEnv('CI', '');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

export const endpoint = {
  endpointId: 'ple_example',
  teamId: 'team_example',
  projectId: 'prj_example',
  name: 'payments',
  vercelRegion: 'iad1',
  awsServiceName: 'com.amazonaws.us-east-1.s3',
  status: 'available',
  createdAt: 100,
  updatedAt: 100,
};

export function project(attributes: Record<string, unknown> = {}) {
  useUser();
  const team = useTeam('team_example');
  client.config.currentTeam = 'team_example';
  client.scenario.get('/v9/projects/:project', (req, res) => {
    const project = {
      id: 'prj_example',
      accountId: 'team_example',
      name: 'example',
      ...attributes,
    };

    if (req.query.teamId && req.query.teamId !== project.accountId) {
      res
        .status(404)
        .json({ error: { code: 'not_found', message: 'Project not found' } });
      return;
    }

    res.json(project);
  });

  return team;
}

/** No endpoints on either parent yet, so a new one is the included one. */
export function noEndpoints() {
  client.scenario.get('/v1/networking/privatelink/endpoints', (_req, res) =>
    res.json([])
  );
  client.scenario.get(
    '/v1/networking/networks/:network/privatelink/endpoints',
    (_req, res) => res.json([])
  );
}

export function run(...args: string[]) {
  client.setArgv('networking', 'privatelink', ...args);

  return networking(client);
}

/** The endpoint as error output carries it: its ID and status only. */
export function evidence(item: { endpointId: string; status?: string }) {
  return {
    endpointId: item.endpointId,
    ...(item.status ? { status: item.status } : {}),
  };
}
