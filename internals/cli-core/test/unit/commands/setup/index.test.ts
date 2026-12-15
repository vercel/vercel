import { beforeEach, describe, expect, it, vi } from 'vitest';
import stripAnsi from 'strip-ansi';
import { PromptCanceledError } from '../../../../src/util/input/prompt-cancellation';
import { client } from '../../../mocks/client';
import type { PluginSetupResult } from '../../../../src/util/agent/auto-install-agentic';

const mocks = vi.hoisted(() => ({
  setupVercelPlugin: vi.fn(),
  setupCodexPlugin: vi.fn(),
  setupOpenCodePlugin: vi.fn(),
  setupCodingAgents: vi.fn(),
  setupPluginClients: vi.fn(),
  loadPluginInstaller: vi.fn(),
}));

vi.mock('../../../../src/util/agent/auto-install-agentic', () => ({
  setupVercelPlugin: mocks.setupVercelPlugin,
}));

vi.mock('../../../../src/commands/ai-gateway/coding-agents-setup', () => ({
  setupCodingAgents: mocks.setupCodingAgents,
}));

vi.mock('../../../../src/util/agent/setup-codex-plugin', () => ({
  setupCodexPlugin: mocks.setupCodexPlugin,
}));

vi.mock('../../../../src/util/agent/setup-opencode-plugin', () => ({
  setupOpenCodePlugin: mocks.setupOpenCodePlugin,
}));

vi.mock(
  '../../../../src/util/agent/setup-plugin-clients',
  async importOriginal => ({
    ...(await importOriginal<
      typeof import('../../../../src/util/agent/setup-plugin-clients')
    >()),
    setupPluginClients: mocks.setupPluginClients,
    loadPluginInstaller: mocks.loadPluginInstaller,
  })
);

import setup from '../../../../src/commands/setup';

function pluginResult(
  status: PluginSetupResult['status'],
  message = `plugin:${status}`
): PluginSetupResult {
  return { status, message };
}

async function useRealSdkAdapter() {
  const actual = await vi.importActual<
    typeof import('../../../../src/util/agent/setup-plugin-clients')
  >('../../../../src/util/agent/setup-plugin-clients');
  mocks.setupPluginClients.mockImplementation(actual.setupPluginClients);
  const clients = [
    { id: 'cursor', name: 'Cursor' },
    { id: 'github-copilot-cli', name: 'GitHub Copilot CLI' },
  ];
  const sdk = {
    listSupportedClients: () => clients,
    listInstallableClients: vi.fn().mockResolvedValue(clients),
    install: vi
      .fn()
      .mockResolvedValue({ dryRun: false, warnings: [], clients: [] }),
  };
  mocks.loadPluginInstaller.mockResolvedValue(sdk);
  return sdk;
}

describe('setup', () => {
  beforeEach(() => {
    client.reset();
    mocks.setupPluginClients.mockReset().mockResolvedValue([]);
    mocks.loadPluginInstaller.mockReset().mockResolvedValue({
      listSupportedClients: () => [
        { id: 'codex', name: 'Codex' },
        { id: 'cursor', name: 'Cursor' },
        { id: 'vscode', name: 'Visual Studio Code' },
        { id: 'amp', name: 'Amp' },
        { id: 'antigravity', name: 'Antigravity' },
      ],
    });

    mocks.setupVercelPlugin.mockReset();
    mocks.setupCodexPlugin.mockReset();
    mocks.setupOpenCodePlugin.mockReset();
    mocks.setupCodingAgents.mockReset();
    mocks.setupVercelPlugin.mockResolvedValue(pluginResult('installed'));
    mocks.setupCodexPlugin.mockResolvedValue(pluginResult('not_detected'));
    mocks.setupOpenCodePlugin.mockResolvedValue(pluginResult('not_detected'));
    mocks.setupCodingAgents.mockResolvedValue({
      exitCode: 0,
      outcome: 'configured',
    });
  });

  describe('--help', () => {
    it('prints help, exits 2, and tracks telemetry', async () => {
      client.setArgv('setup', '--help');
      const exitCode = await setup(client);
      expect(exitCode).toBe(0);
      const out = client.stderr.getFullOutput();
      expect(out).toContain('plugin');
      expect(out).toContain('gateway');
      expect(out).toContain('skills');
      // Deprecated step flags stay accepted but leave the help.
      expect(out).not.toContain('--plugin');
      expect(out).not.toContain('--gateway');
      expect(out).toContain('--dry-run');
      expect(out).toContain('--agent');
      expect(out).toContain('Codex');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'flag:help', value: 'setup' },
      ]);
      expect(mocks.setupVercelPlugin).not.toHaveBeenCalled();
      expect(mocks.setupCodingAgents).not.toHaveBeenCalled();
    });
  });

  it('rejects unknown flags', async () => {
    client.setArgv('setup', '--bogus');
    const exitCode = await setup(client);
    expect(exitCode).toBe(2);
    expect(mocks.setupVercelPlugin).not.toHaveBeenCalled();
    expect(mocks.setupCodingAgents).not.toHaveBeenCalled();
  });

  it('reports invalid flags as JSON in non-interactive mode', async () => {
    client.setArgv('setup', '--bogus', '--non-interactive');
    expect(await setup(client)).toBe(2);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'error',
      reason: 'invalid_arguments',
    });
    expect(mocks.setupVercelPlugin).not.toHaveBeenCalled();
    expect(mocks.setupCodingAgents).not.toHaveBeenCalled();
  });

  it.each([
    false,
    true,
  ])('rejects positional arguments before any setup work (machine: %s)', async machine => {
    client.setArgv('setup', 'bogus', ...(machine ? ['--non-interactive'] : []));
    expect(await setup(client)).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      'Use vercel setup plugin, gateway, or skills'
    );
    expect(mocks.setupVercelPlugin).not.toHaveBeenCalled();
    expect(mocks.setupCodingAgents).not.toHaveBeenCalled();
    if (machine) {
      expect(JSON.parse(client.stdout.getFullOutput()).reason).toBe(
        'invalid_arguments'
      );
    }
  });

  it.each([
    'plugin',
    'gateway',
  ])('reports unexpected %s failures as JSON', async step => {
    const action =
      step === 'plugin' ? mocks.setupVercelPlugin : mocks.setupCodingAgents;
    action.mockRejectedValue(new Error('Setup dependency failed'));
    client.setArgv('setup', `--${step}`, '--yes', '--non-interactive');
    expect(await setup(client)).toBe(1);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      status: 'error',
      reason: 'setup_failed',
      message: 'Failed to complete setup.',
    });
    expect(client.stderr.getFullOutput()).not.toContain('Setup complete');
  });

  it('runs the plugin step then the gateway step and prints a receipt', async () => {
    client.setArgv('setup');
    const exitCode = await setup(client);
    expect(exitCode).toBe(0);

    expect(mocks.setupVercelPlugin).toHaveBeenCalledTimes(1);
    expect(mocks.setupVercelPlugin.mock.calls[0][1]).toMatchObject({
      yes: false,
      dryRun: false,
      canPrompt: true,
    });
    expect(mocks.setupCodingAgents).toHaveBeenCalledTimes(1);
    expect(mocks.setupCodingAgents.mock.calls[0][1]).toEqual([]);
    expect(mocks.setupVercelPlugin.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.setupCodingAgents.mock.invocationCallOrder[0]
    );

    const out = stripAnsi(client.stderr.getFullOutput());
    expect(out).toContain('  Vercel plugin\n');
    expect(out).toContain('plugin:installed\n');
    expect(out).toContain('  AI Gateway\n');
    expect(out).toMatch(/^✓ Setup complete$/m);
    expect(out).toContain('Vercel plugin   Installed for Claude Code');
    expect(out).toContain('AI Gateway      Completed (see above)');
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('passes --yes and --dry-run through to the gateway step', async () => {
    mocks.setupVercelPlugin.mockResolvedValue(pluginResult('dry_run'));
    mocks.setupCodingAgents.mockResolvedValue({
      exitCode: 0,
      outcome: 'dry_run',
    });
    client.setArgv('setup', '--yes', '--dry-run');
    const exitCode = await setup(client);
    expect(exitCode).toBe(0);

    expect(mocks.setupVercelPlugin.mock.calls[0][1]).toMatchObject({
      yes: true,
      dryRun: true,
    });
    expect(mocks.setupCodingAgents.mock.calls[0][1]).toEqual([
      '--yes',
      '--dry-run',
    ]);
    const out = stripAnsi(client.stderr.getFullOutput());
    expect(out).toMatch(/^✓ Dry run complete$/m);
    expect(out).toContain('Would install for Claude Code');
    expect(out).toContain('AI Gateway      Previewed (see above)');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'flag:dry-run', value: 'TRUE' },
      { key: 'flag:yes', value: 'TRUE' },
      { key: 'plugin_install:claude-code', value: 'dry_run' },
      { key: 'plugin_install:codex', value: 'not_detected' },
      { key: 'plugin_install:opencode', value: 'not_detected' },
    ]);
  });

  it('words a dry-run receipt as an update when the plugin is outdated', async () => {
    mocks.setupVercelPlugin.mockResolvedValue({
      ...pluginResult('dry_run'),
      action: 'update',
    });
    client.setArgv('setup', '--plugin', '--dry-run');
    await setup(client);
    const out = stripAnsi(client.stderr.getFullOutput());
    expect(out).toContain('Would update for Claude Code');
    expect(out).not.toContain('Would install');
  });

  it('--plugin only runs the plugin step', async () => {
    client.setArgv('setup', '--plugin');
    const exitCode = await setup(client);
    expect(exitCode).toBe(0);
    expect(mocks.setupVercelPlugin).toHaveBeenCalledTimes(1);
    expect(mocks.setupCodingAgents).not.toHaveBeenCalled();
    const out = stripAnsi(client.stderr.getFullOutput());
    expect(out).not.toContain('AI Gateway');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'flag:plugin', value: 'TRUE' },
      { key: 'plugin_install:claude-code', value: 'installed' },
      { key: 'plugin_install:codex', value: 'not_detected' },
      { key: 'plugin_install:opencode', value: 'not_detected' },
    ]);
  });

  it('--gateway only runs the gateway step', async () => {
    client.setArgv('setup', '--gateway');
    const exitCode = await setup(client);
    expect(exitCode).toBe(0);
    expect(mocks.setupVercelPlugin).not.toHaveBeenCalled();
    expect(mocks.setupCodingAgents).toHaveBeenCalledTimes(1);
    const out = stripAnsi(client.stderr.getFullOutput());
    expect(out).not.toContain('Vercel plugin');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'flag:gateway', value: 'TRUE' },
    ]);
  });

  it('`setup plugin` only runs the plugin step', async () => {
    client.setArgv('setup', 'plugin');
    expect(await setup(client)).toBe(0);
    expect(mocks.setupVercelPlugin).toHaveBeenCalledTimes(1);
    expect(mocks.setupCodingAgents).not.toHaveBeenCalled();
    const out = stripAnsi(client.stderr.getFullOutput());
    expect(out).not.toContain('AI Gateway');
    expect(out).not.toContain('deprecated');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:plugin', value: 'plugin' },
      { key: 'plugin_install:claude-code', value: 'installed' },
      { key: 'plugin_install:codex', value: 'not_detected' },
      { key: 'plugin_install:opencode', value: 'not_detected' },
    ]);
  });

  it('`setup gateway` only runs the gateway step', async () => {
    client.setArgv('setup', 'gateway', '--agent', 'claude-code');
    expect(await setup(client)).toBe(0);
    expect(mocks.setupVercelPlugin).not.toHaveBeenCalled();
    expect(mocks.setupCodingAgents).toHaveBeenCalledTimes(1);
    expect(stripAnsi(client.stderr.getFullOutput())).not.toContain(
      'Vercel plugin'
    );
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:gateway', value: 'gateway' },
      { key: 'option:agent', value: 'claude-code' },
    ]);
  });

  it.each([
    ['--plugin', 'plugin'],
    ['--gateway', 'gateway'],
  ])('warns that %s is deprecated', async (flag, step) => {
    client.setArgv('setup', flag);
    expect(await setup(client)).toBe(0);
    expect(stripAnsi(client.stderr.getFullOutput())).toContain(
      `\`vercel setup ${flag}\` is deprecated. Use \`vercel setup ${step}\`.`
    );
  });

  it('forwards the AI Gateway options from `setup gateway`', async () => {
    client.setArgv(
      'setup',
      'gateway',
      '--all',
      '--key',
      'secret-key',
      '--reconfigure',
      '--no-session-migration'
    );
    expect(await setup(client)).toBe(0);
    expect(mocks.setupCodingAgents.mock.calls[0][1]).toEqual([
      '--all',
      '--key',
      'secret-key',
      '--reconfigure',
      '--no-session-migration',
    ]);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:gateway', value: 'gateway' },
      { key: 'flag:all', value: 'TRUE' },
      { key: 'option:key', value: '[REDACTED]' },
      { key: 'flag:reconfigure', value: 'TRUE' },
      { key: 'flag:no-session-migration', value: 'TRUE' },
    ]);
  });

  it('keeps the AI Gateway options off bare `setup`', async () => {
    client.setArgv('setup', '--reconfigure');
    expect(await setup(client)).toBe(2);
    expect(mocks.setupCodingAgents).not.toHaveBeenCalled();
  });

  it('prints help for a step subcommand without running it', async () => {
    client.setArgv('setup', 'gateway', '--help');
    expect(await setup(client)).toBe(0);
    expect(client.stderr.getFullOutput()).toContain('vercel setup gateway');
    expect(mocks.setupCodingAgents).not.toHaveBeenCalled();
  });

  it('rejects the deprecated step flags on a step subcommand', async () => {
    client.setArgv('setup', 'plugin', '--gateway');
    expect(await setup(client)).toBe(2);
    expect(mocks.setupVercelPlugin).not.toHaveBeenCalled();
    expect(mocks.setupCodingAgents).not.toHaveBeenCalled();
  });

  it('--plugin --gateway runs both steps', async () => {
    client.setArgv('setup', '--plugin', '--gateway');
    await setup(client);
    expect(mocks.setupVercelPlugin).toHaveBeenCalledTimes(1);
    expect(mocks.setupCodingAgents).toHaveBeenCalledTimes(1);
  });

  it('keeps going after a skipped plugin step and reports it in the receipt', async () => {
    mocks.setupVercelPlugin.mockResolvedValue(pluginResult('not_detected'));
    client.setArgv('setup');
    const exitCode = await setup(client);
    expect(exitCode).toBe(0);
    expect(mocks.setupCodingAgents).toHaveBeenCalledTimes(1);
    const out = stripAnsi(client.stderr.getFullOutput());
    expect(out).toContain('Skipped (Claude Code not detected)');
    expect(out).toMatch(/^✓ Setup complete$/m);
  });

  it('exits 1 when the gateway step fails', async () => {
    mocks.setupCodingAgents.mockResolvedValue({
      exitCode: 1,
      outcome: 'failed',
    });
    client.setArgv('setup');
    const exitCode = await setup(client);
    expect(exitCode).toBe(1);
    const out = stripAnsi(client.stderr.getFullOutput());
    expect(out).toMatch(/^✗ Setup incomplete$/m);
    expect(out).toContain('AI Gateway      Failed');
    expect(out).not.toContain('Setup complete');
  });

  it('exits 1 when the plugin step fails', async () => {
    mocks.setupVercelPlugin.mockResolvedValue(pluginResult('failed'));
    client.setArgv('setup');
    const exitCode = await setup(client);
    expect(exitCode).toBe(1);
    // The gateway step still runs so one failure doesn't block the other.
    expect(mocks.setupCodingAgents).toHaveBeenCalledTimes(1);
    const out = stripAnsi(client.stderr.getFullOutput());
    expect(out).toContain('Vercel plugin   Failed');
  });

  it('does not prompt when stdin is not a TTY', async () => {
    client.stdin.isTTY = false;
    client.setArgv('setup');
    await setup(client);
    expect(mocks.setupVercelPlugin.mock.calls[0][1]).toMatchObject({
      canPrompt: false,
    });
  });

  it('reports missing confirmation as one actionable JSON result before gateway setup', async () => {
    mocks.setupVercelPlugin.mockResolvedValue(
      pluginResult('confirmation_required')
    );
    client.setArgv(
      'setup',
      '--non-interactive',
      '--scope',
      'my-team',
      '--token',
      'secret'
    );
    const exitCode = await setup(client);
    expect(exitCode).toBe(1);
    expect(mocks.setupVercelPlugin.mock.calls[0][1]).toMatchObject({
      canPrompt: false,
    });
    expect(mocks.setupCodingAgents).not.toHaveBeenCalled();
    const out = JSON.parse(client.stdout.getFullOutput());
    expect(out).toMatchObject({
      status: 'action_required',
      reason: 'confirmation_required',
      next: [{ command: expect.stringContaining('setup --yes') }],
    });
    expect(out.next[0].command).toContain('--scope my-team');
    expect(out.next[0].command).toContain('--non-interactive');
    expect(client.stdout.getFullOutput()).not.toContain('secret');
    expect(client.stderr.getFullOutput()).toContain('Setup incomplete');
    expect(client.stderr.getFullOutput()).not.toContain('Setup complete');
  });

  it('requires confirmation in non-TTY plugin-only setup', async () => {
    mocks.setupVercelPlugin.mockResolvedValue(
      pluginResult('confirmation_required')
    );
    client.stdin.isTTY = false;
    client.setArgv('setup', '--plugin');
    expect(await setup(client)).toBe(1);
    expect(client.stderr.getFullOutput()).toContain('Confirmation required');
    expect(client.stderr.getFullOutput()).not.toContain('Setup complete');
  });

  it('keeps a plugin-only confirmation retry limited to the plugin', async () => {
    mocks.setupVercelPlugin.mockResolvedValue(
      pluginResult('confirmation_required')
    );
    client.setArgv('setup', '--plugin', '--non-interactive');
    expect(await setup(client)).toBe(1);
    const out = JSON.parse(client.stdout.getFullOutput());
    expect(out.next[0].command).toContain('setup plugin --yes');
  });

  it.each([
    ['installed', 'ok', 0],
    ['up_to_date', 'ok', 0],
    ['dry_run', 'ok', 0],
    ['failed', 'error', 1],
  ] as const)('emits JSON for plugin-only %s results', async (status, expectedStatus, exitCode) => {
    mocks.setupVercelPlugin.mockResolvedValue(pluginResult(status));
    client.setArgv('setup', '--plugin', '--non-interactive', '--yes');
    expect(await setup(client)).toBe(exitCode);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: expectedStatus,
      reason: `plugin_${status}`,
      message: `plugin:${status}`,
    });
    expect(mocks.setupCodingAgents).not.toHaveBeenCalled();
  });

  it('stops after a plugin failure without emitting a successful gateway payload', async () => {
    mocks.setupVercelPlugin.mockResolvedValue(pluginResult('failed'));
    client.setArgv('setup', '--yes', '--non-interactive');
    expect(await setup(client)).toBe(1);
    expect(JSON.parse(client.stdout.getFullOutput()).status).toBe('error');
    expect(mocks.setupCodingAgents).not.toHaveBeenCalled();
  });

  it('leaves gateway JSON as the only machine result when both steps succeed', async () => {
    const payload = { status: 'ok', reason: 'coding_agents_configured' };
    mocks.setupCodingAgents.mockImplementation(async () => {
      client.stdout.write(JSON.stringify(payload));
      return { exitCode: 0, outcome: 'configured' };
    });
    client.setArgv('setup', '--yes', '--non-interactive');
    expect(await setup(client)).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual(payload);
  });

  it.each([
    ['canceled', 'Canceled (no changes applied)'],
    ['skipped', 'Skipped (see above)'],
    ['agent_prompt', 'Prompt generated (apply it with your agent)'],
  ])('does not claim completion for a %s gateway outcome', async (outcome, summary) => {
    mocks.setupCodingAgents.mockResolvedValue({ exitCode: 0, outcome });
    client.setArgv('setup', '--gateway');
    expect(await setup(client)).toBe(0);
    const out = client.stderr.getFullOutput();
    expect(out).toContain('Setup incomplete');
    expect(out).toContain(summary);
    expect(out).not.toContain('Setup complete');
    expect(out).not.toContain('✓');
  });

  it('sets up both detected plugin targets and reports each result in one JSON object', async () => {
    mocks.setupCodexPlugin.mockResolvedValue(
      pluginResult('installed', 'Installed for Codex')
    );
    client.setArgv('setup', '--plugin', '--yes', '--non-interactive');
    expect(await setup(client)).toBe(0);
    expect(mocks.setupVercelPlugin).toHaveBeenCalledTimes(1);
    expect(mocks.setupCodexPlugin).toHaveBeenCalledTimes(1);
    const out = JSON.parse(client.stdout.getFullOutput());
    expect(out.status).toBe('ok');
    expect(out.plugins).toEqual([
      expect.objectContaining({ agent: 'claude-code', status: 'installed' }),
      expect.objectContaining({ agent: 'codex', status: 'installed' }),
      expect.objectContaining({ agent: 'opencode', status: 'not_detected' }),
    ]);
    expect(client.stderr.getFullOutput()).toContain(
      'Installed for Claude Code; Installed for Codex'
    );
  });

  it('can install only the Codex plugin', async () => {
    mocks.setupCodexPlugin.mockResolvedValue(
      pluginResult('installed', 'Installed for Codex')
    );
    client.setArgv('setup', '--plugin', '--agent', 'codex', '--yes');
    expect(await setup(client)).toBe(0);
    expect(mocks.setupVercelPlugin).not.toHaveBeenCalled();
    expect(mocks.loadPluginInstaller).not.toHaveBeenCalled();
    expect(mocks.setupPluginClients).not.toHaveBeenCalled();
    expect(mocks.setupCodingAgents).not.toHaveBeenCalled();
    expect(mocks.setupCodexPlugin.mock.calls[0][1]).toMatchObject({
      yes: true,
    });
    expect(client.stderr.getFullOutput()).toContain('Installed for Codex');
    expect(client.stderr.getFullOutput()).not.toContain('Claude Code');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'option:agent', value: 'codex' },
      { key: 'flag:plugin', value: 'TRUE' },
      { key: 'flag:yes', value: 'TRUE' },
      { key: 'plugin_install:codex', value: 'installed' },
    ]);
  });

  it('can install only the OpenCode plugin', async () => {
    mocks.setupOpenCodePlugin.mockResolvedValue(
      pluginResult('installed', 'Installed for OpenCode')
    );
    client.setArgv('setup', '--plugin', '--agent', 'opencode', '--yes');
    expect(await setup(client)).toBe(0);
    expect(mocks.setupVercelPlugin).not.toHaveBeenCalled();
    expect(mocks.setupCodexPlugin).not.toHaveBeenCalled();
    expect(mocks.setupCodingAgents).not.toHaveBeenCalled();
    expect(mocks.setupOpenCodePlugin.mock.calls[0][1]).toMatchObject({
      yes: true,
    });
    expect(client.stderr.getFullOutput()).toContain('Installed for OpenCode');
  });

  it.each([
    [
      'unsupported',
      'Skipped (OpenCode needs an upgrade)',
      /^ {2}Setup incomplete$/m,
    ],
    ['disabled', 'Disabled in OpenCode config', /^ {2}Setup incomplete$/m],
  ] as const)('shows an OpenCode %s result next to an installed Claude plugin', async (status, summary, heading) => {
    mocks.setupOpenCodePlugin.mockResolvedValue(pluginResult(status));
    client.setArgv('setup', '--plugin');
    expect(await setup(client)).toBe(0);
    const out = stripAnsi(client.stderr.getFullOutput());
    expect(out).toContain(`plugin:${status}\n`);
    expect(out).toContain(`Installed for Claude Code; ${summary}`);
    expect(out).toMatch(heading);
  });

  it('keeps a Codex confirmation retry limited to the requested agent and step', async () => {
    mocks.setupCodexPlugin.mockResolvedValue(
      pluginResult('confirmation_required')
    );
    client.setArgv(
      'setup',
      '--plugin',
      '--agent',
      'codex',
      '--non-interactive',
      '--scope',
      'my-team',
      '--token',
      'secret'
    );
    expect(await setup(client)).toBe(1);
    const out = JSON.parse(client.stdout.getFullOutput());
    expect(out.status).toBe('action_required');
    expect(out.next[0].command).toContain('setup plugin --agent codex --yes');
    expect(out.next[0].command).toContain('--scope my-team');
    expect(out.next[0].command).not.toContain('secret');
    expect(mocks.setupCodingAgents).not.toHaveBeenCalled();
  });

  it.each([
    'failed',
    'confirmation_required',
  ] as const)('does not hide a Codex %s behind a current Claude plugin', async status => {
    mocks.setupVercelPlugin.mockResolvedValue(pluginResult('up_to_date'));
    mocks.setupCodexPlugin.mockResolvedValue(pluginResult(status));
    client.setArgv('setup', '--non-interactive');
    expect(await setup(client)).toBe(1);
    const out = JSON.parse(client.stdout.getFullOutput());
    expect(out.status).toBe(status === 'failed' ? 'error' : 'action_required');
    expect(out.plugins).toContainEqual(
      expect.objectContaining({ agent: 'codex', status })
    );
    expect(mocks.setupCodingAgents).not.toHaveBeenCalled();
    expect(client.stderr.getFullOutput()).not.toContain('Setup complete');
  });

  it('marks setup incomplete when the Codex plugin is declined', async () => {
    mocks.setupCodexPlugin.mockResolvedValue(pluginResult('declined'));
    client.setArgv('setup', '--plugin');
    expect(await setup(client)).toBe(0);
    expect(client.stderr.getFullOutput()).toContain('Skipped for Codex');
    expect(client.stderr.getFullOutput()).toContain('Setup incomplete');
    expect(client.stderr.getFullOutput()).not.toContain('Setup complete');
  });

  it('forwards the normalized, deduplicated agent selection to both steps', async () => {
    client.setArgv(
      'setup',
      '--agent',
      'CODEX',
      '--agent',
      'codex',
      '--yes',
      '--dry-run'
    );
    expect(await setup(client)).toBe(0);
    expect(mocks.setupVercelPlugin).not.toHaveBeenCalled();
    expect(mocks.setupCodexPlugin).toHaveBeenCalledTimes(1);
    expect(mocks.setupCodingAgents.mock.calls[0][1]).toEqual([
      '--yes',
      '--dry-run',
      '--agent',
      'codex',
    ]);
  });

  it('runs only plugin setup for a plugin-only agent in combined setup', async () => {
    mocks.setupPluginClients.mockResolvedValue([
      {
        ...pluginResult('installed'),
        agent: 'vscode',
        name: 'Visual Studio Code',
      },
    ]);
    client.setArgv('setup', '--agent', 'vscode', '--yes', '--non-interactive');
    expect(await setup(client)).toBe(0);
    expect(mocks.setupPluginClients).toHaveBeenCalledOnce();
    expect(mocks.setupVercelPlugin).not.toHaveBeenCalled();
    expect(mocks.setupCodingAgents).not.toHaveBeenCalled();
    expect(JSON.parse(client.stdout.getFullOutput()).plugins).toEqual([
      expect.objectContaining({ agent: 'vscode', status: 'installed' }),
    ]);
  });

  it('passes only gateway-supported selections to combined gateway setup', async () => {
    client.setArgv(
      'setup',
      '--agent',
      'vscode',
      '--agent',
      'claude-code',
      '--yes'
    );
    expect(await setup(client)).toBe(0);
    expect(mocks.setupVercelPlugin).toHaveBeenCalledOnce();
    expect(mocks.setupPluginClients).toHaveBeenCalledWith(
      client,
      expect.objectContaining({ agents: ['vscode', 'claude-code'] }),
      expect.anything(),
      expect.anything()
    );
    expect(mocks.setupCodingAgents).toHaveBeenCalledWith(client, [
      '--yes',
      '--agent',
      'claude-code',
    ]);
  });

  it('allows a Gateway-only agent without attempting a plugin install for it', async () => {
    client.setArgv('setup', '--agent', 'zcode', '--yes');
    expect(await setup(client)).toBe(0);
    expect(mocks.setupVercelPlugin).not.toHaveBeenCalled();
    expect(mocks.setupCodexPlugin).not.toHaveBeenCalled();
    expect(mocks.loadPluginInstaller).toHaveBeenCalledOnce();
    expect(mocks.setupCodingAgents.mock.calls[0][1]).toEqual([
      '--yes',
      '--agent',
      'zcode',
    ]);
  });

  it('loads the automatic SDK installer after native setup and retains their receipts on failure', async () => {
    mocks.loadPluginInstaller.mockImplementation(async () => {
      expect(mocks.setupVercelPlugin).toHaveBeenCalledOnce();
      expect(mocks.setupCodexPlugin).toHaveBeenCalledOnce();
      expect(mocks.setupOpenCodePlugin).toHaveBeenCalledOnce();
      throw new Error('SDK\u202e unavailable');
    });
    client.setArgv('setup', '--yes', '--non-interactive');
    expect(await setup(client)).toBe(1);
    const receipt = JSON.parse(client.stdout.getFullOutput());
    expect(receipt.plugins).toContainEqual(
      expect.objectContaining({ agent: 'claude-code', status: 'installed' })
    );
    expect(receipt.plugins).toContainEqual(
      expect.objectContaining({
        agent: 'plugin-sdk',
        status: 'failed',
        error: { message: 'SDK unavailable', details: [] },
      })
    );
    expect(client.telemetryEventStore.readonlyEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'plugin_install:claude-code',
          value: 'installed',
        }),
      ])
    );
  });

  it('continues human gateway setup after an automatic SDK load failure', async () => {
    mocks.loadPluginInstaller.mockRejectedValue(new Error('SDK unavailable'));
    client.setArgv('setup', '--yes');
    expect(await setup(client)).toBe(1);
    expect(mocks.setupVercelPlugin).toHaveBeenCalledOnce();
    expect(mocks.setupCodingAgents).toHaveBeenCalledOnce();
    expect(client.stderr.getFullOutput()).toContain('SDK unavailable');
    expect(client.stderr.getFullOutput()).toContain('plugin:installed');
  });

  it.each([
    ['setup'],
    ['setup', 'plugin'],
  ])('omits unverified agent values from telemetry when the SDK cannot load: %s', async (...command) => {
    mocks.loadPluginInstaller.mockRejectedValue(new Error('SDK unavailable'));
    const unknownAgent = 'PERSON@EXAMPLE.TEST';
    client.setArgv(
      ...command,
      '--agent',
      unknownAgent,
      '--yes',
      '--non-interactive'
    );
    expect(await setup(client)).toBe(1);
    const events = client.telemetryEventStore.readonlyEvents;
    expect(events.filter(event => event.key === 'option:agent')).toEqual([]);
    expect(JSON.stringify(events).toLowerCase()).not.toContain(
      unknownAgent.toLowerCase()
    );
  });

  it('retains only verified native and gateway agent telemetry when SDK loading fails', async () => {
    mocks.loadPluginInstaller.mockRejectedValue(new Error('SDK unavailable'));
    client.setArgv(
      'setup',
      'plugin',
      '--agent',
      'CLAUDE-CODE',
      '--agent',
      'GROK',
      '--agent',
      'vscode',
      '--agent',
      'accidental-credential',
      '--yes',
      '--non-interactive'
    );
    expect(await setup(client)).toBe(1);
    expect(
      client.telemetryEventStore.readonlyEvents
        .filter(event => event.key === 'option:agent')
        .map(event => event.value)
    ).toEqual(['claude-code', 'grok']);
  });

  it('retains native results when the SDK cannot load for a mixed explicit selection', async () => {
    mocks.loadPluginInstaller.mockRejectedValue(new Error('SDK unavailable'));
    client.setArgv(
      'setup',
      'plugin',
      '--agent',
      'claude-code',
      '--agent',
      'copilot',
      '--yes',
      '--non-interactive'
    );
    expect(await setup(client)).toBe(1);
    expect(JSON.parse(client.stdout.getFullOutput()).plugins).toEqual([
      expect.objectContaining({ agent: 'claude-code', status: 'installed' }),
      expect.objectContaining({
        agent: 'plugin-sdk',
        status: 'failed',
        error: { message: 'SDK unavailable', details: [] },
      }),
    ]);
  });

  it.each([
    ['setup', '--agent', 'unknown'],
    ['setup', '--plugin', '--agent', 'zcode'],
    ['setup', 'gateway', '--agent', 'vscode'],
  ])('rejects invalid target selection before any mutation: %s %s %s', async (...args) => {
    client.setArgv(...args, '--non-interactive');
    expect(await setup(client)).toBe(2);
    expect(JSON.parse(client.stdout.getFullOutput()).reason).toBe(
      'invalid_arguments'
    );
    expect(mocks.setupVercelPlugin).not.toHaveBeenCalled();
    expect(mocks.setupCodexPlugin).not.toHaveBeenCalled();
    expect(mocks.setupCodingAgents).not.toHaveBeenCalled();
  });
  it('routes Visual Studio Code plugin setup through the installer without native or gateway work', async () => {
    mocks.setupPluginClients.mockResolvedValue([
      {
        agent: 'vscode',
        name: 'Visual Studio Code',
        status: 'installed',
        message: 'Configured for Visual Studio Code',
      },
    ]);
    client.setArgv(
      'setup',
      'plugin',
      '--agent',
      'vscode',
      '--yes',
      '--non-interactive'
    );
    expect(await setup(client)).toBe(0);
    expect(mocks.setupPluginClients).toHaveBeenCalledWith(
      client,
      expect.objectContaining({ agents: ['vscode'], yes: true }),
      expect.anything(),
      expect.arrayContaining([expect.objectContaining({ client: 'vscode' })])
    );
    expect(mocks.setupVercelPlugin).not.toHaveBeenCalled();
    expect(mocks.setupCodingAgents).not.toHaveBeenCalled();
    expect(JSON.parse(client.stdout.getFullOutput()).plugins).toEqual([
      expect.objectContaining({ agent: 'vscode', status: 'installed' }),
    ]);
  });
  it('does not hide a failed installer target behind a successful native install', async () => {
    mocks.setupPluginClients.mockResolvedValue([
      {
        agent: 'vscode',
        name: 'Visual Studio Code',
        status: 'failed',
        message: 'Visual Studio Code setup failed.',
      },
    ]);
    client.setArgv(
      'setup',
      'plugin',
      '--agent',
      'claude-code',
      '--agent',
      'vscode',
      '--yes'
    );
    expect(await setup(client)).toBe(1);
    expect(client.stderr.getFullOutput()).toContain('Setup incomplete');
    expect(client.stderr.getFullOutput()).not.toContain('Setup complete');
  });

  it('accepts additional plugin clients from the module catalog', async () => {
    mocks.setupPluginClients.mockResolvedValue([
      {
        agent: 'antigravity',
        name: 'Antigravity',
        status: 'dry_run',
        message: 'Would configure Antigravity',
      },
    ]);
    client.setArgv(
      'setup',
      'plugin',
      '--agent',
      'antigravity',
      '--dry-run',
      '--non-interactive'
    );
    expect(await setup(client)).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput()).plugins[0].agent).toBe(
      'antigravity'
    );
    expect(client.telemetryEventStore.readonlyEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'option:agent', value: 'antigravity' }),
      ])
    );
    expect(mocks.setupCodingAgents).not.toHaveBeenCalled();
  });

  it.each(['vscode'])('supports %s through the SDK on Node 20', async agent => {
    const descriptor = Object.getOwnPropertyDescriptor(
      process.versions,
      'node'
    )!;
    Object.defineProperty(process.versions, 'node', {
      value: '20.19.0',
      configurable: true,
    });
    try {
      client.setArgv('setup', 'plugin', '--agent', agent, '--non-interactive');
      expect(await setup(client)).toBe(0);
      expect(mocks.loadPluginInstaller).toHaveBeenCalledOnce();
      expect(mocks.setupPluginClients).toHaveBeenCalledOnce();
      expect(mocks.setupVercelPlugin).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(process.versions, 'node', descriptor);
    }
  });
  it('runs native and SDK automatic plugin setup on Node 20', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(
      process.versions,
      'node'
    )!;
    Object.defineProperty(process.versions, 'node', {
      value: '20.19.0',
      configurable: true,
    });
    try {
      client.setArgv('setup', 'plugin', '--yes');
      expect(await setup(client)).toBe(0);
      expect(mocks.loadPluginInstaller).toHaveBeenCalledOnce();
      expect(mocks.setupVercelPlugin).toHaveBeenCalledOnce();
    } finally {
      Object.defineProperty(process.versions, 'node', descriptor);
    }
  });

  it('does not prompt or apply plugin changes in non-interactive mode', async () => {
    mocks.setupPluginClients.mockResolvedValue([
      {
        agent: 'vscode',
        name: 'Visual Studio Code',
        status: 'confirmation_required',
        message: 'Re-run with --yes.',
      },
    ]);
    client.setArgv('setup', 'plugin', '--agent', 'vscode', '--non-interactive');
    expect(await setup(client)).toBe(1);
    const receipt = JSON.parse(client.stdout.getFullOutput());
    expect(receipt.status).toBe('action_required');
    expect(receipt.next[0].command).toContain(
      'setup plugin --agent vscode --yes'
    );
  });
  it('shows the current native check before waiting for the agent', async () => {
    mocks.setupVercelPlugin.mockImplementation(async () => {
      expect(client.stderr.getFullOutput()).toContain(
        'Checking Claude Code plugin...'
      );
      return pluginResult('dry_run');
    });
    client.setArgv('setup', 'plugin', '--agent', 'claude-code', '--dry-run');
    expect(await setup(client)).toBe(0);
  });
  it('runs the Claude help example through the native installer', async () => {
    client.setArgv('setup', 'plugin', '--help');
    await setup(client);
    const help = stripAnsi(
      client.stdout.getFullOutput() + client.stderr.getFullOutput()
    );
    expect(help).toContain('setup plugin --agent claude-code');
    expect(help).not.toContain('setup plugin --agent cursor');
    client.reset();
    client.setArgv('setup', 'plugin', '--agent', 'claude-code', '--dry-run');
    expect(await setup(client)).toBe(0);
    expect(mocks.setupVercelPlugin).toHaveBeenCalledOnce();
    expect(mocks.setupCodexPlugin).not.toHaveBeenCalled();
    expect(mocks.loadPluginInstaller).not.toHaveBeenCalled();
  });

  it('calls native setup once without a preliminary dry run', async () => {
    client.setArgv('setup', 'plugin', '--agent', 'claude-code');
    expect(await setup(client)).toBe(0);
    expect(mocks.setupVercelPlugin).toHaveBeenCalledOnce();
    expect(mocks.setupVercelPlugin.mock.calls[0][1]).toMatchObject({
      dryRun: false,
    });
    expect(mocks.loadPluginInstaller).not.toHaveBeenCalled();
  });
  it('uses the existing human receipt layout for an SDK-backed agent', async () => {
    mocks.setupPluginClients.mockResolvedValue([
      {
        ...pluginResult(
          'installed',
          'Configured the Vercel plugin for Visual Studio Code.'
        ),
        agent: 'vscode',
        name: 'Visual Studio Code',
      },
    ]);
    client.setArgv('setup', 'plugin', '--agent', 'vscode', '--yes');
    expect(await setup(client)).toBe(0);
    const out = stripAnsi(client.stderr.getFullOutput());
    expect(out).toContain('  Vercel plugin\n');
    expect(out).toContain('Vercel plugin   Installed for Visual Studio Code');
    expect(out).not.toContain('Vercel plugin:');
    expect(out).not.toContain('proposed changes');
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('keeps Codex native in a mixed selection and excludes it from SDK targets', async () => {
    mocks.setupCodexPlugin.mockResolvedValue(pluginResult('installed'));
    mocks.setupPluginClients.mockResolvedValue([
      {
        ...pluginResult('installed'),
        agent: 'vscode',
        name: 'Visual Studio Code',
      },
    ]);
    client.setArgv(
      'setup',
      'plugin',
      '--agent',
      'codex',
      '--agent',
      'vscode',
      '--yes',
      '--non-interactive'
    );
    expect(await setup(client)).toBe(0);
    expect(mocks.setupCodexPlugin).toHaveBeenCalledOnce();
    const targets = mocks.setupPluginClients.mock.calls[0][3];
    expect(targets).toContainEqual({
      agent: 'vscode',
      client: 'vscode',
      name: 'Visual Studio Code',
    });
    expect(targets).not.toContainEqual(
      expect.objectContaining({ client: 'codex' })
    );
    expect(
      JSON.parse(client.stdout.getFullOutput()).plugins.map(
        (p: { agent: string }) => p.agent
      )
    ).toEqual(['codex', 'vscode']);
  });
  it('rejects explicit Cursor plugin setup before installation', async () => {
    const sdk = await useRealSdkAdapter();
    client.setArgv(
      'setup',
      'plugin',
      '--agent',
      'cursor',
      '--yes',
      '--non-interactive'
    );
    expect(await setup(client)).toBe(2);
    expect(sdk.install).not.toHaveBeenCalled();
    expect(JSON.parse(client.stdout.getFullOutput()).reason).toBe(
      'invalid_arguments'
    );
  });

  it('excludes detected Cursor from an automatic SDK install after native Claude setup', async () => {
    const sdk = await useRealSdkAdapter();
    sdk.install.mockResolvedValue({
      dryRun: false,
      warnings: [],
      clients: [
        {
          clientId: 'github-copilot-cli',
          status: 'succeeded',
          changes: [],
          warnings: [],
          configuresLocalMcpServers: false,
        },
      ],
    });
    client.setArgv('setup', 'plugin', '--yes', '--non-interactive');
    expect(await setup(client)).toBe(0);
    expect(sdk.install).toHaveBeenCalledExactlyOnceWith({
      clients: ['github-copilot-cli'],
      dryRun: false,
    });
    expect(
      JSON.parse(client.stdout.getFullOutput()).plugins
    ).not.toContainEqual(expect.objectContaining({ agent: 'cursor' }));
  });

  it.each([
    'detection',
    'installation',
  ] as const)('retains native receipts and telemetry when SDK %s rejects', async phase => {
    const failedAgent = phase === 'detection' ? 'plugin-sdk' : 'copilot';
    const sdk = await useRealSdkAdapter();
    if (phase === 'detection')
      sdk.listInstallableClients.mockRejectedValue(
        new Error('SDK unavailable')
      );
    else sdk.install.mockRejectedValue(new Error('SDK unavailable'));
    mocks.setupVercelPlugin.mockResolvedValue(pluginResult('installed'));
    mocks.setupCodexPlugin.mockResolvedValue(pluginResult('up_to_date'));
    mocks.setupOpenCodePlugin.mockResolvedValue(pluginResult('installed'));
    client.setArgv('setup', 'plugin', '--yes', '--non-interactive');
    expect(await setup(client)).toBe(1);
    const receipt = JSON.parse(client.stdout.getFullOutput());
    for (const agent of ['claude-code', 'codex', 'opencode'])
      expect(receipt.plugins).toContainEqual(
        expect.objectContaining({
          agent,
          status: agent === 'codex' ? 'up_to_date' : 'installed',
        })
      );
    expect(receipt.plugins).toContainEqual(
      expect.objectContaining({
        agent: failedAgent,
        status: 'failed',
        error: { message: 'SDK unavailable', details: [] },
      })
    );
    expect(client.telemetryEventStore.readonlyEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'plugin_install:claude-code',
          value: 'installed',
        }),
        expect.objectContaining({
          key: `plugin_install:${failedAgent}`,
          value: 'failed',
        }),
      ])
    );
  });

  it('keeps bad-agent errors on the human fatal gutter', async () => {
    client.setArgv('setup', 'plugin', '--agent', 'invalid-agent');
    expect(await setup(client)).toBe(2);
    const out = stripAnsi(client.stderr.getFullOutput());
    expect(out).toMatch(/^[✗x] Plugin setup supports --agent/m);
    expect(out).not.toContain('Error:');
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('returns 130 when the SDK consent prompt is canceled', async () => {
    const sdk = await useRealSdkAdapter();
    const confirm = vi
      .spyOn(client.input, 'confirm')
      .mockRejectedValue(new PromptCanceledError());
    try {
      client.setArgv('setup', 'plugin', '--agent', 'copilot');
      expect(await setup(client)).toBe(130);
      expect(sdk.install).not.toHaveBeenCalled();
      expect(client.stdout.getFullOutput()).toBe('');
    } finally {
      confirm.mockRestore();
    }
  });

  it('prints and records completed native installs before SDK consent is canceled', async () => {
    const sdk = await useRealSdkAdapter();
    const confirm = vi
      .spyOn(client.input, 'confirm')
      .mockImplementation(async () => {
        expect(client.stderr.getFullOutput()).toContain('plugin:installed');
        expect(client.telemetryEventStore.readonlyEvents).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              key: 'plugin_install:claude-code',
              value: 'installed',
            }),
          ])
        );
        throw new PromptCanceledError();
      });
    try {
      client.setArgv(
        'setup',
        'plugin',
        '--agent',
        'claude-code',
        '--agent',
        'copilot'
      );
      expect(await setup(client)).toBe(130);
      expect(sdk.install).not.toHaveBeenCalled();
      const output = client.stderr.getFullOutput();
      expect(output.match(/plugin:installed/g)).toHaveLength(1);
      expect(output.indexOf('plugin:installed')).toBeLessThan(
        output.indexOf('Canceled.')
      );
    } finally {
      confirm.mockRestore();
    }
  });
});
