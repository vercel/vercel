import { AsyncLocalStorage } from 'node:async_hooks';
import dc from 'node:diagnostics_channel';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { attachDatabasePool } from '../../../src/db-connections';
import { SYMBOL_FOR_REQ_CONTEXT } from '../../../src/get-context';

// These tests publish the same diagnostics_channel messages that postgres.js
// v4 does: a `postgres:query` tracing channel and a `postgres:pool` channel.
const queryChannel = dc.tracingChannel('postgres:query');
const poolChannel = dc.channel('postgres:pool');

function request(remainingMs = 60000) {
  return {
    deadline: new Date(Date.now() + remainingMs).toISOString(),
    waitUntil: vi.fn<(promise: Promise<unknown>) => void>(),
  };
}
type Request = ReturnType<typeof request>;

const context = new AsyncLocalStorage<Request>();
const globalContext = globalThis as typeof globalThis & {
  [SYMBOL_FOR_REQ_CONTEXT]?: { get: () => Request | undefined };
};

// Connection IDs are unique per process in postgres.js, and module state
// persists across tests, so every test uses fresh IDs and databases.
let nextConnection = 1000;
let nextDatabase = 0;

interface SqlOptions {
  idle_timeout?: number | null;
  database?: string;
  user?: string | (() => string);
  host?: string[];
  port?: number[];
}

function createSql(options: SqlOptions = {}, { v4 = true } = {}) {
  const sql = Object.assign(() => {}, {
    options: {
      idle_timeout: 5,
      database: `db${nextDatabase++}`,
      user: 'app',
      host: ['db.example.com'],
      port: [5432],
      ...options,
    },
  });
  return v4 ? Object.assign(sql, { stats: { connections: 1 } }) : sql;
}

type Sql = ReturnType<typeof createSql>;

function trace(sql: Sql, overrides: Record<string, unknown> = {}) {
  const { options } = sql;
  return {
    query: 'select 1',
    database: options.database,
    user: typeof options.user === 'function' ? null : options.user,
    connection: null as number | null,
    host: null as string | null,
    port: null as number | null,
    ...overrides,
  };
}

// Issues a query from `owner`, then completes it in `socket`'s async context,
// which is where postgres.js delivers results for a reused connection. A
// query settles just before its connection reports `idle`, and a cursor
// settles after it.
function runQuery(
  sql: Sql,
  {
    owner,
    socket = owner,
    connection,
    cursor = false,
    overrides = {},
  }: {
    owner: Request | undefined;
    socket?: Request | undefined;
    connection: number;
    cursor?: boolean;
    overrides?: Record<string, unknown>;
  }
) {
  const message = trace(sql, overrides);
  const start = () => queryChannel.start.publish(message);
  if (owner) context.run(owner, start);
  else start();

  const finish = () => {
    message.connection = connection;
    message.host ??= sql.options.host[0];
    message.port ??= sql.options.port[0];
    const settle = () => {
      queryChannel.asyncStart.publish(message);
      queryChannel.asyncEnd.publish(message);
    };
    if (!cursor) settle();
    poolChannel.publish({
      event: 'idle',
      connection,
      database: sql.options.database,
    });
    if (cursor) settle();
  };
  if (socket) context.run(socket, finish);
  else finish();
}

describe('postgres.js v4 pools', () => {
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

  test('waits for idle_timeout after a connection goes idle', async () => {
    const owner = request();
    const sql = createSql({ idle_timeout: 5 });
    const setTimeout = vi.spyOn(globalThis, 'setTimeout');
    attachDatabasePool(sql);

    runQuery(sql, { owner, connection: nextConnection++ });

    expect(setTimeout).toHaveBeenLastCalledWith(expect.any(Function), 5100);

    let resolved = false;
    void owner.waitUntil.mock.lastCall?.[0].then(() => (resolved = true));
    await vi.advanceTimersByTimeAsync(5099);
    expect(resolved).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(resolved).toBe(true);
  });

  test('reused connections use the request that issued the query', () => {
    const first = request();
    const next = request();
    const sql = createSql();
    const connection = nextConnection++;
    attachDatabasePool(sql);

    runQuery(sql, { owner: first, connection });
    const firstHolds = first.waitUntil.mock.calls.length;
    runQuery(sql, { owner: next, socket: first, connection });

    expect(first.waitUntil).toHaveBeenCalledTimes(firstHolds);
    expect(next.waitUntil).toHaveBeenCalled();
  });

  test('repeated attachment does not duplicate cleanup holds', () => {
    const owner = request();
    const sql = createSql();
    attachDatabasePool(sql);
    attachDatabasePool(sql);

    runQuery(sql, { owner, connection: nextConnection++ });

    // One hold when the query settles, one when its connection goes idle.
    expect(owner.waitUntil).toHaveBeenCalledTimes(2);
  });

  test('ignores the idle event postgres.js emits when a connection opens', () => {
    const owner = request();
    const sql = createSql();
    attachDatabasePool(sql);

    context.run(owner, () =>
      poolChannel.publish({
        event: 'idle',
        connection: nextConnection++,
        database: sql.options.database,
      })
    );

    expect(owner.waitUntil).not.toHaveBeenCalled();
  });

  test('forgets connections when they close', () => {
    const owner = request();
    const sql = createSql();
    const connection = nextConnection++;
    attachDatabasePool(sql);
    runQuery(sql, { owner, connection });
    owner.waitUntil.mockClear();

    poolChannel.publish({
      event: 'close',
      connection,
      database: sql.options.database,
    });
    context.run(owner, () =>
      poolChannel.publish({
        event: 'idle',
        connection,
        database: sql.options.database,
      })
    );

    expect(owner.waitUntil).not.toHaveBeenCalled();
  });

  test.each([
    ['database', { database: 'other' }],
    ['user', { user: 'other' }],
    ['host', { host: 'other.example.com' }],
    ['port', { port: 6543 }],
  ])('ignores connections whose %s does not match', (_field, overrides) => {
    const owner = request();
    const sql = createSql();
    attachDatabasePool(sql);

    runQuery(sql, { owner, connection: nextConnection++, overrides });

    expect(owner.waitUntil).not.toHaveBeenCalled();
  });

  test('matches hosts that use the first port, like postgres.js', () => {
    const owner = request();
    const sql = createSql({
      host: ['db1.example.com', 'db2.example.com'],
      port: [5432],
    });
    attachDatabasePool(sql);

    runQuery(sql, {
      owner,
      connection: nextConnection++,
      overrides: { host: 'db2.example.com', port: 5432 },
    });

    expect(owner.waitUntil).toHaveBeenCalled();
  });

  test('ignores attached pools that have no open connections', () => {
    const owner = request();
    const ended = createSql({ idle_timeout: 9 });
    const live = createSql({ database: ended.options.database });
    const setTimeout = vi.spyOn(globalThis, 'setTimeout');
    attachDatabasePool(ended);
    attachDatabasePool(live);
    ended.stats.connections = 0;

    runQuery(live, { owner, connection: nextConnection++ });

    expect(setTimeout).toHaveBeenCalledWith(expect.any(Function), 5100);
    expect(setTimeout).not.toHaveBeenCalledWith(expect.any(Function), 9100);
  });

  test('cursors on new connections hold for the issuing request', () => {
    const owner = request();
    const sql = createSql();
    attachDatabasePool(sql);

    runQuery(sql, { owner, connection: nextConnection++, cursor: true });

    expect(owner.waitUntil).toHaveBeenCalled();
  });

  test('cursors on reused connections hold for the issuing request', () => {
    const first = request();
    const next = request();
    const sql = createSql();
    const connection = nextConnection++;
    attachDatabasePool(sql);

    runQuery(sql, { owner: first, connection });
    runQuery(sql, { owner: next, socket: first, connection, cursor: true });

    expect(next.waitUntil).toHaveBeenCalled();
  });

  test('attaches a Proxy around sql', () => {
    const owner = request();
    const sql = createSql();
    const proxy = new Proxy(() => {}, {
      get: (_target, property) => sql[property as keyof Sql],
    });
    attachDatabasePool(proxy);

    runQuery(sql, { owner, connection: nextConnection++ });

    expect(owner.waitUntil).toHaveBeenCalled();
  });

  test('matches pools whose user is a function', () => {
    const owner = request();
    const sql = createSql({ user: () => 'app' });
    attachDatabasePool(sql);

    runQuery(sql, { owner, connection: nextConnection++ });

    expect(owner.waitUntil).toHaveBeenCalled();
  });

  test('holds every attached pool that a connection could belong to', () => {
    const owner = request();
    const first = createSql({ idle_timeout: 5 });
    const second = createSql({
      idle_timeout: 7,
      database: first.options.database,
    });
    const setTimeout = vi.spyOn(globalThis, 'setTimeout');
    attachDatabasePool(first);
    attachDatabasePool(second);

    runQuery(first, { owner, connection: nextConnection++ });

    expect(setTimeout).toHaveBeenCalledWith(expect.any(Function), 5100);
    expect(setTimeout).toHaveBeenCalledWith(expect.any(Function), 7100);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('Multiple attached postgres.js pools')
    );
  });

  test('warns when a query completes outside a request', () => {
    const sql = createSql();
    attachDatabasePool(sql);

    runQuery(sql, { owner: undefined, connection: nextConnection++ });

    expect(console.warn).toHaveBeenCalledWith(
      'Pool release event triggered outside of request scope.'
    );
  });

  test('warns and skips pools without idle_timeout', () => {
    const owner = request();
    const sql = createSql({ idle_timeout: null });
    attachDatabasePool(sql);

    runQuery(sql, { owner, connection: nextConnection++ });

    expect(owner.waitUntil).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('no idle_timeout')
    );
  });

  test('rejects postgres.js v3, which publishes no diagnostics events', () => {
    const sql = createSql({}, { v4: false });

    expect(() => attachDatabasePool(sql)).toThrow(
      'attachDatabasePool requires postgres.js v4 or later'
    );
  });

  // vercel/vercel#17830: Next.js Cache Components fails prerenders that read
  // the clock, and `start` runs before the query's I/O.
  test('issuing a query does not read the clock', () => {
    const owner = request();
    const sql = createSql();
    attachDatabasePool(sql);
    const now = vi.spyOn(Date, 'now');

    context.run(owner, () => queryChannel.start.publish(trace(sql)));

    expect(now).not.toHaveBeenCalled();
  });

  test('does not attach outside a Vercel function', () => {
    const owner = request();
    const sql = createSql();
    vi.stubEnv('VERCEL_REGION', '');
    attachDatabasePool(sql);
    vi.stubEnv('VERCEL_REGION', 'iad1');

    runQuery(sql, { owner, connection: nextConnection++ });

    expect(owner.waitUntil).not.toHaveBeenCalled();
  });
});
