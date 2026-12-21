import { afterEach, describe, expect, test, vi } from 'vitest';

describe('index export', () => {
  afterEach(() => {
    vi.resetModules();
    vi.doUnmock('./token-util');
  });

  test('does not eagerly load token-util on import and forwards getVercelToken calls lazily', async () => {
    const tokenUtilLoaded = vi.fn();
    const mockGetVercelToken = vi.fn().mockResolvedValue('lazy-token');

    vi.doMock('./token-util', () => {
      tokenUtilLoaded();
      return {
        getVercelToken: mockGetVercelToken,
      };
    });

    const mod = await import('./index');

    expect(tokenUtilLoaded).not.toHaveBeenCalled();

    const options = { expirationBufferMs: 5_000 };
    const token = await mod.getVercelToken(options);

    expect(tokenUtilLoaded).toHaveBeenCalledTimes(1);
    expect(mockGetVercelToken).toHaveBeenCalledTimes(1);
    expect(mockGetVercelToken).toHaveBeenCalledWith(options);
    expect(token).toBe('lazy-token');
  });

  test('propagates errors from getVercelToken', async () => {
    const { AccessTokenMissingError } = await import('./auth-errors');
    const error = new AccessTokenMissingError();

    vi.doMock('./token-util', () => ({
      getVercelToken: vi.fn().mockRejectedValue(error),
    }));

    const mod = await import('./index');

    await expect(mod.getVercelToken()).rejects.toBe(error);
  });
});
