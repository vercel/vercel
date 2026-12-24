import type {
  Route,
  RouteWithHandle as Handler,
  RouteWithSrc as Source,
} from '@vercel/routing-utils';
import minimatch from 'minimatch';
import { extname, join } from 'path';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import type { PackageJson } from '@vercel/build-utils';
import {
  detectBuilders,
  detectOutputDirectory,
  detectApiDirectory,
  detectApiExtensions,
} from '../src';
import { REGEX_NON_VERCEL_PLATFORM_FILES } from '../src/detect-builders';
import { inferBuilderRuntimeFromFramework } from '@vercel-internals/runtimes/framework';
import type { Options } from '../src/detect-builders';

/**
 * calls `detectBuilders`, smooths over `builders` return type, throws when `errors` has a value
 */
async function invokeDetectBuildersAndThrow(
  files: string[],
  pkg?: PackageJson | undefined | null,
  options: Options = {}
) {
  const {
    builders,
    errors,
    warnings,
    defaultRoutes,
    redirectRoutes,
    rewriteRoutes,
    errorRoutes,
  } = await detectBuilders(files, pkg, options);

  if (errors) {
    throw new Error(`Error(s) from detectBuilders: ${errors.join('; ')}`);
  }

  return {
    builders: builders || [],
    warnings: warnings || [],
    defaultRoutes: defaultRoutes || [],
    redirectRoutes: redirectRoutes || [],
    rewriteRoutes: rewriteRoutes || [],
    errorRoutes: errorRoutes || [],
  };
}

/**
 * calls `detectBuilders`, smooths over `builders` and `errors` types
 */
async function invokeDetectBuilders(
  files: string[],
  pkg?: PackageJson | undefined | null,
  options: Options = {}
) {
  const {
    builders,
    errors,
    warnings,
    defaultRoutes,
    redirectRoutes,
    rewriteRoutes,
    errorRoutes,
  } = await detectBuilders(files, pkg, options);

  return {
    builders: builders || [],
    errors: errors || [],
    warnings,
    defaultRoutes,
    redirectRoutes,
    rewriteRoutes,
    errorRoutes,
  };
}

/**
 * Replace matched redirects, similar to how it works with `now-proxy` in production.
 */
function createReplaceLocation(redirectRoutes: Route[] | null) {
  const redirectSources = (redirectRoutes || []) as Source[];
  return (filePath: string): string | null => {
    for (const r of redirectSources) {
      const m = new RegExp(r.src).exec(filePath);
      if (m && r.headers) {
        const match = m[1] || '';
        return r.headers['Location'].replace('$1', match);
      }
    }
    return null;
  };
}

describe('Test `detectBuilders`', () => {
  it('should never select now.json src', async () => {
    const files = ['docs/index.md', 'mkdocs.yml', 'now.json'];
    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      projectSettings: {
        buildCommand: 'mkdocs build',
        outputDirectory: 'site',
      },
    });

    expect(builders).toHaveLength(1);
    expect(builders[0].src).not.toBe('now.json');
  });

  it('package.json + no build', async () => {
    const pkg = { dependencies: { next: '9.0.0' } };
    const files = ['package.json', 'pages/index.js', 'public/index.html'];
    const { builders, errors } = await invokeDetectBuilders(files, pkg);
    expect(builders).toHaveLength(0);
    expect(errors.length).toBe(1);
  });

  it('package.json + no build + next', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      dependencies: { next: '9.0.0' },
    };
    const files = ['package.json', 'pages/index.js'];
    const { builders } = await invokeDetectBuildersAndThrow(files, pkg);
    expect(builders[0].use).toBe('@vercel/next');
  });

  it('package.json + no build + next', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      devDependencies: { next: '9.0.0' },
    };
    const files = ['package.json', 'pages/index.js'];
    const { builders } = await invokeDetectBuildersAndThrow(files, pkg);
    expect(builders[0].use).toBe('@vercel/next');
  });

  it('package.json + no build', async () => {
    const pkg = {};
    const files = ['package.json'];
    const { builders, errors } = await invokeDetectBuilders(files, pkg);
    expect(builders).toHaveLength(0);
    expect(errors.length).toBe(1);
  });

  it('static file', async () => {
    const files = ['index.html'];
    const { builders } = await invokeDetectBuildersAndThrow(files);
    expect(builders).toHaveLength(0);
  });

  it('no package.json + public', async () => {
    const files = ['api/users.js', 'public/index.html'];
    const { builders } = await invokeDetectBuildersAndThrow(files);
    expect(builders[1].use).toBe('@vercel/static');
  });

  it('no package.json + no build + raw static + api', async () => {
    const files = ['api/users.js', 'index.html'];
    const { builders } = await invokeDetectBuildersAndThrow(files);
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].src).toBe('api/users.js');
    expect(builders[1].use).toBe('@vercel/static');
    expect(builders[1].src).toBe(REGEX_NON_VERCEL_PLATFORM_FILES);
    expect(builders.length).toBe(2);
  });

  it('package.json + no build + root + api', async () => {
    const files = ['index.html', 'api/[endpoint].js', 'static/image.png'];
    const { builders } = await invokeDetectBuildersAndThrow(files);
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].src).toBe('api/[endpoint].js');
    expect(builders[1].use).toBe('@vercel/static');
    expect(builders[1].src).toBe(REGEX_NON_VERCEL_PLATFORM_FILES);
    expect(builders.length).toBe(2);
  });

  it('api + ignore files', async () => {
    const files = [
      'api/_utils/handler.js',
      'api/[endpoint]/.helper.js',
      'api/[endpoint]/[id].js',
    ];

    const { builders } = await invokeDetectBuildersAndThrow(files);
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].src).toBe('api/[endpoint]/[id].js');
    expect(builders.length).toBe(1);
  });

  it('api + next + public', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      devDependencies: { next: '9.0.0' },
    };
    const files = ['package.json', 'api/endpoint.js', 'public/index.html'];

    const { builders } = await invokeDetectBuildersAndThrow(files, pkg);
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].src).toBe('api/endpoint.js');
    expect(builders[1].use).toBe('@vercel/next');
    expect(builders[1].src).toBe('package.json');
    expect(builders.length).toBe(2);
  });

  it('api + next + raw static', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      devDependencies: { next: '9.0.0' },
    };
    const files = ['package.json', 'api/endpoint.js', 'index.html'];

    const { builders } = await invokeDetectBuildersAndThrow(files, pkg);
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].src).toBe('api/endpoint.js');
    expect(builders[1].use).toBe('@vercel/next');
    expect(builders[1].src).toBe('package.json');
    expect(builders.length).toBe(2);
  });

  it('api + raw static', async () => {
    const files = ['api/endpoint.js', 'index.html', 'favicon.ico'];

    const { builders } = await invokeDetectBuildersAndThrow(files);
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].src).toBe('api/endpoint.js');
    expect(builders[1].use).toBe('@vercel/static');
    expect(builders[1].src).toBe(REGEX_NON_VERCEL_PLATFORM_FILES);
    expect(builders.length).toBe(2);
  });

  it('api + public', async () => {
    const files = [
      'api/endpoint.js',
      'public/index.html',
      'public/favicon.ico',
      'README.md',
    ];

    const { builders } = await invokeDetectBuildersAndThrow(files);
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].src).toBe('api/endpoint.js');
    expect(builders[1].use).toBe('@vercel/static');
    expect(builders[1].src).toBe('public/**/*');
    expect(builders.length).toBe(2);
  });

  it('framework + public with experimental backends', async () => {
    const previousExperimentalBackends =
      process.env.VERCEL_EXPERIMENTAL_BACKENDS;
    process.env.VERCEL_EXPERIMENTAL_BACKENDS = '1';

    try {
      const files = ['package.json', 'public/logo.svg'];
      const pkg = {
        dependencies: { hono: '4.10.1' },
      };

      const { builders } = await invokeDetectBuildersAndThrow(files, pkg, {
        projectSettings: {
          framework: 'hono',
        },
      });

      expect(builders.length).toBe(2);
      expect(builders[0].use).toBe('@vercel/static');
      expect(builders[0].src).toBe('public/**/*');
      expect(builders[1].use).toBe('@vercel/backends');
    } finally {
      if (previousExperimentalBackends === undefined) {
        delete process.env.VERCEL_EXPERIMENTAL_BACKENDS;
      } else {
        process.env.VERCEL_EXPERIMENTAL_BACKENDS = previousExperimentalBackends;
      }
    }
  });

  it('api go with test files', async () => {
    const files = [
      'api/index.go',
      'api/index_test.go',
      'api/test.go',
      'api/testing_another.go',
      'api/readme.md',
      'api/config/staging.go',
      'api/config/staging_test.go',
      'api/config/production.go',
      'api/config/production_test.go',
      'api/src/controllers/health.go',
      'api/src/controllers/user.module.go',
      'api/src/controllers/user.module_test.go',
    ];

    const { builders } = await invokeDetectBuildersAndThrow(files);
    expect(builders.length).toBe(7);
    expect(builders.some(b => b.src!.endsWith('_test.go'))).toBe(false);
  });

  it('just public', async () => {
    const files = ['public/index.html', 'public/favicon.ico', 'README.md'];

    const { builders } = await invokeDetectBuildersAndThrow(files);
    expect(builders[0].src).toBe('public/**/*');
    expect(builders.length).toBe(1);
  });

  it('next + public', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      devDependencies: { next: '9.0.0' },
    };
    const files = ['package.json', 'public/index.html', 'README.md'];

    const { builders } = await invokeDetectBuildersAndThrow(files, pkg);
    expect(builders[0].use).toBe('@vercel/next');
    expect(builders[0].src).toBe('package.json');
    expect(builders.length).toBe(1);
  });

  it('nuxt', async () => {
    const pkg = {
      scripts: { build: 'nuxt build' },
      dependencies: { nuxt: '2.8.1' },
    };
    const files = ['package.json', 'pages/index.js'];

    const { builders } = await invokeDetectBuildersAndThrow(files, pkg);
    expect(builders[0].use).toBe('@vercel/static-build');
    expect(builders[0].src).toBe('package.json');
    expect(builders.length).toBe(1);
  });

  it('nuxt + tag canary', async () => {
    const pkg = {
      scripts: { build: 'nuxt build' },
      dependencies: { nuxt: '2.8.1' },
    };
    const files = ['package.json', 'pages/index.js'];

    const { builders } = await invokeDetectBuildersAndThrow(files, pkg, {
      tag: 'canary',
    });
    expect(builders[0].use).toBe('@vercel/static-build@canary');
    expect(builders[0].src).toBe('package.json');
    expect(builders.length).toBe(1);
  });

  it('package.json with no build + api', async () => {
    const pkg = { dependencies: { next: '9.0.0' } };
    const files = ['package.json', 'api/[endpoint].js'];

    const { builders } = await invokeDetectBuildersAndThrow(files, pkg);
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].src).toBe('api/[endpoint].js');
    expect(builders.length).toBe(1);
  });

  it('package.json with no build + public directory', async () => {
    const pkg = { dependencies: { next: '9.0.0' } };
    const files = ['package.json', 'public/index.html'];

    const { builders, errors } = await invokeDetectBuilders(files, pkg);
    expect(builders).toHaveLength(0);
    expect(errors.length).toBe(1);
  });

  it('no package.json + api', async () => {
    const files = ['api/[endpoint].js', 'api/[endpoint]/[id].js'];

    const { builders } = await invokeDetectBuildersAndThrow(files);
    expect(builders.length).toBe(2);
  });

  it('no package.json + no api', async () => {
    const files = ['index.html'];

    const { builders } = await invokeDetectBuildersAndThrow(files);
    expect(builders).toHaveLength(0);
  });

  it('package.json + api + canary', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      dependencies: { next: '9.0.0' },
    };
    const files = [
      'pages/index.js',
      'api/[endpoint].js',
      'api/[endpoint]/[id].js',
    ];

    const { builders } = await invokeDetectBuildersAndThrow(files, pkg, {
      tag: 'canary',
    });
    expect(builders[0].use).toBe('@vercel/node@canary');
    expect(builders[1].use).toBe('@vercel/node@canary');
    expect(builders[2].use).toBe('@vercel/next@canary');
    expect(builders.length).toBe(3);
  });

  it('package.json + api + latest', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      dependencies: { next: '9.0.0' },
    };
    const files = [
      'pages/index.js',
      'api/[endpoint].js',
      'api/[endpoint]/[id].js',
    ];

    const { builders } = await invokeDetectBuildersAndThrow(files, pkg, {
      tag: 'latest',
    });
    expect(builders[0].use).toBe('@vercel/node@latest');
    expect(builders[1].use).toBe('@vercel/node@latest');
    expect(builders[2].use).toBe('@vercel/next@latest');
    expect(builders.length).toBe(3);
  });

  it('package.json + api + random tag', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      dependencies: { next: '9.0.0' },
    };
    const files = [
      'pages/index.js',
      'api/[endpoint].js',
      'api/[endpoint]/[id].js',
    ];

    const { builders } = await invokeDetectBuildersAndThrow(files, pkg, {
      tag: 'haha',
    });
    expect(builders[0].use).toBe('@vercel/node@haha');
    expect(builders[1].use).toBe('@vercel/node@haha');
    expect(builders[2].use).toBe('@vercel/next@haha');
    expect(builders.length).toBe(3);
  });

  it('next.js pages/api + api', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      dependencies: { next: '9.0.0' },
    };
    const files = ['api/user.js', 'pages/api/user.js'];

    const { warnings, builders } = await invokeDetectBuildersAndThrow(
      files,
      pkg
    );

    expect(warnings[0]).toBeDefined();
    expect(warnings[0].code).toBe('conflicting_files');
    expect(builders.length).toBe(2);
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[1].use).toBe('@vercel/next');
  });

  it('many static files + one api file', async () => {
    const files = Array.from({ length: 5000 }).map((_, i) => `file${i}.html`);
    files.push('api/index.ts');
    const { builders } = await invokeDetectBuildersAndThrow(files);

    expect(builders.length).toBe(2);
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].src).toBe('api/index.ts');
    expect(builders[1].use).toBe('@vercel/static');
    expect(builders[1].src).toBe(REGEX_NON_VERCEL_PLATFORM_FILES);
  });

  it('functions with nextjs', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      dependencies: { next: '9.0.0' },
    };
    const functions = {
      'pages/api/teams/**': {
        memory: 128,
        maxDuration: 10,
      },
    };
    const files = [
      'package.json',
      'pages/index.js',
      'pages/api/teams/members.ts',
    ];
    const { builders } = await invokeDetectBuildersAndThrow(files, pkg, {
      functions,
    });

    expect(builders.length).toBe(1);
    expect(builders[0]).toEqual({
      src: 'package.json',
      use: '@vercel/next',
      config: {
        zeroConfig: true,
        functions: {
          'pages/api/teams/**': {
            memory: 128,
            maxDuration: 10,
          },
        },
      },
    });
  });

  it('passes entrypoint functions config through to Python framework builders', async () => {
    const functions = {
      'app/main.py': {
        memory: 512,
        maxDuration: 30,
      },
    };

    const { builders } = await invokeDetectBuildersAndThrow(
      ['pyproject.toml', 'app/main.py'],
      null,
      {
        functions,
        projectSettings: { framework: 'fastapi' },
      }
    );

    expect(builders).toContainEqual({
      src: '<detect>',
      use: '@vercel/python',
      config: {
        zeroConfig: true,
        framework: 'fastapi',
        functions,
      },
    });
  });

  it('builds `api/**/*.rs` functions zero-config without a framework', async () => {
    const files = ['Cargo.toml', 'api/hello.rs'];

    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      projectSettings: { framework: null },
    });

    expect(builders).toContainEqual({
      src: 'api/hello.rs',
      use: '@vercel/rust',
      config: {
        zeroConfig: true,
      },
    });
    expect(builders).not.toContainEqual(
      expect.objectContaining({ src: 'src/main.rs' })
    );
  });

  it('uses the Rust runtime preset for the rust framework', async () => {
    const files = ['Cargo.toml', 'src/main.rs', 'api/handler.rs'];

    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      projectSettings: { framework: 'rust' },
    });

    expect(builders).toEqual([
      {
        src: 'src/main.rs',
        use: '@vercel/rust',
        config: {
          zeroConfig: true,
          framework: 'rust',
        },
      },
    ]);
  });

  it('keeps the Rust runtime preset when a custom build command is set', async () => {
    const files = ['Cargo.toml', 'src/main.rs'];

    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      projectSettings: {
        framework: 'rust',
        buildCommand: './scripts/codegen.sh',
      },
    });

    expect(builders).toEqual([
      {
        src: 'src/main.rs',
        use: '@vercel/rust',
        config: {
          zeroConfig: true,
          framework: 'rust',
          buildCommand: './scripts/codegen.sh',
        },
      },
    ]);
  });

  it('uses static-build for the rust framework with an explicit output directory', async () => {
    // e.g. a wasm frontend built with Trunk.
    const files = ['Cargo.toml', 'index.html', 'src/main.rs'];

    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      projectSettings: {
        framework: 'rust',
        buildCommand: 'trunk build',
        outputDirectory: 'dist',
      },
    });

    expect(builders).toHaveLength(1);
    expect(builders[0]).toEqual({
      src: 'Cargo.toml',
      use: '@vercel/static-build',
      config: {
        zeroConfig: true,
        framework: 'rust',
        buildCommand: 'trunk build',
        outputDirectory: 'dist',
      },
    });
  });

  it('keeps Rust api builders on the static-output path', async () => {
    const functions = {
      'api/handler.rs': {
        memory: 512,
      },
    };
    const files = ['Cargo.toml', 'api/handler.rs', 'index.html', 'src/main.rs'];

    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      functions,
      projectSettings: {
        framework: 'rust',
        buildCommand: 'trunk build',
        outputDirectory: 'dist',
      },
    });

    expect(builders).toContainEqual({
      src: 'api/handler.rs',
      use: '@vercel/rust',
      config: {
        zeroConfig: true,
        functions,
      },
    });
    expect(builders).toContainEqual(
      expect.objectContaining({
        src: 'Cargo.toml',
        use: '@vercel/static-build',
      })
    );
  });

  it('serves prebuilt Rust static output without a build command', async () => {
    const files = ['Cargo.toml', 'dist/index.html', 'src/main.rs'];

    const { builders, defaultRoutes } = await invokeDetectBuildersAndThrow(
      files,
      null,
      {
        projectSettings: {
          framework: 'rust',
          outputDirectory: 'dist',
        },
      }
    );

    expect(builders).toEqual([
      {
        src: 'dist/**/*',
        use: '@vercel/static',
        config: {
          zeroConfig: true,
          outputDirectory: 'dist',
        },
      },
    ]);
    expect(defaultRoutes).toEqual([{ src: '/(.*)', dest: '/dist/$1' }]);
  });

  describe('Rust buildpack builders', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    const publicBuilder = {
      src: 'public/**/*',
      use: '@vercel/static',
      config: { zeroConfig: true, outputDirectory: 'public' },
    };

    const buildpackBuilder = {
      src: '<detect>',
      use: '@vercel/container',
      config: {
        zeroConfig: true,
        framework: 'rust',
        buildpack: 'rust',
      },
    };

    it('routes the rust framework through the container buildpack builder when enabled', async () => {
      vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_RUST', '1');
      const { builders } = await invokeDetectBuildersAndThrow(
        ['Cargo.toml', 'Cargo.lock', 'src/main.rs'],
        null,
        {
          projectSettings: { framework: 'rust' },
        }
      );

      expect(builders).toEqual([publicBuilder, buildpackBuilder]);
    });

    it('routes a [[bin]]-only project without src/main.rs to the buildpack', async () => {
      vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_RUST', '1');
      const { builders } = await invokeDetectBuildersAndThrow(
        ['Cargo.toml', 'Cargo.lock', 'src/bin/server.rs'],
        null,
        {
          projectSettings: { framework: 'rust' },
        }
      );

      expect(builders).toEqual([publicBuilder, buildpackBuilder]);
    });

    it.each([
      ['no Cargo.toml at all', ['src/main.rs']],
      [
        'a Cargo.toml only below the root',
        ['src/main.rs', 'server/Cargo.toml'],
      ],
      ['a Cargo.lock but no Cargo.toml', ['src/main.rs', 'Cargo.lock']],
    ])('keeps the legacy Rust builder when the flag is on but the project has %s', async (_, files) => {
      vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_RUST', '1');
      const { builders } = await invokeDetectBuildersAndThrow(files, null, {
        projectSettings: { framework: 'rust' },
      });

      expect(builders).toEqual([
        {
          src: 'src/main.rs',
          use: '@vercel/rust',
          config: {
            zeroConfig: true,
            framework: 'rust',
          },
        },
      ]);
    });

    it.each([
      undefined,
      '0',
      'true',
    ])('keeps src/main.rs on the legacy Rust builder when the flag is %s', async flag => {
      vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_RUST', flag);
      const { builders } = await invokeDetectBuildersAndThrow(
        ['Cargo.toml', 'src/main.rs'],
        null,
        {
          projectSettings: { framework: 'rust' },
        }
      );

      expect(builders).toEqual([
        {
          src: 'src/main.rs',
          use: '@vercel/rust',
          config: {
            zeroConfig: true,
            framework: 'rust',
          },
        },
      ]);
    });

    it.each([
      undefined,
      '0',
      '1',
    ])('keeps framework-null api Rust functions on the legacy builder when the flag is %s', async flag => {
      // `api/**/*.rs` handlers are `vercel_runtime` functions, never HTTP
      // servers: they stay on `@vercel/rust` regardless of the flag.
      vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_RUST', flag);
      const { builders } = await invokeDetectBuildersAndThrow(
        ['Cargo.toml', 'api/hello.rs', 'api/users/[id].rs'],
        null,
        {
          projectSettings: { framework: null },
        }
      );

      expect(builders).toContainEqual({
        src: 'api/hello.rs',
        use: '@vercel/rust',
        config: { zeroConfig: true },
      });
      expect(builders).toContainEqual({
        src: 'api/users/[id].rs',
        use: '@vercel/rust',
        config: { zeroConfig: true },
      });
      expect(
        builders.some(builder => builder.use === '@vercel/container')
      ).toBe(false);
    });

    it('folds api Rust files into the buildpack build and keeps other api runtimes as functions', async () => {
      // The `rust` preset opts out of the `@vercel/rust` api runtime
      // (`ignoreRuntimes`): with the buildpack enabled, Rust files under
      // `api/` belong to the server image, as they did to the preset's
      // whole-app build before. Other languages still build as functions.
      vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_RUST', '1');
      const { builders } = await invokeDetectBuildersAndThrow(
        ['Cargo.toml', 'src/main.rs', 'api/handler.rs', 'api/hello.py'],
        null,
        {
          projectSettings: { framework: 'rust' },
        }
      );

      expect(builders).toEqual([
        {
          src: 'api/hello.py',
          use: '@vercel/python',
          config: { zeroConfig: true },
        },
        publicBuilder,
        buildpackBuilder,
      ]);
    });

    it('keeps Rust static output on static-build when the flag is on', async () => {
      // A Trunk/wasm frontend deploys files, not a server: the buildpack
      // must not claim it even though Cargo.toml sits at the root.
      vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_RUST', '1');
      const { builders } = await invokeDetectBuildersAndThrow(
        ['Cargo.toml', 'index.html', 'src/main.rs', 'api/handler.rs'],
        null,
        {
          projectSettings: {
            framework: 'rust',
            buildCommand: 'trunk build',
            outputDirectory: 'dist',
          },
        }
      );

      expect(builders).toEqual([
        {
          src: 'api/handler.rs',
          use: '@vercel/rust',
          config: { zeroConfig: true },
        },
        {
          src: 'Cargo.toml',
          use: '@vercel/static-build',
          config: {
            zeroConfig: true,
            framework: 'rust',
            buildCommand: 'trunk build',
            outputDirectory: 'dist',
          },
        },
      ]);
    });

    it('does not add a public/ static build for the legacy Rust builder', async () => {
      const { builders } = await invokeDetectBuildersAndThrow(
        ['Cargo.toml', 'src/main.rs', 'public/logo.svg'],
        null,
        {
          projectSettings: { framework: 'rust' },
        }
      );

      expect(builders).toEqual([
        {
          src: 'src/main.rs',
          use: '@vercel/rust',
          config: {
            zeroConfig: true,
            framework: 'rust',
          },
        },
      ]);
    });

    it('does not route Rust to the buildpack on the Ruby flag', async () => {
      vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_RUBY', '1');
      const { builders } = await invokeDetectBuildersAndThrow(
        ['Cargo.toml', 'src/main.rs'],
        null,
        {
          projectSettings: { framework: 'rust' },
        }
      );

      expect(builders).toEqual([
        {
          src: 'src/main.rs',
          use: '@vercel/rust',
          config: {
            zeroConfig: true,
            framework: 'rust',
          },
        },
      ]);
    });
  });

  describe('Ruby framework builders', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('routes a Gemfile alone through the container buildpack builder when enabled', async () => {
      vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_RUBY', '1');
      const { builders } = await invokeDetectBuildersAndThrow(
        ['Gemfile'],
        null,
        {
          projectSettings: { framework: 'ruby' },
        }
      );

      expect(builders).toEqual([
        {
          src: '<detect>',
          use: '@vercel/container',
          config: {
            zeroConfig: true,
            framework: 'ruby',
            buildpack: 'ruby',
          },
        },
      ]);
    });

    it.each([
      ['no Gemfile at all', ['config.ru', 'api/date.rb']],
      ['a Gemfile only below the root', ['config.ru', 'api/Gemfile']],
      ['a Gemfile.lock but no Gemfile', ['config.ru', 'Gemfile.lock']],
    ])('keeps the legacy Ruby builder when the flag is on but the project has %s', async (_, files) => {
      // The buildpack needs its project marker at the root; without one
      // the legacy runtime keeps building exactly as before the flag.
      vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_RUBY', '1');
      const { builders } = await invokeDetectBuildersAndThrow(files, null, {
        projectSettings: { framework: 'ruby' },
      });

      expect(builders).toEqual([
        {
          src: 'config.ru',
          use: '@vercel/ruby',
          config: {
            zeroConfig: true,
            framework: 'ruby',
          },
        },
      ]);
    });

    it.each([
      undefined,
      '0',
      'true',
    ])('keeps config.ru on the legacy Ruby builder when the flag is %s', async flag => {
      vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_RUBY', flag);
      const { builders } = await invokeDetectBuildersAndThrow(
        ['Gemfile', 'config.ru'],
        null,
        {
          projectSettings: { framework: 'ruby' },
        }
      );

      expect(builders).toEqual([
        {
          src: 'config.ru',
          use: '@vercel/ruby',
          config: {
            zeroConfig: true,
            framework: 'ruby',
          },
        },
      ]);
    });

    it.each([
      undefined,
      '0',
      '1',
    ])('keeps framework-null api Ruby files on the legacy builder when the flag is %s', async flag => {
      vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_RUBY', flag);
      const { builders } = await invokeDetectBuildersAndThrow(
        ['Gemfile', 'api/date.rb'],
        null,
        {
          projectSettings: { framework: null },
        }
      );

      expect(builders).toContainEqual({
        src: 'api/date.rb',
        use: '@vercel/ruby',
        config: { zeroConfig: true },
      });
      expect(
        builders.some(builder => builder.use === '@vercel/container')
      ).toBe(false);
    });

    it('folds api Ruby files into the buildpack build and keeps other api runtimes as functions', async () => {
      // The `ruby` preset opts out of the `@vercel/ruby` api runtime
      // (`ignoreRuntimes`): with the buildpack enabled, Ruby files under
      // `api/` belong to the Rack application image. Other languages under
      // `api/` still build as functions next to the container.
      vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_RUBY', '1');
      const { builders } = await invokeDetectBuildersAndThrow(
        ['Gemfile', 'config.ru', 'api/date.rb', 'api/hello.py'],
        null,
        {
          projectSettings: { framework: 'ruby' },
        }
      );

      expect(builders).toEqual([
        {
          src: 'api/hello.py',
          use: '@vercel/python',
          config: { zeroConfig: true },
        },
        {
          src: '<detect>',
          use: '@vercel/container',
          config: {
            zeroConfig: true,
            framework: 'ruby',
            buildpack: 'ruby',
          },
        },
      ]);
    });
  });

  describe('Go framework builders', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    // `public/` is served as static files in front of the Go server, with
    // `@vercel/go` and with the Go buildpack alike.
    const publicBuilder = {
      src: 'public/**/*',
      use: '@vercel/static',
      config: { zeroConfig: true, outputDirectory: 'public' },
    };

    const goBuilder = (config: Record<string, unknown> = {}) => ({
      src: 'index.go',
      use: '@vercel/go',
      config: { zeroConfig: true, framework: 'go', ...config },
    });

    const buildpackBuilder = {
      src: '<detect>',
      use: '@vercel/container',
      config: { zeroConfig: true, framework: 'go', buildpack: 'go' },
    };

    it.each([
      ['a root main.go', ['go.mod', 'main.go', 'public/logo.svg']],
      [
        'several cmd packages',
        ['go.mod', 'go.sum', 'cmd/api/main.go', 'cmd/worker/main.go'],
      ],
      [
        'a cmd/server package',
        ['go.mod', 'cmd/server/main.go', 'internal/server/server.go'],
      ],
    ])('routes a standalone Go server with %s through the container buildpack builder when enabled', async (_, files) => {
      vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_GO', '1');
      const { builders } = await invokeDetectBuildersAndThrow(files, null, {
        projectSettings: { framework: 'go' },
      });

      expect(builders).toEqual([publicBuilder, buildpackBuilder]);
    });

    it.each([
      undefined,
      '0',
      'true',
    ])('keeps a standalone Go server on @vercel/go when the flag is %s', async flag => {
      vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_GO', flag);
      const { builders } = await invokeDetectBuildersAndThrow(
        ['go.mod', 'main.go'],
        null,
        { projectSettings: { framework: 'go' } }
      );

      expect(builders).toEqual([publicBuilder, goBuilder()]);
    });

    it.each([
      ['no go.mod at all', ['main.go']],
      ['a go.mod only below the root', ['main.go', 'backend/go.mod']],
      ['a go.work but no go.mod', ['main.go', 'go.work']],
    ])('keeps @vercel/go when the flag is on but the project has %s', async (_, files) => {
      // The buildpack needs its project marker at the root; without one
      // `@vercel/go` keeps building exactly as before the flag.
      vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_GO', '1');
      const { builders } = await invokeDetectBuildersAndThrow(files, null, {
        projectSettings: { framework: 'go' },
      });

      expect(builders).toEqual([publicBuilder, goBuilder()]);
    });

    it('routes a project with a custom build command to the buildpack', async () => {
      // The container builder warns that the buildpack ignores the command.
      vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_GO', '1');
      const buildCommand = 'go build -tags netgo -o server .';
      const { builders } = await invokeDetectBuildersAndThrow(
        ['go.mod', 'main.go'],
        null,
        { projectSettings: { framework: 'go', buildCommand } }
      );

      expect(builders).toEqual([
        publicBuilder,
        {
          ...buildpackBuilder,
          config: { ...buildpackBuilder.config, buildCommand },
        },
      ]);
    });

    it.each([
      undefined,
      '0',
      '1',
    ])('keeps framework-null api Go functions on @vercel/go when the flag is %s', async flag => {
      vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_GO', flag);
      const { builders } = await invokeDetectBuildersAndThrow(
        ['go.mod', 'go.sum', 'api/date.go', 'api/date_test.go'],
        null,
        { projectSettings: { framework: null } }
      );

      expect(builders).toContainEqual({
        src: 'api/date.go',
        use: '@vercel/go',
        config: { zeroConfig: true },
      });
      expect(
        builders.some(builder => builder.use === '@vercel/container')
      ).toBe(false);
    });

    it('folds api Go files into the buildpack build and keeps other api runtimes as functions', async () => {
      // The `go` preset opts out of the `@vercel/go` api runtime
      // (`ignoreRuntimes`), with or without the buildpack: Go files under
      // `api/` belong to the server's module. Other languages under `api/`
      // still build as functions next to the container.
      vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_GO', '1');
      const { builders } = await invokeDetectBuildersAndThrow(
        ['go.mod', 'main.go', 'api/date.go', 'api/hello.py'],
        null,
        { projectSettings: { framework: 'go' } }
      );

      expect(builders).toEqual([
        {
          src: 'api/hello.py',
          use: '@vercel/python',
          config: { zeroConfig: true },
        },
        publicBuilder,
        buildpackBuilder,
      ]);
    });

    it('is enabled by its own flag, not the Ruby buildpack flag', async () => {
      vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_RUBY', '1');
      const { builders } = await invokeDetectBuildersAndThrow(
        ['go.mod', 'main.go'],
        null,
        { projectSettings: { framework: 'go' } }
      );

      expect(builders).toEqual([publicBuilder, goBuilder()]);
    });

    it('evaluates the Go flag per call and routes only 1 to the buildpack', async () => {
      vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_RUBY', '1');
      for (const flag of [undefined, '0', 'true', '1', '0', undefined]) {
        vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_GO', flag);
        const { builders } = await invokeDetectBuildersAndThrow(
          ['go.mod', 'cmd/custom/main.go', 'public/index.html'],
          null,
          { projectSettings: { framework: 'go' } }
        );

        // `public/` is served by the static builder in front of the Go
        // server either way; the buildpack does not require the legacy
        // preset's index.go entrypoint.
        expect(builders).toEqual([
          publicBuilder,
          flag === '1' ? buildpackBuilder : goBuilder(),
        ]);
      }
    });

    it.each([
      ['no module', []],
      ['a nested module', ['backend/go.mod']],
      ['only go.sum', ['go.sum']],
    ])('requires a root go.mod, not %s', async (_, markers) => {
      vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_GO', '1');
      const { builders } = await invokeDetectBuildersAndThrow(
        ['index.go', ...markers],
        null,
        { projectSettings: { framework: 'go' } }
      );

      expect(builders).toEqual([publicBuilder, goBuilder()]);
    });

    it.each([
      undefined,
      '0',
      '1',
    ])('preserves framework-null Go API functions and static siblings with flag %s', async flag => {
      vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_GO', flag);
      const { builders } = await invokeDetectBuildersAndThrow(
        [
          'go.mod',
          'api/hello.go',
          'api/users/[id].go',
          'api/hello_test.go',
          'public/index.html',
        ],
        null,
        { projectSettings: { framework: null } }
      );

      expect(builders).toHaveLength(3);
      for (const src of ['api/hello.go', 'api/users/[id].go']) {
        expect(builders).toContainEqual({
          src,
          use: '@vercel/go',
          config: { zeroConfig: true },
        });
      }
      expect(builders).toContainEqual(publicBuilder);
    });

    it('keeps a Hugo site with a Go module on static-build', async () => {
      vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_GO', '1');
      const { builders } = await invokeDetectBuildersAndThrow(
        ['go.mod', 'config.toml', 'content/index.md'],
        null,
        { projectSettings: { framework: 'hugo' } }
      );

      expect(builders).toEqual([
        {
          src: 'config.toml',
          use: '@vercel/static-build',
          config: { zeroConfig: true, framework: 'hugo' },
        },
      ]);
    });
  });

  it('extend with functions', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      dependencies: { next: '9.0.0' },
    };
    const functions = {
      'api/users/*.ts': {
        runtime: 'my-custom-runtime-package@1.0.0',
      },
      'api/teams/members.ts': {
        memory: 128,
        maxDuration: 10,
      },
    };
    const files = [
      'package.json',
      'pages/index.js',
      'api/users/[id].ts',
      'api/teams/members.ts',
    ];
    const { builders } = await invokeDetectBuildersAndThrow(files, pkg, {
      functions,
    });

    expect(builders.length).toBe(3);
    expect(builders[0]).toEqual({
      src: 'api/teams/members.ts',
      use: '@vercel/node',
      config: {
        zeroConfig: true,
        functions: {
          'api/teams/members.ts': {
            memory: 128,
            maxDuration: 10,
          },
        },
      },
    });
    expect(builders[1]).toEqual({
      src: 'api/users/[id].ts',
      use: 'my-custom-runtime-package@1.0.0',
      config: {
        zeroConfig: true,
        functions: {
          'api/users/*.ts': {
            runtime: 'my-custom-runtime-package@1.0.0',
          },
        },
      },
    });
    expect(builders[2]).toEqual({
      src: 'package.json',
      use: '@vercel/next',
      config: {
        zeroConfig: true,
      },
    });
  });

  it('invalid function key', async () => {
    const functions = { ['a'.repeat(1000)]: { memory: 128 } };
    const files = ['pages/index.ts'];
    const { builders, errors } = await invokeDetectBuilders(files, null, {
      functions,
    });

    expect(builders).toHaveLength(0);
    expect(errors.length).toBe(1);
    expect(errors[0].code).toBe('invalid_function_glob');
  });

  it('invalid function maxDuration', async () => {
    const functions = { 'pages/index.ts': { maxDuration: -1 } };
    const files = ['pages/index.ts'];
    const { builders, errors } = await invokeDetectBuilders(files, null, {
      functions,
    });

    expect(builders).toHaveLength(0);
    expect(errors.length).toBe(1);
    expect(errors[0].code).toBe('invalid_function_duration');
  });

  it('valid function maxDuration set to "max"', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      dependencies: { next: '9.0.0' },
    };
    const functions = {
      'pages/api/teams/**': { maxDuration: 'max' as const },
    };
    const files = [
      'package.json',
      'pages/index.js',
      'pages/api/teams/members.ts',
    ];
    const { builders, errors } = await invokeDetectBuilders(files, pkg, {
      functions,
    });

    expect(errors).toHaveLength(0);
    expect(builders.length).toBe(1);
  });

  it('rejects maxDuration above the default 3600s limit', async () => {
    const functions = { 'pages/index.ts': { maxDuration: 3700 } };
    const files = ['pages/index.ts'];
    const { builders, errors } = await invokeDetectBuilders(files, null, {
      functions,
    });

    expect(builders).toHaveLength(0);
    expect(errors.length).toBe(1);
    expect(errors[0].code).toBe('invalid_function_duration');
  });

  describe('with VERCEL_CLI_SKIP_MAX_DURATION_LIMIT=1', () => {
    beforeEach(() => {
      process.env.VERCEL_CLI_SKIP_MAX_DURATION_LIMIT = '1';
    });

    afterEach(() => {
      delete process.env.VERCEL_CLI_SKIP_MAX_DURATION_LIMIT;
    });

    it('allows maxDuration above 3600s, deferring to server-side validation', async () => {
      const pkg = {
        scripts: { build: 'next build' },
        dependencies: { next: '9.0.0' },
      };
      const functions = { 'pages/api/long.ts': { maxDuration: 3700 } };
      const files = ['package.json', 'pages/index.js', 'pages/api/long.ts'];
      const { builders, errors } = await invokeDetectBuilders(files, pkg, {
        functions,
      });

      expect(errors).toHaveLength(0);
      expect(builders.length).toBe(1);
    });

    it('still rejects a non-integer maxDuration', async () => {
      const functions = { 'pages/index.ts': { maxDuration: 1.5 } };
      const files = ['pages/index.ts'];
      const { builders, errors } = await invokeDetectBuilders(files, null, {
        functions,
      });

      expect(builders).toHaveLength(0);
      expect(errors.length).toBe(1);
      expect(errors[0].code).toBe('invalid_function_duration');
    });

    it('still rejects a maxDuration below 1', async () => {
      const functions = { 'pages/index.ts': { maxDuration: 0 } };
      const files = ['pages/index.ts'];
      const { builders, errors } = await invokeDetectBuilders(files, null, {
        functions,
      });

      expect(builders).toHaveLength(0);
      expect(errors.length).toBe(1);
      expect(errors[0].code).toBe('invalid_function_duration');
    });
  });

  it('invalid function memory', async () => {
    const functions = { 'pages/index.ts': { memory: 127 } };
    const files = ['pages/index.ts'];
    const { builders, errors } = await invokeDetectBuilders(files, null, {
      functions,
    });

    expect(builders).toHaveLength(0);
    expect(errors.length).toBe(1);
    expect(errors[0].code).toBe('invalid_function_memory');
  });

  it('should build with function memory not dividable by 64', async () => {
    const functions = { 'api/index.ts': { memory: 1000 } };
    const files = ['api/index.ts'];
    const { builders, errors } = await invokeDetectBuilders(files, null, {
      functions,
    });

    expect(builders[0].use).toBe('@vercel/node');
    expect(errors).toHaveLength(0);
  });

  it('missing runtime version', async () => {
    const functions = { 'pages/index.ts': { runtime: 'haha' } };
    const files = ['pages/index.ts'];
    const { builders, errors } = await invokeDetectBuilders(files, null, {
      functions,
    });

    expect(builders).toHaveLength(0);
    expect(errors.length).toBe(1);
    expect(errors[0].code).toBe('invalid_function_runtime');
  });

  it('use a custom runtime', async () => {
    const functions = { 'api/user.php': { runtime: 'vercel-php@0.1.0' } };
    const files = ['api/user.php'];
    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      functions,
    });

    expect(builders.length).toBe(1);
    expect(builders[0].use).toBe('vercel-php@0.1.0');
  });

  it('use a custom runtime but without a source', async () => {
    const functions = { 'api/user.php': { runtime: 'vercel-php@0.1.0' } };
    const files = ['api/team.js'];
    const { errors } = await invokeDetectBuilders(files, null, {
      functions,
    });

    expect(errors.length).toBe(1);
    expect(errors[0].code).toBe('unused_function');
  });

  it('do not allow empty functions', async () => {
    const functions = { 'api/user.php': {} };
    const files = ['api/user.php'];
    const { errors } = await invokeDetectBuilders(files, null, {
      functions,
    });

    expect(errors.length).toBe(1);
    expect(errors[0].code).toBe('invalid_function');
  });

  it('do not allow null functions', async () => {
    const functions = { 'api/user.php': null };
    const files = ['api/user.php'];

    const { errors } = await invokeDetectBuilders(files, null, {
      // @ts-ignore - allow bad type to be passed in
      functions,
    });

    expect(errors.length).toBe(1);
    expect(errors[0].code).toBe('invalid_function');
  });

  it('Do not allow functions that are not used by @vercel/next', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      dependencies: { next: '9.0.0' },
    };
    const functions = { 'test.js': { memory: 1024 } };
    const files = ['pages/index.js', 'test.js'];

    const { errors } = await invokeDetectBuilders(files, pkg, { functions });

    expect(errors).toBeDefined();
    expect(errors[0].code).toBe('unused_function');
  });

  it('Must include includeFiles config property', async () => {
    const functions = {
      'api/test.js': { includeFiles: 'text/include.txt' },
    };
    const files = ['api/test.js'];

    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      functions,
    });

    expect(builders).not.toHaveLength(0);
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].config).toMatchObject({
      functions,
      zeroConfig: true,
      includeFiles: 'text/include.txt',
    });
  });

  it('Must include excludeFiles config property', async () => {
    const functions = {
      'api/test.js': { excludeFiles: 'text/exclude.txt' },
    };
    const files = ['api/test.js'];

    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      functions,
    });

    expect(builders).not.toHaveLength(0);
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].config).toMatchObject({
      functions,
      zeroConfig: true,
      excludeFiles: 'text/exclude.txt',
    });
  });

  it('Must include excludeFiles and includeFiles config property', async () => {
    const functions = {
      'api/test.js': {
        excludeFiles: 'text/exclude.txt',
        includeFiles: 'text/include.txt',
      },
    };
    const files = ['api/test.js'];

    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      functions,
    });

    expect(builders).not.toHaveLength(0);
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].config).toMatchObject({
      functions,
      zeroConfig: true,
      excludeFiles: 'text/exclude.txt',
      includeFiles: 'text/include.txt',
    });
  });

  it('Must fail for includeFiles config property', async () => {
    const functions = {
      'api/test.js': { includeFiles: { test: 1 } },
    };
    const files = ['api/test.js'];

    const { errors } = await invokeDetectBuilders(files, null, {
      // @ts-ignore - allow bad type to be passed in
      functions,
    });

    expect(errors).not.toBe(null);
    expect(errors[0].code).toBe('invalid_function_property');
  });

  it('Must fail for excludeFiles config property', async () => {
    const functions = {
      'api/test.js': { excludeFiles: { test: 1 } },
    };
    const files = ['api/test.js'];

    const { errors } = await invokeDetectBuilders(files, null, {
      // @ts-ignore - allow bad type to be passed in
      functions,
    });

    expect(errors).not.toBe(null);
    expect(errors[0].code).toBe('invalid_function_property');
  });

  it('Must fail for installCommand config property', async () => {
    const functions = {
      'api/test.js': { installCommand: false },
    };
    const files = ['api/test.js'];

    const { errors } = await invokeDetectBuilders(files, null, {
      // @ts-ignore - allow bad type to be passed in
      functions,
    });

    expect(errors).not.toBe(null);
    expect(errors[0].code).toBe('invalid_function_property');
  });

  it('passes installCommand to api and middleware builders', async () => {
    const functions = {
      'api/**': { installCommand: '' },
      'middleware.ts': { installCommand: '' },
    };
    const files = ['api/test.js', 'middleware.ts'];

    const { builders, errors } = await invokeDetectBuilders(files, null, {
      functions,
    });

    expect(errors).toEqual([]);
    expect(
      builders.map(builder => [builder.src, builder.config?.functions])
    ).toEqual(
      expect.arrayContaining([
        ['api/test.js', { 'api/**': { installCommand: '' } }],
        ['middleware.ts', { 'middleware.ts': { installCommand: '' } }],
      ])
    );
  });

  it('warns when installCommand matches non-Node functions', async () => {
    const functions = {
      'api/*.py': { installCommand: '' },
      'api/*.go': { installCommand: 'make deps' },
      'api/*.ts': { installCommand: '' },
    };
    const files = ['api/a.py', 'api/b.py', 'api/c.go', 'api/d.ts'];

    const { errors, warnings } = await invokeDetectBuilders(files, null, {
      functions,
    });

    expect(errors).toEqual([]);
    expect(warnings.map(warning => warning.code)).toEqual([
      'unsupported_function_install_command',
      'unsupported_function_install_command',
    ]);
    expect(warnings.map(warning => warning.message)).toEqual([
      expect.stringContaining('functions["api/*.py"]'),
      expect.stringContaining('functions["api/*.go"]'),
    ]);
  });

  it('does not warn when installCommand only matches Node functions', async () => {
    const functions = { 'api/**': { installCommand: '' } };
    const files = ['api/a.ts', 'api/b.js'];

    const { warnings } = await invokeDetectBuilders(files, null, {
      functions,
    });

    expect(warnings).toEqual([]);
  });

  it('Must fail when function patterns start with a slash', async () => {
    const functions = {
      '/api/test.js': { memory: 128 },
    };
    const files = ['api/test.js', '/api/test.js'];

    const { errors } = await invokeDetectBuilders(files, null, { functions });

    expect(errors).not.toBe(null);
    expect(errors[0].code).toBe('invalid_function_source');
  });

  it('Custom static output directory', async () => {
    const projectSettings = {
      outputDirectory: 'dist',
    };

    const files = ['dist/index.html', 'dist/style.css'];

    const { builders, defaultRoutes } = await invokeDetectBuildersAndThrow(
      files,
      null,
      {
        projectSettings,
      }
    );

    expect(builders.length).toBe(1);
    expect(builders[0].src).toBe('dist/**/*');
    expect(builders[0].use).toBe('@vercel/static');

    expect(defaultRoutes.length).toBe(1);
    expect(defaultRoutes[0].src).toBe('/(.*)');
    expect(defaultRoutes[0].dest).toBe('/dist/$1');
  });

  it('Custom static output directory with api', async () => {
    const projectSettings = {
      outputDirectory: 'output',
    };

    const files = ['api/user.ts', 'output/index.html', 'output/style.css'];

    const { builders, defaultRoutes } = await invokeDetectBuildersAndThrow(
      files,
      null,
      {
        projectSettings,
      }
    );

    expect(builders.length).toBe(2);
    expect(builders[1].src).toBe('output/**/*');
    expect(builders[1].use).toBe('@vercel/static');

    expect(defaultRoutes.length).toBe(3);
    expect(defaultRoutes[1].status).toBe(404);
    expect(defaultRoutes[2].src).toBe('/(.*)');
    expect(defaultRoutes[2].dest).toBe('/output/$1');
  });

  it('Framework with non-package.json entrypoint', async () => {
    const files = ['config.yaml'];
    const projectSettings = {
      framework: 'hugo',
    };

    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      projectSettings,
    });

    expect(builders).toEqual([
      {
        use: '@vercel/static-build',
        src: 'config.yaml',
        config: {
          zeroConfig: true,
          framework: 'hugo',
        },
      },
    ]);
  });

  it('No framework, only package.json', async () => {
    const files = ['package.json'];
    const pkg = {
      scripts: {
        build: 'build.sh',
      },
    };

    const { builders } = await invokeDetectBuildersAndThrow(files, pkg);

    expect(builders).toEqual([
      {
        use: '@vercel/static-build',
        src: 'package.json',
        config: {
          zeroConfig: true,
        },
      },
    ]);
  });

  it('Framework with an API', async () => {
    const files = ['config.rb', 'api/date.rb'];
    const projectSettings = { framework: 'middleman' };

    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      projectSettings,
    });

    expect(builders).toEqual([
      {
        use: '@vercel/ruby',
        src: 'api/date.rb',
        config: {
          zeroConfig: true,
        },
      },
      {
        use: '@vercel/static-build',
        src: 'config.rb',
        config: {
          zeroConfig: true,
          framework: 'middleman',
        },
      },
    ]);
  });

  it('Error for non-api functions', async () => {
    const files = ['server/hello.ts', 'public/index.html'];
    const functions = {
      'server/**/*.ts': {
        runtime: '@vercel/node@1.3.1',
      },
    };

    const { errors } = await invokeDetectBuilders(files, null, { functions });

    expect(errors).toEqual([
      {
        code: 'unused_function',
        message: `The pattern "server/**/*.ts" defined in \`functions\` doesn't match any Serverless Functions inside the \`api\` directory.`,
        action: 'Learn More',
        link: 'https://vercel.link/unmatched-function-pattern',
      },
    ]);
  });

  it('reserves runtime-owned function files from implicit API detection', async () => {
    const { builders, errors } = await invokeDetectBuilders(
      ['api/nightly.py', 'index.html'],
      null,
      { reservedFunctionFiles: ['api/nightly.py'] }
    );

    expect(errors).toEqual([]);
    expect(builders?.some(builder => builder.use === '@vercel/python')).toBe(
      false
    );
  });

  it('excludes runtime-owned function files from implicit static output', async () => {
    const { builders, errors } = await invokeDetectBuilders(
      ['jobs/nightly.ts', 'index.html'],
      null,
      {
        functions: { 'jobs/*.ts': { maxDuration: 120 } },
        reservedFunctionFiles: ['jobs/nightly.ts'],
      }
    );

    expect(errors).toEqual([]);
    const staticPattern = builders?.find(
      builder => builder.use === '@vercel/static'
    )?.src;
    expect(typeof staticPattern).toBe('string');
    expect(minimatch('index.html', staticPattern as string)).toBe(true);
    expect(minimatch('jobs/nightly.ts', staticPattern as string)).toBe(false);
  });

  it.each([
    'jobs/nightly.py',
    'jobs/*.py',
  ])('counts `functions` pattern %s matching a runtime-owned file as used', async pattern => {
    const { errors } = await invokeDetectBuilders(
      ['jobs/nightly.py', 'index.html'],
      null,
      {
        functions: { [pattern]: { maxDuration: 120 } },
        reservedFunctionFiles: ['jobs/nightly.py'],
      }
    );

    expect(errors).toEqual([]);
  });

  it.each<[string, Options]>([
    ['proxy.ts', { proxy: { entrypoint: 'proxy.ts' } }],
    ['jobs/nightly.ts', { reservedFunctionFiles: ['jobs/nightly.ts'] }],
    ['jobs/nightly.py', { reservedFunctionFiles: ['jobs/nightly.py'] }],
  ])('reports a `functions` pattern without the extension of %s', async (file, options) => {
    const { errors } = await invokeDetectBuilders([file, 'index.html'], null, {
      ...options,
      functions: {
        [file.slice(0, -extname(file).length)]: { maxDuration: 120 },
      },
    });

    expect(errors).toEqual([
      expect.objectContaining({ code: 'unused_function' }),
    ]);
  });

  it('still reports `functions` patterns that match no runtime-owned file', async () => {
    const { errors } = await invokeDetectBuilders(
      ['jobs/nightly.ts', 'index.html'],
      null,
      {
        functions: { 'jobs/weekly.ts': { maxDuration: 120 } },
        reservedFunctionFiles: ['jobs/nightly.ts'],
      }
    );

    expect(errors).toEqual([
      expect.objectContaining({ code: 'unused_function' }),
    ]);
  });

  it('reserves service files from implicit API detection and static output', async () => {
    const { builders, errors } = await invokeDetectBuilders(
      ['api/Dockerfile', 'index.html'],
      null,
      { reservedServiceFiles: ['api/Dockerfile'] }
    );

    expect(errors).toEqual([]);
    const staticPattern = builders?.find(
      builder => builder.use === '@vercel/static'
    )?.src;
    expect(typeof staticPattern).toBe('string');
    expect(minimatch('index.html', staticPattern as string)).toBe(true);
    expect(minimatch('api/Dockerfile', staticPattern as string)).toBe(false);
  });

  it('reports a `functions` pattern that only matches service files', async () => {
    const { errors } = await invokeDetectBuilders(
      ['jobs/Dockerfile', 'index.html'],
      null,
      {
        functions: { 'jobs/*': { maxDuration: 120 } },
        reservedServiceFiles: ['jobs/Dockerfile'],
      }
    );

    expect(errors).toEqual([
      expect.objectContaining({ code: 'unused_function' }),
    ]);
  });

  it('accepts a `functions` pattern that matches a service file and a function', async () => {
    const { errors } = await invokeDetectBuilders(
      ['api/task.js', 'jobs/Dockerfile', 'index.html'],
      null,
      {
        functions: { '{api,jobs}/*': { maxDuration: 120 } },
        reservedServiceFiles: ['jobs/Dockerfile'],
      }
    );

    expect(errors).toEqual([]);
  });

  it('does not require a build script when only runtime-owned functions exist', async () => {
    const { builders, errors } = await invokeDetectBuilders(
      ['jobs/nightly.ts', 'package.json'],
      { name: 'schedules-only' },
      { reservedFunctionFiles: ['jobs/nightly.ts'] }
    );

    expect(errors).toEqual([]);
    expect(builders).toEqual([]);
  });

  it('Works with fallback last', async () => {
    const files = ['api/simple.rs', 'api/complex.rs'];
    const functions = {
      'api/simple.rs': {
        runtime: 'ecklf-tmp-runtime-test@1.0.142',
        maxDuration: 120,
      },
      'api/**/*.rs': {
        runtime: 'ecklf-tmp-runtime-test@1.0.142',
        maxDuration: 180,
      },
    };

    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      functions,
    });

    // mostly asserting that this doesn't fail
    expect(builders).toHaveLength(2);
  });

  it('Errors with fallback first', async () => {
    const files = ['api/simple.rs', 'api/complex.rs'];
    const functions = {
      'api/**/*.rs': {
        runtime: 'ecklf-tmp-runtime-test@1.0.142',
        maxDuration: 180,
      },
      'api/simple.rs': {
        runtime: 'ecklf-tmp-runtime-test@1.0.142',
        maxDuration: 120,
      },
    };

    const { errors } = await invokeDetectBuilders(files, null, { functions });

    expect(errors).toEqual([
      {
        code: 'unused_function',
        message: `The pattern "api/simple.rs" defined in \`functions\` doesn't match any Serverless Functions inside the \`api\` directory.`,
        action: 'Learn More',
        link: 'https://vercel.link/unmatched-function-pattern',
      },
    ]);
  });

  it('All static if `buildCommand` is an empty string', async () => {
    const files = ['index.html'];
    const projectSettings = { buildCommand: '' };
    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      projectSettings,
    });

    expect(builders).toHaveLength(0);
  });

  it('All static if `outputDirectory` is an empty string', async () => {
    const files = ['index.html'];
    const projectSettings = { outputDirectory: '' };
    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      projectSettings,
    });

    expect(builders).toHaveLength(0);
  });

  it('All static if `buildCommand` is an empty string with an `outputDirectory`', async () => {
    const files = ['out/index.html'];
    const projectSettings = { buildCommand: '', outputDirectory: 'out' };
    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      projectSettings,
    });

    expect(builders[0].use).toBe('@vercel/static');
    expect(builders[0].src).toBe('out/**/*');
  });

  it('do not require build script when `buildCommand` is an empty string', async () => {
    const files = ['index.html', 'about.html', 'package.json'];
    const projectSettings = { buildCommand: '', outputDirectory: '' };
    const pkg = {
      scripts: {
        build: 'false',
      },
    };

    const { builders } = await invokeDetectBuildersAndThrow(files, pkg, {
      projectSettings,
    });
    expect(builders).toHaveLength(0);
  });
});

describe('Test `detectBuilders` with `featHandleMiss=true`', () => {
  const featHandleMiss = true;

  it('should select "installCommand"', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      dependencies: { next: '9.0.0' },
    };
    const files = ['package.json', 'pages/index.js', 'public/index.html'];
    const { builders } = await invokeDetectBuildersAndThrow(files, pkg, {
      featHandleMiss,
      projectSettings: {
        installCommand: 'npx pnpm install',
      },
    });

    expect(builders.length).toStrictEqual(1);
    expect(builders[0].src).toStrictEqual('package.json');
    expect(builders[0].use).toStrictEqual('@vercel/next');
    expect(builders[0].config!.zeroConfig).toStrictEqual(true);
    expect(builders[0].config!.installCommand).toStrictEqual(
      'npx pnpm install'
    );
  });

  it('should select empty "installCommand"', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      dependencies: { next: '9.0.0' },
    };
    const files = ['package.json', 'pages/index.js', 'public/index.html'];
    const { builders } = await invokeDetectBuildersAndThrow(files, pkg, {
      featHandleMiss,
      projectSettings: {
        installCommand: '',
      },
    });

    expect(builders.length).toStrictEqual(1);
    expect(builders[0].src).toStrictEqual('package.json');
    expect(builders[0].use).toStrictEqual('@vercel/next');
    expect(builders[0].config!.zeroConfig).toStrictEqual(true);
    expect(builders[0].config!.installCommand).toStrictEqual('');
  });

  it('should never select now.json src', async () => {
    const files = ['docs/index.md', 'mkdocs.yml', 'now.json'];
    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      featHandleMiss,
      projectSettings: {
        buildCommand: 'mkdocs build',
        outputDirectory: 'site',
      },
    });

    expect(builders[0].src).not.toBe('now.json');
  });

  it('package.json + no build', async () => {
    const pkg = { dependencies: { next: '9.0.0' } };
    const files = ['package.json', 'pages/index.js', 'public/index.html'];
    const { builders, errors } = await invokeDetectBuilders(files, pkg, {
      featHandleMiss,
    });
    expect(builders).toHaveLength(0);
    expect(errors.length).toBe(1);
  });

  it('package.json + no build + next', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      dependencies: { next: '9.0.0' },
    };
    const files = ['package.json', 'pages/index.js'];
    const {
      builders,
      defaultRoutes,
      redirectRoutes,
      rewriteRoutes,
      errorRoutes,
    } = await invokeDetectBuildersAndThrow(files, pkg, { featHandleMiss });
    expect(builders[0].use).toBe('@vercel/next');

    expect(defaultRoutes).toStrictEqual([]);
    expect(redirectRoutes).toStrictEqual([]);
    expect(rewriteRoutes).toStrictEqual([]);
    expect(errorRoutes).toStrictEqual([]);
  });

  it('package.json + no build + next', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      devDependencies: { next: '9.0.0' },
    };
    const files = ['package.json', 'pages/index.js'];
    const {
      builders,
      defaultRoutes,
      redirectRoutes,
      rewriteRoutes,
      errorRoutes,
    } = await invokeDetectBuildersAndThrow(files, pkg, { featHandleMiss });
    expect(builders[0].use).toBe('@vercel/next');

    expect(defaultRoutes).toStrictEqual([]);
    expect(redirectRoutes).toStrictEqual([]);
    expect(rewriteRoutes).toStrictEqual([]);
    expect(errorRoutes).toStrictEqual([]);
  });

  it('package.json + no build', async () => {
    const pkg = {};
    const files = ['package.json'];
    const { builders, errors } = await invokeDetectBuilders(files, pkg, {
      featHandleMiss,
    });
    expect(builders).toHaveLength(0);
    expect(errors.length).toBe(1);
  });

  it('static file', async () => {
    const files = ['index.html'];
    const {
      builders,
      defaultRoutes,
      redirectRoutes,
      rewriteRoutes,
      errorRoutes,
    } = await invokeDetectBuildersAndThrow(files, null, { featHandleMiss });
    expect(builders).toHaveLength(0);

    expect(defaultRoutes).toStrictEqual([]);
    expect(redirectRoutes).toStrictEqual([]);
    expect(rewriteRoutes).toStrictEqual([]);
    expect(errorRoutes.length).toBe(1);
    expect((errorRoutes[0] as Source).status).toBe(404);
  });

  it('no package.json + public', async () => {
    const files = ['api/users.js', 'public/index.html'];
    const {
      builders,
      defaultRoutes,
      redirectRoutes,
      rewriteRoutes,
      errorRoutes,
    } = await invokeDetectBuildersAndThrow(files, null, { featHandleMiss });
    expect(builders[1].use).toBe('@vercel/static');

    expect(defaultRoutes.length).toBe(2);
    expect((defaultRoutes[0] as Handler).handle).toBe('miss');
    expect((defaultRoutes[1] as Source).dest).toBe('/api/$1');
    expect(redirectRoutes).toStrictEqual([]);
    expect(rewriteRoutes.length).toBe(1);
    expect((rewriteRoutes[0] as Source).status).toBe(404);
    expect(errorRoutes.length).toBe(1);
    expect((errorRoutes[0] as Source).status).toBe(404);
  });

  it('no package.json + no build + raw static + api', async () => {
    const files = ['api/users.js', 'index.html'];
    const {
      builders,
      defaultRoutes,
      redirectRoutes,
      rewriteRoutes,
      errorRoutes,
    } = await invokeDetectBuildersAndThrow(files, null, { featHandleMiss });

    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].src).toBe('api/users.js');
    expect(builders[1].use).toBe('@vercel/static');
    expect(builders[1].src).toBe(REGEX_NON_VERCEL_PLATFORM_FILES);
    expect(builders.length).toBe(2);

    expect(defaultRoutes.length).toBe(2);
    expect((defaultRoutes[0] as Handler).handle).toBe('miss');
    expect((defaultRoutes[1] as Source).dest).toBe('/api/$1');
    expect(redirectRoutes).toStrictEqual([]);
    expect(rewriteRoutes.length).toBe(1);
    expect((rewriteRoutes[0] as Source).status).toBe(404);
    expect(errorRoutes.length).toBe(1);
    expect((errorRoutes[0] as Source).status).toBe(404);
  });

  it('package.json + no build + root + api', async () => {
    const files = ['index.html', 'api/[endpoint].js', 'static/image.png'];
    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      featHandleMiss,
    });
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].src).toBe('api/[endpoint].js');
    expect(builders[1].use).toBe('@vercel/static');
    expect(builders[1].src).toBe(REGEX_NON_VERCEL_PLATFORM_FILES);
    expect(builders.length).toBe(2);
  });

  it('api + ignore files', async () => {
    const files = [
      'api/_utils/handler.js',
      'api/[endpoint]/.helper.js',
      'api/[endpoint]/[id].js',
    ];

    const {
      builders,
      defaultRoutes,
      redirectRoutes,
      rewriteRoutes,
      errorRoutes,
    } = await invokeDetectBuildersAndThrow(files, undefined, {
      featHandleMiss,
    });
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].src).toBe('api/[endpoint]/[id].js');
    expect(builders.length).toBe(1);

    expect(defaultRoutes.length).toBe(2);
    expect((defaultRoutes[0] as Handler).handle).toBe('miss');
    expect((defaultRoutes[1] as Source).dest).toBe('/api/$1');
    expect(redirectRoutes).toStrictEqual([]);
    expect(rewriteRoutes.length).toBe(2);
    expect((rewriteRoutes[0] as Source).src).toBe('^/api/([^/]+)/([^/]+)/?$');
    expect((rewriteRoutes[1] as Source).status).toBe(404);
    expect(errorRoutes.length).toBe(1);
    expect((errorRoutes[0] as Source).status).toBe(404);
  });

  it('api + next + public', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      devDependencies: { next: '9.0.0' },
    };
    const files = ['package.json', 'api/endpoint.js', 'public/index.html'];

    const {
      builders,
      defaultRoutes,
      redirectRoutes,
      rewriteRoutes,
      errorRoutes,
    } = await invokeDetectBuildersAndThrow(files, pkg, { featHandleMiss });
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].src).toBe('api/endpoint.js');
    expect(builders[1].use).toBe('@vercel/next');
    expect(builders[1].src).toBe('package.json');
    expect(builders.length).toBe(2);

    expect(defaultRoutes.length).toBe(2);
    expect((defaultRoutes[0] as Handler).handle).toBe('miss');
    expect((defaultRoutes[1] as Source).dest).toBe('/api/$1');
    expect(redirectRoutes).toStrictEqual([]);
    // Next.js owns /api; we do not add catch-all 404
    expect(rewriteRoutes.some(r => (r as Source).status === 404)).toBe(false);
    expect(errorRoutes).toStrictEqual([]);
  });

  it('api + next + raw static', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      devDependencies: { next: '9.0.0' },
    };
    const files = ['package.json', 'api/endpoint.js', 'index.html'];

    const {
      builders,
      defaultRoutes,
      redirectRoutes,
      rewriteRoutes,
      errorRoutes,
    } = await invokeDetectBuildersAndThrow(files, pkg, { featHandleMiss });
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].src).toBe('api/endpoint.js');
    expect(builders[1].use).toBe('@vercel/next');
    expect(builders[1].src).toBe('package.json');
    expect(builders.length).toBe(2);

    expect(defaultRoutes.length).toBe(2);
    expect((defaultRoutes[0] as Handler).handle).toBe('miss');
    expect((defaultRoutes[1] as Source).dest).toBe('/api/$1');
    expect(redirectRoutes).toStrictEqual([]);
    // Next.js owns /api; we do not add catch-all 404
    expect(rewriteRoutes.some(r => (r as Source).status === 404)).toBe(false);
    expect(errorRoutes).toStrictEqual([]);
  });

  it('api + non-Next frontend adds catch-all /api 404', async () => {
    const pkg = {
      scripts: { build: 'react-scripts build' },
      dependencies: {
        react: '17.0.0',
        'react-dom': '17.0.0',
        'react-scripts': '4.0.0',
      },
    };
    const files = ['package.json', 'api/endpoint.js', 'src/index.js'];
    const projectSettings = {
      framework: 'create-react-app',
      buildCommand: 'react-scripts build',
    };

    const { builders, rewriteRoutes } = await invokeDetectBuildersAndThrow(
      files,
      pkg,
      {
        projectSettings,
        featHandleMiss,
      }
    );

    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].src).toBe('api/endpoint.js');
    expect(builders[1].use).toBe('@vercel/static-build');
    expect(builders[1].config?.framework).toBe('create-react-app');
    expect(builders.length).toBe(2);

    // Non-Next frontend with root api/ gets catch-all to hide directory listing
    const catchAll = rewriteRoutes.find(
      r => (r as Source).src === '^/api(/.*)?$' && (r as Source).status === 404
    );
    expect(catchAll).toBeDefined();
  });

  it('Using "Create React App" framework with `next` in dependencies should NOT autodetect Next.js for new projects', async () => {
    const pkg = {
      scripts: {
        dev: 'react-scripts start',
        build: 'react-scripts build',
      },
      dependencies: {
        next: '9.3.5',
        react: '16.13.1',
        'react-dom': '16.13.1',
        'react-scripts': '2.1.1',
      },
    };
    const files = ['package.json', 'src/index.js', 'public/favicon.ico'];
    const projectSettings = {
      framework: 'create-react-app',
      buildCommand: 'react-scripts build',
      createdAt: Date.parse('2020-07-01'),
    };

    const { builders, errorRoutes } = await invokeDetectBuildersAndThrow(
      files,
      pkg,
      {
        projectSettings,
        featHandleMiss,
      }
    );

    expect(builders).toEqual([
      {
        use: '@vercel/static-build',
        src: 'package.json',
        config: {
          zeroConfig: true,
          framework: projectSettings.framework,
          buildCommand: projectSettings.buildCommand,
        },
      },
    ]);
    expect(errorRoutes.length).toBe(1);
    expect((errorRoutes[0] as Source).status).toBe(404);
  });

  it('Using "Other" framework with Storybook should NOT autodetect Next.js for new projects', async () => {
    const pkg = {
      scripts: {
        dev: 'next dev',
        build: 'next build',
        storybook: 'start-storybook -p 6006',
        'build-storybook': 'build-storybook',
      },
      dependencies: {
        next: '9.3.5',
        react: '16.13.1',
        'react-dom': '16.13.1',
      },
      devDependencies: {
        '@babel/core': '7.9.0',
        '@storybook/addon-links': '5.3.18',
        '@storybook/addons': '5.3.18',
        '@storybook/react': '5.3.18',
      },
    };
    const files = ['package.json', 'pages/api/foo.js', 'index.html'];
    const projectSettings = {
      framework: null, // Selected "Other" framework
      buildCommand: 'yarn build-storybook',
      createdAt: Date.parse('2020-07-01'),
    };

    const { builders, errorRoutes } = await invokeDetectBuildersAndThrow(
      files,
      pkg,
      {
        projectSettings,
        featHandleMiss,
      }
    );

    expect(builders).toEqual([
      {
        use: '@vercel/static-build',
        src: 'package.json',
        config: {
          zeroConfig: true,
          buildCommand: projectSettings.buildCommand,
        },
      },
    ]);
    expect(errorRoutes.length).toBe(1);
    expect((errorRoutes[0] as Source).status).toBe(404);
  });

  it('Using "Other" framework should autodetect Next.js for old projects', async () => {
    const pkg = {
      scripts: {
        dev: 'next dev',
        build: 'next build',
      },
      dependencies: {
        next: '9.3.5',
        react: '16.13.1',
        'react-dom': '16.13.1',
      },
    };
    const files = ['package.json', 'pages/api/foo.js', 'index.html'];
    const projectSettings = {
      framework: null, // Selected "Other" framework
      createdAt: Date.parse('2020-02-01'),
    };

    const { builders, errorRoutes } = await invokeDetectBuildersAndThrow(
      files,
      pkg,
      {
        projectSettings,
        featHandleMiss,
      }
    );

    expect(builders).toEqual([
      {
        use: '@vercel/next',
        src: 'package.json',
        config: {
          zeroConfig: true,
        },
      },
    ]);
    expect(errorRoutes).toStrictEqual([]);
  });

  it('api + raw static', async () => {
    const files = ['api/endpoint.js', 'index.html', 'favicon.ico'];

    const {
      builders,
      defaultRoutes,
      redirectRoutes,
      rewriteRoutes,
      errorRoutes,
    } = await invokeDetectBuildersAndThrow(files, null, { featHandleMiss });
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].src).toBe('api/endpoint.js');
    expect(builders[1].use).toBe('@vercel/static');
    expect(builders[1].src).toBe(REGEX_NON_VERCEL_PLATFORM_FILES);
    expect(builders.length).toBe(2);

    expect(defaultRoutes.length).toBe(2);
    expect((defaultRoutes[0] as Handler).handle).toBe('miss');
    expect((defaultRoutes[1] as Source).dest).toBe('/api/$1');
    expect(redirectRoutes).toStrictEqual([]);
    expect(rewriteRoutes.length).toBe(1);
    expect((rewriteRoutes[0] as Source).status).toBe(404);
    expect(errorRoutes.length).toBe(1);
    expect((errorRoutes[0] as Source).status).toBe(404);
  });

  it('api + raw static + package.json no build script', async () => {
    const pkg = {
      private: true,
      engines: { node: '12.x' },
    };
    const files = ['api/version.js', 'index.html', 'package.json'];

    const {
      builders,
      defaultRoutes,
      redirectRoutes,
      rewriteRoutes,
      errorRoutes,
    } = await invokeDetectBuildersAndThrow(files, pkg, { featHandleMiss });
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].src).toBe('api/version.js');
    expect(builders[1].use).toBe('@vercel/static');
    expect(builders[1].src).toBe(REGEX_NON_VERCEL_PLATFORM_FILES);
    expect(builders.length).toBe(2);

    expect(defaultRoutes.length).toBe(2);
    expect((defaultRoutes[0] as Handler).handle).toBe('miss');
    expect((defaultRoutes[1] as Source).dest).toBe('/api/$1');
    expect(redirectRoutes).toStrictEqual([]);
    expect(rewriteRoutes.length).toBe(1);
    expect((rewriteRoutes[0] as Source).status).toBe(404);
    expect(errorRoutes.length).toBe(1);
    expect((errorRoutes[0] as Source).status).toBe(404);
  });

  it('api + public', async () => {
    const files = [
      'api/endpoint.js',
      'public/index.html',
      'public/favicon.ico',
      'README.md',
    ];

    const { builders, errorRoutes } = await invokeDetectBuildersAndThrow(
      files,
      undefined,
      {
        featHandleMiss,
      }
    );
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].src).toBe('api/endpoint.js');
    expect(builders[1].use).toBe('@vercel/static');
    expect(builders[1].src).toBe('public/**/*');
    expect(builders.length).toBe(2);
    expect(errorRoutes.length).toBe(1);
    expect((errorRoutes[0] as Source).status).toBe(404);
  });

  it('framework + public with experimental backends', async () => {
    const previousExperimentalBackends =
      process.env.VERCEL_EXPERIMENTAL_BACKENDS;
    process.env.VERCEL_EXPERIMENTAL_BACKENDS = '1';

    try {
      const files = ['package.json', 'public/logo.svg'];
      const pkg = {
        dependencies: { hono: '4.10.1' },
      };

      const { builders } = await invokeDetectBuildersAndThrow(files, pkg, {
        projectSettings: {
          framework: 'hono',
        },
        featHandleMiss,
      });

      expect(builders.length).toBe(2);
      expect(builders[0].use).toBe('@vercel/static');
      expect(builders[0].src).toBe('public/**/*');
      expect(builders[1].use).toBe('@vercel/backends');
    } finally {
      if (previousExperimentalBackends === undefined) {
        delete process.env.VERCEL_EXPERIMENTAL_BACKENDS;
      } else {
        process.env.VERCEL_EXPERIMENTAL_BACKENDS = previousExperimentalBackends;
      }
    }
  });

  it('api go with test files', async () => {
    const files = [
      'api/index.go',
      'api/index_test.go',
      'api/test.go',
      'api/testing_another.go',
      'api/readme.md',
      'api/config/staging.go',
      'api/config/staging_test.go',
      'api/config/production.go',
      'api/config/production_test.go',
      'api/src/controllers/health.go',
      'api/src/controllers/user.module.go',
      'api/src/controllers/user.module_test.go',
    ];

    const { builders, errorRoutes } = await invokeDetectBuildersAndThrow(
      files,
      undefined,
      {
        featHandleMiss,
      }
    );
    expect(builders.length).toBe(7);
    expect(builders.some(b => b.src!.endsWith('_test.go'))).toBe(false);
    expect(errorRoutes.length).toBe(1);
    expect((errorRoutes[0] as Source).status).toBe(404);
  });

  it('api detect node mjs files', async () => {
    const files = [
      'api/index.mjs',
      'api/users.mjs',
      'api/config/staging.mjs',
      'api/config/production.mjs',
      'api/src/controllers/health.mjs',
      'api/src/controllers/user.module.mjs',
    ];

    const { builders, errorRoutes } = await invokeDetectBuildersAndThrow(
      files,
      undefined,
      {
        featHandleMiss,
      }
    );
    expect(builders.length).toBe(6);
    expect(builders.every(b => b.src!.endsWith('.mjs'))).toBe(true);
    expect(errorRoutes.length).toBe(1);
    expect((errorRoutes[0] as Source).status).toBe(404);
  });

  it('api detect node tsx files', async () => {
    const files = [
      'api/index.tsx',
      'api/users.tsx',
      'api/config/staging.tsx',
      'api/config/production.tsx',
      'api/src/controllers/health.tsx',
      'api/src/controllers/user.module.tsx',
    ];

    const { builders, errorRoutes } = await invokeDetectBuildersAndThrow(
      files,
      undefined,
      {
        featHandleMiss,
      }
    );
    expect(builders?.length).toBe(6);
    expect(builders.every(b => b.src!.endsWith('.tsx'))).toBe(true);
    expect(errorRoutes?.length).toBe(1);
    expect((errorRoutes[0] as Source).status).toBe(404);
  });

  it('just public', async () => {
    const files = ['public/index.html', 'public/favicon.ico', 'README.md'];

    const { builders, errorRoutes } = await invokeDetectBuildersAndThrow(
      files,
      undefined,
      {
        featHandleMiss,
      }
    );
    expect(builders[0].src).toBe('public/**/*');
    expect(builders[0].use).toBe('@vercel/static');
    expect(builders.length).toBe(1);
    expect(errorRoutes.length).toBe(1);
    expect((errorRoutes[0] as Source).status).toBe(404);
  });

  it('next + public', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      devDependencies: { next: '9.0.0' },
    };
    const files = ['package.json', 'public/index.html', 'README.md'];

    const { builders, errorRoutes } = await invokeDetectBuildersAndThrow(
      files,
      pkg,
      {
        featHandleMiss,
      }
    );
    expect(builders[0].use).toBe('@vercel/next');
    expect(builders[0].src).toBe('package.json');
    expect(builders.length).toBe(1);
    expect(errorRoutes.length).toBe(0);
  });

  it('nuxt', async () => {
    const pkg = {
      scripts: { build: 'nuxt build' },
      dependencies: { nuxt: '2.8.1' },
    };
    const files = ['package.json', 'pages/index.js'];

    const { builders, errorRoutes } = await invokeDetectBuildersAndThrow(
      files,
      pkg,
      {
        featHandleMiss,
      }
    );
    expect(builders[0].use).toBe('@vercel/static-build');
    expect(builders[0].src).toBe('package.json');
    expect(builders.length).toBe(1);
    expect(errorRoutes.length).toBe(1);
    expect((errorRoutes[0] as Source).status).toBe(404);
  });

  it('nuxt + tag canary', async () => {
    const pkg = {
      scripts: { build: 'nuxt build' },
      dependencies: { nuxt: '2.8.1' },
    };
    const files = ['package.json', 'pages/index.js'];

    const { builders, errorRoutes } = await invokeDetectBuildersAndThrow(
      files,
      pkg,
      {
        tag: 'canary',
        featHandleMiss,
      }
    );
    expect(builders[0].use).toBe('@vercel/static-build@canary');
    expect(builders[0].src).toBe('package.json');
    expect(builders.length).toBe(1);
    expect(errorRoutes.length).toBe(1);
    expect((errorRoutes[0] as Source).status).toBe(404);
  });

  it('package.json with no build + api', async () => {
    const pkg = { dependencies: { next: '9.0.0' } };
    const files = ['package.json', 'api/[endpoint].js'];

    const { builders, errorRoutes } = await invokeDetectBuildersAndThrow(
      files,
      pkg,
      {
        featHandleMiss,
      }
    );
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].src).toBe('api/[endpoint].js');
    expect(builders.length).toBe(1);
    expect(errorRoutes.length).toBe(1);
    expect((errorRoutes[0] as Source).status).toBe(404);
  });

  it('package.json with no build + public directory', async () => {
    const pkg = { dependencies: { next: '9.0.0' } };
    const files = ['package.json', 'public/index.html'];

    const { builders, errors } = await invokeDetectBuilders(files, pkg, {
      featHandleMiss,
    });
    expect(builders).toHaveLength(0);
    expect(errors.length).toBe(1);
  });

  it('no package.json + api', async () => {
    const files = ['api/[endpoint].js', 'api/[endpoint]/[id].js'];

    const { builders } = await invokeDetectBuildersAndThrow(files, undefined, {
      featHandleMiss,
    });
    expect(builders.length).toBe(2);
  });

  it('no package.json + no api', async () => {
    const files = ['index.html'];

    const { builders } = await invokeDetectBuildersAndThrow(files, undefined, {
      featHandleMiss,
    });
    expect(builders).toHaveLength(0);
  });

  it('package.json + api + canary', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      dependencies: { next: '9.0.0' },
    };
    const files = [
      'pages/index.js',
      'api/[endpoint].js',
      'api/[endpoint]/[id].js',
    ];

    const { builders } = await invokeDetectBuildersAndThrow(files, pkg, {
      tag: 'canary',
      featHandleMiss,
    });
    expect(builders[0].use).toBe('@vercel/node@canary');
    expect(builders[1].use).toBe('@vercel/node@canary');
    expect(builders[2].use).toBe('@vercel/next@canary');
    expect(builders.length).toBe(3);
  });

  it('package.json + api + latest', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      dependencies: { next: '9.0.0' },
    };
    const files = [
      'pages/index.js',
      'api/[endpoint].js',
      'api/[endpoint]/[id].js',
    ];

    const { builders } = await invokeDetectBuildersAndThrow(files, pkg, {
      tag: 'latest',
      featHandleMiss,
    });
    expect(builders[0].use).toBe('@vercel/node@latest');
    expect(builders[1].use).toBe('@vercel/node@latest');
    expect(builders[2].use).toBe('@vercel/next@latest');
    expect(builders.length).toBe(3);
  });

  it('package.json + api + random tag', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      dependencies: { next: '9.0.0' },
    };
    const files = [
      'pages/index.js',
      'api/[endpoint].js',
      'api/[endpoint]/[id].js',
    ];

    const { builders } = await invokeDetectBuildersAndThrow(files, pkg, {
      tag: 'haha',
      featHandleMiss,
    });
    expect(builders[0].use).toBe('@vercel/node@haha');
    expect(builders[1].use).toBe('@vercel/node@haha');
    expect(builders[2].use).toBe('@vercel/next@haha');
    expect(builders.length).toBe(3);
  });

  it('next.js pages/api + api', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      dependencies: { next: '9.0.0' },
    };
    const files = ['api/user.js', 'pages/api/user.js'];

    const { warnings, builders } = await invokeDetectBuildersAndThrow(
      files,
      pkg,
      {
        featHandleMiss,
      }
    );

    expect(warnings[0]).toBeDefined();
    expect(warnings[0].code).toBe('conflicting_files');

    expect(builders.length).toBe(2);
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[1].use).toBe('@vercel/next');
  });

  it('many static files + one api file', async () => {
    const files = Array.from({ length: 5000 }).map((_, i) => `file${i}.html`);
    files.push('api/index.ts');
    const { builders, errorRoutes } = await invokeDetectBuildersAndThrow(
      files,
      undefined,
      {
        featHandleMiss,
      }
    );

    expect(builders.length).toBe(2);
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].src).toBe('api/index.ts');
    expect(builders[1].use).toBe('@vercel/static');
    expect(builders[1].src).toBe(REGEX_NON_VERCEL_PLATFORM_FILES);
    expect(errorRoutes.length).toBe(1);
    expect((errorRoutes[0] as Source).status).toBe(404);
  });

  it('functions with nextjs', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      dependencies: { next: '9.0.0' },
    };
    const functions = {
      'pages/api/teams/**': {
        memory: 128,
        maxDuration: 10,
      },
    };
    const files = [
      'package.json',
      'pages/index.js',
      'pages/api/teams/members.ts',
    ];
    const { builders } = await invokeDetectBuildersAndThrow(files, pkg, {
      functions,
      featHandleMiss,
    });

    expect(builders.length).toBe(1);
    expect(builders[0]).toEqual({
      src: 'package.json',
      use: '@vercel/next',
      config: {
        zeroConfig: true,
        functions: {
          'pages/api/teams/**': {
            memory: 128,
            maxDuration: 10,
          },
        },
      },
    });
  });

  it('extend with functions', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      dependencies: { next: '9.0.0' },
    };
    const functions = {
      'api/users/*.ts': {
        runtime: 'my-custom-runtime-package@1.0.0',
      },
      'api/teams/members.ts': {
        memory: 128,
        maxDuration: 10,
      },
    };
    const files = [
      'package.json',
      'pages/index.js',
      'api/users/[id].ts',
      'api/teams/members.ts',
    ];
    const { builders } = await invokeDetectBuildersAndThrow(files, pkg, {
      functions,
      featHandleMiss,
    });

    expect(builders.length).toBe(3);
    expect(builders[0]).toEqual({
      src: 'api/teams/members.ts',
      use: '@vercel/node',
      config: {
        zeroConfig: true,
        functions: {
          'api/teams/members.ts': {
            memory: 128,
            maxDuration: 10,
          },
        },
      },
    });
    expect(builders[1]).toEqual({
      src: 'api/users/[id].ts',
      use: 'my-custom-runtime-package@1.0.0',
      config: {
        zeroConfig: true,
        functions: {
          'api/users/*.ts': {
            runtime: 'my-custom-runtime-package@1.0.0',
          },
        },
      },
    });
    expect(builders[2]).toEqual({
      src: 'package.json',
      use: '@vercel/next',
      config: {
        zeroConfig: true,
      },
    });
  });

  it('invalid function key', async () => {
    const functions = { ['a'.repeat(1000)]: { memory: 128 } };
    const files = ['pages/index.ts'];
    const { builders, errors } = await invokeDetectBuilders(files, null, {
      functions,
      featHandleMiss,
    });

    expect(builders).toHaveLength(0);
    expect(errors.length).toBe(1);
    expect(errors[0].code).toBe('invalid_function_glob');
  });

  it('invalid function maxDuration', async () => {
    const functions = { 'pages/index.ts': { maxDuration: -1 } };
    const files = ['pages/index.ts'];
    const { builders, errors } = await invokeDetectBuilders(files, null, {
      functions,
      featHandleMiss,
    });

    expect(builders).toHaveLength(0);
    expect(errors.length).toBe(1);
    expect(errors[0].code).toBe('invalid_function_duration');
  });

  it('invalid function memory', async () => {
    const functions = { 'pages/index.ts': { memory: 127 } };
    const files = ['pages/index.ts'];
    const { builders, errors } = await invokeDetectBuilders(files, null, {
      functions,
      featHandleMiss,
    });

    expect(builders).toHaveLength(0);
    expect(errors.length).toBe(1);
    expect(errors[0].code).toBe('invalid_function_memory');
  });

  it('should build with function memory not dividable by 64', async () => {
    const functions = { 'api/index.ts': { memory: 1000 } };
    const files = ['api/index.ts'];
    const { builders, errors } = await invokeDetectBuilders(files, null, {
      functions,
      featHandleMiss,
    });

    expect(builders[0].use).toBe('@vercel/node');
    expect(errors).toHaveLength(0);
  });

  it('missing runtime version', async () => {
    const functions = { 'pages/index.ts': { runtime: 'haha' } };
    const files = ['pages/index.ts'];
    const { builders, errors } = await invokeDetectBuilders(files, null, {
      functions,
      featHandleMiss,
    });

    expect(builders).toHaveLength(0);
    expect(errors.length).toBe(1);
    expect(errors[0].code).toBe('invalid_function_runtime');
  });

  it('use a custom runtime', async () => {
    const functions = { 'api/user.php': { runtime: 'vercel-php@0.1.0' } };
    const files = ['api/user.php'];
    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      functions,
      featHandleMiss,
    });

    expect(builders.length).toBe(1);
    expect(builders[0].use).toBe('vercel-php@0.1.0');
  });

  it('use a custom runtime but without a source', async () => {
    const functions = { 'api/user.php': { runtime: 'vercel-php@0.1.0' } };
    const files = ['api/team.js'];
    const { errors } = await invokeDetectBuilders(files, null, {
      functions,
      featHandleMiss,
    });

    expect(errors.length).toBe(1);
    expect(errors[0].code).toBe('unused_function');
  });

  it('do not allow empty functions', async () => {
    const functions = { 'api/user.php': {} };
    const files = ['api/user.php'];
    const { errors } = await invokeDetectBuilders(files, null, {
      functions,
      featHandleMiss,
    });

    expect(errors.length).toBe(1);
    expect(errors[0].code).toBe('invalid_function');
  });

  it('do not allow null functions', async () => {
    const functions = { 'api/user.php': null };
    const files = ['api/user.php'];

    const { errors } = await invokeDetectBuilders(files, null, {
      // @ts-ignore - allow bad type to be passed in
      functions,
      featHandleMiss,
    });

    expect(errors.length).toBe(1);
    expect(errors[0].code).toBe('invalid_function');
  });

  it('Do not allow functions that are not used by @vercel/next', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      dependencies: { next: '9.0.0' },
    };
    const functions = { 'test.js': { memory: 1024 } };
    const files = ['pages/index.js', 'test.js'];

    const { errors } = await invokeDetectBuilders(files, pkg, {
      functions,
      featHandleMiss,
    });

    expect(errors).toBeDefined();
    expect(errors[0].code).toBe('unused_function');
  });

  it('Must include includeFiles config property', async () => {
    const functions = {
      'api/test.js': { includeFiles: 'text/include.txt' },
    };
    const files = ['api/test.js'];

    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      functions,
      featHandleMiss,
    });

    expect(builders).not.toHaveLength(0);
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].config).toMatchObject({
      functions,
      zeroConfig: true,
      includeFiles: 'text/include.txt',
    });
  });

  it('Must include excludeFiles config property', async () => {
    const functions = {
      'api/test.js': { excludeFiles: 'text/exclude.txt' },
    };
    const files = ['api/test.js'];

    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      functions,
      featHandleMiss,
    });

    expect(builders).not.toHaveLength(0);
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].config).toMatchObject({
      functions,
      zeroConfig: true,
      excludeFiles: 'text/exclude.txt',
    });
  });

  it('Must include excludeFiles and includeFiles config property', async () => {
    const functions = {
      'api/test.js': {
        excludeFiles: 'text/exclude.txt',
        includeFiles: 'text/include.txt',
      },
    };
    const files = ['api/test.js'];

    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      functions,
      featHandleMiss,
    });

    expect(builders).not.toHaveLength(0);
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].config).toMatchObject({
      functions,
      zeroConfig: true,
      excludeFiles: 'text/exclude.txt',
      includeFiles: 'text/include.txt',
    });
  });

  it('Must fail for includeFiles config property', async () => {
    const functions = {
      'api/test.js': { includeFiles: { test: 1 } },
    };
    const files = ['api/test.js'];

    const { errors } = await invokeDetectBuilders(files, null, {
      // @ts-ignore - allow bad type to be passed in
      functions,
      featHandleMiss,
    });

    expect(errors).not.toBe(null);
    expect(errors[0].code).toBe('invalid_function_property');
  });

  it('Must fail for excludeFiles config property', async () => {
    const functions = {
      'api/test.js': { excludeFiles: { test: 1 } },
    };
    const files = ['api/test.js'];

    const { errors } = await invokeDetectBuilders(files, null, {
      // @ts-ignore - allow bad type to be passed in
      functions,
      featHandleMiss,
    });

    expect(errors).not.toBe(null);
    expect(errors[0].code).toBe('invalid_function_property');
  });

  it('Must fail when function patterns start with a slash', async () => {
    const functions = {
      '/api/test.js': { memory: 128 },
    };
    const files = ['api/test.js', '/api/test.js'];

    const { errors } = await invokeDetectBuilders(files, null, {
      functions,
      featHandleMiss,
    });

    expect(errors).not.toBe(null);
    expect(errors[0].code).toBe('invalid_function_source');
  });

  it('Custom static output directory', async () => {
    const projectSettings = {
      outputDirectory: 'dist',
    };

    const files = ['dist/index.html', 'dist/style.css'];

    const {
      builders,
      defaultRoutes,
      redirectRoutes,
      rewriteRoutes,
      errorRoutes,
    } = await invokeDetectBuildersAndThrow(files, null, {
      projectSettings,
      featHandleMiss,
    });

    expect(builders.length).toBe(1);
    expect(builders[0].src).toBe('dist/**/*');
    expect(builders[0].use).toBe('@vercel/static');

    expect(defaultRoutes).toStrictEqual([]);
    expect(redirectRoutes).toStrictEqual([]);
    expect(rewriteRoutes).toStrictEqual([]);
    expect(errorRoutes.length).toBe(1);
    expect((errorRoutes[0] as Source).status).toBe(404);
  });

  it('Custom static output directory with api', async () => {
    const projectSettings = {
      outputDirectory: 'output',
    };

    const files = ['api/user.ts', 'output/index.html', 'output/style.css'];

    const {
      builders,
      defaultRoutes,
      redirectRoutes,
      rewriteRoutes,
      errorRoutes,
    } = await invokeDetectBuildersAndThrow(files, null, {
      projectSettings,
      featHandleMiss,
    });

    expect(builders.length).toBe(2);
    expect(builders[1].src).toBe('output/**/*');
    expect(builders[1].use).toBe('@vercel/static');

    expect(defaultRoutes.length).toBe(2);
    expect((defaultRoutes[0] as Handler).handle).toBe('miss');
    expect((defaultRoutes[1] as Source).dest).toBe('/api/$1');
    expect(redirectRoutes).toStrictEqual([]);
    expect(rewriteRoutes.length).toBe(1);
    expect((rewriteRoutes[0] as Source).status).toBe(404);
    expect(errorRoutes.length).toBe(1);
    expect((errorRoutes[0] as Source).status).toBe(404);
  });

  it('Framework with non-package.json entrypoint', async () => {
    const files = ['config.yaml'];
    const projectSettings = {
      framework: 'hugo',
    };

    const { builders, errorRoutes } = await invokeDetectBuildersAndThrow(
      files,
      null,
      {
        projectSettings,
        featHandleMiss,
      }
    );

    expect(builders).toEqual([
      {
        use: '@vercel/static-build',
        src: 'config.yaml',
        config: {
          zeroConfig: true,
          framework: 'hugo',
        },
      },
    ]);
    expect(errorRoutes.length).toBe(1);
    expect((errorRoutes[0] as Source).status).toBe(404);
  });

  const redwoodFiles = [
    'package.json',
    'web/package.json',
    'web/public/robots.txt',
    'web/src/index.html',
    'web/src/index.css',
    'web/src/index.js',
    'api/package.json',
    'api/prisma/seeds.js',
    'api/src/functions/graphql.js',
    'api/src/graphql/.keep',
    'api/src/services/.keep',
    'api/src/lib/db.js',
  ];

  it('RedwoodJS should only use Redwood builder and not Node builder', async () => {
    const files = [...redwoodFiles].sort();
    const projectSettings = {
      framework: 'redwoodjs',
    };

    const { builders, defaultRoutes, rewriteRoutes, errorRoutes } =
      await invokeDetectBuildersAndThrow(files, null, {
        projectSettings,
        featHandleMiss,
      });

    expect(builders).toStrictEqual([
      {
        use: '@vercel/redwood',
        src: 'package.json',
        config: {
          zeroConfig: true,
          framework: 'redwoodjs',
        },
      },
    ]);
    expect(defaultRoutes).toStrictEqual([]);
    expect(rewriteRoutes).toStrictEqual([]);
    expect(errorRoutes).toStrictEqual([
      {
        status: 404,
        src: '^(?!/api).*$',
        dest: '/404.html',
      },
    ]);
  });

  it('RedwoodJS should allow usage of non-js API and not add 404 api route', async () => {
    const files = [...redwoodFiles, 'api/golang.go', 'api/python.py'].sort();
    const projectSettings = {
      framework: 'redwoodjs',
    };

    const { builders, defaultRoutes, rewriteRoutes, errorRoutes } =
      await invokeDetectBuildersAndThrow(files, null, {
        projectSettings,
        featHandleMiss,
      });

    expect(builders).toStrictEqual([
      {
        use: '@vercel/go',
        src: 'api/golang.go',
        config: {
          zeroConfig: true,
        },
      },
      {
        use: '@vercel/python',
        src: 'api/python.py',
        config: {
          zeroConfig: true,
        },
      },
      {
        use: '@vercel/redwood',
        src: 'package.json',
        config: {
          zeroConfig: true,
          framework: 'redwoodjs',
        },
      },
    ]);
    expect(defaultRoutes).toStrictEqual([
      { handle: 'miss' },
      {
        src: '^/api/(.+)(?:\\.(?:go|py))$',
        dest: '/api/$1',
        check: true,
      },
    ]);
    expect(rewriteRoutes).toStrictEqual([]);
    expect(errorRoutes).toStrictEqual([
      {
        status: 404,
        src: '^(?!/api).*$',
        dest: '/404.html',
      },
    ]);
  });

  it('No framework, only package.json', async () => {
    const files = ['package.json'];
    const pkg = {
      scripts: {
        build: 'build.sh',
      },
    };

    const { builders, errorRoutes } = await invokeDetectBuildersAndThrow(
      files,
      pkg,
      {
        featHandleMiss,
      }
    );

    expect(builders).toEqual([
      {
        use: '@vercel/static-build',
        src: 'package.json',
        config: {
          zeroConfig: true,
        },
      },
    ]);
    expect(errorRoutes.length).toBe(1);
    expect((errorRoutes[0] as Source).status).toBe(404);
  });

  it('Framework with an API', async () => {
    const files = ['config.rb', 'api/date.rb'];
    const projectSettings = { framework: 'middleman' };

    const { builders, errorRoutes } = await invokeDetectBuildersAndThrow(
      files,
      null,
      {
        projectSettings,
        featHandleMiss,
      }
    );

    expect(builders).toEqual([
      {
        use: '@vercel/ruby',
        src: 'api/date.rb',
        config: {
          zeroConfig: true,
        },
      },
      {
        use: '@vercel/static-build',
        src: 'config.rb',
        config: {
          zeroConfig: true,
          framework: 'middleman',
        },
      },
    ]);
    expect(errorRoutes.length).toBe(1);
    expect((errorRoutes[0] as Source).status).toBe(404);
  });

  it('Error for non-api functions', async () => {
    const files = ['server/hello.ts', 'public/index.html'];
    const functions = {
      'server/**/*.ts': {
        runtime: '@vercel/node@1.3.1',
      },
    };

    const { errors } = await invokeDetectBuilders(files, null, {
      functions,
      featHandleMiss,
    });

    expect(errors).toEqual([
      {
        code: 'unused_function',
        message: `The pattern "server/**/*.ts" defined in \`functions\` doesn't match any Serverless Functions inside the \`api\` directory.`,
        action: 'Learn More',
        link: 'https://vercel.link/unmatched-function-pattern',
      },
    ]);
  });

  it('All static if `buildCommand` is an empty string', async () => {
    const files = ['index.html'];
    const projectSettings = { buildCommand: '' };
    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      projectSettings,
      featHandleMiss,
    });

    expect(builders).toHaveLength(0);
  });

  it('All static if `outputDirectory` is an empty string', async () => {
    const files = ['index.html'];
    const projectSettings = { outputDirectory: '' };
    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      projectSettings,
      featHandleMiss,
    });

    expect(builders).toHaveLength(0);
  });

  it('All static if `buildCommand` is an empty string with an `outputDirectory`', async () => {
    const files = ['out/index.html'];
    const projectSettings = { buildCommand: '', outputDirectory: 'out' };
    const { builders, errorRoutes } = await invokeDetectBuildersAndThrow(
      files,
      null,
      {
        projectSettings,
        featHandleMiss,
      }
    );

    expect(builders[0].use).toBe('@vercel/static');
    expect(builders[0].src).toBe('out/**/*');
    expect(errorRoutes.length).toBe(1);
    expect((errorRoutes[0] as Source).status).toBe(404);
  });

  it('do not require build script when `buildCommand` is an empty string', async () => {
    const files = ['index.html', 'about.html', 'package.json'];
    const projectSettings = { buildCommand: '', outputDirectory: '' };
    const pkg = {
      scripts: {
        build: 'false',
      },
    };

    const { builders } = await invokeDetectBuildersAndThrow(files, pkg, {
      projectSettings,
      featHandleMiss,
    });
    expect(builders).toHaveLength(0);
  });

  it('no package.json + no build + root-level "middleware.js"', async () => {
    const files = ['middleware.js', 'index.html', 'web/middleware.js'];
    const { builders, rewriteRoutes } = await invokeDetectBuildersAndThrow(
      files,
      null,
      {
        featHandleMiss,
      }
    );

    expect(rewriteRoutes).toHaveLength(0);
    expect(builders).toHaveLength(2);
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].src).toBe('middleware.js');
    expect(builders[0].config?.middleware).toEqual(true);
    expect(builders[1].use).toBe('@vercel/static');
    expect(builders[1].src).toBe(REGEX_NON_VERCEL_PLATFORM_FILES);
    expect(builders.length).toBe(2);
  });

  it('no package.json + no build + root-level "middleware.ts"', async () => {
    const files = ['middleware.ts', 'index.html', 'web/middleware.js'];
    const { builders, rewriteRoutes } = await invokeDetectBuildersAndThrow(
      files,
      null,
      {
        featHandleMiss,
      }
    );

    expect(rewriteRoutes).toHaveLength(0);
    expect(builders).toHaveLength(2);
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[0].src).toBe('middleware.ts');
    expect(builders[0].config?.middleware).toEqual(true);
    expect(builders[1].use).toBe('@vercel/static');
    expect(builders[1].src).toBe(REGEX_NON_VERCEL_PLATFORM_FILES);
    expect(builders.length).toBe(2);
  });

  it('builds the configured proxy instead of root middleware', async () => {
    const files = ['proxy.ts', 'middleware.ts', 'index.html'];
    const { builders, rewriteRoutes } = await invokeDetectBuildersAndThrow(
      files,
      null,
      {
        featHandleMiss,
        proxy: { entrypoint: 'proxy.ts', matcher: '/api/:func*' },
      }
    );

    expect(rewriteRoutes).toHaveLength(0);
    expect(builders).toEqual([
      {
        src: 'proxy.ts',
        use: '@vercel/node',
        config: {
          middleware: true,
          middlewareRuntime: 'nodejs',
          middlewareMatcher: '/api/:func*',
          zeroConfig: true,
        },
      },
      {
        src: REGEX_NON_VERCEL_PLATFORM_FILES.replace('}', ',proxy.ts}'),
        use: '@vercel/static',
        config: {
          zeroConfig: true,
        },
      },
    ]);
  });

  it('builds a nested JavaScript proxy entrypoint', async () => {
    const files = ['routing/proxy.js', 'index.html'];
    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      featHandleMiss,
      proxy: { entrypoint: 'routing/proxy.js' },
    });

    expect(builders[0]).toEqual({
      src: 'routing/proxy.js',
      use: '@vercel/node',
      config: {
        middleware: true,
        middlewareRuntime: 'nodejs',
        zeroConfig: true,
      },
    });
    expect(builders[1].src).toBe(
      REGEX_NON_VERCEL_PLATFORM_FILES.replace('}', ',routing/proxy.js}')
    );
  });

  it('applies functions config targeting the proxy entrypoint', async () => {
    const { builders } = await invokeDetectBuildersAndThrow(
      ['proxy.ts'],
      null,
      {
        proxy: { entrypoint: 'proxy.ts' },
        functions: {
          'proxy.ts': {
            maxDuration: 10,
            memory: 1024,
          },
        },
      }
    );

    expect(builders[0]).toEqual({
      src: 'proxy.ts',
      use: '@vercel/node',
      config: {
        functions: {
          'proxy.ts': {
            maxDuration: 10,
            memory: 1024,
          },
        },
        middleware: true,
        middlewareRuntime: 'nodejs',
        zeroConfig: true,
      },
    });
  });

  it.each([
    'proxy.ts',
    '**/*.ts',
  ])('uses a functions runtime targeting the proxy through %s', async pattern => {
    const { builders } = await invokeDetectBuildersAndThrow(
      ['proxy.ts'],
      null,
      {
        proxy: { entrypoint: 'proxy.ts' },
        functions: {
          [pattern]: {
            runtime: 'some-runtime@1.0.0',
          },
        },
      }
    );

    expect(builders[0]).toEqual({
      src: 'proxy.ts',
      use: 'some-runtime@1.0.0',
      config: {
        functions: {
          [pattern]: {
            runtime: 'some-runtime@1.0.0',
          },
        },
        middleware: true,
        zeroConfig: true,
      },
    });
  });

  it('rejects unsupported proxy entrypoint extensions', async () => {
    const { errors } = await detectBuilders(['proxy.mjs'], null, {
      proxy: { entrypoint: 'proxy.mjs' },
    });

    expect(errors).toEqual([
      {
        code: 'invalid_proxy_entrypoint',
        message:
          'The `proxy.entrypoint` must be a `.js` or `.ts` file path, or a Python `module:attr`.',
      },
    ]);
  });

  it('rejects an invalid proxy matcher', async () => {
    const { errors } = await detectBuilders(['proxy.ts'], null, {
      proxy: { entrypoint: 'proxy.ts', matcher: 'api/:func*' },
    });

    expect(errors).toEqual([
      {
        code: 'invalid_proxy_matcher',
        message:
          'The `proxy.matcher` value must be a path matcher starting with `/`, or an array of path matchers starting with `/`.',
      },
    ]);
  });

  it('rejects a proxy entrypoint that does not exist', async () => {
    const { errors } = await detectBuilders(['index.html'], null, {
      proxy: { entrypoint: 'proxy.ts' },
    });

    expect(errors).toEqual([
      {
        code: 'proxy_entrypoint_not_found',
        message: 'The `proxy.entrypoint` `proxy.ts` does not exist.',
      },
    ]);
  });

  it('rejects proxy configuration for framework-owned middleware', async () => {
    const { errors } = await detectBuilders(
      ['proxy.ts', 'package.json'],
      null,
      {
        proxy: { entrypoint: 'proxy.ts' },
        projectSettings: { framework: 'nextjs' },
      }
    );

    expect(errors).toEqual([
      {
        code: 'proxy_framework_conflict',
        message:
          'The `proxy` property cannot be used with Next.js because the framework builds its own routing middleware.',
      },
    ]);
  });

  it.each([
    'fastapi',
    'flask',
    'django',
    'python',
    'go',
    'hugo',
    'ruby',
    'jekyll',
    'middleman',
    'rust',
    'actix-web',
    'axum',
    'zola',
  ])('rejects a node proxy entrypoint for a %s app', async framework => {
    const appRuntime = inferBuilderRuntimeFromFramework(framework);
    const { errors } = await detectBuilders(['proxy.ts'], null, {
      proxy: { entrypoint: 'proxy.ts' },
      projectSettings: { framework },
    });

    expect(errors).toEqual([
      {
        code: 'proxy_runtime_mismatch',
        message:
          `The \`proxy.entrypoint\` \`proxy.ts\` uses the node runtime, ` +
          `but the app uses the ${appRuntime} runtime. ` +
          `The proxy and app must use the same runtime.`,
      },
    ]);
  });

  it.each([
    'node',
    'bun',
    'express',
    'hono',
    'vue',
    'gatsby',
    'create-react-app',
  ])('allows a node proxy entrypoint for a node app (framework: %s)', async framework => {
    const { errors } = await detectBuilders(['proxy.ts'], null, {
      proxy: { entrypoint: 'proxy.ts' },
      projectSettings: { framework },
    });

    expect(errors).toBeNull();
  });

  it.each([
    'services',
    'container',
    undefined,
  ])('waives proxy runtime validation for framework: %s', async framework => {
    const { errors } = await detectBuilders(
      ['proxy.ts', 'package.json'],
      null,
      {
        proxy: { entrypoint: 'proxy.ts' },
        projectSettings: framework ? { framework } : {},
      }
    );

    expect(errors).toBeNull();
  });

  it('raises proxy_framework_conflict for a matching-runtime proxy with nextjs', async () => {
    const { errors } = await detectBuilders(
      ['proxy.ts', 'package.json'],
      null,
      {
        proxy: { entrypoint: 'proxy.ts' },
        projectSettings: { framework: 'nextjs' },
      }
    );

    expect(errors).toEqual([
      { code: 'proxy_framework_conflict', message: expect.any(String) },
    ]);
  });

  it('raises a runtime mismatch before proxy_framework_conflict for nextjs', async () => {
    process.env.VERCEL_PYTHON_PROXY = '1';
    try {
      const { errors } = await detectBuilders(
        ['proxy.py', 'package.json'],
        null,
        {
          proxy: { entrypoint: 'proxy:app' },
          projectSettings: { framework: 'nextjs' },
        }
      );

      expect(errors).toEqual([
        { code: 'proxy_runtime_mismatch', message: expect.any(String) },
      ]);
    } finally {
      delete process.env.VERCEL_PYTHON_PROXY;
    }
  });

  it('rejects root middleware for a fastapi app', async () => {
    const { errors } = await detectBuilders(['middleware.ts'], null, {
      projectSettings: { framework: 'fastapi' },
    });

    expect(errors).toEqual([
      {
        code: 'proxy_runtime_mismatch',
        message:
          'The middleware `middleware.ts` uses the node runtime, ' +
          'but the app uses the python runtime. ' +
          'The middleware and app must use the same runtime.',
      },
    ]);
  });

  it('allows root middleware for an express app', async () => {
    const { errors } = await detectBuilders(
      ['middleware.ts', 'package.json'],
      null,
      { projectSettings: { framework: 'express' } }
    );

    expect(errors).toBeNull();
  });

  it('ignores a nested middleware.ts for a python app', async () => {
    const { errors } = await detectBuilders(['web/middleware.ts'], null, {
      projectSettings: { framework: 'fastapi' },
    });

    expect(errors).toBeNull();
  });

  it('validates the proxy entrypoint instead of root middleware', async () => {
    process.env.VERCEL_PYTHON_PROXY = '1';
    try {
      const { errors } = await detectBuilders(
        ['proxy.py', 'middleware.ts'],
        null,
        {
          proxy: { entrypoint: 'proxy:app' },
          projectSettings: { framework: 'fastapi' },
        }
      );

      expect(errors).toBeNull();
    } finally {
      delete process.env.VERCEL_PYTHON_PROXY;
    }
  });

  it('should not add middleware builder when "nextjs" framework is selected', async () => {
    const files = ['package.json', 'pages/index.ts', 'middleware.ts'];
    const projectSettings = {
      framework: 'nextjs',
    };
    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      projectSettings,
      featHandleMiss,
    });
    expect(builders).toEqual([
      {
        use: '@vercel/next',
        src: 'package.json',
        config: {
          zeroConfig: true,
          framework: projectSettings.framework,
        },
      },
    ]);
  });

  it('should not add middleware builder when building "nextjs"', async () => {
    const files = ['package.json', 'pages/index.ts', 'middleware.ts'];
    const pkg = {
      scripts: { build: 'next build' },
      dependencies: { next: '12.2.0' },
    };
    const projectSettings = {
      framework: null, // "Other" framework
      createdAt: Date.parse('2020-02-01'),
    };
    const { builders } = await invokeDetectBuildersAndThrow(files, pkg, {
      projectSettings,
      featHandleMiss,
    });
    expect(builders).toEqual([
      {
        use: '@vercel/next',
        src: 'package.json',
        config: {
          zeroConfig: true,
        },
      },
    ]);
  });

  it('should add middleware builder with "remix" framework preset', async () => {
    const files = ['package.json', 'app/routes/index.ts', 'middleware.ts'];
    const projectSettings = {
      framework: 'remix',
    };
    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      projectSettings,
      featHandleMiss,
    });
    expect(builders).toEqual([
      {
        src: 'middleware.ts',
        use: '@vercel/node',
        config: {
          middleware: true,
          zeroConfig: true,
        },
      },
      {
        use: '@vercel/remix-builder',
        src: 'package.json',
        config: {
          framework: 'remix',
          zeroConfig: true,
        },
      },
    ]);
  });

  it('should ignore middleware with "storybook" framework preset', async () => {
    const files = ['package.json', 'app/routes/index.ts', 'middleware.ts'];
    const projectSettings = {
      framework: 'storybook',
    };
    const { builders } = await invokeDetectBuildersAndThrow(files, null, {
      projectSettings,
      featHandleMiss,
    });
    expect(builders).toEqual([
      {
        use: '@vercel/static-build',
        src: 'package.json',
        config: {
          framework: 'storybook',
          zeroConfig: true,
        },
      },
    ]);
  });
});

describe('Test `detectRoutes`', () => {
  it('package.json is not a default route', async () => {
    const files = ['api/user.go', 'api/team.js', 'api/package.json'];

    const { defaultRoutes } = await invokeDetectBuildersAndThrow(files);
    expect(defaultRoutes.length).toBe(3);
    expect(defaultRoutes[0].dest).toBe('/api/team.js');
    expect(defaultRoutes[1].dest).toBe('/api/user.go');
    expect(defaultRoutes[2].dest).not.toBeDefined();
    expect(defaultRoutes[2].status).toBe(404);
  });

  it('conflicting file path with same name', async () => {
    const files = ['api/user.go', 'api/user.js'];

    const { errors } = await invokeDetectBuilders(files);
    expect(errors[0].code).toBe('conflicting_file_path');
  });

  it('conflicting file path with placeholders', async () => {
    const files = ['api/[user].go', 'api/[team]/[id].js'];

    const { errors } = await invokeDetectBuilders(files);
    expect(errors[0].code).toBe('conflicting_file_path');
  });

  it('conflicting file path with same placeholder name', async () => {
    const files = ['api/[team]/[team].js'];

    const { errors } = await invokeDetectBuilders(files);
    expect(errors[0].code).toBe('conflicting_path_segment');
  });

  it('conflicting file path with same name at subpath', async () => {
    const files = ['api/date/index.js', 'api/date/index.go'];

    const { defaultRoutes, errors } = await invokeDetectBuilders(files);
    expect(defaultRoutes).toBe(null);
    expect(errors[0].code).toBe('conflicting_file_path');
  });

  it('works with file and directory placeholder of same name', async () => {
    const files = ['api/[endpoint].js', 'api/[endpoint]/[id].js'];

    const { defaultRoutes } = await invokeDetectBuildersAndThrow(files);
    expect(defaultRoutes.length).toBe(3);
  });

  it('works with file and directory placeholder of same name 2', async () => {
    const files = [
      'public/index.html',
      'api/[endpoint].js',
      'api/[endpoint]/[id].js',
    ];

    const { defaultRoutes } = await invokeDetectBuildersAndThrow(files);
    expect(defaultRoutes[2].status).toBe(404);
    expect(defaultRoutes[2].src).toBe('^/api(/.*)?$');
    expect(defaultRoutes[3].src).toBe('/(.*)');
    expect(defaultRoutes[3].dest).toBe('/public/$1');
    expect(defaultRoutes.length).toBe(4);
  });

  it('works with static files with api files', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      devDependencies: { next: '9.0.0' },
    };
    const files = ['public/index.html', 'api/[endpoint].js'];

    const { defaultRoutes } = await invokeDetectBuildersAndThrow(files, pkg);
    // Next.js owns /api; we do not add catch-all 404
    expect(defaultRoutes.length).toBe(1);
  });

  it('works with static files', async () => {
    const files = ['public/index.html'];

    const { defaultRoutes } = await invokeDetectBuildersAndThrow(files);

    expect(defaultRoutes.length).toBe(1);
  });

  it('works with file and directory of same name', async () => {
    const files = ['api/date/index.js', 'api/date.js'];

    const { defaultRoutes } = await invokeDetectBuildersAndThrow(files);

    expect(defaultRoutes.length).toBe(3);
    expect(defaultRoutes[0].src).toBe('^/api/date(/|/index|/index\\.js)?$');
    expect(defaultRoutes[0].dest).toBe('/api/date/index.js');
    expect(defaultRoutes[1].src).toBe('^/api/(date/|date|date\\.js)$');
    expect(defaultRoutes[1].dest).toBe('/api/date.js');
  });

  it('works with file name and directory placeholder of same name', async () => {
    const files = ['api/date.js', 'api/[date]/index.js'];

    const { defaultRoutes } = await invokeDetectBuildersAndThrow(files);

    expect(defaultRoutes.length).toBe(3);
    expect(defaultRoutes[0].src).toBe('^/api/([^/]+)(/|/index|/index\\.js)?$');
    expect(defaultRoutes[0].dest).toBe('/api/[date]/index.js?date=$1');
    expect(defaultRoutes[1].src).toBe('^/api/(date/|date|date\\.js)$');
    expect(defaultRoutes[1].dest).toBe('/api/date.js');
  });

  it('works with files and type files of same names', async () => {
    const files = [
      'api/index.ts',
      'api/index.d.ts',
      'api/users/index.ts',
      'api/users/index.d.ts',
      'api/food.ts',
      'api/ts/gold.ts',
    ];
    const { builders, defaultRoutes } =
      await invokeDetectBuildersAndThrow(files);

    expect(builders.length).toBe(4);
    expect(builders[0].use).toBe('@vercel/node');
    expect(builders[1].use).toBe('@vercel/node');
    expect(builders[2].use).toBe('@vercel/node');
    expect(builders[3].use).toBe('@vercel/node');
    expect(defaultRoutes.length).toBe(5);
  });

  it('works with custom runtime', async () => {
    const functions = { 'api/user.php': { runtime: 'vercel-php@0.1.0' } };
    const files = ['api/user.php'];

    const { defaultRoutes } = await invokeDetectBuildersAndThrow(files, null, {
      functions,
    });

    expect(defaultRoutes.length).toBe(2);
    expect(defaultRoutes[0].dest).toBe('/api/user.php');
  });
});

describe('Test `detectRoutes` with `featHandleMiss=true`', () => {
  it('package.json is not a default route', async () => {
    const featHandleMiss = true;
    const files = ['api/user.go', 'api/team.js', 'api/package.json'];

    const { defaultRoutes, rewriteRoutes, errorRoutes } =
      await invokeDetectBuildersAndThrow(files, null, {
        featHandleMiss,
      });
    expect(defaultRoutes).toStrictEqual([
      { handle: 'miss' },
      {
        src: '^/api/(.+)(?:\\.(?:js|go))$',
        dest: '/api/$1',
        check: true,
      },
    ]);
    expect(rewriteRoutes).toStrictEqual([
      {
        status: 404,
        src: '^/api(/.*)?$',
      },
    ]);
    expect(errorRoutes).toStrictEqual([
      {
        status: 404,
        src: '^(?!/api).*$',
        dest: '/404.html',
      },
    ]);

    const pattern = new RegExp(errorRoutes[0].src!);

    [
      '/',
      '/index.html',
      '/page.html',
      '/page',
      '/another/index.html',
      '/another/page.html',
      '/another/page',
      '/another/sub/index.html',
      '/another/sub/page.html',
      '/another/sub/page',
      '/another/api',
      '/another/api/page.html',
      '/rapid',
      '/rapid/page.html',
      '/health-api.html',
    ].forEach(file => {
      expect(file).toMatch(pattern);
    });

    [
      '/api',
      '/api/',
      '/api/index.html',
      '/api/users.js',
      '/api/users',
      '/api/sub',
      '/api/sub/index.html',
      '/api/sub/users.js',
      '/api/sub/users',
    ].forEach(file => {
      expect(file).not.toMatch(pattern);
    });
  });

  it('conflicting file path with same name', async () => {
    const featHandleMiss = true;
    const files = ['api/user.go', 'api/user.js'];

    const { errors } = await invokeDetectBuilders(files, null, {
      featHandleMiss,
    });
    expect(errors[0].code).toBe('conflicting_file_path');
  });

  it('conflicting file path with placeholders', async () => {
    const featHandleMiss = true;
    const files = ['api/[user].go', 'api/[team]/[id].js'];

    const { errors } = await invokeDetectBuilders(files, null, {
      featHandleMiss,
    });
    expect(errors[0].code).toBe('conflicting_file_path');
  });

  it('conflicting file path with same placeholder name', async () => {
    const featHandleMiss = true;
    const files = ['api/[team]/[team].js'];

    const { errors } = await invokeDetectBuilders(files, null, {
      featHandleMiss,
    });
    expect(errors[0].code).toBe('conflicting_path_segment');
  });

  it('conflicting file path with same name at subpath', async () => {
    const featHandleMiss = true;
    const files = ['api/date/index.js', 'api/date/index.go'];

    const { defaultRoutes, errors } = await invokeDetectBuilders(files, null, {
      featHandleMiss,
    });
    expect(defaultRoutes).toBe(null);
    expect(errors[0].code).toBe('conflicting_file_path');
  });

  it('works with file and directory placeholder of same name', async () => {
    const featHandleMiss = true;
    const files = ['api/[endpoint].js', 'api/[endpoint]/[id].js'];

    const { defaultRoutes, rewriteRoutes } = await invokeDetectBuildersAndThrow(
      files,
      null,
      {
        featHandleMiss,
      }
    );
    expect(defaultRoutes).toStrictEqual([
      { handle: 'miss' },
      {
        src: '^/api/(.+)(?:\\.(?:js))$',
        dest: '/api/$1',
        check: true,
      },
    ]);
    expect(rewriteRoutes).toStrictEqual([
      {
        src: '^/api/([^/]+)/([^/]+)/?$',
        dest: '/api/[endpoint]/[id]?endpoint=$1&id=$2',
        check: true,
      },
      {
        src: '^/api/([^/]+)/?$',
        dest: '/api/[endpoint]?endpoint=$1',
        check: true,
      },
      {
        status: 404,
        src: '^/api(/.*)?$',
      },
    ]);
  });

  it('works with file and directory placeholder of same name 2', async () => {
    const featHandleMiss = true;
    const files = [
      'public/index.html',
      'api/[endpoint].js',
      'api/[endpoint]/[id].js',
    ];

    const { defaultRoutes, rewriteRoutes } = await invokeDetectBuildersAndThrow(
      files,
      null,
      {
        featHandleMiss,
      }
    );
    expect(defaultRoutes).toStrictEqual([
      { handle: 'miss' },
      {
        src: '^/api/(.+)(?:\\.(?:js))$',
        dest: '/api/$1',
        check: true,
      },
    ]);

    expect(rewriteRoutes).toStrictEqual([
      {
        src: '^/api/([^/]+)/([^/]+)/?$',
        dest: '/api/[endpoint]/[id]?endpoint=$1&id=$2',
        check: true,
      },
      {
        src: '^/api/([^/]+)/?$',
        dest: '/api/[endpoint]?endpoint=$1',
        check: true,
      },
      {
        status: 404,
        src: '^/api(/.*)?$',
      },
    ]);
  });

  it('works with static files with api files', async () => {
    const featHandleMiss = true;
    const pkg = {
      scripts: { build: 'next build' },
      devDependencies: { next: '9.0.0' },
    };

    const files = ['public/index.html', 'api/[endpoint].js'];

    const { defaultRoutes, rewriteRoutes } = await invokeDetectBuildersAndThrow(
      files,
      pkg,
      {
        featHandleMiss,
      }
    );
    expect(defaultRoutes).toStrictEqual([
      { handle: 'miss' },
      {
        src: '^/api/(.+)(?:\\.(?:js))$',
        dest: '/api/$1',
        check: true,
      },
    ]);
    // Next.js owns /api; we do not add catch-all 404
    expect(rewriteRoutes).toStrictEqual([
      {
        src: '^/api/([^/]+)/?$',
        dest: '/api/[endpoint]?endpoint=$1',
        check: true,
      },
    ]);
  });

  it('accepts an optional trailing slash on dynamic api routes', async () => {
    const featHandleMiss = true;
    const files = [
      'api/[id].js',
      'api/users/[id].js',
      'api/[id]/posts/[postId].js',
    ];

    const { rewriteRoutes } = await invokeDetectBuildersAndThrow(files, null, {
      featHandleMiss,
    });

    // Returns the `dest` of the first rewrite route that matches `path`.
    const resolve = (path: string) => {
      for (const route of rewriteRoutes as Source[]) {
        if (new RegExp(route.src).test(path)) {
          return route.dest ?? route.status;
        }
      }
      return null;
    };

    expect(resolve('/api/abc')).toBe('/api/[id]?id=$1');
    expect(resolve('/api/abc/')).toBe('/api/[id]?id=$1');
    expect(resolve('/api/users/abc')).toBe('/api/users/[id]?id=$1');
    expect(resolve('/api/users/abc/')).toBe('/api/users/[id]?id=$1');
    expect(resolve('/api/abc/posts/1')).toBe(
      '/api/[id]/posts/[postId]?id=$1&postId=$2'
    );
    expect(resolve('/api/abc/posts/1/')).toBe(
      '/api/[id]/posts/[postId]?id=$1&postId=$2'
    );
    // Only one optional trailing slash is accepted.
    expect(resolve('/api/users/abc//')).toBe(404);
  });

  it('works with api and page/api files', async () => {
    const featHandleMiss = true;
    const files = ['api/external.js', 'pages/api/internal.js'];
    const { builders, warnings } = await invokeDetectBuildersAndThrow(
      files,
      null,
      {
        featHandleMiss,
        projectSettings: { framework: 'nextjs' },
      }
    );
    expect(builders).toStrictEqual([
      {
        config: {
          zeroConfig: true,
        },
        src: 'api/external.js',
        use: '@vercel/node',
      },
      {
        config: {
          framework: 'nextjs',
          zeroConfig: true,
        },
        src: 'package.json',
        use: '@vercel/next',
      },
    ]);
    expect(warnings).toStrictEqual([
      {
        code: 'conflicting_files',
        message:
          'When using Next.js, it is recommended to place JavaScript Functions inside of the `pages/api` (provided by Next.js) directory instead of `api` (provided by Vercel). Other languages (Python, Go, etc) should still go in the `api` directory.',
        link: 'https://nextjs.org/docs/api-routes/introduction',
        action: 'Learn More',
      },
    ]);
  });

  it('works with api and page/api files 2', async () => {
    const featHandleMiss = true;
    const files = ['api/external.js', 'pages/api/internal.js'];
    const { builders, warnings } = await invokeDetectBuildersAndThrow(
      files,
      null,
      {
        featHandleMiss,
        tag: 'canary',
        projectSettings: { framework: 'nextjs' },
      }
    );
    expect(builders).toStrictEqual([
      {
        config: {
          zeroConfig: true,
        },
        src: 'api/external.js',
        use: '@vercel/node@canary',
      },
      {
        config: {
          framework: 'nextjs',
          zeroConfig: true,
        },
        src: 'package.json',
        use: '@vercel/next@canary',
      },
    ]);
    expect(warnings).toStrictEqual([
      {
        code: 'conflicting_files',
        message:
          'When using Next.js, it is recommended to place JavaScript Functions inside of the `pages/api` (provided by Next.js) directory instead of `api` (provided by Vercel). Other languages (Python, Go, etc) should still go in the `api` directory.',
        link: 'https://nextjs.org/docs/api-routes/introduction',
        action: 'Learn More',
      },
    ]);
  });

  it('works with api and page/api files 3', async () => {
    const featHandleMiss = true;
    const files = ['api/external.go', 'pages/api/internal.js'];
    const { builders, warnings } = await invokeDetectBuildersAndThrow(
      files,
      null,
      {
        featHandleMiss,
        projectSettings: { framework: 'nextjs' },
      }
    );
    expect(builders).toStrictEqual([
      {
        config: {
          zeroConfig: true,
        },
        src: 'api/external.go',
        use: '@vercel/go',
      },
      {
        config: {
          framework: 'nextjs',
          zeroConfig: true,
        },
        src: 'package.json',
        use: '@vercel/next',
      },
    ]);
    expect(warnings).toStrictEqual([]);
  });

  it('works with static files', async () => {
    const featHandleMiss = true;
    const files = ['public/index.html'];

    const { defaultRoutes } = await invokeDetectBuildersAndThrow(files, null, {
      featHandleMiss,
    });
    expect(defaultRoutes).toStrictEqual([]);
  });

  it('works with file and directory of same name', async () => {
    const featHandleMiss = true;
    const files = ['api/date/index.js', 'api/date.js'];

    const { defaultRoutes, rewriteRoutes } = await invokeDetectBuildersAndThrow(
      files,
      null,
      {
        featHandleMiss,
      }
    );
    expect(defaultRoutes).toStrictEqual([
      { handle: 'miss' },
      {
        src: '^/api/(.+)(?:\\.(?:js))$',
        dest: '/api/$1',
        check: true,
      },
    ]);

    expect(rewriteRoutes).toStrictEqual([
      {
        status: 404,
        src: '^/api(/.*)?$',
      },
    ]);
  });

  it('works with file name and directory placeholder of same name', async () => {
    const featHandleMiss = true;
    const files = ['api/date.js', 'api/[date]/index.js'];

    const { defaultRoutes, rewriteRoutes } = await invokeDetectBuildersAndThrow(
      files,
      null,
      {
        featHandleMiss,
      }
    );
    expect(defaultRoutes).toStrictEqual([
      { handle: 'miss' },
      {
        src: '^/api/(.+)(?:\\.(?:js))$',
        dest: '/api/$1',
        check: true,
      },
    ]);
    expect(rewriteRoutes).toStrictEqual([
      {
        src: '^/api/([^/]+)(/|/index|/index\\.js)?$',
        dest: '/api/[date]/index?date=$1',
        check: true,
      },
      {
        status: 404,
        src: '^/api(/.*)?$',
      },
    ]);
  });

  it('works with files and type files of same names', async () => {
    const featHandleMiss = true;
    const files = [
      'api/index.ts',
      'api/index.d.ts',
      'api/users/index.ts',
      'api/users/index.d.ts',
      'api/food.ts',
      'api/ts/gold.ts',
    ];
    const { defaultRoutes, rewriteRoutes } = await invokeDetectBuildersAndThrow(
      files,
      null,
      {
        featHandleMiss,
      }
    );

    expect(defaultRoutes).toStrictEqual([
      { handle: 'miss' },
      {
        src: '^/api/(.+)(?:\\.(?:ts))$',
        dest: '/api/$1',
        check: true,
      },
    ]);

    expect(rewriteRoutes).toStrictEqual([
      {
        status: 404,
        src: '^/api(/.*)?$',
      },
    ]);
  });

  it('works with custom runtime', async () => {
    const featHandleMiss = true;
    const functions = { 'api/user.php': { runtime: 'vercel-php@0.1.0' } };
    const files = ['api/user.php'];

    const { defaultRoutes, rewriteRoutes } = await invokeDetectBuildersAndThrow(
      files,
      null,
      {
        functions,
        featHandleMiss,
      }
    );
    expect(defaultRoutes).toStrictEqual([
      { handle: 'miss' },
      {
        src: '^/api/(.+)(?:\\.(?:php))$',
        dest: '/api/$1',
        check: true,
      },
    ]);

    expect(rewriteRoutes).toStrictEqual([
      {
        status: 404,
        src: '^/api(/.*)?$',
      },
    ]);
  });
});

describe('Test `detectRoutes` with `featHandleMiss=true`, `cleanUrls=true`', () => {
  const options = {
    featHandleMiss: true,
    cleanUrls: true,
  };

  function testHeaders(redirectRoutes: Route[] | null) {
    if (!redirectRoutes || redirectRoutes.length === 0) {
      throw new Error('Expected one redirect but found none');
    }
    expect(redirectRoutes).toBeDefined();
    expect(redirectRoutes.length).toBe(2);
  }

  it('package.json is not a default route', async () => {
    const files = ['api/user.go', 'api/team.js', 'api/package.json'];

    const { defaultRoutes, redirectRoutes, rewriteRoutes, errorRoutes } =
      await invokeDetectBuildersAndThrow(files, null, options);
    testHeaders(redirectRoutes);
    expect(defaultRoutes).toStrictEqual([]);
    expect(rewriteRoutes).toStrictEqual([
      {
        status: 404,
        src: '^/api(/.*)?$',
      },
    ]);
    expect(errorRoutes).toStrictEqual([
      {
        status: 404,
        src: '^(?!/api).*$',
        dest: '/404',
      },
    ]);

    // expected redirect should match inputs
    const getLocation = createReplaceLocation(redirectRoutes);

    expect(getLocation('/api/index')).toBe('/api');
    expect(getLocation('/api/index.js')).toBe('/api');
    expect(getLocation('/api/user.js')).toBe('/api/user');
    expect(getLocation('/api/user.prod.js')).toBe('/api/user.prod');
    expect(getLocation('/api/user/index.js')).toBe('/api/user');

    expect(getLocation('/api/index.go')).toBe('/api');
    expect(getLocation('/api/user.go')).toBe('/api/user');
    expect(getLocation('/api/user.prod.go')).toBe('/api/user.prod');
    expect(getLocation('/api/user/index.go')).toBe('/api/user');

    expect(getLocation('/api/index.cpp')).toBe(null);
    expect(getLocation('/api/user.cpp')).toBe(null);
    expect(getLocation('/api/user.prod.cpp')).toBe(null);
    expect(getLocation('/api/user/index.cpp')).toBe(null);

    expect(getLocation('/api/user')).toBe(null);
    expect(getLocation('/api/user/get')).toBe(null);
    expect(getLocation('/apiindex')).toBe(null);
    expect(getLocation('/api-index')).toBe(null);
    expect(getLocation('/apiuserindex')).toBe(null);
    expect(getLocation('/apiuser-index')).toBe(null);
  });

  it('conflicting file path with same name', async () => {
    const files = ['api/user.go', 'api/user.js'];

    const { errors } = await invokeDetectBuilders(files, null, options);
    expect(errors[0].code).toBe('conflicting_file_path');
  });

  it('conflicting file path with placeholders', async () => {
    const files = ['api/[user].go', 'api/[team]/[id].js'];

    const { errors } = await invokeDetectBuilders(files, null, options);
    expect(errors[0].code).toBe('conflicting_file_path');
  });

  it('conflicting file path with same placeholder name', async () => {
    const files = ['api/[team]/[team].js'];

    const { errors } = await invokeDetectBuilders(files, null, options);
    expect(errors[0].code).toBe('conflicting_path_segment');
  });

  it('conflicting file path with same name at subpath', async () => {
    const files = ['api/date/index.js', 'api/date/index.go'];

    const { defaultRoutes, errors } = await invokeDetectBuilders(
      files,
      null,
      options
    );
    expect(defaultRoutes).toBe(null);
    expect(errors[0].code).toBe('conflicting_file_path');
  });

  it('works with file and directory placeholder of same name', async () => {
    const files = ['api/[endpoint].js', 'api/[endpoint]/[id].js'];

    const { defaultRoutes, redirectRoutes, rewriteRoutes } =
      await invokeDetectBuildersAndThrow(files, null, options);
    testHeaders(redirectRoutes);
    expect(defaultRoutes).toStrictEqual([]);
    expect(rewriteRoutes).toStrictEqual([
      {
        src: '^/api/([^/]+)/([^/]+)/?$',
        dest: '/api/[endpoint]/[id]?endpoint=$1&id=$2',
        check: true,
      },
      {
        src: '^/api/([^/]+)/?$',
        dest: '/api/[endpoint]?endpoint=$1',
        check: true,
      },
      {
        status: 404,
        src: '^/api(/.*)?$',
      },
    ]);
  });

  it('works with file and directory placeholder of same name 2', async () => {
    const files = [
      'public/index.html',
      'api/[endpoint].js',
      'api/[endpoint]/[id].js',
    ];

    const { defaultRoutes, redirectRoutes, rewriteRoutes } =
      await invokeDetectBuildersAndThrow(files, null, options);
    testHeaders(redirectRoutes);
    expect(defaultRoutes).toStrictEqual([]);
    expect(rewriteRoutes).toStrictEqual([
      {
        src: '^/api/([^/]+)/([^/]+)/?$',
        dest: '/api/[endpoint]/[id]?endpoint=$1&id=$2',
        check: true,
      },
      {
        src: '^/api/([^/]+)/?$',
        dest: '/api/[endpoint]?endpoint=$1',
        check: true,
      },
      {
        status: 404,
        src: '^/api(/.*)?$',
      },
    ]);
  });

  it('works with static files with api files', async () => {
    const pkg = {
      scripts: { build: 'next build' },
      devDependencies: { next: '9.0.0' },
    };

    const files = ['public/index.html', 'api/[endpoint].js'];

    const { defaultRoutes, redirectRoutes, rewriteRoutes } =
      await invokeDetectBuildersAndThrow(files, pkg, options);
    testHeaders(redirectRoutes);
    expect(defaultRoutes).toStrictEqual([]);
    // Next.js owns /api; we do not add catch-all 404
    expect(rewriteRoutes).toStrictEqual([
      {
        src: '^/api/([^/]+)/?$',
        dest: '/api/[endpoint]?endpoint=$1',
        check: true,
      },
    ]);
  });

  it('works with static files', async () => {
    const files = ['public/index.html'];

    const { defaultRoutes } = await invokeDetectBuildersAndThrow(
      files,
      null,
      options
    );
    expect(defaultRoutes).toStrictEqual([]);
  });

  it('works with file and directory of same name', async () => {
    const files = ['api/date/index.js', 'api/date.js'];

    const { defaultRoutes, redirectRoutes, rewriteRoutes } =
      await invokeDetectBuildersAndThrow(files, null, options);
    testHeaders(redirectRoutes);
    expect(defaultRoutes).toStrictEqual([]);
    expect(rewriteRoutes).toStrictEqual([
      {
        status: 404,
        src: '^/api(/.*)?$',
      },
    ]);
  });

  it('works with file name and directory placeholder of same name', async () => {
    const files = ['api/date.js', 'api/[date]/index.js'];

    const { defaultRoutes, redirectRoutes, rewriteRoutes } =
      await invokeDetectBuildersAndThrow(files, null, options);
    testHeaders(redirectRoutes);
    expect(defaultRoutes).toStrictEqual([]);
    expect(rewriteRoutes).toStrictEqual([
      {
        src: '^/api/([^/]+)(/|/index)?$',
        dest: '/api/[date]/index?date=$1',
        check: true,
      },
      {
        status: 404,
        src: '^/api(/.*)?$',
      },
    ]);
  });

  it('works with files and type files of same names', async () => {
    const files = [
      'api/index.ts',
      'api/index.d.ts',
      'api/users/index.ts',
      'api/users/index.d.ts',
      'api/food.ts',
      'api/ts/gold.ts',
    ];
    const { defaultRoutes, redirectRoutes, rewriteRoutes } =
      await invokeDetectBuildersAndThrow(files, null, options);
    testHeaders(redirectRoutes);
    expect(defaultRoutes).toStrictEqual([]);
    expect(rewriteRoutes).toStrictEqual([
      {
        status: 404,
        src: '^/api(/.*)?$',
      },
    ]);
  });

  it('works with custom runtime', async () => {
    const functions = { 'api/user.php': { runtime: 'vercel-php@0.1.0' } };
    const files = ['api/user.php'];

    const { defaultRoutes, redirectRoutes, rewriteRoutes } =
      await invokeDetectBuildersAndThrow(files, null, {
        functions,
        ...options,
      });
    testHeaders(redirectRoutes);
    expect(defaultRoutes).toStrictEqual([]);
    expect(rewriteRoutes).toStrictEqual([
      {
        status: 404,
        src: '^/api(/.*)?$',
      },
    ]);
  });
});

describe('Test `detectRoutes` with `featHandleMiss=true`, `cleanUrls=true`, `trailingSlash=true`', () => {
  const options = {
    featHandleMiss: true,
    cleanUrls: true,
    trailingSlash: true,
  };

  function testHeaders(redirectRoutes: Route[] | null) {
    if (!redirectRoutes || redirectRoutes.length === 0) {
      throw new Error('Expected one redirect but found none');
    }
    expect(redirectRoutes).toBeDefined();
    expect(redirectRoutes.length).toBe(2);
  }

  it('package.json is not a default route', async () => {
    const files = ['api/user.go', 'api/team.js', 'api/package.json'];

    const { defaultRoutes, redirectRoutes, rewriteRoutes } =
      await invokeDetectBuildersAndThrow(files, null, options);
    testHeaders(redirectRoutes);
    expect(defaultRoutes).toStrictEqual([]);
    expect(rewriteRoutes).toStrictEqual([
      {
        status: 404,
        src: '^/api(/.*)?$',
      },
    ]);

    // expected redirect should match inputs
    const getLocation = createReplaceLocation(redirectRoutes);

    expect(getLocation('/api/index')).toBe('/api/');
    expect(getLocation('/api/index.js')).toBe('/api/');
    expect(getLocation('/api/user.js')).toBe('/api/user/');
    expect(getLocation('/api/user.prod.js')).toBe('/api/user.prod/');
    expect(getLocation('/api/user/index.js')).toBe('/api/user/');

    expect(getLocation('/api/index.go')).toBe('/api/');
    expect(getLocation('/api/user.go')).toBe('/api/user/');
    expect(getLocation('/api/user.prod.go')).toBe('/api/user.prod/');
    expect(getLocation('/api/user/index.go')).toBe('/api/user/');

    expect(getLocation('/api/index.cpp')).toBe(null);
    expect(getLocation('/api/user.cpp')).toBe(null);
    expect(getLocation('/api/user.prod.cpp')).toBe(null);
    expect(getLocation('/api/user/index.cpp')).toBe(null);

    expect(getLocation('/api/user')).toBe(null);
    expect(getLocation('/api/user/get')).toBe(null);
    expect(getLocation('/apiindex')).toBe(null);
    expect(getLocation('/api.index')).toBe(null);
    expect(getLocation('/api.index.js')).toBe(null);
    expect(getLocation('/api-index')).toBe(null);
    expect(getLocation('/apiuser.index')).toBe(null);
    expect(getLocation('/apiuser-index')).toBe(null);
  });

  it('works with file and directory placeholder of same name', async () => {
    const files = ['api/[endpoint].js', 'api/[endpoint]/[id].js'];

    const { defaultRoutes, redirectRoutes, rewriteRoutes } =
      await invokeDetectBuildersAndThrow(files, null, options);
    testHeaders(redirectRoutes);
    expect(defaultRoutes).toStrictEqual([]);
    expect(rewriteRoutes).toStrictEqual([
      {
        src: '^/api/([^/]+)/([^/]+)/?$',
        dest: '/api/[endpoint]/[id]?endpoint=$1&id=$2',
        check: true,
      },
      {
        src: '^/api/([^/]+)/?$',
        dest: '/api/[endpoint]?endpoint=$1',
        check: true,
      },
      {
        status: 404,
        src: '^/api(/.*)?$',
      },
    ]);
  });

  it('works with file and directory placeholder of same name 2', async () => {
    const files = [
      'public/index.html',
      'api/[endpoint].js',
      'api/[endpoint]/[id].js',
    ];

    const { defaultRoutes, redirectRoutes, rewriteRoutes } =
      await invokeDetectBuildersAndThrow(files, null, options);
    testHeaders(redirectRoutes);
    expect(defaultRoutes).toStrictEqual([]);
    expect(rewriteRoutes).toStrictEqual([
      {
        src: '^/api/([^/]+)/([^/]+)/?$',
        dest: '/api/[endpoint]/[id]?endpoint=$1&id=$2',
        check: true,
      },
      {
        src: '^/api/([^/]+)/?$',
        dest: '/api/[endpoint]?endpoint=$1',
        check: true,
      },
      {
        status: 404,
        src: '^/api(/.*)?$',
      },
    ]);
  });

  it('works with static files with api files', async () => {
    const pkg = {
      scripts: {
        build: 'next build',
      },
      framework: {
        slug: 'next',
        version: '9.0.0',
      },
    };

    const files = ['public/index.html', 'api/[endpoint].js'];

    const { defaultRoutes, redirectRoutes, rewriteRoutes } =
      await invokeDetectBuildersAndThrow(files, pkg, options);
    testHeaders(redirectRoutes);
    expect(defaultRoutes).toStrictEqual([]);
    expect(rewriteRoutes).toStrictEqual([
      {
        src: '^/api/([^/]+)/?$',
        dest: '/api/[endpoint]?endpoint=$1',
        check: true,
      },
      {
        status: 404,
        src: '^/api(/.*)?$',
      },
    ]);
  });

  it('works with file and directory of same name', async () => {
    const files = ['api/date/index.js', 'api/date.js'];

    const { defaultRoutes, redirectRoutes, rewriteRoutes } =
      await invokeDetectBuildersAndThrow(files, null, options);
    testHeaders(redirectRoutes);
    expect(defaultRoutes).toStrictEqual([]);
    expect(rewriteRoutes).toStrictEqual([
      {
        status: 404,
        src: '^/api(/.*)?$',
      },
    ]);
  });

  it('works with file name and directory placeholder of same name', async () => {
    const files = ['api/date.js', 'api/[date]/index.js'];

    const { defaultRoutes, redirectRoutes, rewriteRoutes } =
      await invokeDetectBuildersAndThrow(files, null, options);
    testHeaders(redirectRoutes);
    expect(defaultRoutes).toStrictEqual([]);
    expect(rewriteRoutes).toStrictEqual([
      {
        src: '^/api/([^/]+)(/|/index)?$',
        dest: '/api/[date]/index?date=$1',
        check: true,
      },
      {
        status: 404,
        src: '^/api(/.*)?$',
      },
    ]);
  });

  it('works with files and type files of same names', async () => {
    const files = [
      'api/index.ts',
      'api/index.d.ts',
      'api/users/index.ts',
      'api/users/index.d.ts',
      'api/food.ts',
      'api/ts/gold.ts',
    ];
    const { defaultRoutes, redirectRoutes, rewriteRoutes } =
      await invokeDetectBuildersAndThrow(files, null, options);
    testHeaders(redirectRoutes);
    expect(defaultRoutes).toStrictEqual([]);
    expect(rewriteRoutes).toStrictEqual([
      {
        status: 404,
        src: '^/api(/.*)?$',
      },
    ]);
  });

  it('works with custom runtime', async () => {
    const functions = { 'api/user.php': { runtime: 'vercel-php@0.1.0' } };
    const files = ['api/user.php'];

    const { defaultRoutes, redirectRoutes, rewriteRoutes } =
      await invokeDetectBuildersAndThrow(files, null, {
        functions,
        ...options,
      });
    testHeaders(redirectRoutes);
    expect(defaultRoutes).toStrictEqual([]);
    expect(rewriteRoutes).toStrictEqual([
      {
        status: 404,
        src: '^/api(/.*)?$',
      },
    ]);
  });
});

describe('Test `detectOutputDirectory`', () => {
  it('should be `null` with no config', async () => {
    const builders = [
      {
        use: '@vercel/static',
        src: 'public/**/*',
      },
    ];
    const result = detectOutputDirectory(builders);
    expect(result).toBe(null);
  });

  it('should be `null` with no zero config builds', async () => {
    const builders = [
      {
        use: '@vercel/static',
        src: 'public/**/*',
        config: {},
      },
    ];
    const result = detectOutputDirectory(builders);
    expect(result).toBe(null);
  });

  it('should be `public` with one zero config', async () => {
    const builders = [
      {
        use: '@vercel/static',
        src: 'public/**/*',
        config: { zeroConfig: true },
      },
    ];
    const result = detectOutputDirectory(builders);
    expect(result).toBe('public');
  });

  it('should be `public` with one zero config and one without config', async () => {
    const builders = [
      {
        use: '@vercel/static',
        src: 'public/**/*',
        config: { zeroConfig: true },
      },
      {
        use: '@vercel/node',
        src: 'api/index.js',
      },
    ];
    const result = detectOutputDirectory(builders);
    expect(result).toBe('public');
  });
});

describe('Test `detectApiDirectory`', () => {
  it('should be `null` with no config', async () => {
    const builders = [
      {
        use: '@vercel/node',
        src: 'api/**/*.js',
      },
    ];
    const result = detectApiDirectory(builders);
    expect(result).toBe(null);
  });

  it('should be `null` with no zero config builds', async () => {
    const builders = [
      {
        use: '@vercel/node',
        src: 'api/**/*.js',
        config: {},
      },
    ];
    const result = detectApiDirectory(builders);
    expect(result).toBe(null);
  });

  it('should be `api` with one zero config', async () => {
    const builders = [
      {
        use: '@vercel/node',
        src: 'api/**/*.js',
        config: { zeroConfig: true },
      },
    ];
    const result = detectApiDirectory(builders);
    expect(result).toBe('api');
  });

  it('should be `api` with one zero config and one without config', async () => {
    const builders = [
      {
        use: '@vercel/node',
        src: 'api/**/*.js',
        config: { zeroConfig: true },
      },
      {
        use: '@vercel/php',
        src: 'api/**/*.php',
      },
    ];
    const result = detectApiDirectory(builders);
    expect(result).toBe('api');
  });

  it('should be `null` with zero config but without api directory', async () => {
    const builders = [
      {
        use: '@vercel/next',
        src: 'package.json',
        config: { zeroConfig: true },
      },
    ];
    const result = detectApiDirectory(builders);
    expect(result).toBe(null);
  });
});

describe('Test `detectApiExtensions`', () => {
  it('should have correct extensions', async () => {
    const builders = [
      {
        use: '@vercel/node',
        src: 'api/**/*.js',
        config: {
          zeroConfig: true,
        },
      },
      {
        use: '@vercel/python',
        src: 'api/**/*.py',
        config: {
          zeroConfig: true,
        },
      },
      {
        use: '@vercel/go',
        src: 'api/**/*.go',
        config: {
          zeroConfig: true,
        },
      },
      {
        use: '@vercel/ruby',
        src: 'api/**/*.rb',
        config: {
          zeroConfig: true,
        },
      },
      {
        use: 'now-bash',
        src: 'api/**/*.sh',
        // No zero config so it should not be added
      },
      {
        use: 'now-no-extension',
        src: 'api/executable',
        // No extension should not be added
        config: {
          zeroConfig: true,
        },
      },
      {
        use: '@vercel/next',
        src: 'package.json',
        // No api directory should not be added
        config: {
          zeroConfig: true,
        },
      },
      {
        use: 'now-rust@1.0.1',
        src: 'api/user.rs',
        config: {
          zeroConfig: true,
          functions: {
            'api/**/*.rs': {
              runtime: 'now-rust@1.0.1',
            },
          },
        },
      },
    ];
    const result = detectApiExtensions(builders);
    expect(result.size).toBe(5);
    expect(result.has('.js')).toBe(true);
    expect(result.has('.py')).toBe(true);
    expect(result.has('.go')).toBe(true);
    expect(result.has('.rb')).toBe(true);
    expect(result.has('.rs')).toBe(true);
  });

  describe('Python entrypoint detection with workPath', () => {
    let workPath: string;

    beforeEach(() => {
      workPath = mkdtempSync(join(tmpdir(), 'vc-python-entrypoints-'));
      mkdirSync(join(workPath, 'api'));
    });

    afterEach(() => {
      rmSync(workPath, { recursive: true, force: true });
    });

    it('creates builders only for supported Python entrypoints', async () => {
      writeFileSync(
        join(workPath, 'api', 'app.py'),
        'from fastapi import FastAPI\napp = FastAPI()\n'
      );
      writeFileSync(
        join(workPath, 'api', 'django.py'),
        'from django.core.wsgi import get_wsgi_application\napplication = get_wsgi_application()\n'
      );
      writeFileSync(
        join(workPath, 'api', 'handler.py'),
        'from http.server import BaseHTTPRequestHandler\nclass handler(BaseHTTPRequestHandler):\n    pass\n'
      );
      writeFileSync(
        join(workPath, 'api', 'helper.py'),
        'def helper():\n    return True\n'
      );

      const { builders } = await detectBuilders(
        ['api/app.py', 'api/django.py', 'api/handler.py', 'api/helper.py'],
        null,
        { workPath }
      );
      const pythonSources = (builders || [])
        .filter(builder => builder.use === '@vercel/python')
        .map(builder => builder.src);

      expect(pythonSources).toEqual([
        'api/app.py',
        'api/django.py',
        'api/handler.py',
      ]);
    });

    it('omits unreadable Python files without throwing', async () => {
      const { builders } = await detectBuilders(['api/missing.py'], null, {
        workPath,
      });

      expect(builders).toBeNull();
    });

    it('preserves unfiltered detection without workPath', async () => {
      const { builders } = await detectBuilders(['api/helper.py'], null);

      expect(builders).toEqual([
        expect.objectContaining({
          src: 'api/helper.py',
          use: '@vercel/python',
        }),
      ]);
    });
  });

  describe('Node.js entrypoint detection with workPath', () => {
    const workPath = join(__dirname, 'fixtures', '70-node-api-dir-files');

    beforeEach(() => {
      process.env.VERCEL_NODE_FILTER_ENTRYPOINTS = '1';
    });

    afterEach(() => {
      delete process.env.VERCEL_NODE_FILTER_ENTRYPOINTS;
    });

    it('should create builders for valid Node.js entrypoints and skip helpers', async () => {
      const files = [
        'api/index.ts',
        'api/helper.ts',
        'api/get-handler.ts',
        'api/server.js',
      ];

      const { builders } = await detectBuilders(files, null, { workPath });

      const apiBuilders = (builders || []).filter(
        b => b.src?.startsWith('api/') && b.use === '@vercel/node'
      );

      const apiSources = apiBuilders.map(b => b.src);

      // Valid entrypoints should get builders
      expect(apiSources).toContain('api/index.ts');
      expect(apiSources).toContain('api/get-handler.ts');
      expect(apiSources).toContain('api/server.js');

      // Helper file should NOT get a builder
      expect(apiSources).not.toContain('api/helper.ts');
    });

    it('should skip helpers but still detect api directory', async () => {
      const files = ['api/index.ts', 'api/helper.ts'];

      const { builders } = await detectBuilders(files, null, { workPath });

      const apiBuilders = (builders || []).filter(
        b => b.src?.startsWith('api/') && b.use === '@vercel/node'
      );

      expect(apiBuilders).toHaveLength(1);
      expect(apiBuilders[0].src).toBe('api/index.ts');
    });

    it('should not filter middleware files that export middleware function', async () => {
      const files = ['api/index.ts', 'middleware.ts'];

      const { builders } = await detectBuilders(files, null, { workPath });

      const middlewareBuilders = (builders || []).filter(
        b => b.config?.middleware === true
      );

      // Middleware file should still get a builder even though it doesn't
      // match standard API handler export patterns
      expect(middlewareBuilders).toHaveLength(1);
      expect(middlewareBuilders[0].src).toBe('middleware.ts');
    });

    it('should not filter entrypoints when env var is not set', async () => {
      delete process.env.VERCEL_NODE_FILTER_ENTRYPOINTS;

      const files = ['api/index.ts', 'api/helper.ts'];

      const { builders } = await detectBuilders(files, null, { workPath });

      const apiBuilders = (builders || []).filter(
        b => b.src?.startsWith('api/') && b.use === '@vercel/node'
      );

      // Without the env var, all files get builders (existing behavior)
      expect(apiBuilders).toHaveLength(2);
    });
  });

  describe('Node.js entrypoint detection in monorepo', () => {
    // Simulates a monorepo where workPath points to a nested workspace
    // (e.g., apps/web). File paths passed to detectBuilders are always
    // relative to workPath, mirroring how the CLI resolves them.
    const workPath = join(
      __dirname,
      'fixtures',
      '71-node-monorepo',
      'apps',
      'web'
    );

    beforeEach(() => {
      process.env.VERCEL_NODE_FILTER_ENTRYPOINTS = '1';
    });

    afterEach(() => {
      delete process.env.VERCEL_NODE_FILTER_ENTRYPOINTS;
    });

    it('should filter helpers and keep entrypoints in monorepo workspace', async () => {
      const files = ['api/index.ts', 'api/helper.ts'];

      const { builders } = await detectBuilders(files, null, { workPath });

      const apiBuilders = (builders || []).filter(
        b => b.src?.startsWith('api/') && b.use === '@vercel/node'
      );

      expect(apiBuilders).toHaveLength(1);
      expect(apiBuilders[0].src).toBe('api/index.ts');
    });

    it('should not filter middleware in monorepo workspace', async () => {
      const files = ['api/index.ts', 'api/helper.ts', 'middleware.ts'];

      const { builders } = await detectBuilders(files, null, { workPath });

      const apiBuilders = (builders || []).filter(
        b => b.src?.startsWith('api/') && b.use === '@vercel/node'
      );
      const middlewareBuilders = (builders || []).filter(
        b => b.config?.middleware === true
      );

      // Helper filtered, entrypoint kept
      expect(apiBuilders).toHaveLength(1);
      expect(apiBuilders[0].src).toBe('api/index.ts');

      // Middleware preserved
      expect(middlewareBuilders).toHaveLength(1);
      expect(middlewareBuilders[0].src).toBe('middleware.ts');
    });
  });
});
