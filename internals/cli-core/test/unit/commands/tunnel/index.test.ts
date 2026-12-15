import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commands, commandsStructs } from '../../../../src/commands';
import { getRootHelpCommands } from '../../../../src/commands/root-help';
import tunnel from '../../../../src/commands/tunnel';
import { help as rootHelp } from '../../../../src/help';
import { APIError } from '../../../../src/util/errors-ts';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import { useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

const { mockStartTunnel, mockCheckForPort } = vi.hoisted(() => ({
  mockStartTunnel:
    vi.fn<(options: Record<string, unknown>) => Promise<unknown>>(),
  mockCheckForPort: vi.fn<(port: number, timeout: number) => Promise<string>>(),
}));

vi.mock('../../../../src/util/dev/tunnel/start', () => ({
  startTunnel: mockStartTunnel,
}));

vi.mock('../../../../src/util/dev/port-utils', () => ({
  checkForPort: mockCheckForPort,
}));

describe('tunnel', () => {
  const projectId = 'prj_tunnel123';
  const orgId = 'team_123';
  let linkedProject: Parameters<typeof useProject>[0];
  let exit: MockInstance<typeof process.exit>;

  beforeEach(() => {
    useUser();
    useTeams(orgId);
    linkedProject = { id: projectId, name: 'site' };
    Object.assign(linkedProject, {
      ssoProtection: { deploymentType: 'all_except_custom_domains' },
    });
    useProject(linkedProject);
    const cwd = setupTmpDir();
    mkdirSync(join(cwd, '.vercel'));
    writeFileSync(
      join(cwd, '.vercel/project.json'),
      JSON.stringify({ projectId, orgId })
    );
    client.cwd = cwd;
    mockStartTunnel.mockReset();
    mockCheckForPort.mockReset();
    mockCheckForPort.mockResolvedValue('127.0.0.1');
    exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
  });

  afterEach(() => {
    exit.mockRestore();
  });

  const running = (url: string, done: Promise<void>) => {
    done.catch(() => {});
    return {
      url,
      done,
      close: vi.fn(),
      setRoutes: vi.fn(async (_routes: unknown) => url),
      release: vi.fn(async () => {}),
    };
  };
  // api-dev-tunnel's answer to someone dev-tunnel-access isn't on for.
  const notAllowed = () =>
    new APIError(
      "tunnels aren't enabled for this user, team or project",
      new Response('', { status: 403 }),
      { code: 'not_available' }
    );

  it('needs a port', async () => {
    for (const argv of [[], ['--port', '0'], ['--port', '70000']]) {
      client.setArgv('tunnel', ...argv);
      await expect(tunnel(client)).resolves.toEqual(2);
      await expect(client.stderr).toOutput(
        'needs the port of a server on this machine'
      );
    }
    expect(mockStartTunnel).not.toHaveBeenCalled();
  });

  it('refuses an empty --name', async () => {
    client.setArgv('tunnel', '--port', '3000', '--name', '');
    await expect(tunnel(client)).resolves.toEqual(2);

    await expect(client.stderr).toOutput('without a name');
    expect(mockStartTunnel).not.toHaveBeenCalled();
  });

  it("forwards every request to the port's server, with none of the project's routes", async () => {
    mockCheckForPort.mockResolvedValue('[::1]');
    mockStartTunnel.mockResolvedValueOnce(
      running('https://demo-abc.vercel.app', Promise.resolve())
    );

    client.setArgv('tunnel', '--port', '4000', '--name', 'demo');
    await expect(tunnel(client)).resolves.toEqual(0);

    expect(mockStartTunnel).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId,
        projectName: 'site',
        target: 'http://[::1]:4000',
        routes: [],
        aliasLabel: 'demo',
        command: 'vercel tunnel',
      })
    );
    await expect(client.stderr).toOutput(
      'Tunnel available at https://demo-abc.vercel.app'
    );
  });

  it("tunnels to --project's project, not the directory's", async () => {
    useProject({ id: 'prj_other', name: 'other', accountId: orgId });
    mockStartTunnel.mockResolvedValueOnce(
      running('https://one.vercel.app', Promise.resolve())
    );

    client.setArgv('tunnel', '--port', '4000', '--project', 'prj_other');
    await expect(tunnel(client)).resolves.toEqual(0);

    expect(mockStartTunnel).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'prj_other', projectName: 'other' })
    );
  });

  it('needs a linked directory or --project, and links nothing', async () => {
    const cwd = setupTmpDir();
    client.cwd = cwd;
    client.setArgv('tunnel', '--port', '4000');
    await expect(tunnel(client)).resolves.toEqual(1);

    await expect(client.stderr).toOutput('needs a project');
    expect(existsSync(join(cwd, '.vercel'))).toBe(false);
    expect(mockStartTunnel).not.toHaveBeenCalled();
  });

  it.each([
    ['--yes'],
    ['-y'],
  ])('accepts %s, warns that it has no effect, and still tunnels', async flag => {
    mockStartTunnel.mockResolvedValueOnce(
      running('https://yes-abc.vercel.app', Promise.resolve())
    );

    client.setArgv('tunnel', '--port', '4000', flag);
    await expect(tunnel(client)).resolves.toEqual(0);

    const stderr = client.stderr.getFullOutput();
    expect(
      stderr.split(
        `${flag} is deprecated for this command and has no effect. Remove it.`
      )
    ).toHaveLength(2);
    expect(mockStartTunnel).toHaveBeenCalledWith(
      expect.objectContaining({ projectId, projectName: 'site' })
    );
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'option:port', value: '[REDACTED]' },
      { key: 'flag:yes', value: 'TRUE' },
    ]);
  });

  it('prints no --yes warning without --yes', async () => {
    mockStartTunnel.mockResolvedValueOnce(
      running('https://no-yes.vercel.app', Promise.resolve())
    );

    client.setArgv('tunnel', '--port', '4000');
    await expect(tunnel(client)).resolves.toEqual(0);

    expect(client.stderr.getFullOutput()).not.toContain('--yes is deprecated');
  });

  it('still needs a linked directory with --yes, and links nothing', async () => {
    const cwd = setupTmpDir();
    client.cwd = cwd;
    client.setArgv('tunnel', '--port', '4000', '--yes');
    await expect(tunnel(client)).resolves.toEqual(1);

    await expect(client.stderr).toOutput('needs a project');
    expect(existsSync(join(cwd, '.vercel'))).toBe(false);
    expect(mockStartTunnel).not.toHaveBeenCalled();
  });

  it("refuses a --project that isn't found, without creating it", async () => {
    client.scenario.get('/v9/projects/missing', (_req, res) => {
      res.status(404).json({ error: { code: 'not_found' } });
    });
    client.setArgv('tunnel', '--port', '4000', '--project', 'missing');
    await expect(tunnel(client)).resolves.toEqual(1);

    expect(mockStartTunnel).not.toHaveBeenCalled();
  });

  it('starts on IPv4 when nothing listens on the port yet', async () => {
    mockCheckForPort.mockRejectedValue(new Error('timed out'));
    mockStartTunnel.mockResolvedValueOnce(
      running('https://one.vercel.app', Promise.resolve())
    );

    client.setArgv('tunnel', '--port', '4000');
    await expect(tunnel(client)).resolves.toEqual(0);

    await expect(client.stderr).toOutput(
      'Nothing is listening on port 4000 yet'
    );
    expect(mockStartTunnel).toHaveBeenCalledWith(
      expect.objectContaining({ target: 'http://127.0.0.1:4000' })
    );
  });

  it("warns, but starts, when the project's previews aren't protected", async () => {
    Object.assign(linkedProject!, { ssoProtection: null });
    mockStartTunnel.mockResolvedValueOnce(
      running('https://one.vercel.app', Promise.resolve())
    );

    client.setArgv('tunnel', '--port', '4000');
    await expect(tunnel(client)).resolves.toEqual(0);

    await expect(client.stderr).toOutput('have no Deployment Protection');
    expect(mockStartTunnel).toHaveBeenCalled();
  });

  it('does not count Vercel Passport as protection of the previews', async () => {
    Object.assign(linkedProject!, {
      ssoProtection: null,
      passport: { connectorId: 'scl_123', deploymentType: 'all' },
    });
    mockStartTunnel.mockResolvedValueOnce(
      running('https://one.vercel.app', Promise.resolve())
    );

    client.setArgv('tunnel', '--port', '4000');
    await expect(tunnel(client)).resolves.toEqual(0);

    await expect(client.stderr).toOutput('have no Deployment Protection');
  });

  it("says the caller isn't allowed to use it", async () => {
    mockStartTunnel.mockRejectedValueOnce(notAllowed());

    client.setArgv('tunnel', '--port', '4000');
    await expect(tunnel(client)).resolves.toEqual(1);

    await expect(client.stderr).toOutput('`vercel tunnel` is not available.');
    expect(mockStartTunnel).toHaveBeenCalledTimes(1);
  });

  it('stops once the caller may no longer use it', async () => {
    mockStartTunnel.mockResolvedValueOnce(
      running('https://one.vercel.app', Promise.reject(notAllowed()))
    );

    client.setArgv('tunnel', '--port', '4000');
    await expect(tunnel(client)).resolves.toEqual(1);

    await expect(client.stderr).toOutput('`vercel tunnel` is not available.');
  });

  it('closes the tunnel and gives up its name on Ctrl-C', async () => {
    let end = () => {};
    const tunnelRun = running(
      'https://demo-abc.vercel.app',
      new Promise<void>(resolve => {
        end = resolve;
      })
    );
    tunnelRun.close.mockImplementation(() => end());
    mockStartTunnel.mockResolvedValueOnce(tunnelRun);
    const before = process.listeners('SIGINT');

    client.setArgv('tunnel', '--port', '4000', '--name', 'demo');
    const exitCode = tunnel(client);
    await vi.waitFor(() => expect(mockStartTunnel).toHaveBeenCalled());
    await expect(client.stderr).toOutput('Tunnel available at');
    for (const listener of process.listeners('SIGINT')) {
      if (!before.includes(listener)) (listener as () => void)();
    }

    await expect(exitCode).resolves.toEqual(0);
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(130));
    expect(tunnelRun.close).toHaveBeenCalled();
    expect(tunnelRun.release).toHaveBeenCalled();
    expect(process.listeners('SIGINT')).toEqual(before);
  });

  it('is registered without appearing in root help', () => {
    expect(commands.get('tunnel')).toBe('tunnel');
    expect(rootHelp(getRootHelpCommands(commandsStructs))).not.toMatch(
      /^\s+tunnel\s/m
    );
  });
});
