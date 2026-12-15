import { getVercelOidcToken } from '@vercel/oidc';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  vi,
} from 'vitest';
import { startAuthorization } from '../src/authorization.js';
import {
  ConnectError,
  ConnectorInstallationRequiredError,
  deleteTokenCacheEntry,
  getToken,
  getTokenResponse,
  revokeToken,
  UserAuthorizationRequiredError,
  type ConnectTokenSubject,
} from '../src/token.js';

vi.mock('@vercel/oidc', () => ({
  getVercelOidcToken: vi.fn(),
}));

const CONNECTOR = 'oauth/linear';
const PARAMS: Parameters<typeof revokeToken>[1] = {
  subject: { type: 'user', id: 'user_123' },
  installationId: 'icfg_123',
};
const RESULT = {
  tokensFound: 3,
  deleted: 3,
  providerRevoked: 2,
  providerSkipped: 1,
  providerFailed: 0,
};

it('allows an omitted subject type only with a string token', () => {
  expectTypeOf<{ token: string }>().toMatchTypeOf<ConnectTokenSubject>();
  expectTypeOf<{ token: null }>().not.toMatchTypeOf<ConnectTokenSubject>();
  expectTypeOf<{ token: number }>().not.toMatchTypeOf<ConnectTokenSubject>();
  expectTypeOf<{ id: string }>().not.toMatchTypeOf<ConnectTokenSubject>();
  expectTypeOf<{}>().not.toMatchTypeOf<ConnectTokenSubject>();
});

describe('revokeToken', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(getVercelOidcToken).mockReset().mockResolvedValue('oidc_token');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('deletes connector tokens with the headers of a header function', async () => {
    fetchMock.mockResolvedValue(jsonResponse(RESULT));
    const getAuthHeaders = vi.fn(async () => ({
      authorization: 'Bearer vca_function',
    }));

    await revokeToken(CONNECTOR, PARAMS, { getAuthHeaders });

    expect(getVercelOidcToken).not.toHaveBeenCalled();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(getAuthHeaders).toHaveBeenCalledWith('DELETE', url);
    expect((init.headers as Record<string, string>).authorization).toBe(
      'Bearer vca_function'
    );
  });

  it('deletes connector tokens for the required subject', async () => {
    fetchMock.mockResolvedValue(jsonResponse(RESULT));

    await expect(
      revokeToken(CONNECTOR, PARAMS, { vercelToken: 'vercel_token' })
    ).resolves.toBeUndefined();

    expect(getVercelOidcToken).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'https://api.vercel.com/v1/connect/connectors/oauth%2Flinear/tokens'
    );
    expect(init.method).toBe('DELETE');
    expect(init.headers).toEqual({
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: 'Bearer vercel_token',
    });
    expect(JSON.parse(init.body as string)).toEqual(PARAMS);
  });

  it('normalizes an implicit token subject when revoking tokens', async () => {
    fetchMock.mockResolvedValue(jsonResponse(RESULT));
    const identity = Object.freeze({
      token: 'revoke_passport.jwt',
      email: 'user@example.com',
    });

    await revokeToken(CONNECTOR, {
      subject: identity,
      installationId: 'icfg_123',
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      subject: { type: 'token', token: identity.token },
      installationId: 'icfg_123',
    });
    expect(identity).not.toHaveProperty('type');
  });

  it('uses the Vercel OIDC token when no explicit token is provided', async () => {
    fetchMock.mockResolvedValue(jsonResponse(RESULT));

    await revokeToken(CONNECTOR, PARAMS);

    expect(getVercelOidcToken).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toMatchObject({
      Authorization: 'Bearer oidc_token',
    });
  });

  it('allows empty successful delete responses', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    await expect(revokeToken(CONNECTOR, PARAMS)).resolves.toBeUndefined();
  });

  it('maps API errors through ConnectError', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        {
          error: {
            code: 'forbidden',
            message: 'Missing permission to revoke tokens',
          },
        },
        { status: 403, statusText: 'Forbidden' }
      )
    );

    const promise = revokeToken(CONNECTOR, PARAMS);

    await expect(promise).rejects.toBeInstanceOf(ConnectError);
    await expect(promise).rejects.toMatchObject({
      name: 'ConnectError',
      code: 'forbidden',
      status: 403,
      statusText: 'Forbidden',
      message: 'Missing permission to revoke tokens',
    });
  });
});

describe('getTokenResponse cache', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(getVercelOidcToken).mockReset().mockResolvedValue('oidc_token');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('defaults omitted scopes to all default scopes', async () => {
    fetchMock.mockResolvedValue(tokenResponse('tok_default_scopes'));

    await getTokenResponse('oauth/linear', {
      subject: { type: 'user', id: 'default_scopes' },
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({ scopes: ['*'] });
  });

  it('sends a request without a subject when none is given', async () => {
    fetchMock.mockResolvedValue(tokenResponse('tok_calling_user'));

    const response = await getTokenResponse(
      'oauth/linear',
      {} as Parameters<typeof getTokenResponse>[1],
      { vercelToken: 'user_vercel_token' }
    );

    expect(response.token).toBe('tok_calling_user');
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).not.toHaveProperty('subject');
  });

  it('never serves a subjectless token from the cache to another caller', async () => {
    fetchMock
      .mockResolvedValueOnce(tokenResponse('tok_user_a'))
      .mockResolvedValueOnce(tokenResponse('tok_user_b'));
    const noSubject = {} as Parameters<typeof getTokenResponse>[1];

    const a = await getTokenResponse('oauth/linear', noSubject, {
      vercelToken: 'user_a_vercel_token',
    });
    const b = await getTokenResponse('oauth/linear', noSubject, {
      vercelToken: 'user_b_vercel_token',
    });

    expect(a.token).toBe('tok_user_a');
    expect(b.token).toBe('tok_user_b');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [, second] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(new Headers(second.headers).get('Authorization')).toBe(
      'Bearer user_b_vercel_token'
    );
  });

  it('preserves explicitly provided scopes', async () => {
    fetchMock.mockResolvedValue(tokenResponse('tok_explicit_scopes'));

    await getTokenResponse('oauth/linear', {
      subject: { type: 'user', id: 'explicit_scopes' },
      scopes: ['read', 'write'],
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({
      scopes: ['read', 'write'],
    });
  });

  it('serves a cached, unexpired token without re-fetching', async () => {
    fetchMock.mockResolvedValue(tokenResponse('tok_a'));
    const params = { subject: { type: 'user' as const, id: 'cache_hit' } };

    const first = await getTokenResponse('oauth/linear', params);
    const second = await getTokenResponse('oauth/linear', params);

    expect(first.token).toBe('tok_a');
    expect(second.token).toBe('tok_a');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('deleteTokenCacheEntry drops only the matching entry, forcing a re-fetch', async () => {
    fetchMock
      .mockResolvedValueOnce(tokenResponse('tok_evicted_old'))
      .mockResolvedValueOnce(tokenResponse('tok_other'))
      .mockResolvedValueOnce(tokenResponse('tok_evicted_new'));
    const evicted = { subject: { type: 'user' as const, id: 'evicted' } };
    const other = { subject: { type: 'user' as const, id: 'other' } };

    await getTokenResponse('oauth/linear', evicted);
    await getTokenResponse('oauth/linear', other);

    deleteTokenCacheEntry('oauth/linear', evicted);

    // The evicted principal re-fetches a fresh token; the untouched
    // principal still serves from cache (no third fetch for it).
    const refetched = await getTokenResponse('oauth/linear', evicted);
    const stillCached = await getTokenResponse('oauth/linear', other);

    expect(refetched.token).toBe('tok_evicted_new');
    expect(stillCached.token).toBe('tok_other');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('forceRefresh bypasses the cache and re-fetches', async () => {
    fetchMock
      .mockResolvedValueOnce(tokenResponse('tok_old'))
      .mockResolvedValueOnce(tokenResponse('tok_new'));
    const params = { subject: { type: 'user' as const, id: 'force_refresh' } };

    const first = await getTokenResponse('oauth/linear', params);
    const second = await getTokenResponse('oauth/linear', params, {
      forceRefresh: true,
    });

    expect(first.token).toBe('tok_old');
    expect(second.token).toBe('tok_new');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('sends token exchange subjects and uses them for cache keying', async () => {
    fetchMock.mockResolvedValue(tokenResponse('tok_passport'));

    const first = await getTokenResponse('oauth/linear', {
      subject: {
        type: 'token',
        token: 'passport.jwt',
      },
    });
    const second = await getTokenResponse('oauth/linear', {
      subject: {
        type: 'token',
        token: 'passport.jwt',
      },
    });

    expect(first.token).toBe('tok_passport');
    expect(second.token).toBe('tok_passport');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({
      subject: {
        type: 'token',
        token: 'passport.jwt',
      },
    });
  });

  it('accepts an identity directly and sends only the canonical token subject', async () => {
    fetchMock.mockResolvedValue(tokenResponse('tok_implicit_passport'));
    const identity = Object.freeze({
      token: 'implicit_passport.jwt',
      tokenSource: 'header',
      verified: true,
      subject: 'user_123',
      email: 'user@example.com',
      payload: { sub: 'user_123' },
    });

    await expect(
      getToken('slack/xaa-slack', { subject: identity, scopes: ['users:read'] })
    ).resolves.toBe('tok_implicit_passport');

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'https://api.vercel.com/v1/connect/token/slack%2Fxaa-slack'
    );
    expect(JSON.parse(init.body as string)).toEqual({
      subject: { type: 'token', token: identity.token },
      scopes: ['users:read'],
    });
    expect(identity).not.toHaveProperty('type');
  });

  it('shares cache entries and eviction between implicit and explicit token subjects', async () => {
    fetchMock
      .mockResolvedValueOnce(tokenResponse('tok_implicit_cached'))
      .mockResolvedValueOnce(tokenResponse('tok_refetched_explicit'))
      .mockResolvedValueOnce(tokenResponse('tok_refetched_implicit'));
    const implicit = {
      subject: { token: 'cache_alias.jwt', email: 'user@example.com' },
    };
    const explicit = {
      subject: { token: 'cache_alias.jwt', type: 'token' as const },
    };

    await getTokenResponse(CONNECTOR, implicit);
    await expect(getTokenResponse(CONNECTOR, explicit)).resolves.toMatchObject({
      token: 'tok_implicit_cached',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    deleteTokenCacheEntry(CONNECTOR, explicit);
    await expect(getTokenResponse(CONNECTOR, implicit)).resolves.toMatchObject({
      token: 'tok_refetched_explicit',
    });

    deleteTokenCacheEntry(CONNECTOR, implicit);
    await expect(getTokenResponse(CONNECTOR, explicit)).resolves.toMatchObject({
      token: 'tok_refetched_implicit',
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('keeps different implicit subject tokens in separate cache entries', async () => {
    fetchMock
      .mockResolvedValueOnce(tokenResponse('first_access_token'))
      .mockResolvedValueOnce(tokenResponse('second_access_token'));

    await expect(
      getToken(CONNECTOR, { subject: { token: 'first_identity.jwt' } })
    ).resolves.toBe('first_access_token');
    await expect(
      getToken(CONNECTOR, { subject: { token: 'second_identity.jwt' } })
    ).resolves.toBe('second_access_token');
    await expect(
      getToken(CONNECTOR, { subject: { token: 'first_identity.jwt' } })
    ).resolves.toBe('first_access_token');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    { type: 'app' },
    { type: 'user', id: 'explicit_user' },
    { type: 'jwt-bearer', sub: 'explicit_jwt_user' },
  ] as const)('preserves an explicit non-token subject type: %j', async value => {
    fetchMock.mockResolvedValue(tokenResponse(`tok_${value.type}`));
    const subject = { ...value, token: 'unused.jwt' };

    await getTokenResponse(CONNECTOR, { subject });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      subject,
      scopes: ['*'],
    });
  });

  it('surfaces a revoked grant on re-check instead of serving the cached bearer', async () => {
    fetchMock.mockResolvedValueOnce(tokenResponse('tok_live'));
    const params = { subject: { type: 'user' as const, id: 'revoked' } };

    await getTokenResponse('oauth/linear', params);

    // Grant revoked server-side: a cache-bypassing re-check now fails
    // closed instead of returning the still-cached, now-dead bearer.
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          error: {
            code: 'user_authorization_required',
            message: 'User authorization is required',
          },
        },
        { status: 401, statusText: 'Unauthorized' }
      )
    );

    await expect(
      getTokenResponse('oauth/linear', params, { forceRefresh: true })
    ).rejects.toBeInstanceOf(UserAuthorizationRequiredError);
  });
});

describe('getTokenResponse error cache', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(getVercelOidcToken).mockReset().mockResolvedValue('oidc_token');
    // Fake only the clock: the tests move time forward, and `setTimeout`
    // stays real.
    vi.useFakeTimers({
      toFake: ['Date'],
      now: new Date('2026-10-30T12:00:00Z'),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    { status: 400, code: 'bad_request', type: ConnectError },
    {
      status: 401,
      code: 'user_authorization_required',
      type: UserAuthorizationRequiredError,
    },
    {
      status: 401,
      code: 'client_installation_required',
      type: ConnectorInstallationRequiredError,
    },
    { status: 401, code: 'unresolved_token', type: ConnectError },
    { status: 403, code: 'forbidden', type: ConnectError },
    { status: 404, code: 'not_found', type: ConnectError },
  ])('throws a cached HTTP $status $code again for 10 seconds without a request', async ({
    status,
    code,
    type,
  }) => {
    const params = userParams(`cached_${status}_${code}`);
    fetchMock
      .mockResolvedValueOnce(errorResponse(status, code))
      .mockResolvedValueOnce(tokenResponse('tok_after_ttl'));

    const error = await getTokenResponse(CONNECTOR, params).catch(e => e);
    expect(error).toBeInstanceOf(type);
    expect(error).toMatchObject({ status, code });

    advance(9_999);
    await expect(getTokenResponse(CONNECTOR, params)).rejects.toBe(error);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // The cached error expires, so the next call succeeds.
    advance(1);
    await expect(getTokenResponse(CONNECTOR, params)).resolves.toMatchObject({
      token: 'tok_after_ttl',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    { name: 'delay seconds', header: '3', waitMs: 3_000 },
    {
      // 5 seconds after the faked clock starts.
      name: 'an HTTP date',
      header: new Date('2026-10-30T12:00:05Z').toUTCString(),
      waitMs: 5_000,
    },
    { name: 'no header', header: undefined, waitMs: 10_000 },
    { name: 'a value that is not valid', header: 'soon', waitMs: 10_000 },
    // Connect sends `Retry-After: 60`, the time to refill its whole limit.
    { name: 'delay seconds over 10 seconds', header: '60', waitMs: 10_000 },
    {
      name: 'an HTTP date over 10 seconds away',
      header: new Date('2026-10-30T12:01:00Z').toUTCString(),
      waitMs: 10_000,
    },
  ])('after HTTP 429 with $name for Retry-After, fails fast until the wait ends', async ({
    header,
    waitMs,
  }) => {
    const params = userParams(`rate_limited_${waitMs}_${header ?? 'none'}`);
    fetchMock
      .mockResolvedValueOnce(
        errorResponse(
          429,
          'rate_limited',
          header === undefined ? {} : { 'Retry-After': header }
        )
      )
      .mockResolvedValueOnce(tokenResponse('tok_after_wait'));

    const error = await getTokenResponse(CONNECTOR, params).catch(e => e);
    expect(error).toBeInstanceOf(ConnectError);
    expect(error).toMatchObject({ status: 429, code: 'rate_limited' });

    advance(waitMs - 1);
    await expect(getTokenResponse(CONNECTOR, params)).rejects.toBe(error);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    advance(1);
    await expect(getTokenResponse(CONNECTOR, params)).resolves.toMatchObject({
      token: 'tok_after_wait',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    { name: '0', header: '0' },
    {
      // 1 minute before the faked clock starts.
      name: 'a past HTTP date',
      header: new Date('2026-10-30T11:59:00Z').toUTCString(),
    },
  ])('after HTTP 429 with $name for Retry-After, the next call asks Connect at once', async ({
    header,
  }) => {
    const params = userParams(`rate_limited_no_wait_${header}`);
    fetchMock
      .mockResolvedValueOnce(
        errorResponse(429, 'rate_limited', { 'Retry-After': header })
      )
      .mockResolvedValueOnce(tokenResponse('tok_no_wait'));

    await expect(getTokenResponse(CONNECTOR, params)).rejects.toMatchObject({
      status: 429,
    });
    await expect(getTokenResponse(CONNECTOR, params)).resolves.toMatchObject({
      token: 'tok_no_wait',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([500, 502, 503])('does not cache HTTP %i errors', async status => {
    const params = userParams(`server_error_${status}`);
    fetchMock
      .mockResolvedValueOnce(errorResponse(status, 'internal_server_error'))
      .mockResolvedValueOnce(tokenResponse('tok_after_5xx'));

    await expect(getTokenResponse(CONNECTOR, params)).rejects.toMatchObject({
      status,
    });
    await expect(getTokenResponse(CONNECTOR, params)).resolves.toMatchObject({
      token: 'tok_after_5xx',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not cache network errors', async () => {
    const params = userParams('network_error');
    const networkError = new TypeError('fetch failed');
    fetchMock
      .mockRejectedValueOnce(networkError)
      .mockResolvedValueOnce(tokenResponse('tok_after_network_error'));

    await expect(getTokenResponse(CONNECTOR, params)).rejects.toBe(
      networkError
    );
    await expect(getTokenResponse(CONNECTOR, params)).resolves.toMatchObject({
      token: 'tok_after_network_error',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not cache an error for a request without a subject', async () => {
    const noSubject = {} as Parameters<typeof getTokenResponse>[1];
    fetchMock
      .mockResolvedValueOnce(errorResponse(404, 'not_found'))
      .mockResolvedValueOnce(tokenResponse('tok_no_subject'));

    await expect(getTokenResponse(CONNECTOR, noSubject)).rejects.toMatchObject({
      status: 404,
    });
    await expect(getTokenResponse(CONNECTOR, noSubject)).resolves.toMatchObject(
      { token: 'tok_no_subject' }
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps the error of one user away from a different user or different scopes', async () => {
    const unauthorized = userParams('alice_unauthorized');
    const otherUser = userParams('bob_authorized');
    const otherScopes = { ...unauthorized, scopes: ['read'] };
    fetchMock
      .mockResolvedValueOnce(errorResponse(401, 'user_authorization_required'))
      .mockResolvedValueOnce(tokenResponse('tok_bob'))
      .mockResolvedValueOnce(tokenResponse('tok_alice_read'));

    await expect(
      getTokenResponse(CONNECTOR, unauthorized)
    ).rejects.toBeInstanceOf(UserAuthorizationRequiredError);
    await expect(getTokenResponse(CONNECTOR, otherUser)).resolves.toMatchObject(
      { token: 'tok_bob' }
    );
    await expect(
      getTokenResponse(CONNECTOR, otherScopes)
    ).resolves.toMatchObject({ token: 'tok_alice_read' });
    await expect(
      getTokenResponse(CONNECTOR, unauthorized)
    ).rejects.toBeInstanceOf(UserAuthorizationRequiredError);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('keeps the wait after HTTP 429 to the same arguments', async () => {
    const limited = userParams('rate_limited_user');
    const other = userParams('not_rate_limited_user');
    fetchMock
      .mockResolvedValueOnce(
        errorResponse(429, 'rate_limited', { 'Retry-After': '60' })
      )
      .mockResolvedValueOnce(tokenResponse('tok_not_limited'));

    await expect(getTokenResponse(CONNECTOR, limited)).rejects.toMatchObject({
      status: 429,
    });
    await expect(getTokenResponse(CONNECTOR, other)).resolves.toMatchObject({
      token: 'tok_not_limited',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('forceRefresh skips a cached error, and the success replaces it', async () => {
    const params = userParams('force_refresh_error');
    fetchMock
      .mockResolvedValueOnce(errorResponse(401, 'user_authorization_required'))
      .mockResolvedValueOnce(tokenResponse('tok_forced'));

    await expect(getTokenResponse(CONNECTOR, params)).rejects.toBeInstanceOf(
      UserAuthorizationRequiredError
    );
    await expect(
      getTokenResponse(CONNECTOR, params, { forceRefresh: true })
    ).resolves.toMatchObject({ token: 'tok_forced' });
    await expect(getTokenResponse(CONNECTOR, params)).resolves.toMatchObject({
      token: 'tok_forced',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('a success ends the wait that a concurrent HTTP 429 started', async () => {
    const params = userParams('concurrent_success');
    let resolveFirst!: (response: Response) => void;
    fetchMock
      .mockImplementationOnce(
        () =>
          new Promise<Response>(resolve => {
            resolveFirst = resolve;
          })
      )
      .mockResolvedValueOnce(
        errorResponse(429, 'rate_limited', { 'Retry-After': '60' })
      )
      .mockResolvedValueOnce(tokenResponse('tok_after_success'));

    const first = getTokenResponse(CONNECTOR, params);
    await expect(getTokenResponse(CONNECTOR, params)).rejects.toMatchObject({
      status: 429,
    });
    resolveFirst(tokenResponse('tok_first'));
    await expect(first).resolves.toMatchObject({ token: 'tok_first' });

    deleteTokenCacheEntry(CONNECTOR, params);
    await expect(getTokenResponse(CONNECTOR, params)).resolves.toMatchObject({
      token: 'tok_after_success',
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('deleteTokenCacheEntry drops a cached error', async () => {
    const params = userParams('evicted_error');
    fetchMock
      .mockResolvedValueOnce(errorResponse(404, 'not_found'))
      .mockResolvedValueOnce(tokenResponse('tok_after_evict'));

    await expect(getTokenResponse(CONNECTOR, params)).rejects.toMatchObject({
      status: 404,
    });
    deleteTokenCacheEntry(CONNECTOR, params);
    await expect(getTokenResponse(CONNECTOR, params)).resolves.toMatchObject({
      token: 'tok_after_evict',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('startAuthorization drops a cached error for the same arguments', async () => {
    const params = userParams('consent_started');
    fetchMock
      .mockResolvedValueOnce(errorResponse(401, 'user_authorization_required'))
      .mockResolvedValueOnce(authorizationResponse())
      .mockResolvedValueOnce(tokenResponse('tok_after_consent'));

    await expect(getTokenResponse(CONNECTOR, params)).rejects.toBeInstanceOf(
      UserAuthorizationRequiredError
    );
    await startAuthorization(CONNECTOR, params);
    // The user gives consent. The next call asks Vercel Connect again.
    await expect(getTokenResponse(CONNECTOR, params)).resolves.toMatchObject({
      token: 'tok_after_consent',
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('startAuthorization drops a cached error for the same scope and credential', async () => {
    const params = userParams('consent_started_scoped');
    const options = { teamId: 'team_scoped', vercelToken: 'vt_scoped' };
    fetchMock
      .mockResolvedValueOnce(errorResponse(401, 'user_authorization_required'))
      .mockResolvedValueOnce(authorizationResponse())
      .mockResolvedValueOnce(tokenResponse('tok_after_scoped_consent'));

    await expect(
      getTokenResponse(CONNECTOR, params, options)
    ).rejects.toBeInstanceOf(UserAuthorizationRequiredError);
    await startAuthorization(CONNECTOR, params, options);
    await expect(
      getTokenResponse(CONNECTOR, params, options)
    ).resolves.toMatchObject({ token: 'tok_after_scoped_consent' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('keeps the wait after HTTP 429 with deleteTokenCacheEntry and startAuthorization', async () => {
    const params = userParams('rate_limited_overrides');
    fetchMock
      .mockResolvedValueOnce(
        errorResponse(429, 'rate_limited', { 'Retry-After': '60' })
      )
      .mockResolvedValueOnce(authorizationResponse());

    const error = await getTokenResponse(CONNECTOR, params).catch(e => e);
    deleteTokenCacheEntry(CONNECTOR, params);
    await startAuthorization(CONNECTOR, params);

    await expect(getTokenResponse(CONNECTOR, params)).rejects.toBe(error);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('forceRefresh ends the wait after HTTP 429', async () => {
    const params = userParams('rate_limited_force_refresh');
    fetchMock
      .mockResolvedValueOnce(
        errorResponse(429, 'rate_limited', { 'Retry-After': '60' })
      )
      .mockResolvedValueOnce(tokenResponse('tok_forced_after_429'))
      .mockResolvedValueOnce(tokenResponse('tok_after_delete'));

    await expect(getTokenResponse(CONNECTOR, params)).rejects.toMatchObject({
      status: 429,
    });
    await expect(
      getTokenResponse(CONNECTOR, params, { forceRefresh: true })
    ).resolves.toMatchObject({ token: 'tok_forced_after_429' });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // No wait is left: without the cached token, the next call asks Connect.
    deleteTokenCacheEntry(CONNECTOR, params);
    await expect(getTokenResponse(CONNECTOR, params)).resolves.toMatchObject({
      token: 'tok_after_delete',
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('forceRefresh ends the wait after HTTP 429 also when its request fails', async () => {
    const params = userParams('rate_limited_force_refresh_5xx');
    fetchMock
      .mockResolvedValueOnce(
        errorResponse(429, 'rate_limited', { 'Retry-After': '60' })
      )
      .mockResolvedValueOnce(errorResponse(503, 'service_unavailable'))
      .mockResolvedValueOnce(tokenResponse('tok_after_5xx'));

    await expect(getTokenResponse(CONNECTOR, params)).rejects.toMatchObject({
      status: 429,
    });
    await expect(
      getTokenResponse(CONNECTOR, params, { forceRefresh: true })
    ).rejects.toMatchObject({ status: 503 });
    // HTTP 5xx is not cached, and the wait is gone, so the next call asks
    // Connect.
    await expect(getTokenResponse(CONNECTOR, params)).resolves.toMatchObject({
      token: 'tok_after_5xx',
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('forceRefresh that gets HTTP 429 again starts a new wait', async () => {
    const params = userParams('rate_limited_force_refresh_again');
    fetchMock
      .mockResolvedValueOnce(
        errorResponse(429, 'rate_limited', { 'Retry-After': '60' })
      )
      .mockResolvedValueOnce(
        errorResponse(429, 'rate_limited', { 'Retry-After': '60' })
      )
      .mockResolvedValueOnce(tokenResponse('tok_after_new_wait'));

    const first = await getTokenResponse(CONNECTOR, params).catch(e => e);
    advance(5_000);
    const second = await getTokenResponse(CONNECTOR, params, {
      forceRefresh: true,
    }).catch(e => e);
    expect(second).not.toBe(first);
    expect(second).toMatchObject({ status: 429, code: 'rate_limited' });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // The new wait starts at the second response, 5 seconds after the first.
    advance(9_999);
    await expect(getTokenResponse(CONNECTOR, params)).rejects.toBe(second);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    advance(1);
    await expect(getTokenResponse(CONNECTOR, params)).resolves.toMatchObject({
      token: 'tok_after_new_wait',
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('a call that starts during a forced request after HTTP 429 asks Connect too', async () => {
    const params = userParams('rate_limited_force_refresh_concurrent');
    let resolveForced!: (response: Response) => void;
    fetchMock
      .mockResolvedValueOnce(
        errorResponse(429, 'rate_limited', { 'Retry-After': '60' })
      )
      .mockImplementationOnce(
        () =>
          new Promise<Response>(resolve => {
            resolveForced = resolve;
          })
      )
      .mockResolvedValueOnce(tokenResponse('tok_concurrent'));

    const error = await getTokenResponse(CONNECTOR, params).catch(e => e);
    expect(error).toMatchObject({ status: 429 });
    // The wait is active: a plain call gets the cached error with no request.
    await expect(getTokenResponse(CONNECTOR, params)).rejects.toBe(error);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const forced = getTokenResponse(CONNECTOR, params, { forceRefresh: true });
    // Let the forced call reach its request.
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // The forced call ended the wait for every caller with these arguments.
    await expect(getTokenResponse(CONNECTOR, params)).resolves.toMatchObject({
      token: 'tok_concurrent',
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    resolveForced(tokenResponse('tok_forced'));
    await expect(forced).resolves.toMatchObject({ token: 'tok_forced' });
  });

  it('throws a cached error only after the event loop runs', async () => {
    const params = userParams('yields_to_event_loop');
    fetchMock.mockResolvedValueOnce(errorResponse(404, 'not_found'));
    await expect(getTokenResponse(CONNECTOR, params)).rejects.toMatchObject({
      status: 404,
    });

    // Without the yield, a retry loop with no delay would run only
    // microtasks, and this timer could never run.
    let timerRan = false;
    setTimeout(() => {
      timerRan = true;
    }, 0);
    await expect(getTokenResponse(CONNECTOR, params)).rejects.toMatchObject({
      status: 404,
    });
    expect(timerRan).toBe(true);
  });

  it('keeps at most 100 cached errors', async () => {
    fetchMock.mockImplementation(async () => errorResponse(404, 'not_found'));
    for (let index = 0; index <= 100; index++) {
      await expect(
        getTokenResponse(CONNECTOR, userParams(`bounded_${index}`))
      ).rejects.toMatchObject({ status: 404 });
    }
    expect(fetchMock).toHaveBeenCalledTimes(101);

    // The oldest error was dropped, so it costs a new request.
    await expect(
      getTokenResponse(CONNECTOR, userParams('bounded_0'))
    ).rejects.toMatchObject({ status: 404 });
    expect(fetchMock).toHaveBeenCalledTimes(102);
    // The newest error is still cached.
    await expect(
      getTokenResponse(CONNECTOR, userParams('bounded_100'))
    ).rejects.toMatchObject({ status: 404 });
    expect(fetchMock).toHaveBeenCalledTimes(102);
  });

  it('scopes cached errors to each credential of getAuthHeaders and ignores dpop proofs', async () => {
    const params = userParams('header_fn_error_scope');
    fetchMock
      .mockResolvedValueOnce(errorResponse(401, 'user_authorization_required'))
      .mockResolvedValueOnce(tokenResponse('tok_tenant_b'));

    const tenantA = vi
      .fn<() => Record<string, string>>()
      .mockReturnValueOnce({ authorization: 'DPoP vca_a', dpop: 'proof_1' })
      .mockReturnValueOnce({ Authorization: 'DPoP vca_a', DPoP: 'proof_2' });
    const tenantB = () => ({ authorization: 'DPoP vca_b', dpop: 'proof_b' });

    const error = await getTokenResponse(CONNECTOR, params, {
      getAuthHeaders: tenantA,
    }).catch(e => e);
    expect(error).toBeInstanceOf(UserAuthorizationRequiredError);

    // A new DPoP proof for the same credential hits the cached error.
    await expect(
      getTokenResponse(CONNECTOR, params, { getAuthHeaders: tenantA })
    ).rejects.toBe(error);
    // A different credential gets its own request.
    await expect(
      getTokenResponse(CONNECTOR, params, { getAuthHeaders: tenantB })
    ).resolves.toMatchObject({ token: 'tok_tenant_b' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('drops cached 4xx errors for getAuthHeaders in deleteTokenCacheEntry and startAuthorization', async () => {
    const params = userParams('header_fn_delete_error');
    const getAuthHeaders = () => ({ authorization: 'Bearer vca_del' });
    fetchMock
      .mockResolvedValueOnce(errorResponse(401, 'user_authorization_required'))
      .mockResolvedValueOnce(errorResponse(401, 'user_authorization_required'))
      .mockResolvedValueOnce(authorizationResponse())
      .mockResolvedValueOnce(tokenResponse('tok_after_header_fn_clear'));

    await expect(
      getTokenResponse(CONNECTOR, params, { getAuthHeaders })
    ).rejects.toBeInstanceOf(UserAuthorizationRequiredError);

    // A `vercelToken` next to `getAuthHeaders` is ignored, like in a request.
    deleteTokenCacheEntry(CONNECTOR, params, {
      getAuthHeaders,
      vercelToken: 'not_used',
    });
    await expect(
      getTokenResponse(CONNECTOR, params, { getAuthHeaders })
    ).rejects.toBeInstanceOf(UserAuthorizationRequiredError);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await startAuthorization(CONNECTOR, params, {
      getAuthHeaders,
      vercelToken: 'not_used',
    });
    await expect(
      getTokenResponse(CONNECTOR, params, { getAuthHeaders })
    ).resolves.toMatchObject({ token: 'tok_after_header_fn_clear' });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('does not cache the transient 401 of a DPoP nonce retry that succeeds', async () => {
    const params = userParams('header_fn_dpop_nonce_retry');
    fetchMock
      .mockResolvedValueOnce(
        errorResponse(401, 'unauthorized', {
          'WWW-Authenticate': 'DPoP error="use_dpop_nonce"',
          'DPoP-Nonce': 'nonce_1',
        })
      )
      .mockResolvedValueOnce(tokenResponse('tok_after_nonce'))
      .mockResolvedValueOnce(tokenResponse('tok_after_delete'));
    const getAuthHeaders = vi
      .fn<() => Record<string, string>>()
      .mockReturnValueOnce({ authorization: 'DPoP vca_n', dpop: 'proof_1' })
      .mockReturnValueOnce({ authorization: 'DPoP vca_n', dpop: 'proof_2' })
      .mockReturnValueOnce({ authorization: 'DPoP vca_n', dpop: 'proof_3' });

    await expect(
      getTokenResponse(CONNECTOR, params, { getAuthHeaders })
    ).resolves.toMatchObject({ token: 'tok_after_nonce' });

    deleteTokenCacheEntry(CONNECTOR, params, { getAuthHeaders });
    await expect(
      getTokenResponse(CONNECTOR, params, { getAuthHeaders })
    ).resolves.toMatchObject({ token: 'tok_after_delete' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

function userParams(id: string) {
  return { subject: { type: 'user' as const, id } };
}

/** Moves the faked clock forward. */
function advance(ms: number): void {
  vi.setSystemTime(Date.now() + ms);
}

function errorResponse(
  status: number,
  code: string,
  headers: Record<string, string> = {}
): Response {
  return new Response(
    JSON.stringify({
      error: { code, message: `Token request failed: ${code}` },
    }),
    { status, headers: { 'Content-Type': 'application/json', ...headers } }
  );
}

function authorizationResponse(): Response {
  return jsonResponse({
    request: 'req_1',
    verifier: 'ver_1',
    url: 'https://vercel.com/connect/authorize/req_1',
  });
}

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
}

function tokenResponse(token: string): Response {
  return jsonResponse({
    token,
    expiresAt: Date.now() + 60 * 60 * 1000,
    connector: { id: 'scl_1', uid: 'oauth/linear', type: 'oauth' },
  });
}
