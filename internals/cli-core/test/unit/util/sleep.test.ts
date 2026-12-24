import { afterEach, describe, expect, it, vi } from 'vitest';
import sleep from '../../../src/util/sleep';

describe('sleep()', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolves after the requested delay without a signal', async () => {
    vi.useFakeTimers();
    let done = false;
    const promise = sleep(1_000).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await promise;
    expect(done).toBe(true);
  });

  it('rejects immediately when the signal is already aborted', async () => {
    const controller = new AbortController();
    const reason = Object.assign(new Error('timed out'), {
      name: 'TimeoutError',
    });
    controller.abort(reason);

    await expect(sleep(60_000, controller.signal)).rejects.toBe(reason);
  });

  it('rejects and clears the timer when aborted while sleeping', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const reason = Object.assign(new Error('canceled'), { name: 'AbortError' });

    const promise = sleep(60_000, controller.signal);
    controller.abort(reason);

    await expect(promise).rejects.toBe(reason);
    expect(vi.getTimerCount()).toBe(0);
  });
});
