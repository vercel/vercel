import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAuth, updateAuthConfig } from '../../src/auth/file.js';

const credentials = {
  token: 'test-access-token',
  refreshToken: 'test-refresh-token',
  expiresAt: new Date('2026-11-16T00:00:00Z'),
};

describe('auth file', () => {
  let configDirectory: string;

  beforeEach(() => {
    configDirectory = mkdtempSync(join(tmpdir(), 'drives-auth-'));
    vi.stubEnv('VERCEL_AUTH_CONFIG_DIR', configDirectory);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(configDirectory, { recursive: true, force: true });
  });

  it('stores CLI-compatible credentials and reads the expiry as a Date', () => {
    updateAuthConfig(credentials);

    const stored = JSON.parse(
      readFileSync(join(configDirectory, 'auth.json'), 'utf8')
    );
    expect(stored).toEqual({
      token: credentials.token,
      refreshToken: credentials.refreshToken,
      expiresAt: credentials.expiresAt.getTime() / 1000,
    });
    expect(getAuth()).toEqual(credentials);
  });

  it('creates a missing config directory', () => {
    const nestedDirectory = join(configDirectory, 'nested', 'vercel');
    vi.stubEnv('VERCEL_AUTH_CONFIG_DIR', nestedDirectory);

    updateAuthConfig(credentials);

    expect(getAuth()).toEqual(credentials);
    expect(statSync(join(nestedDirectory, 'auth.json')).isFile()).toBe(true);
  });

  it('reads credentials written by the CLI', () => {
    writeFileSync(
      join(configDirectory, 'auth.json'),
      JSON.stringify({
        '// Note': 'This is your Vercel credentials file. DO NOT SHARE!',
        token: credentials.token,
        refreshToken: credentials.refreshToken,
        expiresAt: credentials.expiresAt.getTime() / 1000,
        userId: 'user_test',
      })
    );

    expect(getAuth()).toEqual(credentials);
  });

  it('returns null when no auth file exists', () => {
    expect(getAuth()).toBeNull();
  });

  it.each([
    'invalid JSON',
    '{"token":123}',
    '{"token":""}',
  ])('returns null for invalid credentials: %s', content => {
    writeFileSync(join(configDirectory, 'auth.json'), content);

    expect(getAuth()).toBeNull();
  });

  describe.runIf(process.platform !== 'win32')('file permissions', () => {
    it.each([0o000, 0o022])('creates a private file with umask %i', umask => {
      const previousUmask = process.umask(umask);
      try {
        updateAuthConfig(credentials);
      } finally {
        process.umask(previousUmask);
      }

      expect(statSync(join(configDirectory, 'auth.json')).mode & 0o777).toBe(
        0o600
      );
    });

    it('replaces an existing readable file with a private file', () => {
      const authPath = join(configDirectory, 'auth.json');
      writeFileSync(authPath, '{"token":"old-token"}');
      chmodSync(authPath, 0o644);

      updateAuthConfig(credentials);

      expect(statSync(authPath).mode & 0o777).toBe(0o600);
      expect(getAuth()).toEqual(credentials);
    });
  });
});
