import { Span, type TraceEvent } from '@vercel/build-utils';
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { listen } from 'async-listen';
import { createProxy } from 'proxy';
import { createServer } from 'http';
import retry from 'async-retry';
import { client } from '../../mocks/client';
import * as getArgs from '../../../src/util/get-args';
import pkg from '../../../src/util/pkg';
import { EnvProxyDispatcher } from '../../../src/util/fetch-proxy';
import { setFetchDispatcher } from '../../../src/util/fetch';

const PROXY_ENV_NAMES = [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
] as const;

const testConfigSchema = z.object({
  enabled: z.boolean(),
  name: z.string().optional(),
});

const dateConfigSchema = z.object({
  lastPromptedAt: z.codec(z.union([z.iso.date(), z.iso.datetime()]), z.date(), {
    decode: value => new Date(value),
    encode: value => value.toISOString(),
  }),
});

describe('Client', () => {
  describe('fetch()', () => {
    beforeEach(() => {
      for (const name of PROXY_ENV_NAMES) {
        vi.stubEnv(name, undefined);
      }
      client.reset();
    });

    afterEach(() => {
      setFetchDispatcher(undefined);
      vi.unstubAllEnvs();
    });

    it.each([
      false,
      true,
    ])('records headers and body timing without exporting url secrets (failure: %s)', async failure => {
      // CI sets VERCEL_TELEMETRY_DISABLED, which turns off span tracing.
      vi.stubEnv('VERCEL_TELEMETRY_DISABLED', '');
      const events: TraceEvent[] = [];
      client.rootSpan = new Span({
        name: 'vc.cli',
        reporter: { report: event => events.push(event) },
      });
      const server = createServer((_req, res) => {
        res.writeHead(failure ? 401 : 200, {
          'content-type': 'application/json',
        });
        res.flushHeaders();
        setTimeout(
          () =>
            res.end(
              JSON.stringify(
                failure
                  ? { error: { code: 'denied', message: 'secret message' } }
                  : { ok: true }
              )
            ),
          20
        );
      });
      const url = await listen(server);
      try {
        const result = client.fetch(
          `${url.href}v9/projects/private-project?token=secret`,
          { json: false, retry: { retries: 0 } }
        );
        if (failure) {
          await expect(result).rejects.toThrow();
        } else {
          expect(await (await result).json()).toEqual({ ok: true });
        }
        expect(events.map(event => event.name).sort()).toEqual([
          'vc.cli.api.body',
          'vc.cli.api.headers',
          'vc.cli.api.request',
        ]);
        const request = events.find(
          event => event.name === 'vc.cli.api.request'
        )!;
        for (const child of events.filter(event => event !== request)) {
          expect(child.parentId).toBe(request.id);
        }
        expect(request.tags).toEqual({
          http_method: 'GET',
          http_route: '/v*/projects/:project',
          http_status_code: failure ? '401' : '200',
          ...(failure ? { error: 'true' } : {}),
        });
        expect(JSON.stringify(events)).not.toMatch(/private-project|secret/);
      } finally {
        client.rootSpan = undefined;
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    });

    it('does not trace API requests when telemetry is disabled', async () => {
      vi.stubEnv('VERCEL_TELEMETRY_DISABLED', '1');
      const events: TraceEvent[] = [];
      client.rootSpan = new Span({
        name: 'vc.cli',
        reporter: { report: event => events.push(event) },
      });
      const server = createServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{}');
      });
      const url = await listen(server);
      try {
        await client.fetch(`${url.href}v2/user`, { retry: { retries: 0 } });
        expect(events.filter(e => e.name.startsWith('vc.cli.api'))).toEqual([]);
      } finally {
        client.rootSpan = undefined;
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    });

    it('runs traced work without async context when telemetry is disabled', async () => {
      vi.stubEnv('VERCEL_TELEMETRY_DISABLED', '1');
      const run = vi.spyOn(AsyncLocalStorage.prototype, 'run');
      client.rootSpan = new Span({ name: 'vc.cli' });
      try {
        expect(await client.withTrace('vc.cli.deploy', trace => trace)).toBe(
          undefined
        );
        expect(run).not.toHaveBeenCalled();
      } finally {
        client.rootSpan = undefined;
        run.mockRestore();
      }
    });

    it.each([
      'HTTP_PROXY',
      'http_proxy',
    ] as const)('should respect the `%s` env var', async proxyEnvName => {
      let requestCount = 0;
      const proxy = createProxy();
      const proxyUrl = await listen(proxy);

      proxy.on('request', () => {
        requestCount++;
      });
      proxy.on('connect', () => {
        requestCount++;
      });

      // Create a mock HTTP server that returns 200
      const mockServer = createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('OK');
      });
      const mockServerUrl = await listen(mockServer);
      let dispatcher: EnvProxyDispatcher | undefined;

      try {
        vi.stubEnv(proxyEnvName, proxyUrl.href);
        dispatcher = new EnvProxyDispatcher();
        setFetchDispatcher(dispatcher);

        expect(requestCount).toEqual(0);
        const res = await client.fetch(mockServerUrl.href, { json: false });
        await res.text();
        expect(requestCount).toEqual(1);
        expect(res.status).toEqual(200);
      } finally {
        setFetchDispatcher(undefined);
        await dispatcher?.close();
        await new Promise<void>(resolve => {
          proxy.close(() => resolve());
        });
        await new Promise<void>(resolve => {
          mockServer.close(() => resolve());
        });
      }
    });

    it.each([
      false,
      true,
    ])('keeps retry errors out of debug output while preserving the final result (recovers: %s)', async recovers => {
      client.setArgv('--debug');
      let requests = 0;
      const message = 'private-credential in intermediate error';
      client.scenario.get('/v1/retry-debug', (_req, res) => {
        requests++;
        if (recovers && requests === 2) res.json({ ok: true });
        else res.status(500).json({ error: { message } });
      });
      const result = client.fetch('/v1/retry-debug', {
        retry: { maxTimeout: 1_000 },
      });
      if (recovers) await expect(result).resolves.toEqual({ ok: true });
      else
        await expect(result).rejects.toMatchObject({
          status: 500,
          serverMessage: message,
        });
      expect(requests).toBe(recovers ? 2 : 4);
      const transcript =
        client.stdout.getFullOutput() + client.stderr.getFullOutput();
      expect(transcript).toContain('Retrying request…');
      expect(transcript).not.toContain(message);
    });

    it('does not retry a request aborted via its signal', async () => {
      client.scenario.get('/v2/user', (_req, res) => {
        res.json({ user: { uid: 'abc' } });
      });

      const onRetry = vi.spyOn(
        client as unknown as { _onRetry: (error: Error) => void },
        '_onRetry'
      );

      const abortController = new AbortController();
      abortController.abort();

      await expect(
        client.fetch('/v2/user', {
          json: false,
          retry: { retries: 3 },
          signal: abortController.signal,
        })
      ).rejects.toThrowError(/abort/i);

      expect(onRetry).not.toHaveBeenCalled();
    });

    it.each([
      429, 503,
    ])('does not wait for Retry-After on %i when retries are disabled', async status => {
      let requestCount = 0;
      client.scenario.get('/v1/no-retry', (_req, res) => {
        requestCount++;
        res.setHeader('Retry-After', '60');
        res.status(status).json({ error: { message: 'Try again later' } });
      });

      await expect(
        client.fetch('/v1/no-retry', { retry: { retries: 0 } })
      ).rejects.toMatchObject({ status });
      expect(requestCount).toBe(1);
    }, 5_000);

    it('stops waiting for Retry-After when the request is aborted', async () => {
      let requestCount = 0;
      client.scenario.get('/v1/rate-limited', (_req, res) => {
        requestCount++;
        res.setHeader('Retry-After', '60');
        res.status(429).json({ error: { message: 'Try again later' } });
      });
      const controller = new AbortController();
      const request = client.fetch('/v1/rate-limited', {
        signal: controller.signal,
        retry: { retries: 1 },
      });
      await vi.waitFor(() => expect(requestCount).toBe(1));
      controller.abort();

      await expect(request).rejects.toThrowError(/abort/i);
      expect(requestCount).toBe(1);
    }, 5_000);

    /** Keeps retry backoff short; the retry count is unchanged. */
    function fastRetries() {
      vi.spyOn(client, 'retry').mockImplementation((fn, opts) =>
        retry(fn, { retries: opts?.retries ?? 3, minTimeout: 1, factor: 1 })
      );
    }

    it.each([
      [504, 1, 2],
      [504, undefined, 4],
      [502, 1, 4],
    ])(
      'on %i with gatewayTimeoutRetries %s, sends %i requests',
      async (status, gatewayTimeoutRetries, requests) => {
        fastRetries();
        let requestCount = 0;
        client.scenario.get('/v1/slow', (_req, res) => {
          requestCount++;
          res.status(status).json({ error: { message: 'Timed out' } });
        });

        const error = await client
          .fetch('/v1/slow', {
            retry: { retries: 3 },
            gatewayTimeoutRetries,
          })
          .catch(err => err);
        expect(error).toMatchObject({ status });
        expect(requestCount).toBe(requests);
        expect(error.retries).toBe(
          status === 504 && gatewayTimeoutRetries !== undefined
            ? gatewayTimeoutRetries
            : undefined
        );
      },
      5_000
    );

    it('returns a response that succeeds after a capped 504 retry', async () => {
      fastRetries();
      let requestCount = 0;
      client.scenario.get('/v1/slow', (_req, res) => {
        requestCount++;
        if (requestCount === 1) {
          res.status(504).json({ error: { message: 'Timed out' } });
          return;
        }
        res.json({ ok: true });
      });

      await expect(
        client.fetch('/v1/slow', {
          retry: { retries: 3 },
          gatewayTimeoutRetries: 1,
        })
      ).resolves.toEqual({ ok: true });
      expect(requestCount).toBe(2);
    }, 5_000);

    it('should return 3xx responses directly when redirect is manual', async () => {
      client.scenario.get('/v1/test-redirect', (_req, res) => {
        res.writeHead(302, { Location: 'https://example.com/target' });
        res.end();
      });

      const res = await client.fetch('/v1/test-redirect', {
        json: false,
        redirect: 'manual',
      });

      expect(res.status).toEqual(302);
      expect(res.headers.get('location')).toEqual('https://example.com/target');
    });

    it('does not overwrite teamId when the request URL already includes it', async () => {
      client.config.currentTeam = 'team_from_config';

      client.scenario.get('/v9/projects', (req, res) => {
        expect(req.query.teamId).toBe('team_explicit');
        res.json({ ok: true });
      });

      await client.fetch('/v9/projects?teamId=team_explicit', { json: false });
    });

    it.each([
      '/v1/registrar/domains/example.com/availability',
      '/v1/registrar/tlds/supported',
      '/v5/domains/example.com',
    ])('sends the CLI version with domain API requests to %s', async path => {
      client.scenario.get(path, (req, res) => {
        expect(req.headers['x-vercel-cli-version']).toBe(pkg.version);
        res.json({ ok: true });
      });

      await client.fetch(path);
    });

    it('does not send the domains CLI version header to unrelated APIs', async () => {
      client.scenario.get('/v2/user', (req, res) => {
        expect(req.headers['x-vercel-cli-version']).toBeUndefined();
        res.json({ user: { uid: 'abc' } });
      });

      await client.fetch('/v2/user');
    });

    it('sends CLI tracing headers with every request', async () => {
      client.scenario.get('/v2/user', (req, res) => {
        expect(req.headers['x-vercel-cli-session-id']).toHaveLength(36);
        expect(req.headers['x-vercel-cli-invocation-id']).toHaveLength(36);
        res.json({ user: { uid: 'abc' } });
      });

      await client.fetch('/v2/user');
    });

    it('should treat 3xx as errors when redirect is not manual', async () => {
      // When redirect is not set to 'manual', fetch follows the
      // redirect by default. If the redirect target doesn't exist, the
      // fetch will fail. This test verifies the default behavior is
      // unchanged — 3xx without redirect:'manual' doesn't return the
      // raw response.
      client.scenario.get('/v1/test-redirect-default', (_req, res) => {
        // Redirect to the same mock server's /v1/test-redirect-target
        res.writeHead(302, {
          Location: `${client.apiUrl}/v1/test-redirect-target`,
        });
        res.end();
      });
      client.scenario.get('/v1/test-redirect-target', (_req, res) => {
        res.json({ followed: true });
      });

      // Without redirect:'manual', fetch follows the redirect and
      // we get the target response (200 JSON)
      const data = (await client.fetch('/v1/test-redirect-default')) as {
        followed: boolean;
      };
      expect(data.followed).toEqual(true);
    });
  });

  describe('getAuthHeaders()', () => {
    beforeEach(() => {
      client.reset();
    });

    it('sends the token to the API origin and Vercel services', async () => {
      const urls = [
        `${client.apiUrl}/v2/user`,
        'https://api.vercel.com/v2/user',
        'https://vercel.com/api/ai/leaderboard-export',
        'https://www.vercel.com/api/observability/agent-runs',
        'https://vercel-schedules.com/v1/schedules',
      ];

      for (const url of urls) {
        await expect(client.getAuthHeaders('GET', url)).resolves.toEqual({
          authorization: 'Bearer token_dummy',
        });
      }
    });

    it('withholds the token from every other origin', async () => {
      const urls = [
        'http://vercel.com/api/ai/leaderboard-export',
        'https://api-frameworks.vercel.sh/api/examples/list',
        'https://ai-gateway.vercel.sh/v1/models',
        'https://collector.example/v2/list.json',
      ];

      for (const url of urls) {
        await expect(client.getAuthHeaders('GET', url)).resolves.toEqual({});
      }
    });
  });

  describe('config helpers', () => {
    it('reads schema-backed config files', async () => {
      const configDir = await mkdtemp(join(tmpdir(), 'vercel-cli-client-'));

      try {
        client.setArgv('--global-config', configDir);
        await writeFile(
          join(configDir, 'test.json'),
          JSON.stringify({ enabled: true, name: 'demo' }),
          'utf8'
        );

        await expect(
          client.readConfig('test.json', testConfigSchema)
        ).resolves.toEqual({ enabled: true, name: 'demo' });
      } finally {
        await rm(configDir, { recursive: true, force: true });
      }
    });

    it('maybeReadConfig() returns null for missing files', async () => {
      const configDir = await mkdtemp(join(tmpdir(), 'vercel-cli-client-'));

      try {
        client.setArgv('--global-config', configDir);

        await expect(
          client.maybeReadConfig('missing.json', testConfigSchema)
        ).resolves.toBeNull();
      } finally {
        await rm(configDir, { recursive: true, force: true });
      }
    });

    it('maybeReadConfig() returns null for invalid JSON', async () => {
      const configDir = await mkdtemp(join(tmpdir(), 'vercel-cli-client-'));

      try {
        client.setArgv('--global-config', configDir);
        await writeFile(join(configDir, 'test.json'), '{', 'utf8');

        await expect(
          client.maybeReadConfig('test.json', testConfigSchema)
        ).resolves.toBeNull();
      } finally {
        await rm(configDir, { recursive: true, force: true });
      }
    });

    it('maybeReadConfig() returns null for schema mismatches', async () => {
      const configDir = await mkdtemp(join(tmpdir(), 'vercel-cli-client-'));

      try {
        client.setArgv('--global-config', configDir);
        await writeFile(
          join(configDir, 'test.json'),
          JSON.stringify({ enabled: 'true' }),
          'utf8'
        );

        await expect(
          client.maybeReadConfig('test.json', testConfigSchema)
        ).resolves.toBeNull();
      } finally {
        await rm(configDir, { recursive: true, force: true });
      }
    });

    it('reads YYYY-MM-DD strings with DateFromString', async () => {
      const configDir = await mkdtemp(join(tmpdir(), 'vercel-cli-client-'));

      try {
        client.setArgv('--global-config', configDir);
        await writeFile(
          join(configDir, 'date.json'),
          JSON.stringify({ lastPromptedAt: '2026-05-01' }),
          'utf8'
        );

        const config = await client.readConfig('date.json', dateConfigSchema);
        expect(config.lastPromptedAt).toBeInstanceOf(Date);
        expect(config.lastPromptedAt.toISOString()).toContain('2026-05-01');
      } finally {
        await rm(configDir, { recursive: true, force: true });
      }
    });

    it('writes schema-backed config files to the global config dir', async () => {
      const configDir = await mkdtemp(join(tmpdir(), 'vercel-cli-client-'));

      try {
        client.setArgv('--global-config', configDir);

        await client.writeConfig('test.json', testConfigSchema, {
          enabled: true,
          name: 'demo',
        });

        const content = await readFile(join(configDir, 'test.json'), 'utf8');
        expect(JSON.parse(content)).toEqual({ enabled: true, name: 'demo' });
      } finally {
        await rm(configDir, { recursive: true, force: true });
      }
    });

    it('encodes transformed values when writing config files', async () => {
      const configDir = await mkdtemp(join(tmpdir(), 'vercel-cli-client-'));

      try {
        client.setArgv('--global-config', configDir);

        await client.writeConfig('date.json', dateConfigSchema, {
          lastPromptedAt: new Date('2026-05-01T12:34:56.000Z'),
        });

        const content = await readFile(join(configDir, 'date.json'), 'utf8');
        expect(JSON.parse(content)).toEqual({
          lastPromptedAt: '2026-05-01T12:34:56.000Z',
        });
      } finally {
        await rm(configDir, { recursive: true, force: true });
      }
    });

    it('resolves relative --global-config from the invocation directory', async () => {
      const configDir = await mkdtemp(join(tmpdir(), 'vercel-cli-client-'));
      const elsewhere = await mkdtemp(join(tmpdir(), 'vercel-cli-cwd-'));
      const originalCwd = process.cwd();

      try {
        client.setArgv('--global-config', relative(originalCwd, configDir));
        client.cwd = elsewhere;

        await client.writeConfig('test.json', testConfigSchema, {
          enabled: true,
          name: 'demo',
        });

        const content = await readFile(join(configDir, 'test.json'), 'utf8');
        expect(JSON.parse(content)).toEqual({ enabled: true, name: 'demo' });
        const elsewhereFile = join(elsewhere, 'test.json');
        await expect(readFile(elsewhereFile, 'utf8')).rejects.toThrow();
      } finally {
        process.chdir(originalCwd);
        await rm(configDir, { recursive: true, force: true });
        await rm(elsewhere, { recursive: true, force: true });
      }
    });

    it('caches parsed args until setArgv() is called', () => {
      const parseArgumentsSpy = vi.spyOn(getArgs, 'parseArguments');

      client.setArgv('--global-config', './one');
      expect(client.getGlobalPathConfig()).toContain('one');
      expect(client.getGlobalPathConfig()).toContain('one');
      expect(parseArgumentsSpy).toHaveBeenCalledTimes(1);

      client.setArgv('--global-config', './two');
      expect(client.getGlobalPathConfig()).toContain('two');
      expect(parseArgumentsSpy).toHaveBeenCalledTimes(2);
    });
  });

  describe('fetchWithAuthHeaders() SAML re-authentication', () => {
    beforeEach(() => {
      client.reset();
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('re-authenticates and replays once on SAML 403 even with retries: 0', async () => {
      let calls = 0;
      const server = createServer((_req, res) => {
        calls++;
        if (calls === 1) {
          res.writeHead(403, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              error: {
                code: 'forbidden',
                message: 'SAML required',
                saml: true,
                enforced: true,
                teamId: 'team_saml',
                scope: 'acme',
              },
            })
          );
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
      const url = await listen(server);
      const originalApiUrl = client.apiUrl;
      client.apiUrl = url.href;
      const reauthSpy = vi
        .spyOn(client, 'reauthenticate')
        .mockResolvedValue(undefined);
      try {
        const res = await client.fetch('/v9/projects', {
          retry: { retries: 0 },
        });
        expect(res).toEqual({ ok: true });
        expect(reauthSpy).toHaveBeenCalledTimes(1);
        expect(calls).toBe(2);
      } finally {
        client.apiUrl = originalApiUrl;
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    });

    it('does not re-authenticate when skipSamlReauth is set', async () => {
      let calls = 0;
      const server = createServer((_req, res) => {
        calls++;
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              code: 'forbidden',
              message: 'SAML required',
              saml: true,
              enforced: true,
              teamId: 'team_saml',
              scope: 'acme',
            },
          })
        );
      });
      const url = await listen(server);
      const originalApiUrl = client.apiUrl;
      client.apiUrl = url.href;
      const reauthSpy = vi
        .spyOn(client, 'reauthenticate')
        .mockResolvedValue(undefined);
      try {
        await expect(
          client.fetch('/teams/team_saml', {
            useCurrentTeam: false,
            skipSamlReauth: true,
            retry: { retries: 0 },
          })
        ).rejects.toThrow('SAML required');
        expect(reauthSpy).not.toHaveBeenCalled();
        expect(calls).toBe(1);
      } finally {
        client.apiUrl = originalApiUrl;
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    });

    it('bails without retrying when reauthenticate throws', async () => {
      let calls = 0;
      const server = createServer((_req, res) => {
        calls++;
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              code: 'forbidden',
              message: 'SAML required',
              saml: true,
              enforced: true,
              teamId: 'team_saml',
              scope: 'acme',
            },
          })
        );
      });
      const url = await listen(server);
      const originalApiUrl = client.apiUrl;
      client.apiUrl = url.href;
      const reauthSpy = vi
        .spyOn(client, 'reauthenticate')
        .mockRejectedValue(new Error('non-interactive CI'));
      try {
        await expect(client.fetch('/v9/projects')).rejects.toThrow(
          'non-interactive CI'
        );
        expect(reauthSpy).toHaveBeenCalledTimes(1);
        expect(calls).toBe(1);
      } finally {
        client.apiUrl = originalApiUrl;
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    });

    it('replays once and stops if the replayed request still returns SAML 403', async () => {
      let calls = 0;
      const server = createServer((_req, res) => {
        calls++;
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              code: 'forbidden',
              message: 'SAML required',
              saml: true,
              enforced: true,
              teamId: 'team_saml',
              scope: 'acme',
            },
          })
        );
      });
      const url = await listen(server);
      const originalApiUrl = client.apiUrl;
      client.apiUrl = url.href;
      const reauthSpy = vi
        .spyOn(client, 'reauthenticate')
        .mockResolvedValue(undefined);
      try {
        await expect(client.fetch('/v9/projects')).rejects.toThrow(
          'SAML required'
        );
        expect(reauthSpy).toHaveBeenCalledTimes(1);
        expect(calls).toBe(2);
      } finally {
        client.apiUrl = originalApiUrl;
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    });

    it('serializes concurrent SAML 403 re-authentications for distinct teams', async () => {
      const authorized = new Set<string>();
      const reauthOrder: string[] = [];
      const server = createServer((req, res) => {
        const reqUrl = new URL(req.url!, 'http://127.0.0.1');
        const teamId = reqUrl.searchParams.get('teamId') ?? '';
        if (!authorized.has(teamId)) {
          res.writeHead(403, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              error: {
                code: 'forbidden',
                message: `SAML required for ${teamId}`,
                saml: true,
                enforced: true,
                teamId,
                scope: teamId,
              },
            })
          );
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ teamId }));
      });
      const url = await listen(server);
      const originalApiUrl = client.apiUrl;
      client.apiUrl = url.href;
      const reauthModule = await import(
        '../../../src/util/login/reauthenticate'
      );
      const spy = vi
        .spyOn(reauthModule, 'default')
        .mockImplementation(async (_client, err) => {
          reauthOrder.push(`start:${err.teamId}`);
          await new Promise(resolve => setTimeout(resolve, 15));
          if (err.teamId) authorized.add(err.teamId);
          reauthOrder.push(`end:${err.teamId}`);
          return { token: 'token_dummy', email: '' };
        });
      try {
        const [resA, resB] = await Promise.all([
          client.fetch('/v9/projects?teamId=team_a', {
            useCurrentTeam: false,
            retry: { retries: 0 },
          }),
          client.fetch('/v9/projects?teamId=team_b', {
            useCurrentTeam: false,
            retry: { retries: 0 },
          }),
        ]);
        expect(resA).toEqual({ teamId: 'team_a' });
        expect(resB).toEqual({ teamId: 'team_b' });
        expect(spy).toHaveBeenCalledTimes(2);
        // Distinct teams ran sequentially, never overlapping.
        expect(reauthOrder).toEqual([
          'start:team_a',
          'end:team_a',
          'start:team_b',
          'end:team_b',
        ]);
      } finally {
        client.apiUrl = originalApiUrl;
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    });

    it('emits no unhandledRejection when real client.reauthenticate rejects', async () => {
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => unhandled.push(reason);
      process.on('unhandledRejection', onUnhandled);
      client.authConfig = {
        token: 'tok_flag',
        tokenSource: 'flag',
        skipWrite: true,
      };
      try {
        await expect(
          client.reauthenticate({
            saml: true,
            enforced: true,
            teamId: 'team_unhandled',
            scope: 'acme',
          })
        ).rejects.toThrow('--token');
        await new Promise(resolve => setTimeout(resolve, 10));
        expect(unhandled).toEqual([]);
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }
    });

    it('does not trigger SAML re-auth for non-Vercel hosts', async () => {
      let calls = 0;
      const server = createServer((_req, res) => {
        calls++;
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              code: 'forbidden',
              message: 'Spoofed SAML',
              saml: true,
              enforced: true,
              teamId: 'team_spoof',
              scope: 'spoof',
            },
          })
        );
      });
      const url = await listen(server);
      const reauthSpy = vi
        .spyOn(client, 'reauthenticate')
        .mockResolvedValue(undefined);
      try {
        await expect(
          client.fetch(url.href, {
            useCurrentTeam: false,
            retry: { retries: 0 },
          })
        ).rejects.toThrow('Spoofed SAML');
        expect(reauthSpy).not.toHaveBeenCalled();
        expect(calls).toBe(1);
      } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    });
  });
});
