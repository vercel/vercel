import assert from 'node:assert';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, createPublicKey, randomUUID, verify } from 'node:crypto';
import * as open from 'open';
import { type DpopPrivateKey, writeGlobalConfigFile } from '@vercel/cli-config';
import { client } from '../../../mocks/client';
import _fetch, { type Response } from '../../../../src/util/fetch';
import { Headers, Request } from '../../../../src/util/fetch-primitives';
import {
  clearDpopStateForTesting,
  createDpopKey,
  createDpopProof,
  getUnansweredDpopChallenge,
  rememberDpopResponse,
  rememberUnansweredDpopChallenge,
} from '../../../../src/util/dpop';
import {
  performDeviceCodeFlow,
  saveDeviceCodeTokens,
} from '../../../../src/commands/login/future';
import loginCommand from '../../../../src/commands/login';
import {
  clearLegacyAuthConfig,
  getAuthConfigFilePath,
  getConfigFilePath,
  getDpopAuthConfigFilePath,
  persistAuthConfig,
  readAuthConfigFile,
  readConfigFile,
  setDpopLoginMark,
  writeToConfigFile,
} from '../../../../src/util/config/files';
import { LoginTelemetryClient } from '../../../../src/util/telemetry/commands/login';
import { existsSync, writeFileSync } from 'node:fs';
import {
  getAcrValuesFromWWWAuthenticate,
  withChallengeRecovery,
} from '../../../../src/util/challenge-recovery';
import whoami from '../../../../src/commands/whoami';
import { logout } from '../../../../src/commands/logout/future';
import legacyAwareLogout from '../../../../src/commands/logout';
import {
  persistCliAuthConfig,
  persistDpopCliAuthConfig,
  setLoadKeyringModuleForTesting,
} from '@vercel/cli-auth/credentials-store.js';
import Now from '../../../../src/util';

const fetch = vi.mocked(_fetch);
vi.mock('../../../../src/util/fetch', async () => ({
  ...(await vi.importActual('../../../../src/util/fetch')),
  default: vi.fn(),
}));
vi.mock('open', () => ({ default: vi.fn() }));
vi.mock('@vercel/cli-auth/credentials-store.js', async importOriginal => {
  const actual =
    await importOriginal<
      typeof import('@vercel/cli-auth/credentials-store.js')
    >();
  return {
    ...actual,
    persistCliAuthConfig: vi.fn(actual.persistCliAuthConfig),
    persistDpopCliAuthConfig: vi.fn(actual.persistDpopCliAuthConfig),
  };
});
vi.mock('@vercel/cli-config', async importOriginal => {
  const actual = await importOriginal<typeof import('@vercel/cli-config')>();
  return {
    ...actual,
    writeGlobalConfigFile: vi.fn(actual.writeGlobalConfigFile),
  };
});

const discovery = {
  issuer: 'https://vercel.com/',
  device_authorization_endpoint: 'https://vercel.com/device',
  token_endpoint: 'https://vercel.com/token',
  revocation_endpoint: 'https://vercel.com/revoke',
  jwks_uri: 'https://vercel.com/jwks',
  introspection_endpoint: 'https://vercel.com/introspect',
};

function json(data: unknown, status = 200): Response {
  return {
    ok: status < 400,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    clone: () => ({
      text: async () => JSON.stringify(data),
      json: async () => data,
    }),
    json: async () => data,
  } as unknown as Response;
}

/** A 401 asking for a new DPoP nonce in the proof (RFC 9449 §9). */
function nonceChallenge(nonce: string): Response {
  const response = json(
    { error: { code: 'unauthorized', message: 'Use the DPoP nonce' } },
    401
  );
  response.headers.set(
    'www-authenticate',
    'DPoP error="use_dpop_nonce", error_description="Resource server requires nonce in DPoP proof"'
  );
  response.headers.set('dpop-nonce', nonce);
  return response;
}

function urlOf(input: unknown): string {
  return input instanceof Request ? input.url : String(input);
}

function headersOf(init: { headers?: unknown } | undefined): Headers {
  return new Headers(init?.headers as ConstructorParameters<typeof Headers>[0]);
}

/** Decode a proof and check its signature against the key in its header. */
function readProof(proof: string | null) {
  if (!proof) throw new Error('Expected a DPoP proof');
  const [header, payload, signature] = proof.split('.');
  const parse = (part: string) =>
    JSON.parse(Buffer.from(part, 'base64url').toString());
  const parsedHeader = parse(header);
  return {
    header: parsedHeader,
    payload: parse(payload),
    signatureValid: verify(
      'sha256',
      new TextEncoder().encode(`${header}.${payload}`),
      {
        key: createPublicKey({ key: parsedHeader.jwk, format: 'jwk' }),
        dsaEncoding: 'ieee-p1363',
      },
      new Uint8Array(Buffer.from(signature, 'base64url'))
    ),
  };
}

function ath(token: string) {
  return createHash('sha256').update(token).digest('base64url');
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('CI', '1');
  clearDpopStateForTesting();
  vi.mocked(open.default).mockResolvedValue({ on: vi.fn() } as never);
  client.nonInteractive = false;
  vi.spyOn(client, 'persistAuthConfig').mockImplementation(() => {});
  vi.spyOn(client, 'writeToConfigFile').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  setLoadKeyringModuleForTesting();
});

/** An in-memory keyring, optionally failing every delete. */
function useMockKeyring({ failDelete = false } = {}) {
  const values = new Map<string, string>();
  vi.stubEnv('VERCEL_TEST_KEYRING_UNAVAILABLE', '0');
  setLoadKeyringModuleForTesting(() => ({
    Entry: class {
      private key: string;
      constructor(service: string, account: string) {
        this.key = `${service}:${account}`;
      }
      getPassword() {
        return values.get(this.key) ?? null;
      }
      setPassword(password: string) {
        values.set(this.key, password);
      }
      deleteCredential() {
        if (failDelete) throw new Error('The keychain is locked');
        return values.delete(this.key);
      }
    },
  }));
  return values;
}

describe('createDpopProof', () => {
  it('signs a proof for one request with the key in its header', () => {
    const key = createDpopKey();
    const proof = readProof(
      createDpopProof(key, {
        method: 'post',
        url: 'https://api.vercel.com/v9/projects?teamId=team_1#top',
        accessToken: 'vca_token',
      })
    );

    expect(proof.signatureValid).toBe(true);
    expect(proof.header).toEqual({
      typ: 'dpop+jwt',
      alg: 'ES256',
      jwk: { kty: 'EC', crv: 'P-256', x: key.x, y: key.y },
    });
    expect(proof.payload).toEqual({
      jti: expect.any(String),
      htm: 'POST',
      htu: 'https://api.vercel.com/v9/projects',
      iat: expect.any(Number),
      ath: ath('vca_token'),
    });
  });

  it('leaves out `ath` without an access token and never reuses a `jti`', () => {
    const key = createDpopKey();
    const request = { method: 'POST', url: 'https://vercel.com/token' };
    const first = readProof(createDpopProof(key, request));
    const second = readProof(createDpopProof(key, request));

    expect(first.payload.ath).toBeUndefined();
    expect(first.payload.jti).not.toBe(second.payload.jti);
  });
});

describe('client.getAuthHeaders', () => {
  it('builds `Bearer` for a normal login', async () => {
    client.authConfig = { token: 'vca_token' };

    expect(
      await client.getAuthHeaders('GET', 'https://api.vercel.com/v2/user')
    ).toEqual({ authorization: 'Bearer vca_token' });
  });

  it('builds nothing without a login', async () => {
    client.authConfig = {};

    expect(
      await client.getAuthHeaders('GET', 'https://api.vercel.com/v2/user')
    ).toEqual({});
  });

  it('builds `DPoP` and a proof for this request for a DPoP login', async () => {
    const key = createDpopKey();
    client.authConfig = { token: 'vca_token', dpop: { key } };

    const headers = await client.getAuthHeaders(
      'POST',
      'https://api.vercel.com/v13/deployments?teamId=team_1'
    );

    expect(Object.keys(headers).sort()).toEqual(['authorization', 'dpop']);
    expect(headers.authorization).toBe('DPoP vca_token');
    const proof = readProof(headers.dpop);
    expect(proof.signatureValid).toBe(true);
    expect(proof.header.jwk.x).toBe(key.x);
    expect(proof.payload).toMatchObject({
      htm: 'POST',
      htu: 'https://api.vercel.com/v13/deployments',
      ath: ath('vca_token'),
    });
  });
});

describe('the legacy `Now` client', () => {
  it.each<[string, DpopPrivateKey | undefined, string]>([
    ['a normal login', undefined, 'Bearer vca_token'],
    ['a DPoP login', createDpopKey(), 'DPoP vca_token'],
  ])('sends the auth headers for %s', async (_case, key, authorization) => {
    client.authConfig = { token: 'vca_token', ...(key && { dpop: { key } }) };
    fetch.mockResolvedValue(json({}));

    await new Now({ client })._fetch('/v2/user', { method: 'DELETE' });

    const headers = headersOf(fetch.mock.calls[0][1]);
    expect(headers.get('authorization')).toBe(authorization);
    if (!key) {
      expect(headers.get('dpop')).toBeNull();
      return;
    }
    const proof = readProof(headers.get('dpop'));
    expect(proof.signatureValid).toBe(true);
    expect(proof.payload).toMatchObject({
      htm: 'DELETE',
      htu: `${client.apiUrl}/v2/user`,
      ath: ath('vca_token'),
    });
  });
});

describe('a DPoP login', () => {
  let key: DpopPrivateKey;

  beforeEach(() => {
    key = createDpopKey();
  });

  it('refreshes with a proof and sends DPoP on later requests', async () => {
    client.authConfig = {
      token: 'vca_old',
      expiresAt: 0,
      refreshToken: 'vcr_old',
      dpop: { key },
    };
    fetch.mockImplementation(async (input, init) => {
      const url = urlOf(input);
      if (url.endsWith('.well-known/openid-configuration')) {
        return json(discovery);
      }
      if (url === discovery.token_endpoint) {
        return json({
          access_token: 'vca_new',
          token_type: 'DPoP',
          expires_in: 3600,
          refresh_token: 'vcr_new',
        });
      }
      if (new URL(url).pathname === '/v2/user') {
        return json({ user: { id: 'user_1', username: 'dpop-user' } });
      }
      throw new Error(`Unexpected URL: ${url} ${init?.method}`);
    });

    expect(await whoami(client)).toBe(0);

    const refresh = fetch.mock.calls.find(
      ([input]) => urlOf(input) === discovery.token_endpoint
    );
    const refreshProof = readProof(headersOf(refresh?.[1]).get('dpop'));
    expect(refreshProof.signatureValid).toBe(true);
    expect(refreshProof.header.jwk.x).toBe(key.x);
    expect(refreshProof.payload).toMatchObject({
      htm: 'POST',
      htu: discovery.token_endpoint,
    });
    expect(refreshProof.payload.ath).toBeUndefined();

    const user = fetch.mock.calls.find(
      ([input]) => new URL(urlOf(input)).pathname === '/v2/user'
    );
    const userHeaders = headersOf(user?.[1]);
    expect(userHeaders.get('authorization')).toBe('DPoP vca_new');
    const userProof = readProof(userHeaders.get('dpop'));
    expect(userProof.signatureValid).toBe(true);
    expect(userProof.header.jwk.x).toBe(key.x);
    expect(userProof.payload).toMatchObject({
      htm: 'GET',
      htu: `${new URL(urlOf(user?.[0])).origin}/v2/user`,
      ath: ath('vca_new'),
    });

    expect(client.authConfig).toMatchObject({
      token: 'vca_new',
      refreshToken: 'vcr_new',
      dpop: { key },
    });
  });

  it('is removed with a warning when the server rejects its refresh token', async () => {
    // Interactively, `invalid_grant` starts a new login instead.
    client.nonInteractive = true;
    client.authConfig = {
      token: 'vca_old',
      expiresAt: 0,
      refreshToken: 'vcr_old',
      dpop: { key },
    };
    fetch.mockImplementation(async input => {
      const url = urlOf(input);
      if (url.endsWith('.well-known/openid-configuration')) {
        return json(discovery);
      }
      if (url === discovery.token_endpoint) {
        return json(
          { error: 'invalid_grant', error_description: 'Expired' },
          400
        );
      }
      if (new URL(url).pathname === '/v2/user') {
        return json({ error: { code: 'forbidden', message: 'No' } }, 403);
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    // The request then goes out without a login and is rejected.
    await whoami(client).catch(() => undefined);

    expect(client.authConfig.token).toBeUndefined();
    expect(client.authConfig.refreshToken).toBeUndefined();
    expect(client.authConfig.dpop).toBeUndefined();
    expect(client.persistAuthConfig).toHaveBeenCalled();
    expect(client.getFullOutput()).toContain(
      "Couldn't refresh your DPoP login, so it was removed."
    );
  });

  it.each<[string, () => Response, string, number]>([
    [
      'the proof is rejected',
      () =>
        json(
          { error: 'invalid_dpop_proof', error_description: 'Bad proof.' },
          400
        ),
      "Couldn't refresh your DPoP login: invalid_dpop_proof: Bad proof. Your login was kept. Try again.",
      1,
    ],
    [
      'the server fails',
      () => json({ error: 'server_error' }, 500),
      "Couldn't refresh your DPoP login: server_error. Your login was kept. Try again.",
      // The server can fail after it saved the new tokens, so the same
      // request goes one more time at once.
      2,
    ],
    [
      'normal tokens come back',
      () =>
        json({
          access_token: 'vca_new',
          token_type: 'Bearer',
          expires_in: 3600,
          refresh_token: 'vcr_new',
        }),
      "Couldn't refresh your DPoP login: Couldn't log in with DPoP.",
      1,
    ],
  ])('is kept when %s on refresh', async (_case, response, message, requests) => {
    const authConfig = {
      token: 'vca_old',
      expiresAt: 0,
      refreshToken: 'vcr_old',
      dpop: { key },
    };
    client.authConfig = { ...authConfig };
    fetch.mockImplementation(async input => {
      const url = urlOf(input);
      if (url.endsWith('.well-known/openid-configuration')) {
        return json(discovery);
      }
      if (url === discovery.token_endpoint) {
        return response();
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    await expect(client.fetch('/v2/user')).rejects.toThrow(message);

    // Not refreshed again on every retry of `fetch`, and the login is untouched.
    expect(
      fetch.mock.calls.filter(
        ([input]) => urlOf(input) === discovery.token_endpoint
      )
    ).toHaveLength(requests);
    expect(client.authConfig).toEqual(authConfig);
    expect(client.persistAuthConfig).not.toHaveBeenCalled();
  });

  it('sends a new proof on every retry', async () => {
    client.authConfig = { token: 'vca_token', dpop: { key } };
    let attempts = 0;
    fetch.mockImplementation(async input => {
      if (new URL(urlOf(input)).pathname === '/v2/user') {
        attempts++;
        return attempts === 1
          ? json({ error: { code: 'internal', message: 'Oops' } }, 500)
          : json({ user: { id: 'user_1', username: 'dpop-user' } });
      }
      throw new Error(`Unexpected URL: ${urlOf(input)}`);
    });

    vi.useFakeTimers();
    try {
      const request = client.fetch('/v2/user', { retry: { retries: 1 } });
      await vi.runAllTimersAsync();
      await request;
    } finally {
      vi.useRealTimers();
    }

    const proofs = fetch.mock.calls.map(
      ([, init]) => readProof(headersOf(init).get('dpop')).payload.jti
    );
    expect(proofs).toHaveLength(2);
    expect(proofs[0]).not.toBe(proofs[1]);
  });

  it('starts with `__VERCEL_FF_DPOP=1`, sending a proof on every poll', async () => {
    vi.stubEnv('__VERCEL_FF_DPOP', '1');
    client.authConfig = {};
    let polls = 0;
    fetch.mockImplementation(async input => {
      const url = urlOf(input);
      if (url.endsWith('.well-known/openid-configuration')) {
        return json(discovery);
      }
      if (url === discovery.device_authorization_endpoint) {
        return json({
          device_code: randomUUID(),
          user_code: 'ABCD-EFGH',
          verification_uri: 'https://vercel.com/device',
          verification_uri_complete: 'https://vercel.com/device?code=ABCD',
          expires_in: 30,
          interval: 0.005,
        });
      }
      if (url === discovery.token_endpoint) {
        polls++;
        return polls === 1
          ? json({ error: 'authorization_pending' }, 400)
          : json({
              access_token: 'vca_dpop',
              token_type: 'DPoP',
              expires_in: 3600,
              refresh_token: 'vcr_dpop',
            });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const tokens = await performDeviceCodeFlow(client);

    const pollProofs = fetch.mock.calls
      .filter(([input]) => urlOf(input) === discovery.token_endpoint)
      .map(([, init]) => readProof(headersOf(init).get('dpop')));
    expect(pollProofs).toHaveLength(2);
    for (const proof of pollProofs) {
      expect(proof.signatureValid).toBe(true);
      expect(proof.payload).toMatchObject({
        htm: 'POST',
        htu: discovery.token_endpoint,
      });
    }
    expect(tokens).toMatchObject({
      access_token: 'vca_dpop',
      refresh_token: 'vcr_dpop',
      dpop: { key: { x: pollProofs[0].header.jwk.x } },
    });
  });

  it('fails the login when normal tokens come back', async () => {
    vi.stubEnv('__VERCEL_FF_DPOP', '1');
    client.authConfig = {};
    fetch.mockImplementation(async input => {
      const url = urlOf(input);
      if (url.endsWith('.well-known/openid-configuration')) {
        return json(discovery);
      }
      if (url === discovery.device_authorization_endpoint) {
        return json({
          device_code: randomUUID(),
          user_code: 'ABCD-EFGH',
          verification_uri: 'https://vercel.com/device',
          verification_uri_complete: 'https://vercel.com/device?code=ABCD',
          expires_in: 30,
          interval: 0.005,
        });
      }
      if (url === discovery.token_endpoint) {
        return json({
          access_token: 'vca_bearer',
          token_type: 'Bearer',
          expires_in: 3600,
          refresh_token: 'vcr_bearer',
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    expect(await performDeviceCodeFlow(client)).toBeNull();
    expect(client.getFullOutput()).toContain(
      "Couldn't log in with DPoP. Vercel returned a token that isn't bound to this device's key. Unset __VERCEL_FF_DPOP to log in without DPoP."
    );
  });

  it('keeps its key for a step-up', async () => {
    client.authConfig = {
      token: 'vca_token',
      refreshToken: 'vcr_token',
      dpop: { key },
    };
    fetch.mockImplementation(async input => {
      const url = urlOf(input);
      if (url.endsWith('.well-known/openid-configuration')) {
        return json(discovery);
      }
      if (url === discovery.device_authorization_endpoint) {
        return json({
          device_code: randomUUID(),
          user_code: 'ABCD-EFGH',
          verification_uri: 'https://vercel.com/device',
          verification_uri_complete: 'https://vercel.com/device?code=ABCD',
          expires_in: 30,
          interval: 0.005,
        });
      }
      if (url === discovery.token_endpoint) {
        return json({
          access_token: 'vca_sudo',
          token_type: 'DPoP',
          expires_in: 3600,
          refresh_token: 'vcr_sudo',
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const tokens = await performDeviceCodeFlow(client, {
      refreshToken: 'vcr_token',
      acrValues: 'urn:vercel:loa:sudo',
    });

    const poll = fetch.mock.calls.find(
      ([input]) => urlOf(input) === discovery.token_endpoint
    );
    expect(readProof(headersOf(poll?.[1]).get('dpop')).header.jwk.x).toBe(
      key.x
    );
    expect(tokens?.dpop).toEqual({ key });
  });

  it('logs out of only the DPoP login', async () => {
    persistAuthConfig({ token: 'vca_normal', refreshToken: 'vcr_normal' }, {});
    persistAuthConfig({ token: 'vca_dpop', dpop: { key } }, {});
    vi.stubEnv('__VERCEL_FF_DPOP', '1');
    vi.mocked(client.persistAuthConfig).mockRestore();
    client.authConfig = {
      token: 'vca_dpop',
      refreshToken: 'vcr_dpop',
      dpop: { key },
    };
    fetch.mockImplementation(async input =>
      urlOf(input).endsWith('.well-known/openid-configuration')
        ? json(discovery)
        : json({})
    );

    expect(await logout(client)).toBe(0);

    expect(existsSync(getDpopAuthConfigFilePath())).toBe(false);
    expect(existsSync(getAuthConfigFilePath())).toBe(true);
  });

  it('is logged out after switching from keyring to file storage', async () => {
    const keyring = useMockKeyring();
    vi.stubEnv('__VERCEL_FF_DPOP', '1');
    vi.stubEnv('VERCEL_TOKEN_STORAGE', 'keyring');
    persistAuthConfig(
      { token: 'vca_dpop', refreshToken: 'vcr_dpop', dpop: { key } },
      {}
    );
    expect(keyring.size).toBe(1);

    vi.stubEnv('VERCEL_TOKEN_STORAGE', 'file');
    client.authConfig = readAuthConfigFile({});
    expect(client.authConfig.token).toBe('vca_dpop');
    vi.mocked(client.persistAuthConfig).mockRestore();
    fetch.mockImplementation(async input =>
      urlOf(input).endsWith('.well-known/openid-configuration')
        ? json(discovery)
        : json({})
    );

    expect(await legacyAwareLogout(client)).toBe(0);

    expect(keyring.size).toBe(0);
    expect(existsSync(getDpopAuthConfigFilePath())).toBe(false);
  });

  it('reads step-up `acr_values` from a DPoP challenge', () => {
    expect(
      getAcrValuesFromWWWAuthenticate(
        'DPoP error="insufficient_user_authentication", acr_values="urn:vercel:loa:sudo", algs="ES256"'
      )
    ).toBe('urn:vercel:loa:sudo');
  });
});

describe('a normal login', () => {
  it('logs out without touching a DPoP login', async () => {
    const key = createDpopKey();
    persistAuthConfig({ token: 'vca_normal', refreshToken: 'vcr_normal' }, {});
    persistAuthConfig({ token: 'vca_dpop', dpop: { key } }, {});
    vi.mocked(client.persistAuthConfig).mockRestore();
    client.authConfig = { token: 'vca_normal', refreshToken: 'vcr_normal' };
    fetch.mockImplementation(async input =>
      urlOf(input).endsWith('.well-known/openid-configuration')
        ? json(discovery)
        : json({})
    );

    expect(await legacyAwareLogout(client)).toBe(0);

    expect(existsSync(getAuthConfigFilePath())).toBe(false);
    expect(existsSync(getDpopAuthConfigFilePath())).toBe(true);
  });

  it('logs out of a legacy token without touching a DPoP login in the keyring', async () => {
    const keyring = useMockKeyring();
    vi.stubEnv('VERCEL_TOKEN_STORAGE', 'keyring');
    persistAuthConfig(
      { token: 'vca_dpop', dpop: { key: createDpopKey() } },
      {}
    );
    expect(keyring.size).toBe(1);

    vi.stubEnv('VERCEL_TOKEN_STORAGE', 'file');
    client.authConfig = { token: 'vca_legacy' };
    fetch.mockResolvedValue(json({}));

    expect(await legacyAwareLogout(client)).toBe(0);

    expect(keyring.size).toBe(1);
  });

  it('leaves a DPoP login in place, never touching the keyring', async () => {
    const key = createDpopKey();
    persistAuthConfig({ token: 'vca_dpop', dpop: { key } }, {});
    // A keyring that can be loaded but fails every delete, as a locked one does.
    useMockKeyring({ failDelete: true });
    client.authConfig = { token: 'vca_old' };
    fetch.mockResolvedValue(json({ user: { id: 'user_1' } }));

    await saveDeviceCodeTokens(client, {
      access_token: 'vca_normal',
      expires_in: 3600,
      refresh_token: 'vcr_normal',
    });

    expect(client.authConfig.token).toBe('vca_normal');
    expect(existsSync(getDpopAuthConfigFilePath())).toBe(true);
  });

  it('stays normal on a fresh login without `__VERCEL_FF_DPOP`', async () => {
    client.authConfig = {};
    fetch.mockImplementation(async input => {
      const url = urlOf(input);
      if (url.endsWith('.well-known/openid-configuration')) {
        return json(discovery);
      }
      if (url === discovery.device_authorization_endpoint) {
        return json({
          device_code: randomUUID(),
          user_code: 'ABCD-EFGH',
          verification_uri: 'https://vercel.com/device',
          verification_uri_complete: 'https://vercel.com/device?code=ABCD',
          expires_in: 30,
          interval: 0.005,
        });
      }
      if (url === discovery.token_endpoint) {
        return json({
          access_token: 'vca_bearer',
          token_type: 'Bearer',
          expires_in: 3600,
          refresh_token: 'vcr_bearer',
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const tokens = await performDeviceCodeFlow(client);

    const poll = fetch.mock.calls.find(
      ([input]) => urlOf(input) === discovery.token_endpoint
    );
    expect(headersOf(poll?.[1]).get('dpop')).toBeNull();
    expect(tokens?.dpop).toBeUndefined();
  });
});

describe('a login that the server asks to bind', () => {
  let key: DpopPrivateKey;

  beforeEach(() => {
    // Quiet, so a machine without a usable security chip prints no warning
    // into the output that these tests read.
    key = createDpopKey(undefined, { quiet: true });
    client.authConfig = {};
    client.config = {};
  });

  afterEach(() => {
    // The test file shares one config directory.
    clearLegacyAuthConfig();
    vi.stubEnv('__VERCEL_FF_DPOP', '1');
    persistAuthConfig({}, {});
    vi.unstubAllEnvs();
    setDpopLoginMark({}, false);
    client.config = {};
  });

  const bound = () =>
    json({
      access_token: 'vca_bound',
      token_type: 'DPoP',
      expires_in: 3600,
      refresh_token: 'vcr_bound',
    });

  /**
   * A device login whose token response carries the offer of the server.
   * `refresh` answers each refresh request, by its number.
   */
  function mockOfferedLogin(
    refresh: (attempt: number) => Response | Promise<Response>,
    login: Record<string, unknown> = { refresh_token: 'vcr_bearer' }
  ) {
    let attempts = 0;
    fetch.mockImplementation(async (input, init) => {
      const url = urlOf(input);
      if (url.endsWith('.well-known/openid-configuration')) {
        return json(discovery);
      }
      if (url === discovery.device_authorization_endpoint) {
        return json({
          device_code: randomUUID(),
          user_code: 'ABCD-EFGH',
          verification_uri: 'https://vercel.com/device',
          verification_uri_complete: 'https://vercel.com/device?code=ABCD',
          expires_in: 30,
          interval: 0.005,
        });
      }
      if (url === discovery.token_endpoint) {
        if (String(init?.body).includes('grant_type=refresh_token')) {
          return refresh(++attempts);
        }
        return json({
          access_token: 'vca_bearer',
          token_type: 'Bearer',
          expires_in: 3600,
          dpop_upgrade: true,
          ...login,
        });
      }
      return json({ user: { id: 'user_1', username: 'someone' }, teams: [] });
    });
  }

  function callsTo(url: string) {
    return fetch.mock.calls.filter(([input]) => urlOf(input) === url);
  }

  /** The body of each revocation request, in order. */
  function revoked() {
    return callsTo(discovery.revocation_endpoint).map(([, init]) =>
      String(init?.body)
    );
  }

  function refreshCalls() {
    return callsTo(discovery.token_endpoint).filter(([, init]) =>
      String(init?.body).includes('grant_type=refresh_token')
    );
  }

  const accept = { acceptDpopOffer: true };

  it('binds the login to a new key with a refresh that carries a proof', async () => {
    mockOfferedLogin(bound);

    const tokens = await performDeviceCodeFlow(client, accept);

    const [refresh] = refreshCalls();
    const proof = readProof(headersOf(refresh?.[1]).get('dpop'));
    expect(proof.signatureValid).toBe(true);
    expect(String(refresh?.[1]?.body)).toContain('refresh_token=vcr_bearer');
    expect(tokens).toMatchObject({
      access_token: 'vca_bound',
      refresh_token: 'vcr_bound',
      serverAsked: true,
    });
    expect(proof.header.jwk.x).toBe(tokens?.dpop?.key.x);
  });

  it.each([
    ['a caller that does not accept the offer', undefined, undefined],
    ['`__VERCEL_FF_DPOP=0`', accept, '0'],
  ])('stays normal for %s', async (_, options, variable) => {
    if (variable) vi.stubEnv('__VERCEL_FF_DPOP', variable);
    mockOfferedLogin(bound);

    const tokens = await performDeviceCodeFlow(client, options);

    expect(refreshCalls()).toHaveLength(0);
    expect(tokens?.access_token).toBe('vca_bearer');
    expect(tokens?.dpop).toBeUndefined();
  });

  it('stays normal without a refresh token', async () => {
    mockOfferedLogin(bound, {});

    const tokens = await performDeviceCodeFlow(client, accept);

    expect(refreshCalls()).toHaveLength(0);
    expect(tokens?.dpop).toBeUndefined();
  });

  it('stays normal when no key can be made', async () => {
    // The key is reported to telemetry while it is made.
    vi.spyOn(LoginTelemetryClient.prototype, 'trackDpopKey').mockImplementation(
      () => {
        throw new Error('The chip is not available');
      }
    );
    mockOfferedLogin(bound);

    const tokens = await performDeviceCodeFlow(client, accept);

    expect(refreshCalls()).toHaveLength(0);
    expect(tokens?.access_token).toBe('vca_bearer');
    expect(tokens?.dpop).toBeUndefined();
  });

  it.each<[string, () => Response]>([
    [
      'an OAuth error',
      () =>
        json(
          { error: 'invalid_dpop_proof', error_description: 'Bad proof.' },
          400
        ),
    ],
    [
      'a page that is not JSON',
      () =>
        ({
          ok: false,
          status: 403,
          headers: new Headers({ 'content-type': 'text/html' }),
          json: async () => {
            throw new SyntaxError('Unexpected token <');
          },
        }) as unknown as Response,
    ],
  ])('stays normal when the server refuses the first request with %s', async (_, refuse) => {
    mockOfferedLogin(refuse);

    const tokens = await performDeviceCodeFlow(client, accept);

    expect(refreshCalls()).toHaveLength(1);
    expect(tokens?.access_token).toBe('vca_bearer');
    expect(tokens?.dpop).toBeUndefined();
  });

  it('binds when the server fails one time and then answers', async () => {
    mockOfferedLogin(attempt =>
      attempt === 1 ? json({ error: 'server_error' }, 503) : bound()
    );

    const tokens = await performDeviceCodeFlow(client, accept);

    expect(refreshCalls()).toHaveLength(2);
    expect(tokens).toMatchObject({
      access_token: 'vca_bound',
      serverAsked: true,
    });
  });

  it.each<[string, (attempt: number) => Response]>([
    [
      'no request gets an answer',
      () => {
        throw new Error('socket hang up');
      },
    ],
    [
      'a refusal follows a request with no answer',
      attempt => {
        if (attempt === 1) throw new Error('socket hang up');
        return json({ error: 'invalid_grant' }, 400);
      },
    ],
    [
      'the answers cannot be read',
      () =>
        ({
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => {
            throw new SyntaxError('Unexpected end of JSON input');
          },
        }) as unknown as Response,
    ],
  ])('fails when %s, since the first tokens can be gone', async (_, refresh) => {
    mockOfferedLogin(refresh);

    const tokens = await performDeviceCodeFlow(client, accept);

    expect(refreshCalls()).toHaveLength(2);
    expect(tokens).toBeNull();
    expect(client.getFullOutput()).toContain("Couldn't finish the login.");
  });

  it('is saved next to the login of the same user in auth.json, which stays valid', async () => {
    const normal = {
      token: 'vca_normal',
      refreshToken: 'vcr_normal',
      userId: 'user_1',
    };
    persistAuthConfig(normal, {});
    vi.mocked(client.persistAuthConfig).mockRestore();
    client.authConfig = { ...normal };
    mockOfferedLogin(bound);

    const tokens = await performDeviceCodeFlow(client, accept);
    assert(tokens);
    await saveDeviceCodeTokens(client, tokens);

    expect(client.config.dpopLogin).toBe(true);
    expect(readAuthConfigFile(client.config)).toMatchObject({
      token: 'vca_bound',
      refreshToken: 'vcr_bound',
      dpop: { key: { x: tokens.dpop?.key.x } },
    });
    expect(readAuthConfigFile({}).token).toBe('vca_normal');
    expect(callsTo(discovery.revocation_endpoint)).toHaveLength(0);
  });

  it('revokes a DPoP login that it replaces in the DPoP store', async () => {
    const normal = {
      token: 'vca_normal',
      refreshToken: 'vcr_normal',
      userId: 'user_1',
    };
    persistAuthConfig(normal, {});
    persistAuthConfig(
      { token: 'vca_old_dpop', refreshToken: 'vcr_old_dpop', dpop: { key } },
      {}
    );
    vi.mocked(client.persistAuthConfig).mockRestore();
    client.authConfig = { ...normal };
    mockOfferedLogin(bound);

    const tokens = await performDeviceCodeFlow(client, accept);
    assert(tokens);
    await saveDeviceCodeTokens(client, tokens);

    expect(readAuthConfigFile(client.config).token).toBe('vca_bound');
    expect(readAuthConfigFile({}).token).toBe('vca_normal');
    expect(
      callsTo(discovery.revocation_endpoint).map(([, init]) =>
        String(init?.body)
      )
    ).toEqual([expect.stringContaining('vcr_old_dpop')]);
  });

  it('logs out the login of another user in auth.json', async () => {
    const other = {
      token: 'vca_other',
      refreshToken: 'vcr_other',
      userId: 'user_other',
    };
    persistAuthConfig(other, {});
    vi.mocked(client.persistAuthConfig).mockRestore();
    client.authConfig = { ...other };
    mockOfferedLogin(bound);

    const tokens = await performDeviceCodeFlow(client, accept);
    assert(tokens);
    await saveDeviceCodeTokens(client, tokens);

    expect(existsSync(getAuthConfigFilePath())).toBe(false);
    expect(readAuthConfigFile(client.config).token).toBe('vca_bound');
    expect(
      callsTo(discovery.revocation_endpoint).map(([, init]) =>
        String(init?.body)
      )
    ).toEqual([expect.stringContaining('vcr_other')]);
  });

  it('is made by `vercel login`, which saves the mark in the config file', async () => {
    vi.mocked(client.persistAuthConfig).mockRestore();
    vi.mocked(client.writeToConfigFile).mockRestore();
    writeToConfigFile({});
    client.setArgv('login');
    mockOfferedLogin(bound);

    expect(await loginCommand(client, { shouldParseArgs: true })).toBe(0);

    expect(readConfigFile().dpopLogin).toBe(true);
    expect(readAuthConfigFile(readConfigFile()).token).toBe('vca_bound');
  });

  it('gets no mark and changes no saved login when the login is not saved', async () => {
    persistAuthConfig(
      { token: 'vca_other', refreshToken: 'vcr_other', userId: 'user_other' },
      {}
    );
    vi.mocked(client.persistAuthConfig).mockRestore();
    vi.mocked(client.writeToConfigFile).mockRestore();
    writeToConfigFile({});
    client.authConfig = { skipWrite: true };
    mockOfferedLogin(bound);

    const tokens = await performDeviceCodeFlow(client, accept);
    assert(tokens);
    await saveDeviceCodeTokens(client, tokens);

    expect(client.authConfig.token).toBe('vca_bound');
    expect(client.config.dpopLogin).toBeUndefined();
    expect(readConfigFile().dpopLogin).toBeUndefined();
    expect(existsSync(getDpopAuthConfigFilePath())).toBe(false);
    expect(readAuthConfigFile({}).token).toBe('vca_other');
    expect(revoked()).toEqual([]);
  });

  /**
   * A run on a machine with the mark holds `login`. The server refuses it,
   * and the run logs in again.
   */
  async function logInAgain(login: typeof client.authConfig) {
    vi.mocked(client.persistAuthConfig).mockRestore();
    client.config = { dpopLogin: true };
    client.authConfig = { ...login };
    const { isTTY } = client.stdin;
    client.stdin.isTTY = true;
    mockOfferedLogin(bound);
    const fn = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(
        Object.assign(new Error('Not authorized'), {
          status: 403,
          code: 'forbidden',
          invalidToken: true,
        })
      )
      .mockResolvedValueOnce('retried');

    try {
      return await withChallengeRecovery(client, fn, 'Log in again.');
    } finally {
      client.stdin.isTTY = isTTY;
    }
  }

  it('stays a DPoP login when a run logs in again on a machine with the mark', async () => {
    persistAuthConfig(
      { token: 'vca_normal', refreshToken: 'vcr_normal', userId: 'user_1' },
      {}
    );
    const rejected = {
      token: 'vca_dpop',
      refreshToken: 'vcr_dpop',
      dpop: { key },
    };
    persistAuthConfig(rejected, {});

    await expect(logInAgain(rejected)).resolves.toBe('retried');

    expect(refreshCalls()).toHaveLength(1);
    expect(client.config.dpopLogin).toBe(true);
    expect(readAuthConfigFile(client.config).token).toBe('vca_bound');
    expect(readAuthConfigFile({}).token).toBe('vca_normal');
  });

  it('logs out the login of another user in auth.json when a run logs in again', async () => {
    persistAuthConfig(
      { token: 'vca_other', refreshToken: 'vcr_other', userId: 'user_other' },
      {}
    );
    const rejected = {
      token: 'vca_dpop',
      refreshToken: 'vcr_dpop',
      dpop: { key },
    };
    persistAuthConfig(rejected, {});

    await logInAgain(rejected);

    expect(readAuthConfigFile(client.config).token).toBe('vca_bound');
    expect(existsSync(getAuthConfigFilePath())).toBe(false);
    expect(revoked()).toContainEqual(expect.stringContaining('vcr_other'));
  });

  it('changes no saved login when a run that keeps its login in memory logs in again', async () => {
    persistAuthConfig(
      { token: 'vca_other', refreshToken: 'vcr_other', userId: 'user_other' },
      {}
    );
    persistAuthConfig(
      { token: 'vca_saved', refreshToken: 'vcr_saved', dpop: { key } },
      {}
    );

    await logInAgain({
      token: 'vca_run',
      refreshToken: 'vcr_run',
      dpop: { key: createDpopKey(undefined, { quiet: true }) },
      skipWrite: true,
    });

    expect(client.authConfig.token).toBe('vca_bound');
    expect(readAuthConfigFile({ dpopLogin: true }).token).toBe('vca_saved');
    expect(readAuthConfigFile({}).token).toBe('vca_other');
    expect(revoked()).toEqual([]);
  });

  it('fails the login when the mark cannot be saved, and keeps no login that no run reads', async () => {
    const normal = {
      token: 'vca_normal',
      refreshToken: 'vcr_normal',
      userId: 'user_1',
    };
    persistAuthConfig(normal, {});
    vi.mocked(client.persistAuthConfig).mockRestore();
    client.authConfig = { ...normal };
    mockOfferedLogin(bound);
    const tokens = await performDeviceCodeFlow(client, accept);
    assert(tokens);
    vi.mocked(writeGlobalConfigFile).mockImplementationOnce(() => {
      throw new Error('no space left on device');
    });

    await expect(saveDeviceCodeTokens(client, tokens)).rejects.toThrow(
      /Not able to create .*no space left on device/
    );

    expect(client.config.dpopLogin).toBeUndefined();
    expect(existsSync(getDpopAuthConfigFilePath())).toBe(false);
    expect(readAuthConfigFile({}).token).toBe('vca_normal');
    expect(
      callsTo(discovery.revocation_endpoint).map(([, init]) =>
        String(init?.body)
      )
    ).toEqual([expect.stringContaining('vcr_bound')]);
  });

  it('fails the login and keeps the login in auth.json when the DPoP login cannot be saved', async () => {
    const normal = {
      token: 'vca_normal',
      refreshToken: 'vcr_normal',
      userId: 'user_1',
    };
    persistAuthConfig(normal, {});
    vi.mocked(client.persistAuthConfig).mockRestore();
    client.authConfig = { ...normal };
    mockOfferedLogin(bound);
    const tokens = await performDeviceCodeFlow(client, accept);
    assert(tokens);
    vi.mocked(persistDpopCliAuthConfig).mockImplementation(() => {
      throw new Error('no space left on device');
    });

    try {
      await expect(saveDeviceCodeTokens(client, tokens)).rejects.toThrow(
        /Not able to create .*no space left on device/
      );
    } finally {
      vi.mocked(persistDpopCliAuthConfig).mockReset();
    }

    expect(client.config.dpopLogin).toBeUndefined();
    expect(readAuthConfigFile({}).token).toBe('vca_normal');
    expect(revoked()).toEqual([]);
  });

  it('is used without `__VERCEL_FF_DPOP` only on a machine with the mark', () => {
    persistAuthConfig({ token: 'vca_normal', refreshToken: 'vcr_normal' }, {});
    persistAuthConfig(
      { token: 'vca_dpop', refreshToken: 'vcr_dpop', dpop: { key } },
      {}
    );

    expect(readAuthConfigFile({ dpopLogin: true }).token).toBe('vca_dpop');
    expect(readAuthConfigFile({}).token).toBe('vca_normal');

    vi.stubEnv('__VERCEL_FF_DPOP', '0');
    expect(readAuthConfigFile({ dpopLogin: true }).token).toBe('vca_normal');
  });

  it('is replaced by a later normal login, which removes the mark and logs out the kept login', async () => {
    persistAuthConfig({ token: 'vca_normal', refreshToken: 'vcr_normal' }, {});
    persistAuthConfig(
      { token: 'vca_dpop', refreshToken: 'vcr_dpop', dpop: { key } },
      {}
    );
    vi.mocked(client.persistAuthConfig).mockRestore();
    client.config = { dpopLogin: true };
    client.authConfig = {
      token: 'vca_dpop',
      refreshToken: 'vcr_dpop',
      dpop: { key },
    };
    fetch.mockImplementation(async input =>
      urlOf(input).endsWith('.well-known/openid-configuration')
        ? json(discovery)
        : json({ user: { id: 'user_1', username: 'someone' }, teams: [] })
    );

    await saveDeviceCodeTokens(client, {
      access_token: 'vca_new',
      expires_in: 3600,
      refresh_token: 'vcr_new',
    });

    expect(existsSync(getDpopAuthConfigFilePath())).toBe(false);
    expect(client.config.dpopLogin).toBeUndefined();
    expect(readAuthConfigFile(client.config).token).toBe('vca_new');
    expect(
      callsTo(discovery.revocation_endpoint).map(([, init]) =>
        String(init?.body)
      )
    ).toEqual([
      expect.stringContaining('vcr_normal'),
      expect.stringContaining('vcr_dpop'),
    ]);
  });

  it.each([
    {
      step: 'the normal login cannot be saved',
      store: persistCliAuthConfig,
      // A logout clears auth.json with an empty login, which still works.
      fails: (login: { token?: string }) => login.token === 'vca_new',
    },
    {
      step: 'the DPoP login cannot be removed after that',
      store: persistDpopCliAuthConfig,
      fails: (login: { token?: string }) => !login.token,
    },
  ])('keeps both saved logins when a normal login replaces it and $step', async ({
    store,
    fails,
  }) => {
    persistAuthConfig(
      { token: 'vca_normal', refreshToken: 'vcr_normal', userId: 'user_1' },
      {}
    );
    const dpopLogin = {
      token: 'vca_dpop',
      refreshToken: 'vcr_dpop',
      dpop: { key },
    };
    persistAuthConfig(dpopLogin, {});
    vi.mocked(client.persistAuthConfig).mockRestore();
    client.config = { dpopLogin: true };
    client.authConfig = { ...dpopLogin };
    fetch.mockImplementation(async input =>
      urlOf(input).endsWith('.well-known/openid-configuration')
        ? json(discovery)
        : json({ user: { id: 'user_1', username: 'someone' }, teams: [] })
    );
    const save = vi.mocked(store).getMockImplementation();
    assert(save);
    vi.mocked(store).mockImplementation((dir, login, cfg) => {
      if (fails(login)) throw new Error('no space left on device');
      return save(dir, login, cfg);
    });

    try {
      await expect(
        saveDeviceCodeTokens(client, {
          access_token: 'vca_new',
          expires_in: 3600,
          refresh_token: 'vcr_new',
        })
      ).rejects.toThrow(/Not able to create .*no space left on device/);
    } finally {
      vi.mocked(store).mockReset();
    }

    expect(readAuthConfigFile({}).token).toBe('vca_normal');
    expect(readAuthConfigFile({ dpopLogin: true }).token).toBe('vca_dpop');
    expect(client.config.dpopLogin).toBe(true);
    expect(revoked()).toEqual([]);
  });

  it('is logged out together with the login in auth.json', async () => {
    persistAuthConfig({ token: 'vca_normal', refreshToken: 'vcr_normal' }, {});
    persistAuthConfig(
      { token: 'vca_dpop', refreshToken: 'vcr_dpop', dpop: { key } },
      {}
    );
    vi.mocked(client.persistAuthConfig).mockRestore();
    client.config = { dpopLogin: true };
    client.authConfig = {
      token: 'vca_dpop',
      refreshToken: 'vcr_dpop',
      dpop: { key },
    };
    fetch.mockImplementation(async input =>
      urlOf(input).endsWith('.well-known/openid-configuration')
        ? json(discovery)
        : json({})
    );

    expect(await legacyAwareLogout(client)).toBe(0);

    expect(existsSync(getDpopAuthConfigFilePath())).toBe(false);
    expect(existsSync(getAuthConfigFilePath())).toBe(false);
    expect(client.config.dpopLogin).toBeUndefined();
    const revoked = callsTo(discovery.revocation_endpoint).map(([, init]) =>
      String(init?.body)
    );
    expect(revoked).toEqual([
      expect.stringContaining('vca_dpop'),
      expect.stringContaining('vcr_normal'),
    ]);
  });

  it('leaves no login in auth.json when its revocation fails at logout', async () => {
    persistAuthConfig({ token: 'vca_normal', refreshToken: 'vcr_normal' }, {});
    const dpopLogin = {
      token: 'vca_dpop',
      refreshToken: 'vcr_dpop',
      dpop: { key },
    };
    persistAuthConfig(dpopLogin, {});
    vi.mocked(client.persistAuthConfig).mockRestore();
    client.config = { dpopLogin: true };
    client.authConfig = { ...dpopLogin };
    fetch.mockImplementation(async (input, init) => {
      if (urlOf(input).endsWith('.well-known/openid-configuration')) {
        return json(discovery);
      }
      return String(init?.body).includes('vcr_normal')
        ? json({ error: 'server_error' }, 500)
        : json({});
    });

    expect(await legacyAwareLogout(client)).toBe(1);

    expect(existsSync(getDpopAuthConfigFilePath())).toBe(false);
    expect(existsSync(getAuthConfigFilePath())).toBe(false);
    expect(client.config.dpopLogin).toBeUndefined();
  });

  it('loses its mark at a logout with `__VERCEL_FF_DPOP=1`', async () => {
    const dpopLogin = {
      token: 'vca_dpop',
      refreshToken: 'vcr_dpop',
      dpop: { key },
    };
    persistAuthConfig(dpopLogin, {});
    writeToConfigFile({});
    setDpopLoginMark({}, true);
    vi.mocked(client.persistAuthConfig).mockRestore();
    vi.stubEnv('__VERCEL_FF_DPOP', '1');
    client.config = { dpopLogin: true };
    client.authConfig = { ...dpopLogin };
    fetch.mockImplementation(async input =>
      urlOf(input).endsWith('.well-known/openid-configuration')
        ? json(discovery)
        : json({})
    );

    expect(await legacyAwareLogout(client)).toBe(0);

    expect(existsSync(getDpopAuthConfigFilePath())).toBe(false);
    expect(client.config.dpopLogin).toBeUndefined();
    expect(readConfigFile().dpopLogin).toBeUndefined();
  });

  it('falls back to the login in auth.json when the server refuses it', async () => {
    persistAuthConfig(
      {
        token: 'vca_normal',
        refreshToken: 'vcr_normal',
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
      },
      {}
    );
    const refused = {
      token: 'vca_old',
      expiresAt: 0,
      refreshToken: 'vcr_old',
      dpop: { key },
    };
    persistAuthConfig(refused, {});
    vi.mocked(client.persistAuthConfig).mockRestore();
    client.nonInteractive = true;
    client.config = { dpopLogin: true };
    client.authConfig = { ...refused };
    fetch.mockImplementation(async input => {
      const url = urlOf(input);
      if (url.endsWith('.well-known/openid-configuration')) {
        return json(discovery);
      }
      if (url === discovery.token_endpoint) {
        return json(
          { error: 'invalid_grant', error_description: 'Expired' },
          400
        );
      }
      return json({ error: { code: 'forbidden', message: 'No' } }, 403);
    });

    await whoami(client).catch(() => undefined);

    expect(existsSync(getDpopAuthConfigFilePath())).toBe(false);
    expect(client.config.dpopLogin).toBeUndefined();
    expect(readAuthConfigFile(client.config).token).toBe('vca_normal');
    expect(client.getFullOutput()).not.toContain('DPoP');
  });

  it('keeps its mark when a run with an older copy of the config saves the config', () => {
    writeToConfigFile({});
    setDpopLoginMark({}, true);

    writeToConfigFile({ currentTeam: 'team_1' });
    expect(readConfigFile()).toMatchObject({
      currentTeam: 'team_1',
      dpopLogin: true,
    });

    setDpopLoginMark({}, false);
    writeToConfigFile({ currentTeam: 'team_1', dpopLogin: true });
    expect(readConfigFile().dpopLogin).toBeUndefined();
  });

  it('gets no mark back from an older copy when the config file cannot be read', () => {
    writeFileSync(getConfigFilePath(), '{ not json');

    writeToConfigFile({ currentTeam: 'team_1', dpopLogin: true });

    expect(readConfigFile()).toEqual({ currentTeam: 'team_1' });
  });
});

describe('a DPoP login made with `__VERCEL_FF_DPOP=1`', () => {
  afterEach(() => {
    clearLegacyAuthConfig();
    vi.stubEnv('__VERCEL_FF_DPOP', '1');
    persistAuthConfig({}, {});
    vi.unstubAllEnvs();
  });

  it('is not used without the variable, and a normal login leaves it in place', () => {
    persistAuthConfig({ token: 'vca_normal', refreshToken: 'vcr_normal' }, {});
    persistAuthConfig(
      {
        token: 'vca_dpop',
        refreshToken: 'vcr_dpop',
        dpop: { key: createDpopKey() },
      },
      {}
    );

    expect(readAuthConfigFile({}).token).toBe('vca_normal');

    persistAuthConfig({ token: 'vca_new', refreshToken: 'vcr_new' }, {});

    expect(existsSync(getDpopAuthConfigFilePath())).toBe(true);
    expect(readAuthConfigFile({}).token).toBe('vca_new');
  });
});

describe('DPoP nonces', () => {
  let key: DpopPrivateKey;

  beforeEach(() => {
    key = createDpopKey();
  });

  /** The proofs each request to `url` carried, in order. */
  function proofsTo(url: (u: string) => boolean) {
    return fetch.mock.calls
      .filter(([input]) => url(urlOf(input)))
      .map(([, init]) => readProof(headersOf(init).get('dpop')).payload);
  }

  it("puts a server's latest nonce in proofs for that server only", () => {
    rememberDpopResponse(
      'https://api.vercel.com/v2/user',
      new Headers({ 'dpop-nonce': 'n1' })
    );
    rememberDpopResponse(
      'https://api.vercel.com/v9/projects',
      new Headers({ 'dpop-nonce': 'n2' })
    );

    const api = readProof(
      createDpopProof(key, {
        method: 'GET',
        url: 'https://api.vercel.com/v2/teams',
      })
    );
    const other = readProof(
      createDpopProof(key, { method: 'POST', url: 'https://vercel.com/token' })
    );

    expect(api.signatureValid).toBe(true);
    expect(api.payload.nonce).toBe('n2');
    expect(other.payload.nonce).toBeUndefined();
  });

  it('sends a request once more with the nonce the server asks for', async () => {
    client.authConfig = { token: 'vca_token', dpop: { key } };
    fetch.mockImplementation(async (_input, init) =>
      readProof(headersOf(init).get('dpop')).payload.nonce === 'n1'
        ? json({ user: { id: 'user_1', username: 'dpop-user' } })
        : nonceChallenge('n1')
    );

    await client.fetch('/v2/user');

    const proofs = proofsTo(url => new URL(url).pathname === '/v2/user');
    expect(proofs.map(proof => proof.nonce)).toEqual([undefined, 'n1']);
    expect(proofs[0].jti).not.toBe(proofs[1].jti);
  });

  it('sends it once more at most', async () => {
    client.authConfig = { token: 'vca_token', dpop: { key } };
    let nonces = 0;
    fetch.mockImplementation(async () => nonceChallenge(`n${++nonces}`));

    await client.fetch('/v2/user').catch(() => undefined);

    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('keeps a nonce from any response for the next request', async () => {
    client.authConfig = { token: 'vca_token', dpop: { key } };
    fetch.mockImplementation(async () => {
      const response = json({ user: { id: 'user_1' } });
      response.headers.set('dpop-nonce', 'n1');
      return response;
    });

    await client.fetch('/v2/user');
    await client.fetch('/v2/user');

    const proofs = proofsTo(url => new URL(url).pathname === '/v2/user');
    expect(proofs.map(proof => proof.nonce)).toEqual([undefined, 'n1']);
  });

  it('refreshes with the nonce the token endpoint asks for', async () => {
    client.authConfig = {
      token: 'vca_old',
      expiresAt: 0,
      refreshToken: 'vcr_old',
      dpop: { key },
    };
    fetch.mockImplementation(async (input, init) => {
      const url = urlOf(input);
      if (url.endsWith('.well-known/openid-configuration')) {
        return json(discovery);
      }
      if (url === discovery.token_endpoint) {
        if (readProof(headersOf(init).get('dpop')).payload.nonce !== 'n1') {
          const response = json(
            { error: 'use_dpop_nonce', error_description: 'Use the nonce' },
            400
          );
          response.headers.set('dpop-nonce', 'n1');
          return response;
        }
        return json({
          access_token: 'vca_new',
          token_type: 'DPoP',
          expires_in: 3600,
          refresh_token: 'vcr_new',
        });
      }
      return json({ user: { id: 'user_1', username: 'dpop-user' } });
    });

    await client.fetch('/v2/user');

    const proofs = proofsTo(url => url === discovery.token_endpoint);
    expect(proofs.map(proof => proof.nonce)).toEqual([undefined, 'n1']);
    expect(client.authConfig).toMatchObject({
      token: 'vca_new',
      refreshToken: 'vcr_new',
    });
  });

  it('sends the legacy `Now` client request once more too', async () => {
    client.authConfig = { token: 'vca_token', dpop: { key } };
    fetch.mockImplementation(async (_input, init) =>
      readProof(headersOf(init).get('dpop')).payload.nonce === 'n1'
        ? json({})
        : nonceChallenge('n1')
    );

    const res = await new Now({ client })._fetch('/v2/user', {
      method: 'DELETE',
    });

    expect(res.status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('never resends with a normal login', async () => {
    client.authConfig = { token: 'vca_token' };
    fetch.mockImplementation(async () => nonceChallenge('n1'));

    await client.fetch('/v2/user').catch(() => undefined);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(headersOf(fetch.mock.calls[0][1]).get('dpop')).toBeNull();
  });
});

describe('an unanswered DPoP challenge', () => {
  let key: DpopPrivateKey;

  beforeEach(() => {
    key = createDpopKey();
  });

  function challenge(value: string): Response {
    const response = json({ error: { code: 'unauthorized' } }, 401);
    response.headers.set('www-authenticate', value);
    return response;
  }

  it('is not kept when the next proof answers it', async () => {
    client.authConfig = { token: 'vca_token', dpop: { key } };
    fetch.mockImplementation(async (_input, init) =>
      readProof(headersOf(init).get('dpop')).payload.nonce === 'n1'
        ? json({ user: { id: 'user_1' } })
        : nonceChallenge('n1')
    );

    await client.fetch('/v2/user');

    expect(getUnansweredDpopChallenge()).toBeUndefined();
  });

  it('is kept when the server sends it again after the new proof', async () => {
    client.authConfig = { token: 'vca_token', dpop: { key } };
    let nonces = 0;
    fetch.mockImplementation(async () => nonceChallenge(`n${++nonces}`));

    await client.fetch('/v2/user').catch(() => undefined);

    expect(getUnansweredDpopChallenge()).toBe('use_dpop_nonce');
  });

  it('is kept when a new proof cannot answer it', async () => {
    client.authConfig = { token: 'vca_token', dpop: { key } };
    fetch.mockImplementation(async () =>
      challenge('DPoP error="invalid_token", algs="ES256 EdDSA"')
    );

    await client.fetch('/v2/user').catch(() => undefined);

    expect(getUnansweredDpopChallenge()).toBe('invalid_token');
  });

  it('is kept when the server refuses a bound token sent as `Bearer`', async () => {
    client.authConfig = { token: 'vca_token', tokenSource: 'env' };
    fetch.mockImplementation(async () =>
      challenge('DPoP error="invalid_token", algs="ES256 EdDSA"')
    );

    await client.fetch('/v2/user').catch(() => undefined);

    expect(getUnansweredDpopChallenge()).toBe('invalid_token');
  });

  it('keeps only a known error of a DPoP challenge on a 401', () => {
    rememberUnansweredDpopChallenge(challenge('Bearer error="invalid_token"'));
    expect(getUnansweredDpopChallenge()).toBeUndefined();

    const stepUp = challenge(
      'DPoP error="insufficient_user_authentication", acr_values="mfa"'
    );
    rememberUnansweredDpopChallenge({ status: 403, headers: stepUp.headers });
    expect(getUnansweredDpopChallenge()).toBeUndefined();

    rememberUnansweredDpopChallenge(challenge('DPoP error="a new error"'));
    expect(getUnansweredDpopChallenge()).toBe('other');
  });
});

describe('a wrong clock', () => {
  // The server's clock is 10 minutes ahead of this device's, and it accepts
  // a proof's `iat` within 120 seconds of its time, like the API.
  const SKEW_MS = 10 * 60 * 1000;
  let key: DpopPrivateKey;

  beforeEach(() => {
    key = createDpopKey();
  });

  function serverDate(): string {
    return new Date(Date.now() + SKEW_MS).toUTCString();
  }

  function iatIsValid(init: { headers?: unknown } | undefined): boolean {
    const { iat } = readProof(headersOf(init).get('dpop')).payload;
    return Math.abs(iat * 1000 - (Date.now() + SKEW_MS)) <= 120_000;
  }

  /** The token endpoint's response to a proof, with the server's `Date`. */
  function tokenResponse(init: { headers?: unknown } | undefined): Response {
    const response = iatIsValid(init)
      ? json({
          access_token: 'vca_new',
          token_type: 'DPoP',
          expires_in: 3600,
          refresh_token: 'vcr_new',
        })
      : json(
          {
            error: 'invalid_dpop_proof',
            error_description: 'Invalid DPoP proof: iat_out_of_window.',
          },
          400
        );
    response.headers.set('date', serverDate());
    return response;
  }

  /** An API response to a proof, with the server's `Date`. */
  function apiResponse(init: { headers?: unknown } | undefined): Response {
    const response = iatIsValid(init)
      ? json({ user: { id: 'user_1', username: 'dpop-user' } })
      : json(
          { error: { code: 'unauthorized', message: 'Not authorized' } },
          401
        );
    if (!iatIsValid(init)) {
      response.headers.set(
        'www-authenticate',
        'DPoP error="invalid_dpop_proof", algs="ES256 EdDSA"'
      );
    }
    response.headers.set('date', serverDate());
    return response;
  }

  function tokenEndpointCalls() {
    return fetch.mock.calls.filter(
      ([input]) => urlOf(input) === discovery.token_endpoint
    );
  }

  it("refreshes with a proof on the server's time", async () => {
    client.authConfig = {
      token: 'vca_old',
      expiresAt: 0,
      refreshToken: 'vcr_old',
      dpop: { key },
    };
    fetch.mockImplementation(async (input, init) => {
      const url = urlOf(input);
      if (url.endsWith('.well-known/openid-configuration')) {
        return json(discovery);
      }
      if (url === discovery.token_endpoint) {
        return tokenResponse(init);
      }
      return apiResponse(init);
    });

    await client.fetch('/v2/user');

    const refreshes = tokenEndpointCalls();
    expect(refreshes.map(([, init]) => iatIsValid(init))).toEqual([
      false,
      true,
    ]);
    // Later requests use the server's time from the start.
    const user = fetch.mock.calls.filter(
      ([input]) => new URL(urlOf(input)).pathname === '/v2/user'
    );
    expect(user.map(([, init]) => iatIsValid(init))).toEqual([true]);
    expect(client.authConfig).toMatchObject({
      token: 'vca_new',
      refreshToken: 'vcr_new',
      dpop: { key },
    });
  });

  it("logs in with a proof on the server's time", async () => {
    vi.stubEnv('__VERCEL_FF_DPOP', '1');
    client.authConfig = {};
    fetch.mockImplementation(async (input, init) => {
      const url = urlOf(input);
      if (url.endsWith('.well-known/openid-configuration')) {
        return json(discovery);
      }
      if (url === discovery.device_authorization_endpoint) {
        return json({
          device_code: randomUUID(),
          user_code: 'ABCD-EFGH',
          verification_uri: 'https://vercel.com/device',
          verification_uri_complete: 'https://vercel.com/device?code=ABCD',
          expires_in: 30,
          interval: 0.005,
        });
      }
      if (url === discovery.token_endpoint) {
        return tokenResponse(init);
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const tokens = await performDeviceCodeFlow(client);

    expect(tokenEndpointCalls().map(([, init]) => iatIsValid(init))).toEqual([
      false,
      true,
    ]);
    expect(tokens).toMatchObject({ access_token: 'vca_new' });
  });

  it("sends an API request once more on the server's time", async () => {
    client.authConfig = { token: 'vca_token', dpop: { key } };
    fetch.mockImplementation(async (_input, init) => apiResponse(init));

    await client.fetch('/v2/user');

    expect(fetch.mock.calls.map(([, init]) => iatIsValid(init))).toEqual([
      false,
      true,
    ]);
  });

  it("sends requests made at the same time once more each, on the server's time", async () => {
    client.authConfig = { token: 'vca_token', dpop: { key } };
    // Hold the first responses until all three requests are out, so they all
    // carry this device's time, then deliver them one at a time, as a server
    // would: later ones arrive after the first has corrected the clock.
    const held: (() => void)[] = [];
    fetch.mockImplementation(async (_input, init) => {
      const response = apiResponse(init);
      if (!iatIsValid(init)) {
        await new Promise<void>(resolve => {
          held.push(resolve);
          if (held.length === 3) {
            void (async () => {
              for (const release of held) {
                release();
                await new Promise(next => setTimeout(next, 10));
              }
            })();
          }
        });
      }
      return response;
    });

    await Promise.all([
      client.fetch('/v2/user'),
      client.fetch('/v2/user'),
      client.fetch('/v2/user'),
    ]);

    expect(fetch.mock.calls.map(([, init]) => iatIsValid(init))).toEqual([
      false,
      false,
      false,
      true,
      true,
      true,
    ]);
  });

  it("doesn't resend a proof already on the server's time", async () => {
    client.authConfig = { token: 'vca_token', dpop: { key } };
    rememberDpopResponse(
      'https://api.vercel.com/v2/user',
      new Headers({ date: serverDate() })
    );
    fetch.mockImplementation(async () => {
      const response = json(
        { error: { code: 'unauthorized', message: 'Not authorized' } },
        401
      );
      response.headers.set(
        'www-authenticate',
        'DPoP error="invalid_dpop_proof"'
      );
      response.headers.set('date', serverDate());
      return response;
    });

    await client.fetch('/v2/user').catch(() => undefined);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(iatIsValid(fetch.mock.calls[0][1])).toBe(true);
  });

  it("doesn't resend a rejected proof when the clock is right", async () => {
    client.authConfig = { token: 'vca_token', dpop: { key } };
    fetch.mockImplementation(async () => {
      const response = json(
        { error: { code: 'unauthorized', message: 'Not authorized' } },
        401
      );
      response.headers.set(
        'www-authenticate',
        'DPoP error="invalid_dpop_proof"'
      );
      response.headers.set('date', new Date().toUTCString());
      return response;
    });

    await client.fetch('/v2/user').catch(() => undefined);

    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('keeps the login and says the clock is off when the proof is still rejected', async () => {
    const authConfig = {
      token: 'vca_old',
      expiresAt: 0,
      refreshToken: 'vcr_old',
      dpop: { key },
    };
    client.authConfig = { ...authConfig };
    fetch.mockImplementation(async input => {
      const url = urlOf(input);
      if (url.endsWith('.well-known/openid-configuration')) {
        return json(discovery);
      }
      const response = json({ error: 'invalid_dpop_proof' }, 400);
      response.headers.set('date', serverDate());
      return response;
    });

    await expect(client.fetch('/v2/user')).rejects.toThrow(
      "Couldn't refresh your DPoP login: this device's clock is off by about 10 minutes. Your login was kept. Set the correct time and try again."
    );
    expect(tokenEndpointCalls()).toHaveLength(2);
    expect(client.authConfig).toEqual(authConfig);
  });
});
