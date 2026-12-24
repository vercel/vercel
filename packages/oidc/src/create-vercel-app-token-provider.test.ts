import { randomUUID } from 'crypto';
import * as fs from 'fs';
import { readFile } from 'node:fs/promises';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VercelAppTokenError } from './auth-errors';
import {
  createVercelAppAuthHeaders,
  createVercelAppTokenProvider,
  type VercelAppTokenProviderOptions,
} from './create-vercel-app-token-provider';
import { oidcTokenFromFile } from './oidc-token-from-file';

// The real readFile, so that a test can make one read hang.
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, readFile: vi.fn(actual.readFile) };
});

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {}
): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Bad Request',
    headers: new Headers(headers),
    json: async () => body,
  } as unknown as Response;
}

function tokenResponse(accessToken: string, expiresIn = 600): Response {
  return jsonResponse({
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: expiresIn,
    scope: '',
  });
}

/** Like a fetch to a token endpoint that hangs: it settles only when the request is aborted. */
function hangUntilAborted(_url: string, init: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
  });
}

const app = { clientId: 'cl_test', teamId: 'team_test' };

/** A JWT with these claims and no valid signature. */
function jwt(claims: Record<string, unknown>): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'RS256' })}.${encode(claims)}.signature`;
}

describe('createVercelAppTokenProvider', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let tmpDir: string;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    // A random factor of 1, so that the first wait after a failure is exactly
    // 5 seconds.
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    tmpDir = path.join(os.tmpdir(), `test-${randomUUID()}`);
    fs.mkdirSync(tmpDir, { recursive: true });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  /** The form body of the n-th token request. */
  function sentForm(call = 0): URLSearchParams {
    return new URLSearchParams(String(fetchMock.mock.calls[call][1].body));
  }

  function useClock(start = '2026-01-01T00:00:00Z') {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(start));
  }

  /** Like `useClock`, and also fakes `setTimeout`, so that a test can run out the wait of a call. */
  function useClockAndTimers(start = '2026-01-01T00:00:00Z') {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date(start));
  }

  /** Whether `promise` has settled, after the work that is ready has run. */
  async function isSettled(promise: Promise<unknown>): Promise<boolean> {
    let settled = false;
    promise.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      }
    );
    await new Promise(resolve => setImmediate(resolve));
    return settled;
  }

  /** Lets work in the background, such as a refresh, run until it waits for I/O. */
  function flush(): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, 0));
  }

  /** Runs `check` until it passes. Unlike `vi.waitFor`, it does not move the clock. */
  async function eventually(check: () => unknown): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await check();
        return;
      } catch (error) {
        if (attempt >= 100) {
          throw error;
        }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    }
  }

  it('sends the OIDC token with the client_credentials grant', async () => {
    fetchMock.mockResolvedValue(tokenResponse('vca_abc'));
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const getToken = createVercelAppTokenProvider({
      ...app,
      oidcToken: 'header.payload.signature',
    });

    expect(await getToken()).toBe('vca_abc');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.vercel.com/login/oauth/token');
    expect(init.method).toBe('POST');
    // The exact set of headers: no Authorization header next to the assertion.
    expect(init.headers).toEqual({
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
      'User-Agent': expect.stringMatching(/^@vercel\/oidc@/),
    });
    expect(timeout).toHaveBeenCalledWith(30_000);
    expect(init.signal).toBe(timeout.mock.results[0].value);
    // The exact set of fields: no client secret next to the client assertion.
    expect(Object.fromEntries(sentForm())).toEqual({
      grant_type: 'client_credentials',
      client_id: 'cl_test',
      client_assertion_type:
        'urn:vercel:params:oauth:client-assertion-type:oidc-bearer',
      client_assertion: 'header.payload.signature',
      team_id: 'team_test',
    });
  });

  it('sends the client secret with client_secret_post', async () => {
    fetchMock.mockResolvedValue(tokenResponse('vca_abc'));
    const getToken = createVercelAppTokenProvider({
      ...app,
      clientSecret: 'secret+/=',
    });

    expect(await getToken()).toBe('vca_abc');

    // The exact set of fields: no client assertion next to the client secret.
    expect(Object.fromEntries(sentForm())).toEqual({
      grant_type: 'client_credentials',
      client_id: 'cl_test',
      client_secret: 'secret+/=',
      team_id: 'team_test',
    });
  });

  it('form-encodes the request body', async () => {
    fetchMock.mockResolvedValue(tokenResponse('vca_abc'));
    const getToken = createVercelAppTokenProvider({
      ...app,
      oidcToken: 'a+b/c=d&e',
    });

    await getToken();

    expect(String(fetchMock.mock.calls[0][1].body)).toContain(
      'client_assertion=a%2Bb%2Fc%3Dd%26e'
    );
  });

  it.each([
    ['team issuer', 'https://oidc.vercel.com/acme'],
    ['global issuer', 'https://oidc.vercel.com'],
  ])('sends the owner_id claim of a Vercel OIDC token (%s) as the team_id', async (_label, iss) => {
    fetchMock.mockResolvedValue(tokenResponse('vca_abc'));
    const getToken = createVercelAppTokenProvider({
      clientId: 'cl_test',
      oidcToken: jwt({
        iss,
        owner_id: 'team_owner',
      }),
    });

    expect(await getToken()).toBe('vca_abc');

    expect(sentForm().get('team_id')).toBe('team_owner');
  });

  it('sends the teamId instead of the owner_id claim', async () => {
    fetchMock.mockResolvedValue(tokenResponse('vca_abc'));
    const getToken = createVercelAppTokenProvider({
      ...app,
      oidcToken: jwt({
        iss: 'https://oidc.vercel.com/acme',
        owner_id: 'team_owner',
      }),
    });

    await getToken();

    expect(sentForm().get('team_id')).toBe('team_test');
  });

  it.each([
    [
      'a JWT without an owner_id claim',
      jwt({
        iss: 'https://kubernetes.default.svc',
        sub: 'system:serviceaccount:default:app',
      }),
    ],
    [
      'a non-Vercel JWT with an owner_id claim',
      jwt({
        iss: 'https://idp.example.com',
        owner_id: 'eng-platform',
      }),
    ],
    [
      'a non-Vercel JWT whose issuer only shares the Vercel prefix',
      jwt({
        iss: 'https://oidc.vercel.com.example',
        owner_id: 'team_other',
      }),
    ],
    [
      'a Vercel JWT whose owner_id is not a team ID',
      jwt({
        iss: 'https://oidc.vercel.com/acme',
        owner_id: 'user_123',
      }),
    ],
    ['a token without a payload', 'jwt'],
    [
      'a payload that is not JSON',
      `header.${Buffer.from('not json').toString('base64url')}.signature`,
    ],
  ])('sends no team_id without a teamId for %s', async (_name, oidcToken) => {
    fetchMock.mockResolvedValue(tokenResponse('vca_abc'));
    const getToken = createVercelAppTokenProvider({
      clientId: 'cl_test',
      oidcToken,
    });

    expect(await getToken()).toBe('vca_abc');

    expect(sentForm().has('team_id')).toBe(false);
  });

  it('reuses the cached token until 60 seconds before it expires', async () => {
    useClock();
    fetchMock
      .mockResolvedValueOnce(tokenResponse('vca_first'))
      .mockResolvedValueOnce(tokenResponse('vca_second'));
    const getToken = createVercelAppTokenProvider({ ...app, oidcToken: 'jwt' });

    expect(await getToken()).toBe('vca_first');
    vi.setSystemTime(new Date('2026-01-01T00:08:59Z'));
    expect(await getToken()).toBe('vca_first');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 600 seconds of lifetime minus the 60-second buffer. The cached token is
    // still valid, so the new token is fetched in the background.
    vi.setSystemTime(new Date('2026-01-01T00:09:00Z'));
    expect(await getToken()).toBe('vca_first');
    await flush();
    expect(await getToken()).toBe('vca_second');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('uses expirationBufferMs to decide when to get a new token', async () => {
    useClock();
    fetchMock
      .mockResolvedValueOnce(tokenResponse('vca_first'))
      .mockResolvedValueOnce(tokenResponse('vca_second'));
    const getToken = createVercelAppTokenProvider({
      ...app,
      oidcToken: 'jwt',
      expirationBufferMs: 300_000,
    });

    expect(await getToken()).toBe('vca_first');
    vi.setSystemTime(new Date('2026-01-01T00:04:59Z'));
    expect(await getToken()).toBe('vca_first');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date('2026-01-01T00:05:00Z'));
    expect(await getToken()).toBe('vca_first');
    await flush();
    expect(await getToken()).toBe('vca_second');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('limits the buffer to half of the token lifetime', async () => {
    useClock();
    fetchMock
      .mockResolvedValueOnce(tokenResponse('vca_first', 60))
      .mockResolvedValueOnce(tokenResponse('vca_second', 60));
    // The default 60-second buffer equals the 60-second lifetime.
    const getToken = createVercelAppTokenProvider({ ...app, oidcToken: 'jwt' });

    expect(await getToken()).toBe('vca_first');
    vi.setSystemTime(new Date('2026-01-01T00:00:29Z'));
    expect(await getToken()).toBe('vca_first');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date('2026-01-01T00:00:30Z'));
    expect(await getToken()).toBe('vca_first');
    await flush();
    expect(await getToken()).toBe('vca_second');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('returns the cached token while it is valid if an early swap fails', async () => {
    useClock();
    fetchMock
      .mockResolvedValueOnce(tokenResponse('vca_first'))
      .mockResolvedValue(
        jsonResponse({ error: 'server_error', error_description: 'Down.' }, 500)
      );
    const getToken = createVercelAppTokenProvider({ ...app, oidcToken: 'jwt' });

    expect(await getToken()).toBe('vca_first');
    // The second half of the 60-second buffer: the call waits for the swap.
    // The swap fails, and the cached token is still valid.
    vi.setSystemTime(new Date('2026-01-01T00:09:30Z'));
    expect(await getToken()).toBe('vca_first');
    await flush();
    expect(await getToken()).toBe('vca_first');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // After the token expires, the failure is returned.
    vi.setSystemTime(new Date('2026-01-01T00:10:00Z'));
    await expect(getToken()).rejects.toThrow('server_error: Down.');
  });

  it('does not cache a token without expires_in', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ access_token: 'vca_abc', token_type: 'Bearer' })
    );
    const getToken = createVercelAppTokenProvider({ ...app, oidcToken: 'jwt' });

    await getToken();
    await getToken();

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reads the OIDC token file again for each new token', async () => {
    useClock();
    const tokenFile = path.join(tmpDir, 'token');
    fs.writeFileSync(tokenFile, 'first.jwt.token\n');
    fetchMock
      .mockResolvedValueOnce(tokenResponse('vca_first'))
      .mockResolvedValueOnce(tokenResponse('vca_second'));
    const getToken = createVercelAppTokenProvider({
      ...app,
      oidcToken: oidcTokenFromFile(tokenFile),
    });

    expect(await getToken()).toBe('vca_first');
    fs.writeFileSync(tokenFile, 'second.jwt.token\n');
    expect(await getToken()).toBe('vca_first');
    vi.setSystemTime(new Date('2026-01-01T00:09:00Z'));
    expect(await getToken()).toBe('vca_first');
    await eventually(async () => expect(await getToken()).toBe('vca_second'));

    expect(sentForm(0).get('client_assertion')).toBe('first.jwt.token');
    expect(sentForm(1).get('client_assertion')).toBe('second.jwt.token');
  });

  it('calls the OIDC token function only to get a new token', async () => {
    useClock();
    const oidcToken = vi
      .fn()
      .mockResolvedValueOnce('first.jwt')
      .mockResolvedValueOnce('second.jwt');
    fetchMock
      .mockResolvedValueOnce(tokenResponse('vca_first'))
      .mockResolvedValueOnce(tokenResponse('vca_second'));
    const getToken = createVercelAppTokenProvider({ ...app, oidcToken });

    await getToken();
    await getToken();
    expect(oidcToken).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date('2026-01-01T00:09:00Z'));
    expect(await getToken()).toBe('vca_first');
    await flush();
    expect(await getToken()).toBe('vca_second');
    expect(oidcToken).toHaveBeenCalledTimes(2);
    expect(sentForm(1).get('client_assertion')).toBe('second.jwt');
  });

  it('shares one request between calls that run at the same time', async () => {
    let resolveFetch: (response: Response) => void = () => {};
    fetchMock.mockReturnValue(
      new Promise<Response>(resolve => {
        resolveFetch = resolve;
      })
    );
    const oidcToken = vi.fn(async () => 'jwt');
    const getToken = createVercelAppTokenProvider({ ...app, oidcToken });

    const calls = [getToken(), getToken(), getToken()];
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    resolveFetch(tokenResponse('vca_shared'));

    expect(await Promise.all(calls)).toEqual([
      'vca_shared',
      'vca_shared',
      'vca_shared',
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(oidcToken).toHaveBeenCalledTimes(1);
  });

  it('gives up on an OIDC token read that never settles, then reads again', async () => {
    useClock();
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => realTimeout(20));
    fetchMock.mockResolvedValue(tokenResponse('vca_abc'));
    const oidcToken = vi
      .fn()
      .mockReturnValueOnce(new Promise<string>(() => {}))
      .mockResolvedValueOnce('jwt');
    const getToken = createVercelAppTokenProvider({ ...app, oidcToken });

    await expect(getToken()).rejects.toThrow(
      'The operation was aborted due to timeout'
    );
    vi.setSystemTime(new Date('2026-01-01T00:00:05Z'));
    expect(await getToken()).toBe('vca_abc');
    expect(oidcToken).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('waits for the same OIDC token file read until that read settles', async () => {
    // Each read that never settles blocks a libuv threadpool thread, so a
    // retry must not start another read.
    vi.mocked(readFile).mockClear();
    useClock();
    // Only the first refresh gets a short deadline. The last refresh reads a
    // real file, which can take longer than 20 ms on a busy machine.
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, 'timeout').mockImplementationOnce(() =>
      realTimeout(20)
    );
    fetchMock
      .mockResolvedValueOnce(tokenResponse('vca_first'))
      .mockResolvedValueOnce(tokenResponse('vca_second'));
    let finishRead: (content: string) => void = () => {};
    vi.mocked(readFile).mockImplementationOnce(
      () =>
        new Promise<string>(resolve => {
          finishRead = resolve;
        })
    );
    const tokenFile = path.join(tmpDir, 'token');
    const getToken = createVercelAppTokenProvider({
      ...app,
      oidcToken: oidcTokenFromFile(tokenFile),
    });

    await expect(getToken()).rejects.toThrow(
      'The operation was aborted due to timeout'
    );
    vi.setSystemTime(new Date('2026-01-01T00:00:05Z'));
    const retry = getToken();
    finishRead('late.jwt.token\n');
    expect(await retry).toBe('vca_first');
    expect(readFile).toHaveBeenCalledTimes(1);
    expect(sentForm(0).get('client_assertion')).toBe('late.jwt.token');

    // The read has settled, so the next new token reads the file again.
    fs.writeFileSync(tokenFile, 'fresh.jwt.token\n');
    vi.setSystemTime(new Date('2026-01-01T00:09:05Z'));
    expect(await getToken()).toBe('vca_first');
    await eventually(async () => expect(await getToken()).toBe('vca_second'));
    expect(readFile).toHaveBeenCalledTimes(2);
    expect(sentForm(1).get('client_assertion')).toBe('fresh.jwt.token');
  });

  it('sends no new request for 5 seconds after a failed refresh', async () => {
    useClock();
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({ error: 'server_error', error_description: 'Down.' }, 500)
      )
      .mockResolvedValueOnce(tokenResponse('vca_retry'));
    const getToken = createVercelAppTokenProvider({ ...app, oidcToken: 'jwt' });

    await expect(getToken()).rejects.toThrow('server_error: Down.');
    vi.setSystemTime(new Date('2026-01-01T00:00:04.999Z'));
    await expect(getToken()).rejects.toThrow('server_error: Down.');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date('2026-01-01T00:00:05Z'));
    expect(await getToken()).toBe('vca_retry');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('doubles the wait after each failed refresh, up to 30 seconds', async () => {
    useClock();
    fetchMock.mockResolvedValue(
      jsonResponse({ error: 'server_error', error_description: 'Down.' }, 500)
    );
    const getToken = createVercelAppTokenProvider({ ...app, oidcToken: 'jwt' });

    let at = Date.parse('2026-01-01T00:00:00Z');
    const waits = [5_000, 10_000, 20_000, 30_000, 30_000];
    for (const [index, waitMs] of waits.entries()) {
      await expect(getToken()).rejects.toThrow('server_error: Down.');
      expect(fetchMock).toHaveBeenCalledTimes(index + 1);
      vi.setSystemTime(at + waitMs - 1);
      await expect(getToken()).rejects.toThrow('server_error: Down.');
      expect(fetchMock).toHaveBeenCalledTimes(index + 1);
      at += waitMs;
      vi.setSystemTime(at);
    }
  });

  it('waits 5 seconds again after a successful refresh', async () => {
    useClock();
    const failed = () =>
      jsonResponse({ error: 'server_error', error_description: 'Down.' }, 500);
    fetchMock
      .mockResolvedValueOnce(failed())
      .mockResolvedValueOnce(failed())
      .mockResolvedValueOnce(tokenResponse('vca_first', 60))
      .mockResolvedValueOnce(failed())
      .mockResolvedValueOnce(tokenResponse('vca_second', 60));
    const getToken = createVercelAppTokenProvider({ ...app, oidcToken: 'jwt' });

    await expect(getToken()).rejects.toThrow('Down.');
    vi.setSystemTime(new Date('2026-01-01T00:00:05Z'));
    await expect(getToken()).rejects.toThrow('Down.');
    // The second failure waits 10 seconds.
    vi.setSystemTime(new Date('2026-01-01T00:00:15Z'));
    expect(await getToken()).toBe('vca_first');
    // After the token expires, the first failure since the success waits 5
    // seconds.
    vi.setSystemTime(new Date('2026-01-01T00:01:15Z'));
    await expect(getToken()).rejects.toThrow('Down.');
    vi.setSystemTime(new Date('2026-01-01T00:01:20Z'));
    expect(await getToken()).toBe('vca_second');
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('multiplies the wait by a random factor from 0.5 to 1.5', async () => {
    useClock();
    fetchMock.mockResolvedValue(
      jsonResponse({ error: 'server_error', error_description: 'Down.' }, 500)
    );
    const getToken = createVercelAppTokenProvider({ ...app, oidcToken: 'jwt' });

    // 5 seconds times 0.5.
    vi.mocked(Math.random).mockReturnValue(0);
    await expect(getToken()).rejects.toThrow('Down.');
    vi.setSystemTime(new Date('2026-01-01T00:00:02.499Z'));
    await expect(getToken()).rejects.toThrow('Down.');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 10 seconds times 1.25.
    vi.mocked(Math.random).mockReturnValue(0.75);
    vi.setSystemTime(new Date('2026-01-01T00:00:02.500Z'));
    await expect(getToken()).rejects.toThrow('Down.');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.setSystemTime(new Date('2026-01-01T00:00:14.999Z'));
    await expect(getToken()).rejects.toThrow('Down.');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.setSystemTime(new Date('2026-01-01T00:00:15Z'));
    await expect(getToken()).rejects.toThrow('Down.');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('keeps the Retry-After time of a rate-limited response', async () => {
    useClock();
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              code: 'rate_limited',
              message:
                'Too many requests - try again in 23 seconds (more than 300, code: "api-login-oauth2-token-ip").',
            },
          },
          429,
          { 'Retry-After': '23' }
        )
      )
      .mockResolvedValueOnce(tokenResponse('vca_abc'));
    const getToken = createVercelAppTokenProvider({ ...app, oidcToken: 'jwt' });

    const error = await getToken().catch(error => error);

    expect(error).toBeInstanceOf(VercelAppTokenError);
    expect(error.status).toBe(429);
    expect(error.retryAfterMs).toBe(23_000);
    vi.setSystemTime(new Date('2026-01-01T00:00:22.999Z'));
    await expect(getToken()).rejects.toBe(error);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date('2026-01-01T00:00:23Z'));
    expect(await getToken()).toBe('vca_abc');
  });

  it.each([
    ['a number of seconds', '30', 30_000],
    ['an HTTP date', 'Thu, 01 Jan 2026 00:00:30 GMT', 30_000],
    ['more than 5 minutes', '3600', 300_000],
  ])('waits for a Retry-After time of %s', async (_name, retryAfter, waitMs) => {
    useClock();
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({ error: 'temporarily_unavailable' }, 503, {
          'Retry-After': retryAfter,
        })
      )
      .mockResolvedValueOnce(tokenResponse('vca_abc'));
    const getToken = createVercelAppTokenProvider({ ...app, oidcToken: 'jwt' });
    const start = Date.parse('2026-01-01T00:00:00Z');

    await expect(getToken()).rejects.toThrow('temporarily_unavailable');
    vi.setSystemTime(start + waitMs - 1);
    await expect(getToken()).rejects.toThrow('temporarily_unavailable');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.setSystemTime(start + waitMs);
    expect(await getToken()).toBe('vca_abc');
  });

  // The server sends whole seconds, and 0 after its limit has reset.
  it.each([
    '1',
    '0',
  ])('keeps the 5-second backoff for a Retry-After time of %s seconds', async retryAfter => {
    useClock();
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse(
          { error: { code: 'rate_limited', message: 'Too many requests.' } },
          429,
          { 'Retry-After': retryAfter }
        )
      )
      .mockResolvedValueOnce(tokenResponse('vca_abc'));
    const getToken = createVercelAppTokenProvider({
      ...app,
      oidcToken: 'jwt',
    });

    await expect(getToken()).rejects.toThrow('rate_limited');
    vi.setSystemTime(new Date('2026-01-01T00:00:04.999Z'));
    await expect(getToken()).rejects.toThrow('rate_limited');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date('2026-01-01T00:00:05Z'));
    expect(await getToken()).toBe('vca_abc');
  });

  it('returns the cached token without a request for 5 seconds after a failed early swap', async () => {
    useClock();
    fetchMock
      .mockResolvedValueOnce(tokenResponse('vca_first'))
      .mockResolvedValueOnce(
        jsonResponse({ error: 'server_error', error_description: 'Down.' }, 500)
      )
      .mockResolvedValueOnce(tokenResponse('vca_second'));
    const getToken = createVercelAppTokenProvider({ ...app, oidcToken: 'jwt' });

    expect(await getToken()).toBe('vca_first');
    // The first half of the 60-second buffer, so the swap runs in the
    // background.
    vi.setSystemTime(new Date('2026-01-01T00:09:05Z'));
    expect(await getToken()).toBe('vca_first');
    await flush();
    for (let i = 0; i < 10; i++) {
      expect(await getToken()).toBe('vca_first');
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);

    vi.setSystemTime(new Date('2026-01-01T00:09:10Z'));
    expect(await getToken()).toBe('vca_first');
    await flush();
    expect(await getToken()).toBe('vca_second');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('refreshes in the background while the cached token is valid', async () => {
    useClock();
    let resolveFetch: (response: Response) => void = () => {};
    fetchMock
      .mockResolvedValueOnce(tokenResponse('vca_first'))
      .mockReturnValueOnce(
        new Promise<Response>(resolve => {
          resolveFetch = resolve;
        })
      );
    const getToken = createVercelAppTokenProvider({ ...app, oidcToken: 'jwt' });

    expect(await getToken()).toBe('vca_first');
    vi.setSystemTime(new Date('2026-01-01T00:09:00Z'));
    // The token endpoint has not answered, but no call waits for it.
    expect(await Promise.all([getToken(), getToken(), getToken()])).toEqual([
      'vca_first',
      'vca_first',
      'vca_first',
    ]);
    await eventually(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    resolveFetch(tokenResponse('vca_second'));
    await eventually(async () => expect(await getToken()).toBe('vca_second'));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('waits for the new token in the second half of the buffer', async () => {
    useClock();
    fetchMock
      .mockResolvedValueOnce(tokenResponse('vca_first'))
      .mockResolvedValueOnce(tokenResponse('vca_second'));
    const getToken = createVercelAppTokenProvider({ ...app, oidcToken: 'jwt' });

    expect(await getToken()).toBe('vca_first');
    // 30 seconds before the token expires: the second half of the 60-second
    // buffer.
    vi.setSystemTime(new Date('2026-01-01T00:09:30Z'));
    expect(await getToken()).toBe('vca_second');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('gets the cached token when a refresh in the second half hangs', async () => {
    useClockAndTimers();
    // The real deadline is 30 seconds. The test ends the refresh itself.
    const deadline = new AbortController();
    vi.spyOn(AbortSignal, 'timeout')
      .mockImplementationOnce(() => new AbortController().signal)
      .mockImplementationOnce(() => deadline.signal);
    fetchMock
      .mockResolvedValueOnce(tokenResponse('vca_first'))
      .mockImplementationOnce(hangUntilAborted);
    const getToken = createVercelAppTokenProvider({ ...app, oidcToken: 'jwt' });

    expect(await getToken()).toBe('vca_first');
    // The token expires at 00:10:00. The first call in the buffer comes at
    // 00:09:40, in the second half, and the token endpoint hangs. The cached
    // token has 20 seconds left, so the call waits for at most 10 seconds.
    vi.setSystemTime(new Date('2026-01-01T00:09:40Z'));
    const first = getToken();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(await isSettled(first)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await first).toBe('vca_first');

    // A later call has less time left, so it waits for a shorter time.
    vi.setSystemTime(new Date('2026-01-01T00:09:56Z'));
    const second = getToken();
    await vi.advanceTimersByTimeAsync(1_999);
    expect(await isSettled(second)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await second).toBe('vca_first');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // After the cached token expires, a call waits for the refresh that still
    // runs, and gets its error when the deadline ends it.
    vi.setSystemTime(new Date('2026-01-01T00:10:10Z'));
    const late = getToken();
    deadline.abort(
      new DOMException(
        'The operation was aborted due to timeout',
        'TimeoutError'
      )
    );
    await expect(late).rejects.toThrow(
      'The operation was aborted due to timeout'
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('gets the new token when a slow refresh in the second half finishes in time', async () => {
    useClockAndTimers();
    let resolveFetch: (response: Response) => void = () => {};
    fetchMock
      .mockResolvedValueOnce(tokenResponse('vca_first'))
      .mockReturnValueOnce(
        new Promise<Response>(resolve => {
          resolveFetch = resolve;
        })
      );
    const getToken = createVercelAppTokenProvider({ ...app, oidcToken: 'jwt' });

    expect(await getToken()).toBe('vca_first');
    // At 00:09:40, the call waits for at most 10 seconds. The token endpoint
    // answers after 9 seconds.
    vi.setSystemTime(new Date('2026-01-01T00:09:40Z'));
    const call = getToken();
    await vi.advanceTimersByTimeAsync(9_000);
    expect(await isSettled(call)).toBe(false);
    resolveFetch(tokenResponse('vca_second'));

    expect(await call).toBe('vca_second');
    // The wait of the call has no timer left.
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the refresh running after a call in the second half gets the cached token', async () => {
    useClockAndTimers();
    let resolveFetch: (response: Response) => void = () => {};
    fetchMock
      .mockResolvedValueOnce(tokenResponse('vca_first'))
      .mockReturnValueOnce(
        new Promise<Response>(resolve => {
          resolveFetch = resolve;
        })
      );
    const getToken = createVercelAppTokenProvider({ ...app, oidcToken: 'jwt' });

    expect(await getToken()).toBe('vca_first');
    vi.setSystemTime(new Date('2026-01-01T00:09:40Z'));
    const call = getToken();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await call).toBe('vca_first');

    // The token endpoint answers the same request later, before the cached
    // token expires. A call then gets the new token with no new request.
    vi.setSystemTime(new Date('2026-01-01T00:09:55Z'));
    const next = getToken();
    resolveFetch(tokenResponse('vca_second'));
    expect(await next).toBe('vca_second');
    expect(await getToken()).toBe('vca_second');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('waits for the new token when the cached token has expired', async () => {
    useClock();
    let resolveFetch: (response: Response) => void = () => {};
    fetchMock
      .mockResolvedValueOnce(tokenResponse('vca_first'))
      .mockReturnValueOnce(
        new Promise<Response>(resolve => {
          resolveFetch = resolve;
        })
      );
    const getToken = createVercelAppTokenProvider({ ...app, oidcToken: 'jwt' });

    expect(await getToken()).toBe('vca_first');
    vi.setSystemTime(new Date('2026-01-01T00:10:00Z'));
    const call = getToken();
    await eventually(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    resolveFetch(tokenResponse('vca_second'));

    expect(await call).toBe('vca_second');
  });

  it('keeps the error of a background refresh for the next call', async () => {
    useClock();
    let rejectFetch: (error: Error) => void = () => {};
    fetchMock
      .mockResolvedValueOnce(tokenResponse('vca_first'))
      .mockReturnValueOnce(
        new Promise<Response>((_resolve, reject) => {
          rejectFetch = reject;
        })
      );
    const getToken = createVercelAppTokenProvider({ ...app, oidcToken: 'jwt' });

    expect(await getToken()).toBe('vca_first');
    vi.setSystemTime(new Date('2026-01-01T00:09:15Z'));
    expect(await getToken()).toBe('vca_first');
    await eventually(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    // The cached token expires while the request runs. When the request
    // fails, no call waits for it, and the failure must not be an unhandled
    // rejection.
    vi.setSystemTime(new Date('2026-01-01T00:10:00Z'));
    rejectFetch(new Error('network down'));
    await flush();

    await expect(getToken()).rejects.toThrow('network down');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('includes the OAuth error and description in the error', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        {
          error: 'invalid_client',
          error_description: 'Invalid client credentials.',
        },
        400
      )
    );
    const getToken = createVercelAppTokenProvider({ ...app, oidcToken: 'jwt' });

    const error = await getToken().catch(error => error);

    expect(error).toBeInstanceOf(VercelAppTokenError);
    expect(error.message).toBe(
      'Failed to get a Vercel App token (HTTP 400): invalid_client: Invalid client credentials.'
    );
    expect(error.code).toBe('invalid_client');
    expect(error.status).toBe(400);
  });

  it('includes the code and message of a rate-limited response', async () => {
    // A rate-limited request gets the Vercel API error object, not an OAuth
    // error.
    const message =
      'Too many requests - try again in 23 seconds (more than 300, code: "api-login-oauth2-token-ip").';
    fetchMock.mockResolvedValue(
      jsonResponse({ error: { code: 'rate_limited', message } }, 429, {
        'Retry-After': '23',
      })
    );
    const getToken = createVercelAppTokenProvider({ ...app, oidcToken: 'jwt' });

    const error = await getToken().catch(error => error);

    expect(error).toBeInstanceOf(VercelAppTokenError);
    expect(error.message).toBe(
      `Failed to get a Vercel App token (HTTP 429): rate_limited: ${message}`
    );
    expect(error.code).toBe('rate_limited');
    expect(error.status).toBe(429);
    expect(error.retryAfterMs).toBe(23_000);
  });

  it('uses the status text when the error body is not JSON', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 502,
      statusText: 'Bad Gateway',
      headers: new Headers(),
      json: async () => {
        throw new SyntaxError('Unexpected token');
      },
    } as unknown as Response);
    const getToken = createVercelAppTokenProvider({ ...app, oidcToken: 'jwt' });

    await expect(getToken()).rejects.toThrow(
      'Failed to get a Vercel App token (HTTP 502): Bad Gateway'
    );
  });

  it('passes on a timeout while the body of a success response is read', async () => {
    const timeoutError = new DOMException(
      'The operation was aborted due to timeout',
      'TimeoutError'
    );
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => {
        throw timeoutError;
      },
    } as unknown as Response);
    const getToken = createVercelAppTokenProvider({ ...app, oidcToken: 'jwt' });

    await expect(getToken()).rejects.toBe(timeoutError);
  });

  it.each([
    [
      'no access token',
      { token_type: 'Bearer', expires_in: 600 },
      'response did not contain an access token',
    ],
    [
      'a DPoP token',
      { access_token: 'vca_abc', token_type: 'DPoP', expires_in: 600 },
      'response did not contain a Bearer token',
    ],
    [
      'a body that is not an object',
      'vca_abc',
      'response was not a JSON object',
    ],
  ])('rejects a response with %s', async (_name, body, message) => {
    fetchMock.mockResolvedValue(jsonResponse(body));
    const getToken = createVercelAppTokenProvider({ ...app, oidcToken: 'jwt' });

    const error = await getToken().catch(error => error);

    expect(error).toBeInstanceOf(VercelAppTokenError);
    expect(error.message).toBe(`Failed to get a Vercel App token: ${message}`);
  });

  it('does not cache a failed request', async () => {
    useClock();
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: 'temporarily_unavailable',
            error_description: 'Try again later.',
          },
          503
        )
      )
      .mockResolvedValueOnce(tokenResponse('vca_retry'));
    const getToken = createVercelAppTokenProvider({ ...app, oidcToken: 'jwt' });

    await expect(getToken()).rejects.toThrow('temporarily_unavailable');
    vi.setSystemTime(new Date('2026-01-01T00:00:05Z'));
    expect(await getToken()).toBe('vca_retry');
  });

  it('includes the file path when the OIDC token file is empty', async () => {
    const tokenFile = path.join(tmpDir, 'token');
    fs.writeFileSync(tokenFile, ' \n');
    const getToken = createVercelAppTokenProvider({
      ...app,
      oidcToken: oidcTokenFromFile(tokenFile),
    });

    await expect(getToken()).rejects.toThrow(
      `The OIDC token file is empty: ${tokenFile}`
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a missing OIDC token file', async () => {
    const getToken = createVercelAppTokenProvider({
      ...app,
      oidcToken: oidcTokenFromFile(path.join(tmpDir, 'missing')),
    });

    await expect(getToken()).rejects.toThrow('ENOENT');
  });

  it('validates the options', () => {
    expect(() =>
      createVercelAppTokenProvider({ ...app, clientId: '', oidcToken: 'jwt' })
    ).toThrow('`clientId` is required.');
    for (const expirationBufferMs of [-1, Number.NaN]) {
      expect(() =>
        createVercelAppTokenProvider({
          ...app,
          oidcToken: 'jwt',
          expirationBufferMs,
        })
      ).toThrow('`expirationBufferMs` must be 0 or more.');
    }
    expect(() =>
      createVercelAppTokenProvider({ ...app } as VercelAppTokenProviderOptions)
    ).toThrow('Pass exactly one of `oidcToken` or `clientSecret`.');
    expect(() =>
      createVercelAppTokenProvider({
        ...app,
        oidcToken: 'jwt',
        clientSecret: 'secret',
      })
    ).toThrow('Pass exactly one of `oidcToken` or `clientSecret`.');
    expect(() =>
      createVercelAppTokenProvider({ ...app, clientSecret: '' })
    ).toThrow('`clientSecret` must not be empty.');
    expect(() =>
      createVercelAppTokenProvider({ ...app, oidcToken: '' })
    ).toThrow('`oidcToken` must not be empty.');
    expect(() => oidcTokenFromFile('')).toThrow('`filePath` is required.');
  });

  it('builds the auth headers of a request with the cached token', async () => {
    fetchMock.mockResolvedValue(tokenResponse('vca_headers'));
    const getAuthHeaders = createVercelAppAuthHeaders({
      ...app,
      oidcToken: 'jwt',
    });

    await expect(
      getAuthHeaders('POST', 'https://api.vercel.com/v1/connect/token/x')
    ).resolves.toEqual({ authorization: 'Bearer vca_headers' });
    await expect(
      getAuthHeaders('GET', 'https://api.vercel.com/v2/user')
    ).resolves.toEqual({ authorization: 'Bearer vca_headers' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
