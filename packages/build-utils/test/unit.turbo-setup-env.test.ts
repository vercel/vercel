import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getEnvForPackageManager,
  getNodeVersion,
  getPathForPackageManager,
  getSpawnOptions,
  isInstallCompletedForDir,
  isTurboSetupActive,
  runNpmInstall,
  VERCEL_TURBO_SETUP_ACTIVE_ENV,
} from '../src';
import { usingCorepack } from '../src/fs/run-user-scripts';
import type { Meta } from '../src/types';

const spawnMock = vi.fn();
vi.mock('cross-spawn', () => {
  const spawn = (...args: unknown[]) => {
    spawnMock(...args);
    return {
      on: (type: string, fn: (code: number) => void) => {
        if (type === 'close') {
          fn(0);
        }
      },
    };
  };
  return { default: spawn };
});

describe('turbo setup support in @vercel/build-utils', () => {
  const originalActive = process.env[VERCEL_TURBO_SETUP_ACTIVE_ENV];
  const originalInstallCompleted = process.env.VERCEL_INSTALL_COMPLETED;
  const originalInstallCompletedPath =
    process.env.VERCEL_INSTALL_COMPLETED_PATH;
  const originalCorepack = process.env.ENABLE_EXPERIMENTAL_COREPACK;
  const originalPath = process.env.PATH;
  const tempDirs: string[] = [];

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    spawnMock.mockClear();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        await rm(dir, { recursive: true, force: true });
      }
    }
    if (originalActive === undefined) {
      delete process.env[VERCEL_TURBO_SETUP_ACTIVE_ENV];
    } else {
      process.env[VERCEL_TURBO_SETUP_ACTIVE_ENV] = originalActive;
    }
    if (originalInstallCompleted === undefined) {
      delete process.env.VERCEL_INSTALL_COMPLETED;
    } else {
      process.env.VERCEL_INSTALL_COMPLETED = originalInstallCompleted;
    }
    if (originalInstallCompletedPath === undefined) {
      delete process.env.VERCEL_INSTALL_COMPLETED_PATH;
    } else {
      process.env.VERCEL_INSTALL_COMPLETED_PATH = originalInstallCompletedPath;
    }
    if (originalCorepack === undefined) {
      delete process.env.ENABLE_EXPERIMENTAL_COREPACK;
    } else {
      process.env.ENABLE_EXPERIMENTAL_COREPACK = originalCorepack;
    }
    if (originalPath === undefined) {
      delete process.env.PATH;
    } else {
      process.env.PATH = originalPath;
    }
  });

  it('detects active turbo setup from VERCEL_TURBO_SETUP_ACTIVE', () => {
    expect(isTurboSetupActive({})).toBe(false);
    expect(isTurboSetupActive({ [VERCEL_TURBO_SETUP_ACTIVE_ENV]: '0' })).toBe(
      false
    );
    expect(isTurboSetupActive({ [VERCEL_TURBO_SETUP_ACTIVE_ENV]: '1' })).toBe(
      true
    );
  });

  it('disables usingCorepack when turbo setup is active even with ENABLE_EXPERIMENTAL_COREPACK=1', () => {
    expect(
      usingCorepack(
        {
          ENABLE_EXPERIMENTAL_COREPACK: '1',
          [VERCEL_TURBO_SETUP_ACTIVE_ENV]: '1',
        },
        'pnpm@9.12.0',
        true
      )
    ).toBe(false);
  });

  it('preserves managed PATH without prepending /pnpm<major> or /bun in getEnvForPackageManager', () => {
    const managedPath = [
      '/external/turbo-store/bin',
      '/node22/bin',
      '/usr/bin',
    ].join(path.delimiter);
    const env = {
      PATH: managedPath,
      ENABLE_EXPERIMENTAL_COREPACK: '1',
      TURBO_TOOL_STORE: '/external/turbo-store',
      TURBO_SETUP_HOST_TOOLS: 'node,python,go,rust',
      NPM_TOKEN: 'secret-token',
      [VERCEL_TURBO_SETUP_ACTIVE_ENV]: '1',
    };

    const pnpmEnv = getEnvForPackageManager({
      cliType: 'pnpm',
      lockfileVersion: 9.0,
      packageJsonPackageManager: 'pnpm@10.29.3',
      env,
      turboSupportsCorepackHome: true,
    });
    expect(pnpmEnv.PATH).toBe(managedPath);
    expect(pnpmEnv.TURBO_TOOL_STORE).toBe('/external/turbo-store');
    expect(pnpmEnv.TURBO_SETUP_HOST_TOOLS).toBe('node,python,go,rust');
    expect(pnpmEnv.NPM_TOKEN).toBe('secret-token');

    // Also skips Corepack validation errors when packageManager mismatches cliType
    const mismatchEnv = getEnvForPackageManager({
      cliType: 'npm',
      lockfileVersion: 3,
      packageJsonPackageManager: 'pnpm@10.29.3',
      env,
      turboSupportsCorepackHome: true,
    });
    expect(mismatchEnv.PATH).toBe(managedPath);

    // Also skips /bun1 PATH prepending
    const bunEnv = getEnvForPackageManager({
      cliType: 'bun',
      lockfileVersion: 1,
      nodeVersion: { major: 1, range: '1.x', runtime: 'bun1.x' },
      env,
    });
    expect(bunEnv.PATH).toBe(managedPath);
  });

  it('returns no overrides from getPathForPackageManager when turbo setup is active', () => {
    expect(
      getPathForPackageManager({
        cliType: 'pnpm',
        lockfileVersion: 9.0,
        env: {
          PATH: ['/managed/bin', '/usr/bin'].join(path.delimiter),
          [VERCEL_TURBO_SETUP_ACTIVE_ENV]: '1',
        },
      })
    ).toEqual({
      detectedLockfile: undefined,
      detectedPackageManager: undefined,
      path: undefined,
      yarnNodeLinker: undefined,
    });
  });

  it('does not prepend /node<major>/bin in getSpawnOptions when turbo setup is active', () => {
    const managedPath = ['/external/turbo-store/bin', '/usr/bin'].join(
      path.delimiter
    );
    process.env.PATH = managedPath;
    process.env[VERCEL_TURBO_SETUP_ACTIVE_ENV] = '1';
    const opts = getSpawnOptions(
      {},
      { major: 22, range: '22.x', runtime: 'nodejs22.x' }
    );
    expect(opts.env?.PATH).toBe(managedPath);
  });

  it('honors VERCEL_INSTALL_COMPLETED when meta is undefined', async () => {
    const fixture = path.join(__dirname, 'fixtures', '02-zero-config-api');
    process.env.VERCEL_INSTALL_COMPLETED = '1';
    delete process.env.VERCEL_INSTALL_COMPLETED_PATH;

    const resultWithoutMeta = await runNpmInstall(fixture);
    expect(resultWithoutMeta).toBe(false);
    expect(spawnMock).not.toHaveBeenCalled();

    const meta: Meta = {};
    const resultWithMeta = await runNpmInstall(fixture, [], undefined, meta);
    expect(resultWithMeta).toBe(false);
    expect(spawnMock).not.toHaveBeenCalled();

    process.env.VERCEL_INSTALL_COMPLETED_PATH = path.join(
      fixture,
      'other',
      'package.json'
    );
    const differentRoot = await runNpmInstall(fixture);
    expect(differentRoot).toBe(true);
    expect(spawnMock).toHaveBeenCalled();
  });

  it('keeps serverless function runtime selection decoupled from turbo setup', async () => {
    const fixture = path.join(__dirname, 'fixtures', '02-zero-config-api');
    process.env[VERCEL_TURBO_SETUP_ACTIVE_ENV] = '1';

    const nodeVersion = await getNodeVersion(fixture, '22.x', {}, {});
    expect(nodeVersion.runtime).toBe('nodejs22.x');
    expect(nodeVersion.major).toBe(22);
  });

  it('only skips nested npm packages that are members of the root workspace after turbo setup', async () => {
    const root = await makeTempDir('bu-turbo-npm-ws-');
    const memberDir = path.join(root, 'apps', 'web');
    const excludedDir = path.join(root, 'apps', 'excluded');
    const standaloneDir = path.join(root, 'services', 'standalone');
    const ownLockDir = path.join(root, 'apps', 'own-lock');

    await Promise.all([
      mkdir(memberDir, { recursive: true }),
      mkdir(excludedDir, { recursive: true }),
      mkdir(standaloneDir, { recursive: true }),
      mkdir(ownLockDir, { recursive: true }),
    ]);

    await writeFile(
      path.join(root, 'package.json'),
      JSON.stringify({
        name: 'root',
        private: true,
        workspaces: ['apps/*', '!apps/excluded'],
      })
    );
    await writeFile(
      path.join(root, 'package-lock.json'),
      JSON.stringify({ name: 'root', lockfileVersion: 3 })
    );
    await writeFile(
      path.join(memberDir, 'package.json'),
      JSON.stringify({ name: 'web' })
    );
    await writeFile(
      path.join(excludedDir, 'package.json'),
      JSON.stringify({ name: 'excluded' })
    );
    await writeFile(
      path.join(standaloneDir, 'package.json'),
      JSON.stringify({ name: 'standalone' })
    );
    await writeFile(
      path.join(ownLockDir, 'package.json'),
      JSON.stringify({ name: 'own-lock' })
    );
    await writeFile(
      path.join(ownLockDir, 'package-lock.json'),
      JSON.stringify({ name: 'own-lock', lockfileVersion: 3 })
    );

    process.env[VERCEL_TURBO_SETUP_ACTIVE_ENV] = '1';
    process.env.VERCEL_INSTALL_COMPLETED = '1';
    process.env.VERCEL_INSTALL_COMPLETED_PATH = path.join(root, 'package.json');

    // Workspace member sharing the root lockfile is covered and skips install.
    expect(await isInstallCompletedForDir(memberDir)).toBe(true);
    expect(await runNpmInstall(memberDir)).toBe(false);
    expect(spawnMock).not.toHaveBeenCalled();

    // Nested package outside the workspace patterns still installs even though
    // scanParentDirs discovers the root package-lock.json.
    expect(await isInstallCompletedForDir(standaloneDir)).toBe(false);
    expect(await runNpmInstall(standaloneDir)).toBe(true);
    expect(spawnMock).toHaveBeenCalledTimes(1);

    spawnMock.mockClear();

    // Nested package excluded by a negative workspace pattern still installs.
    expect(await isInstallCompletedForDir(excludedDir)).toBe(false);
    expect(await runNpmInstall(excludedDir)).toBe(true);
    expect(spawnMock).toHaveBeenCalledTimes(1);

    spawnMock.mockClear();

    // Nested package with its own lockfile is a separate install root and installs.
    expect(await isInstallCompletedForDir(ownLockDir)).toBe(false);
    expect(await runNpmInstall(ownLockDir)).toBe(true);
    expect(spawnMock).toHaveBeenCalledTimes(1);
  });

  it('only skips nested pnpm packages listed in pnpm-workspace.yaml after turbo setup', async () => {
    const root = await makeTempDir('bu-turbo-pnpm-ws-');
    const memberDir = path.join(root, 'packages', 'ui');
    const outsideDir = path.join(root, 'tools', 'script');

    await Promise.all([
      mkdir(memberDir, { recursive: true }),
      mkdir(outsideDir, { recursive: true }),
    ]);

    await writeFile(
      path.join(root, 'package.json'),
      JSON.stringify({
        name: 'root',
        private: true,
        // pnpm ignores package.json workspaces in favor of pnpm-workspace.yaml
        workspaces: ['tools/*'],
      })
    );
    await writeFile(
      path.join(root, 'pnpm-workspace.yaml'),
      'packages:\n  - "packages/*"\n'
    );
    await writeFile(
      path.join(root, 'pnpm-lock.yaml'),
      "lockfileVersion: '9.0'\n"
    );
    await writeFile(
      path.join(memberDir, 'package.json'),
      JSON.stringify({ name: 'ui' })
    );
    await writeFile(
      path.join(outsideDir, 'package.json'),
      JSON.stringify({ name: 'script' })
    );

    process.env[VERCEL_TURBO_SETUP_ACTIVE_ENV] = '1';
    process.env.VERCEL_INSTALL_COMPLETED = '1';
    process.env.VERCEL_INSTALL_COMPLETED_PATH = path.join(root, 'package.json');

    expect(await isInstallCompletedForDir(memberDir)).toBe(true);
    expect(await runNpmInstall(memberDir)).toBe(false);
    expect(spawnMock).not.toHaveBeenCalled();

    expect(await isInstallCompletedForDir(outsideDir)).toBe(false);
    expect(await runNpmInstall(outsideDir)).toBe(true);
    expect(spawnMock).toHaveBeenCalledTimes(1);
  });
});
