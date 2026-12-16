import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { attachDatabasePool } from '../../../src/db-connections';
import { SYMBOL_FOR_REQ_CONTEXT } from '../../../src/get-context';

function createPool() {
  return Object.assign(new EventEmitter(), {
    options: { maxIdleTimeMS: 5000 },
  });
}

describe('MongoDB idle cleanup', () => {
  const waitUntil = vi.fn<(promise: Promise<unknown>) => void>();

  beforeEach(() => {
    vi.stubEnv('VERCEL_URL', 'test.vercel.app');
    vi.stubEnv('VERCEL_REGION', 'iad1');
    vi.useFakeTimers();
    waitUntil.mockClear();
    vi.stubGlobal(SYMBOL_FOR_REQ_CONTEXT, { get: () => ({ waitUntil }) });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  test('waits after a long query for idle expiry and maintenance', async () => {
    const pool = createPool();
    attachDatabasePool(pool);

    pool.emit('connectionCheckedOut');
    await vi.advanceTimersByTimeAsync(6000);
    expect(waitUntil).not.toHaveBeenCalled();

    pool.emit('connectionCheckedIn');
    expect(waitUntil).toHaveBeenCalledTimes(1);
    const settled = vi.fn();
    waitUntil.mock.calls[0][0].then(settled);

    await vi.advanceTimersByTimeAsync(5199);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledTimes(1);
  });

  test('attaching and using another pool preserves each pending wait', async () => {
    const first = createPool();
    attachDatabasePool(first);
    first.emit('connectionCheckedIn');
    expect(waitUntil).toHaveBeenCalledTimes(1);
    const firstSettled = vi.fn();
    waitUntil.mock.calls[0][0].then(firstSettled);

    await vi.advanceTimersByTimeAsync(1000);
    const second = createPool();
    attachDatabasePool(second);
    second.emit('connectionCheckedOut');
    second.emit('connectionCheckedIn');
    expect(waitUntil).toHaveBeenCalledTimes(2);
    const secondSettled = vi.fn();
    waitUntil.mock.calls[1][0].then(secondSettled);

    await vi.advanceTimersByTimeAsync(0);
    expect(firstSettled).not.toHaveBeenCalled();
    expect(secondSettled).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(4200);
    expect(firstSettled).toHaveBeenCalledTimes(1);
    expect(secondSettled).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1000);
    expect(secondSettled).toHaveBeenCalledTimes(1);
  });

  test('another check-in extends the wait for the same pool', async () => {
    const pool = createPool();
    attachDatabasePool(pool);
    pool.emit('connectionCheckedIn');
    const firstSettled = vi.fn();
    waitUntil.mock.calls[0][0].then(firstSettled);

    await vi.advanceTimersByTimeAsync(3000);
    pool.emit('connectionCheckedIn');
    const nextSettled = vi.fn();
    waitUntil.mock.calls[1][0].then(nextSettled);

    await vi.advanceTimersByTimeAsync(0);
    expect(firstSettled).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5199);
    expect(nextSettled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(nextSettled).toHaveBeenCalledTimes(1);
  });

  test('limits the idle wait including maintenance to the request deadline', async () => {
    vi.stubGlobal(SYMBOL_FOR_REQ_CONTEXT, {
      get: () => ({
        waitUntil,
        deadline: new Date(Date.now() + 4000).toISOString(),
      }),
    });
    const pool = createPool();
    attachDatabasePool(pool);
    pool.emit('connectionCheckedIn');
    const settled = vi.fn();
    waitUntil.mock.calls[0][0].then(settled);

    await vi.advanceTimersByTimeAsync(2999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledTimes(1);
  });

  test('an unscoped check-in preserves an existing wait', async () => {
    const pool = createPool();
    attachDatabasePool(pool);
    pool.emit('connectionCheckedIn');
    const settled = vi.fn();
    waitUntil.mock.calls[0][0].then(settled);

    await vi.advanceTimersByTimeAsync(1000);
    vi.stubGlobal(SYMBOL_FOR_REQ_CONTEXT, undefined);
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    pool.emit('connectionCheckedIn');

    await vi.advanceTimersByTimeAsync(4199);
    expect(waitUntil).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenCalledWith(
      'Pool release event triggered outside of request scope.'
    );
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledTimes(1);
  });
});
