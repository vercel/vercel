import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import { randomUUID } from 'node:crypto';
import _fetch from '../../../../src/util/fetch';
import { Request, Response } from '../../../../src/util/fetch-primitives';
import { getAuthConfigFilePath } from '../../../../src/util/config/files';

import whoami from '../../../../src/commands/whoami';
import { Chance } from 'chance';
import { performDeviceCodeFlow } from '../../../../src/commands/login/future';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';

const fetch = vi.mocked(_fetch);
vi.mock('../../../../src/util/fetch', async () => ({
  ...(await vi.importActual('../../../../src/util/fetch')),
  default: vi.fn(),
}));
vi.mock('../../../../src/commands/login/future', () => ({
  performDeviceCodeFlow: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(performDeviceCodeFlow).mockReset();
  client.cwd = setupTmpDir();
  delete client.config.currentTeam;
  client.nonInteractive = false;
  // These tests exercise in-memory session changes, not the developer's
  // saved credentials or global config.
  vi.spyOn(client, 'persistAuthConfig').mockImplementation(() => {});
  vi.spyOn(client, 'writeToConfigFile').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(getAuthConfigFilePath(), { force: true });
});

describe('OAuth Token Refresh', () => {
  it('should refresh the token when it is expired', async () => {
    const refreshToken = randomUUID();
    const accessToken = randomUUID();
    client.authConfig = {
      token: accessToken,
      expiresAt: 0,
      refreshToken,
    };

    const name = Chance().name();

    const newAccessToken = randomUUID();
    const newRefreshToken = randomUUID();

    const discovery = {
      issuer: 'https://vercel.com/',
      device_authorization_endpoint: 'https://device/',
      token_endpoint: 'https://token/',
      revocation_endpoint: 'https://revoke/',
      jwks_uri: 'https://jwks/',
      introspection_endpoint: 'https://introspection/',
    };
    fetch.mockImplementation(init => {
      const url = init instanceof Request ? init.url : init.toString();

      // Mock the discovery document
      if (url.endsWith('.well-known/openid-configuration')) {
        return json(discovery);
      }

      // Mock the token endpoint
      if (url === discovery.token_endpoint) {
        return json({
          access_token: newAccessToken,
          token_type: 'Bearer',
          expires_in: 3600,
          refresh_token: newRefreshToken,
        });
      }

      // Mock the user endpoint, which gets called during client initialization
      if (url.endsWith('/v2/user')) {
        return json({
          user: { id: randomUUID(), email: Chance().email(), username: name },
        });
      }

      throw new Error(`Unexpected URL: ${url}`);
    });

    const exitCode = await whoami(client);
    expect(exitCode).toBe(0);

    expect(client.stderr).toOutput(name);
    expect(client.authConfig.token).toBe(newAccessToken);
    expect(client.authConfig.refreshToken).toBe(newRefreshToken);
  });

  it('should empty the token config if the refresh token is missing', async () => {
    client.authConfig = {
      token: randomUUID(),
      expiresAt: 0,
    };

    const name = Chance().name();

    const exitCode = await whoami(client);
    expect(exitCode).toBe(0);

    fetch.mockImplementation(init => {
      const url = init instanceof Request ? init.url : init.toString();

      // Mock the user endpoint, which gets called during client initialization
      if (url.endsWith('/v2/user')) {
        return json({
          user: { id: randomUUID(), email: Chance().email(), username: name },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    expect(client.stderr).toOutput(name);
    expect(client.authConfig.token).toBeUndefined();
    expect(client.authConfig.expiresAt).toBeUndefined();
    expect(client.authConfig.refreshToken).toBeUndefined();
  });

  it('should start a clean device login when a stored refresh token is invalid', async () => {
    client.authConfig = {
      token: 'vca_expired',
      expiresAt: 0,
      refreshToken: 'vcr_stale',
    };
    vi.mocked(performDeviceCodeFlow).mockResolvedValueOnce({
      access_token: 'vca_recovered',
      expires_in: 3600,
      refresh_token: 'vcr_recovered',
    });

    const discovery = {
      issuer: 'https://vercel.com/',
      device_authorization_endpoint: 'https://device/',
      token_endpoint: 'https://token/',
      revocation_endpoint: 'https://revoke/',
      jwks_uri: 'https://jwks/',
      introspection_endpoint: 'https://introspection/',
    };
    fetch.mockImplementation(init => {
      const url = init instanceof Request ? init.url : init.toString();

      if (url.endsWith('.well-known/openid-configuration')) {
        return json(discovery);
      }
      if (url === discovery.token_endpoint) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: 'invalid_grant',
              error_description: 'Refresh token is invalid.',
            }),
            {
              status: 400,
              headers: { 'Content-Type': 'application/json' },
            }
          )
        );
      }
      if (url.endsWith('/v2/user')) {
        return json({
          user: {
            id: randomUUID(),
            email: Chance().email(),
            username: 'recovered-user',
          },
        });
      }

      throw new Error(`Unexpected URL: ${url}`);
    });

    await expect(whoami(client)).resolves.toBe(0);

    await expect(client.stderr).toOutput(
      "Couldn't refresh the saved login. Starting a new login."
    );
    await expect(client.stderr).toOutput('recovered-user');
    expect(performDeviceCodeFlow).toHaveBeenCalledWith(client);
    expect(client.authConfig).toMatchObject({
      token: 'vca_recovered',
      refreshToken: 'vcr_recovered',
    });
  });

  it.each([
    [
      'non-interactive mode',
      () => {
        client.nonInteractive = true;
      },
    ],
    [
      'a non-TTY session',
      () => {
        client.stdin.isTTY = false;
      },
    ],
  ])('should not start a clean device login in %s', async (_name, setup) => {
    client.authConfig = {
      token: 'vca_expired',
      expiresAt: 0,
      refreshToken: 'vcr_stale',
    };
    setup();

    const discovery = {
      issuer: 'https://vercel.com/',
      device_authorization_endpoint: 'https://device/',
      token_endpoint: 'https://token/',
      revocation_endpoint: 'https://revoke/',
      jwks_uri: 'https://jwks/',
      introspection_endpoint: 'https://introspection/',
    };
    fetch.mockImplementation(init => {
      const url = init instanceof Request ? init.url : init.toString();

      if (url.endsWith('.well-known/openid-configuration')) {
        return json(discovery);
      }
      if (url === discovery.token_endpoint) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: 'invalid_grant',
              error_description: 'Refresh token is invalid.',
            }),
            {
              status: 400,
              headers: { 'Content-Type': 'application/json' },
            }
          )
        );
      }
      if (url.endsWith('/v2/user')) {
        return json({
          user: {
            id: randomUUID(),
            email: Chance().email(),
            username: 'unauthenticated-user',
          },
        });
      }

      throw new Error(`Unexpected URL: ${url}`);
    });

    await expect(whoami(client)).resolves.toBe(0);

    await expect(client.stderr).toOutput('unauthenticated-user');
    expect(performDeviceCodeFlow).not.toHaveBeenCalled();
    expect(client.authConfig.token).toBeUndefined();
    expect(client.authConfig.refreshToken).toBeUndefined();
  });

  it('adopts fresh credentials from disk instead of deleting auth.json when in-memory authConfig is empty', async () => {
    const authPath = getAuthConfigFilePath();
    const futureExpiry = Math.floor(Date.now() / 1000) + 3600;
    mkdirSync(dirname(authPath), { recursive: true });
    writeFileSync(
      authPath,
      JSON.stringify({
        token: 'vca_fresh_login',
        refreshToken: 'vcr_fresh_login',
        expiresAt: futureExpiry,
      })
    );

    client.authConfig = {};
    fetch.mockReset();

    await client.ensureAuthorized();

    expect(existsSync(authPath)).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
    expect(client.authConfig).toMatchObject({
      token: 'vca_fresh_login',
      refreshToken: 'vcr_fresh_login',
      expiresAt: futureExpiry,
    });
  });

  it('does not persist or delete auth.json when both memory and disk are empty', async () => {
    const authPath = getAuthConfigFilePath();
    rmSync(authPath, { force: true });
    client.authConfig = {};

    await client.ensureAuthorized();

    expect(client.persistAuthConfig).not.toHaveBeenCalled();
    expect(existsSync(authPath)).toBe(false);
  });

  it('adopts valid credentials from disk instead of refreshing a stale in-memory token', async () => {
    const authPath = getAuthConfigFilePath();
    const futureExpiry = Math.floor(Date.now() / 1000) + 3600;
    mkdirSync(dirname(authPath), { recursive: true });
    writeFileSync(
      authPath,
      JSON.stringify({
        token: 'vca_refreshed_elsewhere',
        refreshToken: 'vcr_refreshed_elsewhere',
        expiresAt: futureExpiry,
      })
    );

    client.authConfig = {
      token: 'vca_stale',
      refreshToken: 'vcr_stale',
      expiresAt: 0,
    };
    fetch.mockReset();

    await client.ensureAuthorized();

    expect(fetch).not.toHaveBeenCalled();
    expect(client.authConfig).toMatchObject({
      token: 'vca_refreshed_elsewhere',
      refreshToken: 'vcr_refreshed_elsewhere',
      expiresAt: futureExpiry,
    });
  });

  it('does not delete newer auth.json written while a failing refresh was in flight', async () => {
    const authPath = getAuthConfigFilePath();
    const futureExpiry = Math.floor(Date.now() / 1000) + 3600;
    mkdirSync(dirname(authPath), { recursive: true });
    writeFileSync(
      authPath,
      JSON.stringify({
        token: 'vca_expired',
        refreshToken: 'vcr_stale',
        expiresAt: 0,
      })
    );

    client.authConfig = {
      token: 'vca_expired',
      refreshToken: 'vcr_stale',
      expiresAt: 0,
    };
    client.nonInteractive = true;

    const discovery = {
      issuer: 'https://vercel.com/',
      device_authorization_endpoint: 'https://device/',
      token_endpoint: 'https://token/',
      revocation_endpoint: 'https://revoke/',
      jwks_uri: 'https://jwks/',
      introspection_endpoint: 'https://introspection/',
    };
    fetch.mockImplementation(init => {
      const url = init instanceof Request ? init.url : init.toString();
      if (url.endsWith('.well-known/openid-configuration')) {
        return json(discovery);
      }
      if (url === discovery.token_endpoint) {
        // Simulate `vercel login` writing a fresh login while this refresh fails.
        writeFileSync(
          authPath,
          JSON.stringify({
            token: 'vca_new_login',
            refreshToken: 'vcr_new_login',
            expiresAt: futureExpiry,
          })
        );
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: 'invalid_grant',
              error_description: 'Refresh token is invalid.',
            }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          )
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    await client.ensureAuthorized();

    expect(existsSync(authPath)).toBe(true);
    expect(JSON.parse(readFileSync(authPath, 'utf8'))).toMatchObject({
      token: 'vca_new_login',
      refreshToken: 'vcr_new_login',
    });
    expect(client.authConfig).toMatchObject({
      token: 'vca_new_login',
      refreshToken: 'vcr_new_login',
    });
  });

  it.each([
    429, 503,
  ])('keeps saved credentials intact on transient %i token endpoint errors', async status => {
    const authPath = getAuthConfigFilePath();
    mkdirSync(dirname(authPath), { recursive: true });
    writeFileSync(
      authPath,
      JSON.stringify({
        token: 'vca_expired',
        refreshToken: 'vcr_valid',
        expiresAt: 0,
      })
    );

    client.authConfig = {
      token: 'vca_expired',
      refreshToken: 'vcr_valid',
      expiresAt: 0,
    };
    client.nonInteractive = true;

    const discovery = {
      issuer: 'https://vercel.com/',
      device_authorization_endpoint: 'https://device/',
      token_endpoint: 'https://token/',
      revocation_endpoint: 'https://revoke/',
      jwks_uri: 'https://jwks/',
      introspection_endpoint: 'https://introspection/',
    };
    fetch.mockImplementation(init => {
      const url = init instanceof Request ? init.url : init.toString();
      if (url.endsWith('.well-known/openid-configuration')) {
        return json(discovery);
      }
      if (url === discovery.token_endpoint) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: 'temporarily_unavailable',
              error_description: 'Try again later.',
            }),
            { status, headers: { 'Content-Type': 'application/json' } }
          )
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    await expect(client.ensureAuthorized()).rejects.toThrow();

    expect(existsSync(authPath)).toBe(true);
    expect(client.authConfig).toMatchObject({
      token: 'vca_expired',
      refreshToken: 'vcr_valid',
    });
  });

  it('deduplicates concurrent ensureAuthorized calls within the same client', async () => {
    client.authConfig = {
      token: 'vca_expired',
      refreshToken: 'vcr_valid',
      expiresAt: 0,
    };

    const discovery = {
      issuer: 'https://vercel.com/',
      device_authorization_endpoint: 'https://device/',
      token_endpoint: 'https://token/',
      revocation_endpoint: 'https://revoke/',
      jwks_uri: 'https://jwks/',
      introspection_endpoint: 'https://introspection/',
    };
    let tokenRequests = 0;
    fetch.mockImplementation(async init => {
      const url = init instanceof Request ? init.url : init.toString();
      if (url.endsWith('.well-known/openid-configuration')) {
        return json(discovery);
      }
      if (url === discovery.token_endpoint) {
        tokenRequests++;
        await new Promise(resolve => setTimeout(resolve, 25));
        return json({
          access_token: 'vca_refreshed_once',
          token_type: 'Bearer',
          expires_in: 3600,
          refresh_token: 'vcr_refreshed_once',
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    await Promise.all([client.ensureAuthorized(), client.ensureAuthorized()]);

    expect(tokenRequests).toBe(1);
    expect(client.authConfig).toMatchObject({
      token: 'vca_refreshed_once',
      refreshToken: 'vcr_refreshed_once',
    });
  });
});

function json(data: unknown) {
  return Promise.resolve(
    new Response(JSON.stringify(data), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  );
}
