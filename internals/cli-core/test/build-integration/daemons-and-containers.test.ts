import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import fs from 'fs-extra';
import { tmpdir } from 'os';
import { stringify as stringifyToml } from 'smol-toml';
import { basename, join, relative } from 'path';
import {
  getWriteableDirectory,
  FileBlob,
  glob,
  type BuilderV2,
  type BuildResultV2,
  type Config,
} from '@vercel/build-utils';
import build from '../../src/commands/build';
import cliPkg from '../../src/util/pkg';
import { client } from '../mocks/client';
import { defaultProject } from '../mocks/project';
import { setupTmpDir, setupUnitFixture } from '../helpers/setup-unit-fixture';
import { writeProjectSettings } from '../../src/util/projects/project-settings';
import {
  buildAndCollectSpans,
  builderSpanTotals,
  buildWithFakeBuilders,
  copyFixture,
  daemonImage,
  expectHeartbeatDaemonOutput,
  fakeDaemonBuild,
  flakey,
} from './helpers';

vi.setConfig({ testTimeout: 6 * 60 * 1000 });

describe.skipIf(flakey)('build (daemons and containers)', () => {
  beforeEach(() => {
    delete process.env.__VERCEL_BUILD_RUNNING;
    delete process.env.VERCEL_TRACING_DISABLE_AUTOMATIC_FETCH_INSTRUMENTATION;
  });

  describe('--help', () => {
    it('tracks telemetry', async () => {
      const command = 'build';

      client.setArgv(command, '--help');
      const exitCodePromise = build(client);
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: command,
        },
      ]);
    });
  });

  it('should build with `@vercel/static`', async () => {
    const cwd = copyFixture('static');
    const output = join(cwd, '.vercel/output');

    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toEqual(0);

    // `builds.json` says that "@vercel/static" was run
    const builds = await fs.readJSON(join(output, 'builds.json'));
    expect(builds).toMatchObject({
      target: 'preview',
      builds: [
        {
          require: '@vercel/static',
          apiVersion: 2,
          src: '**',
          use: '@vercel/static',
        },
      ],
    });
    expect(builds.cliVersion).toEqual(cliPkg.version);

    // "static" directory contains static files
    const files = await fs.readdir(join(output, 'static'));
    expect(files.sort()).toEqual(['index.html']);
  });

  describe('publishContainerImages in vercel.json', () => {
    async function setupProject(framework: string | null = null) {
      const cwd = setupTmpDir();
      await writeProjectSettings(
        cwd,
        {
          ...defaultProject,
          id: '.',
          framework,
          installCommand: '',
        },
        { id: '.', slug: '.', type: 'team' },
        false
      );
      return cwd;
    }

    it('passes top-level publishContainerImages to a zero-config root container build', async () => {
      const cwd = await setupProject('container');
      await fs.outputFile(join(cwd, 'Dockerfile.vercel'), 'FROM scratch');
      await fs.writeJSON(join(cwd, 'vercel.json'), {
        publishContainerImages: true,
      });
      const containerBuild = vi.fn<BuilderV2['build']>(async () => ({
        output: {},
      }));

      expect(await buildWithFakeBuilders(cwd, containerBuild)).toBe(0);

      expect(containerBuild.mock.calls).toHaveLength(1);
      const [[{ entrypoint, config }]] = containerBuild.mock.calls;
      expect(entrypoint).toBe('<detect>');
      expect(config.publishContainerImages).toBe(true);
    });

    it('passes publishContainerImages to Dockerfile services and command schedules with per-entry overrides', async () => {
      const cwd = await setupProject();
      await fs.outputFile(join(cwd, 'api/Dockerfile'), 'FROM scratch');
      await fs.outputFile(join(cwd, 'worker/Dockerfile'), 'FROM scratch');
      await fs.outputFile(join(cwd, 'jobs/Dockerfile'), 'FROM scratch');
      await fs.outputFile(join(cwd, 'cleanup/Dockerfile'), 'FROM scratch');
      await fs.writeJSON(join(cwd, 'vercel.json'), {
        publishContainerImages: true,
        services: {
          api: { root: 'api', runtime: 'container', entrypoint: 'Dockerfile' },
          worker: {
            root: 'worker',
            runtime: 'container',
            entrypoint: 'Dockerfile',
            publishContainerImages: false,
          },
        },
        schedules: {
          nightly: {
            schedule: '0 0 * * *',
            root: 'jobs',
            entrypoint: 'Dockerfile',
            run: ['/job'],
          },
          cleanup: {
            schedule: '0 1 * * *',
            root: 'cleanup',
            entrypoint: 'Dockerfile',
            run: ['/cleanup'],
            publishContainerImages: false,
          },
        },
      });
      const { build: buildContainer } = await import(
        '../../../../packages/container/src'
      );
      const containerBuild = vi.fn<BuilderV2['build']>(options =>
        buildContainer({
          ...options,
          meta: { ...options.meta, isDev: true },
        })
      );

      expect(await buildWithFakeBuilders(cwd, containerBuild)).toBe(0);

      const publishingByService = Object.fromEntries(
        containerBuild.mock.calls.map(([{ service, config }]) => [
          service?.name,
          config.publishContainerImages,
        ])
      );
      expect(publishingByService).toEqual({
        api: true,
        worker: false,
        nightly: true,
        cleanup: false,
      });
    });

    it('lets per-service and per-schedule publishContainerImages opt in when top-level is unset', async () => {
      const cwd = await setupProject();
      await fs.outputFile(join(cwd, 'api/Dockerfile'), 'FROM scratch');
      await fs.outputFile(join(cwd, 'worker/Dockerfile'), 'FROM scratch');
      await fs.outputFile(join(cwd, 'jobs/Dockerfile'), 'FROM scratch');
      await fs.writeJSON(join(cwd, 'vercel.json'), {
        services: {
          api: {
            root: 'api',
            runtime: 'container',
            entrypoint: 'Dockerfile',
            publishContainerImages: true,
          },
          worker: {
            root: 'worker',
            runtime: 'container',
            entrypoint: 'Dockerfile',
          },
        },
        schedules: {
          nightly: {
            schedule: '0 0 * * *',
            root: 'jobs',
            entrypoint: 'Dockerfile',
            run: ['/job'],
            publishContainerImages: true,
          },
        },
      });
      const { build: buildContainer } = await import(
        '../../../../packages/container/src'
      );
      const containerBuild = vi.fn<BuilderV2['build']>(options =>
        buildContainer({
          ...options,
          meta: { ...options.meta, isDev: true },
        })
      );

      expect(await buildWithFakeBuilders(cwd, containerBuild)).toBe(0);

      const publishingByService = Object.fromEntries(
        containerBuild.mock.calls.map(([{ service, config }]) => [
          service?.name,
          config.publishContainerImages,
        ])
      );
      expect(publishingByService).toEqual({
        api: true,
        worker: undefined,
        nightly: true,
      });
    });

    it.each([
      { topLevel: true, perBuild: undefined, expected: true },
      { topLevel: true, perBuild: false, expected: false },
      { topLevel: true, perBuild: true, expected: true },
      { topLevel: false, perBuild: undefined, expected: false },
      { topLevel: false, perBuild: true, expected: true },
      { topLevel: false, perBuild: false, expected: false },
      { topLevel: undefined, perBuild: true, expected: true },
      { topLevel: undefined, perBuild: false, expected: false },
      { topLevel: undefined, perBuild: undefined, expected: undefined },
      { topLevel: true, perBuild: 'yes', expected: true },
      { topLevel: false, perBuild: 'yes', expected: false },
      { topLevel: undefined, perBuild: 'yes', expected: undefined },
    ])('resolves legacy builds precedence (topLevel: $topLevel, perBuild: $perBuild -> $expected)', async ({
      topLevel,
      perBuild,
      expected,
    }) => {
      const cwd = await setupProject();
      await fs.outputFile(join(cwd, 'Dockerfile'), 'FROM scratch');
      await fs.writeJSON(join(cwd, 'vercel.json'), {
        ...(topLevel !== undefined && { publishContainerImages: topLevel }),
        builds: [
          {
            src: 'Dockerfile',
            use: '@vercel/container',
            config: {
              buildTarget: 'app',
              ...(perBuild !== undefined && {
                publishContainerImages: perBuild,
              }),
            },
          },
        ],
      });
      const containerBuild = vi.fn<BuilderV2['build']>(async () => ({
        output: {},
      }));

      expect(await buildWithFakeBuilders(cwd, containerBuild)).toBe(0);

      expect(containerBuild.mock.calls).toHaveLength(1);
      const [[{ entrypoint, config }]] = containerBuild.mock.calls;
      expect(entrypoint).toBe('Dockerfile');
      expect(config.buildTarget).toBe('app');
      expect(config.publishContainerImages).toBe(expected);
    });

    it('does not pass publishContainerImages to a Next.js service', async () => {
      const cwd = await setupProject();
      await fs.outputJSON(join(cwd, 'web/package.json'), {
        dependencies: { next: 'latest' },
      });
      await fs.writeJSON(join(cwd, 'vercel.json'), {
        publishContainerImages: true,
        services: {
          web: {
            root: 'web',
            framework: 'nextjs',
            publishContainerImages: true,
          },
        },
      });
      const nextBuild = vi.fn<BuilderV2['build']>(async () => ({
        output: { 'index.html': new FileBlob({ data: 'web' }) },
        routes: [{ handle: 'filesystem' }],
      }));

      expect(await buildWithFakeBuilders(cwd, nextBuild)).toBe(0);

      expect(nextBuild.mock.calls).toHaveLength(1);
      const [[{ service, config }]] = nextBuild.mock.calls;
      expect(service?.name).toBe('web');
      expect(config).not.toHaveProperty('publishContainerImages');
    });

    it('does not pass publishContainerImages to non-container builders', async () => {
      const cwd = await setupProject();
      await fs.outputFile(join(cwd, 'api/hello.js'), 'export default () => {}');
      await fs.writeJSON(join(cwd, 'vercel.json'), {
        publishContainerImages: true,
        builds: [{ src: 'api/hello.js', use: '@vercel/node' }],
      });
      const nodeBuild = vi.fn<BuilderV2['build']>(async () => ({
        output: {},
      }));

      expect(await buildWithFakeBuilders(cwd, nodeBuild)).toBe(0);

      expect(nodeBuild.mock.calls).toHaveLength(1);
      const [[{ config }]] = nodeBuild.mock.calls;
      expect(config).not.toHaveProperty('publishContainerImages');
    });
  });

  it('records an empty daemon inventory for projects without daemons', async () => {
    const cwd = await getWriteableDirectory();
    await fs.outputJSON(join(cwd, '.vercel/project.json'), {
      orgId: '.',
      projectId: '.',
      settings: { framework: null, installCommand: '' },
    });
    await fs.outputFile(join(cwd, 'index.html'), 'web');
    try {
      client.cwd = cwd;
      expect(await build(client)).toBe(0);
      const config = await fs.readJSON(join(cwd, '.vercel/output/config.json'));
      expect(config.daemons).toEqual({});
      expect(
        await fs.pathExists(join(cwd, '.vercel/output/static/index.html'))
      ).toBe(true);
    } finally {
      await fs.remove(cwd);
    }
  });

  it('builds daemons alongside a regular app', async () => {
    const cwd = setupUnitFixture('daemons');
    await fs.outputJSON(join(cwd, '.vercel/project.json'), {
      orgId: '.',
      projectId: '.',
      settings: { framework: null, installCommand: '' },
    });
    try {
      expect(await buildWithFakeBuilders(cwd, fakeDaemonBuild)).toBe(0);
      const output = join(cwd, '.vercel/output');
      await expectHeartbeatDaemonOutput(output);
      // The daemon's sources must not be published with the app.
      expect(await fs.readdir(join(output, 'static'))).toEqual(['index.html']);
      expect(await fs.pathExists(join(output, 'services'))).toBe(false);
    } finally {
      await fs.remove(cwd);
    }
  });

  it('builds daemons alongside a zero-config server app without public/', async () => {
    const cwd = setupUnitFixture('daemons');
    await fs.outputJSON(join(cwd, '.vercel/project.json'), {
      orgId: '.',
      projectId: '.',
      settings: { framework: 'go', installCommand: '' },
    });
    await fs.outputFile(join(cwd, 'go.mod'), 'module example.com/app\n');
    await fs.outputFile(join(cwd, 'main.go'), 'package main\nfunc main() {}\n');
    try {
      expect(await buildWithFakeBuilders(cwd, fakeDaemonBuild)).toBe(0);
      const output = join(cwd, '.vercel/output');
      // Zero-config server apps always get a static build for public/.
      const { builds } = await fs.readJSON(join(output, 'builds.json'));
      expect(builds).toContainEqual(
        expect.objectContaining({ src: 'public/**/*', use: '@vercel/static' })
      );
      await expectHeartbeatDaemonOutput(output);
    } finally {
      await fs.remove(cwd);
    }
  });

  it('builds daemons alongside services', async () => {
    const cwd = setupUnitFixture('daemons');
    await fs.outputJSON(join(cwd, '.vercel/project.json'), {
      orgId: '.',
      projectId: '.',
      settings: { framework: null, installCommand: '' },
    });
    const vercelJson = await fs.readJSON(join(cwd, 'vercel.json'));
    vercelJson.services = { web: { root: 'web' } };
    await fs.outputJSON(join(cwd, 'vercel.json'), vercelJson);
    await fs.outputFile(join(cwd, 'web/index.html'), 'web');
    try {
      expect(await buildWithFakeBuilders(cwd, fakeDaemonBuild)).toBe(0);
      const output = join(cwd, '.vercel/output');
      await expectHeartbeatDaemonOutput(output);
      expect(
        await fs.pathExists(join(output, 'services/web/static/index.html'))
      ).toBe(true);
    } finally {
      await fs.remove(cwd);
    }
  });

  it('runs prebuilt images for a daemon and a service without building them', async () => {
    const cwd = await getWriteableDirectory();
    await fs.outputJSON(join(cwd, '.vercel/project.json'), {
      orgId: '.',
      projectId: '.',
      settings: { framework: null, installCommand: '' },
    });
    // No tag: Build Output carries an explicit `:latest`.
    const workerImage = 'vcr.vercel.com/team/project/worker';
    const apiImage = 'vcr.vercel.com/team/project/api:v2';
    const docsImage = 'vcr.vercel.com/team/project/docs:v3';
    await fs.outputJSON(join(cwd, 'vercel.json'), {
      services: {
        web: { root: '.' },
        api: { root: 'api', image: apiImage, command: ['./server'] },
        docs: { image: docsImage },
      },
      daemons: { worker: { image: workerImage, instances: { sfo1: 2 } } },
    });
    await fs.outputFile(join(cwd, 'index.html'), 'web');
    // A stray Dockerfile must not turn the image back into a build.
    await fs.outputFile(join(cwd, 'api/Dockerfile.vercel'), 'FROM scratch');
    const imageBuilds: Array<Parameters<BuilderV2['build']>[0]> = [];
    try {
      expect(
        await buildWithFakeBuilders(
          cwd,
          async (options): Promise<BuildResultV2> => {
            imageBuilds.push(options);
            const daemon = options.config.daemon;
            return daemon
              ? {
                  output: {},
                  daemons: {
                    [daemon.name]: {
                      runtime: 'container',
                      image: options.config.handler as string,
                      instances: daemon.instances!,
                    },
                  },
                }
              : { output: { 'index.html': new FileBlob({ data: 'image' }) } };
          }
        )
      ).toBe(0);
      const output = join(cwd, '.vercel/output');
      // Builders get the real path: macOS reaches tmpdir() through a symlink.
      const root = await fs.realpath(cwd);
      expect(
        imageBuilds.map(({ entrypoint, workPath, config }) => ({
          entrypoint,
          workPath,
          handler: config.handler,
        }))
      ).toEqual(
        expect.arrayContaining([
          {
            entrypoint: '.vercel/daemons/worker/<image>',
            workPath: root,
            handler: `${workerImage}:latest`,
          },
          {
            entrypoint: '.vercel/images/api/<image>',
            workPath: join(root, 'api'),
            handler: apiImage,
          },
          {
            entrypoint: '.vercel/images/docs/<image>',
            workPath: root,
            handler: docsImage,
          },
        ])
      );
      expect(imageBuilds).toHaveLength(3);
      expect(
        await fs.readJSON(join(output, 'daemons/worker/.vc-config.json'))
      ).toEqual({
        runtime: 'container',
        image: `${workerImage}:latest`,
        instances: { sfo1: 2 },
      });
      // An image service without a root doesn't keep the root static service
      // from publishing the project root, and one with a root keeps it private.
      expect(
        await fs.pathExists(join(output, 'services/web/static/index.html'))
      ).toBe(true);
      expect(await fs.pathExists(join(output, 'services/web/static/api'))).toBe(
        false
      );
    } finally {
      await fs.remove(cwd);
    }
  });

  describe.each([
    'vercel.json',
    'vercel.toml',
    'vercel.ts',
  ] as const)('prebuilt images from %s', configFile => {
    /** Writes `config` as the project's `configFile`. */
    async function writeProjectConfig(
      cwd: string,
      config: Record<string, unknown>
    ) {
      const contents =
        configFile === 'vercel.json'
          ? JSON.stringify(config)
          : configFile === 'vercel.toml'
            ? stringifyToml(config)
            : // The `VercelConfig` type has no `services` or `daemons` yet.
              `const config = ${JSON.stringify(config)};\nexport default config;\n`;
      await fs.outputFile(join(cwd, configFile), contents);
    }

    async function setupImageProject(config: Record<string, unknown>) {
      const cwd = await getWriteableDirectory();
      await fs.outputJSON(join(cwd, '.vercel/project.json'), {
        orgId: '.',
        projectId: '.',
        settings: { framework: null, installCommand: '' },
      });
      await writeProjectConfig(cwd, config);
      return cwd;
    }

    /** Runs `@vercel/container` as dev builds, which never push. */
    const containerBuild: BuilderV2['build'] = async options => {
      const container = await import('../../../../packages/container/src');
      return container.build({
        ...options,
        meta: { ...options.meta, isDev: true },
      });
    };

    /** Every `.vc-config.json` under `dir`, keyed by its path in `dir`. */
    async function readVcConfigs(dir: string) {
      const configs: Record<string, any> = {};
      const walk = async (sub: string) => {
        for (const entry of await fs.readdir(join(dir, sub), {
          withFileTypes: true,
        })) {
          const path = sub ? `${sub}/${entry.name}` : entry.name;
          if (entry.isDirectory()) await walk(path);
          else if (entry.name === '.vc-config.json') {
            configs[path] = await fs.readJSON(join(dir, path));
          }
        }
      };
      await walk('');
      return configs;
    }

    const digest = `sha256:${'a'.repeat(64)}`;

    // esbuild, which compiles vercel.ts, fixes its working directory when it
    // is first imported. Load it from a directory that outlives these tests,
    // not from a project directory that a test removes.
    beforeAll(async () => {
      if (configFile !== 'vercel.ts') return;
      const previous = process.cwd();
      process.chdir(tmpdir());
      try {
        await import('esbuild');
      } finally {
        process.chdir(previous);
      }
    });

    it('builds the same Build Output as vercel.json', async () => {
      const cwd = await setupImageProject({
        services: {
          // No tag: Build Output carries an explicit `:latest`.
          api: {
            image: 'vcr.vercel.com/team/project/api',
            command: ['./server'],
          },
        },
        daemons: {
          worker: {
            image: `vcr.vercel.com/team/project/worker:v1@${digest}`,
            instances: { iad1: 2 },
          },
        },
      });
      // A stray Dockerfile must not turn either image back into a build.
      await fs.outputFile(join(cwd, 'Dockerfile.vercel'), 'FROM scratch');
      try {
        expect(await buildWithFakeBuilders(cwd, containerBuild)).toBe(0);
        const output = join(cwd, '.vercel/output');
        expect(await readVcConfigs(join(output, 'services/api'))).toEqual({
          'functions/container.func/.vc-config.json': expect.objectContaining({
            runtime: 'container',
            handler: 'vcr.vercel.com/team/project/api:latest',
            command: ['./server'],
          }),
        });
        expect(
          await fs.readJSON(join(output, 'daemons/worker/.vc-config.json'))
        ).toEqual({
          runtime: 'container',
          image: `vcr.vercel.com/team/project/worker:v1@${digest}`,
          instances: { iad1: 2 },
        });
        expect(await fs.readJSON(join(output, 'config.json'))).toMatchObject({
          daemons: { worker: {} },
        });
      } finally {
        await fs.remove(cwd);
      }
    });

    it.each([
      [
        'functions on an image service',
        {
          services: {
            api: {
              image: 'vcr.vercel.com/team/project/api:v1',
              functions: { '**': { maxDuration: 60 } },
            },
          },
        },
        'SERVICE_IMAGE_WITH_FUNCTIONS',
        "`services.api` sets `image`, so it can't set `functions`.",
      ],
      [
        'a non-VCR service image',
        { services: { api: { image: 'ghcr.io/team/project/api:v1' } } },
        'INVALID_CONTAINER_IMAGE',
        '`services.api.image` must come from Vercel Container Registry',
      ],
      [
        'a non-VCR daemon image',
        {
          daemons: {
            worker: {
              image: 'ghcr.io/team/project/worker:v1',
              instances: { iad1: 1 },
            },
          },
        },
        'INVALID_CONTAINER_IMAGE',
        '`daemons.worker.image` must come from Vercel Container Registry',
      ],
    ])('rejects %s', async (_, config, code, message) => {
      const cwd = await setupImageProject(config);
      try {
        expect(
          await buildWithFakeBuilders(cwd, async () => {
            throw new Error('Expected validation to fail before any build');
          })
        ).toBe(1);
        // The "Invalid <file>" prefix isn't checked: under Vitest, do-build
        // and validate-config load separate copies of `@vercel/client`, so
        // the `fileNameSymbol` do-build sets isn't the one validation reads.
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(`[${code}] Invalid `);
        expect(stderr).toContain(` - ${message}`);
      } finally {
        await fs.remove(cwd);
      }
    });
  });

  it("keeps an image daemon's explicit root private", async () => {
    const cwd = await getWriteableDirectory();
    await fs.outputJSON(join(cwd, '.vercel/project.json'), {
      orgId: '.',
      projectId: '.',
      settings: { framework: null, installCommand: '' },
    });
    await fs.outputJSON(join(cwd, 'vercel.json'), {
      daemons: {
        worker: {
          root: 'backend',
          image: 'vcr.vercel.com/team/project/worker:v1',
          instances: { sfo1: 1 },
        },
      },
    });
    await fs.outputFile(join(cwd, 'index.html'), 'web');
    await fs.outputFile(join(cwd, 'backend/server.py'), 'SECRET = "backend"');
    try {
      expect(
        await buildWithFakeBuilders(
          cwd,
          async (options): Promise<BuildResultV2> => ({
            output: {},
            daemons: {
              worker: {
                runtime: 'container',
                image: options.config.handler as string,
                instances: { sfo1: 1 },
              },
            },
          })
        )
      ).toBe(0);
      const output = join(cwd, '.vercel/output');
      expect(await fs.pathExists(join(output, 'static/index.html'))).toBe(true);
      expect(await fs.pathExists(join(output, 'static/backend'))).toBe(false);
    } finally {
      await fs.remove(cwd);
    }
  });

  it('keeps an image service with an explicit root "." private', async () => {
    const cwd = await getWriteableDirectory();
    await fs.outputJSON(join(cwd, '.vercel/project.json'), {
      orgId: '.',
      projectId: '.',
      settings: { framework: null, installCommand: '' },
    });
    await fs.outputJSON(join(cwd, 'vercel.json'), {
      services: {
        web: { root: '.' },
        api: { root: '.', image: 'vcr.vercel.com/team/project/api:v1' },
      },
    });
    await fs.outputFile(join(cwd, 'index.html'), 'web');
    await fs.outputFile(join(cwd, 'server.py'), 'SECRET = "backend"');
    try {
      // An explicit root is protected like any service's, so publishing it
      // as static files fails instead of exposing the backend sources.
      expect(
        await buildWithFakeBuilders(
          cwd,
          async (): Promise<BuildResultV2> => ({
            output: { 'index.html': new FileBlob({ data: 'image' }) },
          })
        )
      ).toBe(1);
      await expect(client.stderr).toOutput(
        'Service "web" publishes "." as static files, but that is the root directory of service "api".'
      );
      expect(
        await fs.pathExists(
          join(cwd, '.vercel/output/services/web/static/server.py')
        )
      ).toBe(false);
    } finally {
      await fs.remove(cwd);
    }
  });

  it("does not publish other services' sources from a root static service", async () => {
    const cwd = await getWriteableDirectory();
    await fs.outputJSON(join(cwd, '.vercel/project.json'), {
      orgId: '.',
      projectId: '.',
      settings: { framework: null, installCommand: '' },
    });
    await fs.outputJSON(join(cwd, 'vercel.json'), {
      services: {
        web: { root: '.' },
        server: { root: 'server', runtime: 'node', entrypoint: 'index.js' },
        pysvc: { root: 'pysvc', runtime: 'python', entrypoint: 'main.py' },
      },
      rewrites: [
        { source: '/node/(.*)', destination: { service: 'server' } },
        { source: '/py/(.*)', destination: { service: 'pysvc' } },
        { source: '/(.*)', destination: { service: 'web' } },
      ],
    });
    await fs.outputFile(join(cwd, 'index.html'), 'web');
    await fs.outputFile(join(cwd, 'assets/app.css'), 'body {}');
    await fs.outputFile(join(cwd, 'server/index.js'), 'secret node source');
    await fs.outputFile(join(cwd, 'pysvc/main.py'), 'secret python source');
    const warn = vi.spyOn(console, 'warn');
    try {
      expect(await buildWithFakeBuilders(cwd, fakeDaemonBuild)).toBe(0);
      const staticDir = join(cwd, '.vercel/output/services/web/static');
      expect(await fs.pathExists(join(staticDir, 'index.html'))).toBe(true);
      expect(await fs.pathExists(join(staticDir, 'assets/app.css'))).toBe(true);
      expect(await fs.pathExists(join(staticDir, 'server'))).toBe(false);
      expect(await fs.pathExists(join(staticDir, 'pysvc'))).toBe(false);
      expect(warn).toHaveBeenCalledWith(
        'Warning: Service "web" skipped static files in "." that are under the roots of other services: "server" (server), "pysvc" (pysvc). To publish them, copy them into a separate output directory.'
      );
    } finally {
      warn.mockRestore();
      await fs.remove(cwd);
    }
  });

  describe('service proxy', () => {
    let cwd: string;
    let calls: Array<{ entrypoint: string; workPath: string; config: Config }>;
    const fakeBuild: BuilderV2['build'] = async (
      options
    ): Promise<BuildResultV2> => {
      calls.push({
        entrypoint: options.entrypoint,
        workPath: basename(options.workPath),
        config: options.config,
      });
      // Name each proxy's route after its owner so the tables can be told apart.
      return options.config.middleware
        ? {
            output: {},
            routes: [
              {
                src: '^/.*$',
                middlewarePath: `${options.config.serviceName ?? 'project'}-proxy`,
                continue: true,
                override: true,
              },
            ],
          }
        : {
            output: { 'index.html': new FileBlob({ data: 'app' }) },
            routes: [{ handle: 'filesystem' }, { src: '/(.*)', dest: '/app' }],
          };
    };

    beforeEach(async () => {
      process.env.VERCEL_PYTHON_PROXY = '1';
      calls = [];
      cwd = await getWriteableDirectory();
      await fs.outputJSON(join(cwd, '.vercel/project.json'), {
        orgId: '.',
        projectId: '.',
        settings: { framework: null, installCommand: '' },
      });
      await fs.outputJSON(join(cwd, 'vercel.json'), {
        proxy: { entrypoint: 'proxy.ts' },
        services: {
          api: {
            root: 'api',
            runtime: 'python',
            entrypoint: 'main.py',
            proxy: { entrypoint: 'proxy:proxy', matcher: '/api/:path*' },
            functions: { 'proxy.py': { maxDuration: 10 } },
            headers: [
              { source: '/(.*)', headers: [{ key: 'x-api', value: '1' }] },
            ],
          },
          web: {
            root: 'web',
            runtime: 'node',
            entrypoint: 'index.js',
            proxy: { entrypoint: 'proxy.ts' },
          },
          plain: { root: 'plain', runtime: 'node', entrypoint: 'index.js' },
        },
        rewrites: [
          { source: '/api/(.*)', destination: { service: 'api' } },
          { source: '/plain/(.*)', destination: { service: 'plain' } },
          { source: '/(.*)', destination: { service: 'web' } },
        ],
      });
      await fs.outputFile(join(cwd, 'proxy.ts'), '');
      await fs.outputFile(join(cwd, 'api/main.py'), 'app = None');
      await fs.outputFile(join(cwd, 'api/proxy.py'), 'def proxy(): ...');
      await fs.outputFile(join(cwd, 'web/index.js'), '');
      await fs.outputFile(join(cwd, 'web/proxy.ts'), '');
      await fs.outputFile(join(cwd, 'plain/index.js'), '');
    });

    afterEach(async () => {
      delete process.env.VERCEL_PYTHON_PROXY;
      await fs.remove(cwd);
    });

    it('builds the project proxy at the root and each service proxy at its service', async () => {
      expect(await buildWithFakeBuilders(cwd, fakeBuild)).toBe(0);

      const proxyCalls = calls.filter(call => call.config.middleware);
      expect(proxyCalls).toHaveLength(3);
      expect(proxyCalls).toEqual(
        expect.arrayContaining([
          {
            entrypoint: 'proxy.ts',
            workPath: basename(cwd),
            config: expect.not.objectContaining({
              serviceName: expect.anything(),
            }),
          },
          {
            entrypoint: 'proxy.py',
            workPath: 'api',
            config: expect.objectContaining({
              middleware: true,
              serviceName: 'api',
              handlerFunction: 'proxy',
              middlewareMatcher: '/api/:path*',
              functions: { 'proxy.py': { maxDuration: 10 } },
            }),
          },
          {
            entrypoint: 'proxy.ts',
            workPath: 'web',
            config: expect.objectContaining({
              middleware: true,
              serviceName: 'web',
              middlewareRuntime: 'nodejs',
            }),
          },
        ])
      );
    });

    it('runs the project proxy, then the service proxy, then service routes', async () => {
      expect(await buildWithFakeBuilders(cwd, fakeBuild)).toBe(0);
      const output = join(cwd, '.vercel/output');
      const routesOf = async (path: string) =>
        (await fs.readJSON(join(output, path))).routes;

      // The project proxy runs first, before any service is picked.
      expect(await routesOf('config.json')).toEqual([
        {
          src: '^/.*$',
          middlewarePath: 'project-proxy',
          continue: true,
          override: true,
        },
        { handle: 'filesystem' },
        expect.objectContaining({
          destination: { type: 'service', service: 'api' },
        }),
        expect.objectContaining({
          destination: { type: 'service', service: 'plain' },
        }),
        expect.objectContaining({
          destination: { type: 'service', service: 'web' },
        }),
      ]);
      // Then the picked service's proxy, ahead of its builder routes. The
      // service's own headers come before it, as top-level ones do.
      expect(await routesOf('services/api/config.json')).toEqual([
        expect.objectContaining({ headers: { 'x-api': '1' } }),
        {
          src: '^/.*$',
          middlewarePath: 'api-proxy',
          continue: true,
          override: true,
        },
        { handle: 'filesystem' },
        { src: '/(.*)', dest: '/app' },
      ]);
      expect(await routesOf('services/web/config.json')).toEqual([
        {
          src: '^/.*$',
          middlewarePath: 'web-proxy',
          continue: true,
          override: true,
        },
        { handle: 'filesystem' },
        { src: '/(.*)', dest: '/app' },
      ]);
      expect(await routesOf('services/plain/config.json')).toEqual([
        { handle: 'filesystem' },
        { src: '/(.*)', dest: '/app' },
      ]);
    });

    it("keeps a Python service's proxy route when the service has `.vercel/routes.json`", async () => {
      await fs.outputJSON(join(cwd, 'api/.vercel/routes.json'), {
        routes: [{ source: '/items' }],
      });

      expect(await buildWithFakeBuilders(cwd, fakeBuild)).toBe(0);
      const { routes } = await fs.readJSON(
        join(cwd, '.vercel/output/services/api/config.json')
      );
      // The app's routes come from `routes.json`, and the proxy still runs
      // ahead of them.
      expect(routes).toEqual([
        expect.objectContaining({ headers: { 'x-api': '1' } }),
        {
          src: '^/.*$',
          middlewarePath: 'api-proxy',
          continue: true,
          override: true,
        },
        { handle: 'filesystem' },
        { src: '^\\/items$', dest: '/items' },
        { src: '/(.*)', dest: '/' },
      ]);
    });

    it('builds the proxy of a service from generated Build Output config', async () => {
      // Replaces the directory `beforeEach` made.
      await fs.remove(cwd);
      cwd = await getWriteableDirectory();
      await fs.outputJSON(join(cwd, '.vercel/project.json'), {
        orgId: '.',
        projectId: '.',
        settings: { framework: null, installCommand: '' },
      });
      await fs.outputJSON(join(cwd, 'package.json'), {
        private: true,
        scripts: { build: 'node build.mjs' },
      });
      // The root build declares the service and its proxy in its output config.
      await fs.outputFile(
        join(cwd, 'build.mjs'),
        `
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const outputDir = join(process.cwd(), '.vercel', 'output');
mkdirSync(outputDir, { recursive: true });
writeFileSync(
  join(outputDir, 'config.json'),
  JSON.stringify({
    version: 3,
    routes: [{ src: '^/(.*)$', service: 'site' }],
    services: {
      site: {
        root: 'site',
        runtime: 'node',
        entrypoint: 'index.js',
        proxy: { entrypoint: 'proxy.ts' },
      },
    },
  })
);
`
      );
      await fs.outputFile(join(cwd, 'site/index.js'), '');
      await fs.outputFile(join(cwd, 'site/proxy.ts'), '');

      expect(await buildWithFakeBuilders(cwd, fakeBuild)).toBe(0);
      expect(calls).toContainEqual({
        entrypoint: 'proxy.ts',
        workPath: 'site',
        config: expect.objectContaining({
          middleware: true,
          serviceName: 'site',
        }),
      });
      const { routes } = await fs.readJSON(
        join(cwd, '.vercel/output/services/site/config.json')
      );
      expect(routes[0]).toEqual({
        src: '^/.*$',
        middlewarePath: 'site-proxy',
        continue: true,
        override: true,
      });
    });

    it.each([
      'site',
      '.',
    ])('does not publish the proxy file of a static service at "%s"', async root => {
      // Replaces the directory `beforeEach` made.
      await fs.remove(cwd);
      cwd = await getWriteableDirectory();
      await fs.outputJSON(join(cwd, '.vercel/project.json'), {
        orgId: '.',
        projectId: '.',
        settings: { framework: null, installCommand: '' },
      });
      await fs.outputJSON(join(cwd, 'vercel.json'), {
        services: { site: { root, proxy: { entrypoint: 'mw/proxy.ts' } } },
        rewrites: [{ source: '/(.*)', destination: { service: 'site' } }],
      });
      await fs.outputFile(join(cwd, root, 'index.html'), '');
      await fs.outputFile(join(cwd, root, 'mw/page.html'), '');
      await fs.outputFile(join(cwd, root, 'mw/proxy.ts'), '');

      expect(await buildWithFakeBuilders(cwd, fakeBuild)).toBe(0);
      const staticDir = join(cwd, '.vercel/output/services/site/static');
      const published = Object.keys(await glob('**', staticDir)).sort();
      expect(published).toEqual(['index.html', 'mw/page.html']);
      // The proxy is still built.
      expect(calls).toContainEqual(
        expect.objectContaining({ entrypoint: 'mw/proxy.ts' })
      );
    });

    it.each([
      'site',
      '.',
    ])('does not publish the proxy file of a static-build service at "%s"', async root => {
      // Replaces the directory `beforeEach` made.
      await fs.remove(cwd);
      cwd = await getWriteableDirectory();
      await fs.outputJSON(join(cwd, '.vercel/project.json'), {
        orgId: '.',
        projectId: '.',
        settings: { framework: null, installCommand: '' },
      });
      await fs.outputJSON(join(cwd, 'vercel.json'), {
        services: {
          site: {
            root,
            buildCommand: 'echo built',
            outputDirectory: '.',
            proxy: { entrypoint: 'mw/proxy.ts' },
          },
        },
        rewrites: [{ source: '/(.*)', destination: { service: 'site' } }],
      });
      await fs.outputFile(join(cwd, root, 'index.html'), '');
      await fs.outputFile(join(cwd, root, 'mw/page.html'), '');
      await fs.outputFile(join(cwd, root, 'mw/proxy.ts'), '');

      expect(await buildWithFakeBuilders(cwd, fakeBuild)).toBe(0);
      const staticDir = join(cwd, '.vercel/output/services/site/static');
      const published = Object.keys(await glob('**', staticDir)).sort();
      expect(published).toEqual(['index.html', 'mw/page.html']);
      // The proxy is still built.
      expect(calls).toContainEqual(
        expect.objectContaining({ entrypoint: 'mw/proxy.ts' })
      );
    });
  });

  describe('services build telemetry', () => {
    const linkProject = (cwd: string) =>
      fs.outputJSON(join(cwd, '.vercel/project.json'), {
        orgId: '.',
        projectId: '.',
        settings: { framework: null, installCommand: '' },
      });

    it('leaves spans unchanged for a build without services or daemons', async () => {
      const cwd = await getWriteableDirectory();
      await linkProject(cwd);
      await fs.outputFile(join(cwd, 'index.html'), 'web');
      try {
        const spans = await buildAndCollectSpans(cwd);
        expect(spans['vc.doBuild']).toHaveLength(1);
        for (const key of [
          'services.count',
          'daemons.count',
          'build.concurrency',
          'services.build_ms.sum',
          'services.build_ms.max',
          'services.build_ms.wall',
        ]) {
          expect(spans['vc.doBuild'][0].tags).not.toHaveProperty([key]);
        }
        expect(spans['vc.builder']).toHaveLength(1);
        for (const key of ['service.name', 'service.runtime', 'service.kind']) {
          expect(spans['vc.builder'][0].tags).not.toHaveProperty([key]);
        }
      } finally {
        await fs.remove(cwd);
      }
    });

    it('records the service and its build time for a single service', async () => {
      const cwd = await getWriteableDirectory();
      await linkProject(cwd);
      await fs.outputJSON(join(cwd, 'vercel.json'), {
        services: { web: { root: 'web' } },
      });
      await fs.outputFile(join(cwd, 'web/index.html'), 'web');
      try {
        const spans = await buildAndCollectSpans(cwd);
        expect(spans['vc.builder'].map(event => event.tags)).toEqual([
          expect.objectContaining({
            'service.name': 'web',
            'service.runtime': 'node',
            'service.kind': 'service',
          }),
        ]);
        const { sum, max } = builderSpanTotals(spans['vc.builder']);
        const [doBuild] = spans['vc.doBuild'];
        expect(doBuild.tags).toMatchObject({
          'services.count': '1',
          'daemons.count': '0',
          'build.concurrency': '1',
          'services.build_ms.sum': sum,
          'services.build_ms.max': max,
        });
        expect(
          Number(doBuild.tags['services.build_ms.wall'])
        ).toBeGreaterThanOrEqual(Number(sum));
      } finally {
        await fs.remove(cwd);
      }
    });

    describe('with several services and a daemon', () => {
      const BUILD_DELAY_MS = 50;
      const slowDaemonBuild: BuilderV2['build'] = async options => {
        await new Promise(resolve => setTimeout(resolve, BUILD_DELAY_MS));
        return fakeDaemonBuild(options);
      };

      const setupServicesFixture = async () => {
        const cwd = setupUnitFixture('daemons');
        await linkProject(cwd);
        const vercelJson = await fs.readJSON(join(cwd, 'vercel.json'));
        vercelJson.services = {
          web: { root: 'web' },
          api: { root: 'api', runtime: 'python', entrypoint: 'main.py' },
          worker: { root: 'worker', runtime: 'node', entrypoint: 'index.js' },
        };
        await fs.outputJSON(join(cwd, 'vercel.json'), vercelJson);
        await fs.outputFile(join(cwd, 'web/index.html'), 'web');
        await fs.outputFile(join(cwd, 'api/main.py'), 'app = None\n');
        await fs.outputFile(
          join(cwd, 'worker/index.js'),
          'module.exports = {};\n'
        );
        return cwd;
      };

      it('records every service and daemon on its builder span', async () => {
        const cwd = await setupServicesFixture();
        try {
          const spans = await buildAndCollectSpans(cwd);
          const services = spans['vc.builder']
            .map(({ tags }) => ({
              name: tags['service.name'],
              runtime: tags['service.runtime'],
              kind: tags['service.kind'],
            }))
            .sort((a, b) => a.name.localeCompare(b.name));
          expect(services).toEqual([
            { name: 'api', runtime: 'python', kind: 'service' },
            { name: 'heartbeat', runtime: 'container', kind: 'daemon' },
            { name: 'web', runtime: 'node', kind: 'service' },
            { name: 'worker', runtime: 'node', kind: 'service' },
          ]);
          expect(spans['vc.doBuild'][0].tags).toMatchObject({
            'services.count': '3',
            'daemons.count': '1',
            'build.concurrency': '1',
          });
        } finally {
          await fs.remove(cwd);
        }
      });

      it('totals the builder span durations and the wall time of the builders phase', async () => {
        const cwd = await setupServicesFixture();
        try {
          const spans = await buildAndCollectSpans(cwd, {
            fakeBuild: slowDaemonBuild,
          });
          const { sum, max } = builderSpanTotals(spans['vc.builder']);
          const { tags } = spans['vc.doBuild'][0];
          expect(tags['services.build_ms.sum']).toBe(sum);
          expect(tags['services.build_ms.max']).toBe(max);
          expect(Number(max)).toBeGreaterThanOrEqual(BUILD_DELAY_MS - 5);
          // Builds run one at a time here, so the builders phase lasts at
          // least as long as all builds together.
          expect(Number(tags['services.build_ms.wall'])).toBeGreaterThanOrEqual(
            Number(sum)
          );
        } finally {
          await fs.remove(cwd);
        }
      });

      it('still reports the totals when a service build fails', async () => {
        const cwd = await setupServicesFixture();
        try {
          const spans = await buildAndCollectSpans(cwd, {
            fakeBuild: async options => {
              if (options.service?.name === 'api') {
                await new Promise(resolve =>
                  setTimeout(resolve, BUILD_DELAY_MS)
                );
                throw new Error('api build failed');
              }
              return slowDaemonBuild(options);
            },
            exitCode: 1,
          });
          const failed = spans['vc.builder'].find(
            ({ tags }) => tags['service.name'] === 'api'
          );
          expect(failed).toBeDefined();
          const { sum, max } = builderSpanTotals(spans['vc.builder']);
          expect(spans['vc.doBuild'][0].tags).toMatchObject({
            'services.count': '3',
            'daemons.count': '1',
            'services.build_ms.sum': sum,
            'services.build_ms.max': max,
          });
        } finally {
          await fs.remove(cwd);
        }
      });
    });
  });

  /** The `daemons` fixture with the heartbeat daemon at the project root. */
  async function setupRootDaemonFixture(
    services?: Record<string, unknown>
  ): Promise<string> {
    const cwd = setupUnitFixture('daemons');
    await fs.outputJSON(join(cwd, '.vercel/project.json'), {
      orgId: '.',
      projectId: '.',
      settings: { framework: null, installCommand: '' },
    });
    const vercelJson = await fs.readJSON(join(cwd, 'vercel.json'));
    vercelJson.daemons.heartbeat.root = '.';
    if (services) vercelJson.services = services;
    await fs.outputJSON(join(cwd, 'vercel.json'), vercelJson);
    for (const file of ['Dockerfile', 'heartbeat.py']) {
      await fs.move(join(cwd, 'daemon', file), join(cwd, file));
    }
    return cwd;
  }

  it('builds each stage of a Dockerfile that services and a daemon share', async () => {
    const cwd = await setupRootDaemonFixture({
      web: { root: '.', entrypoint: 'Dockerfile#web' },
      api: { root: '.', entrypoint: 'Dockerfile#api' },
    });
    const vercelJson = await fs.readJSON(join(cwd, 'vercel.json'));
    vercelJson.daemons.heartbeat.entrypoint = 'Dockerfile#heartbeat';
    await fs.outputJSON(join(cwd, 'vercel.json'), vercelJson);
    const built: { entrypoint: string; target: unknown }[] = [];
    try {
      expect(
        await buildWithFakeBuilders(cwd, async options => {
          built.push({
            entrypoint: options.entrypoint,
            target:
              options.config.daemon?.buildTarget ?? options.config.buildTarget,
          });
          return fakeDaemonBuild(options);
        })
      ).toBe(0);
      expect(built).toEqual(
        expect.arrayContaining([
          { entrypoint: 'Dockerfile', target: 'heartbeat' },
          { entrypoint: 'Dockerfile', target: 'web' },
          { entrypoint: 'Dockerfile', target: 'api' },
        ])
      );
      await expectHeartbeatDaemonOutput(join(cwd, '.vercel/output'));
    } finally {
      await fs.remove(cwd);
    }
  });

  it('builds each stage of a Dockerfile that generated services and a daemon share', async () => {
    const cwd = setupUnitFixture('daemons');
    await fs.outputJSON(join(cwd, '.vercel/project.json'), {
      orgId: '.',
      projectId: '.',
      settings: { framework: null, installCommand: '' },
    });
    const vercelJson = await fs.readJSON(join(cwd, 'vercel.json'));
    vercelJson.daemons.heartbeat.entrypoint = 'Dockerfile#heartbeat';
    await fs.outputJSON(join(cwd, 'vercel.json'), vercelJson);
    await fs.outputJSON(join(cwd, 'package.json'), {
      private: true,
      scripts: { build: 'node build.mjs' },
    });
    await fs.outputFile(
      join(cwd, 'build.mjs'),
      `
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const outputDir = join(process.cwd(), '.vercel', 'output');
mkdirSync(join(outputDir, 'static'), { recursive: true });
writeFileSync(join(outputDir, 'static', 'index.html'), 'root output');
writeFileSync(
  join(outputDir, 'config.json'),
  JSON.stringify({
    version: 3,
    services: {
      web: { root: 'daemon', entrypoint: 'Dockerfile#web' },
      api: { root: 'daemon', entrypoint: 'Dockerfile#api' },
      worker: { root: 'daemon', entrypoint: 'Dockerfile' },
    },
  })
);
`
    );
    const built: { root: string; entrypoint: string; target: unknown }[] = [];
    try {
      expect(
        await buildWithFakeBuilders(cwd, async options => {
          built.push({
            root: relative(cwd, options.workPath),
            entrypoint: options.entrypoint,
            target:
              options.config.daemon?.buildTarget ?? options.config.buildTarget,
          });
          return fakeDaemonBuild(options);
        })
      ).toBe(0);
      // The daemon builds from its root like the services that share it.
      expect(built).toEqual(
        expect.arrayContaining([
          { root: 'daemon', entrypoint: 'Dockerfile', target: 'heartbeat' },
          { root: 'daemon', entrypoint: 'Dockerfile', target: 'web' },
          { root: 'daemon', entrypoint: 'Dockerfile', target: 'api' },
          { root: 'daemon', entrypoint: 'Dockerfile', target: undefined },
        ])
      );
      const output = join(cwd, '.vercel/output');
      const config = await fs.readJSON(join(output, 'config.json'));
      expect(
        config.services.map((service: { name: string }) => service.name).sort()
      ).toEqual(['api', 'web', 'worker']);
      for (const name of ['web', 'api', 'worker']) {
        expect(
          await fs.pathExists(
            join(output, `services/${name}/static/index.html`)
          )
        ).toBe(true);
      }
      await expectHeartbeatDaemonOutput(output);
    } finally {
      await fs.remove(cwd);
    }
  });

  // Every file under the project root is the daemon's source, including the
  // fixture's index.html, so there are no static files to publish.
  it('deploys only the daemon when it is rooted at the project root', async () => {
    const cwd = await setupRootDaemonFixture();
    try {
      expect(await buildWithFakeBuilders(cwd, fakeDaemonBuild)).toBe(0);
      await expect(client.stderr).toOutput(
        'Not publishing static files: "." is the root of daemon "heartbeat".'
      );
      const output = join(cwd, '.vercel/output');
      await expectHeartbeatDaemonOutput(output);
      expect(await fs.pathExists(join(output, 'static'))).toBe(false);
    } finally {
      await fs.remove(cwd);
    }
  });

  it.each([
    '.',
    'dist',
  ])('builds a root daemon next to a service publishing %s', async outputDirectory => {
    const cwd = await setupRootDaemonFixture({
      web: { root: 'site', outputDirectory },
    });
    await fs.outputFile(
      join(cwd, 'site', outputDirectory, 'index.html'),
      'web'
    );
    try {
      expect(await buildWithFakeBuilders(cwd, fakeDaemonBuild)).toBe(0);
      const output = join(cwd, '.vercel/output');
      await expectHeartbeatDaemonOutput(output);
      expect(await fs.readdir(join(output, 'services/web/static'))).toEqual([
        'index.html',
      ]);
    } finally {
      await fs.remove(cwd);
    }
  });

  it.each([
    false,
    true,
  ])('keeps daemon sources out of builds that copy their root from disk (root daemon=%s)', async rootDaemon => {
    const cwd = rootDaemon
      ? await setupRootDaemonFixture()
      : setupUnitFixture('daemons');
    await fs.outputJSON(join(cwd, '.vercel/project.json'), {
      orgId: '.',
      projectId: '.',
      settings: { framework: null, installCommand: '', outputDirectory: '.' },
    });
    await fs.outputJSON(join(cwd, 'package.json'), {
      scripts: { build: 'node -e ""' },
    });
    try {
      const status = await buildWithFakeBuilders(cwd, fakeDaemonBuild);
      if (rootDaemon) {
        expect(status).toBe(1);
        await expect(client.stderr).toOutput(
          'Can\'t build daemon "heartbeat": The app publishes "." as static files'
        );
        return;
      }
      expect(status).toBe(0);
      const output = join(cwd, '.vercel/output');
      const { builds } = await fs.readJSON(join(output, 'builds.json'));
      expect(builds.map((build: { use: string }) => build.use)).toContain(
        '@vercel/static-build'
      );
      await expectHeartbeatDaemonOutput(output);
      const published = await fs.readdir(join(output, 'static'));
      expect(published).toContain('index.html');
      expect(published).not.toContain('daemon');
    } finally {
      await fs.remove(cwd);
    }
  });

  it.each([
    'other',
    '../other',
  ])('rejects a daemon descriptor named %s', async name => {
    const cwd = setupUnitFixture('daemons');
    await fs.outputJSON(join(cwd, '.vercel/project.json'), {
      orgId: '.',
      projectId: '.',
      settings: { framework: null, installCommand: '' },
    });
    try {
      expect(
        await buildWithFakeBuilders(cwd, async options =>
          options.config.daemon
            ? {
                output: {},
                daemons: {
                  [name]: {
                    runtime: 'container',
                    image: daemonImage,
                    instances: { sfo1: 1 },
                  },
                },
              }
            : fakeDaemonBuild(options)
        )
      ).toBe(1);
      await expect(client.stderr).toOutput(
        `returned an unexpected daemon descriptor "${name}"`
      );
      expect(
        await fs.pathExists(join(cwd, '.vercel/output/daemons/other'))
      ).toBe(false);
      expect(await fs.pathExists(join(cwd, '.vercel/output/other'))).toBe(
        false
      );
    } finally {
      await fs.remove(cwd);
    }
  });

  it('deploys the root Dockerfile as the app next to a daemon that runs another command from it', async () => {
    const cwd = await setupRootDaemonFixture();
    await fs.remove(join(cwd, 'index.html'));
    const vercelJson = await fs.readJSON(join(cwd, 'vercel.json'));
    vercelJson.daemons.heartbeat.command = ['python', '-u', 'heartbeat.py'];
    await fs.outputJSON(join(cwd, 'vercel.json'), vercelJson);
    vi.stubEnv('VERCEL_FIRST_DEPLOYMENT', '1');
    const built: { entrypoint: string; daemon: boolean }[] = [];
    try {
      expect(
        await buildWithFakeBuilders(cwd, async options => {
          built.push({
            entrypoint: options.entrypoint,
            daemon: Boolean(options.config.daemon),
          });
          return fakeDaemonBuild(options);
        })
      ).toBe(0);
      expect(built).toEqual(
        expect.arrayContaining([
          { entrypoint: '<detect>', daemon: false },
          { entrypoint: 'Dockerfile', daemon: true },
        ])
      );
      const output = join(cwd, '.vercel/output');
      const { detectedFramework } = await fs.readJSON(
        join(output, 'builds.json')
      );
      expect(detectedFramework).toMatchObject({
        status: 'detected',
        slug: 'container',
      });
      await expectHeartbeatDaemonOutput(output);
    } finally {
      vi.unstubAllEnvs();
      await fs.remove(cwd);
    }
  });

  it('fails daemon builds without a descriptor', async () => {
    const cwd = setupUnitFixture('daemons');
    await fs.outputJSON(join(cwd, '.vercel/project.json'), {
      orgId: '.',
      projectId: '.',
      settings: { framework: null, installCommand: '' },
    });
    try {
      expect(
        await buildWithFakeBuilders(cwd, async () => ({ output: {} }))
      ).toBe(1);
      await expect(client.stderr).toOutput(
        'Failed to build daemon "heartbeat": its build returned no daemon descriptor.'
      );
    } finally {
      await fs.remove(cwd);
    }
  });

  // Only declared daemons have their `root` checked, so a `builds` entry can't
  // use `config.daemon` to build from a directory above the project.
  it('rejects `config.daemon` in a `builds` entry', async () => {
    const cwd = await getWriteableDirectory();
    await fs.outputJSON(join(cwd, '.vercel/project.json'), {
      orgId: '.',
      projectId: '.',
      settings: { framework: null },
    });
    await fs.outputFile(join(cwd, 'Dockerfile'), 'FROM scratch');
    await fs.writeJSON(join(cwd, 'vercel.json'), {
      builds: [
        {
          src: 'Dockerfile',
          use: '@vercel/container',
          config: {
            daemon: {
              name: 'outside',
              root: '..',
              entrypoint: 'Dockerfile',
              instances: { sfo1: 1 },
            },
          },
        },
      ],
    });
    const fakeBuild: BuilderV2['build'] = async () => {
      throw new Error('Expected the build to fail before the builder runs');
    };
    try {
      expect(await buildWithFakeBuilders(cwd, fakeBuild)).toBe(1);
      await expect(client.stderr).toOutput(
        'Daemons are declared in `daemons`; `daemon` is not a `builds` configuration option.'
      );
    } finally {
      await fs.remove(cwd);
    }
  });
});
