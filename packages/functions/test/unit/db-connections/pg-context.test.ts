import { AsyncLocalStorage } from 'node:async_hooks';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { attachDatabasePool } from '../../../src/db-connections';
import { SYMBOL_FOR_REQ_CONTEXT } from '../../../src/get-context';

function request(remainingMs = 60000) {
  return {
    deadline: new Date(Date.now() + remainingMs).toISOString(),
    waitUntil: vi.fn<(promise: Promise<unknown>) => void>(),
  };
}

const context = new AsyncLocalStorage<ReturnType<typeof request>>();
const globalContext = globalThis as typeof globalThis & {
  [SYMBOL_FOR_REQ_CONTEXT]?: {
    get: () => ReturnType<typeof request> | undefined;
  };
};

// A reused connection delivers callbacks and releases in its original I/O
// context, independently of the request checking it out now.
function createPool(socketRequest: ReturnType<typeof request>, error?: Error) {
  const events = new EventEmitter();
  const callbackReceiver = {};
  const client = {
    release: () => {
      context.run(socketRequest, () =>
        events.emit('release', undefined, client)
      );
    },
  };
  type Client = typeof client;
  type Callback = (
    error: Error | undefined,
    client?: Client,
    release?: Client['release']
  ) => void;

  function connect(): Promise<typeof client>;
  function connect(callback: Callback): void;
  function connect(callback?: Callback): Promise<typeof client> | void {
    if (callback) {
      context.run(socketRequest, () => {
        if (error) callback.call(callbackReceiver, error);
        else callback.call(callbackReceiver, undefined, client, client.release);
      });
      return;
    }
    return error ? Promise.reject(error) : Promise.resolve(client);
  }

  const pool = Object.assign(events, {
    options: { idleTimeoutMillis: 5000, max: 4 },
    connect,
  });
  return { pool, client, callbackReceiver };
}

describe('PostgreSQL cleanup request context', () => {
  beforeEach(() => {
    vi.stubEnv('VERCEL_URL', 'test.vercel.app');
    vi.stubEnv('VERCEL_REGION', 'iad1');
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    globalContext[SYMBOL_FOR_REQ_CONTEXT] = { get: () => context.getStore() };
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    delete globalContext[SYMBOL_FOR_REQ_CONTEXT];
  });

  test('callback checkouts associate reused connections with the acquiring request', () => {
    const first = request();
    const next = request();
    const { pool, client, callbackReceiver } = createPool(first);
    const options = pool.options;
    const release = client.release;
    attachDatabasePool(pool);

    for (const owner of [first, next]) {
      context.run(owner, () => {
        pool.connect(function (this: unknown, error, acquired, done) {
          expect(this).toBe(callbackReceiver);
          expect(error).toBeUndefined();
          expect(acquired).toBe(client);
          expect(done).toBe(release);
          done!();
        });
      });
    }

    expect(first.waitUntil).toHaveBeenCalledTimes(1);
    expect(next.waitUntil).toHaveBeenCalledTimes(1);
    expect(pool.options).toBe(options);
    expect(client.release).toBe(release);
  });

  test('Promise checkouts use their owner and deadline after the socket creator expires', async () => {
    const first = request(5000);
    const { pool, client } = createPool(first);
    attachDatabasePool(pool);
    vi.setSystemTime(Date.now() + 200000);
    const next = request(1800 * 1000);
    pool.options.idleTimeoutMillis = 20 * 60 * 1000;
    const setTimeout = vi.spyOn(globalThis, 'setTimeout');

    const acquired = await context.run(next, () => pool.connect());
    expect(acquired).toBe(client);
    acquired.release();

    expect(next.waitUntil).toHaveBeenCalledTimes(1);
    expect(first.waitUntil).not.toHaveBeenCalled();
    expect(setTimeout).toHaveBeenLastCalledWith(
      expect.any(Function),
      20 * 60 * 1000 + 100
    );
  });

  test('preserves callback and Promise acquisition errors', async () => {
    const owner = request();
    const error = new Error('connection failed');
    const { pool } = createPool(owner, error);
    attachDatabasePool(pool);
    const callback = vi.fn();

    context.run(owner, () => pool.connect(callback));
    expect(callback).toHaveBeenCalledWith(error);
    await expect(context.run(owner, () => pool.connect())).rejects.toBe(error);
    expect(owner.waitUntil).not.toHaveBeenCalled();
  });

  test('unscoped and untracked releases cannot replace a valid cleanup hold', async () => {
    const owner = request();
    const { pool } = createPool(owner);
    attachDatabasePool(pool);
    const client = await context.run(owner, () => pool.connect());
    client.release();
    const promise = owner.waitUntil.mock.calls[0][0];
    let settled = false;
    promise.then(() => {
      settled = true;
    });

    pool.emit('release');
    const stale = request();
    context.run(stale, () => pool.emit('release', undefined, {}));
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(stale.waitUntil).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith(
      'Pool release event triggered outside of request scope.'
    );
    vi.advanceTimersByTime(5100);
    await promise;
    expect(settled).toBe(true);
  });

  test('attaching and releasing another pool does not end an existing hold', async () => {
    const first = request();
    const next = request();
    const { pool: firstPool } = createPool(first);
    const { pool: nextPool } = createPool(next);
    nextPool.options.idleTimeoutMillis = 1000;
    attachDatabasePool(firstPool);
    (await context.run(first, () => firstPool.connect())).release();
    const firstHold = first.waitUntil.mock.calls[0][0];
    let firstSettled = false;
    firstHold.then(() => {
      firstSettled = true;
    });

    attachDatabasePool(firstPool);
    attachDatabasePool(nextPool);
    (await context.run(next, () => nextPool.connect())).release();
    const nextHold = next.waitUntil.mock.calls[0][0];
    vi.advanceTimersByTime(1100);
    await nextHold;
    expect(firstSettled).toBe(false);
    expect(firstPool.listenerCount('release')).toBe(1);

    vi.advanceTimersByTime(4000);
    await firstHold;
    expect(firstSettled).toBe(true);
  });

  test('a shorter request deadline cannot shorten the pool idle grace period', async () => {
    const first = request();
    const { pool } = createPool(first);
    attachDatabasePool(pool);
    (await context.run(first, () => pool.connect())).release();
    vi.advanceTimersByTime(4000);
    const next = request(200);
    (await context.run(next, () => pool.connect())).release();

    // The existing owner still has time to cover five seconds after the
    // latest release; handing off to the short-lived request would not.
    expect(first.waitUntil).toHaveBeenCalledTimes(2);
    expect(next.waitUntil).not.toHaveBeenCalled();
    const hold = first.waitUntil.mock.calls[1][0];
    let settled = false;
    hold.then(() => {
      settled = true;
    });
    vi.advanceTimersByTime(1100);
    await Promise.resolve();
    expect(settled).toBe(false);
    vi.advanceTimersByTime(4000);
    await hold;
    expect(settled).toBe(true);
  });
});

// vercel/vercel#17830: Next.js Cache Components fails prerenders that read
// the clock, and pg checkouts run during builds, prerenders and `next start`.
describe('PostgreSQL checkout outside a Vercel function', () => {
  beforeEach(() => {
    vi.stubEnv('VERCEL_URL', '');
    vi.stubEnv('VERCEL_REGION', '');
    globalContext[SYMBOL_FOR_REQ_CONTEXT] = { get: () => context.getStore() };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    delete globalContext[SYMBOL_FOR_REQ_CONTEXT];
  });

  test('checking out and releasing a connection does not read the clock', async () => {
    const owner = { waitUntil: vi.fn() };
    const { pool } = createPool(owner as unknown as ReturnType<typeof request>);
    attachDatabasePool(pool);
    const now = vi.spyOn(Date, 'now');

    const client = await context.run(
      owner as unknown as ReturnType<typeof request>,
      () => pool.connect()
    );
    pool.connect(() => {});
    client.release();

    expect(now).not.toHaveBeenCalled();
    expect(owner.waitUntil).not.toHaveBeenCalled();
  });
});

describe('PostgreSQL cleanup without an invocation deadline', () => {
  beforeEach(() => {
    vi.stubEnv('VERCEL_URL', 'test.vercel.app');
    vi.stubEnv('VERCEL_REGION', 'iad1');
    vi.useFakeTimers();
    globalContext[SYMBOL_FOR_REQ_CONTEXT] = { get: () => context.getStore() };
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    delete globalContext[SYMBOL_FOR_REQ_CONTEXT];
  });

  test('falls back to the maximum duration when releasing', async () => {
    const owner = { waitUntil: vi.fn() } as unknown as ReturnType<
      typeof request
    >;
    const { pool } = createPool(owner);
    pool.options.idleTimeoutMillis = 20 * 60 * 1000;
    attachDatabasePool(pool);
    const setTimeout = vi.spyOn(globalThis, 'setTimeout');

    (await context.run(owner, () => pool.connect())).release();

    expect(owner.waitUntil).toHaveBeenCalledTimes(1);
    expect(setTimeout).toHaveBeenLastCalledWith(
      expect.any(Function),
      15 * 60 * 1000 - 1000
    );
  });
});
