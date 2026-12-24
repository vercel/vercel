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
import {
  formatLegacyLogoutCommand,
  offerToRevokeLegacyAuth,
} from '../../../../src/util/login/revoke-legacy-auth';
import * as files from '../../../../src/util/config/files';
import _fetch, { type Response } from '../../../../src/util/fetch';
import { Headers } from '../../../../src/util/fetch-primitives';
import * as oauth from '../../../../src/util/oauth';
import { client } from '../../../mocks/client';

const ciInfoMock = vi.hoisted(() => ({ isCI: false }));
vi.mock('ci-info', () => ({ default: ciInfoMock }));

const fetch = vi.mocked(_fetch);
vi.mock('../../../../src/util/fetch', async () => ({
  ...(await vi.importActual('../../../../src/util/fetch')),
  default: vi.fn(),
}));

const REVOCATION_ENDPOINT = 'https://vercel.com/login/oauth/token/revoke';
const DPOP_HARDWARE_KEY = {
  kty: 'EC',
  crv: 'P-256',
  x: 'x1',
  y: 'y1',
  secureEnclave: 'se1',
  sealed: 'sealed1',
} as const;

function mockResponse(data: unknown, status = 200): Response {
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
    mockResponse({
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
  ciInfoMock.isCI = false;
  vi.stubEnv('__VERCEL_FF_DPOP', '1');
  client.reset();
  client.isAgent = false;
  client.nonInteractive = false;
  client.stdin.isTTY = true;
  client.stderr.isTTY = true;
  rmSync(files.getAuthConfigFilePath(), { force: true });
  rmSync(files.getDpopAuthConfigFilePath(), { force: true });
  files.persistAuthConfig(
    {
      token: 'vca_dpop_active',
      refreshToken: 'vcr_dpop_active',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      dpop: { key: DPOP_HARDWARE_KEY },
    },
    {}
  );
  client.authConfig = {
    token: 'vca_dpop_active',
    refreshToken: 'vcr_dpop_active',
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
    dpop: { key: DPOP_HARDWARE_KEY },
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(files.getAuthConfigFilePath(), { force: true });
  rmSync(files.getDpopAuthConfigFilePath(), { force: true });
});

describe('formatLegacyLogoutCommand', () => {
  it('formats POSIX and Windows PowerShell commands and preserves --global-config', () => {
    client.setArgv('login');
    expect(formatLegacyLogoutCommand(client, 'darwin')).toBe(
      '__VERCEL_FF_DPOP=0 vercel logout'
    );
    expect(formatLegacyLogoutCommand(client, 'win32')).toBe(
      "$env:__VERCEL_FF_DPOP='0'; vercel logout"
    );

    client.setArgv('login', '--global-config', '/tmp/custom config');
    expect(formatLegacyLogoutCommand(client, 'linux')).toBe(
      "__VERCEL_FF_DPOP=0 vercel logout --global-config '/tmp/custom config'"
    );

    client.setArgv('login', '--global-config', 'C:\\Users\\My Name\\cfg');
    expect(formatLegacyLogoutCommand(client, 'win32')).toBe(
      '$env:__VERCEL_FF_DPOP=\'0\'; vercel logout --global-config "C:\\Users\\My Name\\cfg"'
    );
  });
});

describe('offerToRevokeLegacyAuth', () => {
  it('does nothing when no legacy auth.json login exists', async () => {
    const confirmSpy = vi.spyOn(client.input, 'confirm');

    await offerToRevokeLegacyAuth(client);

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it('names the user, lists what breaks, and keeps auth.json when the user declines (default No)', async () => {
    writeAuthConfig(getGlobalPathConfig(), {
      token: 'vca_legacy',
      refreshToken: 'vcr_legacy',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      cachedUser: { id: 'user_1', username: 'alice' },
    });
    const confirmSpy = vi
      .spyOn(client.input, 'confirm')
      .mockResolvedValue(false);

    await offerToRevokeLegacyAuth(client);

    expect(confirmSpy).toHaveBeenCalledWith(
      'Revoke the login in auth.json?',
      false
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(
      JSON.parse(readFileSync(files.getAuthConfigFilePath(), 'utf8')).token
    ).toBe('vca_legacy');
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      "The login for alice in auth.json isn't tied to this device."
    );
    expect(stderr).toContain('older Vercel CLIs');
    expect(stderr).toContain('vercel commands without the DPoP flag');
    expect(stderr).toContain(
      'tools that read auth.json (sandbox, @vercel/oidc)'
    );
    expect(stderr).toContain(formatLegacyLogoutCommand(client));
  });

  it('sends the refresh token first, removes auth.json, and reports revoke and remove separately', async () => {
    writeAuthConfig(getGlobalPathConfig(), {
      token: 'vca_legacy_oauth',
      refreshToken: 'vcr_legacy_oauth',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    });
    vi.spyOn(client.input, 'confirm').mockResolvedValue(true);
    fetch.mockResolvedValueOnce(mockResponse({}));

    await offerToRevokeLegacyAuth(client);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0]?.[0])).toBe(REVOCATION_ENDPOINT);
    expect(fetch.mock.calls[0]?.[1]?.method).toBe('POST');
    expect(String(fetch.mock.calls[0]?.[1]?.body)).toContain(
      'token=vcr_legacy_oauth'
    );
    expect(existsSync(files.getAuthConfigFilePath())).toBe(false);
    expect(existsSync(files.getDpopAuthConfigFilePath())).toBe(true);
    expect(
      JSON.parse(readFileSync(files.getDpopAuthConfigFilePath(), 'utf8')).token
    ).toBe('vca_dpop_active');
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('Revoked the login on Vercel.');
    expect(stderr).toContain('Removed auth.json.');
  });

  it('holds auth.json.lock (not credentials.json.lock) across re-read, revoke, and clear', async () => {
    writeAuthConfig(getGlobalPathConfig(), {
      token: 'vca_locked',
      refreshToken: 'vcr_locked',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    });
    vi.spyOn(client.input, 'confirm').mockResolvedValue(true);

    const legacyLockPath = `${files.getAuthConfigFilePath()}.lock`;
    const dpopLockPath = `${files.getDpopAuthConfigFilePath()}.lock`;
    let legacyLockHeldDuringRevoke = false;
    let dpopLockHeldDuringRevoke = false;
    fetch.mockImplementationOnce(async () => {
      legacyLockHeldDuringRevoke = existsSync(legacyLockPath);
      dpopLockHeldDuringRevoke = existsSync(dpopLockPath);
      return mockResponse({});
    });

    await offerToRevokeLegacyAuth(client);

    expect(legacyLockHeldDuringRevoke).toBe(true);
    expect(dpopLockHeldDuringRevoke).toBe(false);
    expect(existsSync(legacyLockPath)).toBe(false);
    expect(existsSync(files.getAuthConfigFilePath())).toBe(false);
  });

  it('re-reads auth.json right before revoking if another process refreshed it while the prompt was open', async () => {
    writeAuthConfig(getGlobalPathConfig(), {
      token: 'vca_before_prompt',
      refreshToken: 'vcr_before_prompt',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    });
    vi.spyOn(client.input, 'confirm').mockImplementation(async () => {
      writeAuthConfig(getGlobalPathConfig(), {
        token: 'vca_refreshed_during_prompt',
        refreshToken: 'vcr_refreshed_during_prompt',
        expiresAt: Math.floor(Date.now() / 1000) + 7200,
      });
      return true;
    });
    fetch.mockResolvedValueOnce(mockResponse({}));

    await offerToRevokeLegacyAuth(client);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0]?.[1]?.body)).toContain(
      'token=vcr_refreshed_during_prompt'
    );
    expect(existsSync(files.getAuthConfigFilePath())).toBe(false);
  });

  it('revokes every distinct token found across keyring and auth.json before clearing', async () => {
    vi.spyOn(files, 'readLegacyAuthConfigs').mockReturnValue([
      { token: 'vca_keyring', refreshToken: 'vcr_keyring' },
      { token: 'vca_file', refreshToken: 'vcr_file' },
    ]);
    const clearSpy = vi
      .spyOn(files, 'clearLegacyAuthConfig')
      .mockImplementation(() => {});
    vi.spyOn(client.input, 'confirm').mockResolvedValue(true);
    fetch
      .mockResolvedValueOnce(mockResponse({}))
      .mockResolvedValueOnce(mockResponse({}));

    await offerToRevokeLegacyAuth(client);

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(String(fetch.mock.calls[0]?.[1]?.body)).toContain(
      'token=vcr_keyring'
    );
    expect(String(fetch.mock.calls[1]?.[1]?.body)).toContain('token=vcr_file');
    expect(clearSpy).toHaveBeenCalledTimes(1);
  });

  it.each([
    200, 401, 403,
  ])('clears auth.json for a classic token when DELETE /v3/user/tokens/current returns HTTP %d', async status => {
    writeAuthConfig(getGlobalPathConfig(), {
      token: 'classic_legacy_token',
    });
    vi.spyOn(client.input, 'confirm').mockResolvedValue(true);
    fetch.mockResolvedValueOnce(mockResponse({}, status));

    await offerToRevokeLegacyAuth(client);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0]?.[0])).toContain(
      '/v3/user/tokens/current'
    );
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({
      method: 'DELETE',
      headers: expect.objectContaining({
        Authorization: 'Bearer classic_legacy_token',
      }),
    });
    expect(existsSync(files.getAuthConfigFilePath())).toBe(false);
    expect(existsSync(files.getDpopAuthConfigFilePath())).toBe(true);
  });

  it('leaves auth.json intact and warns when revocation fails', async () => {
    writeAuthConfig(getGlobalPathConfig(), {
      token: 'vca_legacy',
      refreshToken: 'vcr_legacy',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    });
    vi.spyOn(client.input, 'confirm').mockResolvedValue(true);
    fetch.mockResolvedValueOnce(mockResponse({ error: 'server_error' }, 500));

    await offerToRevokeLegacyAuth(client);

    expect(
      JSON.parse(readFileSync(files.getAuthConfigFilePath(), 'utf8')).token
    ).toBe('vca_legacy');
    expect(client.stderr.getFullOutput()).toContain(
      "Couldn't revoke the login on Vercel. Left auth.json unchanged."
    );
  });

  it('prints a canceled note and leaves auth.json intact when the confirmation prompt is canceled', async () => {
    writeAuthConfig(getGlobalPathConfig(), {
      token: 'vca_legacy',
      refreshToken: 'vcr_legacy',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    });
    vi.spyOn(client.input, 'confirm').mockRejectedValue(new Error('canceled'));

    await expect(offerToRevokeLegacyAuth(client)).resolves.toBeUndefined();
    expect(
      JSON.parse(readFileSync(files.getAuthConfigFilePath(), 'utf8')).token
    ).toBe('vca_legacy');
    expect(fetch).not.toHaveBeenCalled();
    expect(client.stderr.getFullOutput()).toContain(
      'Canceled. Left auth.json unchanged.'
    );
  });

  it.each<
    [
      string,
      {
        nonInteractive?: boolean;
        stdinTTY?: boolean;
        stderrTTY?: boolean;
        isAgent?: boolean;
        isCI?: boolean;
      },
    ]
  >([
    ['non-interactive mode', { nonInteractive: true }],
    ['non-TTY stdin', { stdinTTY: false }],
    ['non-TTY stderr', { stderrTTY: false }],
    ['agent run', { isAgent: true }],
    ['CI environment', { isCI: true }],
  ])('prints a warning without prompting or touching auth.json in %s', async (_label, mode) => {
    writeAuthConfig(getGlobalPathConfig(), {
      token: 'vca_legacy',
      refreshToken: 'vcr_legacy',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    });
    if (mode.nonInteractive) client.nonInteractive = true;
    if (mode.stdinTTY === false) client.stdin.isTTY = false;
    if (mode.stderrTTY === false) client.stderr.isTTY = false;
    if (mode.isAgent) client.isAgent = true;
    if (mode.isCI) ciInfoMock.isCI = true;
    const confirmSpy = vi.spyOn(client.input, 'confirm');

    await offerToRevokeLegacyAuth(client);

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(
      JSON.parse(readFileSync(files.getAuthConfigFilePath(), 'utf8')).token
    ).toBe('vca_legacy');
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      "The login in auth.json isn't tied to this device."
    );
    expect(stderr).toContain(formatLegacyLogoutCommand(client));
  });
});
