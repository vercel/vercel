import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import {
  getVercelOidcTokenFromCli,
  getVercelToken,
  loadToken,
  saveToken,
} from './token-util';
import { VercelOidcTokenError } from './token-error';
import * as cliConfig from '@vercel/cli-config';
import { execVercelCli } from '@vercel/cli-exec';
import * as oauth from './oauth';
import {
  AccessTokenMissingError,
  RefreshAccessTokenFailedError,
} from './auth-errors';

vi.mock('@vercel/cli-exec', () => ({
  execVercelCli: vi.fn(),
  VercelCliError: class VercelCliError extends Error {},
}));
vi.mock('@vercel/cli-config', () => ({
  getGlobalPathConfig: vi.fn(() => '/mock/user/data/com.vercel.cli'),
  tryReadAuthConfig: vi.fn(),
  writeAuthConfig: vi.fn(),
}));
vi.mock('fs');
vi.mock('./token-io', () => ({
  getUserDataDir: vi.fn(() => '/mock/user/data'),
  findRootDir: vi.fn(() => '/mock/root'),
}));

describe('getVercelToken', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(cliConfig.tryReadAuthConfig).mockReset();
    vi.mocked(cliConfig.writeAuthConfig).mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should return token if valid and not expired', async () => {
    const validToken = {
      token: 'valid-access-token',
      refreshToken: 'refresh-token',
      expiresAt: Math.floor(Date.now() / 1000) + 3600, // expires in 1 hour
    };

    vi.mocked(cliConfig.tryReadAuthConfig).mockReturnValue(validToken);

    const token = await getVercelToken();

    expect(token).toBe('valid-access-token');
    expect(cliConfig.writeAuthConfig).not.toHaveBeenCalled();
  });

  it('should throw AccessTokenMissingError if auth config does not exist', async () => {
    vi.mocked(cliConfig.tryReadAuthConfig).mockReturnValue(null);

    await expect(getVercelToken()).rejects.toThrow(AccessTokenMissingError);
  });

  it('should refresh token if expired and refresh token exists', async () => {
    const expiredToken = {
      token: 'expired-access-token',
      refreshToken: 'valid-refresh-token',
      expiresAt: Math.floor(Date.now() / 1000) - 3600, // expired 1 hour ago
    };

    const mockResponse = {
      ok: true,
      json: async () => ({
        access_token: 'new-access-token',
        token_type: 'Bearer',
        expires_in: 3600,
        refresh_token: 'new-refresh-token',
      }),
    } as Response;

    vi.mocked(cliConfig.tryReadAuthConfig).mockReturnValue(expiredToken);
    vi.spyOn(oauth, 'refreshTokenRequest').mockResolvedValue(mockResponse);

    const token = await getVercelToken();

    expect(token).toBe('new-access-token');
    expect(oauth.refreshTokenRequest).toHaveBeenCalledWith({
      refresh_token: 'valid-refresh-token',
    });
    expect(cliConfig.writeAuthConfig).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        token: 'new-access-token',
        refreshToken: 'new-refresh-token',
        expiresAt: expect.any(Number),
      })
    );
  });

  it('should refresh token when only refreshToken is present', async () => {
    const refreshOnlyToken = {
      refreshToken: 'valid-refresh-token',
    };

    const mockResponse = {
      ok: true,
      json: async () => ({
        access_token: 'new-access-token',
        token_type: 'Bearer',
        expires_in: 3600,
      }),
    } as Response;

    vi.mocked(cliConfig.tryReadAuthConfig).mockReturnValue(refreshOnlyToken);
    vi.spyOn(oauth, 'refreshTokenRequest').mockResolvedValue(mockResponse);

    const token = await getVercelToken();

    expect(token).toBe('new-access-token');
    expect(oauth.refreshTokenRequest).toHaveBeenCalledWith({
      refresh_token: 'valid-refresh-token',
    });
  });

  it('should keep auth and throw RefreshAccessTokenFailedError if token expired and no refresh token', async () => {
    const expiredTokenNoRefresh = {
      token: 'expired-access-token',
      expiresAt: Math.floor(Date.now() / 1000) - 3600,
    };

    vi.mocked(cliConfig.tryReadAuthConfig).mockReturnValue(
      expiredTokenNoRefresh
    );

    await expect(getVercelToken()).rejects.toThrow(
      RefreshAccessTokenFailedError
    );
    expect(cliConfig.writeAuthConfig).not.toHaveBeenCalled();
  });

  it('should clear auth and throw RefreshAccessTokenFailedError if the refresh token is revoked (invalid_grant)', async () => {
    const expiredToken = {
      token: 'expired-access-token',
      refreshToken: 'invalid-refresh-token',
      expiresAt: Math.floor(Date.now() / 1000) - 3600,
    };

    const mockErrorResponse = {
      ok: false,
      json: async () => ({
        error: 'invalid_grant',
        error_description: 'Refresh token expired',
      }),
    } as Response;

    vi.mocked(cliConfig.tryReadAuthConfig).mockReturnValue(expiredToken);
    vi.spyOn(oauth, 'refreshTokenRequest').mockResolvedValue(mockErrorResponse);

    await expect(getVercelToken()).rejects.toThrow(
      RefreshAccessTokenFailedError
    );
    expect(cliConfig.writeAuthConfig).toHaveBeenCalledWith(
      '/mock/user/data/com.vercel.cli',
      {}
    );
  });

  it('should keep auth if refresh fails with a transient OAuth error', async () => {
    const expiredToken = {
      token: 'expired-access-token',
      refreshToken: 'valid-refresh-token',
      expiresAt: Math.floor(Date.now() / 1000) - 3600,
    };

    vi.mocked(cliConfig.tryReadAuthConfig).mockReturnValue(expiredToken);
    vi.spyOn(oauth, 'refreshTokenRequest').mockResolvedValue({
      ok: false,
      json: async () => ({ error: 'temporarily_unavailable' }),
    } as Response);

    await expect(getVercelToken()).rejects.toThrow(
      RefreshAccessTokenFailedError
    );
    expect(cliConfig.writeAuthConfig).not.toHaveBeenCalled();
  });

  it('should share one refresh between concurrent callers with different buffers', async () => {
    const now = Math.floor(Date.now() / 1000);
    let current: cliConfig.AuthConfig = {
      token: 'expired-access-token',
      refreshToken: 'old-refresh-token',
      expiresAt: now - 3600,
    };
    vi.mocked(cliConfig.tryReadAuthConfig).mockImplementation(() => current);
    vi.mocked(cliConfig.writeAuthConfig).mockImplementation((_dir, cfg) => {
      current = cfg;
    });
    const refreshSpy = vi
      .spyOn(oauth, 'refreshTokenRequest')
      .mockImplementation(async () => {
        await new Promise(resolve => setTimeout(resolve, 10));
        return {
          ok: true,
          json: async () => ({
            access_token: 'new-access-token',
            token_type: 'Bearer',
            expires_in: 7200,
            refresh_token: 'new-refresh-token',
          }),
        } as Response;
      });

    const results = await Promise.all([
      getVercelToken(),
      getVercelToken({ expirationBufferMs: 60_000 }),
      getVercelToken({ expirationBufferMs: 120_000 }),
    ]);

    expect(results).toEqual([
      'new-access-token',
      'new-access-token',
      'new-access-token',
    ]);
    expect(refreshSpy).toHaveBeenCalledTimes(1);
  });

  it('should keep auth and throw RefreshAccessTokenFailedError if refresh fails with network error', async () => {
    const expiredToken = {
      token: 'expired-access-token',
      refreshToken: 'valid-refresh-token',
      expiresAt: Math.floor(Date.now() / 1000) - 3600,
    };

    vi.mocked(cliConfig.tryReadAuthConfig).mockReturnValue(expiredToken);
    vi.spyOn(oauth, 'refreshTokenRequest').mockRejectedValue(
      new Error('Network error')
    );

    await expect(getVercelToken()).rejects.toThrow(
      RefreshAccessTokenFailedError
    );
    expect(cliConfig.writeAuthConfig).not.toHaveBeenCalled();
  });

  it('should treat token as valid if expiresAt is missing (--token case)', async () => {
    const tokenWithoutExpiry = {
      token: 'cli-provided-token',
    };

    vi.mocked(cliConfig.tryReadAuthConfig).mockReturnValue(tokenWithoutExpiry);

    const token = await getVercelToken();

    expect(token).toBe('cli-provided-token');
    expect(cliConfig.writeAuthConfig).not.toHaveBeenCalled();
  });

  it('should preserve new refresh token if provided in response', async () => {
    const expiredToken = {
      token: 'expired-access-token',
      refreshToken: 'old-refresh-token',
      expiresAt: Math.floor(Date.now() / 1000) - 3600,
    };

    const mockResponse = {
      ok: true,
      json: async () => ({
        access_token: 'new-access-token',
        token_type: 'Bearer',
        expires_in: 3600,
        refresh_token: 'new-refresh-token',
      }),
    } as Response;

    vi.mocked(cliConfig.tryReadAuthConfig).mockReturnValue(expiredToken);
    vi.spyOn(oauth, 'refreshTokenRequest').mockResolvedValue(mockResponse);

    await getVercelToken();

    expect(cliConfig.writeAuthConfig).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        refreshToken: 'new-refresh-token',
      })
    );
  });

  it('should preserve refresh token if not provided in response', async () => {
    const expiredToken = {
      token: 'expired-access-token',
      refreshToken: 'existing-refresh-token',
      expiresAt: Math.floor(Date.now() / 1000) - 3600,
    };

    const mockResponse = {
      ok: true,
      json: async () => ({
        access_token: 'new-access-token',
        token_type: 'Bearer',
        expires_in: 3600,
        // No refresh_token in response
      }),
    } as Response;

    vi.mocked(cliConfig.tryReadAuthConfig).mockReturnValue(expiredToken);
    vi.spyOn(oauth, 'refreshTokenRequest').mockResolvedValue(mockResponse);

    await getVercelToken();

    const writeCall = vi.mocked(cliConfig.writeAuthConfig).mock.calls[0][1];
    expect(writeCall).toHaveProperty('refreshToken', 'existing-refresh-token');
  });

  it('should calculate expiresAt correctly from expires_in', async () => {
    const expiredToken = {
      token: 'expired-access-token',
      refreshToken: 'valid-refresh-token',
      expiresAt: Math.floor(Date.now() / 1000) - 3600,
    };

    const mockResponse = {
      ok: true,
      json: async () => ({
        access_token: 'new-access-token',
        token_type: 'Bearer',
        expires_in: 7200, // 2 hours
      }),
    } as Response;

    vi.mocked(cliConfig.tryReadAuthConfig).mockReturnValue(expiredToken);
    vi.spyOn(oauth, 'refreshTokenRequest').mockResolvedValue(mockResponse);

    const beforeCall = Math.floor(Date.now() / 1000);
    await getVercelToken();
    const afterCall = Math.floor(Date.now() / 1000);

    const writeCall = vi.mocked(cliConfig.writeAuthConfig).mock.calls[0][1];
    expect(writeCall.expiresAt).toBeGreaterThanOrEqual(beforeCall + 7200);
    expect(writeCall.expiresAt).toBeLessThanOrEqual(afterCall + 7200);
  });

  it('should use the login saved by another process when the refresh fails', async () => {
    const expiredToken = {
      token: 'expired-access-token',
      refreshToken: 'old-refresh-token',
      expiresAt: Math.floor(Date.now() / 1000) - 3600,
    };
    const rotatedConfig = {
      token: 'rotated-access-token',
      refreshToken: 'rotated-refresh-token',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    };

    vi.mocked(cliConfig.tryReadAuthConfig)
      .mockReturnValueOnce(expiredToken)
      .mockReturnValue(rotatedConfig);
    vi.spyOn(oauth, 'refreshTokenRequest').mockResolvedValue({
      ok: false,
      json: async () => ({
        error: 'invalid_grant',
        error_description: 'Refresh token already used',
      }),
    } as Response);

    await expect(getVercelToken()).resolves.toBe('rotated-access-token');
    expect(cliConfig.writeAuthConfig).not.toHaveBeenCalled();
  });

  it('should use the login saved by another process when the refresh throws', async () => {
    const expiredToken = {
      token: 'expired-access-token',
      refreshToken: 'old-refresh-token',
      expiresAt: Math.floor(Date.now() / 1000) - 3600,
    };
    const rotatedConfig = {
      token: 'rotated-access-token',
      refreshToken: 'rotated-refresh-token',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    };

    vi.mocked(cliConfig.tryReadAuthConfig)
      .mockReturnValueOnce(expiredToken)
      .mockReturnValue(rotatedConfig);
    vi.spyOn(oauth, 'refreshTokenRequest').mockRejectedValue(
      new Error('Network error')
    );

    await expect(getVercelToken()).resolves.toBe('rotated-access-token');
    expect(cliConfig.writeAuthConfig).not.toHaveBeenCalled();
  });
});

describe('token cache path', () => {
  const cachePath = path.join(
    '/mock/user/data',
    'com.vercel.token',
    'prj_abc.json'
  );

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reads and writes the token under the cache directory', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue('{"token":"t"}');

    expect(loadToken('prj_abc')).toEqual({ token: 't' });
    expect(fs.readFileSync).toHaveBeenCalledWith(cachePath, 'utf8');

    saveToken({ token: 't' }, 'prj_abc');
    expect(fs.writeFileSync).toHaveBeenCalledWith(cachePath, '{"token":"t"}');
    expect(fs.chmodSync).toHaveBeenCalledWith(cachePath, 0o660);
  });

  it.each([
    '..',
    '../../outside/project',
    '/etc/passwd',
    'a/b',
    'a\\b',
  ])('rejects project ID %j without touching the filesystem', projectId => {
    expect(() => loadToken(projectId)).toThrow(VercelOidcTokenError);
    expect(() => saveToken({ token: 't' }, projectId)).toThrow(
      VercelOidcTokenError
    );
    expect(fs.existsSync).not.toHaveBeenCalled();
    expect(fs.readFileSync).not.toHaveBeenCalled();
    expect(fs.mkdirSync).not.toHaveBeenCalled();
    expect(fs.writeFileSync).not.toHaveBeenCalled();
    expect(fs.chmodSync).not.toHaveBeenCalled();
  });
});

describe('getVercelOidcTokenFromCli', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('ignores project-local CLI installations', async () => {
    vi.mocked(execVercelCli).mockResolvedValue({
      stdout: JSON.stringify({ token: 'cli-token' }),
      invocation: { command: 'vercel', commandArgs: [], source: 'path' },
    });

    const token = await getVercelOidcTokenFromCli('prj_abc', 'team_abc');

    expect(token).toEqual({ token: 'cli-token' });
    expect(execVercelCli).toHaveBeenCalledWith(
      ['project', 'token', 'prj_abc', '--format=json', '--scope', 'team_abc'],
      { localBin: false }
    );
  });
});
