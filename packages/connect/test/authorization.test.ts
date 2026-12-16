import { getVercelOidcToken } from '@vercel/oidc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startAuthorization } from '../src/authorization.js';

vi.mock('@vercel/oidc', () => ({
  getVercelOidcToken: vi.fn(),
}));

const CONNECTOR = 'oauth/linear';
const PARAMS = {
  subject: { type: 'user' as const, id: 'user_123' },
};

describe('startAuthorization', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(getVercelOidcToken).mockResolvedValue('oidc_token');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('defaults omitted scopes to all default scopes', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        request: 'req_123',
        verifier: 'verifier_123',
        url: 'https://connect.vercel.com/authorize/req_123',
      })
    );

    await startAuthorization(CONNECTOR, PARAMS);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({ scopes: ['*'] });
  });

  it('preserves explicitly provided scopes', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        request: 'req_123',
        verifier: 'verifier_123',
        url: 'https://connect.vercel.com/authorize/req_123',
      })
    );

    await startAuthorization(CONNECTOR, {
      ...PARAMS,
      scopes: ['read', 'write'],
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({
      scopes: ['read', 'write'],
    });
  });

  it('accepts localhost subdomains as local callback URLs', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        request: 'req_123',
        verifier: 'verifier_123',
        url: 'https://connect.vercel.com/authorize/req_123',
      })
    );

    await expect(
      startAuthorization(CONNECTOR, PARAMS, {
        callbackUrl:
          'http://agent.localhost:3000/eve/v1/authorization/callback',
      })
    ).resolves.toMatchObject({
      request: 'req_123',
      verifier: 'verifier_123',
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'https://api.vercel.com/v1/connect/authorize/oauth%2Flinear'
    );
    expect(JSON.parse(init.body as string)).toMatchObject({
      returnUrl: 'http://agent.localhost:3000/eve/v1/authorization/callback',
    });
  });

  it('uses detached device authorization when requested by environment', async () => {
    vi.stubEnv('VERCEL_CONNECT_INTERACTIVE_AUTH_MODE', 'detached');
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        request: 'req_123',
        verifier: 'verifier_123',
        url: 'https://connect.vercel.com/authorize/req_123',
        deviceCode: 'ABC123',
      })
    );

    await expect(
      startAuthorization(CONNECTOR, PARAMS, {
        callbackUrl: 'http://example.com/connect/callback',
      })
    ).resolves.toMatchObject({
      request: 'req_123',
      verifier: 'verifier_123',
      deviceCode: 'ABC123',
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({
      deviceCode: true,
    });
    expect(JSON.parse(init.body as string)).not.toHaveProperty('returnUrl');
  });

  it.each([
    { token: 'passport.jwt' },
    { type: 'token', token: 'passport.jwt' },
  ] as const)('posts normalized token exchange subjects on authorization requests: %j', async subject => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        request: 'req_123',
        verifier: 'verifier_123',
        url: 'https://connect.vercel.com/authorize/req_123',
      })
    );

    await startAuthorization(
      CONNECTOR,
      { subject },
      { vercelToken: 'vercel_token' }
    );

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({
      subject: {
        type: 'token',
        token: 'passport.jwt',
      },
    });
  });

  it('sends the headers of a header function', async () => {
    // The mock counts the calls of earlier tests in this file.
    vi.mocked(getVercelOidcToken).mockClear();
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        request: 'req_123',
        verifier: 'verifier_123',
        url: 'https://connect.vercel.com/authorize/req_123',
      })
    );
    const getAuthHeaders = vi.fn(async () => ({
      authorization: 'DPoP vca_bound',
      dpop: 'proof_1',
    }));

    await startAuthorization(CONNECTOR, PARAMS, {
      getAuthHeaders,
      teamId: 'team_123',
    });

    expect(getVercelOidcToken).not.toHaveBeenCalled();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    // The function gets the method and the final URL, for a DPoP proof.
    expect(getAuthHeaders).toHaveBeenCalledWith('POST', url);
    expect(url).toContain('teamId=team_123');
    expect(init.headers).toMatchObject({
      authorization: 'DPoP vca_bound',
      dpop: 'proof_1',
    });
    expect(init.headers).not.toHaveProperty('Authorization');
  });

  it('forwards the OAuth prompt on authorization requests', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        request: 'req_123',
        verifier: 'verifier_123',
        url: 'https://connect.vercel.com/authorize/req_123',
      })
    );

    await startAuthorization(CONNECTOR, PARAMS, { prompt: 'consent' });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({
      prompt: 'consent',
    });
  });

  it('rejects non-local http callback URLs', async () => {
    await expect(
      startAuthorization(CONNECTOR, PARAMS, {
        callbackUrl: 'http://example.com/eve/v1/authorization/callback',
      })
    ).rejects.toThrow(
      'callbackUrl must be https://, http://localhost, or http://*.localhost'
    );

    expect(fetchMock).not.toHaveBeenCalled();
  });
});

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
}
