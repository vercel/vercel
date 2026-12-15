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
  usePromoteRouteVersion,
  useStageRoutes,
} from '../../../mocks/routes';
import { shellQuoteRouteIdentifierForSuggestion } from '../../../../src/commands/routes/shared';
import routes from '../../../../src/commands/routes';
import { help } from '../../../../src/commands/help';
import {
  reorderSubcommand,
  routesCommand,
} from '../../../../src/commands/routes/command';

function withPlatform(platform: NodeJS.Platform, fn: () => void) {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { value: platform });
  try {
    fn();
  } finally {
    Object.defineProperty(process, 'platform', original);
  }
}

describe('routes reorder', () => {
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
    delete capturedBodies.stage;
  });

  it('suggested reorder command keeps single quotes around spaced route names', () => {
    withPlatform('linux', () => {
      expect(shellQuoteRouteIdentifierForSuggestion('route-id')).toBe(
        'route-id'
      );
      expect(
        shellQuoteRouteIdentifierForSuggestion('Rewrite /abc to root')
      ).toBe("'Rewrite /abc to root'");
      expect(shellQuoteRouteIdentifierForSuggestion('API Rewrite')).toBe(
        "'API Rewrite'"
      );
    });
  });

  it('suggested reorder command quotes shell metacharacters in route names', () => {
    withPlatform('linux', () => {
      expect(shellQuoteRouteIdentifierForSuggestion('$(rm -rf ~)')).toBe(
        "'$(rm -rf ~)'"
      );
      expect(shellQuoteRouteIdentifierForSuggestion('Route; rm -rf ~')).toBe(
        "'Route; rm -rf ~'"
      );
      expect(shellQuoteRouteIdentifierForSuggestion('Route "quoted"')).toBe(
        `'Route "quoted"'`
      );
      expect(shellQuoteRouteIdentifierForSuggestion("a' & calc & '")).toBe(
        `'a'\\'' & calc & '\\'''`
      );
    });
  });

  it('suggested reorder command double-quotes route names for cmd.exe on Windows', () => {
    withPlatform('win32', () => {
      expect(shellQuoteRouteIdentifierForSuggestion('route-id')).toBe(
        'route-id'
      );
      expect(shellQuoteRouteIdentifierForSuggestion('API Rewrite')).toBe(
        '"API Rewrite"'
      );
      expect(shellQuoteRouteIdentifierForSuggestion("a' & calc & '")).toBe(
        `"a' & calc & '"`
      );
      expect(shellQuoteRouteIdentifierForSuggestion('a | b > c; d')).toBe(
        '"a | b > c; d"'
      );
    });
  });

  it('suggested reorder command uses a placeholder for route names Windows shells expand', () => {
    withPlatform('win32', () => {
      for (const name of [
        'a" & calc & "',
        'a %PATH% b',
        'a !x! b',
        'a ^& b',
        'a $(calc) b',
        'a `calc` b',
        'a\r\ncalc',
        'a \u201D & calc & \u201C b',
        'trailing\\',
        'C:\\x y',
      ]) {
        expect(shellQuoteRouteIdentifierForSuggestion(name)).toBe('<route>');
      }
      expect(shellQuoteRouteIdentifierForSuggestion('a\\', '<name>')).toBe(
        '<name>'
      );
    });
  });

  it('suggested reorder command keeps POSIX quoting for backslashes', () => {
    withPlatform('linux', () => {
      expect(shellQuoteRouteIdentifierForSuggestion('trailing\\')).toBe(
        "'trailing\\'"
      );
    });
  });

  it('should show help with --help flag', async () => {
    client.setArgv('routes', 'reorder', '--help');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
  });

  it('should reorder to first position with --first', async () => {
    useStageRoutes();
    client.setArgv('routes', 'reorder', 'Route 3', '--first', '--yes');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput('Moved');
  });

  it('should reorder to last position with --last', async () => {
    useStageRoutes();
    client.setArgv('routes', 'reorder', 'Route 1', '--last', '--yes');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput('Moved');
  });

  it('should reorder with numeric --position', async () => {
    useStageRoutes();
    client.setArgv('routes', 'reorder', 'Route 4', '--position', '2', '--yes');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput('Moved');
  });

  it('should reorder with --position start', async () => {
    useStageRoutes();
    client.setArgv(
      'routes',
      'reorder',
      'Route 3',
      '--position',
      'start',
      '--yes'
    );
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput('Moved');
  });

  it('should reorder with --position end', async () => {
    useStageRoutes();
    client.setArgv(
      'routes',
      'reorder',
      'Route 1',
      '--position',
      'end',
      '--yes'
    );
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput('Moved');
  });

  it('should say already at position if no change', async () => {
    useStageRoutes();
    client.setArgv('routes', 'reorder', 'Route 1', '--position', '1', '--yes');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput('already at position');
  });

  it('should reorder with --position after:<id>', async () => {
    useStageRoutes();
    client.setArgv(
      'routes',
      'reorder',
      'Route 1',
      '--position',
      'after:route-3-id',
      '--yes'
    );
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput('Moved');
  });

  it('should reorder with --position before:<id>', async () => {
    useStageRoutes();
    client.setArgv(
      'routes',
      'reorder',
      'Route 4',
      '--position',
      'before:route-2-id',
      '--yes'
    );
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput('Moved');
  });

  it('should error on invalid position', async () => {
    useStageRoutes();
    client.setArgv(
      'routes',
      'reorder',
      'Route 1',
      '--position',
      'invalid',
      '--yes'
    );
    const exitCode = await routes(client);
    expect(exitCode).toEqual(2);
    await expect(client.stderr).toOutput('Invalid position');
  });

  it('should reorder with --position first alias', async () => {
    useStageRoutes();
    client.setArgv(
      'routes',
      'reorder',
      'Route 3',
      '--position',
      'first',
      '--yes'
    );
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput('Moved');
  });

  it('should reorder with --position last alias', async () => {
    useStageRoutes();
    client.setArgv(
      'routes',
      'reorder',
      'Route 1',
      '--position',
      'last',
      '--yes'
    );
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput('Moved');
  });

  it('should error when no args provided', async () => {
    useStageRoutes();
    client.setArgv('routes', 'reorder');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(2);
  });

  it('should error when route not found', async () => {
    useStageRoutes();
    client.setArgv('routes', 'reorder', 'nonexistent', '--first', '--yes');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(1);
    await expect(client.stderr).toOutput('No route found');
  });

  it('should work with move alias', async () => {
    useStageRoutes();
    client.setArgv('routes', 'move', 'Route 3', '--first', '--yes');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput('Moved');
  });

  it('should error when only one route exists', async () => {
    const { useStageRoutesWithSingleRoute } = await import(
      '../../../mocks/routes'
    );
    useStageRoutesWithSingleRoute();
    client.setArgv('routes', 'reorder', 'Only Route', '--first', '--yes');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(2);
    await expect(client.stderr).toOutput('only one route');
  });

  it('should error when reference route not found for after:', async () => {
    useStageRoutes();
    client.setArgv(
      'routes',
      'reorder',
      'Route 1',
      '--position',
      'after:nonexistent-id',
      '--yes'
    );
    const exitCode = await routes(client);
    expect(exitCode).toEqual(1);
    await expect(client.stderr).toOutput('not found');
  });

  it('should error when reference route not found for before:', async () => {
    useStageRoutes();
    client.setArgv(
      'routes',
      'reorder',
      'Route 1',
      '--position',
      'before:nonexistent-id',
      '--yes'
    );
    const exitCode = await routes(client);
    expect(exitCode).toEqual(1);
    await expect(client.stderr).toOutput('not found');
  });

  it('should verify PUT body has routes in correct order when moving to first', async () => {
    useStageRoutes();
    client.setArgv('routes', 'reorder', 'Route 3', '--first', '--yes');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);

    const { capturedBodies } = await import('../../../mocks/routes');
    const body = capturedBodies.stage as any;
    expect(body.overwrite).toBe(true);
    // Route 3 (originally index 2) should now be first
    expect(body.routes[0].name).toBe('Route 3');
    expect(body.routes[1].name).toBe('Route 1');
  });

  it('should error on position 0', async () => {
    useStageRoutes();
    client.setArgv('routes', 'reorder', 'Route 1', '--position', '0', '--yes');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(2);
    await expect(client.stderr).toOutput('must be 1 or greater');
  });

  it('non-interactive: position 0 outputs JSON invalid_arguments with next commands', async () => {
    useStageRoutes();
    client.cwd = setupTmpDir();
    client.config.currentTeam = 'team_dummy';
    useProject({
      ...defaultProject,
      id: 'explicit-routes',
      name: 'explicit-routes',
      accountId: 'team_dummy',
    });
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
    client.nonInteractive = true;
    client.setArgv(
      'routes',
      'reorder',
      'Route 1',
      '--position',
      '0',
      '--yes',
      '--non-interactive',
      '--project',
      'explicit-routes'
    );
    await routes(client);
    const payload = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(payload.status).toBe('error');
    expect(payload.reason).toBe('invalid_arguments');
    expect(payload.message).toContain('1 or greater');
    expect(payload.message).toContain('1-based');
    expect(payload.next?.length).toBeGreaterThanOrEqual(1);
    expect(
      payload.next.some(
        (n: { command: string }) =>
          n.command.includes('--first') || n.command.includes('--position 1')
      )
    ).toBe(true);
    expect(
      payload.next.every((n: { command: string }) =>
        n.command.includes('--project explicit-routes')
      )
    ).toBe(true);
    expect(exitSpy).toHaveBeenCalledWith(2);
    logSpy.mockRestore();
    exitSpy.mockRestore();
    client.nonInteractive = false;
  });

  describe('approval', () => {
    const effect =
      'Stages a move of route "Route 3" (route-3-id) from position 3 to position 1 for project routes-test.';
    const movedFirst = ['route-3-id', 'route-1-id', 'route-2-id', 'route-4-id'];

    // No staged version yet, so the offer to promote can be made.
    function useOnlyChange() {
      useStageRoutes({ hasStaging: false });
      usePromoteRouteVersion();
    }

    function stagedOrder(): string[] {
      const body = capturedBodies.stage as { routes: { id: string }[] };
      return body.routes.map(route => route.id);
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
        'move',
        'Route 3',
        '--first',
        '--confirm-name',
        'route-3-id'
      );

      expect(await routes(client)).toEqual(0);
      expect(stagedOrder()).toEqual(movedFirst);
      const output = client.stderr.getFullOutput();
      expect(output).not.toContain('Stage a move for route route-3-id?');
      expect(output).not.toContain('Promote to production now?');
    });

    it('warns that --yes is deprecated', async () => {
      useOnlyChange();
      client.setArgv('routes', 'move', 'Route 3', '--first', '--yes');

      expect(await routes(client)).toEqual(0);
      expect(stagedOrder()).toEqual(movedFirst);
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name route-3-id.'
      );
    });

    it('asks in a terminal and says what is staged', async () => {
      useOnlyChange();
      client.setArgv('routes', 'move', 'Route 3', '--first');
      const exitCodePromise = routes(client);

      await expect(client.stderr).toOutput(
        'Stage a move for route route-3-id?'
      );
      expect(client.stderr.getFullOutput()).toContain(effect);
      client.stdin.write('n\n');

      // People keep the exit code they had before.
      expect(await exitCodePromise).toEqual(0);
      expect(capturedBodies.stage).toBeUndefined();
    });

    it('stages after a yes, then offers to promote', async () => {
      useOnlyChange();
      client.setArgv('routes', 'move', 'Route 3', '--first');
      const exitCodePromise = routes(client);

      await expect(client.stderr).toOutput(
        'Stage a move for route route-3-id?'
      );
      client.stdin.write('y\n');
      await expect(client.stderr).toOutput('Promote to production now?');
      client.stdin.write('n\n');

      expect(await exitCodePromise).toEqual(0);
      expect(stagedOrder()).toEqual(movedFirst);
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
      useStageRoutes({ hasStaging: false });
      usePromoteRouteVersion();

      client.setArgv('routes', 'move', 'Route 3', '--first');
      const exitCodePromise = routes(client);
      await expect(client.stderr).toOutput(
        'Stage a move for route route-3-id?'
      );
      // Someone else stages a change while the prompt is open.
      staged = true;
      client.stdin.write('y\n');

      expect(await exitCodePromise).toEqual(0);
      expect(stagedOrder()).toEqual(movedFirst);
      const output = client.stderr.getFullOutput();
      expect(output).toContain('other staged changes');
      expect(output).not.toContain('Promote to production now?');
      expect(capturedBodies.promote).toBeUndefined();
    });

    it('keeps the JSON error a script got with --non-interactive', async () => {
      useOnlyChange();
      client.nonInteractive = true;
      client.setArgv(
        'routes',
        'move',
        'Route 3',
        '--first',
        '--non-interactive'
      );

      expect(await routes(client)).toEqual(1);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'confirmation_required',
      });
      expect(capturedBodies.stage).toBeUndefined();
    });

    it('keeps reading a piped y', async () => {
      useOnlyChange();
      client.stdin.isTTY = false;
      client.setArgv('routes', 'move', 'Route 3', '--first');
      const exitCodePromise = routes(client);

      await expect(client.stderr).toOutput(
        'Stage a move for route route-3-id? (y/N)'
      );
      client.stdin.write('y\n');

      expect(await exitCodePromise).toEqual(0);
      expect(stagedOrder()).toEqual(movedFirst);
      // Nobody is there to answer, so the offer to promote isn't made.
      expect(client.stderr.getFullOutput()).not.toContain(
        'Promote to production now?'
      );
    });

    it('stops an agent, even with --yes, and stages nothing', async () => {
      useOnlyChange();
      asAgent();
      client.setArgv('routes', 'move', 'Route 3', '--first', '--yes');

      expect(await routes(client)).toEqual(2);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        message: "Can't stage a move for route route-3-id without approval.",
        data: {
          consequence: 'destructive',
          kind: 'change',
          noun: 'route',
          target: 'route-3-id',
          effects: [
            effect,
            'Nothing is live until the staged changes are published.',
          ],
        },
      });
      expect(payload.next[0].command).toBe(
        process.platform === 'win32'
          ? 'vercel routes move "Route 3" --first --confirm-name route-3-id'
          : "vercel routes move 'Route 3' --first --confirm-name route-3-id"
      );
      expect(capturedBodies.stage).toBeUndefined();
    });

    it('stages for an agent with --confirm-name', async () => {
      useOnlyChange();
      asAgent();
      client.setArgv(
        'routes',
        'move',
        'Route 3',
        '--first',
        '--confirm-name',
        'route-3-id'
      );

      expect(await routes(client)).toEqual(0);
      expect(stagedOrder()).toEqual(movedFirst);
    });

    it('refuses a --confirm-name that names something else', async () => {
      useOnlyChange();
      asAgent();
      client.setArgv(
        'routes',
        'move',
        'Route 3',
        '--first',
        '--confirm-name',
        'other'
      );

      expect(await routes(client)).toEqual(2);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        reason: 'invalid_arguments',
        message:
          'Can\'t stage a move for route route-3-id. --confirm-name is "other", not the route ID "route-3-id". Nothing was changed.',
      });
      expect(capturedBodies.stage).toBeUndefined();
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
            {
              id: 'route-ok-id',
              name: 'Other Route',
              enabled: true,
              route: { src: '^/ok$', dest: '/dest' },
            },
          ],
          version: { id: 'live-version', isLive: true },
        });
      });
      useOnlyChange();
      asAgent();
      client.setArgv('routes', 'move', 'Unsafe Route', '--last');

      expect(await routes(client)).toEqual(1);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'invalid_request',
      });
      expect(payload.next).toBeUndefined();
      expect(capturedBodies.stage).toBeUndefined();
    });
  });

  describe('subcommand name', () => {
    it('warns when invoked as the deprecated reorder name', async () => {
      useStageRoutes();
      client.setArgv('routes', 'reorder', 'Route 3', '--first', '--yes');

      expect(await routes(client)).toBe(0);
      await expect(client.stderr).toOutput(
        '`vercel routes reorder` is deprecated. Use `vercel routes move`.'
      );
    });

    it('does not warn when invoked as move', async () => {
      useStageRoutes();
      client.setArgv(
        'routes',
        'move',
        'Route 3',
        '--first',
        '--confirm-name',
        'route-3-id'
      );

      expect(await routes(client)).toBe(0);
      expect(client.stderr.getFullOutput()).not.toContain('is deprecated');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:move', value: 'move' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });

    it('teaches move in suggestions', async () => {
      useStageRoutes();
      client.cwd = setupTmpDir();
      client.config.currentTeam = 'team_dummy';
      useProject({
        ...defaultProject,
        id: 'explicit-routes',
        name: 'explicit-routes',
        accountId: 'team_dummy',
      });
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const exitSpy = vi
        .spyOn(process, 'exit')
        .mockImplementation((() => undefined) as never);
      client.nonInteractive = true;
      client.setArgv(
        'routes',
        'reorder',
        'Route 1',
        '--position',
        '0',
        '--yes',
        '--non-interactive',
        '--project',
        'explicit-routes'
      );
      await routes(client);
      const payload = JSON.parse(logSpy.mock.calls[0][0] as string);
      for (const { command } of payload.next) {
        expect(command).toContain('routes move ');
        // An agent can't approve with --yes, so no suggestion carries it.
        expect(command).not.toContain('--yes');
      }
      logSpy.mockRestore();
      exitSpy.mockRestore();
      client.nonInteractive = false;
    });

    it('shows only move in help', () => {
      const groupHelp = help(routesCommand, {
        stream: { isTTY: false },
        columns: 120,
      });
      expect(groupHelp).toMatch(/^ {2}move\s/m);
      expect(groupHelp).not.toContain('reorder');

      const moveHelp = help(reorderSubcommand, {
        stream: { isTTY: false },
        parent: routesCommand,
        columns: 120,
      });
      expect(moveHelp).toContain('routes move "Catch All" --first');
      expect(moveHelp).not.toContain('reorder');
    });
  });
});
