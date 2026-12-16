import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from 'sandbox';
import { useNodeVersion } from '../../../helpers/node-version';
import { client } from '../../../mocks/client';
import sandbox from '../../../../src/commands/sandbox';

vi.mock('sandbox', () => ({
  createApp: vi.fn(),
}));

describe('sandbox invocation telemetry', () => {
  useNodeVersion('22.19.0');

  afterEach(() => {
    vi.mocked(createApp).mockReset();
    vi.unstubAllEnvs();
  });

  it('passes the current invocation id to sandbox', async () => {
    vi.stubEnv('VERCEL_CLI_INVOCATION_ID', undefined);
    client.setArgv('sandbox', 'list');
    const invocationId = client.telemetryEventStore.currentInvocationId;
    expect(invocationId).toEqual(expect.any(String));
    expect(invocationId).not.toBe('');
    const run = vi.fn(async () => {
      expect(process.env.VERCEL_CLI_INVOCATION_ID).toBe(invocationId);
    });
    vi.mocked(createApp).mockImplementation(() => {
      expect(process.env.VERCEL_CLI_INVOCATION_ID).toBe(invocationId);
      return { run };
    });

    expect(await sandbox(client)).toBe(0);
    expect(run).toHaveBeenCalledWith(['list']);
  });

  it('returns the exit code set by sandbox', async () => {
    client.setArgv('sandbox', 'exec', 'sbx_123', '--', 'false');
    vi.mocked(createApp).mockImplementation(() => ({
      run: async () => {
        process.exitCode = 24;
      },
    }));

    try {
      expect(await sandbox(client)).toBe(24);
    } finally {
      process.exitCode = undefined;
    }
  });
});

describe('sandbox on a Node.js older than 22.19', () => {
  useNodeVersion('20.19.6');

  afterEach(() => {
    vi.mocked(createApp).mockReset();
  });

  it('stops a subcommand and names the Node.js version it needs', async () => {
    client.setArgv('sandbox', 'list');

    expect(await sandbox(client)).toBe(1);
    expect(createApp).not.toHaveBeenCalled();
    expect(client.stderr.getFullOutput()).toContain(
      'sandbox on Node.js 20.19.6. It needs Node.js 22.19.0 or later.'
    );
  });

  it.each([
    [[]],
    [['--help']],
    [['-h']],
  ])('shows the help of sandbox for %j', async args => {
    const run = vi.fn(async () => {});
    vi.mocked(createApp).mockImplementation(() => ({ run }));
    client.setArgv('sandbox', ...args);

    expect(await sandbox(client)).toBe(0);
    expect(run).toHaveBeenCalledWith(args);
  });
});
