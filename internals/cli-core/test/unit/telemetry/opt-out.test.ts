import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import telemetry from '../../../src/commands/telemetry';
import { TelemetryEventStore } from '../../../src/util/telemetry';
import { client } from '../../mocks/client';

describe('telemetry opt-out', () => {
  const mockStore = client.telemetryEventStore;

  beforeEach(() => {
    vi.stubEnv('VERCEL_TELEMETRY_DISABLED', undefined);
  });

  afterEach(() => {
    client.telemetryEventStore = mockStore;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  // Mirrors `src/index.ts`, which reloads the config before saving.
  async function runDisable(config: { enabled?: boolean }) {
    const store = new TelemetryEventStore({ config });
    const send = vi.spyOn(store, 'sendToSubprocess').mockResolvedValue();
    client.telemetryEventStore = store;
    client.config = { telemetry: config };
    client.setArgv('telemetry', 'disable');
    expect(await telemetry(client)).toBe(0);
    store.updateConfig(client.config.telemetry);
    await store.save();
    await store.save();
    return send;
  }

  it('sends one opt-out event, then nothing once disabled', async () => {
    const send = await runDisable({ enabled: true });
    expect(send).toHaveBeenCalledTimes(1);
    expect(
      (send.mock.calls[0][0] as { body: { key: string }[] }).body
    ).toMatchObject([{ key: 'subcommand:disable', value: 'disable' }]);

    expect(await runDisable({ enabled: false })).not.toHaveBeenCalled();
  });

  it('sends nothing when VERCEL_TELEMETRY_DISABLED is set', async () => {
    vi.stubEnv('VERCEL_TELEMETRY_DISABLED', '1');
    expect(await runDisable({ enabled: true })).not.toHaveBeenCalled();
  });
});
