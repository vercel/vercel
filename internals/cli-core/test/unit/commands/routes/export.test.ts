import { describe, it, expect, beforeEach } from 'vitest';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useProject, defaultProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';
import { useRoutes } from '../../../mocks/routes';
import routes from '../../../../src/commands/routes';

describe('routes export', () => {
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
    client.setArgv('routes', 'export', '--help');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
  });

  it('should export routes as vercel.json format by default', async () => {
    useRoutes(3);
    client.setArgv('routes', 'export');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);

    const output = client.stdout.getFullOutput();
    const parsed = JSON.parse(output);
    expect(parsed).toHaveProperty('routes');
    expect(Array.isArray(parsed.routes)).toBe(true);
    expect(parsed.routes.length).toBeGreaterThan(0);
    expect(parsed.routes[0]).toHaveProperty('src');
  });

  it('should export routes as vercel.ts format', async () => {
    useRoutes(3);
    client.setArgv('routes', 'export', '--output', 'ts');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);

    const output = client.stdout.getFullOutput();
    expect(output).toContain(
      "import type { VercelConfig } from '@vercel/config/v1'"
    );
    expect(output).toContain('export const config: VercelConfig');
    expect(output).toContain('routes:');
  });

  it('keeps route descriptions out of the generated vercel.ts program', async () => {
    const payload = 'process.exit(1)';
    client.scenario.get('/v1/projects/:projectId/routes', (_req, res) => {
      res.json({
        routes: [
          {
            id: 'route-0',
            name: 'Route 0',
            description: `marker\ntwo\rthree\u2028four\u2029${payload}`,
            enabled: true,
            route: { src: '/path-0/(.*)', dest: '/dest-0/$1' },
          },
        ],
        version: {
          id: 'current-version',
          lastModified: Date.now(),
          createdBy: 'user@example.com',
          isLive: true,
          ruleCount: 1,
        },
      });
    });

    client.setArgv('routes', 'export', '--output', 'ts');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);

    const output = client.stdout.getFullOutput();
    expect(output).toContain('export const config: VercelConfig');
    expect(output).toContain('/path-0/(.*)');
    expect(output).not.toContain('marker');
    expect(output).not.toContain(payload);
    expect(output).not.toMatch(/^\s*\/\//m);
  });

  it('should export routes as vercel.ts format with -o shorthand', async () => {
    useRoutes(3);
    client.setArgv('routes', 'export', '-o', 'ts');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);

    const output = client.stdout.getFullOutput();
    expect(output).toContain(
      "import type { VercelConfig } from '@vercel/config/v1'"
    );
    expect(output).toContain('export const config: VercelConfig');
  });

  it('should accept dotted file-extension format (.ts)', async () => {
    useRoutes(3);
    client.setArgv('routes', 'export', '--output', '.ts');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);

    const output = client.stdout.getFullOutput();
    expect(output).toContain('export const config: VercelConfig');
  });

  it('should accept a dotted json extension (.json)', async () => {
    useRoutes(3);
    client.setArgv('routes', 'export', '--output', '.json');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);

    const parsed = JSON.parse(client.stdout.getFullOutput());
    expect(parsed).toHaveProperty('routes');
  });

  it('should be case-insensitive for the output format', async () => {
    useRoutes(3);
    client.setArgv('routes', 'export', '--output', 'TS');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);

    const output = client.stdout.getFullOutput();
    expect(output).toContain('export const config: VercelConfig');
  });

  it('should error on invalid output format', async () => {
    useRoutes(3);
    client.setArgv('routes', 'export', '--output', 'xml');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(2);
    await expect(client.stderr).toOutput('Invalid output format');
  });

  it('should echo the raw value the user typed in the error', async () => {
    useRoutes(3);
    client.setArgv('routes', 'export', '--output', 'XML');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(2);
    // The message reports what was typed ("XML"), not the normalized value.
    await expect(client.stderr).toOutput('Invalid output format: "XML"');
  });

  it('should reject the removed --format flag', async () => {
    useRoutes(3);
    client.setArgv('routes', 'export', '--format', 'ts');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(2);
  });

  it('should export a specific route by name', async () => {
    useRoutes(3);
    client.setArgv('routes', 'export', 'Route 1');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);

    const output = client.stdout.getFullOutput();
    const parsed = JSON.parse(output);
    // Route 1 is enabled, so it should be in the output
    expect(parsed.routes).toHaveLength(1);
  });

  it('should error when route not found', async () => {
    useRoutes(3);
    client.setArgv('routes', 'export', 'nonexistent');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(1);
    await expect(client.stderr).toOutput('No route found');
  });

  it('should handle empty project gracefully', async () => {
    useRoutes(0);
    client.setArgv('routes', 'export');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);
    await expect(client.stderr).toOutput('No routes found');
  });

  it('should exclude disabled routes in json format', async () => {
    useRoutes(4); // Route 0 has enabled: false (index % 3 === 0)
    client.setArgv('routes', 'export');
    const exitCode = await routes(client);
    expect(exitCode).toEqual(0);

    const output = client.stdout.getFullOutput();
    const parsed = JSON.parse(output);
    // Route 0 and Route 3 are disabled (index % 3 === 0), so only 2 enabled routes
    expect(parsed.routes.length).toBeLessThan(4);
  });
});
