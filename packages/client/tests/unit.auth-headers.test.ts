import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
  type Server,
} from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { continueDeployment } from '../src/continue';
import { uploadFiles, UploadProgress } from '../src/upload';
import { fetchApi } from '../src/utils';

async function collect(events: AsyncIterable<{ type: string; payload: any }>) {
  const results = [];
  for await (const event of events) results.push(event);
  return results;
}

describe('auth headers', () => {
  let path: string;
  let server: Server | undefined;
  let requests: {
    method?: string;
    url?: string;
    headers: IncomingHttpHeaders;
  }[];

  beforeEach(async () => {
    requests = [];
    path = await mkdtemp(join(tmpdir(), 'client-auth-headers-'));
    await mkdir(join(path, '.vercel/output'), { recursive: true });
    await writeFile(join(path, '.vercel/output/config.json'), '{"version":3}');
  });

  afterEach(async () => {
    server?.closeAllConnections();
    if (server)
      await new Promise<void>(resolve => server!.close(() => resolve()));
    server = undefined;
    await rm(path, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  async function listen(
    handler: (req: IncomingMessage, res: ServerResponse) => void
  ) {
    server = createServer(async (req, res) => {
      for await (const _chunk of req) {
        /* drain request */
      }
      requests.push({ method: req.method, url: req.url, headers: req.headers });
      handler(req, res);
    });
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Missing local server address');
    return `http://127.0.0.1:${address.port}`;
  }

  it('sends `Bearer` with the token by default', async () => {
    const apiUrl = await listen((_req, res) => res.end('{}'));

    await fetchApi('/v2/user', 'vca_token', { apiUrl });

    expect(requests[0].headers.authorization).toBe('Bearer vca_token');
  });

  it('sends the headers from `getAuthHeaders` instead', async () => {
    const apiUrl = await listen((_req, res) => res.end('{}'));
    const getAuthHeaders = vi.fn(async () => ({
      authorization: 'DPoP vca_token',
      dpop: 'proof',
    }));

    await fetchApi('/v13/deployments', 'vca_token', {
      apiUrl,
      method: 'POST',
      teamId: 'team_1',
      getAuthHeaders,
    });

    expect(getAuthHeaders).toHaveBeenCalledWith(
      'POST',
      `${apiUrl}/v13/deployments?teamId=team_1`
    );
    expect(requests[0].headers).toMatchObject({
      authorization: 'DPoP vca_token',
      dpop: 'proof',
    });
  });

  it('leaves the options it is given unchanged', async () => {
    const apiUrl = await listen((_req, res) => res.end('{}'));
    const getAuthHeaders = () => ({ authorization: 'DPoP vca_token' });
    const opts = {
      apiUrl,
      teamId: 'team_1',
      userAgent: 'test',
      headers: { 'x-test': '1' },
      getAuthHeaders,
    };

    await fetchApi('/v2/user', 'vca_token', opts);

    expect(opts).toEqual({
      apiUrl,
      teamId: 'team_1',
      userAgent: 'test',
      headers: { 'x-test': '1' },
      getAuthHeaders,
    });
    expect(requests[0].headers).toMatchObject({
      authorization: 'DPoP vca_token',
      'x-test': '1',
      'user-agent': 'test',
    });
  });

  it('sends no request when `getAuthHeaders` fails', async () => {
    const apiUrl = await listen((_req, res) => res.end('{}'));
    const error = new Error('No key');

    await expect(
      fetchApi('/v2/user', 'vca_token', {
        apiUrl,
        getAuthHeaders: () => Promise.reject(error),
      })
    ).rejects.toBe(error);
    await fetchApi('/v2/user', 'vca_token', { apiUrl });

    expect(requests).toHaveLength(1);
  });

  /** A 401 asking for a new DPoP nonce in the proof (RFC 9449 §9). */
  function challengeNonce(res: ServerResponse, nonce: string) {
    res.writeHead(401, {
      'www-authenticate': 'DPoP error="use_dpop_nonce"',
      'dpop-nonce': nonce,
    });
    res.end('{"error":{"code":"unauthorized","message":"Use the nonce"}}');
  }

  function dpopAuthHeaders() {
    let proofs = 0;
    return Object.assign(
      vi.fn(() => ({
        authorization: 'DPoP vca_token',
        dpop: `proof-${++proofs}`,
      })),
      { onResponse: vi.fn() }
    );
  }

  it('sends a request once more when the server asks for a DPoP nonce', async () => {
    const apiUrl = await listen((_req, res) => {
      if (requests.length === 1) return challengeNonce(res, 'n1');
      res.end('{}');
    });
    const getAuthHeaders = dpopAuthHeaders();

    const res = await fetchApi('/v2/user', 'vca_token', {
      apiUrl,
      method: 'POST',
      body: '{}',
      getAuthHeaders,
    });

    expect(res.status).toBe(200);
    expect(requests.map(r => r.headers.dpop)).toEqual(['proof-1', 'proof-2']);
    expect(getAuthHeaders.onResponse).toHaveBeenCalledTimes(2);
    const [url, headers] = getAuthHeaders.onResponse.mock.calls[0];
    // The nonce is kept per origin. The query is not compared, since
    // `VERCEL_TEAM_ID` (set in CI) adds `?teamId=`.
    const { origin, pathname } = new URL(url);
    expect(origin).toBe(new URL(apiUrl).origin);
    expect(pathname).toBe('/v2/user');
    expect(headers.get('dpop-nonce')).toBe('n1');
  });

  it('sends it once more at most, and never for `Bearer`', async () => {
    const apiUrl = await listen((_req, res) => challengeNonce(res, 'n1'));

    const dpop = await fetchApi('/v2/user', 'vca_token', {
      apiUrl,
      getAuthHeaders: dpopAuthHeaders(),
    });
    expect(dpop.status).toBe(401);
    expect(requests).toHaveLength(2);

    await fetchApi('/v2/user', 'vca_token', { apiUrl });
    expect(requests).toHaveLength(3);
  });

  // The server's clock is 10 minutes ahead of this device's, and it accepts
  // a proof's `iat` within 120 seconds of its time, like the API.
  const SKEW_SECONDS = 10 * 60;

  function serverNow() {
    return Math.floor(Date.now() / 1000) + SKEW_SECONDS;
  }

  function iatOf(proof: string | string[] | undefined) {
    const [, payload] = String(proof).split('.');
    return JSON.parse(Buffer.from(payload, 'base64url').toString()).iat;
  }

  /** Rejects a proof whose `iat` is off from its time, with its `Date`. */
  function checkIat(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('date', new Date(serverNow() * 1000).toUTCString());
    if (Math.abs(iatOf(req.headers.dpop) - serverNow()) > 120) {
      res.writeHead(401, {
        'www-authenticate': 'DPoP error="invalid_dpop_proof", algs="ES256"',
      });
      res.end('{"error":{"code":"unauthorized","message":"Bad proof"}}');
      return;
    }
    res.end('{}');
  }

  /**
   * Signs proofs whose `iat` uses the time from the last response's `Date`,
   * like the CLI does.
   */
  function clockAwareAuthHeaders() {
    let offset = 0;
    const proof = (iat: number) =>
      [{ typ: 'dpop+jwt' }, { iat }, 'sig']
        .map(part => Buffer.from(JSON.stringify(part)).toString('base64url'))
        .join('.');
    return Object.assign(
      vi.fn(() => ({
        authorization: 'DPoP vca_token',
        dpop: proof(Math.floor(Date.now() / 1000) + offset),
      })),
      {
        onResponse: vi.fn(
          (_url: string, headers: { get(name: string): string | null }) => {
            const date = headers.get('date');
            if (date) {
              offset = Math.round(Date.parse(date) / 1000 - Date.now() / 1000);
            }
          }
        ),
      }
    );
  }

  it("sends a request once more on the server's time when its proof is rejected for a wrong clock", async () => {
    const apiUrl = await listen(checkIat);

    const res = await fetchApi('/v13/deployments', 'vca_token', {
      apiUrl,
      method: 'POST',
      body: '{}',
      getAuthHeaders: clockAwareAuthHeaders(),
    });

    expect(res.status).toBe(200);
    expect(requests).toHaveLength(2);
    expect(
      Math.abs(iatOf(requests[1].headers.dpop) - serverNow())
    ).toBeLessThan(5);
  });

  it("doesn't resend a rejected proof that was on the server's time", async () => {
    const apiUrl = await listen((_req, res) => {
      res.setHeader('date', new Date().toUTCString());
      res.writeHead(401, {
        'www-authenticate': 'DPoP error="invalid_dpop_proof"',
      });
      res.end('{"error":{"code":"unauthorized","message":"Bad proof"}}');
    });

    const res = await fetchApi('/v2/user', 'vca_token', {
      apiUrl,
      getAuthHeaders: clockAwareAuthHeaders(),
    });

    expect(res.status).toBe(401);
    expect(requests).toHaveLength(1);
  });

  it("retries an upload on the server's time when its proof is rejected for a wrong clock", async () => {
    const apiUrl = await listen(checkIat);
    const file = {
      data: Buffer.from('local payload'),
      names: [join(path, 'test.txt')],
      mode: 0o666,
    };

    const results = await collect(
      uploadFiles({
        apiUrl,
        token: 'vca_token',
        getAuthHeaders: clockAwareAuthHeaders(),
        shas: ['sha'],
        files: new Map([['sha', file]]),
        uploads: [new UploadProgress('sha', file)],
      })
    );

    expect(results.map(e => e.type)).toEqual(['file-uploaded']);
    expect(requests).toHaveLength(2);
  });

  it('retries an upload with a new proof when the server asks for a DPoP nonce', async () => {
    const apiUrl = await listen((_req, res) => {
      if (requests.length === 1) return challengeNonce(res, 'n1');
      res.end('{}');
    });
    const file = {
      data: Buffer.from('local payload'),
      names: [join(path, 'test.txt')],
      mode: 0o666,
    };

    const results = await collect(
      uploadFiles({
        apiUrl,
        token: 'vca_token',
        getAuthHeaders: dpopAuthHeaders(),
        shas: ['sha'],
        files: new Map([['sha', file]]),
        uploads: [new UploadProgress('sha', file)],
      })
    );

    expect(results.map(e => e.type)).toEqual(['file-uploaded']);
    expect(requests.map(r => r.headers.dpop)).toEqual(['proof-1', 'proof-2']);
  });

  it('builds new headers for every upload attempt', async () => {
    const apiUrl = await listen((_req, res) => {
      if (requests.length === 1) {
        res.writeHead(503);
        res.end('{"error":{"code":"unavailable","message":"Try again"}}');
        return;
      }
      res.end('{}');
    });
    let proofs = 0;
    const file = {
      data: Buffer.from('local payload'),
      names: [join(path, 'test.txt')],
      mode: 0o666,
    };

    const results = await collect(
      uploadFiles({
        apiUrl,
        token: 'vca_token',
        getAuthHeaders: () => ({
          authorization: 'DPoP vca_token',
          dpop: `proof-${++proofs}`,
        }),
        shas: ['sha'],
        files: new Map([['sha', file]]),
        uploads: [new UploadProgress('sha', file)],
      })
    );

    expect(results.map(e => e.type)).toEqual(['file-uploaded']);
    expect(requests.map(r => r.headers.dpop)).toEqual(['proof-1', 'proof-2']);
  });

  it('uses `getAuthHeaders` for every request a continued deployment makes', async () => {
    const apiUrl = await listen((req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify(
          req.method === 'POST'
            ? { id: 'dpl_local', readyState: 'BUILDING' }
            : { id: 'dpl_local', readyState: 'READY', aliasAssigned: true }
        )
      );
    });
    const getAuthHeaders = vi.fn((method: string, url: string) => ({
      authorization: 'DPoP vca_token',
      dpop: `${method} ${new URL(url).pathname}`,
    }));

    await collect(
      continueDeployment({
        apiUrl,
        token: 'vca_token',
        getAuthHeaders,
        path,
        deploymentId: 'dpl_local',
      })
    );

    expect(requests.map(r => r.headers)).toEqual([
      expect.objectContaining({
        authorization: 'DPoP vca_token',
        dpop: 'POST /deployments/dpl_local/continue',
      }),
      expect.objectContaining({
        authorization: 'DPoP vca_token',
        dpop: 'GET /v13/deployments/dpl_local',
      }),
    ]);
  });

  it('resends a request once when `onAuthError` reloads credentials after 403', async () => {
    let activeToken = 'vca_old';
    const apiUrl = await listen((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.headers.authorization === 'Bearer vca_old') {
        res.writeHead(403);
        res.end(
          JSON.stringify({
            error: {
              code: 'forbidden',
              message: 'The specified token is not valid.',
              invalidToken: true,
            },
          })
        );
        return;
      }
      res.end(JSON.stringify({ ok: true }));
    });
    const getAuthHeaders = Object.assign(
      vi.fn(() => ({ authorization: `Bearer ${activeToken}` })),
      {
        onAuthError: vi.fn(async () => {
          activeToken = 'vca_new';
          return true;
        }),
      }
    );

    const res = await fetchApi('/v13/deployments', 'vca_old', {
      apiUrl,
      method: 'POST',
      body: JSON.stringify({ name: 'demo' }),
      getAuthHeaders,
    });

    expect(res.status).toBe(200);
    expect(getAuthHeaders.onAuthError).toHaveBeenCalledTimes(1);
    expect(requests.map(r => r.headers.authorization)).toEqual([
      'Bearer vca_old',
      'Bearer vca_new',
    ]);
  });

  it('retries a streamed file upload with updated credentials when `onAuthError` returns true', async () => {
    let activeToken = 'vca_old';
    const apiUrl = await listen((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.headers.authorization === 'Bearer vca_old') {
        res.writeHead(403);
        res.end(
          JSON.stringify({
            error: {
              code: 'forbidden',
              message: 'The specified token is not valid.',
              invalidToken: true,
            },
          })
        );
        return;
      }
      res.end('{}');
    });
    const getAuthHeaders = Object.assign(
      vi.fn(() => ({ authorization: `Bearer ${activeToken}` })),
      {
        onAuthError: vi.fn(async () => {
          activeToken = 'vca_new';
          return true;
        }),
      }
    );
    const file = {
      data: Buffer.from('local payload'),
      names: [join(path, 'test.txt')],
      mode: 0o666,
    };

    const results = await collect(
      uploadFiles({
        apiUrl,
        token: 'vca_old',
        getAuthHeaders,
        shas: ['sha'],
        files: new Map([['sha', file]]),
        uploads: [new UploadProgress('sha', file)],
      })
    );

    expect(results.map(e => e.type)).toEqual(['file-uploaded']);
    expect(getAuthHeaders.onAuthError).toHaveBeenCalledTimes(1);
    expect(requests.map(r => r.headers.authorization)).toEqual([
      'Bearer vca_old',
      'Bearer vca_new',
    ]);
  });
});
