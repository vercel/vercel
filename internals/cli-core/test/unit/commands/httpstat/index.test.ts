import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { client } from '../../../mocks/client';
import httpstat from '../../../../src/commands/httpstat';
import { useUser } from '../../../mocks/user';
import { useProject } from '../../../mocks/project';
import { useTeams, createTeam } from '../../../mocks/team';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';

let spawnMock: ReturnType<typeof vi.fn>;
vi.mock('child_process', () => ({
  spawn: vi.fn(),
}));

describe('httpstat', () => {
  const setupLinkedProject = async () => {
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
    });
  };

  beforeEach(async () => {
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
    vi.clearAllMocks();
  });

  describe('--non-interactive', () => {
    it('outputs action_required JSON and exits when not linked and multiple teams (no --scope)', async () => {
      const cwd = setupTmpDir();
      useUser({ version: 'northstar' });
      useTeams('team_dummy');
      createTeam();
      client.cwd = cwd;
      client.setArgv('httpstat', '/', '--non-interactive');
      (client as { nonInteractive: boolean }).nonInteractive = true;

      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(code => {
        throw new Error(`process.exit(${code})`);
      });
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await expect(httpstat(client)).rejects.toThrow('process.exit(1)');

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
      client.setArgv('httpstat', '--help');
      const exitCode = await httpstat(client);
      expect(exitCode).toEqual(0);
      expect(client.getFullOutput()).toContain(
        'Execute httpstat with automatic deployment URL and protection bypass'
      );
    });
  });

  describe('argument parsing', () => {
    it('should reject when no path is provided', async () => {
      client.setArgv('httpstat');
      const exitCode = await httpstat(client);
      expect(exitCode).toEqual(1);
      await expect(client.stderr).toOutput('requires an API path');
    });

    it('should reject when only -- is provided without a path', async () => {
      client.setArgv('httpstat', '--', '-H', 'Content-Type: application/json');
      const exitCode = await httpstat(client);
      expect(exitCode).toEqual(1);
      await expect(client.stderr).toOutput('requires an API path');
    });

    it('should accept / as a valid path', async () => {
      await setupLinkedProject();

      client.setArgv('httpstat', '/', '--protection-bypass', 'test-secret');
      const exitCode = await httpstat(client);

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

    it('does not print the bypass secret in debug output', async () => {
      await setupLinkedProject();

      client.setArgv(
        'httpstat',
        '/',
        '--protection-bypass',
        'test-secret',
        '--debug'
      );
      await expect(httpstat(client)).resolves.toEqual(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('x-vercel-protection-bypass: [REDACTED]');
      expect(stderr).not.toContain('test-secret');
    });

    it('should reject when a full https URL is provided as the path', async () => {
      client.setArgv('httpstat', 'https://example.com/api/hello');
      const exitCode = await httpstat(client);
      expect(exitCode).toEqual(1);
      await expect(client.stderr).toOutput('must be a relative API path');
    });

    it('should reject when a full http URL is provided as the path', async () => {
      client.setArgv('httpstat', 'http://localhost:3000/');
      const exitCode = await httpstat(client);
      expect(exitCode).toEqual(1);
      await expect(client.stderr).toOutput('must be a relative API path');
    });

    it('should reject unrecognized flags before --', async () => {
      client.setArgv('httpstat', '/api/hello', '--invalid-flag');
      const exitCode = await httpstat(client);
      expect(exitCode).toEqual(2);
      await expect(client.stderr).toOutput('unknown or unexpected option');
    });
  });

  describe('--deployment flag', () => {
    it('discovers the owning team for a protected deployment ID', async () => {
      client.cwd = setupTmpDir();
      client.config.currentTeam = 'team_deleted';
      useTeams('team_wrong');
      createTeam('team_target');
      client.scenario.get('/v13/deployments/dpl_target', (req, res) => {
        if (req.query.teamId !== 'team_target') {
          return res.status(404).json({ error: { code: 'not_found' } });
        }
        res.json({
          id: 'dpl_target',
          url: 'target.vercel.app',
          projectId: 'prj_target',
          ownerId: 'team_target',
        });
      });
      client.scenario.get('/v9/projects/prj_target', (req, res) => {
        expect(req.query.teamId).toBe('team_target');
        res.json({
          id: 'prj_target',
          name: 'target',
          protectionBypass: { secret: { scope: 'automation-bypass' } },
        });
      });
      client.setArgv('httpstat', '/api/hello', '--deployment', 'dpl_target');

      expect(await httpstat(client)).toBe(0);
      expect(spawnMock).toHaveBeenCalledWith(
        'httpstat',
        expect.arrayContaining([
          'https://target.vercel.app/api/hello',
          'x-vercel-protection-bypass: secret',
        ]),
        expect.any(Object)
      );
      expect(client.config.currentTeam).toBe('team_deleted');
    });

    it('does not send the environment bypass to an unverified deployment URL', async () => {
      client.cwd = setupTmpDir();
      useUser();
      vi.stubEnv('VERCEL_AUTOMATION_BYPASS_SECRET', 'caller-secret');
      client.setArgv(
        'httpstat',
        '/api/hello',
        '--deployment',
        'https://attacker.example.com'
      );

      expect(await httpstat(client)).toBe(0);
      expect(spawnMock).toHaveBeenCalledWith(
        'httpstat',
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

    it('should accept a full deployment URL', async () => {
      await setupLinkedProject();

      client.setArgv(
        'httpstat',
        '/api/hello',
        '--deployment',
        'https://deployment-xyz789.vercel.app',
        '--protection-bypass',
        'test-secret'
      );

      const exitCode = await httpstat(client);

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

  describe('telemetry', () => {
    it('tracks path argument with leading slash', async () => {
      await setupLinkedProject();

      client.setArgv(
        'httpstat',
        '/api/hello',
        '--protection-bypass',
        'test-secret'
      );
      const exitCode = await httpstat(client);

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

      client.setArgv(
        'httpstat',
        'api/hello',
        '--protection-bypass',
        'test-secret'
      );
      const exitCode = await httpstat(client);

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
        'httpstat',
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

      const exitCode = await httpstat(client);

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
        'httpstat',
        '/api/hello',
        '--deployment',
        'ABC123',
        '--protection-bypass',
        'test-secret'
      );

      client.scenario.get('/v13/deployments/dpl_ABC123', (_req, res) => {
        res.json({
          url: 'deployment-abc123.vercel.app',
        });
      });

      const exitCode = await httpstat(client);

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
  });
});
