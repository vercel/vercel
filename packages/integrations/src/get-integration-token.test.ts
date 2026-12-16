import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@vercel/oidc', () => ({
  getVercelOidcToken: vi.fn(),
}));

import { getVercelOidcToken } from '@vercel/oidc';
import { getIntegrationToken } from './get-integration-token';
import { IntegrationTokenError } from './errors';

const getVercelOidcTokenMock = vi.mocked(getVercelOidcToken);

const OIDC_TOKEN = 'oidc-token';

function minted(token: string, expiresIn = 900) {
  return {
    token,
    tokenType: 'bearer',
    expiresIn,
    expiresAt: Date.now() + expiresIn * 1000,
  };
}

/**
 * Returns a fetch mock implementation that produces a fresh `Response` on every
 * call, so the body isn't consumed across repeated invocations.
 */
function fetchReturning(body: unknown, init?: ResponseInit) {
  return async () =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status: 200,
      ...init,
    });
}

let resourceCounter = 0;

/** Each test uses its own resource id so the module-level cache doesn't leak. */
function nextResourceId() {
  resourceCounter += 1;
  return `store_${resourceCounter}`;
}

/** Lets a background refresh finish. */
function settle() {
  return new Promise(resolve => setTimeout(resolve, 0));
}

describe('getIntegrationToken', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    getVercelOidcTokenMock.mockReset();
    getVercelOidcTokenMock.mockResolvedValue(OIDC_TOKEN);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('mints a token for a resource with the deployment OIDC token', async () => {
    const resourceId = nextResourceId();
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(fetchReturning(minted('resource-token')));

    await expect(getIntegrationToken(resourceId)).resolves.toBe(
      'resource-token'
    );

    expect(getVercelOidcTokenMock).toHaveBeenCalledWith();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect((url as URL).toString()).toBe(
      `https://api.vercel.com/v1/integrations/resources/${resourceId}/token`
    );
    expect(init?.method).toBe('POST');
    expect((init?.headers as Record<string, string>).authorization).toBe(
      `Bearer ${OIDC_TOKEN}`
    );
    expect((init?.headers as Record<string, string>)['content-type']).toBe(
      'application/json'
    );
  });

  test('passes the role as a query parameter', async () => {
    const resourceId = nextResourceId();
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(fetchReturning(minted('readonly-token')));

    await getIntegrationToken(resourceId, { role: 'readonly' });

    const [url] = fetchMock.mock.calls[0];
    expect((url as URL).toString()).toBe(
      `https://api.vercel.com/v1/integrations/resources/${resourceId}/token?role=readonly`
    );
  });

  test('sends a product alias with a prefix as one encoded path segment', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(fetchReturning(minted('alias-token')));

    await expect(getIntegrationToken('acme-corp/CACHE')).resolves.toBe(
      'alias-token'
    );

    const [url] = fetchMock.mock.calls[0];
    expect((url as URL).toString()).toBe(
      'https://api.vercel.com/v1/integrations/resources/acme-corp%2FCACHE/token'
    );
  });

  test('uses and caches an explicit Vercel token without fetching an OIDC token', async () => {
    const resourceId = nextResourceId();
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(fetchReturning(minted('resource-token')));

    await getIntegrationToken(resourceId, { vercelToken: 'my-token' });
    await getIntegrationToken(resourceId, { vercelToken: 'my-token' });

    expect(getVercelOidcTokenMock).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    expect((init?.headers as Record<string, string>).authorization).toBe(
      'Bearer my-token'
    );
  });

  test('caches tokens per Vercel token', async () => {
    const resourceId = nextResourceId();
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(fetchReturning(minted('token-a')))
      .mockImplementationOnce(fetchReturning(minted('token-b')));

    await expect(
      getIntegrationToken(resourceId, { vercelToken: 'a' })
    ).resolves.toBe('token-a');
    await expect(
      getIntegrationToken(resourceId, { vercelToken: 'b' })
    ).resolves.toBe('token-b');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('passes the team id as a query parameter', async () => {
    const resourceId = nextResourceId();
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(fetchReturning(minted('resource-token')));

    await getIntegrationToken(resourceId, { teamId: 'team_123' });

    const [url] = fetchMock.mock.calls[0];
    expect((url as URL).toString()).toBe(
      `https://api.vercel.com/v1/integrations/resources/${resourceId}/token?teamId=team_123`
    );
  });

  test('reuses a cached token without refreshing it while it is fresh', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const resourceId = nextResourceId();
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(fetchReturning(minted('first', 300)));

    await expect(getIntegrationToken(resourceId)).resolves.toBe('first');

    vi.advanceTimersByTime(179_000);
    await expect(getIntegrationToken(resourceId)).resolves.toBe('first');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('refreshes in the background shortly before expiry', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const resourceId = nextResourceId();
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(fetchReturning(minted('first', 300)))
      .mockImplementationOnce(fetchReturning(minted('second', 300)));

    await expect(getIntegrationToken(resourceId)).resolves.toBe('first');

    vi.advanceTimersByTime(181_000);
    await expect(getIntegrationToken(resourceId)).resolves.toBe('first');
    await expect(getIntegrationToken(resourceId)).resolves.toBe('first');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await settle();
    await expect(getIntegrationToken(resourceId)).resolves.toBe('second');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('keeps serving the cached token when a background refresh fails', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const resourceId = nextResourceId();
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(fetchReturning(minted('first', 300)))
      .mockImplementationOnce(
        fetchReturning('upstream timeout', { status: 502 })
      )
      .mockImplementationOnce(fetchReturning(minted('second', 300)));

    await getIntegrationToken(resourceId);
    vi.advanceTimersByTime(181_000);
    await expect(getIntegrationToken(resourceId)).resolves.toBe('first');

    await settle();
    await expect(getIntegrationToken(resourceId)).resolves.toBe('first');
    await settle();
    await expect(getIntegrationToken(resourceId)).resolves.toBe('second');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  test('waits for a new token once the cached one is about to expire', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const resourceId = nextResourceId();
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(fetchReturning(minted('first', 300)))
      .mockImplementationOnce(fetchReturning(minted('second', 300)));

    await getIntegrationToken(resourceId);
    vi.advanceTimersByTime(240_000);
    await expect(getIntegrationToken(resourceId)).resolves.toBe('second');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('caches tokens per role', async () => {
    const resourceId = nextResourceId();
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(fetchReturning(minted('default-token')))
      .mockImplementationOnce(fetchReturning(minted('readonly-token')));

    await expect(getIntegrationToken(resourceId)).resolves.toBe(
      'default-token'
    );
    await expect(
      getIntegrationToken(resourceId, { role: 'readonly' })
    ).resolves.toBe('readonly-token');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('shares one request between concurrent callers', async () => {
    const resourceId = nextResourceId();
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(fetchReturning(minted('resource-token')));

    const tokens = await Promise.all([
      getIntegrationToken(resourceId),
      getIntegrationToken(resourceId),
      getIntegrationToken(resourceId),
    ]);

    expect(tokens).toEqual([
      'resource-token',
      'resource-token',
      'resource-token',
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('does not cache failures', async () => {
    const resourceId = nextResourceId();
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(
        fetchReturning(
          { error: { code: 'not_found', message: 'Not found' } },
          { status: 404 }
        )
      )
      .mockImplementationOnce(fetchReturning(minted('resource-token')));

    await expect(getIntegrationToken(resourceId)).rejects.toBeInstanceOf(
      IntegrationTokenError
    );
    await expect(getIntegrationToken(resourceId)).resolves.toBe(
      'resource-token'
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('throws an IntegrationTokenError mapping the API error envelope', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      fetchReturning(
        {
          error: {
            code: 'invalid_role',
            message: 'Unknown role',
            role: 'admin',
          },
        },
        { status: 400, statusText: 'Bad Request' }
      )
    );

    await expect(
      getIntegrationToken(nextResourceId(), { role: 'admin' })
    ).rejects.toMatchObject({
      name: 'IntegrationTokenError',
      status: 400,
      code: 'invalid_role',
      message: 'Unknown role',
      metadata: { role: 'admin' },
    });
  });

  test('rejects an empty resource without calling the API', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');

    await expect(getIntegrationToken('')).rejects.toMatchObject({
      name: 'IntegrationTokenError',
      status: undefined,
      code: 'invalid_resource',
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getVercelOidcTokenMock).not.toHaveBeenCalled();
  });

  test('falls back to a generic error for a non-JSON error body', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      fetchReturning('upstream timeout', {
        status: 502,
        statusText: 'Bad Gateway',
      })
    );

    await expect(getIntegrationToken(nextResourceId())).rejects.toMatchObject({
      name: 'IntegrationTokenError',
      status: 502,
      code: 'request_failed',
      message: 'Integration token request failed with 502 Bad Gateway',
      metadata: { body: 'upstream timeout' },
    });
  });
});
