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
  useEditRoute,
  useEditRouteComprehensive,
  useEditRouteWithApiError,
  useGenerateRoute,
  capturedBodies,
} from '../../../mocks/routes';
import routes from '../../../../src/commands/routes';

function useStoredRoute(id: string) {
  client.scenario.get('/v1/projects/:projectId/routes', (_req, res) => {
    res.json({
      routes: [
        { id, name: 'Stored Route', route: { src: '/src', dest: '/dest' } },
      ],
    });
  });
  useEditRoute();
}

describe('routes edit', () => {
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
    // Reset captured bodies
    capturedBodies.edit = undefined;
  });

  it('should show help with --help flag', async () => {
    client.setArgv('routes', 'edit', '--help');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
  });

  it('should error when no args provided', async () => {
    useEditRoute();
    client.setArgv('routes', 'edit');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(2);
  });

  it('non-interactive missing flags: suggested command quotes a spaced name for the platform shell (no backslash)', async () => {
    useEditRouteComprehensive();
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
      'edit',
      'API Rewrite',
      '--yes',
      '--non-interactive',
      '--project',
      'explicit-routes'
    );
    await routes(client);
    const payload = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(payload.reason).toBe('missing_arguments');
    const nextCmd = payload.next?.[0]?.command ?? '';
    expect(nextCmd).toContain(
      process.platform === 'win32' ? '"API Rewrite"' : "'API Rewrite'"
    );
    expect(nextCmd).toContain('--project explicit-routes');
    expect(nextCmd).not.toContain('\\"');
    logSpy.mockRestore();
    exitSpy.mockRestore();
    client.nonInteractive = false;
  });

  it('should error when route not found', async () => {
    useEditRoute();
    client.setArgv('routes', 'edit', 'nonexistent', '--name', 'New Name');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(1);
    await expect(client.stderr).toOutput('No route found');
  });

  it('rejects an unsafe stored ID without printing the route name', async ({
    onTestFinished,
  }) => {
    useStoredRoute('other-project/routes/abc');
    const fetch = vi.spyOn(client, 'fetch');
    onTestFinished(() => fetch.mockRestore());
    client.setArgv('routes', 'edit', 'Stored Route', '--name', 'New Name');

    expect(await routes(client)).toEqual(1);
    await expect(client.stderr).toOutput(
      'The selected routing rule has an unsafe ID and cannot be updated.'
    );
    expect(client.stderr.getFullOutput()).not.toContain('Stored Route');
    expect(fetch).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ method: 'PATCH' })
    );
  });

  it('encodes an internal space in the stored ID before issuing the PATCH', async ({
    onTestFinished,
  }) => {
    useStoredRoute('legacy rule');
    const fetch = vi.spyOn(client, 'fetch');
    onTestFinished(() => fetch.mockRestore());
    client.setArgv('routes', 'edit', 'Stored Route', '--name', 'New Name');

    expect(await routes(client)).toEqual(0);
    expect(fetch).toHaveBeenCalledWith(
      '/v1/projects/routes-test-project/routes/legacy%20rule?teamId=team_dummy',
      expect.objectContaining({ method: 'PATCH' })
    );
  });

  // ---------------------------------------------------------------------------
  // Metadata edits
  // ---------------------------------------------------------------------------

  describe('metadata changes', () => {
    it('should change route name', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'API Rewrite',
        '--name',
        'New API Proxy'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);
      await expect(client.stderr).toOutput('Updated');

      const body = capturedBodies.edit as any;
      expect(body.route.name).toBe('New API Proxy');
      // Everything else should be preserved
      expect(body.route.route.dest).toBe('https://api.example.com/:path*');
    });

    it('should change route description', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'API Rewrite',
        '--description',
        'Updated proxy description'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.description).toBe('Updated proxy description');
    });

    it('should clear description with empty string', async () => {
      useEditRouteComprehensive();
      client.setArgv('routes', 'edit', 'API Rewrite', '--description', '');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.description).toBeUndefined();
    });

    it('should error when name is too long', async () => {
      useEditRouteComprehensive();
      const longName = 'a'.repeat(257);
      client.setArgv('routes', 'edit', 'API Rewrite', '--name', longName);
      const exitCode = await routes(client);
      expect(exitCode).toEqual(2);
      await expect(client.stderr).toOutput('256 characters or less');
    });
  });

  // ---------------------------------------------------------------------------
  // Source pattern edits
  // ---------------------------------------------------------------------------

  describe('source pattern changes', () => {
    it('should change source pattern', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'API Rewrite',
        '--src',
        '/v2/api/:path*'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.src).toBe('/v2/api/:path*');
    });

    it('should change source syntax', async () => {
      useEditRouteComprehensive();
      client.setArgv('routes', 'edit', 'API Rewrite', '--src-syntax', 'regex');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.srcSyntax).toBe('regex');
    });

    it('should change both source and syntax together', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'Blog Redirect',
        '--src',
        '/old-blog',
        '--src-syntax',
        'equals'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.src).toBe('/old-blog');
      expect(body.route.srcSyntax).toBe('equals');
    });

    it('should error on invalid syntax', async () => {
      useEditRouteComprehensive();
      client.setArgv('routes', 'edit', 'API Rewrite', '--src-syntax', 'glob');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(2);
      await expect(client.stderr).toOutput('Invalid syntax');
    });
  });

  // ---------------------------------------------------------------------------
  // Primary action changes (rewrite, redirect, set-status)
  // ---------------------------------------------------------------------------

  describe('primary action changes', () => {
    it('should change rewrite destination', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'API Rewrite',
        '--dest',
        'https://new-api.example.com/:path*'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.dest).toBe('https://new-api.example.com/:path*');
      // Status should not appear (was a rewrite, stays a rewrite)
      expect(body.route.route.status).toBeUndefined();
    });

    it('should change redirect destination while keeping status', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'Blog Redirect',
        '--dest',
        '/new-articles'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.dest).toBe('/new-articles');
      expect(body.route.route.status).toBe(301); // preserved
    });

    it('should change redirect status code', async () => {
      useEditRouteComprehensive();
      client.setArgv('routes', 'edit', 'Blog Redirect', '--status', '308');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.status).toBe(308);
      expect(body.route.route.dest).toBe('/articles'); // preserved
    });

    it('should switch from rewrite to redirect', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'API Rewrite',
        '--action',
        'redirect',
        '--dest',
        '/new-api',
        '--status',
        '301'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.dest).toBe('/new-api');
      expect(body.route.route.status).toBe(301);
    });

    it('should switch from redirect to rewrite', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'Blog Redirect',
        '--action',
        'rewrite',
        '--dest',
        '/articles-page'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.dest).toBe('/articles-page');
      // Status should be removed when switching to rewrite
      expect(body.route.route.status).toBeUndefined();
    });

    it('should switch from redirect to set-status', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'Blog Redirect',
        '--action',
        'set-status',
        '--status',
        '410'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      // Dest should be removed when switching to set-status
      expect(body.route.route.dest).toBeUndefined();
      expect(body.route.route.status).toBe(410);
    });

    it('should switch from set-status to rewrite', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'Block Admin',
        '--action',
        'rewrite',
        '--dest',
        '/admin-panel'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.dest).toBe('/admin-panel');
      // Status should be removed
      expect(body.route.route.status).toBeUndefined();
    });

    it('should remove destination with --no-dest', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'API Rewrite',
        '--no-dest',
        '--action',
        'set-status',
        '--status',
        '503'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.dest).toBeUndefined();
      expect(body.route.route.status).toBe(503);
    });

    it('should remove status with --no-status', async () => {
      useEditRouteComprehensive();
      client.setArgv('routes', 'edit', 'Blog Redirect', '--no-status');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.status).toBeUndefined();
      // Dest is preserved
      expect(body.route.route.dest).toBe('/articles');
    });
  });

  // ---------------------------------------------------------------------------
  // Response header edits
  // ---------------------------------------------------------------------------

  describe('response header changes', () => {
    it('should add a new response header to existing headers', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'API Rewrite',
        '--set-response-header',
        'X-New-Header=new-value'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      // Original headers should be preserved
      expect(body.route.route.headers['Cache-Control']).toBe('no-cache');
      expect(body.route.route.headers['X-Custom']).toBe('value');
      // New header should be added
      expect(body.route.route.headers['X-New-Header']).toBe('new-value');
    });

    it('should overwrite an existing response header', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'API Rewrite',
        '--set-response-header',
        'Cache-Control=public, max-age=3600'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.headers['Cache-Control']).toBe(
        'public, max-age=3600'
      );
      // Other headers preserved
      expect(body.route.route.headers['X-Custom']).toBe('value');
    });

    it('should clear all response headers', async () => {
      useEditRouteComprehensive();
      client.setArgv('routes', 'edit', 'API Rewrite', '--clear-headers');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(Object.keys(body.route.route.headers)).toHaveLength(0);
    });

    it('should clear headers then add new ones', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'API Rewrite',
        '--clear-headers',
        '--set-response-header',
        'X-Only-Header=only'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.headers).toEqual({ 'X-Only-Header': 'only' });
    });
  });

  // ---------------------------------------------------------------------------
  // Transform edits (request headers, request query)
  // ---------------------------------------------------------------------------

  describe('transform changes', () => {
    it('should add a request header transform to existing transforms', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'API Rewrite',
        '--set-request-header',
        'X-New=new'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      const transforms = body.route.route.transforms;
      // Original 4 transforms + 1 new
      expect(transforms.length).toBeGreaterThanOrEqual(5);
      const newTransform = transforms.find(
        (t: any) =>
          t.type === 'request.headers' &&
          t.op === 'set' &&
          t.target.key === 'X-New'
      );
      expect(newTransform).toBeDefined();
      expect(newTransform.args).toBe('new');
    });

    it('should add a request query transform', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'API Rewrite',
        '--delete-request-query',
        'utm_source'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      const transforms = body.route.route.transforms;
      const deleteTransform = transforms.find(
        (t: any) =>
          t.type === 'request.query' &&
          t.op === 'delete' &&
          t.target.key === 'utm_source'
      );
      expect(deleteTransform).toBeDefined();
    });

    it('should add an append response header transform', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'API Rewrite',
        '--append-response-header',
        'Set-Cookie=session=abc'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      const transforms = body.route.route.transforms;
      const appendTransform = transforms.find(
        (t: any) =>
          t.type === 'response.headers' &&
          t.op === 'append' &&
          t.target.key === 'Set-Cookie'
      );
      expect(appendTransform).toBeDefined();
    });

    it('should clear all transforms', async () => {
      useEditRouteComprehensive();
      client.setArgv('routes', 'edit', 'API Rewrite', '--clear-transforms');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.transforms).toHaveLength(0);
    });

    it('should clear transforms then add new ones', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'API Rewrite',
        '--clear-transforms',
        '--set-request-header',
        'X-Only=only'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.transforms).toHaveLength(1);
      expect(body.route.route.transforms[0].target.key).toBe('X-Only');
    });
  });

  // ---------------------------------------------------------------------------
  // Condition edits
  // ---------------------------------------------------------------------------

  describe('condition changes', () => {
    it('should add a has condition to existing conditions', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'API Rewrite',
        '--has',
        'query:version:2'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      // Original 2 has conditions + 1 new
      expect(body.route.route.has).toHaveLength(3);
      const newCond = body.route.route.has.find(
        (c: any) => c.type === 'query' && c.key === 'version'
      );
      expect(newCond).toBeDefined();
    });

    it('should add a missing condition to existing conditions', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'API Rewrite',
        '--missing',
        'cookie:banned'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      // Original 1 missing condition + 1 new
      expect(body.route.route.missing).toHaveLength(2);
    });

    it('should clear all conditions', async () => {
      useEditRouteComprehensive();
      client.setArgv('routes', 'edit', 'API Rewrite', '--clear-conditions');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.has).toHaveLength(0);
      expect(body.route.route.missing).toHaveLength(0);
    });

    it('should clear conditions and add new ones', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'API Rewrite',
        '--clear-conditions',
        '--has',
        'header:X-API-Key'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.has).toHaveLength(1);
      expect(body.route.route.has[0].key).toBe('X-API-Key');
      expect(body.route.route.missing).toHaveLength(0);
    });

    it('should add a host condition', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'Blog Redirect',
        '--has',
        'host:blog.example.com'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.has).toHaveLength(1);
      expect(body.route.route.has[0].type).toBe('host');
    });
  });

  // Note: The `continue` field is handled by the API, not the CLI.

  // ---------------------------------------------------------------------------
  // Combined feature edits
  // ---------------------------------------------------------------------------

  describe('combined changes', () => {
    it('should change name, dest, and add header in one command', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'API Rewrite',
        '--name',
        'Updated Proxy',
        '--dest',
        'https://v2.api.example.com/:path*',
        '--set-response-header',
        'X-Version=2'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.name).toBe('Updated Proxy');
      expect(body.route.route.dest).toBe('https://v2.api.example.com/:path*');
      expect(body.route.route.headers['X-Version']).toBe('2');
      // Original headers preserved
      expect(body.route.route.headers['Cache-Control']).toBe('no-cache');
    });

    it('should switch action type and clear transforms simultaneously', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'API Rewrite',
        '--action',
        'set-status',
        '--status',
        '503',
        '--clear-transforms'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.dest).toBeUndefined();
      expect(body.route.route.status).toBe(503);
      expect(body.route.route.transforms).toHaveLength(0);
    });

    it('should clear everything and rebuild minimal route', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'API Rewrite',
        '--clear-conditions',
        '--clear-headers',
        '--clear-transforms',
        '--action',
        'redirect',
        '--dest',
        '/gone',
        '--status',
        '301'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.has).toHaveLength(0);
      expect(body.route.route.missing).toHaveLength(0);
      expect(Object.keys(body.route.route.headers)).toHaveLength(0);
      expect(body.route.route.transforms).toHaveLength(0);
      expect(body.route.route.dest).toBe('/gone');
      expect(body.route.route.status).toBe(301);
    });
  });

  // ---------------------------------------------------------------------------
  // Validation errors
  // ---------------------------------------------------------------------------

  describe('validation errors', () => {
    it('should error when --action redirect without --dest', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'Block Admin',
        '--action',
        'redirect',
        '--status',
        '301'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(2);
      await expect(client.stderr).toOutput('requires --dest');
    });

    it('should error when --action rewrite without --dest', async () => {
      useEditRouteComprehensive();
      client.setArgv('routes', 'edit', 'Block Admin', '--action', 'rewrite');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(2);
      await expect(client.stderr).toOutput('requires --dest');
    });

    it('should error when --action set-status without --status', async () => {
      useEditRouteComprehensive();
      client.setArgv('routes', 'edit', 'API Rewrite', '--action', 'set-status');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(2);
      await expect(client.stderr).toOutput('requires --status');
    });

    it('should error on invalid action type', async () => {
      useEditRouteComprehensive();
      client.setArgv('routes', 'edit', 'API Rewrite', '--action', 'foobar');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(2);
      await expect(client.stderr).toOutput('Invalid action type');
    });

    it('should error when redirect status is not valid', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'API Rewrite',
        '--action',
        'redirect',
        '--dest',
        '/new',
        '--status',
        '404'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(2);
      await expect(client.stderr).toOutput('Invalid redirect status');
    });

    it('should error on invalid condition format', async () => {
      useEditRouteComprehensive();
      client.setArgv('routes', 'edit', 'API Rewrite', '--has', 'invalid');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(2);
      await expect(client.stderr).toOutput('Invalid condition');
    });
  });

  // ---------------------------------------------------------------------------
  // No changes detection
  // ---------------------------------------------------------------------------

  describe('no changes', () => {
    it('should report no changes when setting dest to same value', async () => {
      useEditRouteComprehensive();
      // Setting dest to the same value it already has → no actual change
      client.setArgv('routes', 'edit', 'Blog Redirect', '--dest', '/articles');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);
      await expect(client.stderr).toOutput('No changes made');
    });
  });

  // ---------------------------------------------------------------------------
  // API error handling
  // ---------------------------------------------------------------------------

  describe('API errors', () => {
    it('should handle feature_not_enabled error', async () => {
      useEditRouteWithApiError();
      client.setArgv('routes', 'edit', 'Test Route', '--name', 'New Name');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(1);
      await expect(client.stderr).toOutput('not enabled');
    });
  });

  // ---------------------------------------------------------------------------
  // Preservation of existing data
  // ---------------------------------------------------------------------------

  describe('data preservation', () => {
    it('should preserve existing conditions when only changing name', async () => {
      useEditRouteComprehensive();
      client.setArgv('routes', 'edit', 'API Rewrite', '--name', 'Renamed');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      // Conditions should be preserved
      expect(body.route.route.has).toHaveLength(2);
      expect(body.route.route.missing).toHaveLength(1);
    });

    it('should preserve existing transforms when only changing dest', async () => {
      useEditRouteComprehensive();
      client.setArgv('routes', 'edit', 'API Rewrite', '--dest', '/new');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      // Original 4 transforms should be preserved
      expect(body.route.route.transforms).toHaveLength(4);
    });

    it('should preserve enabled state when editing other fields', async () => {
      useEditRouteComprehensive();
      // Block Admin is disabled (enabled: false)
      client.setArgv(
        'routes',
        'edit',
        'Block Admin',
        '--description',
        'Updated'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.enabled).toBe(false); // preserved
    });

    it('should preserve srcSyntax when editing other fields', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'Blog Redirect',
        '--dest',
        '/new-articles'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.srcSyntax).toBe('equals'); // preserved
    });
  });

  // ---------------------------------------------------------------------------
  // Additional flag-mode tests
  // ---------------------------------------------------------------------------

  describe('additional flag-mode coverage', () => {
    it('should delete a response header via --delete-response-header', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'API Rewrite',
        '--delete-response-header',
        'X-Powered-By'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      const transforms = body.route.route.transforms;
      const deleteTransform = transforms.find(
        (t: any) =>
          t.type === 'response.headers' &&
          t.op === 'delete' &&
          t.target.key === 'X-Powered-By'
      );
      expect(deleteTransform).toBeDefined();
    });

    it('should append a request header via --append-request-header', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'API Rewrite',
        '--append-request-header',
        'X-Chain=edge'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      const transforms = body.route.route.transforms;
      const appendTransform = transforms.find(
        (t: any) =>
          t.type === 'request.headers' &&
          t.op === 'append' &&
          t.target.key === 'X-Chain'
      );
      expect(appendTransform).toBeDefined();
    });

    it('should delete a request header via --delete-request-header', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'API Rewrite',
        '--delete-request-header',
        'X-Remove-Me'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      const transforms = body.route.route.transforms;
      const deleteTransform = transforms.find(
        (t: any) =>
          t.type === 'request.headers' &&
          t.op === 'delete' &&
          t.target.key === 'X-Remove-Me'
      );
      expect(deleteTransform).toBeDefined();
    });

    it('should error on description too long', async () => {
      useEditRouteComprehensive();
      const longDesc = 'a'.repeat(1025);
      client.setArgv(
        'routes',
        'edit',
        'API Rewrite',
        '--description',
        longDesc
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(2);
      await expect(client.stderr).toOutput('1024 characters or less');
    });

    it('should error on set-status with invalid range', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'API Rewrite',
        '--action',
        'set-status',
        '--status',
        '999'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(2);
      await expect(client.stderr).toOutput(
        'Status code must be between 100 and 599'
      );
    });

    it('should error when non-TTY and no edit flags', async () => {
      useEditRouteComprehensive();
      (client.stdin as any).isTTY = false;
      client.setArgv('routes', 'edit', 'API Rewrite');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(2);
      await expect(client.stderr).toOutput('No update options provided');
      // Restore TTY for other tests
      (client.stdin as any).isTTY = true;
    });

    it('should error when --no-dest leaves route with no action', async () => {
      useEditRouteComprehensive();
      // API Rewrite has dest but no headers after clear
      client.setArgv(
        'routes',
        'edit',
        'API Rewrite',
        '--no-dest',
        '--clear-headers',
        '--clear-transforms'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(2);
      await expect(client.stderr).toOutput('no action');
    });

    it('should allow --no-dest when route has response headers', async () => {
      useEditRouteComprehensive();
      // CORS Headers has headers but no dest — removing dest (which doesn't exist) is fine
      // But let's test: API Rewrite has dest + headers. Remove dest → headers remain → OK
      client.setArgv('routes', 'edit', 'API Rewrite', '--no-dest');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.dest).toBeUndefined();
      // Headers should still be present
      expect(Object.keys(body.route.route.headers).length).toBeGreaterThan(0);
    });

    it('should allow --no-dest when adding headers in same command', async () => {
      useEditRouteComprehensive();
      client.setArgv(
        'routes',
        'edit',
        'Blog Redirect',
        '--no-dest',
        '--no-status',
        '--set-response-header',
        'Cache-Control=public'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.dest).toBeUndefined();
      expect(body.route.route.status).toBeUndefined();
      expect(body.route.route.headers['Cache-Control']).toBe('public');
    });

    it('should error when --no-dest --no-status leaves route empty', async () => {
      useEditRouteComprehensive();
      // Blog Redirect has dest + status but no headers
      client.setArgv(
        'routes',
        'edit',
        'Blog Redirect',
        '--no-dest',
        '--no-status'
      );
      const exitCode = await routes(client);
      expect(exitCode).toEqual(2);
      await expect(client.stderr).toOutput('no action');
    });
  });

  describe('--ai flag', () => {
    it('should edit a route with --ai and --yes', async () => {
      useEditRoute();
      useGenerateRoute({
        route: {
          name: 'Enabled Route',
          description: 'Updated by AI',
          pathCondition: { value: '/path-0/(.*)', syntax: 'regex' },
          actions: [
            {
              type: 'rewrite',
              dest: 'https://new-backend.internal/$1',
            },
            {
              type: 'modify',
              subType: 'transform-request-path',
              requestPath: {
                value: '/$pathPrefix/$1',
                op: 'set',
                env: ['pathPrefix'],
              },
            },
          ],
        },
      });

      client.setArgv(
        'routes',
        'edit',
        'Enabled Route',
        '--ai',
        'Change destination to new-backend.internal',
        '--yes'
      );
      const exitCodePromise = routes(client);

      await expect(client.stderr).toOutput('Generating updated route');
      await expect(client.stderr).toOutput('Generated Route:');
      await expect(client.stderr).toOutput('Enabled Route');
      await expect(client.stderr).toOutput('Updating route');
      await expect(client.stderr).toOutput('Updated');

      await expect(exitCodePromise).resolves.toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.transforms).toEqual(
        expect.arrayContaining([
          {
            type: 'request.path',
            op: 'set',
            args: '/$pathPrefix/$1',
            env: ['pathPrefix'],
          },
        ])
      );
    });

    it('should show error when --ai is used with conflicting flags', async () => {
      useEditRoute();

      client.setArgv(
        'routes',
        'edit',
        'Enabled Route',
        '--ai',
        'Change something',
        '--dest',
        '/new-dest'
      );

      const exitCodePromise = routes(client);

      await expect(client.stderr).toOutput('Cannot use --ai with --dest');

      await expect(exitCodePromise).resolves.toEqual(2);
    });

    it('should show error when generate API returns an error', async () => {
      useEditRoute();
      useGenerateRoute({ error: 'Could not understand the request' });

      client.setArgv(
        'routes',
        'edit',
        'Enabled Route',
        '--ai',
        'Do something weird',
        '--yes'
      );
      const exitCodePromise = routes(client);

      await expect(client.stderr).toOutput('Could not understand the request');

      await expect(exitCodePromise).resolves.toEqual(1);
    });

    it('should discard changes interactively', async () => {
      useEditRoute();
      useGenerateRoute({
        route: {
          name: 'Enabled Route',
          description: 'Updated',
          pathCondition: { value: '/path-0/(.*)', syntax: 'regex' },
          actions: [{ type: 'rewrite', dest: '/new-dest/$1' }],
        },
      });

      client.setArgv(
        'routes',
        'edit',
        'Enabled Route',
        '--ai',
        'Change destination'
      );
      const exitCodePromise = routes(client);

      await expect(client.stderr).toOutput('What would you like to do?');
      // Navigate to "Discard" (4th option)
      client.stdin.write('\x1B[B'); // down
      client.stdin.write('\x1B[B'); // down
      client.stdin.write('\x1B[B'); // down
      client.stdin.write('\n'); // select

      await expect(client.stderr).toOutput('No changes made');

      await expect(exitCodePromise).resolves.toEqual(0);
    });

    it('should refine route via "Edit again with AI" loop', async () => {
      useEditRoute();
      useGenerateRoute({
        route: {
          name: 'Enabled Route',
          description: 'Updated by AI',
          pathCondition: { value: '/path-0/(.*)', syntax: 'regex' },
          actions: [
            { type: 'rewrite', dest: 'https://new-backend.internal/$1' },
          ],
        },
      });

      client.setArgv(
        'routes',
        'edit',
        'Enabled Route',
        '--ai',
        'Change destination'
      );
      const exitCodePromise = routes(client);

      // First generation preview
      await expect(client.stderr).toOutput('Generated Route:');
      await expect(client.stderr).toOutput('What would you like to do?');

      // Select "Edit again with AI" — 2nd option
      client.stdin.write('\x1B[B');
      client.stdin.write('\n');

      await expect(client.stderr).toOutput(
        "Describe what you'd like to change:"
      );
      client.stdin.write('Also add a Cache-Control header\n');

      // Second generation preview
      await expect(client.stderr).toOutput('Generated Route:');
      await expect(client.stderr).toOutput('What would you like to do?');

      // Now confirm
      client.stdin.write('\n');

      await expect(client.stderr).toOutput('Updated');
      await expect(exitCodePromise).resolves.toEqual(0);
    });

    it('should allow manual editing after AI generation', async () => {
      useEditRoute();
      useGenerateRoute({
        route: {
          name: 'Enabled Route',
          description: 'Updated by AI',
          pathCondition: { value: '/path-0/(.*)', syntax: 'regex' },
          actions: [
            { type: 'rewrite', dest: 'https://new-backend.internal/$1' },
          ],
        },
      });

      client.setArgv(
        'routes',
        'edit',
        'Enabled Route',
        '--ai',
        'Change destination'
      );
      const exitCodePromise = routes(client);

      await expect(client.stderr).toOutput('Generated Route:');
      await expect(client.stderr).toOutput('What would you like to do?');

      // Select "Edit manually" — 3rd option
      client.stdin.write('\x1B[B');
      client.stdin.write('\x1B[B');
      client.stdin.write('\n');

      // Should see the edit menu
      await expect(client.stderr).toOutput('What would you like to edit?');

      // Navigate to "Done - save changes" — last option (10th)
      for (let i = 0; i < 9; i++) {
        client.stdin.write('\x1B[B');
      }
      client.stdin.write('\n');

      await expect(client.stderr).toOutput('Updated');
      await expect(exitCodePromise).resolves.toEqual(0);
    });
  });

  // ---------------------------------------------------------------------------
  // Interactive mode tests
  // ---------------------------------------------------------------------------

  describe('interactive mode', () => {
    // The array is the sequence of values returned by client.input.select
    // across successive calls — not the options shown in a single menu.
    // 'manual' answers the "How would you like to edit?" prompt (AI vs manual);
    // the remaining values drive the field-editing menu.
    it('should edit name interactively', async () => {
      useEditRouteComprehensive();

      let selectCallCount = 0;
      const selectResponses = ['manual', 'name', 'done'];
      client.input.select = vi.fn().mockImplementation(() => {
        return Promise.resolve(selectResponses[selectCallCount++]);
      });
      client.input.text = vi.fn().mockResolvedValue('Renamed API Proxy');

      client.setArgv('routes', 'edit', 'API Rewrite');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.name).toBe('Renamed API Proxy');
    });

    it('should edit description interactively', async () => {
      useEditRouteComprehensive();

      let selectCallCount = 0;
      const selectResponses = ['manual', 'description', 'done'];
      client.input.select = vi.fn().mockImplementation(() => {
        return Promise.resolve(selectResponses[selectCallCount++]);
      });
      client.input.text = vi.fn().mockResolvedValue('New description');

      client.setArgv('routes', 'edit', 'API Rewrite');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.description).toBe('New description');
    });

    it('should edit source interactively', async () => {
      useEditRouteComprehensive();

      let selectCallCount = 0;
      const selectResponses = ['manual', 'source', 'equals', 'done'];
      client.input.select = vi.fn().mockImplementation(() => {
        return Promise.resolve(selectResponses[selectCallCount++]);
      });
      client.input.text = vi.fn().mockResolvedValue('/new-exact-path');

      client.setArgv('routes', 'edit', 'API Rewrite');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.src).toBe('/new-exact-path');
      expect(body.route.srcSyntax).toBe('equals');
    });

    it('should edit primary action — change destination', async () => {
      useEditRouteComprehensive();

      let selectCallCount = 0;
      const selectResponses = ['manual', 'action', 'change-dest', 'done'];
      client.input.select = vi.fn().mockImplementation(() => {
        return Promise.resolve(selectResponses[selectCallCount++]);
      });
      client.input.text = vi
        .fn()
        .mockResolvedValue('https://new-backend.internal/:path*');

      client.setArgv('routes', 'edit', 'API Rewrite');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.dest).toBe('https://new-backend.internal/:path*');
    });

    it('should add a condition interactively', async () => {
      useEditRouteComprehensive();

      let selectCallCount = 0;
      const selectResponses = [
        'manual',
        'conditions',
        'add',
        'has',
        'header',
        'exists',
        'back',
        'done',
      ];
      client.input.select = vi.fn().mockImplementation(() => {
        return Promise.resolve(selectResponses[selectCallCount++]);
      });
      client.input.text = vi.fn().mockResolvedValue('X-Test');
      client.input.confirm = vi.fn().mockResolvedValue(false);

      client.setArgv('routes', 'edit', 'Blog Redirect');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.has).toHaveLength(1);
    });

    it('should remove a condition interactively', async () => {
      useEditRouteComprehensive();

      let selectCallCount = 0;
      const selectResponses = [
        'manual',
        'conditions',
        'remove',
        0,
        'back',
        'done',
      ];
      client.input.select = vi.fn().mockImplementation(() => {
        return Promise.resolve(selectResponses[selectCallCount++]);
      });

      client.setArgv('routes', 'edit', 'API Rewrite');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.has).toHaveLength(1);
      expect(body.route.route.missing).toHaveLength(1);
    });

    it('should edit response headers interactively', async () => {
      useEditRouteComprehensive();

      let selectCallCount = 0;
      const selectResponses = [
        'manual',
        'response-headers',
        'add',
        'set',
        'back',
        'done',
      ];
      client.input.select = vi.fn().mockImplementation(() => {
        return Promise.resolve(selectResponses[selectCallCount++]);
      });

      let textCallCount = 0;
      const textResponses = ['X-New', 'new-value'];
      client.input.text = vi.fn().mockImplementation(() => {
        return Promise.resolve(textResponses[textCallCount++]);
      });
      client.input.confirm = vi.fn().mockResolvedValue(false);

      client.setArgv('routes', 'edit', 'API Rewrite');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.headers['X-New']).toBe('new-value');
    });

    it('should edit request headers interactively', async () => {
      useEditRouteComprehensive();

      let selectCallCount = 0;
      const selectResponses = [
        'manual',
        'request-headers',
        'add',
        'set',
        'back',
        'done',
      ];
      client.input.select = vi.fn().mockImplementation(() => {
        return Promise.resolve(selectResponses[selectCallCount++]);
      });

      let textCallCount = 0;
      const textResponses = ['X-New-Req', 'req-val'];
      client.input.text = vi.fn().mockImplementation(() => {
        return Promise.resolve(textResponses[textCallCount++]);
      });
      client.input.confirm = vi.fn().mockResolvedValue(false);

      client.setArgv('routes', 'edit', 'API Rewrite');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);
    });

    it('should edit request query interactively', async () => {
      useEditRouteComprehensive();

      let selectCallCount = 0;
      const selectResponses = [
        'manual',
        'request-query',
        'add',
        'set',
        'back',
        'done',
      ];
      client.input.select = vi.fn().mockImplementation(() => {
        return Promise.resolve(selectResponses[selectCallCount++]);
      });

      let textCallCount = 0;
      const textResponses = ['new-param', 'param-value'];
      client.input.text = vi.fn().mockImplementation(() => {
        return Promise.resolve(textResponses[textCallCount++]);
      });
      client.input.confirm = vi.fn().mockResolvedValue(false);

      client.setArgv('routes', 'edit', 'API Rewrite');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);
    });

    it('should add a request path transform interactively', async () => {
      useEditRouteComprehensive();

      let selectCallCount = 0;
      const selectResponses = ['manual', 'request-path', 'add', 'done'];
      client.input.select = vi.fn().mockImplementation(() => {
        return Promise.resolve(selectResponses[selectCallCount++]);
      });
      client.input.text = vi.fn().mockResolvedValue('/:path*');

      client.setArgv('routes', 'edit', 'API Rewrite');
      const exitCode = await routes(client);
      expect(exitCode).toEqual(0);

      const body = capturedBodies.edit as any;
      expect(body.route.route.transforms).toEqual(
        expect.arrayContaining([
          {
            type: 'request.path',
            op: 'set',
            args: '/:path*',
          },
        ])
      );
    });
  });

  describe('subcommand name', () => {
    it('warns when invoked as the deprecated edit name', async () => {
      useEditRouteComprehensive();
      client.setArgv('routes', 'edit', 'API Rewrite', '--description', '');

      expect(await routes(client)).toBe(0);
      await expect(client.stderr).toOutput(
        '`vercel routes edit` is deprecated. Use `vercel routes update`.'
      );
    });

    it('does not warn when invoked as update', async () => {
      useEditRouteComprehensive();
      client.setArgv('routes', 'update', 'API Rewrite', '--description', '');

      expect(await routes(client)).toBe(0);
      expect(client.stderr.getFullOutput()).not.toContain('is deprecated');
    });
  });
});
