import { describe, it, expect, beforeEach, vi } from 'vitest';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useProject, defaultProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import {
  setupTmpDir,
  setupUnitFixture,
} from '../../../helpers/setup-unit-fixture';
import {
  capturedBodies,
  useEditRoute,
  usePromoteRouteVersion,
} from '../../../mocks/routes';
import routes from '../../../../src/commands/routes';

describe('routes enable', () => {
  beforeEach(() => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'routes-test-project',
      name: 'routes-test',
    });
    const cwd = setupUnitFixture('commands/routes');
    client.cwd = cwd;
  });

  it('should show help with --help flag', async () => {
    client.setArgv('routes', 'enable', '--help');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
  });

  it('should enable a disabled route', async () => {
    useEditRoute();
    client.setArgv('routes', 'enable', 'Disabled Route');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput('Enabled');
  });

  it('enables a route for the project selected by --project', async () => {
    client.cwd = setupTmpDir();
    client.config.currentTeam = 'team_dummy';
    useProject({
      ...defaultProject,
      id: 'explicit-routes',
      name: 'explicit-routes',
      accountId: 'team_dummy',
    });
    useEditRoute();
    client.setArgv(
      'routes',
      'enable',
      'Disabled Route',
      '--project',
      'explicit-routes'
    );

    await expect(routes(client)).resolves.toEqual(0);
    await expect(client.stderr).toOutput('Enabled');
  });

  it('should report already enabled', async () => {
    useEditRoute();
    client.setArgv('routes', 'enable', 'Enabled Route');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput('already enabled');
  });

  it('should error when no args provided', async () => {
    useEditRoute();
    client.setArgv('routes', 'enable');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(2);
  });

  it('should error when route not found', async () => {
    useEditRoute();
    client.setArgv('routes', 'enable', 'nonexistent');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(1);
    await expect(client.stderr).toOutput('No route found');
  });

  it('should send enabled: true in PATCH body', async () => {
    useEditRoute();
    client.setArgv('routes', 'enable', 'Disabled Route');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);

    const { capturedBodies } = await import('../../../mocks/routes');
    const body = capturedBodies.edit as any;
    expect(body.route.enabled).toBe(true);
  });

  it('should handle API error gracefully', async () => {
    const { useEditRouteWithApiError } = await import('../../../mocks/routes');
    useEditRouteWithApiError();
    client.setArgv('routes', 'enable', 'Test Route');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(1);
    await expect(client.stderr).toOutput('not enabled');
  });

  it('reports invalid_request without a PATCH for an unsafe stored ID', async ({
    onTestFinished,
  }) => {
    const fetch = vi.spyOn(client, 'fetch');
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation(() => undefined as never);
    onTestFinished(() => {
      fetch.mockRestore();
      exit.mockRestore();
    });
    client.nonInteractive = true;

    client.scenario.get('/v1/projects/:projectId/routes', (_req, res) => {
      res.json({
        routes: [
          {
            id: 'other-project/routes/abc',
            name: 'Unsafe Route',
            enabled: false,
            route: { src: '/unsafe', dest: '/dest' },
            routeType: 'rewrite',
          },
        ],
        version: {
          id: 'live-version',
          lastModified: Date.now(),
          isLive: true,
          ruleCount: 1,
        },
      });
    });

    client.scenario.get(
      '/v1/projects/:projectId/routes/versions',
      (_req, res) => {
        res.json({ versions: [] });
      }
    );

    client.setArgv('routes', 'enable', 'Unsafe Route', '--non-interactive');

    expect(await routes(client)).toEqual(1);
    expect(fetch).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ method: 'PATCH' })
    );
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'error',
      reason: 'invalid_request',
    });
  });

  describe('offer to promote', () => {
    // No staged version yet, so the offer to promote can be made.
    function useOnlyChange() {
      useEditRoute({ hasStaging: false });
      usePromoteRouteVersion();
    }

    it('is made in a terminal', async () => {
      useOnlyChange();
      client.setArgv('routes', 'enable', 'Disabled Route');
      const exitCodePromise = routes(client);

      await expect(client.stderr).toOutput('Promote to production now?');
      client.stdin.write('n\n');
      expect(await exitCodePromise).toEqual(0);
      expect(capturedBodies.promote).toBeUndefined();
    });

    it('is not made without a terminal', async () => {
      useOnlyChange();
      client.stdin.isTTY = false;
      client.setArgv('routes', 'enable', 'Disabled Route');

      expect(await routes(client)).toEqual(0);
      const output = client.stderr.getFullOutput();
      expect(output).toContain('Enabled');
      expect(output).not.toContain('Promote to production now?');
      expect(capturedBodies.promote).toBeUndefined();
    });

    it('is not made to an agent', async () => {
      useOnlyChange();
      client.isAgent = true;
      client.nonInteractive = true;
      client.stdin.isTTY = false;
      client.setArgv('routes', 'enable', 'Disabled Route');

      expect(await routes(client)).toEqual(0);
      expect(
        (capturedBodies.edit as { route: { enabled: boolean } }).route.enabled
      ).toBe(true);
      expect(client.stderr.getFullOutput()).not.toContain(
        'Promote to production now?'
      );
      expect(capturedBodies.promote).toBeUndefined();
    });
  });
});
