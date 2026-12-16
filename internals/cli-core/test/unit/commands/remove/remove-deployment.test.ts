import { afterEach, describe, expect, it, vi } from 'vitest';
import sleep from '../../../../src/util/sleep';
import { RateLimitGate } from '../../../../src/commands/remove/remove-deployment';

vi.mock('../../../../src/util/sleep', () => ({ default: vi.fn() }));

describe('RateLimitGate', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(sleep).mockReset();
  });

  it('keeps waiting when the pause is extended during the wait', async () => {
    const start = Date.now();
    let clock = start;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    vi.spyOn(Math, 'random').mockReturnValue(0);

    const onPause = vi.fn();
    const gate = new RateLimitGate(onPause);
    gate.pauseUntil(start + 60_000);

    vi.mocked(sleep).mockImplementation(async (waitMs: number) => {
      clock += waitMs;
    });
    // Another response extends the pause while this one sleeps.
    vi.mocked(sleep).mockImplementationOnce(async (waitMs: number) => {
      gate.pauseUntil(start + 120_000);
      clock += waitMs;
    });

    await gate.wait();

    expect(vi.mocked(sleep).mock.calls).toEqual([[60_000], [60_000]]);
    expect(clock).toEqual(start + 120_000);
    // The extension continues the same pause, so it is announced once.
    expect(onPause).toHaveBeenCalledTimes(1);
  });

  it('does not wait when there is no pause', async () => {
    const gate = new RateLimitGate(vi.fn());
    await gate.wait();
    expect(sleep).not.toHaveBeenCalled();
  });
});

describe('removeDeployment() with --no-retry', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(sleep).mockReset();
  });

  it('fails immediately on 429 without pausing when client.noRetry is true', async () => {
    const { removeDeployment } = await import(
      '../../../../src/commands/remove/remove-deployment'
    );
    const { APIError } = await import('../../../../src/util/errors-ts');
    const onPause = vi.fn();
    const gate = new RateLimitGate(onPause);
    const fetch = vi.fn().mockRejectedValue(
      new APIError('Too many requests', {
        status: 429,
        headers: new Headers({ 'Retry-After': '60' }),
      } as any)
    );
    const fakeClient = { fetch, noRetry: true } as any;

    await expect(
      removeDeployment(fakeClient, 'dpl_123', { hard: false, gate })
    ).rejects.toMatchObject({ status: 429 });

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(onPause).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
  });
});
