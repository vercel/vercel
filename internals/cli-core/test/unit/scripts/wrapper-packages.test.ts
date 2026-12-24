import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUNDLED_PUBLIC_PACKAGES } from '../../../../../utils/expand-internal-changesets.mjs';
import { cliPackageJson } from '../../../scripts/cli-package-json.mjs';
import {
  CLI_SUPPORT_OS,
  withCliSupportOs,
} from '../../../scripts/cli-support-os.mjs';

// vercel (packages/cli) and @vercel/cli-support (packages/cli-support) wrap
// this package's builds: the launcher and the JS CLI.
const coreRoot = join(__dirname, '..', '..', '..');
const repoRoot = join(coreRoot, '..', '..');
const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const core = readJson(join(coreRoot, 'package.json'));
const vercel = readJson(join(repoRoot, 'packages', 'cli', 'package.json'));
const cliSupport = readJson(
  join(repoRoot, 'packages', 'cli-support', 'package.json')
);

describe('vercel and @vercel/cli-support', () => {
  it('release at the same version as the CLI source', () => {
    expect(vercel.version).toBe(core.version);
    expect(cliSupport.version).toBe(core.version);
    const { fixed } = readJson(join(repoRoot, '.changeset', 'config.json'));
    expect(fixed).toContainEqual(
      expect.arrayContaining([
        'vercel',
        '@vercel/cli-support',
        '@vercel-internals/cli-core',
      ])
    );
  });

  it('bundle the CLI source, so its changesets reach both', () => {
    expect(core.private).toBe(true);
    for (const pkg of [vercel, cliSupport]) {
      expect(pkg.devDependencies['@vercel-internals/cli-core']).toBe(
        'workspace:*'
      );
      expect(Object.keys(pkg.dependencies ?? {})).not.toContainEqual(
        expect.stringMatching(/^@vercel-internals\//)
      );
    }
  });

  it('install the JS CLI with every runtime dependency the build leaves external', () => {
    const runtime = Object.fromEntries(
      Object.entries(core.dependencies as Record<string, string>).filter(
        ([name]) => !name.startsWith('@vercel-internals/')
      )
    );
    expect(cliSupport.dependencies).toEqual(runtime);
    expect(cliSupport.builders).toEqual(core.builders);
    expect(cliSupport.engines).toEqual(core.engines);
  });

  it('bundle the Sandbox CLI, so the JS CLI installs on Node.js 20', () => {
    // `sandbox` depends on `@vercel/sandbox`, which needs Node.js 22.19. As a
    // dependency of the JS CLI, it stops an `engine-strict` install on
    // Node.js 20. As a devDependency, the build bundles it.
    expect(core.devDependencies.sandbox).toEqual(expect.any(String));
    expect(Object.keys(core.dependencies)).not.toContain('sandbox');
    expect(Object.keys(cliSupport.dependencies)).not.toContain('sandbox');
  });

  it('keep the vercel bin on the launcher, which has no dependencies', () => {
    expect(vercel.bin).toEqual({ vc: './dist/vc.js', vercel: './dist/vc.js' });
    expect(vercel.dependencies).toBeUndefined();
    // Native packages are injected at release (utils/inject-native-optional-deps.mjs).
    expect(vercel.optionalDependencies).toEqual({
      '@vercel/cli-support': 'workspace:*',
    });
    // Bundled into the launcher (launcher-paths.js) instead.
    expect(vercel.devDependencies['@vercel/cli-config']).toBe('workspace:*');
    // A second owner of the vercel bin makes npm skip linking it.
    expect(cliSupport.bin).toBeUndefined();
  });

  // npm ANDs `os` and `cpu`, so one manifest can't also cover CPUs without a
  // native binary on these operating systems; the launcher reports those as
  // unsupported. The field is an allowlist (Yarn 2+ ORs negated entries) and
  // is added only when packing, so the workspace's pnpm install doesn't warn.
  it('install the JS CLI only on operating systems without native binaries', async () => {
    const { platforms } = await import(
      '../../../../../packages/vc-native/scripts/platforms.mjs'
    );
    const nativeOses = new Set(
      platforms.flatMap((p: { os: string[] }) => p.os)
    );
    expect([...nativeOses].sort()).toEqual(['darwin', 'linux', 'win32']);
    for (const os of CLI_SUPPORT_OS) expect(nativeOses.has(os)).toBe(false);
    expect(CLI_SUPPORT_OS.every(os => !os.startsWith('!'))).toBe(true);
    // Node's other platforms, and IBM's z/OS builds (os390), ran the JS CLI
    // before; without it they'd get an error reinstalling can't fix.
    expect(CLI_SUPPORT_OS).toEqual(
      expect.arrayContaining([
        'aix',
        'android',
        'freebsd',
        'openbsd',
        'openharmony',
        'os390',
        'os400',
        'sunos',
      ])
    );
    expect(withCliSupportOs(cliSupport).os).toEqual(CLI_SUPPORT_OS);

    expect(cliSupport.os).toBeUndefined();
    expect(cliSupport.cpu).toBeUndefined();
    // After pin-builders.mjs backs up package.json, which postpack restores.
    expect(cliSupport.scripts.prepack).toMatch(
      /pin-builders\.mjs pin && node \.\.\/\.\.\/internals\/cli-core\/scripts\/cli-support-os\.mjs && /
    );
    expect(cliSupport.scripts.postpack).toMatch(/pin-builders\.mjs restore/);
  });

  it('release vercel when @vercel/cli-config changes, since the launcher bundles it', () => {
    expect(BUNDLED_PUBLIC_PACKAGES.vercel).toContain('@vercel/cli-config');
  });

  // The launcher bundles @vercel/cli-config's paths and the JS CLI loads it
  // from the install. A range would let either resolve another xdg-app-paths,
  // with other Windows directories than the native binary's.
  it('pin the xdg-app-paths version this package bundles in @vercel/cli-config', () => {
    const cliConfig = readJson(
      join(repoRoot, 'packages', 'cli-config', 'package.json')
    );
    const pinned = core.devDependencies['xdg-app-paths'];
    expect(pinned).toMatch(/^\d+\.\d+\.\d+$/);
    expect(cliConfig.dependencies['xdg-app-paths']).toBe(pinned);
  });

  it.runIf(existsSync(join(coreRoot, 'dist-launcher')))(
    'ship only the launcher in vercel',
    () => {
      expect(readdirSync(join(coreRoot, 'dist-launcher')).sort()).toEqual([
        // Every command's help page, which vercel's build moves to its root.
        'help.json',
        'launcher-errors.js',
        'launcher-paths.js',
        'native-download.js',
        'vc.js',
      ]);
    }
  );

  // An `exports` map would stop programs from resolving any path it doesn't
  // list, such as `vercel/dist/vc.js`, so vercel's build moves help.json to
  // the package root, where `vercel/help.json` resolves without one.
  it('ship help.json at the root of vercel and a changelog in both packages', () => {
    expect(vercel.exports).toBeUndefined();
    expect(vercel.files).toEqual(['dist', 'help.json', 'CHANGELOG.md']);
    expect(cliSupport.files).toEqual(['dist', 'CHANGELOG.md']);
  });

  // Anything else would have to be a dependency of vercel. The JS CLI is
  // loaded by path (@vercel/cli-support), not by a static import.
  it.runIf(existsSync(join(coreRoot, 'dist-launcher')))(
    'import only Node.js built-ins and each other in the launcher',
    () => {
      const dir = join(coreRoot, 'dist-launcher');
      const modules = readdirSync(dir).filter(name => name.endsWith('.js'));
      const specifiers = modules.flatMap(name =>
        [
          ...readFileSync(join(dir, name), 'utf8').matchAll(
            // Specifier-shaped strings only: minified code has `from"+url…`.
            // `require` also matches esbuild's `__require`.
            /(?:\bfrom\s*|\bimport\s*\(\s*|require\s*\(\s*)(['"])([\w@./:-]+)\1/g
          ),
        ].map(match => match[2])
      );
      const external = specifiers.filter(
        specifier =>
          !specifier.startsWith('./') &&
          !specifier.startsWith('node:') &&
          !builtinModules.includes(specifier)
      );
      expect(specifiers).toContain('./launcher-paths.js');
      expect(external).toEqual([]);
    }
  );

  it('report the vercel package from the JS CLI, with its Builder pins and runtime', () => {
    expect(
      cliPackageJson({
        version: '65.12.0',
        dependencies: { '@vercel/build-utils': '13.2.0', zod: '4.6.7' },
        builders: { '@vercel/node': '5.3.0' },
      })
    ).toEqual({
      name: 'vercel',
      version: '65.12.0',
      type: 'module',
      dependencies: { '@vercel/build-utils': '13.2.0', zod: '4.6.7' },
      builders: { '@vercel/node': '5.3.0' },
    });
  });

  // src/builders/install-builders.ts installs this @vercel/build-utils.
  it('resolve workspace dependencies when packing, like pnpm pack', () => {
    const pkg = {
      version: '65.12.0',
      dependencies: { '@vercel/build-utils': 'workspace:*', zod: '4.6.7' },
    };
    const workspaceVersions = new Map([['@vercel/build-utils', '13.2.0']]);
    expect(cliPackageJson(pkg, { workspaceVersions }).dependencies).toEqual({
      '@vercel/build-utils': '13.2.0',
      zod: '4.6.7',
    });
    expect(() =>
      cliPackageJson(
        { version: '1.0.0', dependencies: { x: 'workspace:*' } },
        { workspaceVersions }
      )
    ).toThrow('"x" is not a workspace package');
  });
});
