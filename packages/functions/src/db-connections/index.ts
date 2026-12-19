import { getContext } from '../get-context';
import { getDeadline } from '../deadline';

const DEBUG = !!process.env.DEBUG;

// Note: Different database pools support different observation patterns:
// - PostgreSQL (pg), MySQL2, MariaDB: pool.on('release') events
// - MSSQL: beforeConnect callback for connection lifecycle
// - MongoDB: Various connection pool events (connectionCheckedOut/In)
// - Redis (ioredis): connection events (ready, end)
// - OracleDB: sessionCallback and pool statistics

// Based on pg.Pool
type PgConnectCallback = (
  error: Error | undefined,
  client?: object,
  release?: (error?: Error | boolean) => void
) => void;

interface PgPool {
  options?: {
    idleTimeoutMillis?: number | null; // From pg.PoolConfig
  };
  on?: (
    event: 'release',
    listener: (error: unknown, client?: object) => void
  ) => void;
  connect?: {
    (): Promise<object>;
    (callback: PgConnectCallback): void;
  };
}

// Based on mysql2.Pool
interface MySQLPool {
  config?: {
    connectionConfig?: {
      idleTimeout?: number; // From mysql2.PoolOptions
    };
  };
  on?: (event: 'release', listener: (...args: any[]) => void) => void; // mysql2.Pool extends EventEmitter
}

// Based on mysql2/promise.Pool
interface MySQL2Pool {
  config?: {
    idleTimeout?: number; // From mysql2.PoolOptions
  };
  on?: (event: 'release', listener: (...args: any[]) => void) => void; // Pool extends EventEmitter
}

// Based on mariadb.Pool
interface MariaDBPool {
  config?: {
    idleTimeout?: number; // From mariadb.PoolConfig
  };
  on?: (event: 'release', listener: (...args: any[]) => void) => void; // Pool extends EventEmitter
}

// Based on mongodb.MongoClient
interface MongoDBPool {
  options?: {
    maxIdleTimeMS?: number; // From MongoClientOptions
  };
  on?: (
    event:
      | 'connectionCheckedOut'
      | 'connectionCheckedIn'
      | 'connectionPoolCreated'
      | 'connectionPoolClosed'
      | 'connectionCreated'
      | 'connectionReady'
      | 'connectionClosed',
    listener: (...args: any[]) => void
  ) => void; // MongoClient extends EventEmitter
}

// Based on ioredis.Redis
interface RedisPool {
  options?: any; // RedisOptions is complex, simplified here
  on?: (
    event: 'ready' | 'end' | 'error' | 'connect',
    listener: (...args: any[]) => void
  ) => void; // Redis extends EventEmitter
  status?: string; // From Redis.status
}

// Based on cassandra-driver.Client
interface CassandraPool {
  connect?: (callback?: (err?: Error) => void) => Promise<void>;
  execute?: (query: string, params?: any[], options?: any) => Promise<any>;
}

// Based on postgres.js (`postgres`) v4 `Sql`, which is a tagged template
// function rather than an EventEmitter. v4 exposes `sql.stats`; v3 does not.
interface PostgresJsSql {
  (...args: any[]): unknown;
  options: {
    idle_timeout?: number | null; // In seconds
    database?: string | null;
    user?: string | ((...args: any[]) => unknown) | null;
    host?: readonly (string | null)[];
    port?: readonly (number | null)[];
  };
  stats?: { connections?: number };
}
/**
 * The database pool object. The supported pool types are:
 * - PostgreSQL (pg)
 * - MySQL2
 * - MariaDB
 * - MongoDB
 * - Redis (ioredis)
 * - Cassandra (cassandra-driver)
 * - postgres.js (postgres) v4 or later
 * - OTHER: This method uses duck-typing to detect the pool type. Respectively you can
 *   pass in any object with a compatible interface.
 */
export type DbPool =
  | PgPool
  | MySQLPool
  | MySQL2Pool
  | MariaDBPool
  | MongoDBPool
  | RedisPool
  | CassandraPool
  | PostgresJsSql;

// Every other supported pool is an object. postgres.js always fills in
// `idle_timeout`, even when it's unset. Read `options` instead of using `in`,
// which doesn't see through a Proxy around `sql` without a `has` trap.
function isPostgresJsSql(dbPool: DbPool): dbPool is PostgresJsSql {
  if (typeof dbPool !== 'function') return false;
  const { options } = dbPool as { options?: unknown };
  return (
    typeof options === 'object' && options !== null && 'idle_timeout' in options
  );
}

function getIdleTimeout(dbPool: DbPool): number {
  // postgres.js - idle_timeout is in seconds, default: null (no timeout)
  if (isPostgresJsSql(dbPool)) {
    return (dbPool.options.idle_timeout || 0) * 1000;
  }

  // PostgreSQL (pg) - default: 10000ms
  if ('options' in dbPool && dbPool.options) {
    if ('idleTimeoutMillis' in dbPool.options) {
      return typeof dbPool.options.idleTimeoutMillis === 'number'
        ? dbPool.options.idleTimeoutMillis
        : 10000;
    }

    // MongoDB - default: 0 (no timeout)
    if ('maxIdleTimeMS' in dbPool.options) {
      return typeof dbPool.options.maxIdleTimeMS === 'number'
        ? dbPool.options.maxIdleTimeMS
        : 0;
    }

    // Redis - default: 5000ms (options structure varies, use default)
    if ('status' in dbPool) {
      return 5000;
    }

    // Cassandra - default: 30000ms (simplified options, use default)
    if ('connect' in dbPool && 'execute' in dbPool) {
      return 30000;
    }
  }

  if ('config' in dbPool && dbPool.config) {
    // MySQL - default: 60000ms
    if ('connectionConfig' in dbPool.config && dbPool.config.connectionConfig) {
      return dbPool.config.connectionConfig.idleTimeout || 60000;
    }

    // MySQL2 & MariaDB - default: 60000ms
    if ('idleTimeout' in dbPool.config) {
      return typeof dbPool.config.idleTimeout === 'number'
        ? dbPool.config.idleTimeout
        : 60000;
    }
  }

  // OracleDB - default: 60000ms
  if ('poolTimeout' in dbPool) {
    return typeof dbPool.poolTimeout === 'number' ? dbPool.poolTimeout : 60000;
  }

  // SQLite - default: 0 (no timeout)
  if ('idleTimeout' in dbPool) {
    return typeof dbPool.idleTimeout === 'number' ? dbPool.idleTimeout : 0;
  }

  // Generic fallback - 10000ms
  return 10000;
}

// Only used when the runtime does not expose the invocation's actual deadline.
const fallbackDuration = 15 * 60 * 1000;

// Runs on every pg checkout, including during builds and prerenders, so it
// must not read the clock: Next.js Cache Components rejects `Date.now()`
// while prerendering. The fallback deadline is applied in
// `waitUntilIdleTimeout`, after its Vercel-runtime check.
function captureRequest() {
  const context = getContext();
  return {
    waitUntil: context.waitUntil?.bind(context),
    deadline: getDeadline()?.getTime(),
  };
}

type RequestContext = ReturnType<typeof captureRequest>;

interface IdleTimeout {
  timeout: ReturnType<typeof setTimeout>;
  resolve: () => void;
  waitUntil: NonNullable<RequestContext['waitUntil']>;
  deadline: number;
}

const idleTimeouts = new WeakMap<DbPool, IdleTimeout>();
const attachedPgPools = new WeakSet<PgPool>();

function trackPgRequests(pgPool: PgPool) {
  if (typeof pgPool.connect !== 'function') return;
  const requests = new WeakMap<object, RequestContext>();
  const connect = pgPool.connect.bind(pgPool);

  function connectWithContext(): Promise<object>;
  function connectWithContext(callback: PgConnectCallback): void;
  function connectWithContext(
    callback?: PgConnectCallback
  ): Promise<object> | void {
    const request = captureRequest();
    if (callback) {
      return connect(function (
        this: unknown,
        ...args: Parameters<PgConnectCallback>
      ) {
        const [error, client] = args;
        if (!error && client) requests.set(client, request);
        callback.apply(this, args);
      });
    }
    return connect().then(client => {
      requests.set(client, request);
      return client;
    });
  }

  pgPool.connect = connectWithContext;
  return requests;
}

function isVercelFunction() {
  // VERCEL_REGION is not set during builds, where we don't need to wait for
  // idle connections.
  return !!process.env.VERCEL_URL && !!process.env.VERCEL_REGION;
}

function waitUntilIdleTimeout(
  dbPool: DbPool,
  request: RequestContext | null = captureRequest()
) {
  if (!isVercelFunction()) {
    // We're not running in a Vercel function, so we don't need to wait for idle connections.
    return;
  }

  if (!request?.waitUntil) {
    console.warn('Pool release event triggered outside of request scope.');
    return;
  }

  let { waitUntil } = request;
  let deadline = request.deadline ?? Date.now() + fallbackDuration;
  const previous = idleTimeouts.get(dbPool);
  if (previous) {
    // Keep a live owner that can cover more of the pool's idle grace period.
    if (previous.deadline > deadline) {
      waitUntil = previous.waitUntil;
      deadline = previous.deadline;
    }
    clearTimeout(previous.timeout);
    previous.resolve();
  }

  // MongoDB prunes idle connections every 100ms and checks for idle time
  // strictly greater than maxIdleTimeMS. Allow an extra maintenance pass.
  const idleMargin =
    'options' in dbPool && dbPool.options && 'maxIdleTimeMS' in dbPool.options
      ? 200
      : 100;

  // Don't wait longer than the current invocation can run.
  const waitTime = Math.min(
    getIdleTimeout(dbPool) + idleMargin,
    Math.max(100, deadline - Date.now() - 1000)
  );
  const promise = new Promise<void>(resolve => {
    const timeout = setTimeout(() => {
      if (idleTimeouts.get(dbPool)?.timeout === timeout) {
        idleTimeouts.delete(dbPool);
      }
      resolve();

      if (DEBUG) {
        console.log(
          'Database pool idle timeout reached. Releasing connections.'
        );
      }
    }, waitTime);
    idleTimeouts.set(dbPool, { timeout, resolve, waitUntil, deadline });
  });

  waitUntil(promise);
}

// postgres.js v4 has no per-pool events. It publishes global
// `diagnostics_channel` events instead: a `postgres:query` tracing channel and
// a `postgres:pool` channel. Connection IDs are unique within the process, but
// pool events don't say which `Sql` instance they belong to, so we attribute a
// connection to attached pools by matching its first query's database, user,
// host, and port. Anything we can't compare is treated as a match, so the
// failure mode is waiting a little longer than needed, never too little.
interface PostgresJsQueryTrace {
  database?: string | null;
  user?: string | null;
  connection?: number | null;
  host?: string | null;
  port?: number | null;
}

interface PostgresJsPoolEvent {
  event?: string;
  connection?: number | null;
  database?: string | null;
}

interface PostgresJsConnection {
  pools: PostgresJsSql[];
  database: string | null | undefined;
  request: RequestContext;
}

type DiagnosticsChannel = {
  subscribe(name: string, listener: (message: unknown) => void): void;
  tracingChannel(name: string): {
    subscribe(subscribers: {
      start?: (message: PostgresJsQueryTrace) => void;
      asyncEnd?: (message: PostgresJsQueryTrace) => void;
    }): void;
  };
};

// Attached pools are held weakly, so pools the app drops can be collected.
const attachedPostgresJsPools = new Set<WeakRef<PostgresJsSql>>();
const postgresJsQueryRequests = new WeakMap<object, RequestContext>();
const postgresJsConnections = new Map<number, PostgresJsConnection>();
let postgresJsSubscribed = false;
let warnedAmbiguousPostgresJsPools = false;

function getDiagnosticsChannel(): DiagnosticsChannel | undefined {
  // Loaded lazily so that importing this module stays safe in runtimes
  // without Node.js built-ins, and bundlers don't see a static import.
  const dc = globalThis.process?.getBuiltinModule?.('node:diagnostics_channel');
  return typeof dc?.tracingChannel === 'function' ? dc : undefined;
}

function matchPostgresJsPools(trace: PostgresJsQueryTrace): PostgresJsSql[] {
  const matches: PostgresJsSql[] = [];
  for (const ref of attachedPostgresJsPools) {
    const sql = ref.deref();
    if (!sql) {
      attachedPostgresJsPools.delete(ref);
      continue;
    }
    // The pool that ran this query has the connection open. An ended pool,
    // or one that hasn't connected yet, has none.
    if (sql.stats?.connections === 0) continue;
    const { database, user, host, port } = sql.options;
    if (database !== trace.database) continue;
    // `user` can be a function in postgres.js, which traces report as null.
    if (trace.user != null && typeof user === 'string' && user !== trace.user) {
      continue;
    }
    // `host` is null for Unix sockets, and `port` can be null too. Like
    // postgres.js, use the first port for hosts without their own.
    if (
      trace.host != null &&
      Array.isArray(host) &&
      !host.some(
        (h, i) =>
          h === trace.host &&
          (trace.port == null ||
            !Array.isArray(port) ||
            (port[i] || port[0]) === trace.port)
      )
    ) {
      continue;
    }
    matches.push(sql);
  }
  return matches;
}

function holdPostgresJsConnection(info: PostgresJsConnection) {
  for (const pool of info.pools) {
    waitUntilIdleTimeout(pool, info.request);
  }
}

function subscribePostgresJs(dc: DiagnosticsChannel) {
  if (postgresJsSubscribed) return;
  postgresJsSubscribed = true;

  dc.tracingChannel('postgres:query').subscribe({
    // `start` runs in the request issuing the query, before the query has a
    // connection. Capture the request against the trace object. This runs
    // before any I/O, including in prerenders, so it must not read the clock.
    start(trace) {
      postgresJsQueryRequests.set(trace, captureRequest());
    },
    // `asyncEnd` runs in the socket's async context, which can belong to an
    // earlier request, but the trace now carries the connection ID. Move the
    // captured request onto that connection.
    asyncEnd(trace) {
      const request = postgresJsQueryRequests.get(trace);
      postgresJsQueryRequests.delete(trace);
      const { connection } = trace;
      if (connection == null || !request) return;

      let info = postgresJsConnections.get(connection);
      if (info) {
        info.request = request;
      } else {
        const pools = matchPostgresJsPools(trace);
        if (pools.length === 0) return;
        if (pools.length > 1 && !warnedAmbiguousPostgresJsPools) {
          warnedAmbiguousPostgresJsPools = true;
          console.warn(
            'Multiple attached postgres.js pools share the same database, user, host, and port. The function may stay alive longer than necessary.'
          );
        }
        info = { pools, database: trace.database, request };
        postgresJsConnections.set(connection, info);
      }

      // Most queries settle just before their connection reports `idle`, and
      // that `idle` holds for this request. A cursor settles after it, when
      // the `idle` has gone to the previous owner, so hold here as well.
      if (request.waitUntil) holdPostgresJsConnection(info);
    },
  });

  dc.subscribe('postgres:pool', message => {
    const { event, connection, database } = (message ??
      {}) as PostgresJsPoolEvent;
    if (connection == null) return;

    if (event === 'close') {
      postgresJsConnections.delete(connection);
      return;
    }

    // postgres.js also reports a connection idle when it first opens, before
    // it has run a query. We haven't seen it yet, so that event is ignored.
    if (event !== 'idle') return;
    const info = postgresJsConnections.get(connection);
    if (!info || info.database !== database) return;
    if (DEBUG) {
      console.log('postgres.js connection idle');
    }
    holdPostgresJsConnection(info);
  });
}

function attachPostgresJsPool(sql: PostgresJsSql) {
  for (const ref of attachedPostgresJsPools) {
    if (ref.deref() === sql) return;
  }
  // `sql.stats` and the diagnostics events both arrived in postgres.js 4.0.0.
  if (sql.stats === undefined) {
    throw new Error(
      'Unsupported postgres.js version. attachDatabasePool requires postgres.js v4 or later.'
    );
  }
  if (!sql.options.idle_timeout) {
    console.warn(
      'postgres.js pool has no idle_timeout set, so idle connections are never closed. Set idle_timeout to use attachDatabasePool.'
    );
    return;
  }
  // There's nothing to wait for outside a Vercel function. Not subscribing
  // there keeps builds, prerenders, and local servers on postgres.js's
  // untraced path, with none of our hooks on their queries.
  if (!isVercelFunction()) return;
  const dc = getDiagnosticsChannel();
  if (!dc) {
    console.warn(
      'attachDatabasePool could not load node:diagnostics_channel, which postgres.js support requires.'
    );
    return;
  }
  attachedPostgresJsPools.add(new WeakRef(sql));
  subscribePostgresJs(dc);
}

/**
 * Call this function right after creating a database pool with the database pool object
 * as argument.
 * This ensures that the current function instance stays alive long enough for
 * idle database connections to be removed from the pool.
 * For MongoDB idle connection cleanup, use `mongodb` 6.18.0 or later with a
 * positive `maxIdleTimeMS` and `minPoolSize: 0`.
 *
 * @param dbPool - The database pool object. The supported pool types are:
 * - PostgreSQL (pg)
 * - MySQL2
 * - MariaDB
 * - MongoDB
 * - Redis (ioredis)
 * - Cassandra (cassandra-driver)
 * - postgres.js (postgres) v4 or later, with `idle_timeout` set
 * - OTHER: This method uses duck-typing to detect the pool type. Respectively you can
 *   pass in any object with a compatible interface.
 *
 * @example
 * ```ts
 * const pgPool = new Pool({
 *   connectionString: process.env.DATABASE_URL,
 * });
 * attachDatabasePool(pgPool);
 * ```
 *
 * @example
 * ```ts
 * import postgres from 'postgres';
 *
 * const sql = postgres(process.env.DATABASE_URL, { idle_timeout: 5 });
 * attachDatabasePool(sql);
 * ```
 *
 * @experimental
 */
export function attachDatabasePool(dbPool: DbPool) {
  // postgres.js v4 - Listen for diagnostics_channel events
  if (isPostgresJsSql(dbPool)) {
    attachPostgresJsPool(dbPool);
    return;
  }

  // PostgreSQL, MySQL2, MariaDB - Listen for release events
  if (
    'on' in dbPool &&
    dbPool.on &&
    'options' in dbPool &&
    'idleTimeoutMillis' in dbPool.options!
  ) {
    // This is PgPool
    const pgPool = dbPool as PgPool;
    if (attachedPgPools.has(pgPool)) return;
    // Socket callbacks can retain a previous request's async context. Track
    // the request checking out each client instead of reading it on release.
    const requests = trackPgRequests(pgPool);
    pgPool.on!('release', (_error: unknown, client?: object) => {
      if (DEBUG) {
        console.log('Client released from pool');
      }
      const request = requests
        ? ((client && requests.get(client)) ?? null)
        : captureRequest();
      if (client) requests?.delete(client);
      waitUntilIdleTimeout(dbPool, request);
    });
    attachedPgPools.add(pgPool);
    return;
  } else if (
    'on' in dbPool &&
    dbPool.on &&
    'config' in dbPool &&
    dbPool.config &&
    'connectionConfig' in dbPool.config
  ) {
    // This is MySQLPool
    const mysqlPool = dbPool as MySQLPool;
    mysqlPool.on!('release', () => {
      if (DEBUG) {
        console.log('MySQL client released from pool');
      }
      waitUntilIdleTimeout(dbPool);
    });
    return;
  } else if (
    'on' in dbPool &&
    dbPool.on &&
    'config' in dbPool &&
    dbPool.config &&
    'idleTimeout' in dbPool.config
  ) {
    // This is MySQL2Pool or MariaDBPool
    const mysql2Pool = dbPool as MySQL2Pool | MariaDBPool;
    mysql2Pool.on!('release', () => {
      if (DEBUG) {
        console.log('MySQL2/MariaDB client released from pool');
      }
      waitUntilIdleTimeout(dbPool);
    });
    return;
  }

  // MongoDB - Listen for connection pool events
  if (
    'on' in dbPool &&
    dbPool.on &&
    'options' in dbPool &&
    dbPool.options &&
    'maxIdleTimeMS' in dbPool.options
  ) {
    const mongoPool = dbPool as MongoDBPool;
    // maxIdleTimeMS starts counting when the connection returns to the pool.
    mongoPool.on!('connectionCheckedIn', () => {
      if (DEBUG) {
        console.log('MongoDB connection checked in');
      }
      waitUntilIdleTimeout(dbPool);
    });
    return;
  }

  // Redis - Listen for connection events
  if (
    'on' in dbPool &&
    dbPool.on &&
    (('options' in dbPool && dbPool.options && 'socket' in dbPool.options) || 'status' in dbPool)
  ) {
    const redisPool = dbPool as RedisPool;
    redisPool.on!('end', () => {
      if (DEBUG) {
        console.log('Redis connection ended');
      }
      waitUntilIdleTimeout(dbPool);
    });
    return;
  }

  throw new Error('Unsupported database pool type');
}

/**
 * @deprecated Use attachDatabasePool instead.
 */
export const experimental_attachDatabasePool = attachDatabasePool;
