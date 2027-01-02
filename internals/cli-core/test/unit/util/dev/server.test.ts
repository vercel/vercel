import { Readable } from 'stream';
import { buffer } from 'node:stream/consumers';
import { createServer, request } from 'http';
import type { IncomingMessage, Server, ServerResponse } from 'http';
import type { AddressInfo } from 'net';
import { join } from 'path';
import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { frameworkList } from '@vercel/frameworks';
import { getVercelIgnore } from '@vercel/client';
import DevServer from '../../../../src/util/dev/server';
import output from '../../../../src/output-manager';
import {
  DEV_RESOURCE_TOKEN,
  listenOnDevResourcePort,
} from '../../../../src/util/dev/resource-servers';
import {
  DEV_RUNTIME_CACHE_API_PREFIX,
  RuntimeCacheStore,
  getDevRuntimeCacheEnv,
} from '../../../../src/util/dev/runtime-cache';

vi.mock('../../../../src/output-manager', () => ({
  default: {
    debug: vi.fn(),
    debugEnabled: false,
    log: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    prettyError: vi.fn(),
    time: vi.fn((_label: string, promise: Promise<unknown>) => promise),
  },
}));

describe('DevServer build filtering', () => {
  it('keeps `api/` builds for every framework runtime when services are not configured', () => {
    const server = new DevServer(process.cwd(), {});
    const shouldBuildInDev = (server as any).shouldBuildInDev as (build: {
      use: string;
      src?: string;
    }) => boolean;

    const frameworkRuntimes = new Set(
      frameworkList.map(f => f.useRuntime?.use).filter(Boolean)
    );

    expect(frameworkRuntimes.size).toBeGreaterThan(0);
    for (const use of frameworkRuntimes) {
      expect(
        shouldBuildInDev({ use: use as string, src: 'api/handler.rs' })
      ).toBe(true);
    }
  });

  it('filters framework builds that are not in the `api/` directory', () => {
    const server = new DevServer(process.cwd(), {});
    const shouldBuildInDev = (server as any).shouldBuildInDev as (build: {
      use: string;
      src?: string;
    }) => boolean;

    expect(shouldBuildInDev({ use: '@vercel/next', src: 'package.json' })).toBe(
      false
    );
    expect(shouldBuildInDev({ use: '@vercel/rust', src: 'src/main.rs' })).toBe(
      false
    );
  });

  it('keeps versioned `api/` builds with a leading "./" in `src`', () => {
    const server = new DevServer(process.cwd(), {});
    const shouldBuildInDev = (server as any).shouldBuildInDev as (build: {
      use: string;
      src?: string;
    }) => boolean;

    expect(
      shouldBuildInDev({ use: '@vercel/rust@1.4.0', src: './api/simple.rs' })
    ).toBe(true);
  });

  it('keeps the previous filtering behavior in services mode', () => {
    const server = new DevServer(process.cwd(), {
      services: [{ name: 'rust-api' }],
    } as any);
    const shouldBuildInDev = (server as any).shouldBuildInDev as (build: {
      use: string;
      src?: string;
    }) => boolean;

    expect(
      shouldBuildInDev({ use: '@vercel/rust', src: 'api/simple.rs' })
    ).toBe(false);
    expect(shouldBuildInDev({ use: '@vercel/node', src: 'api/date.js' })).toBe(
      true
    );
  });

  it('keeps only the top-level proxy build in services mode', async () => {
    const cwd = join(__dirname, '../../../fixtures/unit/commands/build/proxy');
    const server = new DevServer(cwd, {
      services: [{}],
    } as any);
    (server as any).sidecars = [];
    (server as any)._address = new URL('http://localhost:3000');
    // Deliberately not stubbing `validateVercelConfig`: the synthesized
    // `proxy` build used to trip its `proxy` + `builds` rule and exit.
    (server as any).exit = vi.fn(() => {
      throw new Error('`vc dev` exited while resolving the config');
    });
    (server as any).readJsonFile = vi.fn(async (name: string) => {
      if (name === 'package.json') {
        return null;
      }
      return {
        version: 2,
        projectSettings: { framework: 'services' },
        proxy: { entrypoint: 'proxy.ts', matcher: '/api/:func*' },
        services: {
          api: {
            root: '.',
            runtime: 'node',
            entrypoint: 'middleware.ts',
          },
        },
      };
    });

    const config = await server._getVercelConfig();

    expect(config.builds).toEqual([
      {
        src: 'proxy.ts',
        use: '@vercel/node@latest',
        config: {
          zeroConfig: true,
          middleware: true,
          middlewareRuntime: 'nodejs',
          middlewareMatcher: '/api/:func*',
        },
      },
    ]);
  });

  it('keeps the zero-config proxy build alongside detected builds', async () => {
    const cwd = join(__dirname, '../../../fixtures/unit/commands/build/proxy');
    const server = new DevServer(cwd, {} as any);
    (server as any).sidecars = [];
    (server as any)._address = new URL('http://localhost:3000');
    (server as any).exit = vi.fn(() => {
      throw new Error('`vc dev` exited while resolving the config');
    });
    (server as any).readJsonFile = vi.fn(async (name: string) => {
      if (name === 'package.json') {
        return null;
      }
      return {
        version: 2,
        proxy: { entrypoint: 'proxy.ts' },
      };
    });

    const config = await server._getVercelConfig();

    expect(config.builds).toContainEqual({
      src: 'proxy.ts',
      use: '@vercel/node@latest',
      config: {
        zeroConfig: true,
        middleware: true,
        middlewareRuntime: 'nodejs',
      },
    });
  });
});

describe('DevServer buildpack builds', () => {
  let cwd: string;

  beforeAll(async () => {
    // A Rack app the Ruby preset detects; with the buildpack flag on, project
    // detection routes it to a `@vercel/container` buildpack build.
    cwd = await mkdtemp(join(tmpdir(), 'vc-dev-ruby-buildpack-'));
    await writeFile(join(cwd, 'Gemfile'), 'source "https://rubygems.org"\n');
    await writeFile(join(cwd, 'config.ru'), 'run ->(_env) { [200, {}, []] }\n');
  });

  afterAll(async () => {
    await rm(cwd, { recursive: true, force: true });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function createServer(vercelConfig: Record<string, unknown>) {
    const server = new DevServer(cwd, {} as any);
    (server as any).sidecars = [];
    (server as any)._address = new URL('http://localhost:3000');
    (server as any).exit = vi.fn(() => {
      throw new Error('`vc dev` exited while resolving the config');
    });
    (server as any).readJsonFile = vi.fn(async (name: string) =>
      name === 'package.json' ? null : { version: 2, ...vercelConfig }
    );
    return server;
  }

  it('fails clearly when detection selects a buildpack build', async () => {
    vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_RUBY', '1');
    const server = createServer({ framework: 'ruby' });

    await expect(server._getVercelConfig()).rejects.toMatchObject({
      code: 'BUILDPACK_DEV_UNSUPPORTED',
      message: "`vercel dev` doesn't support Ruby projects yet.",
    });
    // The error propagates to the caller; config resolution never shuts the
    // server down itself, which would deadlock a request awaiting the config.
    expect((server as any).exit).not.toHaveBeenCalled();
  });

  it('rejects the shared config promise without leaving an unhandled rejection, then re-resolves after a fix', async () => {
    vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_RUBY', '1');
    const server = createServer({ framework: 'ruby' });

    // Two concurrent callers (a request and the watcher, say) share one
    // in-flight promise and both observe the rejection.
    const first = server.getVercelConfig();
    const second = server.getVercelConfig();
    expect(second).toBe(first);
    await expect(first).rejects.toMatchObject({
      code: 'BUILDPACK_DEV_UNSUPPORTED',
    });
    await expect(second).rejects.toMatchObject({
      code: 'BUILDPACK_DEV_UNSUPPORTED',
    });
    expect((server as any).exit).not.toHaveBeenCalled();

    // The next call re-resolves from scratch rather than replaying the cached
    // rejection: with the flag off the same project resolves to its legacy
    // Ruby build.
    vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_RUBY', undefined);
    const config = await server.getVercelConfig();
    expect(config.builds).toContainEqual(
      expect.objectContaining({
        src: 'config.ru',
        use: expect.stringMatching(/^@vercel\/ruby/),
      })
    );
  });

  it('reports a filesystem-event failure instead of crashing the process', async () => {
    const server = createServer({ framework: 'ruby' });
    const failure = new Error('config no longer resolves');
    (server as any).handleFilesystemEvents = vi.fn(async () => {
      throw failure;
    });
    (server as any).watchAggregationTimeout = 0;
    const prettyError = vi.mocked(output.prettyError);
    prettyError.mockClear();

    server.enqueueFsEvent('change', join(cwd, 'vercel.json'));
    await vi.waitFor(() => {
      expect(prettyError).toHaveBeenCalledWith(failure);
    });
    expect((server as any).handleFilesystemEvents).toHaveBeenCalledWith([
      { type: 'change', path: join(cwd, 'vercel.json') },
    ]);
  });

  it('fails even when the project has a Development Command', async () => {
    // A Development Command does not make the build runnable yet; support
    // for running the app through it comes later.
    vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_RUBY', '1');
    const server = createServer({
      framework: 'ruby',
      devCommand: 'bundle exec rackup -p $PORT',
    });

    await expect(server._getVercelConfig()).rejects.toMatchObject({
      code: 'BUILDPACK_DEV_UNSUPPORTED',
      message: "`vercel dev` doesn't support Ruby projects yet.",
    });
  });

  it('keeps the legacy Ruby runtime build when the buildpack flag is off', async () => {
    vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_RUBY', undefined);
    const server = createServer({ framework: 'ruby' });

    const config = await server._getVercelConfig();

    expect(config.builds).toContainEqual(
      expect.objectContaining({
        src: 'config.ru',
        use: expect.stringMatching(/^@vercel\/ruby/),
      })
    );
  });
});

describe('DevServer queue routes', () => {
  it('forwards the VQS idempotency key to the queue broker', async () => {
    const server = new DevServer(process.cwd(), {});
    const enqueue = vi.fn().mockReturnValue({ messageId: 'message-id' });
    (server as any).queueBroker = { enqueue };

    const req = Readable.from([
      Buffer.from('{"attempt":1}'),
    ]) as IncomingMessage;
    req.method = 'POST';
    req.headers = {
      'content-type': 'application/json',
      'vqs-idempotency-key': 'order-123',
      'vqs-retention-seconds': '120',
      'vqs-delay-seconds': '5',
    };
    const res = {
      writeHead: vi.fn(),
      end: vi.fn(),
    } as unknown as ServerResponse;

    await (server as any).handleQueuesRoute(req, res, '/api/v3/topic/orders');

    expect(enqueue).toHaveBeenCalledWith(
      'orders',
      Buffer.from('{"attempt":1}'),
      'application/json',
      {
        retentionSeconds: 120,
        delaySeconds: 5,
        idempotencyKey: 'order-123',
      }
    );
    expect(res.writeHead).toHaveBeenCalledWith(201, {
      'Content-Type': 'application/json',
      'Vqs-Message-Id': 'message-id',
    });
  });

  it('redirects duplicate message IDs to the original message ID', async () => {
    const server = new DevServer(process.cwd(), {});
    const getOriginalMessageIdForDuplicate = vi
      .fn()
      .mockReturnValue('original-message-id');
    const receiveById = vi.fn();
    (server as any).queueBroker = {
      getOriginalMessageIdForDuplicate,
      receiveById,
    };

    const req = Readable.from([]) as IncomingMessage;
    req.method = 'POST';
    req.headers = {};
    const res = {
      writeHead: vi.fn(),
      end: vi.fn(),
    } as unknown as ServerResponse;

    await (server as any).handleQueuesRoute(
      req,
      res,
      '/api/v3/topic/orders/consumer/worker/id/duplicate-message-id'
    );

    expect(getOriginalMessageIdForDuplicate).toHaveBeenCalledWith(
      'orders',
      'duplicate-message-id'
    );
    expect(receiveById).not.toHaveBeenCalled();
    expect(res.writeHead).toHaveBeenCalledWith(409, {
      'Content-Type': 'application/json',
    });
    expect(res.end).toHaveBeenCalledWith(
      JSON.stringify({
        error: 'This messageId was a duplicate - use originalMessageId instead',
        originalMessageId: 'original-message-id',
      })
    );
  });
});

describe('DevServer dedicated resource listeners', () => {
  it('serves Queues on its native API path', async () => {
    const server = new DevServer(process.cwd(), {});
    const enqueue = vi.fn().mockReturnValue({ messageId: 'message-id' });
    (server as any).queueBroker = { enqueue, stop: vi.fn() };
    const listener = await listenOnDevResourcePort(
      (server as any).queueServer,
      {
        name: 'Vercel Queues',
        flag: '--queue-port',
        defaultPort: 4782,
        port: 0,
      }
    );
    (server as any).queueOrigin = listener.origin;

    try {
      const response = await fetch(`${listener.origin}/api/v3/topic/orders`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${DEV_RESOURCE_TOKEN}`,
          'content-type': 'application/json',
        },
        body: '{"attempt":1}',
      });

      expect(response.status).toBe(201);
      expect(await response.json()).toEqual({ messageId: 'message-id' });
      expect(enqueue).toHaveBeenCalledWith(
        'orders',
        Buffer.from('{"attempt":1}'),
        'application/json',
        {
          retentionSeconds: undefined,
          delaySeconds: undefined,
          idempotencyKey: undefined,
        }
      );
    } finally {
      await server.stop();
    }
  });

  it('rejects missing credentials and DNS rebinding hosts', async () => {
    const server = new DevServer(process.cwd(), {});
    const enqueue = vi.fn();
    (server as any).queueBroker = { enqueue, stop: vi.fn() };
    const listener = await listenOnDevResourcePort(
      (server as any).queueServer,
      {
        name: 'Vercel Queues',
        flag: '--queue-port',
        defaultPort: 4782,
        port: 0,
      }
    );
    (server as any).queueOrigin = listener.origin;

    try {
      const unauthorized = await fetch(
        `${listener.origin}/api/v3/topic/orders`,
        { method: 'POST', body: '{}' }
      );
      expect(unauthorized.status).toBe(401);

      const requestStatus = (host: string) =>
        new Promise<number>((resolve, reject) => {
          const req = request(
            {
              hostname: '127.0.0.1',
              port: listener.port,
              path: '/api/v3/topic/orders',
              method: 'POST',
              headers: {
                authorization: `Bearer ${DEV_RESOURCE_TOKEN}`,
                host,
              },
            },
            res => {
              res.resume();
              resolve(res.statusCode || 0);
            }
          );
          req.once('error', reject);
          req.end('{}');
        });

      await expect(requestStatus('attacker.example')).resolves.toBe(403);
      await expect(
        requestStatus(`localhost:${listener.port}/path`)
      ).resolves.toBe(403);
      await expect(
        requestStatus(`localhost:${listener.port + 1}`)
      ).resolves.toBe(403);
      expect(enqueue).not.toHaveBeenCalled();
    } finally {
      await server.stop();
    }
  });

  it('shares Runtime Cache state with the authenticated container alias', async () => {
    const server = new DevServer(process.cwd(), {});
    (server as any).runtimeCache = new RuntimeCacheStore();
    const listener = await listenOnDevResourcePort(
      (server as any).runtimeCacheServer,
      {
        name: 'Runtime Cache',
        flag: '--runtime-cache-port',
        defaultPort: 4783,
        port: 0,
      }
    );
    (server as any).runtimeCacheOrigin = listener.origin;

    try {
      const setResponse = await fetch(
        `${listener.origin}/v1/suspense-cache/products`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${DEV_RESOURCE_TOKEN}` },
          body: '{"count":1}',
        }
      );
      expect(setResponse.status).toBe(200);

      const req = Readable.from([]) as IncomingMessage;
      req.method = 'GET';
      req.url = `/_svc/_cache/${(server as any).resourceProxyToken}/v1/suspense-cache/products`;
      req.headers = {
        authorization: `Bearer ${DEV_RESOURCE_TOKEN}`,
      };
      (server as any).buildMatches.set('container', {
        builderWithPkg: { pkg: { name: '@vercel/container' } },
      });
      const res = {
        writeHead: vi.fn(),
        end: vi.fn(),
      } as unknown as ServerResponse;

      await server.serveProjectAsNowV2(req, res, 'request-id', {
        version: 2,
      } as any);

      expect(res.writeHead).toHaveBeenCalledWith(200, expect.anything());
      expect((res.end as any).mock.calls[0][0].toString()).toBe('{"count":1}');
    } finally {
      await server.stop();
    }
  });

  it.each([
    '/_svc/_queues/test-proxy-token/api/v3/topic/orders',
    '/_svc/_cache/test-proxy-token/v1/suspense-cache/products',
  ])('requires authorization on container alias %s', async requestUrl => {
    const server = new DevServer(process.cwd(), {});
    (server as any).resourceProxyToken = 'test-proxy-token';
    (server as any).queueBroker = { stop: vi.fn() };
    (server as any).runtimeCache = new RuntimeCacheStore();
    (server as any).buildMatches.set('container', {
      builderWithPkg: { pkg: { name: '@vercel/container' } },
    });
    const req = Readable.from([]) as IncomingMessage;
    req.method = 'GET';
    req.url = requestUrl;
    req.headers = {};
    const res = {
      writeHead: vi.fn(),
      end: vi.fn(),
    } as unknown as ServerResponse;

    await server.serveProjectAsNowV2(req, res, 'request-id', {
      version: 2,
    } as any);

    expect(res.writeHead).toHaveBeenCalledWith(401, {
      'WWW-Authenticate': 'Bearer',
    });
    await server.stop();
  });

  it('provides authenticated proxy configuration to container builders', () => {
    const server = new DevServer(process.cwd(), {});
    (server as any)._address = new URL('http://localhost:3000');
    (server as any).queueOrigin = 'http://127.0.0.1:4782';
    (server as any).runtimeCacheOrigin = 'http://127.0.0.1:4783';
    (server as any).resourceProxyToken = 'test-proxy-token';
    (server as any).schedulesOrigin = 'http://127.0.0.1:4784';

    const env = (server as any).getBuilderDevEnv(
      { builderWithPkg: { pkg: { name: '@vercel/container' } } },
      {
        VERCEL_QUEUE_BASE_URL: 'http://127.0.0.1:4782',
        VERCEL_SCHEDULE_BASE_URL: 'https://remote.invalid',
        VERCEL_SCHEDULE_TOKEN: 'remote-token',
        VERCEL_QUEUE_TOKEN: DEV_RESOURCE_TOKEN,
        VERCEL_REGION: 'dev1',
        RUNTIME_CACHE_ENDPOINT: 'http://127.0.0.1:4783/v1/suspense-cache/',
        RUNTIME_CACHE_HEADERS: JSON.stringify({
          authorization: `Bearer ${DEV_RESOURCE_TOKEN}`,
        }),
      }
    );

    expect(env).toMatchObject({
      VERCEL_QUEUE_BASE_URL:
        'http://localhost:3000/_svc/_queues/test-proxy-token',
      VERCEL_SCHEDULE_BASE_URL:
        'http://host.docker.internal:3000/_svc/_schedules/test-proxy-token',
      VERCEL_SCHEDULE_TOKEN: DEV_RESOURCE_TOKEN,
      VERCEL_SCHEDULE_DEV_API_VERSION: '1',
      VERCEL_QUEUE_TOKEN: DEV_RESOURCE_TOKEN,
      RUNTIME_CACHE_ENDPOINT:
        'http://localhost:3000/_svc/_cache/test-proxy-token/v1/suspense-cache/',
      RUNTIME_CACHE_HEADERS: JSON.stringify({
        authorization: `Bearer ${DEV_RESOURCE_TOKEN}`,
      }),
    });
  });
});

describe('DevServer Runtime Cache routes', () => {
  const ITEM_PATH = `${DEV_RUNTIME_CACHE_API_PREFIX}products$abc123`;

  function createServer() {
    const server = new DevServer(process.cwd(), {});
    const store = new RuntimeCacheStore();
    (server as any).runtimeCache = store;
    return { server, store };
  }

  function createRequest(
    method: string,
    urlPath: string,
    body: string = '',
    headers: Record<string, string> = {}
  ) {
    const req = Readable.from(
      body ? [Buffer.from(body)] : []
    ) as IncomingMessage;
    req.method = method;
    req.url = urlPath;
    req.headers = headers;
    return req;
  }

  function createResponse() {
    return {
      writeHead: vi.fn(),
      end: vi.fn(),
    } as unknown as ServerResponse;
  }

  async function call(
    server: DevServer,
    method: string,
    urlPath: string,
    body?: string,
    headers?: Record<string, string>
  ) {
    const res = createResponse();
    await (server as any).handleRuntimeCacheRoute(
      createRequest(method, urlPath, body, headers),
      res,
      urlPath.split('?')[0]
    );
    return res;
  }

  it('stores a value that a later read returns unchanged', async () => {
    const { server, store } = createServer();

    const setRes = await call(server, 'POST', ITEM_PATH, '{"count":1}', {
      'x-vercel-revalidate': '60',
      'x-vercel-cache-tags': 'products,home',
      'x-vercel-cache-item-name': 'product-count',
    });
    expect(setRes.writeHead).toHaveBeenCalledWith(200, {
      'Content-Type': 'application/json',
    });

    const getRes = await call(server, 'GET', ITEM_PATH);
    expect(getRes.writeHead).toHaveBeenCalledWith(200, {
      'Content-Type': 'application/json',
      'Content-Length': 11,
      'x-vercel-cache-state': 'fresh',
      'x-vercel-cache-tags': 'products,home',
      Age: '0',
    });
    expect((getRes.end as any).mock.calls[0][0].toString()).toBe('{"count":1}');

    store.stop();
  });

  it('responds 404 for keys that were never written', async () => {
    const { server, store } = createServer();

    const res = await call(server, 'GET', ITEM_PATH);

    expect(res.writeHead).toHaveBeenCalledWith(404);
    store.stop();
  });

  it('deletes a key', async () => {
    const { server, store } = createServer();
    await call(server, 'POST', ITEM_PATH, '"value"');

    const deleteRes = await call(server, 'DELETE', ITEM_PATH);
    expect(deleteRes.writeHead).toHaveBeenCalledWith(200, {
      'Content-Type': 'application/json',
    });

    const getRes = await call(server, 'GET', ITEM_PATH);
    expect(getRes.writeHead).toHaveBeenCalledWith(404);
    store.stop();
  });

  it('expires tags', async () => {
    const { server, store } = createServer();
    await call(server, 'POST', ITEM_PATH, '"value"', {
      'x-vercel-cache-tags': 'products',
    });

    const revalidateRes = await call(
      server,
      'POST',
      `${DEV_RUNTIME_CACHE_API_PREFIX}revalidate?tags=products,home`
    );
    expect(revalidateRes.writeHead).toHaveBeenCalledWith(200, {
      'Content-Type': 'application/json',
    });

    const getRes = await call(server, 'GET', ITEM_PATH);
    expect(getRes.writeHead).toHaveBeenCalledWith(404);
    store.stop();
  });

  it('preserves equals signs in revalidated tags', async () => {
    const { server, store } = createServer();
    await call(server, 'POST', ITEM_PATH, '"value"', {
      'x-vercel-cache-tags': 'category=products',
    });

    await call(
      server,
      'POST',
      `${DEV_RUNTIME_CACHE_API_PREFIX}revalidate?tags=category=products`
    );

    const getRes = await call(server, 'GET', ITEM_PATH);
    expect(getRes.writeHead).toHaveBeenCalledWith(404);
    store.stop();
  });

  it('expires a single item by id', async () => {
    const { server, store } = createServer();
    await call(server, 'POST', ITEM_PATH, '"value"');

    await call(
      server,
      'POST',
      `${DEV_RUNTIME_CACHE_API_PREFIX}revalidate?itemId=products%24abc123`
    );

    const getRes = await call(server, 'GET', ITEM_PATH);
    expect(getRes.writeHead).toHaveBeenCalledWith(404);
    store.stop();
  });

  it('rejects a revalidate request without tags or an item id', async () => {
    const { server, store } = createServer();

    const res = await call(
      server,
      'POST',
      `${DEV_RUNTIME_CACHE_API_PREFIX}revalidate`
    );

    expect(res.writeHead).toHaveBeenCalledWith(400, {
      'Content-Type': 'application/json',
    });
    store.stop();
  });

  it('treats an escaped key as the same entry as an unescaped one', async () => {
    const { server, store } = createServer();
    await call(server, 'POST', ITEM_PATH, '"value"');

    const res = await call(
      server,
      'GET',
      `${DEV_RUNTIME_CACHE_API_PREFIX}products%24abc123`
    );

    expect(res.writeHead).toHaveBeenCalledWith(200, expect.anything());
    store.stop();
  });

  it('rejects a malformed key instead of throwing', async () => {
    const { server, store } = createServer();

    const res = await call(
      server,
      'GET',
      `${DEV_RUNTIME_CACHE_API_PREFIX}bad%zz`
    );

    expect(res.writeHead).toHaveBeenCalledWith(400, {
      'Content-Type': 'application/json',
    });
    store.stop();
  });

  it.each([
    '-1',
    '1.5',
    'not-a-number',
    'true',
  ])('rejects invalid revalidate value %s', async revalidate => {
    const { server, store } = createServer();

    const res = await call(server, 'POST', ITEM_PATH, '"value"', {
      'x-vercel-revalidate': revalidate,
    });

    expect(res.writeHead).toHaveBeenCalledWith(400, {
      'Content-Type': 'application/json',
    });
    expect(store.get('products$abc123')).toBe(null);
    store.stop();
  });

  it('does not store values with a zero revalidate value', async () => {
    const { server, store } = createServer();

    const res = await call(server, 'POST', ITEM_PATH, '"value"', {
      'x-vercel-revalidate': '0',
    });

    expect(res.writeHead).toHaveBeenCalledWith(200, {
      'Content-Type': 'application/json',
    });
    expect(store.get('products$abc123')).toBe(null);
    store.stop();
  });

  it('accepts Infinity as a one-year revalidate value', async () => {
    const { server, store } = createServer();

    const res = await call(server, 'POST', ITEM_PATH, '"value"', {
      'x-vercel-revalidate': 'Infinity',
    });

    expect(res.writeHead).toHaveBeenCalledWith(200, {
      'Content-Type': 'application/json',
    });
    expect(store.get('products$abc123')).not.toBe(null);
    store.stop();
  });

  it('treats an empty revalidate value as absent', async () => {
    const { server, store } = createServer();

    const res = await call(server, 'POST', ITEM_PATH, '"value"', {
      'x-vercel-revalidate': '',
    });

    expect(res.writeHead).toHaveBeenCalledWith(200, {
      'Content-Type': 'application/json',
    });
    expect(store.get('products$abc123')).not.toBe(null);
    store.stop();
  });

  it('rejects values larger than the deployed cache limit', async () => {
    const { server, store } = createServer();

    const res = await call(
      server,
      'POST',
      ITEM_PATH,
      'x'.repeat(2 * 1024 * 1024 + 1)
    );

    expect(res.writeHead).toHaveBeenCalledWith(413, {
      'Content-Type': 'application/json',
    });
    expect(store.get('products$abc123')).toBe(null);
    store.stop();
  });

  it('responds 503 before the store is created', async () => {
    const server = new DevServer(process.cwd(), {});

    const res = await call(server, 'GET', ITEM_PATH);

    expect(res.writeHead).toHaveBeenCalledWith(503);
  });
});

describe('DevServer Runtime Cache environment', () => {
  it('points Queue clients at the dedicated local listener', () => {
    const server = new DevServer(process.cwd(), {});
    (server as any).queueOrigin = 'http://127.0.0.1:4782';

    expect((server as any).getDevQueueEnv()).toMatchObject({
      VERCEL_QUEUE_BASE_URL: 'http://127.0.0.1:4782',
      VERCEL_QUEUE_TOKEN: 'vc-dev-token',
    });
    expect(
      (server as any).getDevQueueEnv().VERCEL_HAS_WORKER_SERVICES
    ).toBeUndefined();
  });

  it('points functions at the dev server store', () => {
    const server = new DevServer(process.cwd(), {});
    (server as any)._address = new URL('http://localhost:3000');
    (server as any).runtimeCacheOrigin = 'http://127.0.0.1:4783';

    const env = (server as any).getDevRuntimeCacheEnv({});

    expect(env).toEqual(
      getDevRuntimeCacheEnv(
        'http://127.0.0.1:4783',
        DEV_RUNTIME_CACHE_API_PREFIX
      ) as Record<string, string>
    );
  });

  it('leaves a developer-configured cache endpoint alone', () => {
    const server = new DevServer(process.cwd(), {});
    (server as any)._address = new URL('http://localhost:3000');
    (server as any).runtimeCacheOrigin = 'http://127.0.0.1:4783';

    const env = (server as any).getDevRuntimeCacheEnv({
      RUNTIME_CACHE_ENDPOINT: 'https://cache.example.com/v1/suspense-cache/',
    });

    expect(env).toEqual({});
  });

  it('injects nothing before the dev server has an address', () => {
    const server = new DevServer(process.cwd(), {});

    expect((server as any).getDevRuntimeCacheEnv({})).toEqual({});
  });

  it('passes a cache endpoint exported in the shell to functions', () => {
    const server = new DevServer(process.cwd(), {});
    (server as any)._address = new URL('http://localhost:3000');
    (server as any).runtimeCacheOrigin = 'http://127.0.0.1:4783';
    vi.stubEnv(
      'RUNTIME_CACHE_ENDPOINT',
      'https://cache.example.com/v1/suspense-cache/'
    );
    vi.stubEnv(
      'RUNTIME_CACHE_HEADERS',
      JSON.stringify({ authorization: 'Bearer custom-token' })
    );

    try {
      expect((server as any).getDevRuntimeCacheEnv({})).toEqual({
        RUNTIME_CACHE_ENDPOINT: 'https://cache.example.com/v1/suspense-cache/',
        RUNTIME_CACHE_HEADERS: JSON.stringify({
          authorization: 'Bearer custom-token',
        }),
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('adds the cache endpoint to the function run environment', async () => {
    const cwd = join(__dirname, '../../../fixtures/unit/commands/build/proxy');
    const server = new DevServer(cwd, {} as any);
    (server as any).sidecars = [];
    (server as any)._address = new URL('http://localhost:3000');
    (server as any).runtimeCacheOrigin = 'http://127.0.0.1:4783';
    (server as any).exit = vi.fn(() => {
      throw new Error('`vc dev` exited while resolving the config');
    });
    (server as any).readJsonFile = vi.fn(async (name: string) =>
      name === 'package.json' ? null : { version: 2 }
    );

    await server._getVercelConfig();

    expect((server as any).envConfigs.runEnv).toMatchObject(
      getDevRuntimeCacheEnv(
        'http://127.0.0.1:4783',
        DEV_RUNTIME_CACHE_API_PREFIX
      )
    );
  });
});

describe('DevServer watcher ignore filtering', () => {
  const tmpDirs: string[] = [];

  afterAll(async () => {
    await Promise.all(
      tmpDirs.map(dir => rm(dir, { recursive: true, force: true }))
    );
  });

  // Builds the same filter `_start()` installs, so these assertions exercise
  // the real default ignore list rather than a stub.
  async function setupServer(files: Record<string, string> = {}) {
    const cwd = await mkdtemp(join(tmpdir(), 'vc-dev-watcher-'));
    tmpDirs.push(cwd);

    for (const [name, contents] of Object.entries(files)) {
      await writeFile(join(cwd, name), contents);
    }

    const server = new DevServer(cwd, {});
    const { isIgnored } = await getVercelIgnore(cwd);
    (server as any).filter = (path: string) => !isIgnored(path);

    return {
      cwd,
      isIgnored: (fsPath: string): boolean =>
        (server as any).isWatcherIgnored(fsPath),
    };
  }

  it('ignores the Cargo target directory in a Rust project', async () => {
    const { cwd, isIgnored } = await setupServer({ 'Cargo.toml': '' });

    // `/target` is anchored, so it only fires once the path is relativized
    expect(isIgnored(join(cwd, 'target'))).toBe(true);
    expect(isIgnored(join(cwd, 'target', 'debug', 'my-server'))).toBe(true);
    expect(isIgnored(join(cwd, 'src', 'main.rs'))).toBe(false);
  });

  it('does not ignore nested directories named `target`', async () => {
    const { cwd, isIgnored } = await setupServer({ 'Cargo.toml': '' });

    // An unanchored `target` pattern would sweep these up as well
    expect(isIgnored(join(cwd, 'src', 'target', 'mod.rs'))).toBe(false);
    expect(isIgnored(join(cwd, 'crates', 'app', 'target'))).toBe(false);
  });

  it('ignores the target directory of a Cargo crate in a subdirectory', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'vc-dev-watcher-'));
    tmpDirs.push(cwd);
    await mkdir(join(cwd, 'services', 'api'), { recursive: true });
    await writeFile(join(cwd, 'services', 'api', 'Cargo.toml'), '');
    const server = new DevServer(cwd, {});
    const { isIgnored } = await getVercelIgnore(cwd);
    (server as any).filter = (path: string) => !isIgnored(path);
    const isWatcherIgnored = (fsPath: string): boolean =>
      (server as any).isWatcherIgnored(fsPath);

    expect(isWatcherIgnored(join(cwd, 'services', 'api', 'target'))).toBe(true);
    expect(
      isWatcherIgnored(join(cwd, 'services', 'api', 'target', 'debug', 'api'))
    ).toBe(true);
    expect(
      isWatcherIgnored(join(cwd, 'services', 'api', 'src', 'main.rs'))
    ).toBe(false);
    expect(isWatcherIgnored(join(cwd, 'services', 'web', 'target'))).toBe(
      false
    );
  });

  it('does not add a target rule for projects without a Cargo.toml', async () => {
    const { cwd, isIgnored } = await setupServer();

    expect(isIgnored(join(cwd, 'target', 'debug', 'my-server'))).toBe(false);
  });

  it('honors anchored patterns from a .vercelignore', async () => {
    const { cwd, isIgnored } = await setupServer({
      '.vercelignore': '/dist\n',
    });

    expect(isIgnored(join(cwd, 'dist', 'bundle.js'))).toBe(true);
    // Anchoring is preserved: only the root-level `dist` is ignored
    expect(isIgnored(join(cwd, 'src', 'dist', 'bundle.js'))).toBe(false);
  });

  it('never ignores the watch root itself', async () => {
    const { cwd, isIgnored } = await setupServer({ 'Cargo.toml': '' });

    expect(isIgnored(cwd)).toBe(false);
  });

  it('keeps ignoring unanchored defaults at any depth', async () => {
    const { cwd, isIgnored } = await setupServer();

    expect(isIgnored(join(cwd, 'node_modules'))).toBe(true);
    expect(isIgnored(join(cwd, 'node_modules', 'foo', 'index.js'))).toBe(true);
    expect(isIgnored(join(cwd, 'packages', 'app', 'node_modules'))).toBe(true);
    expect(isIgnored(join(cwd, '.git', 'HEAD'))).toBe(true);
    expect(isIgnored(join(cwd, 'api', 'index.js'))).toBe(false);
  });
});

describe('DevServer chained middleware rewrites', () => {
  const openServers: Server[] = [];

  afterEach(async () => {
    while (openServers.length > 0) {
      const srv = openServers.pop()!;
      await new Promise<void>(resolve => srv.close(() => resolve()));
    }
  });

  async function listen(
    handler: (req: IncomingMessage, res: ServerResponse) => void
  ): Promise<{ port: number; origin: string }> {
    const srv = createServer(handler);
    openServers.push(srv);
    await new Promise<void>(resolve => srv.listen(0, '127.0.0.1', resolve));
    const { port } = srv.address() as AddressInfo;
    return { port, origin: `http://127.0.0.1:${port}` };
  }

  let nextPid = 900001;

  function makeMiddlewareMatch(
    src: string,
    port: number,
    options: {
      matcher?: (requestUrl: string) => boolean;
      matcherCalls?: string[];
    } = {}
  ) {
    return {
      src,
      entrypoint: src,
      config: { middleware: true },
      buildResults: new Map(),
      builderWithPkg: {
        pkg: { name: '@vercel/node' },
        builder: {
          version: 3,
          startDevServer: vi.fn(async ({ meta }: { meta?: any }) => {
            const reqUrl = String(meta?.requestUrl ?? '');
            options.matcherCalls?.push(reqUrl);
            if (options.matcher && !options.matcher(reqUrl)) {
              return null;
            }
            return {
              port,
              pid: nextPid++,
              shutdown: vi.fn(),
            };
          }),
        },
      },
    };
  }

  async function createHarness(
    configure: (devOrigin: string, server: DevServer) => Promise<void> | void
  ) {
    const server = new DevServer(process.cwd(), {});
    (server as any).updateBuildMatches = vi.fn().mockResolvedValue(undefined);
    (server as any).killBuilderDevServer = vi.fn();
    (server as any).files = {};
    (server as any).envConfigs = { runEnv: {}, buildEnv: {} };
    (server as any).queueOrigin = 'http://127.0.0.1:4782';
    (server as any).runtimeCacheOrigin = 'http://127.0.0.1:4783';
    (server as any).resourceProxyToken = 'test-proxy-token';
    (server as any).schedulesOrigin = 'http://127.0.0.1:4784';

    const { origin } = await listen((req, res) => {
      void server.serveProjectAsNowV2(req, res, 'request-id', {
        version: 2,
      } as any);
    });
    (server as any)._address = new URL(origin);

    await configure(origin, server);
    return { origin, server };
  }

  it.each(['POST', 'PUT', 'PATCH'])(
    'passes the original %s bytes to middleware and the proxied app',
    async method => {
      const payload = Buffer.from([0, 1, 255, 128, 10]);
      const seen: Buffer[] = [];
      const middleware = await listen(async (req, res) => {
        seen.push(await buffer(req));
        res.writeHead(200, { 'x-middleware-next': '1' });
        res.end();
      });
      const app = await listen(async (req, res) => {
        res.end(await buffer(req));
      });
      const { origin } = await createHarness((_origin, server) => {
        (server as any).devProcessOrigin = app.origin;
        for (const name of ['first', 'second']) {
          (server as any).buildMatches.set(
            name,
            makeMiddlewareMatch(name, middleware.port)
          );
        }
      });

      const response = await fetch(`${origin}/submit`, {
        method,
        body: payload,
      });
      expect(response.status).toBe(200);
      expect(Buffer.from(await response.arrayBuffer())).toEqual(payload);
      expect(seen).toEqual([payload, payload]);
    }
  );

  it('keeps concurrent bodies separate across rewrites and skipped middleware', async () => {
    const middleware = await listen(async (req, res) => {
      const body = await buffer(req);
      res.writeHead(200, {
        'x-middleware-rewrite': '/received/' + body.toString('hex'),
      });
      res.end();
    });
    const app = await listen(async (req, res) => {
      res.end(req.url + ':' + (await buffer(req)).toString('hex'));
    });
    const { origin } = await createHarness((_origin, server) => {
      (server as any).devProcessOrigin = app.origin;
      (server as any).buildMatches.set(
        'mw',
        makeMiddlewareMatch('mw.ts', middleware.port, {
          matcher: url => url === '/submit',
        })
      );
    });

    const send = async (path: string, body: string) => {
      const response = await fetch(origin + path, { method: 'POST', body });
      return response.text();
    };
    expect(
      await Promise.all([
        send('/submit', 'a'),
        send('/submit', 'bc'),
        send('/skip', 'd'),
      ])
    ).toEqual(['/received/61:61', '/received/6263:6263', '/skip:64']);
  });

  it('reuses the middleware body when invoking a built function', async () => {
    const middleware = await listen(async (req, res) => {
      await buffer(req);
      res.writeHead(200, { 'x-middleware-next': '1' });
      res.end();
    });
    const { origin } = await createHarness((_origin, server) => {
      (server as any).buildMatches.set(
        'mw',
        makeMiddlewareMatch('mw.ts', middleware.port)
      );
      (server as any).buildMatches.set('submit', {
        src: 'submit',
        entrypoint: 'submit',
        config: {},
        buildResults: new Map(),
        buildOutput: {
          submit: {
            type: 'Lambda',
            fn: async ({ body }: { body: string }) => ({
              statusCode: 200,
              encoding: 'base64',
              body: JSON.parse(body).body,
            }),
          },
        },
        builderWithPkg: {
          pkg: { name: '@vercel/node' },
          builder: { version: 2 },
        },
      });
    });

    const response = await fetch(`${origin}/submit`, {
      method: 'POST',
      body: 'hello',
    });
    expect(await response.text()).toBe('hello');
  });

  it('forwards a chunked request to middleware that responds directly', async () => {
    const middleware = await listen(async (req, res) => {
      res.end(await buffer(req));
    });
    const { origin } = await createHarness((_origin, server) => {
      (server as any).buildMatches.set(
        'echo',
        makeMiddlewareMatch('echo.ts', middleware.port)
      );
    });

    const result = await new Promise<Buffer>((resolve, reject) => {
      const req = request(origin, { method: 'POST' }, res => {
        buffer(res).then(resolve, reject);
      });
      req.once('error', reject);
      req.write('hello=');
      req.end('world');
    });
    expect(result.toString()).toBe('hello=world');
  });

  it('matches and invokes later middleware on a relative rewrite destination', async () => {
    const mw1 = await listen((_req, res) => {
      res.writeHead(200, {
        'x-middleware-rewrite': '/admin/secret?from=mw1',
      });
      res.end();
    });
    const mw2InvokedUrls: string[] = [];
    const mw2 = await listen((req, res) => {
      mw2InvokedUrls.push(req.url || '');
      res.writeHead(403, { 'content-type': 'text/plain' });
      res.end('blocked by admin guard');
    });
    const mw2MatcherCalls: string[] = [];

    const { origin } = await createHarness((_origin, server) => {
      (server as any).buildMatches.set(
        'mw1',
        makeMiddlewareMatch('mw1.ts', mw1.port)
      );
      (server as any).buildMatches.set(
        'mw2',
        makeMiddlewareMatch('mw2.ts', mw2.port, {
          matcher: reqUrl =>
            new URL(reqUrl, 'http://localhost').pathname.startsWith('/admin/'),
          matcherCalls: mw2MatcherCalls,
        })
      );
      (server as any).buildMatches.set('admin/secret', {
        src: 'admin/secret',
        entrypoint: 'admin/secret',
        config: {},
        buildResults: new Map(),
        buildOutput: {
          'admin/secret': {
            type: 'FileBlob',
            data: Buffer.from('secret data'),
            contentType: 'text/plain',
          },
        },
        builderWithPkg: {
          pkg: { name: '@vercel/static' },
          builder: { version: 2 },
        },
      });
    });

    const response = await fetch(`${origin}/public?orig=1`);
    expect(response.status).toBe(403);
    expect(await response.text()).toBe('blocked by admin guard');
    expect(mw2MatcherCalls).toEqual(['/admin/secret?from=mw1']);
    expect(mw2InvokedUrls).toEqual(['/admin/secret?from=mw1']);
  });

  it('does not fall back to the original path on matcher miss and preserves function req.url pathname', async () => {
    const mw1 = await listen((_req, res) => {
      res.writeHead(200, {
        'x-middleware-rewrite': '/api/secret?from=mw1',
      });
      res.end();
    });
    const mw2InvokedUrls: string[] = [];
    const mw2 = await listen((req, res) => {
      mw2InvokedUrls.push(req.url || '');
      res.writeHead(403);
      res.end('unexpected original-path guard');
    });
    const mw2MatcherCalls: string[] = [];

    const fnInvokedUrls: string[] = [];
    const fnServer = await listen((req, res) => {
      fnInvokedUrls.push(req.url || '');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ url: req.url }));
    });

    const { origin } = await createHarness((_origin, server) => {
      (server as any).buildMatches.set(
        'mw1',
        makeMiddlewareMatch('mw1.ts', mw1.port)
      );
      (server as any).buildMatches.set(
        'mw2',
        makeMiddlewareMatch('mw2.ts', mw2.port, {
          matcher: reqUrl =>
            new URL(reqUrl, 'http://localhost').pathname === '/public',
          matcherCalls: mw2MatcherCalls,
        })
      );
      (server as any).buildMatches.set('api/secret', {
        src: 'api/secret.js',
        entrypoint: 'api/secret.js',
        config: {},
        buildResults: new Map(),
        builderWithPkg: {
          pkg: { name: '@vercel/node' },
          builder: {
            version: 3,
            shouldServe: ({ requestPath }: { requestPath: string }) =>
              requestPath === 'api/secret',
            startDevServer: vi.fn(async () => ({
              port: fnServer.port,
              pid: nextPid++,
              shutdown: vi.fn(),
            })),
          },
        },
      });
    });

    const response = await fetch(`${origin}/public?orig=1`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ url: '/public?from=mw1' });
    // Matcher was evaluated once against the destination, never retried with /public.
    expect(mw2MatcherCalls).toEqual(['/api/secret?from=mw1']);
    expect(mw2InvokedUrls).toEqual([]);
    expect(fnInvokedUrls).toEqual(['/public?from=mw1']);
  });

  it('resolves chained relative rewrites against the previous destination for both middleware and routing', async () => {
    const mw1 = await listen((_req, res) => {
      res.writeHead(200, {
        'x-middleware-rewrite': '/admin/page?a=1',
      });
      res.end();
    });
    const mw2 = await listen((_req, res) => {
      res.writeHead(200, {
        'x-middleware-rewrite': '?tab=2',
      });
      res.end();
    });
    const mw3InvokedUrls: string[] = [];
    const mw3 = await listen((req, res) => {
      mw3InvokedUrls.push(req.url || '');
      res.writeHead(200, { 'x-middleware-next': '1' });
      res.end();
    });
    const mw3MatcherCalls: string[] = [];

    const { origin } = await createHarness((_origin, server) => {
      (server as any).buildMatches.set(
        'mw1',
        makeMiddlewareMatch('mw1.ts', mw1.port)
      );
      (server as any).buildMatches.set(
        'mw2',
        makeMiddlewareMatch('mw2.ts', mw2.port)
      );
      (server as any).buildMatches.set(
        'mw3',
        makeMiddlewareMatch('mw3.ts', mw3.port, {
          matcher: reqUrl =>
            new URL(reqUrl, 'http://localhost').pathname === '/admin/page',
          matcherCalls: mw3MatcherCalls,
        })
      );
      (server as any).buildMatches.set('admin/page', {
        src: 'admin/page',
        entrypoint: 'admin/page',
        config: {},
        buildResults: new Map(),
        buildOutput: {
          'admin/page': {
            type: 'FileBlob',
            data: Buffer.from('admin page'),
            contentType: 'text/plain',
          },
        },
        builderWithPkg: {
          pkg: { name: '@vercel/static' },
          builder: { version: 2 },
        },
      });
    });

    const response = await fetch(`${origin}/public?orig=1`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('admin page');
    expect(mw3MatcherCalls).toEqual(['/admin/page?tab=2']);
    expect(mw3InvokedUrls).toEqual(['/admin/page?tab=2']);
  });

  it('resolves non-leading-slash relative rewrites consistently across middleware and routing', async () => {
    const mw1 = await listen((_req, res) => {
      res.writeHead(200, {
        'x-middleware-rewrite': 'admin/secret',
      });
      res.end();
    });
    const mw2MatcherCalls: string[] = [];
    const mw2 = await listen((_req, res) => {
      res.writeHead(200, { 'x-middleware-next': '1' });
      res.end();
    });

    const { origin } = await createHarness((_origin, server) => {
      (server as any).buildMatches.set(
        'mw1',
        makeMiddlewareMatch('mw1.ts', mw1.port)
      );
      (server as any).buildMatches.set(
        'mw2',
        makeMiddlewareMatch('mw2.ts', mw2.port, {
          matcherCalls: mw2MatcherCalls,
        })
      );
      (server as any).buildMatches.set('foo/admin/secret', {
        src: 'foo/admin/secret',
        entrypoint: 'foo/admin/secret',
        config: {},
        buildResults: new Map(),
        buildOutput: {
          'foo/admin/secret': {
            type: 'FileBlob',
            data: Buffer.from('nested secret'),
            contentType: 'text/plain',
          },
        },
        builderWithPkg: {
          pkg: { name: '@vercel/static' },
          builder: { version: 2 },
        },
      });
    });

    const response = await fetch(`${origin}/foo/bar`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('nested secret');
    expect(mw2MatcherCalls).toEqual(['/foo/admin/secret']);
  });

  it('handles uppercase scheme same-origin absolute rewrites', async () => {
    const mw2MatcherCalls: string[] = [];
    const mw2 = await listen((_req, res) => {
      res.writeHead(403, { 'content-type': 'text/plain' });
      res.end('blocked');
    });

    const { origin } = await createHarness(async (devOrigin, server) => {
      const uppercaseOrigin = devOrigin.replace(/^http:/, 'HTTP:');
      const mw1 = await listen((_req, res) => {
        res.writeHead(200, {
          'x-middleware-rewrite': `${uppercaseOrigin}/admin/secret?k=v`,
        });
        res.end();
      });

      (server as any).buildMatches.set(
        'mw1',
        makeMiddlewareMatch('mw1.ts', mw1.port)
      );
      (server as any).buildMatches.set(
        'mw2',
        makeMiddlewareMatch('mw2.ts', mw2.port, {
          matcher: reqUrl =>
            new URL(reqUrl, 'http://localhost').pathname.startsWith('/admin/'),
          matcherCalls: mw2MatcherCalls,
        })
      );
    });

    const response = await fetch(`${origin}/public`);
    expect(response.status).toBe(403);
    expect(await response.text()).toBe('blocked');
    expect(mw2MatcherCalls).toEqual(['/admin/secret?k=v']);
  });

  it.each([
    '///admin/secret',
    '/\\admin/secret',
    '//evil.com/admin',
  ])('fails closed when a relative rewrite changes origin (%s)', async badRewrite => {
    let mw1Invoked = 0;
    const mw1 = await listen((_req, res) => {
      mw1Invoked++;
      res.writeHead(200, {
        'x-middleware-rewrite': badRewrite,
      });
      res.end();
    });
    const mw2MatcherCalls: string[] = [];
    const mw2 = await listen((_req, res) => {
      res.writeHead(200, { 'x-middleware-next': '1' });
      res.end();
    });

    const { origin } = await createHarness((_origin, server) => {
      (server as any).buildMatches.set(
        'mw1',
        makeMiddlewareMatch('mw1.ts', mw1.port)
      );
      (server as any).buildMatches.set(
        'mw2',
        makeMiddlewareMatch('mw2.ts', mw2.port, {
          matcherCalls: mw2MatcherCalls,
        })
      );
    });

    const response = await fetch(`${origin}/public`);
    expect(response.status).toBe(500);
    expect(await response.text()).toContain('MIDDLEWARE_INVOCATION_FAILED');
    expect(mw1Invoked).toBe(1);
    expect(mw2MatcherCalls).toEqual([]);
  });
});
