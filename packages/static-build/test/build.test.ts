import path from 'path';
import os from 'os';
import {
  chmod,
  copy,
  mkdtemp,
  realpath,
  remove,
  writeFile,
  outputFile,
  outputJSON,
  symlink,
} from 'fs-extra';
import { build } from '../src';

vi.setConfig({ testTimeout: 2 * 60 * 1000, hookTimeout: 2 * 60 * 1000 });

// Copies a fixture to a temporary directory outside the repository.
// A build in the repository finds the `pnpm-lock.yaml` of the monorepo above
// the fixture and runs `pnpm install` for all workspace projects. That install
// writes each `node_modules/.bin` shim again. On Windows, a task that runs
// through a shim at that time fails, for example with "The batch file cannot
// be found." or "is not recognized as an internal or external command".
const fixtureCopies: string[] = [];
async function copyFixture(name: string): Promise<string> {
  const dir = await realpath(
    await mkdtemp(path.join(os.tmpdir(), `static-build-${name}-`))
  );
  fixtureCopies.push(dir);
  await copy(path.join(__dirname, 'build-fixtures', name), dir);
  return dir;
}
afterEach(async () => {
  await Promise.all(fixtureCopies.splice(0).map(dir => remove(dir)));
});

describe('build()', () => {
  describe('automatic static publishing with daemons', () => {
    let project: string;
    beforeEach(async () => {
      project = await mkdtemp(path.join(os.tmpdir(), 'static-build-daemons-'));
      for (const file of [
        'Dockerfile',
        'index.html',
        'backend/Dockerfile',
        'backend/server.py',
        'public/index.html',
        'apps/Dockerfile',
        'apps/web/index.html',
        'apps/web/dist/index.html',
      ]) {
        await outputFile(path.join(project, file), file);
      }
    });
    afterEach(async () => {
      await remove(project);
    });

    async function run(
      daemonRoot: string,
      outputDirectory: string,
      workspace = '.',
      routePrefix = '/',
      buildCommand = 'node -e ""'
    ) {
      const workPath = path.join(project, workspace);
      await outputJSON(path.join(workPath, 'package.json'), {
        name: 'daemon-static-test',
        private: true,
      });
      return build({
        files: {},
        entrypoint: 'package.json',
        workPath,
        repoRootPath: project,
        config: {
          zeroConfig: true,
          framework: null,
          installCommand: '',
          buildCommand,
          outputDirectory,
          routePrefix,
        },
        meta: {
          skipDownload: true,
          cliVersion: '0.0.0',
          daemonContext: {
            projectRoot: project,
            daemons: {
              worker: {
                root: daemonRoot,
                entrypoint: 'Dockerfile',
                instances: {},
              },
            },
          },
        },
      });
    }

    it('excludes nested sources when publishing the project root under a URL prefix', async () => {
      const result = await run('backend', '.', '.', '/admin');
      if (!('output' in result)) throw new Error('Expected a file map');
      const keys = Object.keys(result.output);
      expect(keys.some(key => key.includes(`backend${path.sep}`))).toBe(false);
      expect(result.output[path.join('admin', 'index.html')]).toBeDefined();
    });

    it.each([
      ['backend', 'backend', '.', '/admin'],
      ['backend', '.', 'backend', '/backend'],
    ])('rejects daemon=%s output=%s workspace=%s prefix=%s', async (daemon, output, workspace, prefix) => {
      await expect(
        run(daemon, output, workspace, prefix)
      ).rejects.toMatchObject({ code: 'INVALID_DAEMON_ROOT' });
    });

    it('publishes the selected service output directory under its URL prefix', async () => {
      const serviceResult = await run('apps', 'dist', 'apps/web', '/web');
      if (!('output' in serviceResult)) throw new Error('Expected a file map');
      expect(Object.keys(serviceResult.output)).toEqual([
        path.join('web', 'index.html'),
      ]);
    });

    it('publishes daemon files deliberately copied by a build script into dist', async () => {
      await outputFile(
        path.join(project, 'build.js'),
        `
        const fs = require('fs');
        fs.mkdirSync('dist');
        fs.copyFileSync('backend/server.py', 'dist/server.py');
        fs.copyFileSync('Dockerfile', 'dist/Dockerfile');
      `
      );
      const result = await run('.', 'dist', '.', '/', 'node build.js');
      if (!('output' in result)) throw new Error('Expected a file map');
      expect(Object.keys(result.output).sort()).toEqual([
        'Dockerfile',
        'server.py',
      ]);
    });

    it('excludes a public symlink into a daemon directory', async () => {
      await symlink(
        path.join(project, 'backend/server.py'),
        path.join(project, 'public/download.txt')
      );
      const result = await run('backend', 'public', '.', '/admin');
      if (!('output' in result)) throw new Error('Expected a file map');
      expect(Object.keys(result.output)).toEqual([
        path.join('admin', 'index.html'),
      ]);
    });

    it.skipIf(process.platform === 'win32')(
      'protects legacy shell builds that publish the project root',
      async () => {
        await outputFile(path.join(project, 'build.sh'), '#!/bin/sh\nexit 0\n');
        await chmod(path.join(project, 'build.sh'), 0o755);
        const result = await build({
          files: {},
          entrypoint: 'build.sh',
          workPath: project,
          repoRootPath: project,
          config: { distDir: '.', routePrefix: '/admin' },
          meta: {
            skipDownload: true,
            daemonContext: {
              projectRoot: project,
              daemons: {
                worker: {
                  root: 'backend',
                  entrypoint: 'Dockerfile',
                  instances: {},
                },
              },
            },
          },
        });
        if (!('output' in result)) throw new Error('Expected a file map');
        expect(Object.keys(result.output)).toContain(
          path.join('admin', 'index.html')
        );
        expect(
          Object.keys(result.output).some(key =>
            key.includes(`backend${path.sep}`)
          )
        ).toBe(false);
      }
    );

    it('treats custom Build Output API artifacts as explicitly published output', async () => {
      await outputJSON(path.join(project, '.vercel/output/config.json'), {
        version: 3,
      });
      await outputFile(
        path.join(project, '.vercel/output/static/backend/server.py'),
        'explicit build artifact'
      );
      const result = await run('.', '.');
      expect(result).toMatchObject({
        buildOutputVersion: 3,
        buildOutputPath: path.join(project, '.vercel/output'),
      });
    });
  });

  describe('automatic static publishing with other services', () => {
    let project: string;
    beforeEach(async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      project = await mkdtemp(path.join(os.tmpdir(), 'static-build-services-'));
      for (const file of [
        'index.html',
        'server/index.ts',
        'pysvc/main.py',
        'public/index.html',
      ]) {
        await outputFile(path.join(project, file), file);
      }
      await outputJSON(path.join(project, 'package.json'), {
        name: 'services-static-test',
        private: true,
      });
    });
    afterEach(async () => {
      vi.restoreAllMocks();
      await remove(project);
    });

    async function run(
      services: Record<string, string>,
      outputDirectory = '.'
    ) {
      const result = await build({
        files: {},
        entrypoint: 'package.json',
        workPath: project,
        repoRootPath: project,
        config: {
          zeroConfig: true,
          framework: null,
          installCommand: '',
          buildCommand: 'node -e ""',
          outputDirectory,
        },
        service: { name: 'web' } as any,
        meta: {
          skipDownload: true,
          cliVersion: '0.0.0',
          servicesContext: {
            projectRoot: project,
            services: Object.entries(services).map(([name, root]) => ({
              name,
              root,
            })),
          },
        },
      });
      if (!('output' in result)) throw new Error('Expected a file map');
      return Object.keys(result.output).sort();
    }

    it('a root static service does not publish other services (BE-563)', async () => {
      expect(await run({ web: '.', server: 'server', pysvc: 'pysvc' })).toEqual(
        ['index.html', path.join('public', 'index.html')]
      );
      expect(console.warn).toHaveBeenCalledWith(
        'Warning: Service "web" skipped static files in "." that are under the roots of other services: "server" (server), "pysvc" (pysvc). To publish them, copy them into a separate output directory.'
      );
    });

    it("does not walk other services' roots", async () => {
      // The per-file check fails on a dangling symlink, so this only passes
      // when the glob skips the directory.
      await symlink(
        path.join(project, 'missing'),
        path.join(project, 'server/dangling')
      );
      expect(await run({ web: '.', server: 'server', pysvc: 'pysvc' })).toEqual(
        ['index.html', path.join('public', 'index.html')]
      );
    });

    it('rejects a publish directory shared with another service', async () => {
      await expect(run({ web: '.', api: '.' })).rejects.toMatchObject({
        code: 'INVALID_SERVICE_ROOT',
      });
    });

    it('publishes an output directory inside a shared root', async () => {
      expect(await run({ web: '.', api: '.' }, 'public')).toEqual([
        'index.html',
      ]);
    });
  });

  describe('Build Output API v1', () => {
    it('should detect the output format', async () => {
      const workPath = await copyFixture('11-build-output-v1');

      const buildResult = await build({
        files: {},
        entrypoint: 'package.json',
        repoRootPath: workPath,
        workPath,
        config: {},
        meta: {
          skipDownload: true,
          cliVersion: '0.0.0',
        },
      });
      if ('buildOutputVersion' in buildResult) {
        throw new Error('Unexpected `buildOutputVersion` in build result');
      }

      expect(buildResult.output['index.html']).toBeTruthy();
      const about =
        buildResult.output[path.join('.vercel', 'functions', 'about', 'index')];
      expect(about.type).toBe('Lambda');
      if (about.type !== 'Lambda') {
        throw new Error('Expected the about output to be a Lambda');
      }
      expect(about.maxConcurrency).toBe(8);
    });

    it('should detect the v1 output format when .output exists', async () => {
      const workPath = path.join(
        __dirname,
        'build-fixtures',
        '12-build-output-v1-conflict'
      );

      try {
        process.env.NOW_BUILDER = '1';
        const buildResult = await build({
          files: {},
          entrypoint: 'package.json',
          repoRootPath: workPath,
          workPath,
          config: {},
          meta: {
            skipDownload: true,
            cliVersion: '0.0.0',
          },
        });
        if ('buildOutputVersion' in buildResult) {
          throw new Error('Unexpected `buildOutputVersion` in build result');
        }

        expect(buildResult.output['index.html']).toBeTruthy();
      } finally {
        delete process.env.NOW_BUILDER;
      }
    });
  });

  describe('Build Output API v2', () => {
    it('should detect the output format', async () => {
      const workPath = await copyFixture('10-build-output-v2');

      const buildResult = await build({
        files: {},
        entrypoint: 'package.json',
        repoRootPath: workPath,
        workPath,
        config: {},
        meta: {
          skipDownload: true,
          cliVersion: '0.0.0',
        },
      });
      if ('buildOutputVersion' in buildResult) {
        throw new Error('Unexpected `buildOutputVersion` in build result');
      }

      expect(buildResult.output['index.html']).toBeTruthy();
      expect(buildResult.output['middleware']).toBeTruthy();
    });
  });

  describe('Build Output API v3', () => {
    it('should detect the output format with `vercel build`', async () => {
      const workPath = await copyFixture('09-build-output-v3');
      const buildResult = await build({
        files: {},
        entrypoint: 'package.json',
        repoRootPath: workPath,
        workPath,
        config: {},
        meta: {
          skipDownload: true,
          cliVersion: '0.0.0',
        },
      });
      if ('output' in buildResult) {
        throw new Error('Unexpected `output` in build result');
      }
      expect(buildResult.buildOutputVersion).toEqual(3);
      expect(buildResult.buildOutputPath).toEqual(
        path.join(workPath, '.vercel/output')
      );
    });

    it('should detect the output format without `vercel build`', async () => {
      const workPath = await copyFixture('09-build-output-v3');
      const buildResult = await build({
        files: {},
        entrypoint: 'package.json',
        repoRootPath: workPath,
        workPath,
        config: {},
        meta: {
          skipDownload: true,
        },
      });
      if ('output' in buildResult) {
        throw new Error('Unexpected `output` in build result');
      }
      expect(buildResult.buildOutputVersion).toEqual(3);
      expect(buildResult.buildOutputPath).toEqual(
        path.join(workPath, '.vercel/output')
      );
    });

    it('should throw an Error when `vercel dev` is used with `@vercel/static-build`', async () => {
      let err;
      const workPath = path.join(
        __dirname,
        'build-fixtures',
        '09-build-output-v3'
      );
      try {
        await build({
          files: {},
          entrypoint: 'package.json',
          repoRootPath: workPath,
          workPath,
          config: {},
          meta: {
            skipDownload: true,
            isDev: true,
          },
        });
      } catch (_err: any) {
        err = _err;
      }
      expect(err.message).toEqual(
        `Detected Build Output v3 from the "build" script, but it is not supported for \`vercel dev\`. Please set the Development Command in your Project Settings.`
      );
    });
  });

  describe('routePrefix validation', () => {
    const workPath = path.join(
      __dirname,
      'build-fixtures',
      '11-build-output-v1'
    );
    const baseBuildArgs = {
      files: {},
      entrypoint: 'package.json',
      repoRootPath: workPath,
      workPath,
      meta: {
        skipDownload: true,
        cliVersion: '0.0.0',
      },
    };

    it.each([
      '/../../../../outside-target/static-escape',
      '/admin/../../outside-target/static-escape',
      '/..\\..\\outside-target/static-escape',
    ])('should reject routePrefix traversal value %s', async routePrefix => {
      await expect(
        build({
          ...baseBuildArgs,
          config: { routePrefix },
        })
      ).rejects.toMatchObject({
        code: 'STATIC_BUILD_UNSAFE_ROUTE_PREFIX',
      });
    });

    it('should mount safe routePrefix values under the prefixed output path', async () => {
      const workPath = await mkdtemp(
        path.join(os.tmpdir(), 'static-build-route-prefix-')
      );

      try {
        const buildScript = path.join(workPath, 'build.sh');
        await writeFile(
          buildScript,
          '#!/bin/sh\nmkdir -p dist\necho hello > dist/index.html\n'
        );
        await chmod(buildScript, 0o755);

        const buildResult = await build({
          files: {},
          entrypoint: 'build.sh',
          repoRootPath: workPath,
          workPath,
          config: { routePrefix: '/admin' },
          meta: {
            skipDownload: true,
            cliVersion: '0.0.0',
          },
        });

        if ('buildOutputVersion' in buildResult) {
          throw new Error('Unexpected `buildOutputVersion` in build result');
        }

        // `glob()` joins the mountpoint with `path.join`, so output keys use
        // the platform separator (`admin\index.html` on Windows)
        expect(
          buildResult.output[path.join('admin', 'index.html')]
        ).toBeTruthy();
      } finally {
        await remove(workPath);
      }
    });
  });

  describe('published static files', () => {
    // Regular assets plus the project files static builders treat specially.
    const PROJECT_FILES = [
      'index.html',
      'assets/app.css',
      '.env',
      '.env.production',
      '.envrc',
      '.git/config',
      'node_modules/x/index.js',
      '.vercel/project.json',
      '.vercel_build_output/notes.txt',
      'package-lock.json',
      'yarn.lock',
      'bun.lock',
      '.gitignore',
      '.dockerignore',
      '.containerignore',
      'app/.dockerignore',
      'assets/.containerignore',
      'README.md',
      'vercel.json',
      'vercel.ts',
      'now.json',
      '.vercelignore',
      'api/hello.js',
      'middleware.ts',
      'mw/proxy.ts',
      'app/README.md',
      'dist/index.html',
      'dist/secret.txt',
      'dist/.dockerignore',
      'dist/assets/.containerignore',
    ];

    let workPath: string;
    beforeEach(async () => {
      workPath = await mkdtemp(path.join(os.tmpdir(), 'static-build-publish-'));
      for (const file of PROJECT_FILES) {
        await outputFile(path.join(workPath, file), file);
      }
      await outputJSON(path.join(workPath, 'package.json'), {
        name: 'published-static-files-test',
        private: true,
      });
      await writeFile(path.join(workPath, 'build.sh'), '#!/bin/sh\n');
      await chmod(path.join(workPath, 'build.sh'), 0o755);
    });
    afterEach(async () => {
      await remove(workPath);
    });

    async function publish(
      entrypoint: string,
      config: Record<string, unknown>
    ): Promise<string[]> {
      const result = await build({
        files: {},
        entrypoint,
        workPath,
        repoRootPath: workPath,
        config:
          path.basename(entrypoint) === 'package.json'
            ? {
                zeroConfig: true,
                framework: null,
                installCommand: '',
                buildCommand: 'node -e ""',
                ...config,
              }
            : config,
        meta: { skipDownload: true, cliVersion: '0.0.0' },
      });
      if (!('output' in result)) throw new Error('Expected a file map');
      return Object.keys(result.output)
        .map(name => name.split(path.sep).join('/'))
        .sort();
    }

    it('publishes the project root with outputDirectory "."', async () => {
      expect(await publish('package.json', { outputDirectory: '.' })).toEqual([
        'api/hello.js',
        'app/README.md',
        'assets/app.css',
        'build.sh',
        'dist/index.html',
        'dist/secret.txt',
        'index.html',
        'middleware.ts',
        'mw/proxy.ts',
      ]);
    });

    it('publishes the project root with outputDirectory "./"', async () => {
      expect(await publish('package.json', { outputDirectory: './' })).toEqual([
        'api/hello.js',
        'app/README.md',
        'assets/app.css',
        'build.sh',
        'dist/index.html',
        'dist/secret.txt',
        'index.html',
        'middleware.ts',
        'mw/proxy.ts',
      ]);
    });

    it('applies excludeFiles when publishing the project root', async () => {
      expect(
        await publish('package.json', {
          outputDirectory: '.',
          excludeFiles: ['mw/proxy.ts', 'dist/**'],
        })
      ).toEqual([
        'api/hello.js',
        'app/README.md',
        'assets/app.css',
        'build.sh',
        'index.html',
        'middleware.ts',
      ]);
    });

    it('leaves container ignore files out of outputDirectory "dist"', async () => {
      expect(
        await publish('package.json', { outputDirectory: 'dist' })
      ).toEqual(['index.html', 'secret.txt']);
    });

    it('applies excludeFiles relative to workPath with outputDirectory "dist"', async () => {
      expect(
        await publish('package.json', {
          outputDirectory: 'dist',
          excludeFiles: 'dist/secret.txt',
        })
      ).toEqual(['index.html']);
    });

    it('publishes the project root from build.sh with distDir "."', async () => {
      expect(await publish('build.sh', { distDir: '.' })).toEqual([
        'api/hello.js',
        'app/README.md',
        'assets/app.css',
        'dist/index.html',
        'dist/secret.txt',
        'index.html',
        'middleware.ts',
        'mw/proxy.ts',
      ]);
    });

    it('applies excludeFiles from build.sh', async () => {
      expect(
        await publish('build.sh', { excludeFiles: 'dist/secret.txt' })
      ).toEqual(['index.html']);
    });

    it('excludes project root files when a nested entrypoint publishes workPath', async () => {
      await outputJSON(path.join(workPath, 'sub', 'package.json'), {
        name: 'nested-root-publish-test',
        private: true,
      });
      expect(
        await publish('sub/package.json', { outputDirectory: '..' })
      ).toEqual([
        'sub/api/hello.js',
        'sub/app/README.md',
        'sub/assets/app.css',
        'sub/build.sh',
        'sub/dist/index.html',
        'sub/dist/secret.txt',
        'sub/index.html',
        'sub/middleware.ts',
        'sub/mw/proxy.ts',
        'sub/sub/package.json',
      ]);
    });
  });
});
