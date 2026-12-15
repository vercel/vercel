import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareFlagsDefinitions } from '@vercel/prepare-flags-definitions';
import flags from '../../../../src/commands/flags';
import { client } from '../../../mocks/client';

vi.mock('@vercel/prepare-flags-definitions', () => ({
  prepareFlagsDefinitions: vi.fn(),
}));

describe('flags prepare', () => {
  beforeEach(() => {
    client.reset();
    vi.mocked(prepareFlagsDefinitions)
      .mockReset()
      .mockResolvedValue({ created: false, reason: 'no-flags-entries' });
  });

  it('does not write snapshots without --output', async () => {
    client.setArgv('flags', 'prepare');

    await expect(flags(client)).resolves.toBe(0);
    expect(prepareFlagsDefinitions).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: client.cwd, snapshotsDir: undefined })
    );
  });

  it('writes snapshots to the --output directory', async () => {
    client.setArgv('flags', 'prepare', '--output', 'snapshots/vercel-flags');

    await expect(flags(client)).resolves.toBe(0);
    expect(prepareFlagsDefinitions).toHaveBeenCalledWith(
      expect.objectContaining({
        snapshotsDir: join(client.cwd, 'snapshots', 'vercel-flags'),
      })
    );
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:prepare', value: 'prepare' },
      { key: 'option:output', value: '[REDACTED]' },
    ]);
  });
});
