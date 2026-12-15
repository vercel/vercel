import { getVercelOidcToken } from '@vercel/oidc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  credentialKey,
  fetchWithVercelAuth,
} from '../../src/internal/auth-headers.js';

vi.mock('@vercel/oidc', () => ({ getVercelOidcToken: vi.fn() }));

const ENDPOINT = 'https://api.vercel.com/v1/connect/token/oauth%2Flinear';
const INIT = {
  method: 'POST',
  headers: { Accept: 'application/json' },
  body: '{}',
};
const SERVER_TIME = Date.parse('2026-12-04T10:00:00Z') / 1000;

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
  vi.stubGlobal('fetch', fetchMock);
  vi.mocked(getVercelOidcToken).mockReset().mockResolvedValue('oidc_token');
});

afterEach(() => vi.unstubAllGlobals());

describe('fetchWithVercelAuth', () => {
  it('sends a Bearer header with the explicit Vercel token', async () => {
    await fetchWithVercelAuth({ vercelToken: 'explicit' }, ENDPOINT, INIT);

    expect(getVercelOidcToken).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith(ENDPOINT, {
      ...INIT,
      headers: { Accept: 'application/json', Authorization: 'Bearer explicit' },
    });
  });

  it('sends a Bearer header with the OIDC token by default', async () => {
    fetchMock.mockResolvedValue(dpopChallenge('use_dpop_nonce'));

    const response = await fetchWithVercelAuth(undefined, ENDPOINT, INIT);

    // Without a header function, a DPoP challenge is not a reason to resend.
    expect(response.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(
      'Bearer oidc_token'
    );
  });

  it('sends the headers that the caller already built', async () => {
    const getAuthHeaders = vi.fn(() => ({ authorization: 'Bearer later' }));

    await fetchWithVercelAuth({ getAuthHeaders }, ENDPOINT, {
      ...INIT,
      authHeaders: { authorization: 'Bearer built' },
    });

    expect(getAuthHeaders).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls[0][1].headers.authorization).toBe(
      'Bearer built'
    );
  });

  it('sends the request once more when the clock of the proof was wrong', async () => {
    fetchMock
      .mockResolvedValueOnce(dpopChallenge('invalid_dpop_proof'))
      .mockResolvedValueOnce(new Response('{}'));
    const getAuthHeaders = vi
      .fn<() => Record<string, string>>()
      .mockReturnValueOnce(dpopHeaders(SERVER_TIME - 300))
      .mockReturnValueOnce(dpopHeaders(SERVER_TIME));

    const response = await fetchWithVercelAuth(
      { getAuthHeaders },
      ENDPOINT,
      INIT
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(getAuthHeaders).toHaveBeenLastCalledWith('POST', ENDPOINT);
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ body: '{}' });
  });

  it.each([
    ['a proof with the correct time', 'invalid_dpop_proof', SERVER_TIME - 5],
    ['a token that is not valid', 'invalid_token', SERVER_TIME - 300],
  ])('does not send the request again for %s', async (_name, error, iat) => {
    fetchMock.mockResolvedValue(dpopChallenge(error));
    const getAuthHeaders = vi.fn(() => dpopHeaders(iat));

    const response = await fetchWithVercelAuth(
      { getAuthHeaders },
      ENDPOINT,
      INIT
    );

    expect(response.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not send the request again without a nonce or a proof', async () => {
    fetchMock.mockImplementation(async () =>
      dpopChallenge('use_dpop_nonce', { nonce: false })
    );
    await fetchWithVercelAuth(
      { getAuthHeaders: () => dpopHeaders(SERVER_TIME) },
      ENDPOINT,
      INIT
    );
    fetchMock.mockImplementation(async () => dpopChallenge('use_dpop_nonce'));
    await fetchWithVercelAuth(
      { getAuthHeaders: () => ({ authorization: 'Bearer vca' }) },
      ENDPOINT,
      INIT
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('sends the request again one time only', async () => {
    fetchMock.mockImplementation(async () => dpopChallenge('use_dpop_nonce'));
    const onResponse = vi.fn();
    const getAuthHeaders = Object.assign(() => dpopHeaders(SERVER_TIME), {
      onResponse,
    });

    const response = await fetchWithVercelAuth(
      { getAuthHeaders },
      ENDPOINT,
      INIT
    );

    expect(response.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onResponse).toHaveBeenCalledTimes(2);
  });
});

describe('credentialKey', () => {
  it('does not depend on the DPoP proof, the header order, or the case of header names', () => {
    expect(
      credentialKey(undefined, {
        Authorization: 'DPoP vca',
        DPoP: 'proof_1',
        'x-extra': '1',
      })
    ).toBe(
      credentialKey('not_used', {
        'X-Extra': '1',
        dpop: 'proof_2',
        authorization: 'DPoP vca',
      })
    );
  });

  it('tells credentials apart', () => {
    const keys = [
      credentialKey(undefined, undefined),
      credentialKey('vca', undefined),
      credentialKey(undefined, {}),
      credentialKey(undefined, { authorization: 'Bearer vca' }),
      credentialKey(undefined, { authorization: 'DPoP vca' }),
      credentialKey(undefined, { authorization: 'Bearer vca', 'x-extra': '1' }),
    ];

    expect(new Set(keys).size).toBe(keys.length);
  });
});

function dpopHeaders(iat: number): Record<string, string> {
  const payload = Buffer.from(JSON.stringify({ iat })).toString('base64url');
  return { authorization: 'DPoP vca', dpop: `header.${payload}.signature` };
}

function dpopChallenge(error: string, { nonce = true } = {}): Response {
  return new Response('{}', {
    status: 401,
    headers: {
      'WWW-Authenticate': `DPoP error="${error}"`,
      Date: new Date(SERVER_TIME * 1000).toUTCString(),
      ...(nonce && { 'DPoP-Nonce': 'nonce_1' }),
    },
  });
}
