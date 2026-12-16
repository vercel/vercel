import { describe, test, expect, vi } from 'vitest';

vi.mock('@vercel/cli-exec', () => ({
  execVercelCli: vi.fn(),
  VercelCliError: class VercelCliError extends Error {},
}));

import * as DefaultImports from './index';
import * as BrowserImports from './index-browser';

describe('browser export', () => {
  test('should match the default export', async () => {
    expect(Object.keys(BrowserImports).sort()).toStrictEqual(
      Object.keys(DefaultImports).sort()
    );
  });

  test('exports the real createVercelAppTokenProvider', () => {
    expect(BrowserImports.createVercelAppTokenProvider).toBe(
      DefaultImports.createVercelAppTokenProvider
    );
  });

  test('oidcTokenFromFile fails only when the token is read', async () => {
    const getToken = BrowserImports.createVercelAppTokenProvider({
      clientId: 'cl_test',
      oidcToken: BrowserImports.oidcTokenFromFile('/token'),
    });

    await expect(getToken()).rejects.toThrow(
      'oidcTokenFromFile is not supported in browser environments'
    );
    await expect(getToken()).rejects.toBeInstanceOf(
      BrowserImports.VercelAppTokenError
    );
  });
});
