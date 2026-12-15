import { beforeEach, describe, expect, it, vi } from 'vitest';
import deploy from '../../../../src/commands/deploy';
import * as gitMetaModule from '../../../../src/util/create-git-meta';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

describe('deploy — deployment_status_unavailable in non-interactive mode', () => {
  beforeEach(() => {
    vi.spyOn(gitMetaModule, 'createGitMeta').mockResolvedValue(undefined);
  });

  it('emits unknown_outcome with remote may_continue and inspect next step when status polling hits 429 under --no-retry', async () => {
    useUser();
    useTeams('team_dummy');
    useProject({ ...defaultProject, name: 'static', id: 'static' });

    const deploymentId = 'dpl_status_429';
    let statusChecks = 0;

    client.scenario.post('/v13/deployments', (_req, res) => {
      res.json({
        id: deploymentId,
        name: 'static',
        url: 'static-abc123.vercel.app',
        inspectorUrl: `https://vercel.com/acme/static/${deploymentId}`,
        readyState: 'BUILDING',
        alias: ['static.vercel.app'],
        aliasAssigned: false,
        target: 'production',
      });
    });

    client.scenario.get(`/v13/deployments/${deploymentId}`, (_req, res) => {
      statusChecks++;
      res.set('Retry-After', '60');
      res.status(429).json({
        error: { code: 'rate_limited', message: 'Too many requests' },
      });
    });

    client.scenario.get(
      `/v3/deployments/${deploymentId}/events`,
      (_req, res) => {
        res
          .status(404)
          .json({ error: { code: 'not_found', message: 'No events' } });
      }
    );

    client.cwd = setupUnitFixture('commands/deploy/static');
    client.nonInteractive = true;
    client.setArgv('deploy', '--non-interactive', '--no-retry');

    const exitCode = await deploy(client);

    expect(exitCode).toBe(1);
    expect(statusChecks).toBe(1);

    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'unknown_outcome',
      retryable: false,
      data: {
        remote: 'may_continue',
        deploymentId,
      },
      next: [
        {
          command: expect.stringContaining(`inspect ${deploymentId}`),
          when: 'check deployment status',
        },
      ],
    });
    expect(payload.message).toContain(deploymentId);
    expect(payload.message).toContain('The deployment may still complete.');
    expect(JSON.stringify(payload.next)).not.toContain('retry deploy');
  });
});
