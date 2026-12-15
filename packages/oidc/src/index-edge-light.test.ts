import { describe, expect, test, vi } from 'vitest';

vi.mock('@vercel/cli-exec', () => ({
  execVercelCli: vi.fn(),
  VercelCliError: class VercelCliError extends Error {},
}));

import * as DefaultImports from './index';
import * as EdgeImports from './index-edge-light';

describe('edge-light export', () => {
  test('should match the default export', () => {
    expect(Object.keys(EdgeImports).sort()).toStrictEqual(
      Object.keys(DefaultImports).sort()
    );
  });

  test('exports the real createVercelAppTokenProvider', () => {
    expect(EdgeImports.createVercelAppTokenProvider).toBe(
      DefaultImports.createVercelAppTokenProvider
    );
  });

  test('oidcTokenFromFile fails only when the token is read', async () => {
    const getToken = EdgeImports.createVercelAppTokenProvider({
      clientId: 'cl_test',
      oidcToken: EdgeImports.oidcTokenFromFile('/token'),
    });

    await expect(getToken()).rejects.toThrow(
      'oidcTokenFromFile is not supported in Edge Runtime'
    );
    await expect(getToken()).rejects.toBeInstanceOf(
      EdgeImports.VercelAppTokenError
    );
  });
});
