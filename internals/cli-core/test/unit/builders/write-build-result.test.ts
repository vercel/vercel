import { join } from 'path';
import {
  glob,
  ContainerImage,
  EdgeFunction,
  FileBlob,
  FileFsRef,
  getWriteableDirectory,
  Lambda,
  Prerender,
  type BuilderV2,
  type BuilderV3,
} from '@vercel/build-utils';
import { describe, expect, it } from 'vitest';
import fs from 'fs-extra';
import {
  filesWithoutFsRefs,
  writeBuildResult,
} from '../../../src/builders/write-build-result';

describe('writeBuildResult()', () => {
  it('writes isolated V2 service functions at index', async () => {
    const workPath = await getWriteableDirectory();
    const outputDir = join(workPath, '.vercel', 'output');
    const build = {
      src: 'app.rb',
      use: '@vercel/ruby',
      config: { zeroConfig: true },
    };
    const runtimeBuilder: BuilderV3 = {
      version: 3,
      build: async () => {
        throw new Error('not used by writeBuildResult');
      },
    };

    try {
      await writeBuildResult({
        repoRootPath: workPath,
        outputDir,
        buildResult: {
          output: new Lambda({
            files: {
              'app.rb': new FileBlob({
                data: 'run ->(_env) { [200, {}, []] }',
              }),
            },
            handler: 'app.handler',
            runtime: 'ruby3.3',
          }),
        },
        build,
        builder: runtimeBuilder,
        builderPkg: { name: '@vercel/ruby' },
        vercelConfig: null,
        standalone: false,
        workPath,
        service: {
          schema: 'experimentalServicesV2',
          name: 'api',
          root: '.',
          runtime: 'ruby',
          entrypoint: 'app.rb',
          builder: build,
        },
        nestServiceOutput: true,
      });

      expect(
        await fs.pathExists(
          join(outputDir, 'services/api/functions/index.func/.vc-config.json')
        )
      ).toBe(true);
      expect(
        await fs.pathExists(
          join(
            outputDir,
            'services/api/functions/_svc/api/index.func/.vc-config.json'
          )
        )
      ).toBe(false);
    } finally {
      await fs.remove(workPath);
    }
  });

  it.each([
    {
      builderPerimeter: undefined,
      configuredPerimeter: 'pmtr_0123456789abcdefghijklmnopqr',
      expectedPerimeter: 'pmtr_0123456789abcdefghijklmnopqr',
    },
    {
      builderPerimeter: 'pmtr_abcdefghijklmnopqr0123456789',
      configuredPerimeter: undefined,
      expectedPerimeter: 'pmtr_abcdefghijklmnopqr0123456789',
    },
    {
      builderPerimeter: 'pmtr_abcdefghijklmnopqr0123456789',
      configuredPerimeter: 'pmtr_0123456789abcdefghijklmnopqr',
      expectedPerimeter: 'pmtr_0123456789abcdefghijklmnopqr',
    },
    {
      builderPerimeter: undefined,
      configuredPerimeter: undefined,
      expectedPerimeter: undefined,
    },
  ])('writes container configuration with builder perimeter $builderPerimeter and configured perimeter $configuredPerimeter', async ({
    builderPerimeter,
    configuredPerimeter,
    expectedPerimeter,
  }) => {
    const workPath = await getWriteableDirectory();
    const outputDir = join(workPath, '.vercel', 'output');
    const build = {
      src: 'Dockerfile.vercel',
      use: '@vercel/container',
      config: {
        zeroConfig: true,
        functions: {
          'Dockerfile.vercel': {
            memory: 2048,
            maxDuration: 60,
            affinity: { mode: 'strict' as const },
            maxConcurrency: 8,
            regions: ['iad1'],
          },
        },
      },
    };
    const runtimeBuilder: BuilderV2 = {
      version: 2,
      build: async () => {
        throw new Error('not used by writeBuildResult');
      },
    };

    try {
      await writeBuildResult({
        repoRootPath: workPath,
        outputDir,
        buildResult: {
          routes: [{ handle: 'filesystem' }, { src: '/(.*)', dest: '/index' }],
          output: {
            index: new ContainerImage({
              files: {},
              handler: 'docker.io/library/nginx:1.27',
              runtime: 'container',
              environment: {},
              memory: 2048,
              maxDuration: 60,
              affinity: { mode: 'strict' },
              maxConcurrency: 8,
              regions: ['iad1'],
              perimeter: builderPerimeter,
            }),
          },
        },
        build,
        builder: runtimeBuilder,
        builderPkg: { name: '@vercel/container' },
        vercelConfig: {
          functions: {
            'Dockerfile.vercel': {
              memory: 2048,
              maxDuration: 60,
              affinity: { mode: 'strict' },
              maxConcurrency: 8,
              regions: ['iad1'],
              perimeter: configuredPerimeter,
            },
          },
        },
        standalone: false,
        workPath,
      });

      const vcConfig = await fs.readJSON(
        join(outputDir, 'functions/index.func/.vc-config.json')
      );
      expect(vcConfig).toMatchObject({
        handler: 'docker.io/library/nginx:1.27',
        runtime: 'container',
        memory: 2048,
        maxDuration: 60,
        affinity: { mode: 'strict' },
        maxConcurrency: 8,
        regions: ['iad1'],
      });
      expect(vcConfig).not.toHaveProperty('image');
      if (expectedPerimeter === undefined) {
        expect(vcConfig).not.toHaveProperty('perimeter');
      } else {
        expect(vcConfig.perimeter).toBe(expectedPerimeter);
      }
    } finally {
      await fs.remove(workPath);
    }
  });

  describe('perimeter', () => {
    const perimeter = 'pmtr_0123456789abcdefghijklmnopqr';
    const runtimeBuilder: BuilderV3 = {
      version: 3,
      build: async () => {
        throw new Error('not used by writeBuildResult');
      },
    };

    async function writeV3Output(
      output: Lambda | EdgeFunction,
      functions: Record<string, { perimeter?: string; maxDuration?: number }>
    ) {
      const workPath = await getWriteableDirectory();
      const outputDir = join(workPath, '.vercel', 'output');
      try {
        await writeBuildResult({
          repoRootPath: workPath,
          outputDir,
          buildResult: { output },
          build: { src: 'api/private.js', use: '@vercel/node' },
          builder: runtimeBuilder,
          builderPkg: { name: '@vercel/node' },
          vercelConfig: { functions },
          standalone: false,
          workPath,
        });
        return await fs.readJSON(
          join(outputDir, 'functions/api/private.js.func/.vc-config.json')
        );
      } finally {
        await fs.remove(workPath);
      }
    }

    const lambda = (opts: { perimeter?: string } = {}) =>
      new Lambda({
        files: {
          'api/private.js': new FileBlob({ data: 'export default {}' }),
        },
        handler: 'api/private.js',
        runtime: 'nodejs22.x',
        ...opts,
      });

    it('writes the matching functions perimeter to .vc-config.json', async () => {
      const vcConfig = await writeV3Output(lambda(), {
        'api/private.js': { perimeter, maxDuration: 30 },
      });

      expect(vcConfig).toMatchObject({ perimeter, maxDuration: 30 });
    });

    it('keeps the perimeter set on the Lambda by the builder', async () => {
      const vcConfig = await writeV3Output(lambda({ perimeter }), {});

      expect(vcConfig.perimeter).toBe(perimeter);
    });

    it('does not set a perimeter when no functions entry sets one', async () => {
      const vcConfig = await writeV3Output(lambda(), {
        'api/private.js': { maxDuration: 30 },
      });

      expect(vcConfig.perimeter).toBeUndefined();
    });

    it('writes the matching functions perimeter for an Edge Function', async () => {
      const vcConfig = await writeV3Output(
        new EdgeFunction({
          name: 'api/private',
          deploymentTarget: 'v8-worker',
          entrypoint: 'api/private.js',
          files: {
            'api/private.js': new FileBlob({ data: 'export default {}' }),
          },
        }),
        { 'api/private.js': { perimeter } }
      );

      expect(vcConfig).toMatchObject({ runtime: 'edge', perimeter });
    });
  });

  it('writes initialMetadata to .prerender-config.json', async () => {
    const workPath = await getWriteableDirectory();
    const outputDir = join(workPath, '.vercel', 'output');
    const build = {
      src: 'index.js',
      use: '@vercel/node',
      config: { zeroConfig: true },
    };
    const runtimeBuilder: BuilderV2 = {
      version: 2,
      build: async () => {
        throw new Error('not used by writeBuildResult');
      },
    };
    const lambda = new Lambda({
      files: {
        'index.js': new FileBlob({ data: 'module.exports = {}' }),
      },
      handler: 'index.handler',
      runtime: 'nodejs22.x',
    });
    const initialMetadata = {
      compute: 'resuming',
      // Zero is a real shell size — a shell that postponed everything — and
      // must survive serialization.
      htmlSize: 0,
    } as const;

    try {
      await writeBuildResult({
        repoRootPath: workPath,
        outputDir,
        buildResult: {
          output: {
            classified: new Prerender({
              expiration: 1,
              fallback: null,
              lambda,
              bypassToken: 'some-long-bypass-token-to-make-it-work',
              initialMetadata,
            }),
            // A route the framework supplied no metadata for (`notFoundRoutes`,
            // Pages Router `fallback: false`) must not gain an empty object.
            unclassified: new Prerender({
              expiration: 1,
              fallback: null,
              lambda,
              bypassToken: 'some-long-bypass-token-to-make-it-work',
            }),
          },
        },
        build,
        builder: runtimeBuilder,
        builderPkg: { name: '@vercel/node' },
        vercelConfig: null,
        standalone: false,
        workPath,
      });

      const classified = await fs.readJSON(
        join(outputDir, 'functions/classified.prerender-config.json')
      );
      expect(classified.initialMetadata).toEqual(initialMetadata);

      const unclassified = await fs.readJSON(
        join(outputDir, 'functions/unclassified.prerender-config.json')
      );
      expect(unclassified).not.toHaveProperty('initialMetadata');
    } finally {
      await fs.remove(workPath);
    }
  });

  it('writes onMiss to .prerender-config.json', async () => {
    const workPath = await getWriteableDirectory();
    const outputDir = join(workPath, '.vercel', 'output');
    const build = {
      src: 'index.js',
      use: '@vercel/node',
      config: { zeroConfig: true },
    };
    const runtimeBuilder: BuilderV2 = {
      version: 2,
      build: async () => {
        throw new Error('not used by writeBuildResult');
      },
    };
    const lambda = new Lambda({
      files: {
        'index.js': new FileBlob({ data: 'module.exports = {}' }),
      },
      handler: 'index.handler',
      runtime: 'nodejs22.x',
    });

    try {
      await writeBuildResult({
        repoRootPath: workPath,
        outputDir,
        buildResult: {
          output: {
            dynamic: new Prerender({
              expiration: 1,
              fallback: null,
              lambda,
              bypassToken: 'some-long-bypass-token-to-make-it-work',
              onMiss: 'dynamic',
            }),
            // A route without the field (an older framework, or one that
            // wants the current blocking behavior) must not gain a default:
            // absence is what means sync.
            blocking: new Prerender({
              expiration: 1,
              fallback: null,
              lambda,
              bypassToken: 'some-long-bypass-token-to-make-it-work',
            }),
          },
        },
        build,
        builder: runtimeBuilder,
        builderPkg: { name: '@vercel/node' },
        vercelConfig: null,
        standalone: false,
        workPath,
      });

      const dynamic = await fs.readJSON(
        join(outputDir, 'functions/dynamic.prerender-config.json')
      );
      expect(dynamic.onMiss).toBe('dynamic');

      const blocking = await fs.readJSON(
        join(outputDir, 'functions/blocking.prerender-config.json')
      );
      expect(blocking).not.toHaveProperty('onMiss');
    } finally {
      await fs.remove(workPath);
    }
  });
});

describe('filesWithoutFsRefs()', () => {
  it('should create `filePathMap` with normalized POSIX paths', async () => {
    const repoRootPath = join(
      __dirname,
      '../../fixtures/unit/commands/build/monorepo'
    );
    const input = {
      ...(await glob('**', repoRootPath)),
      'blob-file.txt': new FileBlob({ data: 'blob file' }),
    };
    const { files, filePathMap = {} } = await filesWithoutFsRefs(
      input,
      repoRootPath
    );

    // Only the "blob-file.txt" file should be in the `files` object
    expect(Object.keys(files)).toHaveLength(1);
    expect(files['blob-file.txt']).toEqual(input['blob-file.txt']);

    // The `filePathMap` should have normalized POSIX paths, even on Windows
    expect(Object.keys(filePathMap)).not.contain('blob-file.txt');
    expect(filePathMap['apps/nextjs/.gitignore']).toEqual(
      'apps/nextjs/.gitignore'
    );
    expect(filePathMap['apps/nextjs/next.config.js']).toEqual(
      'apps/nextjs/next.config.js'
    );
    expect(filePathMap['apps/nextjs/package.json']).toEqual(
      'apps/nextjs/package.json'
    );
    expect(filePathMap['apps/nextjs/pages/index.jsx']).toEqual(
      'apps/nextjs/pages/index.jsx'
    );
    expect(filePathMap['package-lock.json']).toEqual('package-lock.json');
    expect(filePathMap['package.json']).toEqual('package.json');
  });

  it('keeps the symlink but drops its descendants in standalone mode', async () => {
    if (process.platform === 'win32') {
      return;
    }

    // The build is anchored at the repo root, so the symlink is preserved
    // instead of skipped. Its descendants must NOT also be written, or
    // `download()` can race and create a real directory at the symlink's path
    // (EEXIST -> readlink on a dir -> EINVAL).
    const root = await fs.mkdtemp(join(__dirname, 'resolved-root-symlink-'));
    const pnpmStore = join(
      root,
      'node_modules/.pnpm/next@1.0.0/node_modules/next'
    );
    const appNodeModules = join(root, 'apps/web/node_modules');

    await fs.mkdirp(pnpmStore);
    await fs.writeFile(join(pnpmStore, 'server.js'), 'module.exports = {}');
    await fs.mkdirp(appNodeModules);
    await fs.symlink(
      '../../../node_modules/.pnpm/next@1.0.0/node_modules/next',
      join(appNodeModules, 'next')
    );

    const symlink = await FileFsRef.fromFsPath({
      fsPath: join(appNodeModules, 'next'),
    });
    // A traced descendant reached through the symlink (the failure case).
    const descendant = await FileFsRef.fromFsPath({
      fsPath: join(appNodeModules, 'next/server.js'),
    });
    // The real bytes, anchored in the function (not under the symlink).
    const realFile = await FileFsRef.fromFsPath({
      fsPath: join(pnpmStore, 'server.js'),
    });
    const storeKey =
      'node_modules/.pnpm/next@1.0.0/node_modules/next/server.js';
    // A sibling package whose name shares the symlink's prefix. It must NOT be
    // dropped: `node_modules/next-auth` is not nested under the `next` symlink,
    // which is why the descendant check matches on a trailing slash.
    const siblingFile = await FileFsRef.fromFsPath({ fsPath: __filename });
    const siblingKey = 'apps/web/node_modules/next-auth/index.js';

    const { files } = filesWithoutFsRefs(
      {
        'apps/web/node_modules/next': symlink,
        'apps/web/node_modules/next/server.js': descendant,
        [siblingKey]: siblingFile,
        [storeKey]: realFile,
      },
      root,
      true
    );

    // The symlink itself is kept, its descendant is dropped, and the real
    // file (the symlink's target) is kept.
    expect(files['apps/web/node_modules/next']).toBe(symlink);
    expect(files['apps/web/node_modules/next/server.js']).toBeUndefined();
    expect(files[storeKey]).toBe(realFile);
    // The similarly-named sibling package is unaffected.
    expect(files[siblingKey]).toBe(siblingFile);

    await fs.remove(root);
  });
});
