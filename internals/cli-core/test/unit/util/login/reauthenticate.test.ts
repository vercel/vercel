import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { randomUUID } from 'node:crypto';
import * as open from 'open';
import type { Team } from '@vercel-internals/types';
import reauthenticate, {
  isAllowedBrowserUrl,
} from '../../../../src/util/login/reauthenticate';
import { client } from '../../../mocks/client';
import _fetch, { type Response } from '../../../../src/util/fetch';
import * as oauth from '../../../../src/util/oauth';
import { teamCache } from '../../../../src/util/teams/get-team-by-id-or-slug';
import { LoginRefreshError } from '../../../../src/util/login/refresh-error';

const fetch = vi.mocked(_fetch);
vi.mock('../../../../src/util/fetch', async () => ({
  ...(await vi.importActual('../../../../src/util/fetch')),
  default: vi.fn(),
}));

// `open` resolves to a ChildProcess; callers attach `.on('error')`.
vi.mock('open', () => ({
  default: vi.fn(() => Promise.resolve({ on: vi.fn() })),
}));

function mockResponse(data: unknown, status = 200): Response {
  const headers = new globalThis.Headers({
    'content-type': 'application/json',
  });
  const ok = status >= 200 && status < 300;
  const make = (): Response =>
    ({
      ok,
      status,
      statusText: ok ? 'OK' : 'Error',
      headers,
      url: 'https://api.vercel.com',
      clone: () => make(),
      json: async () => data,
      text: async () => JSON.stringify(data),
      body: { cancel: async () => {} },
    }) as unknown as Response;
  return make();
}

function simulateTokenPolling(pollCount: number, finalResponse: Response) {
  for (let i = 0; i < pollCount; i++) {
    fetch.mockResolvedValueOnce(
      mockResponse({ error: 'authorization_pending' }, 400)
    );
  }
  fetch.mockResolvedValueOnce(finalResponse);
  return finalResponse.json();
}

// Cache the OAuth discovery metadata once before all tests
beforeAll(async () => {
  fetch.mockResolvedValueOnce(
    mockResponse({
      issuer: 'https://vercel.com',
      device_authorization_endpoint: 'https://vercel.com/oauth/device',
      token_endpoint: 'https://vercel.com/oauth/token',
      revocation_endpoint: 'https://vercel.com/oauth/revoke',
      jwks_uri: 'https://vercel.com/.well-known/jwks',
      introspection_endpoint: 'https://vercel.com/oauth/introspect',
    })
  );
  await oauth.as();
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('__VERCEL_FF_DPOP', '');
  vi.mocked(open.default).mockImplementation((() =>
    Promise.resolve({ on: vi.fn() })) as unknown as typeof open.default);
  delete process.env.CI;
  teamCache.clear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  delete process.env.CI;
  teamCache.clear();
});

describe('isAllowedBrowserUrl', () => {
  it('allows https Vercel SSO session request URLs', () => {
    expect(
      isAllowedBrowserUrl(
        'https://vercel.com/sso/session-requests/req_123',
        'https://api.vercel.com'
      )
    ).toBe(true);
    expect(
      isAllowedBrowserUrl(
        'https://www.vercel.com/sso/session-requests/req_123',
        'https://api.vercel.com'
      )
    ).toBe(true);
  });

  it('rejects untrusted hosts, plaintext http in prod, and unexpected paths', () => {
    expect(
      isAllowedBrowserUrl(
        'https://evil.example/sso/session-requests/req_123',
        'https://api.vercel.com'
      )
    ).toBe(false);
    expect(
      isAllowedBrowserUrl(
        'http://vercel.com/sso/session-requests/req_123',
        'https://api.vercel.com'
      )
    ).toBe(false);
    expect(
      isAllowedBrowserUrl(
        'https://vercel.com/dashboard',
        'https://api.vercel.com'
      )
    ).toBe(false);
    expect(
      isAllowedBrowserUrl('file:///etc/passwd', 'https://api.vercel.com')
    ).toBe(false);
    expect(
      isAllowedBrowserUrl(
        'http://127.0.0.1:3000/sso/session-requests/req_123',
        'https://api.vercel.com'
      )
    ).toBe(false);
  });

  it('allows loopback URLs only when apiUrl is loopback', () => {
    expect(
      isAllowedBrowserUrl(
        'http://127.0.0.1:3000/sso/session-requests/req_123',
        'http://127.0.0.1:4000'
      )
    ).toBe(true);
    expect(
      isAllowedBrowserUrl(
        'http://localhost:3000/sso/session-requests/req_123',
        'http://localhost:4000'
      )
    ).toBe(true);
    expect(
      isAllowedBrowserUrl(
        'https://evil.example/sso/session-requests/req_123',
        'http://127.0.0.1:4000'
      )
    ).toBe(false);
  });
});

describe('reauthenticate', () => {
  it('authorizes a SAML team via SSO session request without replacing the saved login or currentTeam', async () => {
    const teamId = 'team_saml_a';
    const requestUrl = 'https://vercel.com/sso/session-requests/req_abc123';

    client.reset();
    client.authConfig = {
      token: 'vca_original_token',
      refreshToken: 'vcr_original_refresh',
      skipWrite: true,
    };
    client.config.currentTeam = 'team_other';
    client.savedTeam = 'team_other';
    const staleTeam = {
      id: teamId,
      slug: 'acme',
      name: 'Acme',
      limited: true,
    } as Team;
    client.teams = [staleTeam];
    teamCache.set(teamId, staleTeam);
    teamCache.set('acme', staleTeam);

    // 1. POST /auth/sso/session-requests
    fetch.mockResolvedValueOnce(
      mockResponse({
        url: requestUrl,
        expiresAt: Date.now() + 60_000,
      })
    );
    // 2. First poll: still SAML-locked
    fetch.mockResolvedValueOnce(
      mockResponse(
        {
          error: {
            code: 'forbidden',
            message: 'SAML required',
            saml: true,
            enforced: true,
            teamId,
            scope: 'acme',
          },
        },
        403
      )
    );
    // 3. Second poll: authorized
    fetch.mockResolvedValueOnce(
      mockResponse({
        id: teamId,
        slug: 'acme',
        name: 'Acme',
        limited: false,
      })
    );

    const result = await reauthenticate(
      client,
      {
        teamId,
        scope: 'acme',
        enforced: true,
      },
      { pollIntervalMs: 0 }
    );

    expect(result).toEqual({ token: 'vca_original_token', email: '' });
    expect(open.default).toHaveBeenCalledWith(requestUrl);
    expect(client.stderr.getFullOutput()).toContain(requestUrl);
    expect(client.stderr.getFullOutput()).toContain(
      'Authentication complete for acme scope.'
    );

    // Saved login and currentTeam are untouched.
    expect(client.authConfig.token).toBe('vca_original_token');
    expect(client.authConfig.refreshToken).toBe('vcr_original_refresh');
    expect(client.config.currentTeam).toBe('team_other');
    expect(client.savedTeam).toBe('team_other');

    // Stale team caches are cleared.
    expect(client.teams).toBeUndefined();
    expect(teamCache.has(teamId)).toBe(false);
    expect(teamCache.has('acme')).toBe(false);

    // POST went without ?teamId= and with JSON body { teamId }.
    const [postUrl, postInit] = fetch.mock.calls[0];
    expect(String(postUrl)).toContain('/auth/sso/session-requests');
    expect(String(postUrl)).not.toContain('teamId=');
    expect(postInit?.method).toBe('POST');
    expect(JSON.parse(String(postInit?.body))).toEqual({ teamId });
  });

  it('stops polling immediately when SAML succeeds and only mfa_enforced remains', async () => {
    const teamId = 'team_mfa_saml';
    const requestUrl = 'https://vercel.com/sso/session-requests/req_mfa';

    client.reset();
    client.authConfig = { token: 'vca_token', skipWrite: true };

    fetch.mockResolvedValueOnce(
      mockResponse({ url: requestUrl, expiresAt: Date.now() + 60_000 })
    );
    fetch.mockResolvedValueOnce(
      mockResponse(
        {
          error: {
            code: 'mfa_enforced',
            message: 'Set up 2FA',
            teamId,
            scope: 'mfa-team',
          },
        },
        403
      )
    );

    const result = await reauthenticate(
      client,
      { teamId, scope: 'mfa-team', enforced: true },
      { pollIntervalMs: 0 }
    );

    expect(result).toEqual({ token: 'vca_token', email: '' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('keeps polling if GET /teams/:teamId returns 200 with limited: true', async () => {
    const teamId = 'team_limited_200';
    client.reset();
    client.authConfig = { token: 'vca_token', skipWrite: true };

    fetch.mockResolvedValueOnce(
      mockResponse({
        url: 'https://vercel.com/sso/session-requests/req_lim200',
        expiresAt: Date.now() + 60_000,
      })
    );
    fetch.mockResolvedValueOnce(
      mockResponse({ id: teamId, slug: 'lim200', limited: true }, 200)
    );
    fetch.mockResolvedValueOnce(
      mockResponse({ id: teamId, slug: 'lim200', limited: false }, 200)
    );

    const result = await reauthenticate(
      client,
      { teamId, scope: 'lim200', enforced: true },
      { pollIntervalMs: 0 }
    );

    expect(result).toEqual({ token: 'vca_token', email: '' });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('continues polling across transient 500 and 429 responses', async () => {
    const teamId = 'team_transient';
    client.reset();
    client.authConfig = { token: 'vca_token', skipWrite: true };

    fetch.mockResolvedValueOnce(
      mockResponse({
        url: 'https://vercel.com/sso/session-requests/req_transient',
        expiresAt: Date.now() + 60_000,
      })
    );
    fetch.mockResolvedValueOnce(
      mockResponse({ error: { message: 'Temporary error' } }, 500)
    );
    fetch.mockResolvedValueOnce(
      mockResponse({ error: { message: 'Rate limited' } }, 429)
    );
    fetch.mockResolvedValueOnce(
      mockResponse({ id: teamId, slug: 'transient', limited: false }, 200)
    );

    const result = await reauthenticate(
      client,
      { teamId, scope: 'transient', enforced: true },
      { pollIntervalMs: 0 }
    );

    expect(result).toEqual({ token: 'vca_token', email: '' });
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('bails immediately when polling throws a terminal LoginRefreshError', async () => {
    const teamId = 'team_refresh_err';
    client.reset();
    client.authConfig = { token: 'vca_token', skipWrite: true };

    fetch.mockResolvedValueOnce(
      mockResponse({
        url: 'https://vercel.com/sso/session-requests/req_refresh',
        expiresAt: Date.now() + 60_000,
      })
    );
    fetch.mockRejectedValueOnce(new LoginRefreshError('another_login'));

    const result = await reauthenticate(
      client,
      { teamId, scope: 'refresh-err', enforced: true },
      { pollIntervalMs: 0 }
    );

    expect(result).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('returns 1 without opening the browser when SSO session request is already expired', async () => {
    client.reset();
    client.authConfig = { token: 'vca_token', skipWrite: true };

    fetch.mockResolvedValueOnce(
      mockResponse({
        url: 'https://vercel.com/sso/session-requests/req_expired',
        expiresAt: Date.now() - 1,
      })
    );

    const result = await reauthenticate(
      client,
      { teamId: 'team_timeout', scope: 'timeout-team', enforced: true },
      { pollIntervalMs: 0 }
    );

    expect(result).toBe(1);
    expect(open.default).not.toHaveBeenCalled();
    expect(client.stderr.getFullOutput()).toContain(
      'Timed out waiting for authentication'
    );
  });

  it('rejects untrusted URLs from the SSO session request endpoint without opening the browser', async () => {
    client.reset();
    client.authConfig = { token: 'vca_token', skipWrite: true };

    fetch.mockResolvedValueOnce(
      mockResponse({
        url: 'https://evil.example/sso/session-requests/req_phish',
        expiresAt: Date.now() + 60_000,
      })
    );

    const result = await reauthenticate(
      client,
      { teamId: 'team_bad_url', scope: 'bad-url', enforced: true },
      { pollIntervalMs: 0 }
    );

    expect(result).toBe(1);
    expect(open.default).not.toHaveBeenCalled();
  });

  it('falls back to device code flow with team_id when session request returns 403 or 404', async () => {
    for (const status of [403, 404]) {
      vi.clearAllMocks();
      const teamId = `team_fallback_${status}`;
      const userCode = 'ABCD-EFGH';
      const authorizationResult = {
        device_code: randomUUID(),
        user_code: userCode,
        verification_uri: 'https://vercel.com/oauth/device',
        verification_uri_complete: `https://vercel.com/oauth/device?user_code=${userCode}`,
        expires_in: 30,
        interval: 0.005,
      };

      fetch.mockResolvedValueOnce(
        mockResponse({ error: { code: 'err', message: 'Fallback' } }, status)
      );
      fetch.mockResolvedValueOnce(mockResponse(authorizationResult));

      const tokenResult = await simulateTokenPolling(
        1,
        mockResponse({
          access_token: randomUUID(),
          token_type: 'Bearer',
          expires_in: 3600,
          refresh_token: randomUUID(),
          scope: 'openid offline_access',
        })
      );

      client.reset();
      client.authConfig.cachedUser = { id: 'old_user', username: 'old' };
      teamCache.set(teamId, {
        id: teamId,
        slug: 'vercel',
        limited: true,
      } as Team);

      const resultPromise = reauthenticate(client, {
        teamId,
        scope: 'vercel',
        enforced: true,
      });

      await expect(client.stderr).toOutput(`team_id=${teamId}`);

      const result = await resultPromise;

      expect(typeof result).not.toBe('number');
      expect(client.authConfig.token).toBe(tokenResult.access_token);
      expect(client.authConfig.cachedUser).toBeUndefined();
      expect(teamCache.size).toBe(0);
    }
  });

  it('uses device code flow when enforced is false', async () => {
    const teamId = 'team_not_enforced';
    const userCode = 'NONF-1234';
    fetch.mockResolvedValueOnce(
      mockResponse({
        device_code: randomUUID(),
        user_code: userCode,
        verification_uri: 'https://vercel.com/oauth/device',
        verification_uri_complete: `https://vercel.com/oauth/device?user_code=${userCode}`,
        expires_in: 30,
        interval: 0.005,
      })
    );
    const tokenResult = await simulateTokenPolling(
      1,
      mockResponse({
        access_token: randomUUID(),
        token_type: 'Bearer',
        expires_in: 3600,
        scope: 'openid offline_access',
      })
    );

    client.reset();
    const resultPromise = reauthenticate(client, {
      teamId,
      scope: 'non-enforced',
      enforced: false,
    });

    await expect(client.stderr).toOutput(`team_id=${teamId}`);
    const result = await resultPromise;
    expect(typeof result).not.toBe('number');
    expect(client.authConfig.token).toBe(tokenResult.access_token);
    expect(String(fetch.mock.calls[0][0])).not.toContain(
      '/auth/sso/session-requests'
    );
  });

  it('runs additive SSO flow for SAML reauth when stdin is non-TTY outside CI', async () => {
    const teamId = 'team_non_tty';
    const requestUrl = 'https://vercel.com/sso/session-requests/req_ntty';

    fetch.mockResolvedValueOnce(
      mockResponse({ url: requestUrl, expiresAt: Date.now() + 60_000 })
    );
    fetch.mockResolvedValueOnce(
      mockResponse({ id: teamId, slug: 'vercel', limited: false })
    );

    client.reset();
    client.authConfig = { token: 'vca_ntty', skipWrite: true };
    client.stdin.isTTY = false;
    client.nonInteractive = true;

    const result = await reauthenticate(
      client,
      {
        teamId,
        scope: 'vercel',
        enforced: true,
      },
      { pollIntervalMs: 0 }
    );

    expect(result).toEqual({ token: 'vca_ntty', email: '' });
    expect(client.stderr.getFullOutput()).toContain(requestUrl);
  });

  it('errors for SAML reauth in jsonMode, with --json/--format=json argv, or when stdin is non-TTY in CI', async () => {
    client.reset();
    client.stdin.isTTY = false;
    process.env.CI = '1';

    await expect(
      reauthenticate(client, {
        teamId: 'team_ci_non_tty',
        scope: 'vercel',
        enforced: true,
      })
    ).rejects.toThrow('current environment is non-interactive');

    delete process.env.CI;
    client.stdin.isTTY = true;
    client.jsonMode = { errorWritten: false };

    await expect(
      reauthenticate(client, {
        teamId: 'team_json_mode',
        scope: 'vercel',
        enforced: true,
      })
    ).rejects.toThrow('current environment is non-interactive');

    client.jsonMode = undefined;
    client.setArgv('board', 'channels', '--json');

    await expect(
      reauthenticate(client, {
        teamId: 'team_json_flag',
        scope: 'vercel',
        enforced: true,
      })
    ).rejects.toThrow('current environment is non-interactive');

    client.setArgv('projects', 'ls', '--format=json');

    await expect(
      reauthenticate(client, {
        teamId: 'team_format_json',
        scope: 'vercel',
        enforced: true,
      })
    ).rejects.toThrow('current environment is non-interactive');
  });

  it('ignores --json after -- when deciding whether interactive reauth is allowed', async () => {
    const teamId = 'team_after_sep';
    const requestUrl = 'https://vercel.com/sso/session-requests/req_sep';

    fetch.mockResolvedValueOnce(
      mockResponse({ url: requestUrl, expiresAt: Date.now() + 60_000 })
    );
    fetch.mockResolvedValueOnce(
      mockResponse({ id: teamId, slug: 'vercel', limited: false })
    );

    client.reset();
    client.authConfig = { token: 'vca_sep', skipWrite: true };
    client.setArgv('board', 'post', 'dev', '--', '--json');

    const result = await reauthenticate(
      client,
      { teamId, scope: 'vercel', enforced: true },
      { pollIntervalMs: 0 }
    );

    expect(result).toEqual({ token: 'vca_sep', email: '' });
  });

  it('errors for SAML reauth when using --token or VERCEL_TOKEN', async () => {
    client.reset();
    client.authConfig = {
      token: 'tok_flag',
      tokenSource: 'flag',
      skipWrite: true,
    };

    await expect(
      reauthenticate(client, {
        teamId: 'team_flag',
        scope: 'acme',
        enforced: true,
      })
    ).rejects.toThrow('--token');

    client.authConfig = {
      token: 'tok_env',
      tokenSource: 'env',
      skipWrite: true,
    };

    await expect(
      reauthenticate(client, {
        teamId: 'team_env',
        scope: 'acme',
        enforced: true,
      })
    ).rejects.toThrow('VERCEL_TOKEN');
  });

  it('uses device code flow without team_id when teamId is null', async () => {
    const userCode = 'WXYZ-1234';
    const authorizationResult = {
      device_code: randomUUID(),
      user_code: userCode,
      verification_uri: 'https://vercel.com/oauth/device',
      verification_uri_complete: `https://vercel.com/oauth/device?user_code=${userCode}`,
      expires_in: 30,
      interval: 0.005,
    };

    fetch.mockResolvedValueOnce(mockResponse(authorizationResult));

    const tokenResult = await simulateTokenPolling(
      1,
      mockResponse({
        access_token: randomUUID(),
        token_type: 'Bearer',
        expires_in: 3600,
        scope: 'openid offline_access',
      })
    );

    client.reset();

    const resultPromise = reauthenticate(client, {
      teamId: null,
      scope: 'my-team',
      enforced: false,
    });

    await expect(client.stderr).toOutput(`user_code=${userCode}`);

    const result = await resultPromise;

    expect(typeof result).not.toBe('number');
    expect(client.authConfig.token).toBe(tokenResult.access_token);
  });

  it('returns 1 when fallback device code flow fails after 403', async () => {
    fetch.mockResolvedValueOnce(
      mockResponse({ error: { code: 'forbidden', message: 'Forbidden' } }, 403)
    );
    fetch.mockResolvedValueOnce(mockResponse({ error: 'server_error' }, 500));

    client.reset();

    const result = await reauthenticate(client, {
      teamId: 'team_test123',
      scope: 'vercel',
      enforced: true,
    });

    expect(result).toBe(1);
  });

  it('revokes the superseded OAuth session after device-flow fallback SAML reauth', async () => {
    const teamId = 'team_saml_revoke';
    const userCode = 'SAML-1234';
    const authorizationResult = {
      device_code: randomUUID(),
      user_code: userCode,
      verification_uri: 'https://vercel.com/oauth/device',
      verification_uri_complete: `https://vercel.com/oauth/device?user_code=${userCode}`,
      expires_in: 30,
      interval: 0.005,
    };

    fetch.mockResolvedValueOnce(
      mockResponse({ error: { code: 'forbidden', message: 'Forbidden' } }, 403)
    );
    fetch.mockResolvedValueOnce(mockResponse(authorizationResult));
    const tokenResult = await simulateTokenPolling(
      1,
      mockResponse({
        access_token: 'vca_saml_new',
        token_type: 'Bearer',
        expires_in: 3600,
        refresh_token: 'vcr_saml_new',
        scope: 'openid offline_access',
      })
    );
    fetch.mockResolvedValueOnce(mockResponse({}));

    client.reset();
    client.authConfig = {
      token: 'vca_saml_old',
      refreshToken: 'vcr_saml_old',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      skipWrite: true,
    };

    const result = await reauthenticate(client, {
      teamId,
      scope: 'uncurated-tests',
      enforced: true,
    });

    expect(typeof result).not.toBe('number');
    expect(client.authConfig.token).toBe(tokenResult.access_token);
    const revokeCall = fetch.mock.calls.find(
      ([, init]) =>
        typeof init?.body !== 'undefined' &&
        String(init.body).includes('token=vcr_saml_old')
    );
    expect(revokeCall).toBeDefined();
  });

  it('still completes device-flow fallback SAML reauth if revoking the superseded session fails', async () => {
    const teamId = 'team_saml_best_effort';
    const userCode = 'SAML-5678';
    const authorizationResult = {
      device_code: randomUUID(),
      user_code: userCode,
      verification_uri: 'https://vercel.com/oauth/device',
      verification_uri_complete: `https://vercel.com/oauth/device?user_code=${userCode}`,
      expires_in: 30,
      interval: 0.005,
    };

    fetch.mockResolvedValueOnce(
      mockResponse({ error: { code: 'forbidden', message: 'Forbidden' } }, 403)
    );
    fetch.mockResolvedValueOnce(mockResponse(authorizationResult));
    await simulateTokenPolling(
      1,
      mockResponse({
        access_token: 'vca_saml_new_2',
        token_type: 'Bearer',
        expires_in: 3600,
        refresh_token: 'vcr_saml_new_2',
        scope: 'openid offline_access',
      })
    );
    fetch.mockRejectedValueOnce(new Error('revocation endpoint unreachable'));

    client.reset();
    client.authConfig = {
      token: 'vca_saml_old_2',
      refreshToken: 'vcr_saml_old_2',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      skipWrite: true,
    };

    const result = await reauthenticate(client, {
      teamId,
      scope: 'uncurated-tests',
      enforced: true,
    });

    expect(typeof result).not.toBe('number');
    expect(client.authConfig.token).toBe('vca_saml_new_2');
  });
});
