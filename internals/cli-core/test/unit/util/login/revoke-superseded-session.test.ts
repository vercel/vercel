import { existsSync, readFileSync, rmSync } from 'node:fs';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { getGlobalPathConfig, writeAuthConfig } from '@vercel/cli-config';
import { saveDeviceCodeTokens } from '../../../../src/commands/login/future';
import {
  getAuthConfigFilePath,
  getDpopAuthConfigFilePath,
  persistAuthConfig,
} from '../../../../src/util/config/files';
import _fetch, { type Response } from '../../../../src/util/fetch';
import { Headers } from '../../../../src/util/fetch-primitives';
import * as oauth from '../../../../src/util/oauth';
import { client } from '../../../mocks/client';

const fetch = vi.mocked(_fetch);
vi.mock('../../../../src/util/fetch', async () => ({
  ...(await vi.importActual('../../../../src/util/fetch')),
  default: vi.fn(),
}));

const REVOCATION_ENDPOINT = 'https://vercel.com/login/oauth/token/revoke';

function mockJsonResponse(data: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({
      'content-type': 'application/json; charset=utf-8',
    }),
    clone: () => ({ text: async () => JSON.stringify(data) }),
    json: async () => data,
  } as unknown as Response;
}

beforeAll(async () => {
  fetch.mockResolvedValueOnce(
    mockJsonResponse({
      issuer: 'https://vercel.com',
      device_authorization_endpoint: 'https://vercel.com/device',
      token_endpoint: 'https://vercel.com/token',
      revocation_endpoint: REVOCATION_ENDPOINT,
      jwks_uri: 'https://vercel.com/jwks',
      introspection_endpoint: 'https://vercel.com/introspect',
    })
  );
  await oauth.as();
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('__VERCEL_FF_DPOP', '');
  client.reset();
  rmSync(getAuthConfigFilePath(), { force: true });
  rmSync(getDpopAuthConfigFilePath(), { force: true });
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(getAuthConfigFilePath(), { force: true });
  rmSync(getDpopAuthConfigFilePath(), { force: true });
});

describe('persistAndRevokeSupersededSession via saveDeviceCodeTokens', () => {
  it('persists the new session before revoking the previous OAuth session on disk', async () => {
    const authPath = getAuthConfigFilePath();
    writeAuthConfig(getGlobalPathConfig(), {
      token: 'vca_old',
      refreshToken: 'vcr_old',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    });

    client.config.currentTeam = 'team_1';
    client.authConfig = {
      token: 'vca_old',
      refreshToken: 'vcr_old',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    };

    let diskTokenAtRevoke: string | undefined;
    let revokedBody: string | undefined;
    fetch.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/v2/teams')) {
        return mockJsonResponse({ teams: [{ id: 'team_1', slug: 'one' }] });
      }
      if (url === REVOCATION_ENDPOINT) {
        diskTokenAtRevoke = JSON.parse(readFileSync(authPath, 'utf8')).token;
        revokedBody = String(init?.body ?? '');
        return mockJsonResponse({});
      }
      return mockJsonResponse({});
    });

    await saveDeviceCodeTokens(client, {
      access_token: 'vca_new',
      refresh_token: 'vcr_new',
      expires_in: 3600,
    });

    expect(diskTokenAtRevoke).toBe('vca_new');
    expect(revokedBody).toContain('token=vcr_old');
    expect(JSON.parse(readFileSync(authPath, 'utf8')).token).toBe('vca_new');
  });

  it('defers network revocation until after saving team when deferRevocation is set', async () => {
    writeAuthConfig(getGlobalPathConfig(), {
      token: 'vca_old',
      refreshToken: 'vcr_old',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    });

    client.config.currentTeam = 'team_1';
    client.authConfig = {
      token: 'vca_old',
      refreshToken: 'vcr_old',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    };

    const calls: string[] = [];
    fetch.mockImplementation(async input => {
      const url = String(input);
      calls.push(url);
      if (url.includes('/v2/teams')) {
        return mockJsonResponse({ teams: [{ id: 'team_1', slug: 'one' }] });
      }
      return mockJsonResponse({});
    });

    const tokenToRevoke = await saveDeviceCodeTokens(
      client,
      {
        access_token: 'vca_new',
        refresh_token: 'vcr_new',
        expires_in: 3600,
      },
      undefined,
      { deferRevocation: true }
    );

    expect(tokenToRevoke).toBe('vcr_old');
    expect(calls).not.toContain(REVOCATION_ENDPOINT);
  });

  it('revokes the fresher session on disk when another process refreshed during login', async () => {
    writeAuthConfig(getGlobalPathConfig(), {
      token: 'vca_refreshed_on_disk',
      refreshToken: 'vcr_refreshed_on_disk',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    });

    client.config.currentTeam = 'team_1';
    client.authConfig = {
      token: 'vca_stale_startup',
      refreshToken: 'vcr_stale_startup',
      expiresAt: Math.floor(Date.now() / 1000) + 100,
    };

    const revokedTokens: string[] = [];
    fetch.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/v2/teams')) {
        return mockJsonResponse({ teams: [{ id: 'team_1', slug: 'one' }] });
      }
      if (url === REVOCATION_ENDPOINT) {
        revokedTokens.push(String(init?.body ?? ''));
        return mockJsonResponse({});
      }
      return mockJsonResponse({});
    });

    await saveDeviceCodeTokens(client, {
      access_token: 'vca_new',
      refresh_token: 'vcr_new',
      expires_in: 3600,
    });

    expect(revokedTokens).toHaveLength(1);
    expect(revokedTokens[0]).toContain('token=vcr_refreshed_on_disk');
    expect(revokedTokens[0]).not.toContain('vcr_stale_startup');
  });

  it('keeps the new login saved when revoking the previous session fails', async () => {
    const authPath = getAuthConfigFilePath();
    writeAuthConfig(getGlobalPathConfig(), {
      token: 'vca_old',
      refreshToken: 'vcr_old',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    });

    client.config.currentTeam = 'team_1';
    client.authConfig = {
      token: 'vca_old',
      refreshToken: 'vcr_old',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    };

    fetch.mockImplementation(async input => {
      const url = String(input);
      if (url.includes('/v2/teams')) {
        return mockJsonResponse({ teams: [{ id: 'team_1', slug: 'one' }] });
      }
      if (url === REVOCATION_ENDPOINT) {
        throw new Error('network down');
      }
      return mockJsonResponse({});
    });

    await expect(
      saveDeviceCodeTokens(client, {
        access_token: 'vca_new',
        refresh_token: 'vcr_new',
        expires_in: 3600,
      })
    ).resolves.toBe('vcr_old');

    expect(JSON.parse(readFileSync(authPath, 'utf8')).token).toBe('vca_new');
  });

  it('does not revoke a classic token or explicit --token/VERCEL_TOKEN', async () => {
    writeAuthConfig(getGlobalPathConfig(), { token: 'classic_pat_123' });

    client.config.currentTeam = 'team_1';
    client.authConfig = { token: 'classic_pat_123' };

    const calls: string[] = [];
    fetch.mockImplementation(async input => {
      const url = String(input);
      calls.push(url);
      if (url.includes('/v2/teams')) {
        return mockJsonResponse({ teams: [{ id: 'team_1', slug: 'one' }] });
      }
      return mockJsonResponse({});
    });

    await saveDeviceCodeTokens(client, {
      access_token: 'vca_new',
      refresh_token: 'vcr_new',
      expires_in: 3600,
    });

    expect(calls).not.toContain(REVOCATION_ENDPOINT);
    expect(existsSync(getGlobalPathConfig())).toBe(true);
  });

  it('revokes the previous DPoP session without touching auth.json', async () => {
    vi.stubEnv('__VERCEL_FF_DPOP', '1');
    const oldKey = {
      kty: 'EC',
      crv: 'P-256',
      x: 'x1',
      y: 'y1',
      d: 'd1',
    } as const;
    const newKey = {
      kty: 'EC',
      crv: 'P-256',
      x: 'x2',
      y: 'y2',
      d: 'd2',
    } as const;

    writeAuthConfig(getGlobalPathConfig(), {
      token: 'vca_legacy_untouched',
      refreshToken: 'vcr_legacy_untouched',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    });
    persistAuthConfig(
      {
        token: 'vca_dpop_old',
        refreshToken: 'vcr_dpop_old',
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
        dpop: { key: oldKey },
      },
      {}
    );

    client.config.currentTeam = 'team_1';
    client.authConfig = {
      token: 'vca_dpop_old',
      refreshToken: 'vcr_dpop_old',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      dpop: { key: oldKey },
    };

    const revoked: string[] = [];
    fetch.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/v2/teams')) {
        return mockJsonResponse({ teams: [{ id: 'team_1', slug: 'one' }] });
      }
      if (url === REVOCATION_ENDPOINT) {
        revoked.push(String(init?.body ?? ''));
        return mockJsonResponse({});
      }
      return mockJsonResponse({});
    });

    await saveDeviceCodeTokens(client, {
      access_token: 'vca_dpop_new',
      refresh_token: 'vcr_dpop_new',
      expires_in: 3600,
      dpop: { key: newKey },
    });

    expect(revoked).toHaveLength(1);
    expect(revoked[0]).toContain('token=vcr_dpop_old');
    expect(
      JSON.parse(readFileSync(getAuthConfigFilePath(), 'utf8')).token
    ).toBe('vca_legacy_untouched');
  });
});
