import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs-extra';
import { join } from 'path';
import {
  getWriteableDirectory,
  FileBlob,
  Lambda,
  type BuilderV2,
  type BuildResultV2,
} from '@vercel/build-utils';
import build from '../../src/commands/build';
import { client } from '../mocks/client';
import {
  buildWithFakeBuilders,
  createTempServicesProject,
  fixture,
  flakey,
} from './helpers';

vi.setConfig({ testTimeout: 6 * 60 * 1000 });

describe.skipIf(flakey)('build (schedules and crons)', () => {
  beforeEach(() => {
    delete process.env.__VERCEL_BUILD_RUNNING;
    delete process.env.VERCEL_TRACING_DISABLE_AUTOMATIC_FETCH_INSTRUMENTATION;
  });

  it('should include crons property in build output', async () => {
    const cwd = fixture('with-cron');
    const output = join(cwd, '.vercel', 'output');
    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toBe(0);

    const config = await fs.readJSON(join(output, 'config.json'));
    expect(config).toHaveProperty('crons', [
      {
        path: '/api/cron-job',
        schedule: '0 0 * * *',
      },
    ]);
  });

  it('should include schedules property in build output', async () => {
    const cwd = fixture('with-schedules');
    const output = join(cwd, '.vercel', 'output');
    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toBe(0);

    const config = await fs.readJSON(join(output, 'config.json'));
    expect(config).toHaveProperty('schedules', {
      'daily-report': {
        timezone: 'America/New_York',
        schedule: '0 0 * * *',
        function: 'api/scheduled-job',
      },
      'hourly-jobs': {
        schedule: '0 * * * *',
        jitter: 5,
        topic: 'hourly-jobs',
      },
      'every-ten': {
        schedule: '*/10 * * * *',
        jitter: 15,
        topic: 'every-ten',
      },
      'minimum-jitter': {
        schedule: '*/10 * * * *',
        jitter: 1,
        topic: 'minimum-jitter',
      },
    });
    expect(config.schedules['hourly-jobs']).not.toHaveProperty('timezone');
  });

  it('should include path-target schedules in build output', async () => {
    const cwd = fixture('with-schedules');
    const vercelJsonPath = join(cwd, 'vercel.json');
    const original = await fs.readJSON(vercelJsonPath);
    const output = join(cwd, '.vercel', 'output');
    client.cwd = cwd;

    try {
      await fs.writeJSON(vercelJsonPath, {
        schedules: {
          cleanup: {
            schedule: '0 0 * * *',
            path: '/api/cron?task=cleanup',
          },
          cron: { schedule: '0 0 * * *', path: '/api/cron' },
        },
      });

      expect(await build(client)).toBe(0);
      const config = await fs.readJSON(join(output, 'config.json'));
      expect(config).toHaveProperty('schedules', {
        cleanup: {
          schedule: '0 0 * * *',
          path: '/api/cron?task=cleanup',
        },
        cron: { schedule: '0 0 * * *', path: '/api/cron' },
      });
    } finally {
      await fs.writeJSON(vercelJsonPath, original, { spaces: 2 });
    }
  });

  /** A project with a static app and a Python schedule rooted at `jobs`. */
  async function setupPythonScheduleFixture(): Promise<string> {
    const cwd = await getWriteableDirectory();
    await fs.outputJSON(join(cwd, '.vercel/project.json'), {
      orgId: '.',
      projectId: '.',
      settings: { framework: null, installCommand: '' },
    });
    await fs.outputFile(join(cwd, 'index.html'), 'application');
    await fs.outputFile(join(cwd, 'jobs/tasks.py'), 'import shared');
    await fs.outputFile(join(cwd, 'jobs/shared.py'), 'GREETING = "hello"');
    await fs.writeJSON(join(cwd, 'vercel.json'), {
      schedules: {
        jobs: { root: 'jobs', entrypoint: 'tasks', runtime: 'python' },
        webhook: { schedule: '0 1 * * *', path: '/api/task' },
      },
    });
    return cwd;
  }

  it('builds a Python schedule as a service that serves its module', async () => {
    vi.stubEnv('VERCEL_EXPERIMENTAL_PYTHON_SCHEDULES', '1');
    const cwd = await setupPythonScheduleFixture();
    const scheduleBuilds: Parameters<BuilderV2['build']>[0][] = [];
    const fakeBuild: BuilderV2['build'] = async options => {
      scheduleBuilds.push(options);
      return {
        output: {
          schedules: new Lambda({
            files: {},
            handler: 'vc__handler__python.vc_handler',
            runtime: 'python3.12',
            experimentalTriggers: [{ type: 'schedule/v1beta' }],
          }),
        },
        schedules: {
          'jobs.reindex': { schedule: '0 3 * * *', function: 'schedules' },
        },
      } as BuildResultV2;
    };
    try {
      expect(await buildWithFakeBuilders(cwd, fakeBuild)).toBe(0);
      expect(scheduleBuilds).toHaveLength(1);
      // Like any service, it builds in its root.
      expect(scheduleBuilds[0]).toMatchObject({
        workPath: join(await fs.realpath(cwd), 'jobs'),
        entrypoint: 'tasks.py',
        config: { schedulesModule: { module: 'tasks' } },
        service: { name: 'jobs' },
      });

      const output = join(cwd, '.vercel/output');
      const config = await fs.readJSON(join(output, 'config.json'));
      expect(config.schedules).toEqual({
        'jobs.reindex': {
          schedule: '0 3 * * *',
          function: 'schedules',
          service: 'jobs',
        },
        webhook: { schedule: '0 1 * * *', path: '/api/task' },
      });
      expect(config.experimentalServicesV2.jobs).toEqual({
        root: 'jobs',
        runtime: 'python',
        entrypoint: 'tasks.py',
      });
      expect(
        await fs.readJSON(
          join(output, 'services/jobs/functions/schedules.func/.vc-config.json')
        )
      ).toMatchObject({ triggers: [{ type: 'schedule/v1beta' }] });

      // Like a command schedule's root, the service's sources stay private.
      expect(await fs.readdir(join(output, 'static'))).toEqual(['index.html']);
    } finally {
      vi.unstubAllEnvs();
      await fs.remove(cwd);
    }
  });

  it.each([
    {
      schedules: {
        jobs: { root: '.', entrypoint: 'tasks', runtime: 'python' },
      },
      message:
        'Can\'t build schedule "jobs": module "tasks" isn\'t in the project files. Expected "tasks/__init__.py" or "tasks.py".',
    },
    {
      functions: { 'jobs/tasks.py': { maxDuration: 5 } },
      schedules: {
        jobs: { root: 'jobs', entrypoint: 'tasks', runtime: 'python' },
      },
      message:
        'Can\'t build schedule "jobs": `functions["jobs/tasks.py"]` names its module',
    },
  ])('rejects a Python schedule before building: $message', async ({
    message,
    ...vercelJson
  }) => {
    vi.stubEnv('VERCEL_EXPERIMENTAL_PYTHON_SCHEDULES', '1');
    const cwd = await setupPythonScheduleFixture();
    await fs.writeJSON(join(cwd, 'vercel.json'), vercelJson);
    const fakeBuild: BuilderV2['build'] = async () => {
      throw new Error('Expected the build to fail before any builder runs');
    };
    try {
      expect(await buildWithFakeBuilders(cwd, fakeBuild)).toBe(1);
      await expect(client.stderr).toOutput(message);
    } finally {
      vi.unstubAllEnvs();
      await fs.remove(cwd);
    }
  });

  it('should not include schedules property in build output when not configured', async () => {
    const cwd = fixture('with-cron');
    const output = join(cwd, '.vercel', 'output');
    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toBe(0);

    const config = await fs.readJSON(join(output, 'config.json'));
    expect(config).not.toHaveProperty('schedules');
  });

  it('should fail the build when schedules are malformed', async () => {
    const cwd = fixture('with-schedules');
    client.cwd = cwd;
    const vercelJsonPath = join(cwd, 'vercel.json');
    const original = await fs.readJSON(vercelJsonPath);
    try {
      await fs.writeJSON(vercelJsonPath, {
        schedules: { 'missing-required-fields': {} },
      });
      const exitCode = await build(client);
      expect(exitCode).toBe(1);
      await expect(client.stderr).toOutput('Invalid vercel.json');
    } finally {
      await fs.writeJSON(vercelJsonPath, original, { spaces: 2 });
    }
  });

  it.each([
    16,
    1.5,
    '5m',
  ])('should fail the build for invalid schedule jitter %j', async jitter => {
    const cwd = fixture('with-schedules');
    client.cwd = cwd;
    const vercelJsonPath = join(cwd, 'vercel.json');
    const original = await fs.readJSON(vercelJsonPath);
    try {
      await fs.writeJSON(vercelJsonPath, {
        schedules: {
          'invalid-jitter': {
            schedule: '0 * * * *',
            jitter,
            topic: 'hourly-jobs',
          },
        },
      });
      const exitCode = await build(client);
      expect(exitCode).toBe(1);
      await expect(client.stderr).toOutput('Invalid vercel.json');
    } finally {
      await fs.writeJSON(vercelJsonPath, original, { spaces: 2 });
    }
  });

  it.each([
    { withServices: false },
    { withServices: true },
  ])('builds command schedules as private services alongside the application (services=$withServices)', async ({
    withServices,
  }) => {
    const { build: containerBuild } = await import(
      '../../../../packages/container/src'
    );
    const cwd = await getWriteableDirectory();
    await fs.outputJSON(join(cwd, '.vercel/project.json'), {
      orgId: '.',
      projectId: '.',
      // The app publishes `public` so the root-level schedule's sources stay
      // private.
      settings: {
        framework: null,
        installCommand: '',
        outputDirectory: 'public',
      },
    });
    await fs.outputFile(join(cwd, 'Dockerfile'), 'FROM scratch');
    await fs.outputFile(join(cwd, 'jobs/Dockerfile'), 'FROM scratch');
    await fs.outputFile(join(cwd, 'public/index.html'), 'application');
    await fs.outputFile(join(cwd, 'web.js'), 'console.log("web")');
    if (!withServices) await fs.outputFile(join(cwd, 'api/task.js'), '');
    const hourlyBindings = withServices
      ? [{ type: 'service', service: 'web', format: 'url', env: 'WEB_URL' }]
      : undefined;
    const authored = {
      ...(withServices
        ? {
            services: {
              web: { root: '.', runtime: 'node', entrypoint: 'web.js' },
            },
            rewrites: [{ source: '/(.*)', destination: { service: 'web' } }],
          }
        : {
            // Matches the app's function and both Dockerfiles, but configures
            // only the app's function.
            functions: {
              '**/*': { maxDuration: 5, experimentalTriggers: [] },
            },
          }),
      schedules: {
        nightly: {
          schedule: '0 0 * * *',
          root: '.',
          entrypoint: 'Dockerfile',
          run: ['/job', 'nightly'],
        },
        hourly: {
          schedule: '0 * * * *',
          root: 'jobs',
          entrypoint: 'Dockerfile',
          run: ['/job', 'hourly'],
          ...(hourlyBindings && { bindings: hourlyBindings }),
        },
        webhook: { schedule: '0 1 * * *', path: '/api/task' },
      },
    };
    await fs.writeJSON(join(cwd, 'vercel.json'), authored);
    const appBuilds: string[] = [];
    const fakeBuild: BuilderV2['build'] = async options => {
      if (options.config.schedulesCommand) {
        return containerBuild({
          ...options,
          meta: { ...options.meta, isDev: true },
        });
      }
      appBuilds.push(options.entrypoint);
      return {
        output: { 'index.html': new FileBlob({ data: 'application' }) },
      };
    };
    expect(await buildWithFakeBuilders(cwd, fakeBuild)).toBe(0);
    expect(appBuilds).toEqual(withServices ? ['web.js'] : ['api/task.js']);
    const output = join(cwd, '.vercel/output');
    const config = await fs.readJSON(join(output, 'config.json'));
    const serviceNames: string[] = [];
    for (const name of ['nightly', 'hourly'] as const) {
      const target = config.schedules[name];
      expect(target).toEqual({
        schedule: authored.schedules[name].schedule,
        function: name,
        service: name,
      });
      serviceNames.push(target.service);
      const bindings = name === 'hourly' ? hourlyBindings : undefined;
      expect(config.experimentalServicesV2[target.service]).toEqual({
        root: authored.schedules[name].root,
        runtime: 'container',
        entrypoint: 'Dockerfile',
        ...(bindings && { bindings }),
      });
      expect(
        config.services.find(
          (service: { name: string }) => service.name === target.service
        )?.bindings
      ).toEqual(bindings);
      const serviceConfig = await fs.readJSON(
        join(output, 'services', target.service, 'config.json')
      );
      expect(serviceConfig.routes ?? []).toEqual([]);
      const functionConfig = await fs.readJSON(
        join(
          output,
          'services',
          target.service,
          `functions/${name}.func/.vc-config.json`
        )
      );
      expect(functionConfig).toMatchObject({
        runtime: 'container',
        environment: {
          VERCEL_SCHEDULE_RUN_COMMAND: JSON.stringify(
            authored.schedules[name].run
          ),
        },
        triggers: [{ type: 'schedule/v1beta' }],
      });
      expect(functionConfig).not.toHaveProperty('experimentalTriggers');
      expect(functionConfig).not.toHaveProperty('maxDuration');
    }
    expect(config.schedules.webhook).toEqual(authored.schedules.webhook);
    expect(
      config.routes?.some((route: { destination?: { service?: string } }) =>
        serviceNames.includes(route.destination?.service ?? '')
      ) ?? false
    ).toBe(false);
    expect(await fs.pathExists(join(output, 'functions/container.func'))).toBe(
      false
    );
    if (!withServices)
      expect(await fs.readFile(join(output, 'static/index.html'), 'utf8')).toBe(
        'application'
      );
    expect(JSON.stringify(config)).not.toContain('schedulesCommand');

    // A new build replaces the declared schedule set and its generated output.
    await fs.writeJSON(join(cwd, 'vercel.json'), {
      ...authored,
      functions: undefined,
      schedules: { webhook: authored.schedules.webhook },
    });
    delete process.env.__VERCEL_BUILD_RUNNING;
    expect(await buildWithFakeBuilders(cwd, fakeBuild)).toBe(0);
    const updated = await fs.readJSON(join(output, 'config.json'));
    expect(updated.schedules).toEqual({
      webhook: authored.schedules.webhook,
    });
    for (const name of serviceNames) {
      expect(updated.experimentalServicesV2 ?? {}).not.toHaveProperty(name);
      expect(await fs.pathExists(join(output, 'services', name))).toBe(false);
    }
  });

  /** A project with a static app and a command schedule rooted at `root`. */
  async function setupCommandScheduleFixture(root: string): Promise<string> {
    const cwd = await getWriteableDirectory();
    await fs.outputJSON(join(cwd, '.vercel/project.json'), {
      orgId: '.',
      projectId: '.',
      settings: { framework: null, installCommand: '' },
    });
    await fs.outputFile(join(cwd, root, 'Dockerfile'), 'FROM scratch');
    await fs.outputFile(join(cwd, root, 'task.py'), 'private');
    await fs.outputFile(join(cwd, 'index.html'), 'application');
    await fs.writeJSON(join(cwd, 'vercel.json'), {
      schedules: {
        hourly: {
          schedule: '0 * * * *',
          root,
          entrypoint: 'Dockerfile',
          run: ['/job', 'hourly'],
        },
      },
    });
    return cwd;
  }

  /** Builds command schedule services as dev images, which aren't pushed. */
  const fakeCommandScheduleBuild: BuilderV2['build'] = async options => {
    const { build: containerBuild } = await import(
      '../../../../packages/container/src'
    );
    return containerBuild({
      ...options,
      meta: { ...options.meta, isDev: true },
    });
  };

  it("keeps command schedule sources out of the app's static files", async () => {
    const cwd = await setupCommandScheduleFixture('jobs');
    try {
      expect(await buildWithFakeBuilders(cwd, fakeCommandScheduleBuild)).toBe(
        0
      );
      const output = join(cwd, '.vercel/output');
      expect(await fs.readdir(join(output, 'static'))).toEqual(['index.html']);
    } finally {
      await fs.remove(cwd);
    }
  });

  it.each([
    {
      configured: {},
      buildpack: {},
      node: { installCommand: 'pnpm install', buildCommand: 'turbo run build' },
    },
    {
      configured: {
        installCommand: 'pnpm install',
        buildCommand: 'turbo run build',
      },
      buildpack: {
        installCommand: 'pnpm install',
        buildCommand: 'turbo run build',
      },
      node: { installCommand: 'pnpm install', buildCommand: 'turbo run build' },
    },
    {
      configured: { installCommand: 'go mod download' },
      buildpack: { installCommand: 'go mod download' },
      node: {
        installCommand: 'go mod download',
        buildCommand: 'turbo run build',
      },
    },
  ])('gives a buildpack build only the configured commands $configured, never the monorepo defaults', async ({
    configured,
    buildpack,
    node,
  }) => {
    vi.stubEnv('VERCEL_BUILD_MONOREPO_SUPPORT', '1');
    vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_GO', '1');
    const cwd = await getWriteableDirectory();
    try {
      await fs.outputJSON(join(cwd, '.vercel/project.json'), {
        orgId: '.',
        projectId: '.',
        settings: {
          framework: 'go',
          rootDirectory: 'apps/api',
          ...configured,
        },
      });
      await fs.writeJSON(join(cwd, 'turbo.json'), { tasks: { build: {} } });
      await fs.writeJSON(join(cwd, 'package.json'), {
        devDependencies: { turbo: '2.0.0' },
      });
      await fs.outputFile(
        join(cwd, 'pnpm-lock.yaml'),
        "lockfileVersion: '9.0'\n"
      );
      await fs.outputFile(
        join(cwd, 'apps/api/go.mod'),
        'module example.com/api\n'
      );
      await fs.outputFile(join(cwd, 'apps/api/main.go'), 'package main\n');
      await fs.outputFile(
        join(cwd, 'apps/api/api/hello.js'),
        'module.exports = () => {};\n'
      );
      const commands: Record<string, unknown> = {};
      expect(
        await buildWithFakeBuilders(cwd, async options => {
          commands[options.config.buildpack ? 'buildpack' : 'node'] = {
            installCommand: options.config.installCommand,
            buildCommand: options.config.buildCommand,
          };
          return { output: {} };
        })
      ).toBe(0);
      expect(commands).toEqual({ buildpack, node });
    } finally {
      vi.unstubAllEnvs();
      await fs.remove(cwd);
    }
  });

  it.each([
    { configured: {}, buildpack: undefined },
    {
      configured: { buildCommand: 'turbo run build' },
      buildpack: 'turbo run build',
    },
  ])('gives a buildpack service only its configured build command $configured, never the monorepo default', async ({
    configured,
    buildpack,
  }) => {
    vi.stubEnv('VERCEL_BUILD_MONOREPO_SUPPORT', '1');
    vi.stubEnv('VERCEL_EXPERIMENTAL_BUILDPACK_GO', '1');
    const cwd = await getWriteableDirectory();
    try {
      await fs.outputJSON(join(cwd, '.vercel/project.json'), {
        orgId: '.',
        projectId: '.',
        settings: { framework: 'services' },
      });
      await fs.writeJSON(join(cwd, 'turbo.json'), { tasks: { build: {} } });
      await fs.writeJSON(join(cwd, 'package.json'), {
        devDependencies: { turbo: '2.0.0' },
      });
      // The Go service doesn't name its runtime, so it's only detected after
      // the monorepo defaults were assigned.
      await fs.outputFile(join(cwd, 'api/go.mod'), 'module example.com/api\n');
      await fs.outputFile(join(cwd, 'api/main.go'), 'package main\n');
      await fs.outputJSON(join(cwd, 'web/package.json'), { name: 'web' });
      await fs.outputFile(
        join(cwd, 'web/server.js'),
        'module.exports = () => {};\n'
      );
      await fs.writeJSON(join(cwd, 'vercel.json'), {
        services: {
          api: { root: 'api', ...configured },
          web: { root: 'web', runtime: 'node', entrypoint: 'server.js' },
        },
        rewrites: [
          { source: '/api/(.*)', destination: { service: 'api' } },
          { source: '/(.*)', destination: { service: 'web' } },
        ],
      });
      const commands: Record<string, unknown> = {};
      expect(
        await buildWithFakeBuilders(cwd, async options => {
          commands[options.config.buildpack ? 'buildpack' : 'node'] =
            options.config.buildCommand;
          return {
            output: { 'index.html': new FileBlob({ data: 'service' }) },
          };
        })
      ).toBe(0);
      expect(commands).toEqual({ buildpack, node: 'turbo run build' });
    } finally {
      vi.unstubAllEnvs();
      await fs.remove(cwd);
    }
  });

  it('builds a command schedule rooted above the project', async () => {
    const cwd = await getWriteableDirectory();
    try {
      await fs.outputJSON(join(cwd, '.vercel/project.json'), {
        orgId: '.',
        projectId: '.',
        settings: {
          framework: null,
          installCommand: '',
          rootDirectory: 'apps/web',
        },
      });
      await fs.outputFile(join(cwd, 'jobs/Dockerfile'), 'FROM scratch');
      await fs.outputFile(join(cwd, 'apps/web/index.html'), 'application');
      await fs.writeJSON(join(cwd, 'apps/web/vercel.json'), {
        schedules: {
          hourly: {
            schedule: '0 * * * *',
            root: '../../jobs',
            entrypoint: 'Dockerfile',
            run: ['/job', 'hourly'],
          },
        },
      });
      expect(await buildWithFakeBuilders(cwd, fakeCommandScheduleBuild)).toBe(
        0
      );
      const output = join(cwd, '.vercel/output');
      const config = await fs.readJSON(join(output, 'config.json'));
      expect(config.experimentalServicesV2.hourly).toEqual({
        root: '../../jobs',
        runtime: 'container',
        entrypoint: 'Dockerfile',
      });
      expect(
        await fs.readJSON(
          join(output, 'services/hourly/functions/hourly.func/.vc-config.json')
        )
      ).toMatchObject({
        runtime: 'container',
        environment: {
          VERCEL_SCHEDULE_RUN_COMMAND: JSON.stringify(['/job', 'hourly']),
        },
      });
    } finally {
      await fs.remove(cwd);
    }
  });

  it('deploys only the command schedule when it is rooted at the project root', async () => {
    const cwd = await setupCommandScheduleFixture('.');
    try {
      expect(await buildWithFakeBuilders(cwd, fakeCommandScheduleBuild)).toBe(
        0
      );
      await expect(client.stderr).toOutput(
        'Not publishing static files: "." is the root of schedule "hourly".'
      );
      const output = join(cwd, '.vercel/output');
      expect(await fs.pathExists(join(output, 'static'))).toBe(false);
      expect(
        await fs.pathExists(
          join(output, 'services/hourly/functions/hourly.func')
        )
      ).toBe(true);
    } finally {
      await fs.remove(cwd);
    }
  });

  it.each([
    {
      outputDirectory: 'dist',
      message:
        'Can\'t publish static files: outputDirectory "dist" is missing or empty, and "." is the root of schedule "hourly".',
    },
    {
      outputDirectory: '.',
      message:
        'The app publishes "." as static files, but that is the root directory of service "hourly".',
    },
  ])('rejects outputDirectory $outputDirectory next to a command schedule at the project root', async ({
    outputDirectory,
    message,
  }) => {
    const cwd = await setupCommandScheduleFixture('.');
    await fs.outputJSON(join(cwd, '.vercel/project.json'), {
      orgId: '.',
      projectId: '.',
      settings: { framework: null, installCommand: '', outputDirectory },
    });
    try {
      expect(await buildWithFakeBuilders(cwd, fakeCommandScheduleBuild)).toBe(
        1
      );
      await expect(client.stderr).toOutput(message);
    } finally {
      await fs.remove(cwd);
    }
  });

  it.each([
    {
      key: 'jobs/Dockerfile',
      message:
        'Can\'t build schedule "hourly": `functions["jobs/Dockerfile"]` names its Dockerfile',
    },
    {
      key: 'jobs/*',
      message: 'The pattern "jobs/*" defined in `functions` doesn\'t match any',
    },
  ])('rejects top-level `functions` key $key that only configures a command schedule', async ({
    key,
    message,
  }) => {
    const cwd = await getWriteableDirectory();
    await fs.outputJSON(join(cwd, '.vercel/project.json'), {
      orgId: '.',
      projectId: '.',
      settings: { framework: null, installCommand: '' },
    });
    await fs.outputFile(join(cwd, 'jobs/Dockerfile'), 'FROM scratch');
    await fs.outputFile(join(cwd, 'index.html'), 'application');
    await fs.writeJSON(join(cwd, 'vercel.json'), {
      functions: { [key]: { maxDuration: 5 } },
      schedules: {
        hourly: {
          schedule: '0 * * * *',
          root: 'jobs',
          entrypoint: 'Dockerfile',
          run: ['/job', 'hourly'],
        },
      },
    });
    const fakeBuild: BuilderV2['build'] = async () => {
      throw new Error('Expected the build to fail before any builder runs');
    };
    expect(await buildWithFakeBuilders(cwd, fakeBuild)).toBe(1);
    await expect(client.stderr).toOutput(message);
  });

  it('should not duplicate routes for a service built through the Build Output API', async () => {
    const serviceRoutes = [
      {
        src: '^/(?<path>.+?)(?:/)?$',
        dest: '/$path.segments/$segmentPath.segment.rsc',
        has: [
          {
            type: 'header',
            key: 'next-router-segment-prefetch',
            value: '/(?<segmentPath>.+)',
          },
        ],
        continue: true,
      },
      { handle: 'miss' },
      {
        src: '^/(?<path>.+)(?<rscSuffix>\\.segments/.+\\.segment\\.rsc)(?:/)?$',
        dest: '/$path.rsc',
        check: true,
      },
    ];
    const cwd = await getWriteableDirectory();
    await fs.ensureDir(join(cwd, '.vercel'));
    await fs.writeJSON(join(cwd, '.vercel', 'project.json'), {
      orgId: '.',
      projectId: '.',
      settings: {
        framework: null,
        installCommand: '',
      },
    });
    await fs.writeJSON(join(cwd, 'vercel.json'), {
      services: {
        web: {
          root: 'web',
          framework: 'vite',
          buildCommand: 'node make-output.mjs',
        },
      },
      rewrites: [{ source: '/(.*)', destination: { service: 'web' } }],
    });
    await fs.ensureDir(join(cwd, 'web'));
    await fs.writeJSON(join(cwd, 'web', 'package.json'), { name: 'web' });
    await fs.writeFile(
      join(cwd, 'web', 'make-output.mjs'),
      [
        `import fs from 'node:fs';`,
        `import path from 'node:path';`,
        `import { fileURLToPath } from 'node:url';`,
        `const dir = path.dirname(fileURLToPath(import.meta.url));`,
        `const out = path.join(dir, '.vercel', 'output');`,
        `fs.mkdirSync(path.join(out, 'static'), { recursive: true });`,
        `fs.writeFileSync(path.join(out, 'static', 'index.html'), 'hello');`,
        `fs.writeFileSync(path.join(out, 'config.json'), JSON.stringify({`,
        `  version: 3,`,
        `  routes: ${JSON.stringify(serviceRoutes)},`,
        `  services: { nested: { root: 'nested' } },`,
        `}));`,
      ].join('\n')
    );

    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toBe(0);

    const output = join(cwd, '.vercel', 'output');

    // Every route from the service's Build Output config appears exactly once.
    const webConfig = await fs.readJSON(
      join(output, 'services', 'web', 'config.json')
    );
    expect(webConfig.routes).toEqual(serviceRoutes);

    // The service's routes must not leak into the root route table.
    const rootConfig = await fs.readJSON(join(output, 'config.json'));
    expect(rootConfig.routes).not.toContainEqual(serviceRoutes[0]);
    expect(rootConfig.routes).toContainEqual(
      expect.objectContaining({
        destination: { type: 'service', service: 'web' },
      })
    );
  });

  it('should include legacy cron service type in build output crons', async () => {
    const cwd = fixture('with-services-cron');
    const output = join(cwd, '.vercel', 'output');
    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toBe(0);

    const config = await fs.readJSON(join(output, 'config.json'));
    expect(config.crons).toEqual([
      {
        path: '/_svc/cleanup/crons/index/cron',
        schedule: '0 0 * * *',
      },
    ]);
    expect(config.routes).toContainEqual({
      src: '^/_svc/cleanup/crons/.*$',
      dest: '/_svc/cleanup/index',
      check: true,
    });
  });

  it('should build multiple JS cron services from nested entrypoints', async () => {
    // Two cron services in one fixture, each with its own nested
    // entrypoint under `jobs/`. Verifies the cron URL path includes
    // the nested directories, that each service builds its own lambda
    // mounted at `_svc/{name}/index`, and that each lambda's
    // dispatcher shim ends up alongside the bundled handler.
    const cwd = fixture('with-services-cron-nested');
    const output = join(cwd, '.vercel', 'output');
    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toBe(0);

    const config = await fs.readJSON(join(output, 'config.json'));
    expect(config.crons).toEqual(
      expect.arrayContaining([
        {
          path: '/_svc/cleanup/crons/jobs/cleanup/cron',
          schedule: '0 0 * * *',
        },
        {
          path: '/_svc/report/crons/jobs/report/cron',
          schedule: '0 6 * * *',
        },
      ])
    );

    const cleanupConfig = await fs.readJSON(
      join(output, 'functions/_svc/cleanup/index.func/.vc-config.json')
    );
    expect(cleanupConfig.handler).toContain('__vc_cron_dispatch');

    const reportConfig = await fs.readJSON(
      join(output, 'functions/_svc/report/index.func/.vc-config.json')
    );
    expect(reportConfig.handler).toContain('__vc_cron_dispatch');
  });

  it('should build a JS cron service through the cron dispatcher', async () => {
    const cwd = fixture('with-services-cron-handler');
    const output = join(cwd, '.vercel', 'output');
    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toBe(0);

    // Same build-output as the legacy fixture
    const config = await fs.readJSON(join(output, 'config.json'));
    expect(config.crons).toEqual([
      {
        path: '/_svc/cleanup/crons/index/cron',
        schedule: '0 0 * * *',
      },
    ]);
    expect(config.routes).toContainEqual({
      src: '^/_svc/cleanup/crons/.*$',
      dest: '/_svc/cleanup/index',
      check: true,
    });

    // The lambda's handler points at the cron dispatcher shim, not the
    // user file directly.
    const funcDir = join(output, 'functions/_svc/cleanup/index.func');
    const vcConfig = await fs.readJSON(join(funcDir, '.vc-config.json'));
    expect(vcConfig.handler).toContain('__vc_cron_dispatch');

    // The dispatcher shim file lives in the bundle and embeds the
    // route table inline.
    const shimFiles = (await fs.readdir(funcDir)).filter(name =>
      name.includes('__vc_cron_dispatch')
    );
    expect(shimFiles).toHaveLength(1);
    const shimSource = await fs.readFile(join(funcDir, shimFiles[0]), 'utf-8');
    expect(shimSource).toContain(
      `JSON.parse('{"/_svc/cleanup/crons/index/cron":"default"}')`
    );
  });

  it('should include job service schedules and queue triggers in build output', async () => {
    const cwd = fixture('with-services-job');
    const output = join(cwd, '.vercel', 'output');
    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toBe(0);

    const config = await fs.readJSON(join(output, 'config.json'));
    expect(config.crons).toEqual([
      {
        path: '/_svc/cleanup/crons/index/cron',
        schedule: '0 0 * * *',
      },
    ]);

    const vcConfig = await fs.readJSON(
      join(output, 'functions/_svc/processor/index.func/.vc-config.json')
    );
    expect(vcConfig).not.toHaveProperty('experimentalTriggers');
    expect(vcConfig.triggers).toEqual([
      {
        type: 'queue/v2beta',
        topic: 'orders',
        consumer: '_S__svc_Sprocessor_Sindex',
        retryAfterSeconds: 10,
        initialDelaySeconds: 5,
      },
    ]);
  });

  it('should append services SPA fallback after builder output routes', async () => {
    const cwd = await createTempServicesProject({
      experimentalServices: {
        api: {
          framework: 'nitro',
          entrypoint: '.',
          routePrefix: '/',
        },
      },
      files: {
        'package.json': JSON.stringify({
          scripts: {
            build: 'node build.mjs',
          },
        }),
        'build.mjs': `
          import { mkdirSync, writeFileSync } from 'node:fs';
          import { join } from 'node:path';

          const outputDir = join(process.cwd(), '.vercel', 'output');
          mkdirSync(outputDir, { recursive: true });
          writeFileSync(
            join(outputDir, 'config.json'),
            JSON.stringify({
              version: 3,
              routes: [
                { handle: 'filesystem' },
                { src: '/(.*)', dest: '/__server' },
              ],
            })
          );
        `,
      },
    });
    const output = join(cwd, '.vercel/output');

    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toBe(0);

    const config = await fs.readJSON(join(output, 'config.json'));
    const serverRouteIndex = config.routes.findIndex(
      (route: { dest?: string }) => route.dest === '/__server'
    );
    const fallbackRouteIndex = config.routes.findIndex(
      (route: { dest?: string }) => route.dest === '/index.html'
    );

    expect(serverRouteIndex).toBeGreaterThan(-1);
    expect(fallbackRouteIndex).toBeGreaterThan(-1);
    expect(serverRouteIndex).toBeLessThan(fallbackRouteIndex);
  });

  it('should fail build when schedule-triggered job uses a dynamic schedule without builder crons', async () => {
    const cwd = await createTempServicesProject({
      experimentalServices: {
        cleanup: {
          type: 'job',
          trigger: 'schedule',
          entrypoint: 'index.js',
          schedule: '<dynamic>',
        },
      },
      files: {
        'index.js': `const { createServer } = require('node:http');

createServer((_req, res) => {
  res.statusCode = 200;
  res.end('ok');
}).listen(3000);
`,
      },
    });
    const output = join(cwd, '.vercel', 'output');

    try {
      client.cwd = cwd;
      const exitCode = await build(client);
      expect(exitCode).toBe(1);

      const builds = await fs.readJSON(join(output, 'builds.json'));
      expect(builds.error.message).toContain(
        'Dynamic cron schedules ("<dynamic>") are not yet supported for JavaScript/TypeScript services'
      );
    } finally {
      // Tolerate EBUSY on Windows when the builder still holds file handles.
      await fs.remove(cwd).catch(() => {});
    }
  });

  it('should fail build when schedule-triggered job is not runtime-backed', async () => {
    const cwd = await createTempServicesProject({
      experimentalServices: {
        cleanup: {
          type: 'job',
          trigger: 'schedule',
          builder: '@vercel/static',
          entrypoint: 'main.html',
          schedule: '0 0 * * *',
        },
      },
      files: {
        'main.html':
          '<!doctype html><html><body>scheduled static job</body></html>',
      },
    });
    const output = join(cwd, '.vercel', 'output');

    try {
      client.cwd = cwd;
      const exitCode = await build(client);
      expect(exitCode).toBe(1);

      const builds = await fs.readJSON(join(output, 'builds.json'));
      expect(builds.error).toMatchObject({
        code: 'CRON_SERVICE_NO_CRONS',
      });
      expect(builds.error.message).toContain(
        'The builder "@vercel/static" may not support scheduled services.'
      );
    } finally {
      // Tolerate EBUSY on Windows when the builder still holds file handles.
      await fs.remove(cwd).catch(() => {});
    }
  });

  it('should fail build when CRON_SECRET contains invalid HTTP header characters', async () => {
    const cwd = fixture('with-cron');
    const output = join(cwd, '.vercel', 'output');
    client.cwd = cwd;

    // Set an invalid CRON_SECRET with a control character (newline)
    process.env.CRON_SECRET = 'my\nsecret';

    try {
      const exitCode = await build(client);
      expect(exitCode).toBe(1);

      const builds = await fs.readJSON(join(output, 'builds.json'));
      expect(builds.error).toMatchObject({
        code: 'INVALID_CRON_SECRET',
      });
      expect(builds.error.message).toContain('control character');
    } finally {
      delete process.env.CRON_SECRET;
    }
  });

  it('should fail build when CRON_SECRET contains non-ASCII characters', async () => {
    const cwd = fixture('with-cron');
    const output = join(cwd, '.vercel', 'output');
    client.cwd = cwd;

    // Set an invalid CRON_SECRET with a non-ASCII character
    process.env.CRON_SECRET = 'mysecret🔐';

    try {
      const exitCode = await build(client);
      expect(exitCode).toBe(1);

      const builds = await fs.readJSON(join(output, 'builds.json'));
      expect(builds.error).toMatchObject({
        code: 'INVALID_CRON_SECRET',
      });
      expect(builds.error.message).toContain('non-ASCII character');
    } finally {
      delete process.env.CRON_SECRET;
    }
  });

  it('should fail build when CRON_SECRET has leading/trailing whitespace', async () => {
    const cwd = fixture('with-cron');
    const output = join(cwd, '.vercel', 'output');
    client.cwd = cwd;

    // Set an invalid CRON_SECRET with trailing space
    process.env.CRON_SECRET = 'mysecret ';

    try {
      const exitCode = await build(client);
      expect(exitCode).toBe(1);

      const builds = await fs.readJSON(join(output, 'builds.json'));
      expect(builds.error).toMatchObject({
        code: 'INVALID_CRON_SECRET',
      });
      expect(builds.error.message).toContain('leading or trailing whitespace');
    } finally {
      delete process.env.CRON_SECRET;
    }
  });

  it('should build successfully when CRON_SECRET contains valid characters', async () => {
    const cwd = fixture('with-cron');
    const output = join(cwd, '.vercel', 'output');
    client.cwd = cwd;

    // Set a valid CRON_SECRET with alphanumeric and special chars
    process.env.CRON_SECRET = 'Bearer my-secret_token.123!@#$%^&*()';

    try {
      const exitCode = await build(client);
      expect(exitCode).toBe(0);

      const config = await fs.readJSON(join(output, 'config.json'));
      expect(config).toHaveProperty('crons');
    } finally {
      delete process.env.CRON_SECRET;
    }
  });

  it('should merge crons property from build output with vercel.json crons property', async () => {
    const cwd = fixture('with-cron-merge');
    const output = join(cwd, '.vercel', 'output');
    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toBe(0);

    const config = await fs.readJSON(join(output, 'config.json'));
    expect(config).toHaveProperty('crons', [
      {
        path: '/api/cron-job',
        schedule: '0 0 * * *',
      },
      {
        path: '/api/cron-job-build-output',
        schedule: '0 0 * * *',
      },
    ]);
  });

  it('should merge schedules property from build output with vercel.json schedules property', async () => {
    const cwd = fixture('with-schedules-merge');
    const output = join(cwd, '.vercel', 'output');
    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toBe(0);

    const config = await fs.readJSON(join(output, 'config.json'));
    expect(config).toHaveProperty('schedules', {
      'hourly-jobs': {
        schedule: '0 * * * *',
        topic: 'hourly-jobs',
      },
      'db.cleanup': {
        schedule: '0 3 * * *',
        function: '_vercel/tasks',
      },
      report: {
        schedule: '0 0 * * *',
        path: '/api/report',
      },
    });
  });

  it('should reject schedule names defined by both vercel.json and build output', async () => {
    const cwd = fixture('with-schedules-merge');
    const vercelJsonPath = join(cwd, 'vercel.json');
    const original = await fs.readJSON(vercelJsonPath);
    client.cwd = cwd;

    try {
      await fs.writeJSON(vercelJsonPath, {
        schedules: {
          'db.cleanup': { schedule: '0 1 * * *', topic: 'cleanup' },
        },
      });

      expect(await build(client)).toBe(1);
      await expect(client.stderr).toOutput(
        'Schedule "db.cleanup" is defined by both vercel.json and the build output of "@vercel/static-build"'
      );
    } finally {
      await fs.writeJSON(vercelJsonPath, original, { spaces: 2 });
    }
  });

  it('should reject a name inside a schedule in build output', async () => {
    const cwd = fixture('with-schedules-merge');
    const buildOutputConfigPath = join(cwd, 'output', 'config.json');
    const original = await fs.readJSON(buildOutputConfigPath);
    client.cwd = cwd;

    try {
      await fs.writeJSON(buildOutputConfigPath, {
        version: 3,
        schedules: {
          report: {
            name: 'report',
            schedule: '0 0 * * *',
            path: '/api/report',
          },
        },
      });

      expect(await build(client)).toBe(1);
      await expect(client.stderr).toOutput(
        'cannot set `name` on "report". The schedule\'s key is its name.'
      );
    } finally {
      await fs.writeJSON(buildOutputConfigPath, original, { spaces: 2 });
    }
  });

  it('should reject schedules listed as an array in build output', async () => {
    const cwd = fixture('with-schedules-merge');
    const buildOutputConfigPath = join(cwd, 'output', 'config.json');
    const original = await fs.readJSON(buildOutputConfigPath);
    client.cwd = cwd;

    try {
      await fs.writeJSON(buildOutputConfigPath, {
        version: 3,
        schedules: [
          { name: 'report', schedule: '0 0 * * *', path: '/api/report' },
        ],
      });

      expect(await build(client)).toBe(1);
      await expect(client.stderr).toOutput(
        'Schedules in the build output of "@vercel/static-build" for "package.json" must be an object keyed by schedule name.'
      );
    } finally {
      await fs.writeJSON(buildOutputConfigPath, original, { spaces: 2 });
    }
  });

  it('should reject entrypoint schedules in build output', async () => {
    const cwd = fixture('with-schedules-merge');
    const buildOutputConfigPath = join(cwd, 'output', 'config.json');
    const original = await fs.readJSON(buildOutputConfigPath);
    client.cwd = cwd;

    try {
      await fs.writeJSON(buildOutputConfigPath, {
        version: 3,
        schedules: {
          nightly: {
            schedule: '0 0 * * *',
            entrypoint: 'api/nightly.js',
          },
        },
      });

      expect(await build(client)).toBe(1);
      await expect(client.stderr).toOutput(
        'cannot use `entrypoint`. Build Output schedules must target a `function`, `path`, or `topic`.'
      );
    } finally {
      await fs.writeJSON(buildOutputConfigPath, original, { spaces: 2 });
    }
  });

  async function serviceScheduleFixture(schedules: Record<string, unknown>) {
    const cwd = await getWriteableDirectory();
    await fs.ensureDir(join(cwd, '.vercel'));
    await fs.writeJSON(join(cwd, '.vercel', 'project.json'), {
      orgId: '.',
      projectId: '.',
      settings: {
        framework: null,
        installCommand: '',
      },
    });
    await fs.writeJSON(join(cwd, 'vercel.json'), {
      services: {
        web: {
          root: 'web',
          framework: 'vite',
          buildCommand: 'node make-output.mjs',
        },
      },
      rewrites: [{ source: '/(.*)', destination: { service: 'web' } }],
    });
    await fs.ensureDir(join(cwd, 'web'));
    await fs.writeJSON(join(cwd, 'web', 'package.json'), { name: 'web' });
    await fs.writeFile(
      join(cwd, 'web', 'make-output.mjs'),
      [
        `import fs from 'node:fs';`,
        `import path from 'node:path';`,
        `import { fileURLToPath } from 'node:url';`,
        `const dir = path.dirname(fileURLToPath(import.meta.url));`,
        `const out = path.join(dir, '.vercel', 'output');`,
        `fs.mkdirSync(path.join(out, 'static'), { recursive: true });`,
        `fs.writeFileSync(path.join(out, 'static', 'index.html'), 'hello');`,
        `fs.writeFileSync(path.join(out, 'config.json'), JSON.stringify({`,
        `  version: 3,`,
        `  schedules: ${JSON.stringify(schedules)},`,
        `}));`,
      ].join('\n')
    );
    return cwd;
  }

  it('should attribute nested service schedules to their service', async () => {
    const cwd = await serviceScheduleFixture({
      'db.cleanup': { schedule: '0 3 * * *', function: '_vercel/tasks' },
    });

    client.cwd = cwd;
    expect(await build(client)).toBe(0);
    const config = await fs.readJSON(
      join(cwd, '.vercel', 'output', 'config.json')
    );
    expect(config.schedules).toEqual({
      'db.cleanup': {
        schedule: '0 3 * * *',
        function: '_vercel/tasks',
        service: 'web',
      },
    });
  });

  it('should reject non-function schedules in nested service build output', async () => {
    const cwd = await serviceScheduleFixture({
      report: { schedule: '0 0 * * *', path: '/api/report' },
    });

    client.cwd = cwd;
    expect(await build(client)).toBe(1);
    await expect(client.stderr).toOutput(
      'must target a `function`. "report" is in the build output of service "web", so it can only invoke that service\'s functions.'
    );
  });

  it('should reject a service set on nested service schedules', async () => {
    const cwd = await serviceScheduleFixture({
      'db.cleanup': {
        schedule: '0 3 * * *',
        function: '_vercel/tasks',
        service: 'api',
      },
    });

    client.cwd = cwd;
    expect(await build(client)).toBe(1);
    await expect(client.stderr).toOutput(
      'cannot set `service` on "db.cleanup". It is set to "web", the service that built it.'
    );
  });
});
