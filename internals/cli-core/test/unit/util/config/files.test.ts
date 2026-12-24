import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const originalArgv = process.argv;

afterEach(() => {
  process.argv = originalArgv;
  vi.resetModules();
});

describe('config file paths', () => {
  it('resolves --global-config from the argv present at first use, not at import', async () => {
    process.argv = ['node', 'vercel', '--internal-build-worker'];
    const files = await import('../../../../src/util/config/files');

    process.argv = ['node', 'vercel', 'build', '--global-config', '/tmp/gc'];

    expect(files.getConfigFilePath()).toBe(
      path.join(path.resolve('/tmp/gc'), 'config.json')
    );
    expect(files.getAuthConfigFilePath()).toBe(
      path.join(path.resolve('/tmp/gc'), 'auth.json')
    );
  });
});

describe('DPoP login file', () => {
  const key = { kty: 'EC', crv: 'P-256', x: 'x', y: 'y', d: 'd' } as const;

  async function setup() {
    const files = await import('../../../../src/util/config/files');
    const { rmSync } = await import('node:fs');
    rmSync(files.getAuthConfigFilePath(), { force: true });
    rmSync(files.getDpopAuthConfigFilePath(), { force: true });
    return files;
  }

  it('is read only with `__VERCEL_FF_DPOP=1`, and auth.json without it', async () => {
    const files = await setup();
    files.persistAuthConfig({ token: 'vca_normal' }, {});
    files.persistAuthConfig({ token: 'vca_dpop', dpop: { key } }, {});

    const normal = files.readAuthConfigFile({});
    expect(normal.token).toBe('vca_normal');
    expect(normal.dpop).toBeUndefined();

    vi.stubEnv('__VERCEL_FF_DPOP', '1');
    try {
      expect(files.readAuthConfigFile({})).toMatchObject({
        token: 'vca_dpop',
        dpop: { key },
      });

      // With the flag and no DPoP login, there's no login.
      const { rmSync } = await import('node:fs');
      rmSync(files.getDpopAuthConfigFilePath());
      expect(files.readAuthConfigFile({}).token).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('is removed on its own when an emptied DPoP login is saved', async () => {
    const files = await setup();
    files.persistAuthConfig({ token: 'vca_normal' }, {});
    files.persistAuthConfig({ token: 'vca_dpop', dpop: { key } }, {});

    files.persistAuthConfig({ dpop: { key } }, {});

    const { existsSync } = await import('node:fs');
    expect(existsSync(files.getDpopAuthConfigFilePath())).toBe(false);
    expect(files.readAuthConfigFile({}).token).toBe('vca_normal');
  });

  it('is left alone when an emptied normal login is saved', async () => {
    const files = await setup();
    files.persistAuthConfig({ token: 'vca_normal' }, {});
    files.persistAuthConfig({ token: 'vca_dpop', dpop: { key } }, {});

    files.persistAuthConfig({}, {});

    const { existsSync } = await import('node:fs');
    expect(existsSync(files.getAuthConfigFilePath())).toBe(false);
    expect(existsSync(files.getDpopAuthConfigFilePath())).toBe(true);
  });

  it('leaves auth.json alone when an empty login is saved with `__VERCEL_FF_DPOP=1`', async () => {
    const files = await setup();
    files.persistAuthConfig({ token: 'vca_normal' }, {});

    vi.stubEnv('__VERCEL_FF_DPOP', '1');
    try {
      // With the flag and no DPoP login, the login read is empty, and a
      // command that runs without one saves it back emptied.
      const login = files.readAuthConfigFile({});
      expect(login.token).toBeUndefined();
      files.persistAuthConfig(login, {});
    } finally {
      vi.unstubAllEnvs();
    }

    expect(files.readAuthConfigFile({}).token).toBe('vca_normal');
  });

  it('reads and clears only the legacy auth.json login while `__VERCEL_FF_DPOP=1` is set', async () => {
    const files = await setup();
    files.persistAuthConfig({ token: 'vca_normal' }, {});
    files.persistAuthConfig({ token: 'vca_dpop', dpop: { key } }, {});

    vi.stubEnv('__VERCEL_FF_DPOP', '1');
    try {
      expect(files.readLegacyAuthConfig()?.token).toBe('vca_normal');
      files.clearLegacyAuthConfig();
      expect(files.readLegacyAuthConfig()).toBeUndefined();
      expect(files.readAuthConfigFile({}).token).toBe('vca_dpop');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('does not migrate auth.json into keyring when reading legacy auth', async () => {
    const files = await setup();
    files.persistAuthConfig({ token: 'vca_normal' }, {});

    vi.stubEnv('__VERCEL_FF_DPOP', '1');
    vi.stubEnv('VERCEL_TOKEN_STORAGE', 'keyring');
    try {
      const { existsSync } = await import('node:fs');
      expect(files.readLegacyAuthConfig()?.token).toBe('vca_normal');
      expect(existsSync(files.getAuthConfigFilePath())).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
