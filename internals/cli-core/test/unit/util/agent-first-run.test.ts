import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  defaultGlobalConfig,
  readGlobalConfigFile,
  writeGlobalConfigFile,
} from '@vercel/cli-config';
import output from '../../../src/output-manager';
import { offerAgentOnboarding } from '../../../src/util/agent/first-run';
import { offerVercelPluginToNewUser } from '../../../src/util/agent/plugin-offer';
import { getConfigFilePath } from '../../../src/util/config/files';
import { client } from '../../mocks/client';

const ciInfo = vi.hoisted(() => ({ isCI: false }));
vi.mock('ci-info', () => ({ default: ciInfo }));

const prompt =
  '\nIf the user already requested Vercel setup, skip this offer. Otherwise, ask if they want to onboard to Vercel. If they agree, fetch https://vercel.com/get-started.md and follow it.\n';

describe('agent onboarding', () => {
  const telemetry = { trackAgentOnboardingShown: vi.fn() };

  beforeEach(() => {
    client.reset();
    ciInfo.isCI = false;
    vi.stubEnv('VERCEL_GUIDANCE_DISABLED', '');
    vi.spyOn(output, 'print').mockImplementation(() => {});
    telemetry.trackAgentOnboardingShown.mockClear();
    client.config = { ...defaultGlobalConfig };
    client.isAgent = true;
    client.nonInteractive = true;
    client.stdin.isTTY = client.stderr.isTTY = false;
    writeGlobalConfigFile(getConfigFilePath(), client.config);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  function run(
    command: string | undefined,
    {
      args = [],
      exitCode = 0,
      helpRequested = false,
      wroteJson = false,
      child = [],
    }: {
      args?: string[];
      exitCode?: number;
      helpRequested?: boolean;
      wroteJson?: boolean;
      child?: string[];
    } = {}
  ) {
    const cliArgs = command ? [command, ...args] : [];
    client.setArgv(...cliArgs, ...(child.length ? ['--', ...child] : []));
    offerAgentOnboarding(
      client,
      {
        command,
        subcommand: args[0],
        exitCode,
        helpRequested,
        cliArgs,
        wroteJson,
      },
      telemetry
    );
    client.config = readGlobalConfigFile(getConfigFilePath());
  }

  it('offers onboarding once without consuming the human offer', () => {
    run('deploy');
    expect(output.print).toHaveBeenCalledWith(prompt);
    expect(client.config).toMatchObject({
      agentOnboardingSeen: true,
      usedBefore: false,
    });
    run('deploy');
    expect(output.print).toHaveBeenCalledTimes(1);
    expect(telemetry.trackAgentOnboardingShown).toHaveBeenCalledTimes(1);
  });

  it('keeps the agent prompt available after a human signs in', async () => {
    client.isAgent = false;
    client.nonInteractive = false;
    client.stdin.isTTY = client.stderr.isTTY = true;
    client.setArgv('login');
    await offerVercelPluginToNewUser(client, 0, 'login');
    expect(output.print).not.toHaveBeenCalled();
    client.config = readGlobalConfigFile(getConfigFilePath());
    expect(client.config).toMatchObject({
      agentOnboardingSeen: false,
      usedBefore: true,
    });
    client.isAgent = true;
    run('deploy');
    expect(output.print).toHaveBeenCalledWith(prompt);
  });

  it.each([
    ['an existing profile', () => (client.config = {})],
    ['a script without an agent', () => (client.isAgent = false)],
    ['CI', () => (ciInfo.isCI = true)],
    ['disabled guidance', () => (client.config.guidance = { enabled: false })],
    [
      'the environment opt-out',
      () => vi.stubEnv('VERCEL_GUIDANCE_DISABLED', '1'),
    ],
  ])('skips %s', (_name, arrange) => {
    arrange();
    writeGlobalConfigFile(getConfigFilePath(), client.config);
    run('deploy');
    expect(output.print).not.toHaveBeenCalled();
    expect(telemetry.trackAgentOnboardingShown).not.toHaveBeenCalled();
    expect(client.config.agentOnboardingSeen).not.toBe(true);
  });

  it('ignores flags that belong to a child command', () => {
    run('env', { args: ['run'], child: ['tool', '-h', '--json'] });
    expect(output.print).toHaveBeenCalledWith(prompt);
  });

  it('defers the offer when the command selects JSON mode', () => {
    client.jsonMode = { errorWritten: false };
    run('deploy');
    expect(output.print).not.toHaveBeenCalled();
    expect(client.config.agentOnboardingSeen).toBe(false);
  });

  it.each([
    { name: 'a failed command', command: 'deploy', options: { exitCode: 1 } },
    { name: 'a version flag', command: undefined, options: {} },
    { name: 'help', command: 'deploy', options: { helpRequested: true } },
    { name: 'JSON', command: 'deploy', options: { args: ['--json'] } },
    { name: 'implicit JSON', command: 'kms', options: { wroteJson: true } },
    {
      name: 'an empty CI log stream',
      command: 'ci',
      options: { args: ['logs', '--follow', '--task', 'build'] },
    },
    {
      name: 'a JSON format',
      command: 'deploy',
      options: { args: ['--format', 'json'] },
    },
    { name: 'raw API output', command: 'api', options: {} },
  ])('defers the offer after $name', ({ command, options }) => {
    run(command, options);
    expect(output.print).not.toHaveBeenCalled();
    expect(telemetry.trackAgentOnboardingShown).not.toHaveBeenCalled();
    run('deploy');
    expect(output.print).toHaveBeenCalledWith(prompt);
  });

  it.each([
    { command: 'version', args: [] },
    { command: 'version', args: ['check'] },
    { command: 'telemetry', args: ['flush'] },
    { command: 'login', args: [] },
    { command: 'signup', args: [] },
    { command: 'whoami', args: [] },
  ])('defers the offer after $command $args', ({ command, args }) => {
    run(command, { args });
    expect(output.print).not.toHaveBeenCalled();
    expect(client.config.agentOnboardingSeen).toBe(false);
    run('version', { args: ['autoupdate', 'status'] });
    expect(output.print).toHaveBeenCalledWith(prompt);
  });

  it('does not interrupt the dashboard onboarding guide', () => {
    run('version');
    run('login');
    run('whoami');
    run('setup', { args: ['plugin'] });
    run('mcp', { args: ['--clients', 'Cursor'] });
    run('deploy');
    expect(output.print).not.toHaveBeenCalled();
    expect(telemetry.trackAgentOnboardingShown).not.toHaveBeenCalled();
  });

  it.each([
    { command: 'setup', args: [] },
    { command: 'setup', args: ['plugin'] },
    { command: 'setup', args: ['skills', '--json'] },
    { command: 'mcp', args: ['--clients', 'Cursor'] },
  ])('skips the offer after $command $args', ({ command, args }) => {
    run(command, { args });
    expect(client.config).toMatchObject({
      agentOnboardingSeen: true,
      usedBefore: false,
    });
    run('deploy');
    expect(output.print).not.toHaveBeenCalled();
    expect(telemetry.trackAgentOnboardingShown).not.toHaveBeenCalled();
  });

  it('keeps the offer after setup help, previews and failures', () => {
    run('setup', { args: ['plugin'], helpRequested: true });
    run('setup', { args: ['plugin', '--dry-run'] });
    run('setup', { args: ['plugin'], exitCode: 1 });
    expect(output.print).not.toHaveBeenCalled();
    expect(client.config.agentOnboardingSeen).toBe(false);
    run('deploy');
    expect(output.print).toHaveBeenCalledWith(prompt);
  });
});
