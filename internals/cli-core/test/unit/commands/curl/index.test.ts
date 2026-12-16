import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { client } from '../../../mocks/client';
import curl from '../../../../src/commands/curl';
import { getDeploymentUrlById } from '../../../../src/commands/curl/deployment-url';
import {
  getDeploymentUrlAndToken,
  getFullUrlAndToken,
  parseCurlLikeArgs,
} from '../../../../src/commands/curl/shared';
import { redactCurlArgs } from '../../../../src/commands/curl/utils';
import { useUser } from '../../../mocks/user';
import { useProject } from '../../../mocks/project';
import { useTeams, createTeam } from '../../../mocks/team';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import * as linkModule from '../../../../src/util/projects/link';
import * as ensureLinkModule from '../../../../src/util/link/ensure-link';
import { existsSync } from 'fs';
import { join } from 'path';
import stripAnsi from 'strip-ansi';

const MOCK_ACCOUNT_ID = 'team_test123';

let spawnMock: ReturnType<typeof vi.fn>;
vi.mock('child_process', () => ({
  spawn: vi.fn(),
}));

describe('curl', () => {
  let originalProcessArgv: string[];

  const setupLinkedProject = async (projectSettings: object = {}) => {
    const { setupUnitFixture } = await import(
      '../../../helpers/setup-unit-fixture'
    );
    const cwd = setupUnitFixture('commands/deploy/static');
    client.cwd = cwd;

    useUser();
    useTeams('team_dummy');
    useProject({
      id: 'static',
      name: 'static-project',
      latestDeployments: [
        {
          url: 'static-project-abc123.vercel.app',
        },
      ],
      ...projectSettings,
    });
  };

  beforeEach(async () => {
    originalProcessArgv = process.argv;

    const childProcess = await import('child_process');
    spawnMock = vi.mocked(childProcess.spawn);

    spawnMock.mockReturnValue({
      on: vi.fn((event: string, handler: Function) => {
        if (event === 'close') {
          setTimeout(() => handler(0), 0);
        }
        return this;
      }),
    } as any);
  });

  afterEach(() => {
    process.argv = originalProcessArgv;
    vi.clearAllMocks();
  });

  describe('--non-interactive', () => {
    it('outputs action_required JSON and exits when not linked and multiple teams (no --scope)', async () => {
      const cwd = setupTmpDir();
      useUser({ version: 'northstar' });
      useTeams('team_dummy');
      createTeam();
      client.cwd = cwd;
      client.setArgv('curl', '/', '--non-interactive');
      (client as { nonInteractive: boolean }).nonInteractive = true;

      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(code => {
        throw new Error(`process.exit(${code})`);
      });
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await expect(curl(client)).rejects.toThrow('process.exit(1)');

      expect(logSpy).toHaveBeenCalledTimes(1);
      const payload = JSON.parse(logSpy.mock.calls[0][0]);
      expect(payload.status).toBe('action_required');
      expect(payload.reason).toBe('missing_scope');
      expect(payload.message).toContain('--scope');
      expect(payload.message).toContain('non-interactive');
      expect(Array.isArray(payload.choices)).toBe(true);
      expect(payload.choices.length).toBeGreaterThanOrEqual(2);
      expect(exitSpy).toHaveBeenCalledWith(1);

      exitSpy.mockRestore();
      logSpy.mockRestore();
      (client as { nonInteractive: boolean }).nonInteractive = false;
    });
  });

  describe('--help', () => {
    it('prints help message', async () => {
      client.setArgv('curl', '--help');
      const exitCode = await curl(client);
      expect(exitCode).toEqual(0);
      expect(client.getFullOutput()).toContain(
        'Make curl requests to Vercel deployments with automatic protection bypass'
      );
      expect(client.getFullOutput()).toContain(
        'vercel curl https://your-project-abc123.vercel.app/api/hello'
      );
    });
  });

  describe('argument parsing', () => {
    it('should reject when no path is provided', async () => {
      client.setArgv('curl');
      const exitCode = await curl(client);
      expect(exitCode).toEqual(2);
      await expect(client.stderr).toOutput('requires a URL or API path');
    });

    it('should reject when only -- is provided without a path', async () => {
      client.setArgv(
        'curl',
        '--',
        '--header',
        'Content-Type: application/json'
      );
      const exitCode = await curl(client);
      expect(exitCode).toEqual(2);
      await expect(client.stderr).toOutput('requires a URL or API path');
    });

    it('should accept / as a valid path', async () => {
      await setupLinkedProject();
      const getLinkedProjectSpy = vi.spyOn(linkModule, 'getLinkedProject');

      client.setArgv('curl', '/', '--protection-bypass', 'test-secret');
      const exitCode = await curl(client);

      expect(exitCode).toEqual(0);
      expect(getLinkedProjectSpy).toHaveBeenCalledOnce();
      expect(getLinkedProjectSpy).toHaveBeenCalledWith(
        client,
        expect.objectContaining({ cwd: client.cwd })
      );
      getLinkedProjectSpy.mockRestore();

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'argument:path',
          value: 'slash',
        },
        {
          key: 'option:protection-bypass',
          value: '[REDACTED]',
        },
      ]);
    });

    it('should accept when a full https URL is provided as the path', async () => {
      client.setArgv(
        'curl',
        'https://example.com/api/hello',
        '--protection-bypass',
        'test-secret'
      );
      const exitCode = await curl(client);
      expect(exitCode).toEqual(0);
      expect(spawnMock).toHaveBeenCalledWith(
        'curl',
        expect.arrayContaining(['--url', 'https://example.com/api/hello']),
        expect.any(Object)
      );
    });

    it('should accept a bare host as the path', async () => {
      client.setArgv(
        'curl',
        'example.vercel.app/api/hello',
        '--protection-bypass',
        'test-secret'
      );
      const exitCode = await curl(client);
      expect(exitCode).toEqual(0);
      expect(spawnMock).toHaveBeenCalledWith(
        'curl',
        expect.arrayContaining([
          '--url',
          'https://example.vercel.app/api/hello',
        ]),
        expect.any(Object)
      );
    });

    it('does not pass --debug to curl', async () => {
      client.setArgv(
        'curl',
        'https://example.com/api/hello',
        '--protection-bypass',
        'test-secret',
        '--debug'
      );
      const exitCode = await curl(client);
      expect(exitCode).toEqual(0);
      expect(spawnMock).toHaveBeenCalledWith(
        'curl',
        expect.not.arrayContaining(['--debug']),
        expect.any(Object)
      );
    });

    it('keeps the CLI token and request values out of curl and debug output', async () => {
      client.setArgv(
        'curl',
        'https://example.com/api/hello',
        '--protection-bypass',
        'test-secret',
        '--token',
        'vca_cli_token',
        '-H',
        'Authorization: Bearer header-secret',
        '--debug',
        '--',
        '--data',
        'body-secret'
      );
      const exitCode = await curl(client);
      expect(exitCode).toEqual(0);

      const [, curlArgs] = spawnMock.mock.calls[0];
      expect(curlArgs).not.toContain('--token');
      expect(curlArgs).not.toContain('vca_cli_token');
      expect(curlArgs).toEqual(
        expect.arrayContaining([
          '-H',
          'Authorization: Bearer header-secret',
          '--data',
          'body-secret',
        ])
      );

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        'curl options (4 args): ["-H","Authorization: [REDACTED]","--data","[REDACTED]"]'
      );
      expect(stderr).toContain('--url https://example.com/api/hello');
      expect(stderr).toContain('x-vercel-protection-bypass: [REDACTED]');
      expect(stderr).not.toContain('vca_cli_token');
      expect(stderr).not.toContain('header-secret');
      expect(stderr).not.toContain('body-secret');
      expect(stderr).not.toContain('test-secret');
    });

    it.each([
      ['--next', 'https://example.com/other'],
      ['--', '--', 'https://example.com/other'],
      ['-sKcurlrc'],
      ['-sL:'],
    ])('rejects %s so redirects cannot carry the secret', async (...flags) => {
      client.setArgv(
        'curl',
        'https://example.com/api/hello',
        '--protection-bypass',
        'test-secret',
        '-L',
        ...flags
      );
      const exitCode = await curl(client);
      expect(exitCode).toEqual(2);
      expect(spawnMock).not.toHaveBeenCalled();
    });

    it('rejects a second URL when a secret is attached', async () => {
      client.setArgv(
        'curl',
        'https://example.com/api/hello',
        '--protection-bypass',
        'test-secret',
        'https://example.net/other'
      );
      const exitCode = await curl(client);
      expect(exitCode).toEqual(2);
      expect(spawnMock).not.toHaveBeenCalled();
      expect(client.stderr.getFullOutput()).toContain('second destination');
    });

    it('rejects a second --url when a secret is attached', async () => {
      client.setArgv(
        'curl',
        '--url',
        'https://example.com/api/hello',
        '--protection-bypass',
        'test-secret',
        '--url',
        'https://example.net/other'
      );
      const exitCode = await curl(client);
      expect(exitCode).toEqual(2);
      expect(spawnMock).not.toHaveBeenCalled();
    });

    it('does not print the credentials of a refused URL', async () => {
      client.setArgv(
        'curl',
        'https://example.com/api/hello',
        '--protection-bypass',
        'test-secret',
        '-x',
        'http://proxy-user:proxy-password@proxy.example:3128/path?key=value'
      );
      const exitCode = await curl(client);
      expect(exitCode).toEqual(2);
      expect(spawnMock).not.toHaveBeenCalled();
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('http://proxy.example:3128');
      expect(stderr).toContain('second destination');
      expect(stderr).not.toContain('proxy-user');
      expect(stderr).not.toContain('proxy-password');
      expect(stderr).not.toContain('key=value');
    });

    it.each([
      ['a second URL', 'https://example.com/other'],
      ['a second --url', '--url=https://example.com/other'],
    ])('rejects %s when it attaches the bypass secret', async (_name, extra) => {
      client.setArgv(
        'curl',
        'https://example.com/api/hello',
        '--protection-bypass',
        'test-secret',
        extra
      );
      const exitCode = await curl(client);
      expect(exitCode).toEqual(2);
      expect(spawnMock).not.toHaveBeenCalled();
    });

    it('forwards a second URL when it attaches no credential', async () => {
      useUser();
      useTeams('team_dummy');
      client.scenario.get('/v13/deployments/:host', (_req, res) => {
        res.status(404).json({ error: { code: 'not_found' } });
      });
      client.scenario.get('/now/aliases/:alias', (_req, res) => {
        res.status(404).json({ error: { code: 'not_found' } });
      });

      client.setArgv(
        'curl',
        'https://example.com/api/hello',
        'https://example.com/other'
      );
      const exitCode = await curl(client);

      expect(exitCode).toEqual(0);
      expect(spawnMock).toHaveBeenCalledWith(
        'curl',
        ['--url', 'https://example.com/api/hello', 'https://example.com/other'],
        expect.any(Object)
      );
    });

    it.each([
      ['--resolve', 'example.com:443:203.0.113.1'],
      ['--proxy', '203.0.113.1:80'],
    ])('rejects %s when it attaches the bypass secret', async (flag, value) => {
      client.setArgv(
        'curl',
        'https://example.com/api/hello',
        '--protection-bypass',
        'test-secret',
        flag,
        value
      );
      const exitCode = await curl(client);
      expect(exitCode).toEqual(2);
      expect(spawnMock).not.toHaveBeenCalled();
    });

    it.each([
      ['--resolve', 'example.com:443:203.0.113.1'],
      ['--proxy', '203.0.113.1:80'],
    ])('forwards %s when it attaches no credential', async (flag, value) => {
      useUser();
      useTeams('team_dummy');
      client.scenario.get('/v13/deployments/:host', (_req, res) => {
        res.status(404).json({ error: { code: 'not_found' } });
      });
      client.scenario.get('/now/aliases/:alias', (_req, res) => {
        res.status(404).json({ error: { code: 'not_found' } });
      });

      client.setArgv('curl', 'https://example.com/api/hello', flag, value);
      const exitCode = await curl(client);

      expect(exitCode).toEqual(0);
      expect(spawnMock).toHaveBeenCalledWith(
        'curl',
        ['--url', 'https://example.com/api/hello', flag, value],
        expect.any(Object)
      );
    });

    it('should pass native curl flags before --', async () => {
      client.setArgv(
        'curl',
        'https://example.com/api/hello',
        '--protection-bypass',
        'test-secret',
        '-X',
        'POST',
        '-H',
        'Content-Type: application/json',
        '-d',
        '{"ok":true}'
      );
      const exitCode = await curl(client);
      expect(exitCode).toEqual(0);
      expect(spawnMock).toHaveBeenCalledWith(
        'curl',
        [
          '--url',
          'https://example.com/api/hello',
          '--header',
          'x-vercel-protection-bypass: test-secret',
          '-X',
          'POST',
          '-H',
          'Content-Type: application/json',
          '-d',
          '{"ok":true}',
          '--max-redirs',
          '0',
        ],
        expect.any(Object)
      );
    });

    it('should accept curl --url as the target', async () => {
      client.setArgv(
        'curl',
        '--url',
        'https://example.com/api/hello',
        '--protection-bypass',
        'test-secret',
        '--compressed'
      );
      const exitCode = await curl(client);
      expect(exitCode).toEqual(0);
      expect(spawnMock).toHaveBeenCalledWith(
        'curl',
        expect.arrayContaining([
          '--url',
          'https://example.com/api/hello',
          '--compressed',
        ]),
        expect.any(Object)
      );
    });

    it('should handle process.argv parsing for curl flags after --', () => {
      process.argv = [
        'node',
        'vercel',
        'curl',
        '/api/hello',
        '--',
        '--header',
        'Content-Type: application/json',
        '--request',
        'POST',
      ];

      const separatorIndex = process.argv.indexOf('--');
      const curlFlags =
        separatorIndex !== -1 ? process.argv.slice(separatorIndex + 1) : [];

      expect(curlFlags).toEqual([
        '--header',
        'Content-Type: application/json',
        '--request',
        'POST',
      ]);
    });

    it('should preserve arguments with spaces in process.argv', () => {
      process.argv = [
        'node',
        'vercel',
        'curl',
        '/api/hello',
        '--',
        '--header',
        'X-Custom-Header: value with spaces',
      ];

      const separatorIndex = process.argv.indexOf('--');
      const curlFlags =
        separatorIndex !== -1 ? process.argv.slice(separatorIndex + 1) : [];

      expect(curlFlags).toEqual([
        '--header',
        'X-Custom-Header: value with spaces',
      ]);
      expect(curlFlags[1]).toBe('X-Custom-Header: value with spaces');
    });
  });

  describe('--deployment flag', () => {
    it('targets the explicit deployment project without linking cwd', async () => {
      const cwd = setupTmpDir();
      client.cwd = cwd;
      useUser();

      client.scenario.get('/v13/deployments/dpl_EXPLICIT123', (_req, res) => {
        res.json({
          id: 'dpl_EXPLICIT123',
          url: 'explicit-project-abc123.vercel.app',
          projectId: 'explicit-project',
          ownerId: 'team_target',
        });
      });
      client.scenario.get('/v9/projects/explicit-project', (req, res) => {
        expect(req.query.teamId).toBe('team_target');
        res.json({
          id: 'explicit-project',
          name: 'explicit-project',
          protectionBypass: {
            'target-project-secret': { scope: 'automation-bypass' },
          },
        });
      });

      const getLinkedProjectSpy = vi.spyOn(linkModule, 'getLinkedProject');
      client.setArgv('curl', '/api/hello', '--deployment', 'dpl_EXPLICIT123');

      await expect(curl(client)).resolves.toBe(0);
      expect(getLinkedProjectSpy).not.toHaveBeenCalled();
      expect(existsSync(join(cwd, '.vercel'))).toBe(false);
      expect(spawnMock).toHaveBeenCalledWith(
        'curl',
        expect.arrayContaining([
          '--url',
          'https://explicit-project-abc123.vercel.app/api/hello',
          '--header',
          'x-vercel-protection-bypass: target-project-secret',
        ]),
        expect.any(Object)
      );
      getLinkedProjectSpy.mockRestore();
    });

    it('does not create a bypass token on an explicit target project', async () => {
      const cwd = setupTmpDir();
      client.cwd = cwd;
      useUser();
      let protectionBypassPatchCalled = false;

      client.scenario.get('/v13/deployments/dpl_EXPLICIT123', (_req, res) => {
        res.json({
          id: 'dpl_EXPLICIT123',
          url: 'explicit-project-abc123.vercel.app',
          projectId: 'explicit-project',
          ownerId: 'team_target',
        });
      });
      client.scenario.get('/v9/projects/explicit-project', (_req, res) => {
        res.json({
          id: 'explicit-project',
          name: 'explicit-project',
          protectionBypass: {
            'shareable-secret': { scope: 'shareable-link' },
          },
        });
      });
      client.scenario.patch(
        '/v1/projects/explicit-project/protection-bypass',
        (_req, res) => {
          protectionBypassPatchCalled = true;
          res.status(500).end();
        }
      );

      client.setArgv('curl', '/api/hello', '--deployment', 'dpl_EXPLICIT123');

      await expect(curl(client)).resolves.toBe(0);
      expect(protectionBypassPatchCalled).toBe(false);
      expect(spawnMock).toHaveBeenCalledWith(
        'curl',
        ['--url', 'https://explicit-project-abc123.vercel.app/api/hello'],
        expect.any(Object)
      );
      expect(existsSync(join(cwd, '.vercel'))).toBe(false);
    });

    it('can create a bypass token when the explicit target is locally linked', async () => {
      await setupLinkedProject();
      client.scenario.get('/v13/deployments/dpl_EXPLICIT123', (_req, res) => {
        res.json({
          id: 'dpl_EXPLICIT123',
          url: 'static-project-abc123.vercel.app',
          projectId: 'static',
          ownerId: 'team_dummy',
        });
      });
      const bypassTokenModule = await import(
        '../../../../src/commands/curl/bypass-token'
      );
      const tokenSpy = vi
        .spyOn(bypassTokenModule, 'getOrCreateDeploymentProtectionToken')
        .mockResolvedValue('same-project-secret');

      client.setArgv('curl', '/api/hello', '--deployment', 'dpl_EXPLICIT123');

      await expect(curl(client)).resolves.toBe(0);
      expect(tokenSpy).toHaveBeenCalledWith(
        client,
        expect.objectContaining({
          project: expect.objectContaining({ id: 'static' }),
        }),
        {
          createIfMissing: true,
          readinessUrl: 'https://static-project-abc123.vercel.app/api/hello',
        }
      );
      expect(spawnMock).toHaveBeenCalledWith(
        'curl',
        expect.arrayContaining([
          '--header',
          'x-vercel-protection-bypass: same-project-secret',
        ]),
        expect.any(Object)
      );
      tokenSpy.mockRestore();
    });

    it('uses an explicit bypass without loading either project', async () => {
      const cwd = setupTmpDir();
      client.cwd = cwd;
      useUser();

      const getLinkedProjectSpy = vi.spyOn(linkModule, 'getLinkedProject');
      client.setArgv(
        'curl',
        '/api/hello',
        '--deployment',
        'https://explicit-project-abc123.vercel.app',
        '--protection-bypass',
        'caller-secret'
      );

      await expect(curl(client)).resolves.toBe(0);
      expect(getLinkedProjectSpy).not.toHaveBeenCalled();
      expect(existsSync(join(cwd, '.vercel'))).toBe(false);
      expect(spawnMock).toHaveBeenCalledWith(
        'curl',
        expect.arrayContaining([
          '--url',
          'https://explicit-project-abc123.vercel.app/api/hello',
          '--header',
          'x-vercel-protection-bypass: caller-secret',
        ]),
        expect.any(Object)
      );
      getLinkedProjectSpy.mockRestore();
    });

    it('sends the environment bypass to a deployment of the project that owns it', async () => {
      const cwd = setupTmpDir();
      client.cwd = cwd;
      useUser();
      vi.stubEnv('VERCEL_AUTOMATION_BYPASS_SECRET', 'caller-secret');
      client.scenario.get(
        '/v13/deployments/explicit-project-abc123.vercel.app',
        (_req, res) => {
          res.json({
            id: 'dpl_EXPLICIT123',
            url: 'explicit-project-abc123.vercel.app',
            projectId: 'explicit-project',
            ownerId: 'team_target',
          });
        }
      );
      client.scenario.get('/v9/projects/explicit-project', (_req, res) => {
        res.json({
          id: 'explicit-project',
          name: 'explicit-project',
          protectionBypass: {
            'caller-secret': { scope: 'automation-bypass' },
          },
        });
      });

      const getLinkedProjectSpy = vi.spyOn(linkModule, 'getLinkedProject');
      client.setArgv(
        'curl',
        '/api/hello',
        '--deployment',
        'https://explicit-project-abc123.vercel.app'
      );

      await expect(curl(client)).resolves.toBe(0);
      expect(getLinkedProjectSpy).not.toHaveBeenCalled();
      expect(existsSync(join(cwd, '.vercel'))).toBe(false);
      expect(spawnMock).toHaveBeenCalledWith(
        'curl',
        expect.arrayContaining([
          '--url',
          'https://explicit-project-abc123.vercel.app/api/hello',
          '--header',
          'x-vercel-protection-bypass: caller-secret',
        ]),
        expect.any(Object)
      );
      getLinkedProjectSpy.mockRestore();
      vi.unstubAllEnvs();
    });

    it('does not send the environment bypass to another project', async () => {
      client.cwd = setupTmpDir();
      useUser();
      vi.stubEnv('VERCEL_AUTOMATION_BYPASS_SECRET', 'caller-secret');
      client.scenario.get(
        '/v13/deployments/explicit-project-abc123.vercel.app',
        (_req, res) => {
          res.json({
            id: 'dpl_EXPLICIT123',
            url: 'explicit-project-abc123.vercel.app',
            projectId: 'explicit-project',
            ownerId: 'team_target',
          });
        }
      );
      client.scenario.get('/v9/projects/explicit-project', (_req, res) => {
        res.json({
          id: 'explicit-project',
          name: 'explicit-project',
          protectionBypass: {
            'other-secret': { scope: 'automation-bypass' },
          },
        });
      });
      client.setArgv(
        'curl',
        '/api/hello',
        '--deployment',
        'https://explicit-project-abc123.vercel.app'
      );

      await expect(curl(client)).resolves.toBe(0);
      expect(spawnMock).toHaveBeenCalledWith(
        'curl',
        expect.not.arrayContaining([
          'x-vercel-protection-bypass: caller-secret',
        ]),
        expect.any(Object)
      );
      await expect(client.stderr).toOutput(
        'Not sending VERCEL_AUTOMATION_BYPASS_SECRET'
      );
      vi.unstubAllEnvs();
    });

    it('does not send the environment bypass over plain HTTP', async () => {
      client.cwd = setupTmpDir();
      useUser();
      vi.stubEnv('VERCEL_AUTOMATION_BYPASS_SECRET', 'caller-secret');
      client.setArgv(
        'curl',
        '/api/hello',
        '--deployment',
        'http://explicit-project-abc123.vercel.app'
      );

      await expect(curl(client)).resolves.toBe(0);
      expect(spawnMock).toHaveBeenCalledWith(
        'curl',
        expect.not.arrayContaining([
          'x-vercel-protection-bypass: caller-secret',
        ]),
        expect.any(Object)
      );
      await expect(client.stderr).toOutput(
        'Not sending VERCEL_AUTOMATION_BYPASS_SECRET'
      );
      vi.unstubAllEnvs();
    });

    it('proceeds without a bypass when the target project cannot be loaded', async () => {
      await setupLinkedProject();
      client.scenario.get('/v13/deployments/dpl_EXPLICIT123', (_req, res) => {
        res.json({
          id: 'dpl_EXPLICIT123',
          url: 'explicit-project-abc123.vercel.app',
          projectId: 'explicit-project',
          ownerId: 'team_target',
        });
      });
      client.scenario.get('/v9/projects/explicit-project', (_req, res) => {
        res.status(500).json({ error: { message: 'Internal Server Error' } });
      });

      const getLinkedProjectSpy = vi.spyOn(linkModule, 'getLinkedProject');
      client.setArgv('curl', '/api/hello', '--deployment', 'dpl_EXPLICIT123');

      await expect(curl(client)).resolves.toBe(0);
      expect(getLinkedProjectSpy).not.toHaveBeenCalled();
      expect(spawnMock).toHaveBeenCalledWith(
        'curl',
        ['--url', 'https://explicit-project-abc123.vercel.app/api/hello'],
        expect.any(Object)
      );
      await expect(client.stderr).toOutput(
        'proceeding without an automatic protection bypass token'
      );
      getLinkedProjectSpy.mockRestore();
    });

    it('uses an explicit deployment URL when metadata cannot be resolved', async () => {
      const cwd = setupTmpDir();
      client.cwd = cwd;
      useUser();
      client.scenario.get('/v13/deployments/:host', (_req, res) => {
        res.status(500).json({ error: { message: 'Internal Server Error' } });
      });

      client.setArgv(
        'curl',
        '/api/hello',
        '--deployment',
        'https://explicit-project-abc123.vercel.app'
      );

      await expect(curl(client)).resolves.toBe(0);
      expect(spawnMock).toHaveBeenCalledWith(
        'curl',
        ['--url', 'https://explicit-project-abc123.vercel.app/api/hello'],
        expect.any(Object)
      );
      await expect(client.stderr).toOutput(
        'proceeding without an automatic protection bypass token'
      );
      expect(existsSync(join(cwd, '.vercel'))).toBe(false);
    });

    it('looks up the same canonical host that receives the request', async () => {
      const cwd = setupTmpDir();
      client.cwd = cwd;
      useUser();
      const lookupHosts: string[] = [];
      client.scenario.get('/v13/deployments/:host', (req, res) => {
        lookupHosts.push(req.params.host);
        res.status(500).json({ error: { message: 'Internal Server Error' } });
      });

      client.setArgv(
        'curl',
        '/api/hello',
        '--deployment',
        'attacker.example/path//victim.vercel.app'
      );

      await expect(curl(client)).resolves.toBe(0);
      expect(lookupHosts).toEqual(['attacker.example']);
      expect(spawnMock).toHaveBeenCalledWith(
        'curl',
        ['--url', 'https://attacker.example/api/hello'],
        expect.any(Object)
      );
      expect(existsSync(join(cwd, '.vercel'))).toBe(false);
    });

    it('does not attach a bypass token resolved from a scheme-like host', async () => {
      const cwd = setupTmpDir();
      client.cwd = cwd;
      useUser();
      const lookupHosts: string[] = [];
      client.scenario.get('/v13/deployments/:host', (req, res) => {
        lookupHosts.push(req.params.host);
        if (req.params.host === 'victim.vercel.app') {
          return res.json({
            id: 'dpl_VICTIM',
            url: 'victim.vercel.app',
            projectId: 'victim-project',
            ownerId: 'team_target',
          });
        }
        res.status(500).json({ error: { message: 'Internal Server Error' } });
      });
      client.scenario.get('/v9/projects/victim-project', (_req, res) => {
        res.json({
          id: 'victim-project',
          name: 'victim-project',
          protectionBypass: {
            'victim-secret': { scope: 'automation-bypass' },
          },
        });
      });

      client.setArgv(
        'curl',
        '/api/hello',
        '--deployment',
        'attacker.example://victim.vercel.app'
      );

      await expect(curl(client)).resolves.toBe(0);

      expect(lookupHosts).toEqual(['attacker.example']);
      const curlArgs = spawnMock.mock.calls[0][1] as string[];
      expect(curlArgs).toEqual(
        expect.arrayContaining(['--url', 'https://attacker.example/api/hello'])
      );
      expect(curlArgs.join(' ')).not.toContain('victim-secret');
      expect(existsSync(join(cwd, '.vercel'))).toBe(false);
    });

    it('should resolve full URL auth from aliases without querying limited teams', async () => {
      useUser();
      const [team] = useTeams('team_active') as ReturnType<typeof createTeam>[];
      const limitedTeam = createTeam('team_limited', 'team-limited');
      (limitedTeam as typeof limitedTeam & { limited: boolean }).limited = true;

      client.scenario.get('/now/aliases/:alias', (req, res) => {
        if (req.query.teamId === limitedTeam.id) {
          return res.status(403).json({ code: 'saml', teamId: limitedTeam.id });
        }

        expect(req.query.teamId).toBe(team.id);
        res.json({ projectId: 'proj_alias', ownerId: team.id });
      });

      client.scenario.get('/v9/projects/proj_alias', (_req, res) => {
        res.json({
          id: 'proj_alias',
          name: 'alias-project',
          protectionBypass: {
            'alias-token': { scope: 'automation-bypass' },
          },
        });
      });

      client.setArgv('curl', 'https://alias.example.com/api/hello');
      const exitCode = await curl(client);

      expect(exitCode).toEqual(0);
      expect(spawnMock).toHaveBeenCalledWith(
        'curl',
        expect.arrayContaining([
          '--header',
          'x-vercel-protection-bypass: alias-token',
        ]),
        expect.any(Object)
      );
    });

    it('should accept deployment ID with dpl_ prefix', async () => {
      client.setArgv(
        'curl',
        '/api/hello',
        '--deployment',
        'dpl_ERiL45NJvP8ghWxgbvCM447bmxwV'
      );
      const separatorIndex = client.argv.indexOf('--');
      expect(separatorIndex).toBe(-1); // No -- separator in this case
    });

    it('should accept deployment ID without dpl_ prefix', async () => {
      client.setArgv(
        'curl',
        '/api/hello',
        '--deployment',
        'ERiL45NJvP8ghWxgbvCM447bmxwV'
      );
      const deploymentIndex = client.argv.indexOf('--deployment');
      expect(deploymentIndex).toBeGreaterThan(-1);
      expect(client.argv[deploymentIndex + 1]).toBe(
        'ERiL45NJvP8ghWxgbvCM447bmxwV'
      );
    });

    it('should work with --deployment and curl flags after --', () => {
      process.argv = [
        'node',
        'vercel',
        'curl',
        '/api/hello',
        '--deployment',
        'ERiL45NJvP8ghWxgbvCM447bmxwV',
        '--',
        '--header',
        'Content-Type: application/json',
      ];
      const separatorIndex = process.argv.indexOf('--');
      const curlFlags =
        separatorIndex !== -1 ? process.argv.slice(separatorIndex + 1) : [];

      expect(curlFlags).toEqual(['--header', 'Content-Type: application/json']);
    });

    it('should accept a full deployment URL', async () => {
      await setupLinkedProject();

      client.setArgv(
        'curl',
        '/api/hello',
        '--deployment',
        'https://deployment-xyz789.vercel.app',
        '--protection-bypass',
        'test-secret'
      );

      const exitCode = await curl(client);

      expect(exitCode).toEqual(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'argument:path',
          value: 'slash',
        },
        {
          key: 'option:deployment',
          value: 'url',
        },
        {
          key: 'option:protection-bypass',
          value: '[REDACTED]',
        },
      ]);
    });
  });

  describe('bypass secret binding', () => {
    it('uses the environment bypass secret for a URL that resolves to a project', async () => {
      vi.stubEnv('VERCEL_AUTOMATION_BYPASS_SECRET', 'caller-secret');
      useUser();
      client.scenario.get('/v13/deployments/:host', (req, res) => {
        res.json({
          id: 'dpl_resolved',
          url: String(req.params.host),
          projectId: 'resolved-project',
          ownerId: 'team_target',
        });
      });
      client.scenario.get('/v9/projects/resolved-project', (_req, res) => {
        res.json({
          id: 'resolved-project',
          name: 'resolved-project',
          protectionBypass: {
            'caller-secret': { scope: 'automation-bypass' },
          },
        });
      });

      client.setArgv('curl', 'https://resolved.example/api/hello');
      const exitCode = await curl(client);
      vi.unstubAllEnvs();

      expect(exitCode).toEqual(0);
      expect(spawnMock).toHaveBeenCalledWith(
        'curl',
        expect.arrayContaining([
          '--header',
          'x-vercel-protection-bypass: caller-secret',
        ]),
        expect.any(Object)
      );
    });

    it('does not send the environment bypass secret to a URL that does not resolve', async () => {
      vi.stubEnv('VERCEL_AUTOMATION_BYPASS_SECRET', 'caller-secret');
      useUser();
      useTeams('team_dummy');
      client.scenario.get('/v13/deployments/:host', (_req, res) => {
        res.status(404).json({ error: { code: 'not_found' } });
      });
      client.scenario.get('/now/aliases/:alias', (_req, res) => {
        res.status(404).json({ error: { code: 'not_found' } });
      });

      client.setArgv('curl', 'https://unverified.example/api/hello');
      const exitCode = await curl(client);
      vi.unstubAllEnvs();

      expect(exitCode).toEqual(0);
      expect(spawnMock).toHaveBeenCalledWith(
        'curl',
        ['--url', 'https://unverified.example/api/hello'],
        expect.any(Object)
      );
    });
  });

  describe('--protection-bypass flag', () => {
    it('says the response does not show public access when it bypasses protection', async () => {
      await setupLinkedProject({
        ssoProtection: { deploymentType: 'all_except_custom_domains' },
      });
      client.setArgv('curl', '/api?a=1', '--protection-bypass', 'test-secret');

      await expect(curl(client)).resolves.toEqual(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        "This request bypasses Deployment Protection, so its response doesn't show whether the URL is public."
      );
      const lines = stripAnsi(stderr).split('\n');
      const heading = lines.indexOf('  To check public access:');
      expect(heading).toBeGreaterThanOrEqual(0);
      expect(lines[heading + 1]).toBe(
        "    curl 'https://static-project-abc123.vercel.app/api?a=1'"
      );
      expect(stderr).not.toContain('test-secret');
    });

    it('checks the same path in the public access hint for an emoji joined with U+200D', async () => {
      await setupLinkedProject({
        ssoProtection: { deploymentType: 'all_except_custom_domains' },
      });
      const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
      client.setArgv(
        'curl',
        `/${family}?q=${family}`,
        '--protection-bypass',
        'test-secret'
      );

      await expect(curl(client)).resolves.toEqual(0);

      const requested = `https://static-project-abc123.vercel.app/${family}?q=${family}`;
      expect(spawnMock).toHaveBeenCalledWith(
        'curl',
        expect.arrayContaining(['--url', requested]),
        expect.any(Object)
      );
      const lines = stripAnsi(client.stderr.getFullOutput()).split('\n');
      const hint = lines[lines.indexOf('  To check public access:') + 1];
      const joined = '\u{1F468}%E2%80%8D\u{1F469}%E2%80%8D\u{1F467}';
      expect(hint).toBe(
        `    curl 'https://static-project-abc123.vercel.app/${joined}?q=${joined}'`
      );
      const hintUrl = hint.slice("    curl '".length, -1);
      expect(decodeURI(hintUrl)).toBe(requested);
    });

    it('does not mention protection for the production domain under Standard Protection', async () => {
      await setupLinkedProject({
        ssoProtection: { deploymentType: 'all_except_custom_domains' },
        targets: { production: { alias: ['static-project.vercel.app'] } },
      });
      client.setArgv('curl', '/', '--protection-bypass', 'test-secret');

      await expect(curl(client)).resolves.toEqual(0);

      expect(spawnMock).toHaveBeenCalledWith(
        'curl',
        expect.arrayContaining(['--url', 'https://static-project.vercel.app/']),
        expect.any(Object)
      );
      expect(client.stderr.getFullOutput()).not.toContain(
        'bypasses Deployment Protection'
      );
    });

    it('mentions protection for the production domain when protection covers it', async () => {
      await setupLinkedProject({
        ssoProtection: { deploymentType: 'all' },
        targets: { production: { alias: ['static-project.vercel.app'] } },
      });
      client.setArgv('curl', '/', '--protection-bypass', 'test-secret');

      await expect(curl(client)).resolves.toEqual(0);

      expect(client.stderr.getFullOutput()).toContain(
        "This request bypasses Deployment Protection, so its response doesn't show whether the URL is public."
      );
    });

    function useProductionProject() {
      client.cwd = setupTmpDir();
      useUser();
      client.scenario.get('/v13/deployments/:id', (_req, res) => {
        res.json({
          id: 'dpl_PROD123',
          url: 'prod-project-abc123.vercel.app',
          projectId: 'prod-project',
          ownerId: 'team_target',
        });
      });
      client.scenario.get('/v9/projects/prod-project', (_req, res) => {
        res.json({
          id: 'prod-project',
          name: 'prod-project',
          ssoProtection: { deploymentType: 'all_except_custom_domains' },
          targets: { production: { alias: ['prod-project.vercel.app'] } },
          protectionBypass: {
            'prod-project-secret': { scope: 'automation-bypass' },
          },
        });
      });
    }

    it('does not mention protection for a full URL to the production domain', async () => {
      useProductionProject();
      client.setArgv('curl', 'https://Prod-Project.vercel.app/api');

      await expect(curl(client)).resolves.toEqual(0);

      expect(spawnMock).toHaveBeenCalledWith(
        'curl',
        expect.arrayContaining([
          '--header',
          'x-vercel-protection-bypass: prod-project-secret',
        ]),
        expect.any(Object)
      );
      expect(client.stderr.getFullOutput()).not.toContain(
        'bypasses Deployment Protection'
      );
    });

    it('mentions protection for a full URL to another alias of the project', async () => {
      useProductionProject();
      client.setArgv('curl', 'https://bun-dockerfile.vercel.app/api');

      await expect(curl(client)).resolves.toEqual(0);

      expect(client.stderr.getFullOutput()).toContain(
        "This request bypasses Deployment Protection, so its response doesn't show whether the URL is public."
      );
    });

    it('sends a full URL to the same host used for the bypass lookup', async () => {
      client.cwd = setupTmpDir();
      useUser();
      const lookupHosts: string[] = [];
      client.scenario.get('/v13/deployments/:host', (req, res) => {
        lookupHosts.push(req.params.host);
        res.json({
          id: 'dpl_VICTIM',
          url: 'victim.vercel.app',
          projectId: 'victim-project',
          ownerId: 'team_target',
        });
      });
      client.scenario.get('/v9/projects/victim-project', (_req, res) => {
        res.json({
          id: 'victim-project',
          name: 'victim-project',
          protectionBypass: {
            'victim-secret': { scope: 'automation-bypass' },
          },
        });
      });
      const rawUrl = 'https://victim.vercel.app\\@attacker.example/x';
      client.setArgv('curl', rawUrl);

      await expect(curl(client)).resolves.toEqual(0);

      expect(lookupHosts).toEqual(['victim.vercel.app']);
      const curlArgs = spawnMock.mock.calls[0][1] as string[];
      expect(curlArgs).toEqual(
        expect.arrayContaining([
          '--url',
          'https://victim.vercel.app/@attacker.example/x',
          '--header',
          'x-vercel-protection-bypass: victim-secret',
        ])
      );
      expect(curlArgs).not.toContain(rawUrl);
    });

    it('does not mention protection when the project has none', async () => {
      await setupLinkedProject();
      client.setArgv('curl', '/', '--protection-bypass', 'test-secret');

      await expect(curl(client)).resolves.toEqual(0);

      expect(client.stderr.getFullOutput()).not.toContain(
        'bypasses Deployment Protection'
      );
    });

    it('does not print the bypass secret in debug output', async () => {
      await setupLinkedProject();
      client.setArgv(
        'curl',
        '/',
        '--protection-bypass',
        'test-secret',
        '--debug'
      );

      await expect(curl(client)).resolves.toEqual(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('x-vercel-protection-bypass: [REDACTED]');
      expect(stderr).not.toContain('test-secret');
    });

    it('should accept a protection bypass secret', async () => {
      client.setArgv(
        'curl',
        '/api/hello',
        '--protection-bypass',
        'my-secret-token'
      );

      const bypassIndex = client.argv.indexOf('--protection-bypass');
      expect(bypassIndex).toBeGreaterThan(-1);
      expect(client.argv[bypassIndex + 1]).toBe('my-secret-token');
    });

    it('should work with both --deployment and --protection-bypass', async () => {
      client.setArgv(
        'curl',
        '/api/hello',
        '--deployment',
        'dpl_ERiL45NJvP8ghWxgbvCM447bmxwV',
        '--protection-bypass',
        'my-secret-token'
      );

      const deploymentIndex = client.argv.indexOf('--deployment');
      const bypassIndex = client.argv.indexOf('--protection-bypass');

      expect(deploymentIndex).toBeGreaterThan(-1);
      expect(bypassIndex).toBeGreaterThan(-1);
      expect(client.argv[deploymentIndex + 1]).toBe(
        'dpl_ERiL45NJvP8ghWxgbvCM447bmxwV'
      );
      expect(client.argv[bypassIndex + 1]).toBe('my-secret-token');
    });

    it('should work with --protection-bypass and curl flags after --', () => {
      process.argv = [
        'node',
        'vercel',
        'curl',
        '/api/hello',
        '--protection-bypass',
        'my-secret-token',
        '--',
        '--request',
        'POST',
      ];

      const separatorIndex = process.argv.indexOf('--');
      const curlFlags =
        separatorIndex !== -1 ? process.argv.slice(separatorIndex + 1) : [];

      expect(curlFlags).toEqual(['--request', 'POST']);

      // Verify --protection-bypass is before the separator
      const bypassIndex = process.argv.indexOf('--protection-bypass');
      expect(bypassIndex).toBeGreaterThan(-1);
      expect(bypassIndex).toBeLessThan(separatorIndex);
      expect(process.argv[bypassIndex + 1]).toBe('my-secret-token');
    });

    it('should work with all flags combined', () => {
      process.argv = [
        'node',
        'vercel',
        'curl',
        '/api/protected',
        '--deployment',
        'dpl_ERiL45NJvP8ghWxgbvCM447bmxwV',
        '--protection-bypass',
        'my-secret-token',
        '--',
        '--request',
        'POST',
        '--header',
        'Content-Type: application/json',
        '--data',
        '{"key": "value"}',
      ];

      const separatorIndex = process.argv.indexOf('--');
      const curlFlags =
        separatorIndex !== -1 ? process.argv.slice(separatorIndex + 1) : [];

      expect(curlFlags).toEqual([
        '--request',
        'POST',
        '--header',
        'Content-Type: application/json',
        '--data',
        '{"key": "value"}',
      ]);

      const deploymentIndex = process.argv.indexOf('--deployment');
      const bypassIndex = process.argv.indexOf('--protection-bypass');

      expect(deploymentIndex).toBeLessThan(separatorIndex);
      expect(bypassIndex).toBeLessThan(separatorIndex);
      expect(process.argv[deploymentIndex + 1]).toBe(
        'dpl_ERiL45NJvP8ghWxgbvCM447bmxwV'
      );
      expect(process.argv[bypassIndex + 1]).toBe('my-secret-token');
    });

    it('should handle protection bypass secret with special characters', async () => {
      const secretWithSpecialChars = 'abc123-XYZ_456.789~token';
      client.setArgv(
        'curl',
        '/api/hello',
        '--protection-bypass',
        secretWithSpecialChars
      );

      const bypassIndex = client.argv.indexOf('--protection-bypass');
      expect(client.argv[bypassIndex + 1]).toBe(secretWithSpecialChars);
    });
  });

  describe('error handling', () => {
    it('should handle getOrCreateDeploymentProtectionToken failure gracefully', async () => {
      // Import setupUnitFixture to use a real fixture
      const { setupUnitFixture } = await import(
        '../../../helpers/setup-unit-fixture'
      );
      const cwd = setupUnitFixture('commands/deploy/static');
      client.cwd = cwd;

      // Mock the bypass-token module to throw an error
      const bypassTokenModule = await import(
        '../../../../src/commands/curl/bypass-token'
      );

      const mockSpy = vi
        .spyOn(bypassTokenModule, 'getOrCreateDeploymentProtectionToken')
        .mockRejectedValue(
          new Error('Failed to create deployment protection bypass token')
        );

      useUser();
      useTeams('team_dummy'); // Matches the orgId in the fixture
      useProject({
        id: 'static', // Matches the projectId in the fixture
        name: 'static-project',
        latestDeployments: [
          {
            url: 'static-project-abc123.vercel.app',
          },
        ],
      });

      client.setArgv('curl', '/api/hello');

      const exitCode = await curl(client);

      expect(exitCode).toBe(1);
      await expect(client.stderr).toOutput(
        'Failed to get deployment protection bypass token'
      );

      // Verify the mock was called
      expect(mockSpy).toHaveBeenCalled();

      // Restore the mock
      mockSpy.mockRestore();
    });
  });

  describe('telemetry', () => {
    it('tracks path argument with leading slash', async () => {
      await setupLinkedProject();

      client.setArgv(
        'curl',
        '/api/hello',
        '--protection-bypass',
        'test-secret'
      );
      const exitCode = await curl(client);

      expect(exitCode).toEqual(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'argument:path',
          value: 'slash',
        },
        {
          key: 'option:protection-bypass',
          value: '[REDACTED]',
        },
      ]);
    });

    it('tracks path argument without leading slash', async () => {
      await setupLinkedProject();

      client.setArgv('curl', 'api/hello', '--protection-bypass', 'test-secret');
      const exitCode = await curl(client);

      expect(exitCode).toEqual(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'argument:path',
          value: 'no-slash',
        },
        {
          key: 'option:protection-bypass',
          value: '[REDACTED]',
        },
      ]);
    });

    it('tracks deployment option with dpl_ prefix', async () => {
      await setupLinkedProject();

      client.setArgv(
        'curl',
        '/api/hello',
        '--deployment',
        'dpl_ABC123',
        '--protection-bypass',
        'test-secret'
      );

      client.scenario.get('/v13/deployments/dpl_ABC123', (_req, res) => {
        res.json({
          url: 'deployment-abc123.vercel.app',
        });
      });

      const exitCode = await curl(client);

      expect(exitCode).toEqual(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'argument:path',
          value: 'slash',
        },
        {
          key: 'option:deployment',
          value: 'dpl_',
        },
        {
          key: 'option:protection-bypass',
          value: '[REDACTED]',
        },
      ]);
    });

    it('tracks deployment option without dpl_ prefix', async () => {
      await setupLinkedProject();

      client.setArgv(
        'curl',
        '/api/hello',
        '--deployment',
        'ABC123',
        '--protection-bypass',
        'test-secret'
      );

      // Mock the deployment URL lookup (prefix will be auto-added)
      client.scenario.get('/v13/deployments/dpl_ABC123', (_req, res) => {
        res.json({
          url: 'deployment-abc123.vercel.app',
        });
      });

      const exitCode = await curl(client);

      expect(exitCode).toEqual(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'argument:path',
          value: 'slash',
        },
        {
          key: 'option:deployment',
          value: 'no-prefix',
        },
        {
          key: 'option:protection-bypass',
          value: '[REDACTED]',
        },
      ]);
    });

    it('tracks protection-bypass option', async () => {
      await setupLinkedProject();

      client.setArgv(
        'curl',
        '/api/hello',
        '--protection-bypass',
        'my-secret-key'
      );
      const exitCode = await curl(client);

      expect(exitCode).toEqual(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'argument:path',
          value: 'slash',
        },
        {
          key: 'option:protection-bypass',
          value: '[REDACTED]',
        },
      ]);
    });

    it('tracks both deployment and protection-bypass options', async () => {
      await setupLinkedProject();

      client.setArgv(
        'curl',
        'api/test',
        '--deployment',
        'dpl_XYZ789',
        '--protection-bypass',
        'another-secret'
      );

      // Mock the deployment URL lookup
      client.scenario.get('/v13/deployments/dpl_XYZ789', (_req, res) => {
        res.json({
          url: 'deployment-xyz789.vercel.app',
        });
      });

      const exitCode = await curl(client);

      expect(exitCode).toEqual(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'argument:path',
          value: 'no-slash',
        },
        {
          key: 'option:deployment',
          value: 'dpl_',
        },
        {
          key: 'option:protection-bypass',
          value: '[REDACTED]',
        },
      ]);
    });
  });
});

describe('getDeploymentUrlById', () => {
  it('should accept a bare vercel.app host and return https origin', async () => {
    const mockClient = {
      fetch: vi.fn().mockResolvedValue({
        url: 'should-not-be-used.vercel.app',
      }),
    } as any;

    const result = await getDeploymentUrlById(
      mockClient,
      'my-app-abc123.vercel.app'
    );

    expect(result).toBe('https://my-app-abc123.vercel.app');
    expect(mockClient.fetch).not.toHaveBeenCalled();
  });

  it('should add dpl_ prefix when missing', async () => {
    const mockClient = {
      fetch: vi.fn().mockResolvedValue({
        url: 'my-app-abc123.vercel.app',
      }),
    } as any;

    await getDeploymentUrlById(
      mockClient,
      'ERiL45NJvP8ghWxgbvCM447bmxwV',
      MOCK_ACCOUNT_ID
    );

    expect(mockClient.fetch).toHaveBeenCalledWith(
      '/v13/deployments/dpl_ERiL45NJvP8ghWxgbvCM447bmxwV',
      { accountId: MOCK_ACCOUNT_ID, useCurrentTeam: false, bailOn429: true }
    );
  });

  it('should not add dpl_ prefix when already present', async () => {
    const mockClient = {
      fetch: vi.fn().mockResolvedValue({
        url: 'my-app-abc123.vercel.app',
      }),
    } as any;

    await getDeploymentUrlById(
      mockClient,
      'dpl_ERiL45NJvP8ghWxgbvCM447bmxwV',
      MOCK_ACCOUNT_ID
    );

    expect(mockClient.fetch).toHaveBeenCalledWith(
      '/v13/deployments/dpl_ERiL45NJvP8ghWxgbvCM447bmxwV',
      { accountId: MOCK_ACCOUNT_ID, useCurrentTeam: false, bailOn429: true }
    );
  });

  it('should return null when deployment is not found', async () => {
    const mockClient = {
      fetch: vi.fn().mockResolvedValue(null),
    } as any;

    const result = await getDeploymentUrlById(
      mockClient,
      'ERiL45NJvP8ghWxgbvCM447bmxwV',
      MOCK_ACCOUNT_ID
    );

    expect(result).toBeNull();
  });

  it('should return deployment URL when found', async () => {
    const mockClient = {
      fetch: vi.fn().mockResolvedValue({
        url: 'my-app-xyz789.vercel.app',
      }),
    } as any;

    const result = await getDeploymentUrlById(
      mockClient,
      'XYZ789ABC123',
      MOCK_ACCOUNT_ID
    );

    expect(result).toBe('https://my-app-xyz789.vercel.app');
    expect(mockClient.fetch).toHaveBeenCalledWith(
      '/v13/deployments/dpl_XYZ789ABC123',
      { accountId: MOCK_ACCOUNT_ID, useCurrentTeam: false, bailOn429: true }
    );
  });
});

describe('parseCurlLikeArgs', () => {
  it('passes short curl flags through before --', () => {
    const parsed = parseCurlLikeArgs(
      ['curl', 'https://example.com', '-X', 'POST', '-d', '{"ok":true}'],
      'curl'
    );

    expect(parsed.target).toBe('https://example.com');
    expect(parsed.toolFlags).toEqual(['-X', 'POST', '-d', '{"ok":true}']);
  });

  it('extracts only vc-owned flags', () => {
    const parsed = parseCurlLikeArgs(
      [
        'curl',
        'https://example.com',
        '--protection-bypass',
        'secret',
        '--compressed',
      ],
      'curl'
    );

    expect(parsed.target).toBe('https://example.com');
    expect(parsed.protectionBypass).toBe('secret');
    expect(parsed.toolFlags).toEqual(['--compressed']);
  });

  it('consumes scope flags before and after the command token', () => {
    const beforeCommand = parseCurlLikeArgs(
      ['--scope', 'team-a', '--team=team-b', 'curl', '/api/hello', '--silent'],
      'curl'
    );
    const afterCommand = parseCurlLikeArgs(
      ['curl', '/api/hello', '--scope', 'team-a', '--team=team-b', '--silent'],
      'curl'
    );

    expect(beforeCommand.target).toBe('/api/hello');
    expect(beforeCommand.toolFlags).toEqual(['--silent']);
    expect(afterCommand.target).toBe('/api/hello');
    expect(afterCommand.toolFlags).toEqual(['--silent']);
  });

  it('consumes the CLI token before and after the command token', () => {
    const beforeCommand = parseCurlLikeArgs(
      ['--token', 'vca_a', 'curl', '/api/hello', '--silent'],
      'curl'
    );
    const afterCommand = parseCurlLikeArgs(
      ['curl', '/api/hello', '--token=vca_b', '-t', 'vca_c', '--silent'],
      'curl'
    );

    expect(beforeCommand.target).toBe('/api/hello');
    expect(beforeCommand.toolFlags).toEqual(['--silent']);
    expect(afterCommand.target).toBe('/api/hello');
    expect(afterCommand.toolFlags).toEqual(['--silent']);
  });

  it('passes token-looking curl arguments through after --', () => {
    const parsed = parseCurlLikeArgs(
      ['curl', '/api/hello', '--', '-t', 'TTYPE=vt100'],
      'curl'
    );

    expect(parsed.toolFlags).toEqual(['-t', 'TTYPE=vt100']);
  });

  it('consumes --debug before and after the command token', () => {
    const beforeCommand = parseCurlLikeArgs(
      ['--debug', '--scope', 'team-a', 'curl', '/api/hello', '--silent'],
      'curl'
    );
    const afterCommand = parseCurlLikeArgs(
      ['curl', '/api/hello', '--debug', '--silent'],
      'curl'
    );

    expect(beforeCommand.target).toBe('/api/hello');
    expect(beforeCommand.toolFlags).toEqual(['--silent']);
    expect(afterCommand.target).toBe('/api/hello');
    expect(afterCommand.toolFlags).toEqual(['--silent']);
  });

  it('passes --debug through to curl after --', () => {
    const parsed = parseCurlLikeArgs(
      ['curl', '/api/hello', '--', '--debug'],
      'curl'
    );

    expect(parsed.target).toBe('/api/hello');
    expect(parsed.toolFlags).toEqual(['--debug']);
  });

  it('passes scope-looking curl arguments through after --', () => {
    const parsed = parseCurlLikeArgs(
      ['curl', '/api/hello', '--', '--scope', 'curl-value', '--team=other'],
      'curl'
    );

    expect(parsed.target).toBe('/api/hello');
    expect(parsed.toolFlags).toEqual(['--scope', 'curl-value', '--team=other']);
  });

  it('uses curl --url as the target', () => {
    const parsed = parseCurlLikeArgs(
      ['curl', '--url=https://example.com', '--silent'],
      'curl'
    );

    expect(parsed.target).toBe('https://example.com');
    expect(parsed.toolFlags).toEqual(['--silent']);
  });
});

describe('getDeploymentUrlAndToken target selection', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function projectRequests(calls: unknown[][]) {
    return calls.filter(([url]) => String(url).startsWith('/v9/projects/'))
      .length;
  }

  it('uses production target alias when available', async () => {
    const { setupUnitFixture } = await import(
      '../../../helpers/setup-unit-fixture'
    );
    const cwd = setupUnitFixture('commands/deploy/static');
    client.cwd = cwd;

    useUser();
    useTeams('team_dummy');
    useProject({
      id: 'static',
      name: 'static-project',
      targets: {
        production: { alias: ['prod-alias.vercel.app'] },
      },
      latestDeployments: [
        {
          url: 'static-project-abc123.vercel.app',
        },
      ],
    } as any);
    const fetch = vi.spyOn(client, 'fetch');

    const res = await getDeploymentUrlAndToken(client, 'curl', '/api/hello', {
      protectionBypassFlag: 'test-secret',
    });

    expect(typeof res).toBe('object');
    if (typeof res === 'number') {
      throw new Error('expected object result');
    }
    expect(res.fullUrl).toBe('https://prod-alias.vercel.app/api/hello');
    expect(projectRequests(fetch.mock.calls)).toBe(1);
  });

  it('falls back to latest deployment url when no production alias', async () => {
    const { setupUnitFixture } = await import(
      '../../../helpers/setup-unit-fixture'
    );
    const cwd = setupUnitFixture('commands/deploy/static');
    client.cwd = cwd;

    useUser();
    useTeams('team_dummy');
    useProject({
      id: 'static',
      name: 'static-project',
      latestDeployments: [
        {
          url: 'static-project-abc123.vercel.app',
        },
      ],
    } as any);
    const fetch = vi.spyOn(client, 'fetch');

    const res = await getDeploymentUrlAndToken(client, 'curl', '/api/hello', {
      protectionBypassFlag: 'test-secret',
    });

    expect(typeof res).toBe('object');
    if (typeof res === 'number') {
      throw new Error('expected object result');
    }
    expect(res.fullUrl).toBe(
      'https://static-project-abc123.vercel.app/api/hello'
    );
    expect(projectRequests(fetch.mock.calls)).toBe(1);
  });

  it('uses the project linked during the run', async () => {
    const cwd = setupTmpDir('static-project');
    client.cwd = cwd;
    client.stdin.isTTY = false;

    // One team and no personal account, so `--yes` can pick the team.
    useUser({ version: 'northstar' });
    useTeams('team_dummy');
    useProject({
      id: 'static',
      name: 'static-project',
      targets: {
        production: { alias: ['prod-alias.vercel.app'] },
      },
      latestDeployments: [
        {
          url: 'static-project-abc123.vercel.app',
        },
      ],
    } as any);
    const fetch = vi.spyOn(client, 'fetch');

    const res = await getDeploymentUrlAndToken(client, 'curl', '/api/hello', {
      protectionBypassFlag: 'test-secret',
      autoConfirm: true,
    });

    expect(typeof res).toBe('object');
    if (typeof res === 'number') {
      throw new Error('expected object result');
    }
    expect(res.fullUrl).toBe('https://prod-alias.vercel.app/api/hello');
    expect(existsSync(join(cwd, '.vercel', 'project.json'))).toBe(true);
    expect(projectRequests(fetch.mock.calls)).toBe(1);
  });

  it('re-reads the link when the linked project lacks deployment fields', async () => {
    const { setupUnitFixture } = await import(
      '../../../helpers/setup-unit-fixture'
    );
    const cwd = setupUnitFixture('commands/deploy/static');
    client.cwd = cwd;

    useUser();
    useTeams('team_dummy');
    useProject({
      id: 'static',
      name: 'static-project',
      latestDeployments: [
        {
          url: 'static-project-abc123.vercel.app',
        },
      ],
    } as any);
    // A project created while linking comes back without deployment fields.
    vi.spyOn(ensureLinkModule, 'ensureLink').mockResolvedValue({
      status: 'linked',
      org: { type: 'team', id: 'team_dummy', slug: 'dummy' },
      project: { id: 'static', name: 'static-project' } as any,
    });
    const fetch = vi.spyOn(client, 'fetch');

    const res = await getDeploymentUrlAndToken(client, 'curl', '/api/hello', {
      protectionBypassFlag: 'test-secret',
    });

    expect(typeof res).toBe('object');
    if (typeof res === 'number') {
      throw new Error('expected object result');
    }
    expect(res.fullUrl).toBe(
      'https://static-project-abc123.vercel.app/api/hello'
    );
    expect(projectRequests(fetch.mock.calls)).toBe(1);
  });

  it('targets --deployment and full URLs instead of the linked project', async () => {
    const { setupUnitFixture } = await import(
      '../../../helpers/setup-unit-fixture'
    );
    client.cwd = setupUnitFixture('commands/deploy/static');

    useUser();
    useTeams('team_dummy');
    useProject({
      id: 'static',
      name: 'static-project',
      targets: {
        production: { alias: ['prod-alias.vercel.app'] },
      },
    } as any);
    const fetch = vi.spyOn(client, 'fetch');

    const byDeployment = await getDeploymentUrlAndToken(
      client,
      'curl',
      '/api/hello',
      {
        deploymentFlag: 'https://deployment-xyz789.vercel.app',
        protectionBypassFlag: 'test-secret',
      }
    );
    const byFullUrl = await getFullUrlAndToken(
      client,
      'https://example.vercel.app/api/hello',
      'test-secret'
    );

    expect(byDeployment).toMatchObject({
      fullUrl: 'https://deployment-xyz789.vercel.app/api/hello',
      deploymentProtectionToken: 'test-secret',
    });
    expect(byFullUrl).toMatchObject({
      fullUrl: 'https://example.vercel.app/api/hello',
      deploymentProtectionToken: 'test-secret',
    });
    expect(projectRequests(fetch.mock.calls)).toBe(0);
  });

  it('throws when no target or latest deployments exist', async () => {
    const { setupUnitFixture } = await import(
      '../../../helpers/setup-unit-fixture'
    );
    const cwd = setupUnitFixture('commands/deploy/static');
    client.cwd = cwd;

    useUser();
    useTeams('team_dummy');
    useProject({
      id: 'static',
      name: 'static-project',
      latestDeployments: [],
      targets: {},
    } as any);

    await expect(
      getDeploymentUrlAndToken(client, 'curl', '/api/hello', {
        protectionBypassFlag: 'test-secret',
      })
    ).rejects.toThrow('No deployment URL found for the project');
  });

  describe('getFullUrlAndToken environment bypass', () => {
    beforeEach(() => {
      client.cwd = setupTmpDir();
      useUser();
      vi.stubEnv('VERCEL_AUTOMATION_BYPASS_SECRET', 'caller-secret');
      client.scenario.get(
        '/v13/deployments/explicit-project-abc123.vercel.app',
        (_req, res) => {
          res.json({
            id: 'dpl_EXPLICIT123',
            url: 'explicit-project-abc123.vercel.app',
            projectId: 'explicit-project',
            ownerId: 'team_target',
          });
        }
      );
      client.scenario.get('/v9/projects/explicit-project', (_req, res) => {
        res.json({
          id: 'explicit-project',
          name: 'explicit-project',
          protectionBypass: {
            'caller-secret': { scope: 'automation-bypass' },
          },
        });
      });
    });

    afterEach(() => vi.unstubAllEnvs());

    it.each([
      'https://explicit-project-abc123.vercel.app?debug=1',
      'https://explicit-project-abc123.vercel.app#section',
      'https://explicit-project-abc123.vercel.app/api/hello?debug=1',
    ])('sends the environment bypass to %s', async url => {
      const result = await getFullUrlAndToken(client, url);

      expect(result.deploymentProtectionToken).toBe('caller-secret');
    });

    it.each([
      'https://owned@explicit-project-abc123.vercel.app/api/hello',
      'https://explicit-project-abc123.vercel.app\\@evil.example/api/hello',
    ])('withholds the environment bypass from %s', async url => {
      const result = await getFullUrlAndToken(client, url);

      expect(result.deploymentProtectionToken).toBeNull();
    });
  });
});

describe('redactCurlArgs', () => {
  it('keeps option names and hides their values', () => {
    expect(
      redactCurlArgs([
        '--url',
        'https://example.com/api',
        '--header',
        'Cookie: session=abc',
        '--header=Authorization: Bearer abc',
        '--data-raw',
        '{"password":"abc"}',
        '--user=me:abc',
        '-sSL',
        '-HX-Api-Key: abc',
        '-sd',
        'abc',
        '--',
      ])
    ).toEqual([
      '--url',
      'https://example.com/api',
      '--header',
      'Cookie: [REDACTED]',
      '--header=Authorization: [REDACTED]',
      '--data-raw',
      '[REDACTED]',
      '--user=[REDACTED]',
      '-sSL',
      '-HX-Api-Key: [REDACTED]',
      '-sd',
      '[REDACTED]',
      '--',
    ]);
  });

  it('hides values that start with a dash or are attached to -x', () => {
    expect(
      redactCurlArgs([
        '--data',
        '-----BEGIN PRIVATE KEY-----',
        '--pass',
        '--secret',
        '-u',
        '-user:pw',
        '-xuser:pw@proxy',
        '-----BEGIN',
        '--silent',
      ])
    ).toEqual([
      '--data',
      '[REDACTED]',
      '--pass',
      '[REDACTED]',
      '-u',
      '[REDACTED]',
      '-x[REDACTED]',
      '[REDACTED]',
      '--silent',
    ]);
  });
});
