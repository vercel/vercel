import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { injectNativeOptionalDeps } from '../../../utils/inject-native-optional-deps.mjs';
import { platforms } from '../../../packages/vc-native/scripts/platforms.mjs';

const tempDirs = [];

async function createCliPackage({
  version = '59.11.7',
  optionalDependencies,
} = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'inject-native-optional-deps-'));
  tempDirs.push(cwd);
  const cliDir = join(cwd, 'packages', 'cli');
  await mkdir(cliDir, { recursive: true });
  const cliPackageJsonPath = join(cliDir, 'package.json');
  const pkg = { name: 'vercel', version };
  if (optionalDependencies) {
    pkg.optionalDependencies = optionalDependencies;
  }
  await writeFile(cliPackageJsonPath, JSON.stringify(pkg, null, 2) + '\n');
  return { cliPackageJsonPath };
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map(dir => rm(dir, { recursive: true }))
  );
});

describe('injectNativeOptionalDeps', () => {
  it('skips injection when native deps are intentionally disabled', async () => {
    const { cliPackageJsonPath } = await createCliPackage();
    const result = await injectNativeOptionalDeps({
      cliPackageJsonPath,
      skipNativeDeps: true,
      isPublished: async () => {
        throw new Error(
          'npm should not be consulted when native deps are skipped'
        );
      },
    });

    expect(result).toEqual({
      skipped: true,
      reason: 'VERCEL_SKIP_NATIVE_DEPS',
    });
    const pkg = JSON.parse(await readFile(cliPackageJsonPath, 'utf8'));
    expect(pkg.optionalDependencies).toBeUndefined();
  });

  it('skips injection when this vercel version is already on npm', async () => {
    const { cliPackageJsonPath } = await createCliPackage({
      version: '59.11.7',
    });
    const viewed = [];
    const result = await injectNativeOptionalDeps({
      cliPackageJsonPath,
      isPublished: async spec => {
        viewed.push(spec);
        return spec === 'vercel@59.11.7';
      },
    });

    expect(result).toEqual({
      skipped: true,
      reason: 'already-published',
      version: '59.11.7',
    });
    expect(viewed).toEqual(['vercel@59.11.7']);
    const pkg = JSON.parse(await readFile(cliPackageJsonPath, 'utf8'));
    expect(pkg.optionalDependencies).toBeUndefined();
  });

  it('injects native optionalDependencies without waiting for npm to show them', async () => {
    const { cliPackageJsonPath } = await createCliPackage({
      version: '59.11.7',
    });
    const viewed = [];
    const result = await injectNativeOptionalDeps({
      cliPackageJsonPath,
      isPublished: async spec => {
        viewed.push(spec);
        return false;
      },
    });

    expect(result.skipped).toBe(false);
    expect(result.version).toBe('59.11.7');
    expect(viewed).toEqual(['vercel@59.11.7']);
    expect(result.packages).toEqual(
      platforms.map(({ name }) => `${name}@59.11.7`)
    );

    const pkg = JSON.parse(await readFile(cliPackageJsonPath, 'utf8'));
    expect(Object.keys(pkg.optionalDependencies)).toEqual(
      platforms.map(({ name }) => name).sort()
    );
    for (const { name } of platforms) {
      expect(pkg.optionalDependencies[name]).toBe('59.11.7');
    }
    // @vercel/cli-support is in vercel's source manifest, never injected.
    expect(pkg.optionalDependencies).not.toHaveProperty('@vercel/cli-support');
    expect(pkg.optionalDependencies).toMatchObject({
      '@vercel/vc-native-win32-arm64': '59.11.7',
      '@vercel/vc-native-win32-x64': '59.11.7',
    });
  });

  it('preserves existing optionalDependencies while pinning native versions', async () => {
    const { cliPackageJsonPath } = await createCliPackage({
      version: '59.11.7',
      optionalDependencies: {
        '@vercel/cli-support': 'workspace:*',
        [platforms[0].name]: '0.0.0',
      },
    });

    await injectNativeOptionalDeps({
      cliPackageJsonPath,
      isPublished: async () => false,
    });

    const pkg = JSON.parse(await readFile(cliPackageJsonPath, 'utf8'));
    expect(pkg.optionalDependencies['@vercel/cli-support']).toBe('workspace:*');
    expect(pkg.optionalDependencies[platforms[0].name]).toBe('59.11.7');
  });
});
