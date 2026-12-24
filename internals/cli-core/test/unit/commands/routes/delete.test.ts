import { describe, it, expect, beforeEach, vi } from 'vitest';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useProject, defaultProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';
import {
  capturedBodies,
  useDeleteRoute,
  usePromoteRouteVersion,
} from '../../../mocks/routes';
import routes from '../../../../src/commands/routes';

describe('routes remove', () => {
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
    delete capturedBodies.delete;
  });

  it('should show help with --help flag', async () => {
    client.setArgv('routes', 'remove', '--help');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
  });

  it('should remove a route by name', async () => {
    useDeleteRoute();
    client.setArgv('routes', 'remove', 'Route A', '--yes');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput('Removed');
  });

  it('should remove a route by ID', async () => {
    useDeleteRoute();
    client.setArgv('routes', 'remove', 'route-b-id', '--yes');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput('Removed');
  });

  it('should remove multiple routes', async () => {
    useDeleteRoute();
    client.setArgv('routes', 'remove', 'Route A', 'Route B', '--yes');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput('Removed');
  });

  it('should error when no args provided', async () => {
    useDeleteRoute();
    client.setArgv('routes', 'remove');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(2);
  });

  it('should error when route not found', async () => {
    useDeleteRoute();
    client.setArgv('routes', 'remove', 'nonexistent', '--yes');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(1);
    await expect(client.stderr).toOutput('No route found');
  });

  it('should show what will be removed', async () => {
    useDeleteRoute();
    client.setArgv('routes', 'remove', 'Route A', '--yes');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput('Route A');
  });

  it('should work with rm alias', async () => {
    useDeleteRoute();
    client.setArgv('routes', 'rm', 'Route A', '--confirm-name', 'route-a-id');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput('Removed');
    expect(client.stderr.getFullOutput()).not.toContain('is deprecated');
  });

  it('warns that delete is deprecated', async () => {
    useDeleteRoute();
    client.setArgv('routes', 'delete', 'Route A', '--yes');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput(
      '`vercel routes delete` is deprecated. Use `vercel routes remove`.'
    );
  });

  it('should verify delete body contains correct route IDs', async () => {
    useDeleteRoute();
    client.setArgv('routes', 'remove', 'Route A', 'Route B', '--yes');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);

    const { capturedBodies } = await import('../../../mocks/routes');
    const body = capturedBodies.delete as any;
    expect(body.routeIds).toContain('route-a-id');
    expect(body.routeIds).toContain('route-b-id');
    expect(body.routeIds).toHaveLength(2);
  });

  describe('approval', () => {
    const effectA =
      'Stages the removal of route "Route A" (route-a-id, /path-0/(.*)) for project routes-test.';

    // No staged version yet, so the offer to promote can be made.
    function useOnlyChange() {
      useDeleteRoute({ hasStaging: false });
      usePromoteRouteVersion();
    }

    function asAgent() {
      client.isAgent = true;
      client.nonInteractive = true;
      (client.stdin as any).isTTY = false;
    }

    it('stages with --confirm-name and no prompt', async () => {
      useOnlyChange();
      client.setArgv(
        'routes',
        'remove',
        'Route A',
        '--confirm-name',
        'route-a-id'
      );

      expect(await routes(client)).toEqual(0);
      expect(capturedBodies.delete).toEqual({ routeIds: ['route-a-id'] });
      const output = client.stderr.getFullOutput();
      expect(output).not.toContain('Remove 1 route?');
      expect(output).not.toContain('Promote to production now?');
    });

    it('takes the route ID however the route was given', async () => {
      useOnlyChange();
      client.setArgv(
        'routes',
        'remove',
        'route-a-id',
        '--confirm-name',
        'route-a-id'
      );

      expect(await routes(client)).toEqual(0);
      expect(capturedBodies.delete).toEqual({ routeIds: ['route-a-id'] });
    });

    it('takes --confirm-name once for each route', async () => {
      useOnlyChange();
      client.setArgv(
        'routes',
        'remove',
        'Route A',
        'Route B',
        '--confirm-name',
        'route-a-id',
        '--confirm-name',
        'route-b-id'
      );

      expect(await routes(client)).toEqual(0);
      expect(capturedBodies.delete).toEqual({
        routeIds: ['route-a-id', 'route-b-id'],
      });
    });

    it('refuses when a route is not named', async () => {
      useOnlyChange();
      asAgent();
      client.setArgv(
        'routes',
        'remove',
        'Route A',
        'Route B',
        '--confirm-name',
        'route-a-id'
      );

      expect(await routes(client)).toEqual(2);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        reason: 'invalid_arguments',
        message:
          'Can\'t remove 2 routes. --confirm-name is missing for "route-b-id". Nothing was changed.',
      });
      expect(capturedBodies.delete).toBeUndefined();
    });

    it('warns that --yes is deprecated', async () => {
      useOnlyChange();
      client.setArgv('routes', 'remove', 'Route A', '--yes');

      expect(await routes(client)).toEqual(0);
      expect(capturedBodies.delete).toEqual({ routeIds: ['route-a-id'] });
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name route-a-id.'
      );
    });

    it('asks in a terminal and says what is staged', async () => {
      useOnlyChange();
      client.setArgv('routes', 'remove', 'Route A');
      const exitCodePromise = routes(client);

      await expect(client.stderr).toOutput('Remove 1 route?');
      expect(client.stderr.getFullOutput()).toContain(effectA);
      client.stdin.write('n\n');

      // People keep the exit code they had before.
      expect(await exitCodePromise).toEqual(0);
      expect(capturedBodies.delete).toBeUndefined();
    });

    it('stages after a yes, then offers to promote', async () => {
      useOnlyChange();
      client.setArgv('routes', 'remove', 'Route A');
      const exitCodePromise = routes(client);

      await expect(client.stderr).toOutput('Remove 1 route?');
      client.stdin.write('y\n');
      await expect(client.stderr).toOutput('Promote to production now?');
      client.stdin.write('n\n');

      expect(await exitCodePromise).toEqual(0);
      expect(capturedBodies.delete).toEqual({ routeIds: ['route-a-id'] });
      expect(capturedBodies.promote).toBeUndefined();
    });

    it('looks for other staged changes after the prompt, before offering to promote', async () => {
      let staged = false;
      client.scenario.get(
        '/v1/projects/:projectId/routes/versions',
        (_req, res) => {
          res.json({
            versions: [
              ...(staged
                ? [{ id: 'their-staging', isStaging: true, isLive: false }]
                : []),
              { id: 'live-version', isStaging: false, isLive: true },
            ],
          });
        }
      );
      useDeleteRoute({ hasStaging: false });
      usePromoteRouteVersion();

      client.setArgv('routes', 'remove', 'Route A');
      const exitCodePromise = routes(client);
      await expect(client.stderr).toOutput('Remove 1 route?');
      // Someone else stages a change while the prompt is open.
      staged = true;
      client.stdin.write('y\n');

      expect(await exitCodePromise).toEqual(0);
      expect(capturedBodies.delete).toEqual({ routeIds: ['route-a-id'] });
      const output = client.stderr.getFullOutput();
      expect(output).toContain('other staged changes');
      expect(output).not.toContain('Promote to production now?');
      expect(capturedBodies.promote).toBeUndefined();
    });

    it('keeps the JSON error a script got with --non-interactive', async () => {
      useOnlyChange();
      client.nonInteractive = true;
      client.setArgv('routes', 'remove', 'Route A', '--non-interactive');

      expect(await routes(client)).toEqual(1);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'confirmation_required',
      });
      expect(capturedBodies.delete).toBeUndefined();
    });

    it.each([
      ['y', { routeIds: ['route-a-id'] }],
      ['n', undefined],
    ])('keeps reading a piped %s', async (answer, body) => {
      useOnlyChange();
      client.stdin.isTTY = false;
      client.setArgv('routes', 'remove', 'Route A');
      const exitCodePromise = routes(client);

      await expect(client.stderr).toOutput('Remove 1 route? (y/N)');
      client.stdin.write(`${answer}\n`);

      expect(await exitCodePromise).toEqual(0);
      expect(capturedBodies.delete).toEqual(body);
      // Nobody is there to answer, so the offer to promote isn't made.
      expect(client.stderr.getFullOutput()).not.toContain(
        'Promote to production now?'
      );
    });

    it('stops with exit 1 when piped input ends without an answer', async () => {
      useOnlyChange();
      client.stdin.isTTY = false;
      client.setArgv('routes', 'remove', 'Route A');
      const exitCodePromise = routes(client);

      await expect(client.stderr).toOutput('Remove 1 route? (y/N)');
      client.stdin.end();

      expect(await exitCodePromise).toEqual(1);
      expect(capturedBodies.delete).toBeUndefined();
    });

    it('stops an agent, even with --yes, and stages nothing', async () => {
      useOnlyChange();
      asAgent();
      client.setArgv('routes', 'remove', 'Route A', '--yes');

      expect(await routes(client)).toEqual(2);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        message: "Can't remove 1 route without approval.",
        data: {
          consequence: 'destructive',
          kind: 'remove',
          noun: '1 route',
          targets: ['route-a-id'],
          effects: [
            effectA,
            'Nothing is live until the staged changes are published.',
          ],
        },
      });
      expect(payload.next[0].command).toBe(
        process.platform === 'win32'
          ? 'vercel routes remove "Route A" --confirm-name route-a-id'
          : "vercel routes remove 'Route A' --confirm-name route-a-id"
      );
      expect(capturedBodies.delete).toBeUndefined();
    });

    it('stages for an agent with --confirm-name', async () => {
      useOnlyChange();
      asAgent();
      client.setArgv(
        'routes',
        'remove',
        'Route A',
        '--confirm-name',
        'route-a-id'
      );

      expect(await routes(client)).toEqual(0);
      expect(capturedBodies.delete).toEqual({ routeIds: ['route-a-id'] });
      expect(client.stderr.getFullOutput()).not.toContain(
        'Promote to production now?'
      );
    });

    it('refuses a --confirm-name that names something else', async () => {
      useOnlyChange();
      asAgent();
      client.setArgv('routes', 'remove', 'Route A', '--confirm-name', 'other');

      expect(await routes(client)).toEqual(2);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        reason: 'invalid_arguments',
        message:
          'Can\'t remove 1 route. --confirm-name "other" isn\'t one of them. Nothing was changed.',
      });
      expect(capturedBodies.delete).toBeUndefined();
    });

    it('never puts the route name in the command it suggests', async () => {
      const routeName = 'pwn" & calc & "';
      client.scenario.get('/v1/projects/:projectId/routes', (_req, res) => {
        res.json({
          routes: [
            {
              id: 'route-evil-id',
              name: routeName,
              enabled: true,
              route: { src: '^/evil$', dest: '/safe' },
            },
          ],
          version: { id: 'live-version', isLive: true },
        });
      });
      useOnlyChange();
      asAgent();
      client.setArgv('routes', 'remove', 'route-evil-id');

      expect(await routes(client)).toEqual(2);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.next[0].command).toBe(
        'vercel routes remove route-evil-id --confirm-name route-evil-id'
      );
      // A person approving still sees which route it is.
      expect(payload.data.effects[0]).toContain(routeName);
      expect(capturedBodies.delete).toBeUndefined();
    });

    it('refuses a route whose stored ID is not safe to put in a command', async ({
      onTestFinished,
    }) => {
      const exit = vi
        .spyOn(process, 'exit')
        .mockImplementation(() => undefined as never);
      onTestFinished(() => exit.mockRestore());
      client.scenario.get('/v1/projects/:projectId/routes', (_req, res) => {
        res.json({
          routes: [
            {
              id: 'x" & calc & "',
              name: 'Unsafe Route',
              enabled: true,
              route: { src: '^/unsafe$', dest: '/dest' },
            },
          ],
          version: { id: 'live-version', isLive: true },
        });
      });
      useOnlyChange();
      asAgent();
      client.setArgv('routes', 'remove', 'Unsafe Route');

      expect(await routes(client)).toEqual(1);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'invalid_request',
      });
      expect(payload.next).toBeUndefined();
      expect(capturedBodies.delete).toBeUndefined();
    });
  });
});
