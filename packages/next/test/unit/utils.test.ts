import { Readable } from 'stream';
import path from 'path';
import os from 'os';
import fs from 'fs-extra';
import {
  createPseudoLayer,
  excludeFiles,
  validateEntrypoint,
  normalizePackageJson,
  getImagesConfig,
  getNextConfig,
  getServerlessPages,
  normalizePrefetches,
  getDefaultNextDeploymentId,
  getMaxUncompressedLambdaSize,
  getGroupMaxUncompressedLambdaSize,
  getPageLambdaGroups,
  detectLambdaLimitExceeding,
  type LambdaGroup,
  type PseudoFile,
} from '../../src/utils';
import { FileBlob, FileFsRef, FileRef, type Config } from '@vercel/build-utils';
import { genDir } from '../utils';

describe('getNextConfig', () => {
  const workPath = path.join(__dirname, 'fixtures', '00-config');
  const entryPath = path.join(workPath, 'entry');

  it('should find entry file', async () => {
    const file = await getNextConfig(workPath, entryPath);
    expect(file).toMatchSnapshot();
  });

  it('should find work file second', async () => {
    const file = await getNextConfig(workPath, '/');
    expect(file).toMatchSnapshot();
  });

  it('return null on nothing', async () => {
    const file = await getNextConfig('/', '/');
    expect(file).toMatchSnapshot();
  });
});

describe('getImagesConfig', () => {
  it('should return undefined when undefined config', async () => {
    const result = await getImagesConfig(undefined);
    expect(result).toBeUndefined();
  });

  it('should return undefined when null config', async () => {
    const result = await getImagesConfig(null);
    expect(result).toBeUndefined();
  });

  it('should return undefined when empty object config', async () => {
    const result = await getImagesConfig({ images: {} });
    expect(result).toBeUndefined();
  });

  it('should return pass-through props when loader is default and unoptimized undefined', async () => {
    const images = {
      loader: 'default',
      domains: ['example.com'],
      sizes: [512, 1024],
      qualities: [25, 50, 75],
      remotePatterns: undefined,
      localPatterns: [{ search: '' }],
      formats: ['image/webp'],
      minimumCacheTTL: 60,
      dangerouslyAllowSVG: false,
      contentSecurityPolicy: undefined,
      contentDispositionType: undefined,
    };
    const result = await getImagesConfig({ images });
    expect(result).toEqual({
      domains: ['example.com'],
      sizes: [512, 1024],
      qualities: [25, 50, 75],
      remotePatterns: undefined,
      localPatterns: [{ search: '' }],
      formats: ['image/webp'],
      minimumCacheTTL: 60,
      dangerouslyAllowSVG: false,
      contentSecurityPolicy: undefined,
      contentDispositionType: undefined,
    });
  });

  it('should return pass-through props when loader is default and unoptimized false', async () => {
    const images = {
      unoptimized: false,
      loader: 'default',
      domains: ['example.com'],
      sizes: [512, 1024],
      remotePatterns: undefined,
      localPatterns: [{ pathname: '^/assets/img.png$', search: '' }],
      formats: ['image/webp'],
      minimumCacheTTL: 60,
      dangerouslyAllowSVG: false,
      contentSecurityPolicy: undefined,
      contentDispositionType: 'attachment',
    };
    const result = await getImagesConfig({ images });
    expect(result).toEqual({
      domains: ['example.com'],
      sizes: [512, 1024],
      remotePatterns: undefined,
      localPatterns: [{ pathname: '^/assets/img.png$', search: '' }],
      formats: ['image/webp'],
      minimumCacheTTL: 60,
      dangerouslyAllowSVG: false,
      contentSecurityPolicy: undefined,
      contentDispositionType: 'attachment',
    });
  });

  it('return return undefined when loader is default and unoptimized true', async () => {
    const images = {
      unoptimized: true,
      loader: 'default',
      domains: ['example.com'],
      sizes: [512, 1024],
      qualities: [70, 80, 90],
      remotePatterns: undefined,
      localPatterns: [{ search: '' }],
      formats: ['image/webp'],
      minimumCacheTTL: 60,
      dangerouslyAllowSVG: false,
      contentSecurityPolicy: undefined,
      contentDispositionType: undefined,
    };
    const result = await getImagesConfig({ images });
    expect(result).toBeUndefined();
  });
});

describe('excludeFiles', () => {
  it('should exclude files', () => {
    const files = {
      'pages/index.js': new FileRef({ digest: 'index' }),
      'package.json': new FileRef({ digest: 'package' }),
      'package-lock.json': new FileRef({ digest: 'package-lock' }),
    };
    const result = excludeFiles(
      files,
      filePath => filePath === 'package-lock.json'
    );
    expect(result['pages/index.js']).toBeDefined();
    expect(result['package.json']).toBeDefined();
    expect(result['package-lock.json']).toBeUndefined();
  });
});

describe('validateEntrypoint', () => {
  it('should allow package.json', () => {
    expect(validateEntrypoint('package.json')).toBeUndefined();
  });
  it('should allow nested package.json', () => {
    expect(validateEntrypoint('frontend/package.json')).toBeUndefined();
  });
  it('should allow next.config.js', () => {
    expect(validateEntrypoint('next.config.js')).toBeUndefined();
  });
  it('should allow nested next.config.js', () => {
    expect(validateEntrypoint('frontend/next.config.js')).toBeUndefined();
  });
  it('should not allow pages/index.js', () => {
    expect(() => validateEntrypoint('pages/index.js')).toThrow();
  });
});

describe('normalizePackageJson', () => {
  it('should work without a package.json being supplied', () => {
    const result = normalizePackageJson();
    expect(result).toEqual({
      dependencies: {
        'next-server': 'v7.0.2-canary.49',
        react: 'latest',
        'react-dom': 'latest',
      },
      devDependencies: {
        next: 'v7.0.2-canary.49',
      },
      scripts: {
        'now-build':
          'NODE_OPTIONS=--max_old_space_size=3000 next build --lambdas',
      },
    });
  });

  it('should work with a package.json being supplied', () => {
    const defaultPackage = {
      dependencies: {
        'next-server': 'v7.0.2-canary.49',
        react: 'latest',
        'react-dom': 'latest',
      },
      devDependencies: {
        next: 'v7.0.2-canary.49',
      },
      scripts: {
        'now-build': 'next build',
      },
    };
    const result = normalizePackageJson(defaultPackage);
    expect(result).toEqual({
      dependencies: {
        'next-server': 'v7.0.2-canary.49',
        react: 'latest',
        'react-dom': 'latest',
      },
      devDependencies: {
        next: 'v7.0.2-canary.49',
      },
      scripts: {
        'now-build':
          'NODE_OPTIONS=--max_old_space_size=3000 next build --lambdas',
      },
    });
  });

  it('should force next@canary to be a devDependency', () => {
    const defaultPackage = {
      dependencies: {
        react: 'latest',
        'react-dom': 'latest',
        next: 'latest',
      },
    };
    const result = normalizePackageJson(defaultPackage);
    expect(result).toEqual({
      dependencies: {
        'next-server': 'v7.0.2-canary.49',
        react: 'latest',
        'react-dom': 'latest',
      },
      devDependencies: {
        next: 'v7.0.2-canary.49',
      },
      scripts: {
        'now-build':
          'NODE_OPTIONS=--max_old_space_size=3000 next build --lambdas',
      },
    });
  });

  it('should force next-server@canary to be a dependency', () => {
    const defaultPackage = {
      dependencies: {
        react: 'latest',
        'react-dom': 'latest',
        next: 'latest',
      },
    };
    const result = normalizePackageJson(defaultPackage);
    expect(result).toEqual({
      dependencies: {
        'next-server': 'v7.0.2-canary.49',
        react: 'latest',
        'react-dom': 'latest',
      },
      devDependencies: {
        next: 'v7.0.2-canary.49',
      },
      scripts: {
        'now-build':
          'NODE_OPTIONS=--max_old_space_size=3000 next build --lambdas',
      },
    });
  });

  it('should force now-build script', () => {
    const defaultPackage = {
      dependencies: {
        react: 'latest',
        'react-dom': 'latest',
        next: 'latest',
      },
    };
    const result = normalizePackageJson(defaultPackage);
    expect(result).toEqual({
      dependencies: {
        'next-server': 'v7.0.2-canary.49',
        react: 'latest',
        'react-dom': 'latest',
      },
      devDependencies: {
        next: 'v7.0.2-canary.49',
      },
      scripts: {
        'now-build':
          'NODE_OPTIONS=--max_old_space_size=3000 next build --lambdas',
      },
    });
  });

  // https://github.com/vercel/next.js/issues/5700
  it('should normalize user report vercel/next.js#5700 correctly', () => {
    const defaultPackage = {
      version: '1.0.0',
      scripts: {
        dev: 'next',
        build: 'next build',
        start: 'next start',
        test: "xo && stylelint './pages/**/*.js' && jest",
      },
      main: 'pages/index.js',
      license: 'MIT',
      devDependencies: {
        'babel-plugin-styled-components': '^1.8.0',
        'eslint-config-xo-react': '^0.17.0',
        'eslint-plugin-react': '^7.11.1',
        jest: '^23.6.0',
        'jest-styled-components': '^6.3.1',
        'react-test-renderer': '^16.6.3',
        stylelint: '^9.8.0',
        'stylelint-config-recommended': '^2.1.0',
        'stylelint-config-styled-components': '^0.1.1',
        'stylelint-processor-styled-components': '^1.5.1',
        xo: '^0.23.0',
      },
      dependencies: {
        consola: '^2.2.6',
        fontfaceobserver: '^2.0.13',
        next: '^7.0.2',
        react: '^16.6.3',
        'react-dom': '^16.6.3',
        'styled-components': '^4.1.1',
      },
      xo: {
        extends: 'xo-react',
        envs: 'browser',
        esnext: true,
        ignores: [
          'test',
          'pages/_document.js',
          'pages/index.js',
          'pages/home.js',
        ],
        rules: {
          'react/no-unescaped-entities': null,
        },
      },
      jest: {
        testEnvironment: 'node',
      },
    };
    const result = normalizePackageJson(defaultPackage);
    expect(result).toEqual({
      version: '1.0.0',
      scripts: {
        dev: 'next',
        build: 'next build',
        'now-build':
          'NODE_OPTIONS=--max_old_space_size=3000 next build --lambdas',
        start: 'next start',
        test: "xo && stylelint './pages/**/*.js' && jest",
      },
      main: 'pages/index.js',
      license: 'MIT',
      devDependencies: {
        'babel-plugin-styled-components': '^1.8.0',
        'eslint-config-xo-react': '^0.17.0',
        'eslint-plugin-react': '^7.11.1',
        jest: '^23.6.0',
        'jest-styled-components': '^6.3.1',
        'react-test-renderer': '^16.6.3',
        stylelint: '^9.8.0',
        'stylelint-config-recommended': '^2.1.0',
        'stylelint-config-styled-components': '^0.1.1',
        'stylelint-processor-styled-components': '^1.5.1',
        next: 'v7.0.2-canary.49',
        'next-server': undefined,
        xo: '^0.23.0',
        consola: '^2.2.6',
        fontfaceobserver: '^2.0.13',
        'styled-components': '^4.1.1',
      },
      dependencies: {
        'next-server': 'v7.0.2-canary.49',
        react: '^16.6.3',
        'react-dom': '^16.6.3',
      },
      xo: {
        extends: 'xo-react',
        envs: 'browser',
        esnext: true,
        ignores: [
          'test',
          'pages/_document.js',
          'pages/index.js',
          'pages/home.js',
        ],
        rules: {
          'react/no-unescaped-entities': null,
        },
      },
      jest: {
        testEnvironment: 'node',
      },
    });
  });
});

describe('getServerlessPages', () => {
  it('should gather all pages correctly', async () => {
    const dir = await genDir({
      '.next/server/pages/_app.js': 'test',
      '.next/server/pages/_error.js': 'test',
      '.next/server/app/page.js': 'test',
      '.next/server/app/favicon.ico/route.js': 'test',
    });

    const { pages, appPaths } = await getServerlessPages({
      pagesDir: path.resolve(path.join(dir, '.next/server/pages')),
      entryPath: os.tmpdir(),
      outputDirectory: os.tmpdir(),
      appPathRoutesManifest: {
        '/_not-found': '/_not-found',
        '/favicon.ico/route': '/favicon.ico',
        '/page': '/',
      },
    });

    expect(Object.keys(pages)).toEqual(['_app.js', '_error.js']);
    expect(Object.keys(appPaths)).toEqual(['favicon.ico.js', 'index.js']);
  });

  it('should use posix separators for nested App Router routes (PIPE-7285)', async () => {
    const dir = await genDir({
      '.next/server/pages/_app.js': 'test',
      '.next/server/pages/_error.js': 'test',
      '.next/server/app/page.js': 'test',
      '.next/server/app/plana/page.js': 'test',
      '.next/server/app/prueba-plana/anidada/page.js': 'test',
    });

    const { appPaths } = await getServerlessPages({
      pagesDir: path.resolve(path.join(dir, '.next/server/pages')),
      entryPath: os.tmpdir(),
      outputDirectory: os.tmpdir(),
      appPathRoutesManifest: {
        '/page': '/',
        '/plana/page': '/plana',
        '/prueba-plana/anidada/page': '/prueba-plana/anidada',
      },
    });

    expect(Object.keys(appPaths).sort()).toEqual([
      'index.js',
      'plana.js',
      'prueba-plana/anidada.js',
    ]);
  });
});

describe('normalizePrefetches', () => {
  it('should properly prefix prefetches with `__`', async () => {
    const dummyFile = new FileFsRef({ fsPath: __dirname });

    const appRscPrefetches = {
      'index.prefetch.rsc': dummyFile,
      'index/index.prefetch.rsc': dummyFile,
      'foo.prefetch.rsc': dummyFile,
      'foo/index.prefetch.rsc': dummyFile,
      'foo/bar/baz.prefetch.rsc': dummyFile,
    };

    const updatedPrefetches = normalizePrefetches(appRscPrefetches);

    expect(Object.keys(updatedPrefetches)).toEqual([
      '__index.prefetch.rsc',
      'index/index.prefetch.rsc',
      'foo.prefetch.rsc',
      'foo/index.prefetch.rsc',
      'foo/bar/baz.prefetch.rsc',
    ]);
  });
});

describe('getMaxUncompressedLambdaSize', () => {
  it.each(['bun1.x', 'bun2.x'])('should return 150 MiB for %s', runtime => {
    const size = getMaxUncompressedLambdaSize(runtime);
    expect(size).toBe(150 * 1024 * 1024);
  });

  it.each([
    'provided.al2023',
    'nodejs22.x',
  ])('should return 250 MiB for %s runtime', runtime => {
    const size = getMaxUncompressedLambdaSize(runtime);
    expect(size).toBe(250 * 1024 * 1024);
  });

  it.each([
    'bun1.x',
    'provided.al2023',
    'nodejs22.x',
  ])('should use override for %s', runtime => {
    const override = 100 * 1024 * 1024;
    process.env.MAX_UNCOMPRESSED_LAMBDA_SIZE = override.toString();
    const size = getMaxUncompressedLambdaSize(runtime);
    expect(size).toBe(override);
    delete process.env.MAX_UNCOMPRESSED_LAMBDA_SIZE;
  });
});

const MiB = 1024 * 1024;

function makePseudoFile(uncompressedSize: number): PseudoFile {
  return {
    file: undefined as unknown as FileFsRef,
    isSymlink: false,
    uncompressedSize,
  };
}

/**
 * Runs `getPageLambdaGroups` over synthetic pages where each page's entire
 * uncompressed size is carried by its compressed page entry (no shared traces),
 * so the standalone size of a route equals the number passed in.
 */
function groupPagesBySize(
  pageSizes: Record<string, number>,
  runtime = 'nodejs22.x',
  functionsConfigManifest?: Parameters<
    typeof getPageLambdaGroups
  >[0]['functionsConfigManifest'],
  experimentalAllowBundling?: boolean
) {
  const pages = Object.keys(pageSizes);
  const compressedPages: Record<string, PseudoFile> = {};
  for (const page of pages) {
    compressedPages[page] = makePseudoFile(pageSizes[page]);
  }

  return getPageLambdaGroups({
    entryPath: os.tmpdir(),
    config: {} as Config,
    functionsConfigManifest,
    pages,
    prerenderRoutes: new Set(),
    experimentalPPRRoutes: undefined,
    pageTraces: {},
    compressedPages,
    tracedPseudoLayer: {},
    initialPseudoLayer: { pseudoLayer: {}, pseudoLayerBytes: 0 },
    initialPseudoLayerUncompressed: 0,
    internalPages: [],
    nodeVersion: { runtime },
    experimentalAllowBundling,
  });
}

describe('getPageLambdaGroups maxConcurrency', () => {
  it('groups routes with the same limit', async () => {
    const groups = await groupPagesBySize(
      { 'a.js': MiB, 'b.js': MiB },
      'nodejs22.x',
      {
        version: 1,
        functions: {
          '/a': { maxConcurrency: 2 },
          '/b': { maxConcurrency: 2 },
        },
      } as Parameters<typeof getPageLambdaGroups>[0]['functionsConfigManifest']
    );

    expect(groups).toHaveLength(1);
    expect(groups[0].maxConcurrency).toBe(2);
  });

  it('does not group routes with different limits', async () => {
    const groups = await groupPagesBySize(
      { 'a.js': MiB, 'b.js': MiB },
      'nodejs22.x',
      {
        version: 1,
        functions: {
          '/a': { maxConcurrency: 2 },
          '/b': { maxConcurrency: 8 },
        },
      } as Parameters<typeof getPageLambdaGroups>[0]['functionsConfigManifest']
    );

    expect(groups).toHaveLength(2);
    expect(groups.map(group => group.maxConcurrency).sort()).toEqual([2, 8]);
  });

  it('does not add an unconfigured route to a configured group', async () => {
    const groups = await groupPagesBySize(
      { 'a.js': MiB, 'b.js': MiB },
      'nodejs22.x',
      {
        version: 1,
        functions: {
          '/a': { maxConcurrency: 2 },
        },
      } as Parameters<typeof getPageLambdaGroups>[0]['functionsConfigManifest']
    );

    expect(groups).toHaveLength(2);
    expect(groups.map(group => group.maxConcurrency)).toEqual([2, undefined]);
  });
});

describe('getPageLambdaGroups perimeter', () => {
  const perimeterA = 'pmtr_0123456789abcdefghijklmnopqr';
  const perimeterB = 'pmtr_abcdefghijklmnopqr0123456789';

  it('groups routes with the same perimeter', async () => {
    const groups = await groupPagesBySize(
      { 'a.js': MiB, 'b.js': MiB },
      'nodejs22.x',
      {
        version: 1,
        functions: {
          '/a': { perimeter: perimeterA },
          '/b': { perimeter: perimeterA },
        },
      } as Parameters<typeof getPageLambdaGroups>[0]['functionsConfigManifest']
    );

    expect(groups).toHaveLength(1);
    expect(groups[0].perimeter).toBe(perimeterA);
  });

  it('does not group routes with different perimeters', async () => {
    const groups = await groupPagesBySize(
      { 'a.js': MiB, 'b.js': MiB, 'c.js': MiB },
      'nodejs22.x',
      {
        version: 1,
        functions: {
          '/a': { perimeter: perimeterA },
          '/b': { perimeter: perimeterB },
        },
      } as Parameters<typeof getPageLambdaGroups>[0]['functionsConfigManifest']
    );

    expect(groups.map(group => group.perimeter)).toEqual([
      perimeterA,
      perimeterB,
      undefined,
    ]);
  });
});

describe('getGroupMaxUncompressedLambdaSize', () => {
  it('returns the default per-runtime limit for normal groups', () => {
    expect(getGroupMaxUncompressedLambdaSize('nodejs22.x', false)).toBe(
      250 * MiB
    );
    expect(getGroupMaxUncompressedLambdaSize('nodejs22.x', undefined)).toBe(
      250 * MiB
    );
    expect(getGroupMaxUncompressedLambdaSize('bun1.x', false)).toBe(150 * MiB);
  });

  it('returns the 5 GiB ceiling for large-function groups', () => {
    expect(getGroupMaxUncompressedLambdaSize('nodejs22.x', true)).toBe(
      5 * 1024 * MiB
    );
    expect(getGroupMaxUncompressedLambdaSize('bun1.x', true)).toBe(
      5 * 1024 * MiB
    );
  });
});

describe('getDefaultNextDeploymentId', () => {
  it('defaults from VERCEL_DEPLOYMENT_ID when skew protection is enabled', () => {
    expect(
      getDefaultNextDeploymentId({
        VERCEL_SKEW_PROTECTION_ENABLED: '1',
        VERCEL_DEPLOYMENT_ID: 'dpl_123',
      })
    ).toBe('dpl_123');
  });

  it('returns undefined when skew protection is not enabled', () => {
    expect(
      getDefaultNextDeploymentId({ VERCEL_DEPLOYMENT_ID: 'dpl_123' })
    ).toBeUndefined();
    expect(
      getDefaultNextDeploymentId({
        VERCEL_SKEW_PROTECTION_ENABLED: '0',
        VERCEL_DEPLOYMENT_ID: 'dpl_123',
      })
    ).toBeUndefined();
  });

  it('returns undefined when there is no deployment id', () => {
    expect(
      getDefaultNextDeploymentId({ VERCEL_SKEW_PROTECTION_ENABLED: '1' })
    ).toBeUndefined();
  });

  it('never overrides an explicit NEXT_DEPLOYMENT_ID', () => {
    expect(
      getDefaultNextDeploymentId({
        VERCEL_SKEW_PROTECTION_ENABLED: '1',
        VERCEL_DEPLOYMENT_ID: 'dpl_123',
        NEXT_DEPLOYMENT_ID: 'dpl_explicit',
      })
    ).toBeUndefined();
  });
});

describe('getPageLambdaGroups large functions', () => {
  it('never marks a route large when experimentalAllowBundling defers bundling', async () => {
    const groups = await groupPagesBySize(
      {
        'big-a.js': 300 * MiB,
        'small-1.js': 10 * MiB,
        'small-2.js': 10 * MiB,
        'big-b.js': 300 * MiB,
      },
      'nodejs22.x',
      undefined,
      true
    );

    // Bundling is deferred upstream, so the split is moot: nothing is measured
    // against the large ceiling, and every route stands alone as before.
    expect(groups.every(g => !g.isLargeFunctions)).toBe(true);
    expect(groups.map(g => g.pages).sort()).toEqual([
      ['big-a.js'],
      ['big-b.js'],
      ['small-1.js'],
      ['small-2.js'],
    ]);
  });

  it('emits each over-budget route as its own individual large function', async () => {
    const groups = await groupPagesBySize({
      'big-a.js': 300 * MiB,
      'small-1.js': 10 * MiB,
      'small-2.js': 10 * MiB,
      'big-b.js': 300 * MiB,
    });

    // Two individual large functions (one page each, never bundled together)
    // plus one normal group holding both small routes.
    expect(groups).toHaveLength(3);

    const large = groups.filter(g => g.isLargeFunctions);
    const normal = groups.filter(g => !g.isLargeFunctions);

    expect(large.map(g => g.pages.slice().sort()).sort()).toEqual([
      ['big-a.js'],
      ['big-b.js'],
    ]);
    expect(normal).toHaveLength(1);
    expect(normal[0].pages.slice().sort()).toEqual([
      'small-1.js',
      'small-2.js',
    ]);
  });

  it('does not bundle large routes together even when they would fit the ceiling', async () => {
    const groups = await groupPagesBySize({
      // Together only 600 MiB (well under the 5 GiB ceiling), yet each large
      // route is still emitted as its own function rather than bundled.
      'big-a.js': 300 * MiB,
      'big-b.js': 300 * MiB,
    });

    expect(groups).toHaveLength(2);
    expect(groups.every(g => g.isLargeFunctions)).toBe(true);
    expect(groups.every(g => g.pages.length === 1)).toBe(true);
  });

  it('never mixes large and normal routes in the same group', async () => {
    const groups = await groupPagesBySize({
      'big.js': 260 * MiB,
      'small.js': 50 * MiB,
    });

    expect(groups).toHaveLength(2);
    const large = groups.find(g => g.isLargeFunctions);
    const normal = groups.find(g => !g.isLargeFunctions);
    expect(large?.pages).toEqual(['big.js']);
    expect(normal?.pages).toEqual(['small.js']);
  });

  it('treats a route within the normal packing budget as normal', async () => {
    const groups = await groupPagesBySize({
      // 200 MiB is under the 225 MiB budget (250 MiB limit − 25 MiB reserved).
      'within-budget.js': 200 * MiB,
    });

    expect(groups).toHaveLength(1);
    expect(groups[0].isLargeFunctions).toBe(false);
  });

  it('treats a route over the packing budget but under the hard limit as large', async () => {
    const groups = await groupPagesBySize({
      // 240 MiB is under the 250 MiB limit but over the 225 MiB packing budget,
      // so it cannot be guaranteed to fit a normal function (once post-build
      // files are added) and is treated as large.
      'over-budget.js': 240 * MiB,
    });

    expect(groups).toHaveLength(1);
    expect(groups[0].isLargeFunctions).toBe(true);
  });
});

describe('detectLambdaLimitExceeding with large functions', () => {
  function makeGroup(opts: {
    pages: string[];
    uncompressed: number;
    isLargeFunctions: boolean;
  }): LambdaGroup {
    return {
      pages: opts.pages,
      isPrerenders: false,
      isExperimentalPPR: false,
      isApiLambda: false,
      isLargeFunctions: opts.isLargeFunctions,
      pseudoLayer: {},
      pseudoLayerBytes: 0,
      pseudoLayerUncompressedBytes: opts.uncompressed,
    };
  }

  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    logSpy.mockRestore();
  });

  function loggedOutput(): string {
    return logSpy.mock.calls.map(call => call.join(' ')).join('\n');
  }

  it('does not warn for a large-function group within the 5 GiB ceiling', async () => {
    const size = 1 * 1024 * MiB; // 1 GiB — over 250 MiB but under 5 GiB
    await detectLambdaLimitExceeding(
      [
        makeGroup({
          pages: ['big.js'],
          uncompressed: size,
          isLargeFunctions: true,
        }),
      ],
      { 'big.js': makePseudoFile(size) },
      'nodejs22.x'
    );
    expect(loggedOutput()).not.toContain('size was exceeded');
  });

  it('warns for a normal group of the same size', async () => {
    const size = 1 * 1024 * MiB; // 1 GiB — over the 250 MiB default limit
    await detectLambdaLimitExceeding(
      [
        makeGroup({
          pages: ['big.js'],
          uncompressed: size,
          isLargeFunctions: false,
        }),
      ],
      { 'big.js': makePseudoFile(size) },
      'nodejs22.x'
    );
    expect(loggedOutput()).toContain('size was exceeded');
  });

  it('still reports per-function sizes for a large group under NEXT_DEBUG_FUNCTION_SIZE', async () => {
    process.env.NEXT_DEBUG_FUNCTION_SIZE = '1';
    const size = 1 * 1024 * MiB;

    try {
      await detectLambdaLimitExceeding(
        [
          makeGroup({
            pages: ['big.js'],
            uncompressed: size,
            isLargeFunctions: true,
          }),
        ],
        { 'big.js': makePseudoFile(size) },
        'nodejs22.x'
      );
    } finally {
      delete process.env.NEXT_DEBUG_FUNCTION_SIZE;
    }

    // The group is within its ceiling, so this is informational rather than a
    // warning — the integration tests rely on this to assert size diagnostics.
    const output = loggedOutput();
    expect(output).toContain('Serverless function size info');
    expect(output).toContain("Serverless Function's page: big.js");
    expect(output).not.toContain('size was exceeded');
  });
});

describe('createPseudoLayer', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vercel-next-pseudo-'));
  });

  afterEach(async () => {
    await fs.remove(tmpDir);
  });

  it('computes sizes for FileFsRef without calling toStream', async () => {
    const regularPath = path.join(tmpDir, 'chunk.js');
    const emptyPath = path.join(tmpDir, 'empty.js');
    const regularContent = Buffer.from('console.log("hello 🚀");\n');
    await fs.writeFile(regularPath, regularContent);
    await fs.writeFile(emptyPath, '');

    const regularRef = await FileFsRef.fromFsPath({ fsPath: regularPath });
    const emptyRef = await FileFsRef.fromFsPath({ fsPath: emptyPath });
    const regularSpy = vi.spyOn(regularRef, 'toStream');
    const emptySpy = vi.spyOn(emptyRef, 'toStream');

    const result = await createPseudoLayer({
      'chunk.js': regularRef,
      'empty.js': emptyRef,
    });

    expect(regularSpy).not.toHaveBeenCalled();
    expect(emptySpy).not.toHaveBeenCalled();
    expect(result.pseudoLayerBytes).toBe(regularContent.byteLength);
    expect(result.pseudoLayer['chunk.js']).toEqual({
      file: regularRef,
      isSymlink: false,
      uncompressedSize: regularContent.byteLength,
    });
    expect(result.pseudoLayer['empty.js']).toEqual({
      file: emptyRef,
      isSymlink: false,
      uncompressedSize: 0,
    });
  });

  it('follows symlinks via stat when FileFsRef has a non-symlink mode', async () => {
    const targetPath = path.join(tmpDir, 'target.txt');
    const linkPath = path.join(tmpDir, 'link-as-file.txt');
    const content = Buffer.from('target payload bytes');
    await fs.writeFile(targetPath, content);
    await fs.symlink(targetPath, linkPath);

    // Default mode is 0o100644 (not S_IFLNK), matching callers that pass fsPath only.
    const ref = new FileFsRef({ fsPath: linkPath });
    const toStreamSpy = vi.spyOn(ref, 'toStream');

    const result = await createPseudoLayer({ 'link-as-file.txt': ref });

    expect(toStreamSpy).not.toHaveBeenCalled();
    expect(result.pseudoLayerBytes).toBe(content.byteLength);
    expect(result.pseudoLayer['link-as-file.txt']).toEqual({
      file: ref,
      isSymlink: false,
      uncompressedSize: content.byteLength,
    });
  });

  it('handles symlinks and FileBlob entries without calling toStream', async () => {
    const targetPath = path.join(tmpDir, 'target.js');
    const linkPath = path.join(tmpDir, 'link.js');
    await fs.writeFile(targetPath, 'export default 1;\n');
    await fs.symlink('./target.js', linkPath);

    const symlinkRef = new FileFsRef({
      fsPath: linkPath,
      mode: (await fs.lstat(linkPath)).mode,
    });
    const stringBlob = new FileBlob({ data: 'hello 🚀' });
    const bufferBlob = new FileBlob({ data: Buffer.from([1, 2, 3, 4, 5]) });

    const symlinkSpy = vi.spyOn(symlinkRef, 'toStream');
    const stringBlobSpy = vi.spyOn(stringBlob, 'toStream');
    const bufferBlobSpy = vi.spyOn(bufferBlob, 'toStream');

    const result = await createPseudoLayer({
      'link.js': symlinkRef,
      'string.txt': stringBlob,
      'buffer.bin': bufferBlob,
    });

    expect(symlinkSpy).not.toHaveBeenCalled();
    expect(stringBlobSpy).not.toHaveBeenCalled();
    expect(bufferBlobSpy).not.toHaveBeenCalled();

    const expectedStringBytes = Buffer.byteLength('hello 🚀', 'utf8');
    expect(expectedStringBytes).toBe(10);
    expect(result.pseudoLayerBytes).toBe(expectedStringBytes + 5);
    expect(result.pseudoLayer['link.js']).toEqual({
      file: symlinkRef,
      isSymlink: true,
      symlinkTarget: './target.js',
    });
    expect(result.pseudoLayer['string.txt']).toEqual({
      file: stringBlob,
      isSymlink: false,
      uncompressedSize: expectedStringBytes,
    });
    expect(result.pseudoLayer['buffer.bin']).toEqual({
      file: bufferBlob,
      isSymlink: false,
      uncompressedSize: 5,
    });
  });

  it('falls back to streaming for FileRef entries', async () => {
    const payload = Buffer.from('remote file bytes');
    const fileRef = new FileRef({ digest: 'sha:deadbeef' });
    const toStreamSpy = vi
      .spyOn(fileRef, 'toStream')
      .mockReturnValue(Readable.from([payload]));

    const result = await createPseudoLayer({ 'remote.bin': fileRef });

    expect(toStreamSpy).toHaveBeenCalledTimes(1);
    expect(result.pseudoLayerBytes).toBe(payload.byteLength);
    expect(result.pseudoLayer['remote.bin']).toEqual({
      file: fileRef,
      isSymlink: false,
      uncompressedSize: payload.byteLength,
    });
  });
});
