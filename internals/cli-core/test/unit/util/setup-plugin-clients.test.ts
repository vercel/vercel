import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginVercelCLIInstallResult } from 'plugins/vercel-cli';
import { client } from '../../mocks/client';
import output from '../../../src/output-manager';
import {
  setupPluginClients,
  getPluginTargets,
  loadPluginInstaller,
} from '../../../src/util/agent/setup-plugin-clients';
const mocks = vi.hoisted(() => ({
  factory: vi.fn(),
  install: vi.fn(),
  detect: vi.fn(),
}));
vi.mock('plugins/vercel-cli', () => ({
  createPluginVercelCLISdk: mocks.factory,
}));
const sdk = {
  listSupportedClients: () => [
    { id: 'cursor', name: 'Cursor' },
    { id: 'vscode', name: 'Visual Studio Code' },
    { id: 'github-copilot-cli', name: 'GitHub Copilot CLI' },
    { id: 'claude-code', name: 'Claude Code' },
    { id: 'codex', name: 'Codex' },
  ],
  listInstallableClients: mocks.detect,
  install: mocks.install,
};
const result: PluginVercelCLIInstallResult = {
  dryRun: false,
  warnings: ['Cleanup warning'],
  clients: [
    {
      clientId: 'vscode',
      status: 'succeeded',
      changes: [
        {
          kind: 'mcp-server',
          name: 'vercel',
          action: 'add',
          paths: ['/home/mcp.json'],
        },
      ],
      warnings: [],
      configuresLocalMcpServers: true,
    },
  ],
};
const options = {
  yes: true,
  dryRun: false,
  canPrompt: false,
  machine: true,
  agents: ['vscode'],
};
const run = (opts = {}) =>
  setupPluginClients(
    client,
    { ...options, ...opts },
    sdk,
    getPluginTargets(sdk)
  );
describe('plugin SDK adapter', () => {
  afterEach(() => vi.restoreAllMocks());
  beforeEach(() => {
    client.reset();
    vi.clearAllMocks();
    mocks.factory.mockReturnValue(sdk);
    mocks.install.mockResolvedValue(result);
    mocks.detect.mockResolvedValue([
      { id: 'vscode', name: 'Visual Studio Code' },
      { id: 'github-copilot-cli', name: 'GitHub Copilot CLI' },
    ]);
  });
  it('requires consent before calling install', async () => {
    expect((await run({ yes: false }))[0].status).toBe('confirmation_required');
    expect(mocks.install).not.toHaveBeenCalled();
  });
  it.each([
    { yes: true },
    { yes: false, canPrompt: true },
    { dryRun: true },
  ])('does not install an explicitly selected missing agent: %j', async opts => {
    mocks.detect.mockResolvedValue([]);
    const confirm = vi.spyOn(client.input, 'confirm');
    expect(await run(opts)).toEqual([
      expect.objectContaining({ agent: 'vscode', status: 'not_detected' }),
    ]);
    expect(mocks.install).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('installs only detected agents in a mixed explicit selection', async () => {
    mocks.detect.mockResolvedValue([
      { id: 'vscode', name: 'Visual Studio Code' },
    ]);
    const receipts = await run({ agents: ['vscode', 'copilot'] });
    expect(mocks.install).toHaveBeenCalledExactlyOnceWith({
      clients: ['vscode'],
      dryRun: false,
    });
    expect(receipts.map(receipt => [receipt.agent, receipt.status])).toEqual([
      ['vscode', 'installed'],
      ['copilot', 'not_detected'],
    ]);
  });
  it.each([
    'Detection unavailable',
    '',
    '\u202e',
  ])('stops after detection fails with message %j', async message => {
    mocks.detect.mockRejectedValue(new Error(message));
    const confirm = vi.spyOn(client.input, 'confirm');
    const receipts = await run({
      agents: undefined,
      yes: false,
      canPrompt: true,
    });
    expect(receipts).toEqual([
      expect.objectContaining({
        agent: 'plugin-sdk',
        status: 'failed',
        error: {
          message:
            message === 'Detection unavailable'
              ? message
              : 'The plugin SDK failed.',
          details: [],
        },
      }),
    ]);
    expect(confirm).not.toHaveBeenCalled();
    expect(mocks.install).not.toHaveBeenCalled();
  });

  it('preserves an installation failure with an empty error message', async () => {
    mocks.install.mockRejectedValue(new Error(''));
    const [receipt] = await run();
    expect(receipt.status).toBe('failed');
    expect(receipt.error).toEqual({
      message: 'The plugin SDK failed.',
      details: [],
    });
    expect(mocks.install).toHaveBeenCalledOnce();
  });
  it('declines without installing', async () => {
    const confirm = vi.spyOn(client.input, 'confirm').mockResolvedValue(false);
    try {
      expect((await run({ yes: false, canPrompt: true }))[0].status).toBe(
        'declined'
      );
      expect(mocks.install).not.toHaveBeenCalled();
    } finally {
      confirm.mockRestore();
    }
  });
  it('installs once and projects only CLI fields', async () => {
    mocks.install.mockResolvedValue({
      ...result,
      privateField: true,
      clients: [
        {
          ...result.clients[0],
          privateField: true,
          changes: [
            {
              ...result.clients[0].changes[0],
              privateField: true,
              description: 'Do not render this',
            },
          ],
        },
      ],
    });
    const receipts = await run();
    expect(mocks.install).toHaveBeenCalledExactlyOnceWith({
      clients: ['vscode'],
      dryRun: false,
    });
    expect(receipts[0]).toMatchObject({
      status: 'installed',
      message: 'Vercel plugin for Visual Studio Code is installed.',
      warnings: ['Cleanup warning'],
      changes: result.clients[0].changes,
      configuresLocalMcpServers: true,
    });
    expect(JSON.stringify(receipts)).not.toContain('privateField');
    expect(receipts[0]).not.toHaveProperty('installation');
    expect(receipts[0].changes?.[0]).not.toHaveProperty('description');
    expect(client.stdout.getFullOutput()).toBe('');
    expect(client.stderr.getFullOutput()).toBe('');
  });
  it('passes dryRun directly without a preview install or consent', async () => {
    mocks.install.mockResolvedValue({
      ...result,
      dryRun: true,
      clients: [{ ...result.clients[0], status: 'planned' }],
    });
    expect((await run({ yes: false, dryRun: true }))[0].status).toBe('dry_run');
    expect(mocks.install).toHaveBeenCalledExactlyOnceWith({
      clients: ['vscode'],
      dryRun: true,
    });
  });
  it('detects clients for automatic selection', async () => {
    mocks.detect.mockResolvedValue([
      { id: 'vscode', name: 'Visual Studio Code' },
    ]);
    await run({ agents: undefined });
    expect(mocks.detect).toHaveBeenCalledOnce();
    expect(mocks.install).toHaveBeenCalledWith({
      clients: ['vscode'],
      dryRun: false,
    });
  });
  it('preserves aliases and native targets', async () => {
    await run({ agents: ['copilot'] });
    expect(mocks.detect).toHaveBeenCalledOnce();
    expect(mocks.install).toHaveBeenCalledWith({
      clients: ['github-copilot-cli'],
      dryRun: false,
    });
    expect(getPluginTargets(sdk).map(t => t.agent)).toEqual([
      'vscode',
      'copilot',
    ]);
  });
  it('preserves partial failures, details, and cleanup warnings', async () => {
    mocks.install.mockResolvedValue({
      ...result,
      clients: [
        {
          ...result.clients[0],
          status: 'failed',
          error: { message: 'Failed', details: ['Partial write'] },
        },
        {
          ...result.clients[0],
          clientId: 'github-copilot-cli',
          status: 'succeeded',
        },
      ],
    });
    const receipts = await run({ agents: ['vscode', 'copilot'] });
    expect(receipts.map(r => r.status)).toEqual(['failed', 'installed']);
    expect(receipts[0].error).toEqual({
      message: 'Failed',
      details: ['Partial write'],
    });
  });
  it('sanitizes names and paths before rendering', async () => {
    mocks.install.mockResolvedValue({
      ...result,
      clients: [
        {
          ...result.clients[0],
          changes: [
            {
              kind: 'skill',
              name: 'Unexpected\x1b[31m\n\u202etext\u200b',
              action: 'update',
              paths: ['/home/\rfile'],
            },
          ],
        },
      ],
    });
    const receipts = await run({ machine: false });
    expect(receipts[0].changes).toEqual([
      {
        kind: 'skill',
        name: 'Unexpected\\ntext',
        action: 'update',
        paths: ['/home/file'],
      },
    ]);
    expect(client.stderr.getFullOutput()).not.toContain('Unexpected');
    expect(client.stderr.getFullOutput()).not.toContain('\x1b[31m');
  });
  it.each([
    ['skill', 'add', 'Add skill custom'],
    ['mcp-server', 'update', 'Update MCP server custom'],
    ['skill', 'remove', 'Remove skill custom'],
    ['mcp-server', 'manage', 'Take ownership of MCP server custom'],
    ['skill', 'release', 'Release ownership of skill custom'],
    ['package', 'configure', 'Configure plugin package custom'],
  ] as const)('renders %s %s in the CLI', async (kind, action, rendered) => {
    mocks.install.mockResolvedValue({
      ...result,
      clients: [
        {
          ...result.clients[0],
          changes: [{ kind, action, name: 'custom', paths: ['/home/custom'] }],
        },
      ],
    });
    const debug = vi.spyOn(output, 'debug');
    const receipts = await run({ machine: false });
    expect(receipts[0].changes).toEqual([
      { kind, action, name: 'custom', paths: ['/home/custom'] },
    ]);
    expect(debug).toHaveBeenCalledWith(`${rendered}: /home/custom`);
    expect(client.stderr.getFullOutput()).not.toContain('proposed changes');
  });
  it('loads the explicit SDK factory', async () => {
    await loadPluginInstaller(client);
    expect(mocks.factory).toHaveBeenCalledWith({
      cwd: client.cwd,
      env: process.env,
    });
  });
  it('prints operation-wide cleanup warnings only once across clients', async () => {
    mocks.install.mockResolvedValue({
      ...result,
      clients: [
        result.clients[0],
        { ...result.clients[0], clientId: 'github-copilot-cli' },
      ],
    });
    const warning = vi.spyOn(output, 'warning');
    await run({ agents: ['vscode', 'copilot'], machine: false });
    expect(warning).toHaveBeenCalledExactlyOnceWith('Cleanup warning');
  });

  it('retains warnings and errors as sanitized display data', async () => {
    mocks.install.mockResolvedValue({
      ...result,
      warnings: ['cleanup\u202e\u200b'],
      clients: [
        {
          ...result.clients[0],
          status: 'failed',
          warnings: ['client\u2066warning'],
          error: { message: 'failed\u202e\nretry', details: ['detail\u200b'] },
        },
      ],
    });
    const [receipt] = await run();
    expect(receipt.warnings).toEqual(['cleanup', 'clientwarning']);
    expect(receipt.error).toEqual({
      message: 'failed\\nretry',
      details: ['detail'],
    });
  });

  it('uses consent again on repeated runs because v1 provides no installed-state preflight', async () => {
    await run();
    const [receipt] = await run({ yes: false });
    expect(receipt.status).toBe('confirmation_required');
    expect(mocks.install).toHaveBeenCalledTimes(1);
  });

  it('filters Cursor out of SDK targets and installation', async () => {
    mocks.detect.mockResolvedValue([
      { id: 'cursor', name: 'Cursor' },
      { id: 'vscode', name: 'Visual Studio Code' },
    ]);
    expect(getPluginTargets(sdk)).not.toContainEqual(
      expect.objectContaining({ client: 'cursor' })
    );
    await run({ agents: undefined });
    expect(mocks.install).toHaveBeenCalledExactlyOnceWith({
      clients: ['vscode'],
      dryRun: false,
    });
  });
});
