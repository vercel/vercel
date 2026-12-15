import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import firewall from '../../../../src/commands/firewall';
import { introspectToken } from '../../../../src/util/introspect-token';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { useAppToken } from '../../../mocks/app-token';
import { client } from '../../../mocks/client';
import {
  capturedRequests,
  createBypassRule,
  createConfig,
  useAddBypass,
  useListTeamFirewallConfigs,
  useRemoveBypass,
} from '../../../mocks/firewall';
import { useTeams } from '../../../mocks/team';

vi.mock('../../../../src/util/introspect-token', () => ({
  introspectToken: vi.fn(),
}));

const projectId = 'prj_firewallapp';

/** Answers a read of the linked project the way the API does when the token can't read it. */
function refuseProjectRead(status: 403 | 404) {
  client.scenario.get(`/v9/projects/${projectId}`, (_req, res) => {
    res.status(status).json({
      error:
        status === 404
          ? { code: 'not_found', message: 'Project not found' }
          : { code: 'forbidden', message: 'Not allowed' },
    });
  });
}

function link() {
  client.cwd = setupTmpDir();
  mkdirSync(join(client.cwd, '.vercel'));
  writeFileSync(
    join(client.cwd, '.vercel', 'project.json'),
    JSON.stringify({
      orgId: 'team_dummy',
      projectId,
      projectName: 'firewall-app',
    })
  );
}

function useGetBypassFor() {
  const queries: Record<string, unknown>[] = [];
  client.scenario.get('/v1/security/firewall/bypass', (req, res) => {
    queries.push({ ...req.query });
    res.json({ result: [createBypassRule(1)] });
  });
  return queries;
}

describe('firewall with an app token that cannot read its project or team', () => {
  beforeEach(() => {
    useTeams('team_dummy', { failNoAccess: true });
    for (const key of Object.keys(capturedRequests)) {
      delete (capturedRequests as Record<string, unknown>)[key];
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    404, 403,
  ] as const)('lists system bypass rules from the local link (project read %i)', async status => {
    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_dummy'));
    refuseProjectRead(status);
    link();
    const queries = useGetBypassFor();
    client.setArgv('firewall', 'system-bypass', 'list');

    const exitCode = await firewall(client);

    expect(exitCode, client.stderr.getFullOutput()).toEqual(0);
    expect(queries).toEqual([
      expect.objectContaining({ projectId, teamId: 'team_dummy' }),
    ]);
  });

  it('lists system bypass rules for VERCEL_ORG_ID and VERCEL_PROJECT_ID', async () => {
    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_dummy'));
    refuseProjectRead(403);
    client.cwd = setupTmpDir();
    vi.stubEnv('VERCEL_ORG_ID', 'team_dummy');
    vi.stubEnv('VERCEL_PROJECT_ID', projectId);
    const queries = useGetBypassFor();
    client.setArgv('firewall', 'system-bypass', 'list');

    const exitCode = await firewall(client);

    expect(exitCode, client.stderr.getFullOutput()).toEqual(0);
    expect(queries).toEqual([
      expect.objectContaining({ projectId, teamId: 'team_dummy' }),
    ]);
  });

  it('lists system bypass rules from the local link with --json', async () => {
    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_dummy'));
    refuseProjectRead(403);
    link();
    const queries = useGetBypassFor();
    client.setArgv('firewall', 'system-bypass', 'list', '--json');

    const exitCode = await firewall(client);

    expect(exitCode, client.stderr.getFullOutput()).toEqual(0);
    expect(queries).toEqual([
      expect.objectContaining({ projectId, teamId: 'team_dummy' }),
    ]);
  });

  it('adds and removes a system bypass rule from the local link', async () => {
    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_dummy'));
    refuseProjectRead(403);
    link();
    useAddBypass();
    useRemoveBypass();

    client.setArgv('firewall', 'system-bypass', 'add', '10.0.0.1', '--yes');
    expect(await firewall(client), client.stderr.getFullOutput()).toEqual(0);
    client.setArgv('firewall', 'system-bypass', 'remove', '10.0.0.1', '--yes');
    expect(await firewall(client), client.stderr.getFullOutput()).toEqual(0);

    expect(capturedRequests.addBypass?.sourceIp).toBe('10.0.0.1');
    expect(capturedRequests.removeBypass?.sourceIp).toBe('10.0.0.1');
  });

  it('does not use the local link for an app token bound to another team', async () => {
    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_other'));
    refuseProjectRead(404);
    link();
    const queries = useGetBypassFor();
    client.setArgv('firewall', 'system-bypass', 'list');

    const exitCode = await firewall(client);

    expect(exitCode).not.toEqual(0);
    expect(queries).toEqual([]);
  });

  it('reads the team config at --team-level without reading the team', async () => {
    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_dummy'));
    client.cwd = setupTmpDir();
    useListTeamFirewallConfigs(
      createConfig({ projectKey: 'v1_sc#active' }),
      null
    );
    client.setArgv('firewall', 'diff', '--team-level');

    const exitCode = await firewall(client);

    expect(exitCode, client.stderr.getFullOutput()).toEqual(0);
    expect(capturedRequests.teamConfigQuery?.teamId).toBe('team_dummy');
  });
});
