import { describe, it, expect, afterEach } from 'vitest';
import { validateConfig } from '../../../../src/util/validate-config';

describe('validateConfig', () => {
  it.each([
    { jitter: 1, valid: true },
    { jitter: 15, valid: true },
    { jitter: 0, valid: false },
    { jitter: 16, valid: false },
    { jitter: 1440, valid: false },
    { jitter: 1.5, valid: false },
    { jitter: '5m', valid: false },
    { jitter: '60s', valid: false },
    { jitter: '0.25h', valid: false },
    { jitter: '15', valid: false },
    { jitter: null, valid: false },
  ])('validates schedule jitter $jitter', ({ jitter, valid }) => {
    const error = validateConfig({
      schedules: {
        'hourly-jobs': {
          schedule: '0 * * * *',
          jitter,
          topic: 'hourly-jobs',
        },
      },
    } as unknown as Parameters<typeof validateConfig>[0]);
    expect(error === null).toBe(valid);
  });

  describe('schedules', () => {
    it('accepts schedules without changing the config', () => {
      const schedule = {
        schedule: '0 9 * * *',
        topic: 'reports',
        timezone: 'America/New_York',
        jitter: 5,
      };
      const config = { schedules: { 'daily-report': schedule } };
      const original = structuredClone(config);
      expect(validateConfig(config)).toBeNull();
      expect(config).toEqual(original);
      expect(config.schedules['daily-report']).toBe(schedule);
    });

    it('rejects a name inside a schedule', () => {
      expect(
        validateConfig({
          schedules: {
            cron: { name: 'cron', schedule: '0 9 * * *', path: '/api/cron' },
          },
        } as unknown as Parameters<typeof validateConfig>[0])
      ).not.toBeNull();
    });

    const topicSchedules = (count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, i) => [
          `job-${i}`,
          { schedule: '0 9 * * *', topic: 'jobs' },
        ])
      );

    it('accepts 500 schedules', () => {
      expect(validateConfig({ schedules: topicSchedules(500) })).toBeNull();
    });

    it('rejects more than 500 schedules', () => {
      expect(validateConfig({ schedules: topicSchedules(501) })).not.toBeNull();
    });

    it.each([
      'nightly',
      { nightly: 'nope' },
    ])('rejects malformed schedules %j', schedules => {
      expect(
        validateConfig({ schedules } as unknown as Parameters<
          typeof validateConfig
        >[0])
      ).not.toBeNull();
    });

    it.each([
      'GET',
      'POST',
    ] as const)('accepts requestMethod %s on path schedules', requestMethod => {
      expect(
        validateConfig({
          schedules: {
            cron: {
              schedule: '0 9 * * *',
              path: '/api/cron',
              requestMethod,
            },
          },
        })
      ).toBeNull();
    });

    it('accepts a service on function schedules', () => {
      expect(
        validateConfig({
          schedules: {
            job: {
              schedule: '0 9 * * *',
              function: 'index',
              service: 'worker',
            },
          },
        })
      ).toBeNull();
    });

    it.each([
      [{ schedule: '0 9 * * *' }],
      [
        {
          schedule: '0 9 * * *',
          path: '/api/cron',
          service: 'worker',
        },
      ],
      [
        {
          schedule: '0 9 * * *',
          topic: 'jobs',
          service: 'worker',
        },
      ],
      [
        {
          schedule: '0 9 * * *',
          entrypoint: 'jobs/nightly.ts',
          service: 'worker',
        },
      ],
      [
        {
          schedule: '0 9 * * *',
          function: 'index',
          service: 'Worker',
        },
      ],
      [
        {
          schedule: '0 9 * * *',
          path: '/api/cron',
          topic: 'jobs',
        },
      ],
      [{ topic: 'jobs' }],
      [
        {
          schedule: '0 9 * * *',
          topic: 'jobs',
          requestMethod: 'GET',
        },
      ],
      [
        {
          schedule: '0 9 * * *',
          path: '/api/cron',
          requestMethod: 'PUT',
        },
      ],
      [
        {
          expression: { cron: '0 9 * * *' },
          target: { topic: 'reports' },
        },
      ],
    ])('rejects %j', schedule => {
      expect(
        validateConfig({
          schedules: { job: schedule },
        } as unknown as Parameters<typeof validateConfig>[0])
      ).not.toBeNull();
    });

    it.each(['bad name', '-leading', ''])('rejects invalid name %j', name => {
      expect(
        validateConfig({
          schedules: { [name]: { schedule: '0 9 * * *', topic: 'reports' } },
        })
      ).not.toBeNull();
    });
  });

  it('rejects the array format', () => {
    expect(
      validateConfig({
        schedules: [
          { name: 'daily-report', schedule: '0 9 * * *', topic: 'reports' },
        ],
      } as unknown as Parameters<typeof validateConfig>[0])
    ).not.toBeNull();
  });

  describe('schedules timezone', () => {
    it.each([
      undefined,
      'UTC',
      'America/New_York',
      'Asia/Kathmandu',
      'Etc/GMT+5',
    ])('accepts %s without changing the config', timezone => {
      const schedule = {
        schedule: '0 9 * * *',
        topic: 'reports',
        ...(timezone !== undefined ? { timezone } : {}),
      };
      const original = structuredClone(schedule);
      expect(
        validateConfig({ schedules: { 'daily-report': schedule } })
      ).toBeNull();
      expect(schedule).toEqual(original);
    });

    it.each([
      'Not/A_Timezone',
      ' ',
      ' UTC',
      '+01:00',
      '-0800',
    ])('rejects invalid IANA timezone %j', timezone => {
      const error = validateConfig({
        schedules: {
          'daily-report': {
            schedule: '0 9 * * *',
            topic: 'reports',
            timezone,
          },
        },
      });
      expect(error?.code).toBe('INVALID_SCHEDULE_TIMEZONE');
      expect(error?.message).toBe(
        'Invalid vercel.json - `schedules.daily-report.timezone` must be a valid IANA timezone, such as "America/New_York". Omit it to use UTC.'
      );
    });

    it.each([
      '',
      'a'.repeat(51),
      null,
      123,
    ])('rejects malformed timezone %j', timezone => {
      expect(
        validateConfig({
          schedules: {
            'daily-report': {
              schedule: '0 9 * * *',
              topic: 'reports',
              timezone,
            },
          },
        } as unknown as Parameters<typeof validateConfig>[0])
      ).not.toBeNull();
    });
  });

  describe('schedule entrypoints', () => {
    it.each([
      'jobs',
      'jobs.tasks',
      'jobs.dockerfile_sync',
    ])('accepts the Python module %j without a schedule', entrypoint => {
      expect(
        validateConfig({
          schedules: {
            jobs: { root: 'jobs', entrypoint, runtime: 'python' },
          },
        })
      ).toBeNull();
    });

    it.each([
      'cleanup.ts',
      'jobs/cleanup.mjs',
      '**/*.ts',
    ])('accepts the JavaScript or TypeScript entrypoint %j without a schedule', entrypoint => {
      expect(
        validateConfig({
          schedules: { jobs: { root: 'jobs', entrypoint, runtime: 'node' } },
        })
      ).toBeNull();
    });

    it.each([
      'jobs.tasks',
      'cleanup.ts',
    ])('requires a runtime for the entrypoint %j', entrypoint => {
      expect(
        validateConfig({
          schedules: { jobs: { root: '.', entrypoint } },
        } as unknown as Parameters<typeof validateConfig>[0])?.message
      ).toBe(
        'Invalid vercel.json - `schedules.jobs` must set `runtime` to run its `entrypoint`: "python" for a module path like "jobs.tasks", or "node" for a .js, .mjs, .ts, .mts or .cts file or a pattern of them like "*.ts".'
      );
    });

    it.each([
      [
        'python',
        'jobs/tasks.py',
        'Invalid vercel.json - `schedules.jobs.entrypoint` "jobs/tasks.py" must be a Python module path like "jobs.tasks", since `schedules.jobs.runtime` is "python".',
      ],
      [
        'python',
        'jobs/__init__.py',
        'Invalid vercel.json - `schedules.jobs.entrypoint` "jobs/__init__.py" must be a Python module path like "jobs", since `schedules.jobs.runtime` is "python".',
      ],
      [
        'python',
        'cleanup.ts',
        'Invalid vercel.json - `schedules.jobs.entrypoint` "cleanup.ts" must be a Python module path like "jobs.tasks", since `schedules.jobs.runtime` is "python".',
      ],
      [
        'node',
        'jobs.tasks',
        'Invalid vercel.json - `schedules.jobs.entrypoint` "jobs.tasks" must be a .js, .mjs, .ts, .mts or .cts file or a pattern of them like "*.ts", since `schedules.jobs.runtime` is "node".',
      ],
      [
        'node',
        'jobs/nightly.tsx',
        'Invalid vercel.json - `schedules.jobs.entrypoint` "jobs/nightly.tsx" must be a .js, .mjs, .ts, .mts or .cts file or a pattern of them like "*.ts", since `schedules.jobs.runtime` is "node".',
      ],
      [
        'node',
        // Files of one pattern share an extension, so they share a module format.
        '*.{ts,js}',
        'Invalid vercel.json - `schedules.jobs.entrypoint` "*.{ts,js}" must be a .js, .mjs, .ts, .mts or .cts file or a pattern of them like "*.ts", since `schedules.jobs.runtime` is "node".',
      ],
    ])('rejects a %s runtime with the entrypoint %j', (runtime, entrypoint, message) => {
      expect(
        validateConfig({
          schedules: { jobs: { root: '.', entrypoint, runtime } },
        } as unknown as Parameters<typeof validateConfig>[0])?.message
      ).toBe(message);
    });

    it('rejects an unknown runtime', () => {
      expect(
        validateConfig({
          schedules: {
            jobs: { root: '.', entrypoint: 'main.go', runtime: 'go' },
          },
        } as unknown as Parameters<typeof validateConfig>[0])
      ).not.toBeNull();
    });

    it.each([
      [
        'run',
        {
          schedule: '0 0 * * *',
          root: '.',
          entrypoint: 'Dockerfile',
          run: ['job'],
        },
      ],
      ['a path target', { schedule: '0 0 * * *', path: '/api/nightly' }],
    ])('rejects a runtime with %s', (_, target) => {
      expect(
        validateConfig({
          schedules: { nightly: { ...target, runtime: 'python' } },
        } as unknown as Parameters<typeof validateConfig>[0])?.message
      ).toBe(
        'Invalid vercel.json - `schedules.nightly.runtime` is only valid with an `entrypoint` and without `run`.'
      );
    });

    it.each([
      'jobs/Dockerfile',
      'Dockerfile.prod',
    ])('requires `run` for the Dockerfile %j', entrypoint => {
      expect(
        validateConfig({
          schedules: { jobs: { root: '.', entrypoint } },
        } as unknown as Parameters<typeof validateConfig>[0])?.message
      ).toBe(
        'Invalid vercel.json - `schedules.jobs.entrypoint` names a Dockerfile, so `schedules.jobs` must set `run`.'
      );
    });

    it('requires a root with an entrypoint', () => {
      expect(
        validateConfig({
          schedules: { jobs: { entrypoint: 'jobs.tasks' } },
        } as unknown as Parameters<typeof validateConfig>[0])?.message
      ).toContain('missing required property `root`');
    });

    it.each([
      { schedule: '0 0 * * *' },
      { timezone: 'America/New_York' },
      { jitter: 5 },
    ])('rejects %j on a Python module', options => {
      expect(
        validateConfig({
          schedules: {
            jobs: {
              root: '.',
              entrypoint: 'jobs.tasks',
              runtime: 'python',
              ...options,
            },
          },
        } as unknown as Parameters<typeof validateConfig>[0])?.message
      ).toBe(
        `Invalid vercel.json - \`schedules.jobs\` runs the Python module "jobs.tasks", whose \`@schedule\` handlers set their own cron, timezone and jitter. Remove \`schedules.jobs.${Object.keys(options)[0]}\`.`
      );
    });

    it('rejects a schedule on a JavaScript or TypeScript file', () => {
      expect(
        validateConfig({
          schedules: {
            jobs: {
              root: '.',
              entrypoint: 'cleanup.ts',
              runtime: 'node',
              schedule: '0 0 * * *',
            },
          },
        } as unknown as Parameters<typeof validateConfig>[0])?.message
      ).toBe(
        'Invalid vercel.json - `schedules.jobs` runs "cleanup.ts", whose `export const config` sets its cron, timezone and jitter. Remove `schedules.jobs.schedule`.'
      );
    });

    it.each([
      { path: '/api/nightly' },
      { root: '.', entrypoint: 'Dockerfile', run: ['job'] },
    ])('requires a schedule for %j', target => {
      expect(
        validateConfig({
          schedules: { nightly: target },
        } as unknown as Parameters<typeof validateConfig>[0])?.message
      ).toBe(
        'Invalid vercel.json - `schedules.nightly` is missing required property `schedule`.'
      );
    });

    // Like a daemon `root`, it may point above the project.
    it.each([
      ['.', 'Dockerfile'],
      ['.', 'jobs/Containerfile.prod'],
      ['../../jobs', 'Dockerfile'],
    ])('accepts a command with root %s and %s', (root, entrypoint) => {
      const config = {
        schedules: {
          nightly: {
            schedule: '0 0 * * *',
            root,
            entrypoint,
            run: ['python', 'jobs/nightly.py', ''],
          },
        },
      };
      const original = structuredClone(config);
      expect(validateConfig(config)).toBeNull();
      expect(config).toEqual(original);
    });

    it.each([
      [],
      ['  '],
      'python jobs/nightly.py',
      [123],
      ['python', 123],
    ])('rejects an invalid command %j', command => {
      expect(
        validateConfig({
          schedules: {
            nightly: {
              schedule: '0 0 * * *',
              root: '.',
              entrypoint: 'Dockerfile',
              run: command,
            },
          },
        } as unknown as Parameters<typeof validateConfig>[0])
      ).not.toBeNull();
    });

    it('accepts a command whose entrypoint names a Dockerfile stage', () => {
      expect(
        validateConfig({
          schedules: {
            nightly: {
              schedule: '0 0 * * *',
              root: '.',
              entrypoint: 'Dockerfile#nightly',
              run: ['job'],
            },
          },
        })
      ).toBeNull();
    });

    it.each([
      [
        'Dockerfile#Nightly',
        'Invalid vercel.json - `schedules.nightly.entrypoint` "Dockerfile#Nightly" is invalid. A stage after `#` must start with a lowercase letter and contain only lowercase letters, digits, `.`, `_` and `-`, up to 256 characters.',
      ],
      [
        'job.sh#dockerfile',
        'Invalid vercel.json - `schedules.nightly.run` requires a Dockerfile or Containerfile `entrypoint`.',
      ],
    ])('rejects the command entrypoint %j', (entrypoint, message) => {
      expect(
        validateConfig({
          schedules: {
            nightly: {
              schedule: '0 0 * * *',
              root: '.',
              entrypoint,
              run: ['job'],
            },
          },
        })?.message
      ).toBe(message);
    });

    it.each([
      { entrypoint: 'jobs/nightly.py' },
      { entrypoint: 'Dockerfile/' },
      { function: 'api/nightly' },
    ])('rejects commands for a non-container target %j', target => {
      expect(
        validateConfig({
          schedules: {
            nightly: {
              schedule: '0 0 * * *',
              ...target,
              root: '.',
              run: ['python', 'job.py'],
            },
          },
        } as unknown as Parameters<typeof validateConfig>[0])
      ).not.toBeNull();
    });

    it.each([
      'vcr.vercel.com/acme/shop/cli:v1',
      'vcr.vercel.com/acme/shop/cli',
      `vcr.vercel.com/acme/shop/cli@sha256:${'a'.repeat(64)}`,
    ])('accepts a command with prebuilt image %s', image => {
      expect(
        validateConfig({
          schedules: {
            nightly: {
              schedule: '0 0 * * *',
              image,
              run: ['python', 'job.py'],
              bindings: [
                { type: 'service', service: 'api', format: 'url', env: 'API' },
              ],
            },
          },
          services: { api: { root: 'api' } },
        })
      ).toBeNull();
    });

    it.each([
      [
        'docker.io/library/alpine:latest',
        'Invalid vercel.json - `schedules.nightly.image` must come from Vercel Container Registry, such as "vcr.vercel.com/<team>/<project>/<repository>:<tag>". Other registries aren\'t supported.',
      ],
      [
        'vcr.vercel.com/acme/cli:v1',
        'Invalid vercel.json - `schedules.nightly.image` must be in the form "vcr.vercel.com/<team>/<project>/<repository>", optionally followed by ":<tag>" or "@sha256:<digest>".',
      ],
    ])('rejects an invalid schedule image %s', (image, message) => {
      const error = validateConfig({
        schedules: {
          nightly: { schedule: '0 0 * * *', image, run: ['job'] },
        },
      });
      expect(error).toMatchObject({
        code: 'INVALID_CONTAINER_IMAGE',
        message,
      });
    });

    it.each([
      [
        'without run',
        { schedule: '0 0 * * *', image: 'vcr.vercel.com/acme/shop/cli:v1' },
      ],
      [
        'without schedule',
        { image: 'vcr.vercel.com/acme/shop/cli:v1', run: ['job'] },
      ],
      [
        'with root',
        {
          schedule: '0 0 * * *',
          image: 'vcr.vercel.com/acme/shop/cli:v1',
          root: '.',
          run: ['job'],
        },
      ],
      [
        'with entrypoint',
        {
          schedule: '0 0 * * *',
          image: 'vcr.vercel.com/acme/shop/cli:v1',
          root: '.',
          entrypoint: 'Dockerfile',
          run: ['job'],
        },
      ],
      [
        'with runtime',
        {
          schedule: '0 0 * * *',
          image: 'vcr.vercel.com/acme/shop/cli:v1',
          run: ['job'],
          runtime: 'python',
        },
      ],
    ])('rejects a schedule image %s', (_, schedule) => {
      expect(
        validateConfig({
          schedules: { nightly: schedule },
        } as unknown as Parameters<typeof validateConfig>[0])
      ).not.toBeNull();
    });

    it('rejects a schedule image whose name conflicts with a service or uses an invalid binding', () => {
      const imageJob = {
        schedule: '0 0 * * *',
        image: 'vcr.vercel.com/acme/shop/cli:v1',
        run: ['job'],
      };
      expect(
        validateConfig({
          schedules: { web: imageJob },
          services: { web: { root: 'web' } },
        })?.message
      ).toContain('already the name of a service or daemon');
      expect(
        validateConfig({
          schedules: {
            nightly: {
              ...imageJob,
              bindings: [
                {
                  type: 'service',
                  service: 'missing',
                  format: 'url',
                  env: 'URL',
                },
              ],
            },
          },
        })?.message
      ).toContain('unknown service "missing"');
    });

    it('rejects `command`', () => {
      expect(
        validateConfig({
          schedules: {
            nightly: {
              schedule: '0 0 * * *',
              root: '.',
              entrypoint: 'Dockerfile',
              command: ['job'],
            },
          },
        } as unknown as Parameters<typeof validateConfig>[0])
      ).not.toBeNull();
    });

    // A schedule with an entrypoint runs as a service named after the schedule.
    const job = {
      schedule: '0 0 * * *',
      root: 'jobs',
      entrypoint: 'Dockerfile',
      run: ['job'],
    };
    const moduleJob = { root: 'jobs', entrypoint: 'tasks', runtime: 'python' };
    it.each([
      [{ schedules: { '2nightly': job } }, 'must be a valid service name'],
      [{ schedules: { Nightly: job } }, 'must be a valid service name'],
      [
        { schedules: { '2nightly': moduleJob } },
        'must be a valid service name',
      ],
      [
        { schedules: { web: job }, services: { web: { root: 'web' } } },
        'already the name of a service or daemon',
      ],
      [
        { schedules: { web: moduleJob }, services: { web: { root: 'web' } } },
        'already the name of a service or daemon',
      ],
      [
        {
          schedules: { worker: job },
          daemons: {
            worker: {
              root: 'worker',
              entrypoint: 'Dockerfile',
              command: ['work'],
              instances: { sfo1: 1 },
            },
          },
        },
        'already the name of a service or daemon',
      ],
    ])('rejects a schedule that cannot be its service name %j', (config, error) => {
      expect(
        validateConfig(config as Parameters<typeof validateConfig>[0])?.message
      ).toContain(error);
    });

    it('accepts schedule service names containing digits', () => {
      expect(
        validateConfig({
          schedules: { 'nightly-2': job, 'jobs-2': moduleJob },
        } as Parameters<typeof validateConfig>[0])
      ).toBeNull();
    });

    it.each([
      {
        rewrites: [{ source: '/(.*)', destination: { service: 'nightly' } }],
      },
      { routes: [{ src: '/(.*)', destination: { service: 'nightly' } }] },
      {
        services: {
          web: {
            root: 'web',
            routes: [{ src: '/(.*)', destination: { service: 'nightly' } }],
          },
        },
      },
      {
        services: {
          web: {
            root: 'web',
            rewrites: [
              { source: '/(.*)', destination: { service: 'nightly' } },
            ],
          },
        },
      },
    ])("rejects traffic routed to a schedule's service: %j", extra => {
      const error = validateConfig({
        schedules: { nightly: job },
        ...extra,
      } as Parameters<typeof validateConfig>[0]);
      expect(error?.code).toBe('INVALID_SCHEDULE_SERVICE');
      expect(error?.message).toBe(
        'Invalid vercel.json - Rewrites and routes cannot target schedule "nightly" because schedules do not receive traffic.'
      );
    });

    const binding = {
      type: 'service',
      service: 'nightly',
      format: 'url',
      env: 'NIGHTLY_URL',
    };
    it.each([
      [
        { services: { web: { root: 'web', bindings: [binding] } } },
        'Service "web"',
      ],
      [
        {
          services: { web: { root: 'web' } },
          daemons: {
            worker: {
              root: 'worker',
              entrypoint: 'Dockerfile',
              command: ['work'],
              instances: { sfo1: 1 },
              bindings: [binding],
            },
          },
        },
        'Daemon "worker"',
      ],
    ])("rejects bindings to a schedule's service %j", (extra, binder) => {
      const error = validateConfig({
        schedules: { nightly: job },
        ...extra,
      } as Parameters<typeof validateConfig>[0]);
      expect(error?.code).toBe('INVALID_SCHEDULE_SERVICE');
      expect(error?.message).toBe(
        `Invalid vercel.json - ${binder} cannot bind to schedule "nightly" because schedules do not receive traffic.`
      );
    });

    describe('schedule bindings', () => {
      const apiBinding = {
        type: 'service',
        service: 'api',
        format: 'url',
        env: 'API_URL',
      };
      const validate = (config: object) =>
        validateConfig(config as Parameters<typeof validateConfig>[0]);

      it.each([
        ['a command schedule', job],
        ['a module schedule', moduleJob],
      ])('accepts a binding on %s', (_, nightly) => {
        expect(
          validate({
            services: { api: { root: 'api' } },
            schedules: { nightly: { ...nightly, bindings: [apiBinding] } },
          })
        ).toBeNull();
      });

      it('rejects a binding on a schedule without an entrypoint', () => {
        const error = validate({
          services: { api: { root: 'api' } },
          schedules: {
            nightly: {
              schedule: '0 0 * * *',
              path: '/api/nightly',
              bindings: [apiBinding],
            },
          },
        });
        expect(error?.code).toBe('INVALID_VERCEL_CONFIG');
        expect(error?.message).toBe(
          "Invalid vercel.json - `schedules['nightly']` missing required property `entrypoint`."
        );
      });

      it('requires the binding type, like the API does', () => {
        const { type: _type, ...untyped } = apiBinding;
        const error = validate({
          services: { api: { root: 'api' } },
          schedules: { nightly: { ...job, bindings: [untyped] } },
        });
        expect(error?.code).toBe('INVALID_VERCEL_CONFIG');
      });

      it('rejects a binding to an unknown service', () => {
        const error = validate({
          services: { web: { root: 'web' } },
          schedules: { nightly: { ...job, bindings: [apiBinding] } },
        });
        expect(error?.code).toBe('INVALID_SCHEDULE_SERVICE');
        expect(error?.message).toBe(
          'Invalid vercel.json - Schedule "nightly" declares a binding to unknown service "api". Add "api" to `services` or fix the binding.'
        );
      });

      it("rejects a binding to another schedule's service", () => {
        const error = validate({
          schedules: {
            api: job,
            nightly: { ...job, bindings: [apiBinding] },
          },
        });
        expect(error?.message).toBe(
          'Invalid vercel.json - Schedule "nightly" cannot bind to schedule "api" because schedules do not receive traffic.'
        );
      });

      it('rejects two bindings that write the same environment variable', () => {
        const error = validate({
          services: { api: { root: 'api' }, web: { root: 'web' } },
          schedules: {
            nightly: {
              ...job,
              bindings: [apiBinding, { ...apiBinding, service: 'web' }],
            },
          },
        });
        expect(error?.message).toBe(
          'Invalid vercel.json - Schedule "nightly" declares more than one binding for the environment variable "API_URL".'
        );
      });
    });

    const { root, ...withoutRoot } = job;
    const { run, ...withoutRun } = job;
    it.each([
      ['no root', withoutRoot, 'missing required property `root`'],
      [
        'root without run',
        withoutRun,
        'names a Dockerfile, so `schedules.nightly` must set `run`',
      ],
    ])('rejects a command schedule with %s', (_, nightly, error) => {
      expect(
        validateConfig({
          schedules: { nightly },
        } as unknown as Parameters<typeof validateConfig>[0])?.message
      ).toContain(error);
    });

    it.each([
      { function: 'api/nightly' },
      { topic: 'nightly' },
      { entrypoint: 'jobs/nightly.ts' },
    ])('rejects a static payload for schedule target %j', target => {
      expect(
        validateConfig({
          schedules: {
            nightly: {
              schedule: '0 0 * * *',
              ...target,
              payload: { mode: 'full' },
            },
          },
        } as unknown as Parameters<typeof validateConfig>[0])
      ).not.toBeNull();
    });

    it.each([
      '',
      'a'.repeat(513),
      null,
      123,
    ])('rejects malformed entrypoint %j', entrypoint => {
      expect(
        validateConfig({
          schedules: { nightly: { schedule: '0 0 * * *', entrypoint } },
        } as unknown as Parameters<typeof validateConfig>[0])
      ).not.toBeNull();
    });

    it('rejects a schedule with both entrypoint and function', () => {
      expect(
        validateConfig({
          schedules: {
            nightly: {
              schedule: '0 0 * * *',
              entrypoint: 'jobs/nightly.py',
              function: 'jobs/nightly',
            },
          },
        } as unknown as Parameters<typeof validateConfig>[0])
      ).not.toBeNull();
    });
  });

  describe('schedule path targets', () => {
    it.each([
      '/',
      '/api/cron',
      '/api/cron?task=cleanup',
    ])('accepts path target %j', path => {
      expect(
        validateConfig({
          schedules: { cleanup: { schedule: '0 0 * * *', path } },
        })
      ).toBeNull();
    });

    it.each([
      '',
      'api/cron',
      `/${'a'.repeat(512)}`,
    ])('rejects invalid path target %j', path => {
      expect(
        validateConfig({
          schedules: { cleanup: { schedule: '0 0 * * *', path } },
        } as unknown as Parameters<typeof validateConfig>[0])
      ).not.toBeNull();
    });
  });

  describe('proxy', () => {
    it.each([
      'proxy.js',
      'src/proxy.ts',
    ])('accepts the supported entrypoint %s', entrypoint => {
      expect(validateConfig({ proxy: { entrypoint } })).toBeNull();
    });

    it.each([
      '/api/:func*',
      ['/api/:func*', '/dashboard/:path*'],
    ])('accepts the matcher %j', matcher => {
      expect(
        validateConfig({ proxy: { entrypoint: 'proxy.ts', matcher } })
      ).toBeNull();
    });

    it('accepts functions configuration for the proxy', () => {
      expect(
        validateConfig({
          proxy: { entrypoint: 'proxy.ts' },
          functions: {
            'proxy.ts': {
              maxDuration: 10,
              memory: 1024,
            },
          },
        })
      ).toBeNull();
    });

    it.each([
      'proxy.ts',
      '**/*.ts',
    ])('accepts a functions runtime targeting the proxy through %s', pattern => {
      expect(
        validateConfig({
          proxy: { entrypoint: 'proxy.ts' },
          functions: {
            [pattern]: {
              runtime: 'some-runtime@1.0.0',
            },
          },
        })
      ).toBeNull();
    });

    it('requires an entrypoint', () => {
      const error = validateConfig({
        // @ts-expect-error - testing invalid configuration
        proxy: {},
      });

      expect(error?.message).toBe(
        'Invalid vercel.json - `proxy` missing required property `entrypoint`.'
      );
    });

    it('rejects unsupported entrypoint extensions', () => {
      const error = validateConfig({
        proxy: { entrypoint: 'proxy.mjs' },
      });

      expect(error?.code).toBe('INVALID_PROXY_ENTRYPOINT');
      expect(error?.message).toBe(
        'The `proxy.entrypoint` must be a `.js` or `.ts` file path, or a Python `module:attr`.'
      );
    });

    it('accepts proxy together with services', () => {
      expect(
        validateConfig({
          services: {
            web: { root: 'apps/web', framework: 'nextjs' },
            vr: { root: 'apps/vr' },
          },
          rewrites: [
            { source: '/app/(.*)', destination: { service: 'vr' } },
            { source: '/(.*)', destination: { service: 'web' } },
          ],
          proxy: { entrypoint: 'proxy.ts' },
        })
      ).toBeNull();
    });

    it('rejects proxy together with builds', () => {
      const error = validateConfig({
        proxy: { entrypoint: 'proxy.ts' },
        builds: [{ src: 'api/index.ts', use: '@vercel/node' }],
      });

      expect(error?.code).toBe('PROXY_AND_BUILDS');
      expect(error?.message).toBe(
        'The `proxy` property cannot be used with the `builds` property. Remove `builds` to use an explicit proxy entrypoint.'
      );
    });

    it.each([
      '/proxy.ts',
      '../proxy.ts',
      'src\\proxy.ts',
      'proxy.ts?x=1',
    ])('rejects the unsafe entrypoint %s', entrypoint => {
      const error = validateConfig({ proxy: { entrypoint } });

      expect(error?.code).toBe('INVALID_PROXY_ENTRYPOINT');
      expect(error?.message).toBe(
        'The `proxy.entrypoint` path must be relative to the project root and cannot contain traversal, query, fragment, or control characters.'
      );
    });

    it.each([
      'api/:func*',
      ['/api/:func*', 'dashboard/:path*'],
    ])('rejects the invalid matcher %j', matcher => {
      const error = validateConfig({
        proxy: { entrypoint: 'proxy.ts', matcher },
      });

      expect(error?.code).toBe('INVALID_PROXY_MATCHER');
      expect(error?.message).toBe(
        'The `proxy.matcher` value must be a path matcher starting with `/`, or an array of path matchers starting with `/`.'
      );
    });
  });

  describe('service proxy', () => {
    it.each([
      { entrypoint: 'proxy.ts' },
      { entrypoint: 'proxy:proxy', matcher: '/api/:path*' },
      { entrypoint: 'proxy.ts', matcher: ['/a/:path*', '/b/:path*'] },
    ])('accepts %j', proxy => {
      expect(
        validateConfig({
          services: { api: { root: 'api/', proxy } },
        })
      ).toBeNull();
    });

    it('requires an entrypoint', () => {
      const error = validateConfig({
        services: { api: { root: 'api/', proxy: {} } },
      } as unknown as Parameters<typeof validateConfig>[0]);

      expect(error?.message).toBe(
        "Invalid vercel.json - `services['api'].proxy` missing required property `entrypoint`."
      );
    });

    it('rejects unknown properties', () => {
      const error = validateConfig({
        services: {
          api: { root: 'api/', proxy: { entrypoint: 'proxy.ts', foo: 1 } },
        },
      } as unknown as Parameters<typeof validateConfig>[0]);

      expect(error?.message).toBe(
        "Invalid vercel.json - `services['api'].proxy` should NOT have additional property `foo`. Please remove it."
      );
    });
  });

  describe('services', () => {
    it('should not error with a valid canonical config', () => {
      const error = validateConfig({
        services: {
          my_frontend: {
            root: 'frontend/',
            framework: 'nextjs',
            bindings: [
              {
                type: 'service',
                service: 'my_backend',
                format: 'url',
                env: 'BACKEND_URL',
              },
            ],
          },
          my_backend: {
            root: 'backend/',
            runtime: 'python',
            entrypoint: 'main:app',
          },
        },
      } satisfies Parameters<typeof validateConfig>[0]);
      expect(error).toBeNull();
    });

    it.each([
      ['a string', 'node server.js'],
      ['an array', ['node', 'server.js']],
    ])('should accept a container command as %s', (_, command) => {
      expect(
        validateConfig({
          services: { web: { root: '.', runtime: 'container', command } },
        })
      ).toBeNull();
    });

    it.each([
      ['an empty string', ''],
      ['an empty array', []],
      ['an array with an empty string', ['']],
    ])('should reject a container command as %s', (_, command) => {
      const error = validateConfig({
        services: { web: { root: '.', runtime: 'container', command } },
      } as Parameters<typeof validateConfig>[0]);
      expect(error?.code).toBe('INVALID_VERCEL_CONFIG');
      expect(error?.message).toContain("`services['web'].command`");
    });

    it('should keep experimentalServicesV2 as a backwards-compatible alias', () => {
      const error = validateConfig({
        experimentalServicesV2: {
          api: { root: 'api', framework: 'express' },
        },
      });

      expect(error).toBeNull();
    });

    it('should reject services together with experimentalServicesV2', () => {
      const error = validateConfig({
        services: { web: { root: '.', framework: 'nextjs' } },
        experimentalServicesV2: {
          api: { root: 'api', framework: 'express' },
        },
      });

      expect(error?.code).toBe('SERVICES_AND_EXPERIMENTAL_SERVICES_V2');
    });

    it('should report canonical services validation errors', () => {
      const error = validateConfig({
        services: {
          web: {
            root: '.',
            bindings: [
              {
                type: 'service',
                service: 'ghost',
                format: 'url',
                env: 'GHOST_URL',
              },
            ],
          },
        },
      });

      expect(error?.code).toBe('SERVICES_BINDING_UNKNOWN_SERVICE');
      expect(error?.message).toContain('`services`');
    });

    it('should not error with a service-local route table and functions', () => {
      const error = validateConfig({
        experimentalServicesV2: {
          web: {
            root: '.',
            headers: [{ source: '/', headers: [{ key: 'x-id', value: '1' }] }],
            redirects: [{ source: '/old', destination: '/new' }],
            rewrites: [{ source: '/a', destination: '/b' }],
            cleanUrls: true,
            trailingSlash: false,
            functions: { 'api/*.ts': { memory: 256, maxDuration: 10 } },
          },
        },
      });
      expect(error).toBeNull();
    });

    it('should accept a request path transform on a service rewrite', () => {
      const error = validateConfig({
        experimentalServicesV2: {
          my_backend: {
            root: 'backend/',
          },
        },
        rewrites: [
          {
            source: '/api/:path*',
            destination: {
              type: 'service',
              service: 'my_backend',
              path: '/:path*',
            },
            transforms: [
              {
                type: 'request.path',
                op: 'set',
                args: '/:path*',
              },
            ],
          },
        ],
      } as unknown as Parameters<typeof validateConfig>[0]);

      expect(error).toBeNull();
    });

    it('should accept per-service build overrides', () => {
      const error = validateConfig({
        experimentalServicesV2: {
          api: {
            root: 'api/',
            installCommand: 'pnpm install',
            buildCommand: 'pnpm build',
            devCommand: 'pnpm dev',
            ignoreCommand: 'echo test',
            outputDirectory: 'dist',
          },
        },
      });
      expect(error).toBeNull();
    });

    it('should require root', () => {
      const error = validateConfig({
        experimentalServicesV2: {
          api: { framework: 'nextjs' } as any,
        },
      });
      expect(error?.message).toContain('missing required property `root`');
    });

    it.each([
      ['type', { type: 'web' }],
      ['trigger', { trigger: 'schedule' }],
      ['mount', { mount: '/api' }],
      ['routePrefix', { routePrefix: '/api' }],
      ['subdomain', { subdomain: 'api' }],
      ['schedule', { schedule: '0 0 * * *' }],
      ['topics', { topics: ['orders'] }],
      ['memory', { memory: 1024 }],
      ['maxDuration', { maxDuration: 10 }],
      ['includeFiles', { includeFiles: 'config/*.json' }],
      ['excludeFiles', { excludeFiles: 'fixtures/**' }],
      ['workspace', { workspace: '.' }],
      ['builder', { builder: '@vercel/node' }],
      ['preDeployCommand', { preDeployCommand: 'pnpm migrate' }],
      ['consumer', { consumer: 'group' }],
    ])('should reject removed service field %s', (_, serviceConfig) => {
      const error = validateConfig({
        experimentalServicesV2: {
          api: { root: '.', ...serviceConfig } as any,
        },
      });
      expect(error).not.toBeNull();
    });

    it('should reject a binding to an unknown service', () => {
      const error = validateConfig({
        experimentalServicesV2: {
          web: {
            root: '.',
            bindings: [
              {
                type: 'service',
                service: 'ghost',
                format: 'url',
                env: 'GHOST_URL',
              },
            ],
          },
        },
      });
      expect(error?.code).toBe(
        'EXPERIMENTAL_SERVICES_V2_BINDING_UNKNOWN_SERVICE'
      );
    });

    it('should accept a binding with `type` omitted', () => {
      const error = validateConfig({
        services: {
          web: { root: '.' },
          api: {
            root: 'api/',
            bindings: [{ service: 'web', format: 'url', env: 'WEB_URL' }],
          },
        },
      } as any);
      expect(error).toBeNull();
    });

    it('should reject a binding missing a required field', () => {
      const error = validateConfig({
        experimentalServicesV2: {
          web: { root: '.' },
          api: {
            root: 'api/',
            bindings: [
              { type: 'service', service: 'web', format: 'url' } as any,
            ],
          },
        },
      });
      expect(error).not.toBeNull();
    });

    it.each([
      ['type', { type: 'queue', service: 'web', format: 'url', env: 'X' }],
      ['format', { type: 'service', service: 'web', format: 'grpc', env: 'X' }],
    ])('should reject a binding with invalid %s', (_, binding) => {
      const error = validateConfig({
        experimentalServicesV2: {
          web: { root: '.', bindings: [binding] } as any,
        },
      });
      expect(error).not.toBeNull();
    });

    it('should reject the removed `env` field', () => {
      const error = validateConfig({
        experimentalServicesV2: {
          web: {
            root: '.',
            env: { LOG_LEVEL: 'info' },
          } as any,
        },
      });
      expect(error).not.toBeNull();
    });

    it.each([
      ['functions', { functions: { 'api/*.ts': { memory: 128 } } }],
      ['installCommand', { installCommand: 'pnpm install' }],
      ['buildCommand', { buildCommand: 'pnpm build' }],
      ['devCommand', { devCommand: 'pnpm dev' }],
      ['ignoreCommand', { ignoreCommand: 'exit 0' }],
      ['outputDirectory', { outputDirectory: 'dist' }],
      ['framework', { framework: 'nextjs' }],
    ])('should reject top-level %s in experimentalServicesV2 mode', (_, topLevel) => {
      const error = validateConfig({
        experimentalServicesV2: { web: { root: '.' } },
        ...topLevel,
      } as any);
      expect(error).not.toBeNull();
    });

    it('should report all confusing top-level fields at once', () => {
      const error = validateConfig({
        experimentalServicesV2: { web: { root: '.' } },
        framework: 'nextjs',
        outputDirectory: 'dist',
      } as any);
      expect(error?.code).toBe(
        'EXPERIMENTAL_SERVICES_V2_AND_TOP_LEVEL_BUILD_SETTINGS'
      );
      expect(error?.message).toContain('`framework`');
      expect(error?.message).toContain('`outputDirectory`');
    });

    it('should reject experimentalServicesV2 together with experimentalServices', () => {
      const error = validateConfig({
        experimentalServices: { api: { entrypoint: 'api/index.ts' } },
        experimentalServicesV2: { web: { root: '.' } },
      });
      expect(error?.code).toBe(
        'EXPERIMENTAL_SERVICES_V2_AND_EXPERIMENTAL_SERVICES'
      );
    });
  });

  it('should not error with empty config', async () => {
    const config = {};
    const error = validateConfig(config);
    expect(error).toBeNull();
  });

  it('should not error with complete config', async () => {
    const config = {
      version: 2,
      regions: ['sfo1', 'iad1'],
      cleanUrls: true,
      headers: [{ source: '/', headers: [{ key: 'x-id', value: '123' }] }],
      rewrites: [{ source: '/help', destination: '/support' }],
      redirects: [{ source: '/kb', destination: 'https://example.com' }],
      trailingSlash: false,
      functions: {
        'api/user.go': { memory: 128, maxDuration: 5, maxConcurrency: 8 },
      },
    };
    const error = validateConfig(config);
    expect(error).toBeNull();
  });

  it('should not error with maxDuration set to "max"', async () => {
    // Runtime allows maxDuration "max"; VercelConfig types expect number only.
    const config = {
      functions: {
        'api/user.go': { memory: 128, maxDuration: 'max' as const },
      },
    } as unknown as Parameters<typeof validateConfig>[0];
    const error = validateConfig(config);
    expect(error).toBeNull();
  });

  it.each([
    0, -1, 1.5,
  ])('should reject maxConcurrency set to %s', maxConcurrency => {
    const error = validateConfig({
      functions: { 'api/user.go': { maxConcurrency } },
    } as Parameters<typeof validateConfig>[0]);
    expect(error).not.toBeNull();
    expect(error?.message).toContain('maxConcurrency');
  });

  it('should not error with a perimeter ID', () => {
    const error = validateConfig({
      functions: {
        'api/private/*.js': { perimeter: 'pmtr_0123456789abcdefghijklmnopqr' },
      },
    });
    expect(error).toBeNull();
  });

  it.each([
    'my-perimeter',
    'pmtr_short',
    'pmtr_0123456789ABCDEFGHIJKLMNOPQR',
  ])('should reject perimeter set to %s', perimeter => {
    const error = validateConfig({
      functions: { 'api/private/*.js': { perimeter } },
    });
    expect(error).not.toBeNull();
    expect(error?.message).toContain('perimeter');
  });

  describe('daemons', () => {
    const daemon = {
      root: 'daemon',
      entrypoint: 'Dockerfile',
      command: ['python', 'daemon.py'],
      instances: { sfo1: 1 },
      resources: { requests: { memory: '1Gi' } },
      terminationGracePeriodSeconds: 60,
      livenessProbe: { httpGet: { path: '/healthz', port: 8080 } },
    };
    const validate = (config: Record<string, unknown>) =>
      validateConfig(config as Parameters<typeof validateConfig>[0]);

    it('accepts daemons alongside a regular app', () => {
      expect(
        validate({ framework: 'nextjs', daemons: { heartbeat: daemon } })
      ).toBeNull();
    });

    it('accepts daemons alongside services', () => {
      expect(
        validate({
          services: { web: { root: 'web' } },
          daemons: { heartbeat: daemon },
        })
      ).toBeNull();
    });

    it('accepts a daemon perimeter', () => {
      expect(
        validate({
          daemons: {
            heartbeat: {
              ...daemon,
              perimeter: 'pmtr_0123456789abcdefghijklmnopqr',
            },
          },
        })
      ).toBeNull();
    });

    describe('image', () => {
      const image = 'vcr.vercel.com/acme/shop/worker:v1';
      const digest = `sha256:${'a'.repeat(64)}`;
      const { root, entrypoint, ...withoutSource } = daemon;

      it('accepts an image without a root or entrypoint', () => {
        expect(
          validate({ daemons: { heartbeat: { ...withoutSource, image } } })
        ).toBeNull();
      });

      it('accepts an image service without a root', () => {
        expect(
          validate({ services: { web: { image, runtime: 'container' } } })
        ).toBeNull();
        expect(
          validate({
            services: { web: { image, command: ['./server'] } },
          })
        ).toBeNull();
      });

      it.each([
        `vcr.vercel.com/acme/shop/worker@${digest}`,
        `vcr.vercel.com/acme/shop/worker:v1@${digest}`,
        // No tag or digest means `:latest`.
        'vcr.vercel.com/acme/shop/worker',
      ])('accepts the image %s', ref => {
        expect(
          validate({ daemons: { heartbeat: { ...withoutSource, image: ref } } })
        ).toBeNull();
        expect(validate({ services: { web: { image: ref } } })).toBeNull();
      });

      it('still requires a root for a service without an image', () => {
        expect(
          validate({ services: { web: { framework: 'nextjs' } } })?.message
        ).toContain('missing required property `root`');
      });

      it.each([
        ['an entrypoint', { entrypoint: undefined }],
        ['a root', { root: undefined }],
      ])('requires %s for a daemon without an image', (_, override) => {
        const error = validate({
          daemons: { heartbeat: { ...daemon, ...override } },
        });
        expect(error?.code).toBe('INVALID_DAEMON');
        expect(error?.message).toBe(
          'Daemon "heartbeat" must set `image`, or `root` and `entrypoint` to build one.'
        );
      });

      it('rejects an image next to an entrypoint', () => {
        const error = validate({
          daemons: { heartbeat: { ...daemon, image } },
        });
        expect(error?.code).toBe('INVALID_DAEMON');
        expect(error?.message).toBe(
          'Daemon "heartbeat" can set `image` or `entrypoint`, not both.'
        );
      });

      it('requires instances for an image daemon', () => {
        const { instances, ...withoutInstances } = withoutSource;
        expect(
          validate({ daemons: { heartbeat: { ...withoutInstances, image } } })
            ?.message
        ).toContain('missing required property `instances`');
      });

      const otherRegistry =
        'must come from Vercel Container Registry, such as "vcr.vercel.com/<team>/<project>/<repository>:<tag>". Other registries aren\'t supported.';
      const badFormat =
        'must be in the form "vcr.vercel.com/<team>/<project>/<repository>", optionally followed by ":<tag>" or "@sha256:<digest>".';
      it.each([
        ['ghcr.io/acme/shop/worker:v1', otherRegistry],
        ['nginx', otherRegistry],
        ['vcr.vercel.com/acme/shop/worker:', badFormat],
        ['vcr.vercel.com/shop/worker:v1', badFormat],
        ['vcr.vercel.com/Acme/shop/worker:v1', badFormat],
      ])('rejects the image %s', (badImage, problem) => {
        const daemonError = validate({
          daemons: { heartbeat: { ...withoutSource, image: badImage } },
        });
        expect(daemonError?.code).toBe('INVALID_CONTAINER_IMAGE');
        expect(daemonError?.message).toBe(
          `Invalid vercel.json - \`daemons.heartbeat.image\` ${problem}`
        );
        const serviceError = validate({
          services: { web: { image: badImage } },
        });
        expect(serviceError?.code).toBe('INVALID_CONTAINER_IMAGE');
        expect(serviceError?.message).toBe(
          `Invalid vercel.json - \`services.web.image\` ${problem}`
        );
      });

      it.each([
        [{ entrypoint: 'Dockerfile' }, '`entrypoint`'],
        [{ framework: 'nextjs' }, '`framework`'],
        [
          { buildCommand: 'make', installCommand: 'make deps' },
          '`installCommand`, `buildCommand`',
        ],
        [{ devCommand: 'make dev' }, '`devCommand`'],
        [{ outputDirectory: 'dist' }, '`outputDirectory`'],
        [{ publishContainerImages: true }, '`publishContainerImages`'],
      ])('rejects an image service with build settings %o', (settings, fields) => {
        const error = validate({
          services: { web: { root: 'web', image, ...settings } },
        });
        expect(error?.code).toBe('SERVICE_IMAGE_WITH_BUILD_SETTINGS');
        expect(error?.message).toBe(
          `Invalid vercel.json - \`services.web\` sets \`image\`, so it isn't built and can't set ${fields}.`
        );
      });

      it('rejects a non-container runtime on an image service', () => {
        const error = validate({
          services: { web: { image, runtime: 'node' } },
        });
        expect(error?.code).toBe('SERVICE_IMAGE_WITH_RUNTIME');
        expect(error?.message).toBe(
          'Invalid vercel.json - `services.web` sets `image`, so its `runtime` can only be "container".'
        );
      });

      it('rejects functions on an image service', () => {
        const error = validate({
          services: {
            web: { image, functions: { '**': { maxDuration: 60 } } },
          },
        });
        expect(error?.code).toBe('SERVICE_IMAGE_WITH_FUNCTIONS');
        expect(error?.message).toBe(
          "Invalid vercel.json - `services.web` sets `image`, so it can't set `functions`. The functions configuration isn't supported for image services."
        );
      });
    });

    it('accepts nested Dockerfile entrypoints', () => {
      expect(
        validate({
          daemons: {
            heartbeat: { ...daemon, entrypoint: 'docker/Dockerfile.vercel' },
          },
        })
      ).toBeNull();
    });

    it.each([
      'Dockerfile.worker',
      'Containerfile.scheduler',
      'docker/Dockerfile.worker',
      'Dockerfile.worker.test',
      'DOCKERFILE.worker',
      'worker_Dockerfile',
      'worker.Containerfile',
      'myDockerfile.worker',
      'Dockerfile#worker',
      'docker/Containerfile.base#build-2.final_stage',
    ])('accepts the explicit daemon entrypoint %s', entrypoint => {
      expect(
        validate({ daemons: { heartbeat: { ...daemon, entrypoint } } })
      ).toBeNull();
    });

    it('accepts any region key with a non-negative count', () => {
      expect(
        validate({
          daemons: {
            heartbeat: { ...daemon, instances: { fra1: 10, iad1: 0 } },
          },
        })
      ).toBeNull();
    });

    it('accepts the deprecated replicas field', () => {
      const { instances, ...legacy } = daemon;
      expect(
        validate({ daemons: { heartbeat: { ...legacy, replicas: instances } } })
      ).toBeNull();
    });

    it.each([
      [
        { instances: { sfo1: -1 } },
        "`daemons['heartbeat'].instances['sfo1']` should be >= 0.",
      ],
      [
        { resources: { requests: { memory: '3Gi' } } },
        "`daemons['heartbeat'].resources.requests.memory` should be equal to one of the allowed values.",
      ],
      [
        { terminationGracePeriodSeconds: -1 },
        "`daemons['heartbeat'].terminationGracePeriodSeconds` should be >= 0.",
      ],
      [
        { livenessProbe: { httpGet: { port: 0 } } },
        "`daemons['heartbeat'].livenessProbe.httpGet.port` should be >= 1.",
      ],
      [
        { framework: 'nextjs' },
        "`daemons['heartbeat']` should NOT have additional property `framework`. Please remove it.",
      ],
      [
        { runtime: 'container' },
        "`daemons['heartbeat']` should NOT have additional property `runtime`. Please remove it.",
      ],
      [
        { type: 'daemon' },
        "`daemons['heartbeat']` should NOT have additional property `type`. Please remove it.",
      ],
      [
        { command: 'python daemon.py' },
        "`daemons['heartbeat'].command` should be array.",
      ],
      [
        { command: [] },
        "`daemons['heartbeat'].command` should NOT have fewer than 1 items.",
      ],
      [
        { instances: undefined },
        "`daemons['heartbeat']` missing required property `instances`.",
      ],
      [
        { perimeter: 'my-perimeter' },
        '`daemons[\'heartbeat\'].perimeter` should match pattern "^pmtr_[a-z0-9]{28}$".',
      ],
      [
        { perimeter: `pmtr_${'A'.repeat(28)}` },
        '`daemons[\'heartbeat\'].perimeter` should match pattern "^pmtr_[a-z0-9]{28}$".',
      ],
      [{ perimeter: 42 }, "`daemons['heartbeat'].perimeter` should be string."],
    ])('rejects invalid daemon config: %j', (override, message) => {
      const error = validate({
        daemons: { heartbeat: { ...daemon, ...override } },
      });
      expect(error?.code).toBe('INVALID_VERCEL_CONFIG');
      expect(error?.message).toBe(`Invalid vercel.json - ${message}`);
    });

    it.each([
      'Heartbeat',
      '1worker',
      'a___b',
      'a_-b',
      'a-_b',
      'a__-b',
    ])('rejects the daemon name %s', name => {
      expect(validate({ daemons: { [name]: daemon } })?.code).toBe(
        'INVALID_VERCEL_CONFIG'
      );
    });

    it.each([
      'a',
      'a1',
      'worker1',
      'a_b',
      'a__b',
      'a-b',
      'a--b',
      'celery_beat-worker2',
    ])('accepts the daemon name %s', name => {
      expect(validate({ daemons: { [name]: daemon } })).toBeNull();
    });

    it('treats backslash entrypoints the same on every OS', () => {
      expect(
        validate({
          daemons: {
            heartbeat: { ...daemon, entrypoint: 'docker\\Dockerfile' },
          },
        })
      ).toBeNull();
    });

    it('caps the number of daemons', () => {
      const letter = (n: number) => String.fromCharCode(97 + n);
      const daemons = Object.fromEntries(
        Array.from({ length: 101 }, (_, i) => [
          letter(Math.floor(i / 26)) + letter(i % 26),
          daemon,
        ])
      );
      expect(validate({ daemons })?.message).toBe(
        'Invalid vercel.json - `daemons` should NOT have more than 100 properties.'
      );
      delete daemons.dw;
      expect(validate({ daemons })).toBeNull();
    });

    it.each([
      'services',
      'experimentalServicesV2',
    ])('rejects daemons declared under %s', key => {
      const error = validate({
        [key]: { heartbeat: { type: 'daemon', ...daemon } },
      });
      expect(error?.code).toBe('INVALID_VERCEL_CONFIG');
      expect(error?.message).toBe(
        `Invalid vercel.json - \`${key}['heartbeat']\` should NOT have additional property \`type\`. Please remove it.`
      );
    });

    it('keeps daemon-only fields off regular services', () => {
      expect(
        validate({ services: { web: { root: 'web', replicas: { sfo1: 1 } } } })
          ?.message
      ).toBe(
        "Invalid vercel.json - `services['web']` should NOT have additional property `replicas`. Please remove it."
      );
    });

    it.each([
      'main.py',
      'docker/main.py',
      'Dockerfile/hello.txt',
      'main.py#dockerfile',
      '#worker',
    ])('rejects the non-Dockerfile entrypoint %s', entrypoint => {
      const error = validate({
        daemons: { heartbeat: { ...daemon, entrypoint } },
      });
      expect(error?.code).toBe('INVALID_DAEMON');
      expect(error?.message).toBe(
        'Daemon "heartbeat" must set `entrypoint` to a Dockerfile or Containerfile.'
      );
    });

    it.each([
      'Dockerfile#',
      'Dockerfile#Worker',
      'Dockerfile#1worker',
      'Dockerfile#a#b',
    ])('rejects the invalid stage in the daemon entrypoint %s', entrypoint => {
      const error = validate({
        daemons: { heartbeat: { ...daemon, entrypoint } },
      });
      expect(error?.code).toBe('INVALID_DAEMON');
      expect(error?.message).toBe(
        `Daemon "heartbeat" has invalid \`entrypoint\` "${entrypoint}". A stage after \`#\` must start with a lowercase letter and contain only lowercase letters, digits, \`.\`, \`_\` and \`-\`, up to 256 characters.`
      );
    });

    it('allows a daemon and a service with the same name', () => {
      expect(
        validate({
          services: {
            heartbeat: { root: 'heartbeat' },
            web: {
              root: 'web',
              bindings: [{ service: 'heartbeat', format: 'url', env: 'URL' }],
              rewrites: [
                { source: '/(.*)', destination: { service: 'heartbeat' } },
              ],
            },
          },
          daemons: { heartbeat: daemon },
        })
      ).toBeNull();
    });

    describe('daemon bindings', () => {
      const apiBinding = {
        type: 'service',
        service: 'api',
        format: 'url',
        env: 'API_URL',
      };

      it('accepts a binding to a service', () => {
        expect(
          validate({
            services: { api: { root: 'api' } },
            daemons: { heartbeat: { ...daemon, bindings: [apiBinding] } },
          })
        ).toBeNull();
      });

      it('requires the binding type, like the API does', () => {
        const { type: _type, ...untyped } = apiBinding;
        const error = validate({
          services: { api: { root: 'api' } },
          daemons: { heartbeat: { ...daemon, bindings: [untyped] } },
        });
        expect(error?.code).toBe('INVALID_VERCEL_CONFIG');
        expect(error?.message).toContain(
          "`daemons['heartbeat'].bindings[0]` missing required property `type`"
        );
      });

      it('accepts a binding to a service under experimentalServicesV2', () => {
        expect(
          validate({
            experimentalServicesV2: { api: { root: 'api' } },
            daemons: { heartbeat: { ...daemon, bindings: [apiBinding] } },
          })
        ).toBeNull();
      });

      it('rejects a binding to an unknown service', () => {
        const error = validate({
          services: { web: { root: 'web' } },
          daemons: { heartbeat: { ...daemon, bindings: [apiBinding] } },
        });
        expect(error?.code).toBe('INVALID_DAEMON');
        expect(error?.message).toBe(
          'Daemon "heartbeat" declares a binding to unknown service "api". Add "api" to `services` or fix the binding.'
        );
      });

      it('rejects a binding to another daemon', () => {
        const error = validate({
          daemons: {
            api: daemon,
            heartbeat: { ...daemon, bindings: [apiBinding] },
          },
        });
        expect(error?.code).toBe('INVALID_DAEMON');
      });

      it('rejects two bindings that write the same environment variable', () => {
        const error = validate({
          services: { api: { root: 'api' }, web: { root: 'web' } },
          daemons: {
            heartbeat: {
              ...daemon,
              bindings: [apiBinding, { ...apiBinding, service: 'web' }],
            },
          },
        });
        expect(error?.message).toBe(
          'Daemon "heartbeat" declares more than one binding for the environment variable "API_URL".'
        );
      });

      it('rejects a binding with an unsupported format', () => {
        const error = validate({
          services: { api: { root: 'api' } },
          daemons: {
            heartbeat: {
              ...daemon,
              bindings: [{ ...apiBinding, format: 'host' }],
            },
          },
        });
        expect(error?.code).toBe('INVALID_VERCEL_CONFIG');
      });
    });

    it('rejects bindings to daemons', () => {
      expect(
        validate({
          daemons: { heartbeat: daemon },
          services: {
            web: {
              root: 'web',
              bindings: [{ service: 'heartbeat', format: 'url', env: 'URL' }],
            },
          },
        })?.message
      ).toBe(
        'Service "web" cannot bind to daemon "heartbeat" because daemons do not receive traffic.'
      );
    });

    it.each([
      {
        rewrites: [{ source: '/(.*)', destination: { service: 'heartbeat' } }],
      },
      { routes: [{ src: '/(.*)', destination: { service: 'heartbeat' } }] },
      {
        services: {
          web: {
            root: 'web',
            routes: [{ src: '/(.*)', destination: { service: 'heartbeat' } }],
          },
        },
      },
      {
        services: {
          web: {
            root: 'web',
            rewrites: [
              { source: '/(.*)', destination: { service: 'heartbeat' } },
            ],
          },
        },
      },
    ])('rejects traffic routed to daemons: %j', extra => {
      const error = validate({ daemons: { heartbeat: daemon }, ...extra });
      expect(error?.code).toBe('INVALID_DAEMON');
      expect(error?.message).toBe(
        'Rewrites and routes cannot target daemon "heartbeat" because daemons do not receive traffic.'
      );
    });
  });

  // Regression test for honoring the env var when it is set *after* this module
  // is imported: `validateConfig` (and therefore `@vercel/build-utils`' functions
  // schema) is imported at the top of this file, before the env var below is ever
  // set. The gate must still take effect, which only works if the validator reads
  // the env var at validation time instead of baking the bound in at module load.
  describe('VERCEL_CLI_SKIP_MAX_DURATION_LIMIT', () => {
    const ENV = 'VERCEL_CLI_SKIP_MAX_DURATION_LIMIT';

    afterEach(() => {
      delete process.env[ENV];
    });

    const configWith = (maxDuration: number) =>
      ({ functions: { 'api/*.js': { maxDuration } } }) satisfies Parameters<
        typeof validateConfig
      >[0];

    it('rejects maxDuration above the default 3600s bound when unset', () => {
      const error = validateConfig(configWith(3700));
      expect(error).not.toBeNull();
      expect(error?.message).toMatch(/3600/);
    });

    it('allows maxDuration above 3600s when set to "1" (defers to the server)', () => {
      process.env[ENV] = '1';
      expect(validateConfig(configWith(3600))).toBeNull();
      expect(validateConfig(configWith(3700))).toBeNull();
    });

    it('still enforces the lower bound and integer check when skipped', () => {
      process.env[ENV] = '1';
      expect(validateConfig(configWith(0))).not.toBeNull();
      expect(validateConfig(configWith(1.5))).not.toBeNull();
    });

    it('re-applies the 3600s bound once the variable is unset again', () => {
      process.env[ENV] = '1';
      expect(validateConfig(configWith(3700))).toBeNull();
      delete process.env[ENV];
      expect(validateConfig(configWith(3700))).not.toBeNull();
    });
  });

  it('should not error with experimentalServices mount config', async () => {
    const config = {
      experimentalServices: {
        frontend: {
          framework: 'nextjs',
          mount: '/',
        },
        api: {
          entrypoint: 'api/index.ts',
          mount: {
            path: '/api',
            subdomain: 'api',
          },
        },
        docs: {
          framework: 'nextjs',
          mount: {
            subdomain: 'docs',
          },
        },
      },
    } satisfies Parameters<typeof validateConfig>[0];
    const error = validateConfig(config);
    expect(error).toBeNull();
  });

  it('should validate the `services` property', () => {
    const error = validateConfig({
      services: {
        frontend: {
          framework: 'nextjs',
          mount: '/',
        },
      },
    } as any);
    expect(error).not.toBeNull();
  });

  it('should allow strict affinity outside a service', () => {
    const error = validateConfig({
      functions: {
        'api/test.js': {
          affinity: { mode: 'strict' },
        },
      },
    });
    expect(error).toBeNull();
  });

  it('should reject strict affinity with the all function region', () => {
    const error = validateConfig({
      functions: {
        'api/test.js': {
          affinity: { mode: 'strict' },
          regions: ['all'],
        },
      },
    });
    expect(error?.code).toBe('INVALID_FUNCTION_AFFINITY_REGIONS');
  });

  it('should reject strict affinity with multiple project function regions', () => {
    const error = validateConfig({
      functions: {
        'api/test.js': {
          affinity: { mode: 'strict' },
          regions: ['iad1', 'sfo1'],
        },
      },
    });
    expect(error?.code).toBe('INVALID_FUNCTION_AFFINITY_REGIONS');
  });

  it.each([
    'services',
    'experimentalServicesV2',
  ] as const)('should reject strict affinity with multiple function regions in `%s`', configKey => {
    const error = validateConfig({
      [configKey]: {
        api: {
          root: 'api',
          functions: {
            'test.js': {
              affinity: { mode: 'strict' },
              regions: ['iad1', 'sfo1'],
            },
          },
        },
      },
    });
    expect(error?.code).toBe('INVALID_FUNCTION_AFFINITY_REGIONS');
  });

  it('should allow strict affinity to inherit multiple project regions', () => {
    const error = validateConfig({
      regions: ['iad1', 'sfo1'],
      functions: {
        'api/test.js': {
          affinity: { mode: 'strict' },
        },
      },
    });
    expect(error).toBeNull();
  });

  it.each([
    'services',
    'experimentalServicesV2',
  ] as const)('should reject invalid service names in `%s`', configKey => {
    for (const name of ['Bad', '1api', 'api.service', 'api_', 'api-']) {
      const error = validateConfig({
        [configKey]: {
          [name]: {
            root: 'api',
          },
        },
      } as any);

      expect(error).not.toBeNull();
    }
  });

  it.each([
    'services',
    'experimentalServicesV2',
  ] as const)('should reject service names longer than 64 characters in `%s`', configKey => {
    const error = validateConfig({
      [configKey]: {
        ['a'.repeat(65)]: {
          root: 'api',
        },
      },
    } as any);

    expect(error).not.toBeNull();
  });

  it.each([
    'services',
    'experimentalServicesV2',
  ] as const)('should accept service names matching the API schema in `%s`', configKey => {
    const error = validateConfig({
      [configKey]: {
        ['a'.repeat(64)]: {
          root: 'api',
        },
        my_service: {
          root: 'worker',
        },
        'my-service': {
          root: 'web',
        },
        'api-v2': {
          root: 'api-v2',
        },
        web1: {
          root: 'web1',
        },
      },
    } as any);

    expect(error).toBeNull();
  });

  it('should reject invalid `experimentalServicesV2` service binding names', () => {
    const error = validateConfig({
      experimentalServicesV2: {
        web: {
          root: 'web',
          bindings: [
            { type: 'service', service: 'Api', format: 'url', env: 'API_URL' },
          ],
        },
      },
    } as any);

    expect(error).not.toBeNull();
  });

  it('should not error with experimentalServices static schedule arrays', () => {
    const error = validateConfig({
      experimentalServices: {
        cleanup: {
          type: 'job',
          trigger: 'schedule',
          runtime: 'python',
          entrypoint: 'jobs/cleanup.py',
          schedule: ['0 0 * * *', '0 12 * * *'],
        },
      },
    } satisfies Parameters<typeof validateConfig>[0]);
    expect(error).toBeNull();
  });

  it('should reject dynamic schedules inside experimentalServices schedule arrays', () => {
    const error = validateConfig({
      experimentalServices: {
        cleanup: {
          type: 'job',
          trigger: 'schedule',
          runtime: 'python',
          entrypoint: 'jobs/cleanup.py',
          schedule: ['<dynamic>'],
        },
      },
    } satisfies Parameters<typeof validateConfig>[0]);
    expect(error).not.toBeNull();
  });

  it('should not error with experimentalServices dynamic schedule string', () => {
    const error = validateConfig({
      experimentalServices: {
        cleanup: {
          type: 'job',
          trigger: 'schedule',
          runtime: 'python',
          entrypoint: 'jobs/cleanup.py',
          schedule: '<dynamic>',
        },
      },
    } satisfies Parameters<typeof validateConfig>[0]);
    expect(error).toBeNull();
  });

  it('should not error with legacy cron service type', () => {
    const error = validateConfig({
      experimentalServices: {
        cleanup: {
          type: 'cron',
          entrypoint: 'cleanup.py',
          schedule: '0 0 * * *',
        },
      },
    } satisfies Parameters<typeof validateConfig>[0]);
    expect(error).toBeNull();
  });

  it('should not error with schedule-triggered job services', () => {
    const error = validateConfig({
      experimentalServices: {
        cleanup: {
          type: 'job',
          trigger: 'schedule',
          entrypoint: 'cleanup.py',
          schedule: '0 0 * * *',
        },
      },
    } satisfies Parameters<typeof validateConfig>[0]);
    expect(error).toBeNull();
  });

  it('should not error with queue-triggered job services using topic objects', () => {
    const error = validateConfig({
      experimentalServices: {
        processor: {
          type: 'job',
          trigger: 'queue',
          entrypoint: 'worker.py',
          topics: [
            {
              topic: 'orders',
              retryAfterSeconds: 10,
              initialDelaySeconds: 5,
            },
          ],
        },
      },
    } satisfies Parameters<typeof validateConfig>[0]);
    expect(error).toBeNull();
  });

  it('should not error with workflow-triggered job services', () => {
    const error = validateConfig({
      experimentalServices: {
        workflow: {
          type: 'job',
          trigger: 'workflow',
          entrypoint: 'src/workflow.ts',
        },
      },
    } satisfies Parameters<typeof validateConfig>[0]);
    expect(error).toBeNull();
  });

  it('should reject unsupported beat config for job services', () => {
    const error = validateConfig({
      experimentalServices: {
        processor: {
          type: 'job',
          trigger: 'queue',
          entrypoint: 'worker.py',
          topics: ['orders'],
          beat: {
            schedule: '0 * * * *',
          },
        } as any,
      },
    });
    expect(error).not.toBeNull();
  });

  it('should not error with builds and routes', async () => {
    const config = {
      builds: [{ src: 'api/index.js', use: '@vercel/node' }],
      routes: [{ src: '/(.*)', dest: '/api/index.js' }],
    };
    const error = validateConfig(config);
    expect(error).toBeNull();
  });

  it('should error with invalid rewrites due to additional property and offer suggestion', async () => {
    const error = validateConfig({
      // @ts-ignore
      rewrites: [{ src: '/(.*)', dest: '/api/index.js' }],
    });
    expect(error!.message).toEqual(
      'Invalid vercel.json - `rewrites[0]` should NOT have additional property `src`. Did you mean `source`?'
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#rewrites'
    );
  });

  it('should not error with routes using source and destination aliases', async () => {
    const error = validateConfig({
      // @ts-expect-error - testing runtime alias support (source/destination accepted by schema, converted to src/dest at runtime)
      routes: [{ source: '/(.*)', destination: '/api/index.js' }],
    });
    expect(error).toBeNull();
  });

  it('should not error with routes using source, destination, and statusCode aliases', async () => {
    const error = validateConfig({
      routes: [
        // @ts-expect-error - testing runtime alias support (source/destination/statusCode accepted by schema, converted at runtime)
        { source: '/(.*)', destination: '/api/index.js', statusCode: 200 },
      ],
    });
    expect(error).toBeNull();
  });

  it('should error with invalid routes array type', async () => {
    const error = validateConfig({
      // @ts-ignore
      routes: { src: '/(.*)', dest: '/api/index.js' },
    });
    expect(error!.message).toEqual(
      'Invalid vercel.json - `routes` should be array.'
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#routes'
    );
  });

  it('should error with invalid redirects array object', async () => {
    const error = validateConfig({
      redirects: [
        // @ts-ignore
        {
          /* intentionally empty */
        },
      ],
    });
    expect(error!.message).toEqual(
      'Invalid vercel.json - `redirects[0]` missing required property `source`.'
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#redirects'
    );
  });

  it('should error with invalid redirects.permanent poperty', async () => {
    const error = validateConfig({
      // @ts-ignore
      redirects: [{ source: '/', destination: '/go', permanent: 'yes' }],
    });
    expect(error!.message).toEqual(
      'Invalid vercel.json - `redirects[0].permanent` should be boolean.'
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#redirects'
    );
  });

  it('should error with invalid cleanUrls type', async () => {
    const error = validateConfig({
      // @ts-ignore
      cleanUrls: 'true',
    });
    expect(error!.message).toEqual(
      'Invalid vercel.json - `cleanUrls` should be boolean.'
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#cleanurls'
    );
  });

  it('should error with invalid trailingSlash type', async () => {
    const error = validateConfig({
      // @ts-ignore
      trailingSlash: [true],
    });
    expect(error!.message).toEqual(
      'Invalid vercel.json - `trailingSlash` should be boolean.'
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#trailingslash'
    );
  });

  it('should error with invalid headers property', async () => {
    const error = validateConfig({
      // @ts-ignore
      headers: [{ 'Content-Type': 'text/html' }],
    });
    expect(error!.message).toEqual(
      'Invalid vercel.json - `headers[0]` should NOT have additional property `Content-Type`. Please remove it.'
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#headers'
    );
  });

  it('should error with invalid headers.source type', async () => {
    const error = validateConfig({
      // @ts-ignore
      headers: [{ source: [{ 'Content-Type': 'text/html' }] }],
    });
    expect(error!.message).toEqual(
      'Invalid vercel.json - `headers[0].source` should be string.'
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#headers'
    );
  });

  it('should error with invalid headers additional property', async () => {
    const error = validateConfig({
      // @ts-ignore
      headers: [{ source: '/', stuff: [{ 'Content-Type': 'text/html' }] }],
    });
    expect(error!.message).toEqual(
      'Invalid vercel.json - `headers[0]` should NOT have additional property `stuff`. Please remove it.'
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#headers'
    );
  });

  it('should error with invalid headers wrong nested headers type', async () => {
    const error = validateConfig({
      // @ts-ignore
      headers: [{ source: '/', headers: [{ 'Content-Type': 'text/html' }] }],
    });
    expect(error!.message).toEqual(
      'Invalid vercel.json - `headers[0].headers[0]` should NOT have additional property `Content-Type`. Please remove it.'
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#headers'
    );
  });

  it('should error with invalid headers wrong nested headers additional property', async () => {
    const error = validateConfig({
      headers: [
        // @ts-ignore
        { source: '/', headers: [{ key: 'Content-Type', val: 'text/html' }] },
      ],
    });
    expect(error!.message).toEqual(
      'Invalid vercel.json - `headers[0].headers[0]` should NOT have additional property `val`. Please remove it.'
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#headers'
    );
  });

  it('should error with too many redirects', async () => {
    const error = validateConfig({
      redirects: Array.from({ length: 5000 }).map((_, i) => ({
        source: `/${i}`,
        destination: `/v/${i}`,
      })),
    });
    expect(error!.message).toEqual(
      'Invalid vercel.json - `redirects` should NOT have more than 2048 items.'
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#redirects'
    );
  });

  it('should error with too many nested headers', async () => {
    const error = validateConfig({
      headers: [
        {
          source: '/',
          headers: [{ key: `x-id`, value: `123` }],
        },
        {
          source: '/too-many',
          headers: Array.from({ length: 5000 }).map((_, i) => ({
            key: `${i}`,
            value: `${i}`,
          })),
        },
      ],
    });
    expect(error!.message).toEqual(
      'Invalid vercel.json - `headers[1].headers` should NOT have more than 1024 items.'
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#headers'
    );
  });

  it('should error with too low memory value', async () => {
    const error = validateConfig({
      functions: {
        'api/test.js': {
          memory: 127,
        },
      },
    });
    expect(error!.message).toEqual(
      "Invalid vercel.json - `functions['api/test.js'].memory` should be >= 128."
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#functions'
    );
  });

  it('should error with too high memory value', async () => {
    const error = validateConfig({
      functions: {
        'api/test.js': {
          memory: 10241,
        },
      },
    });
    expect(error!.message).toEqual(
      "Invalid vercel.json - `functions['api/test.js'].memory` should be <= 10240."
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#functions'
    );
  });

  it('should not error with valid function regions', async () => {
    const error = validateConfig({
      functions: {
        'api/test.js': {
          regions: ['sfo1', 'iad1'],
        },
      },
    });
    expect(error).toBeNull();
  });

  it('should error with invalid function regions type', async () => {
    const error = validateConfig({
      functions: {
        'api/test.js': {
          // @ts-ignore
          regions: 'iad1',
        },
      },
    });
    expect(error!.message).toEqual(
      "Invalid vercel.json - `functions['api/test.js'].regions` should be array."
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#functions'
    );
  });

  it('should not error with valid functionFailoverRegions', async () => {
    const error = validateConfig({
      functions: {
        'api/test.js': {
          functionFailoverRegions: ['dub1', 'fra1'],
        },
      },
    });
    expect(error).toBeNull();
  });

  it('should error with invalid functionFailoverRegions type', async () => {
    const error = validateConfig({
      functions: {
        'api/test.js': {
          // @ts-ignore
          functionFailoverRegions: 'dub1',
        },
      },
    });
    expect(error!.message).toEqual(
      "Invalid vercel.json - `functions['api/test.js'].functionFailoverRegions` should be array."
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#functions'
    );
  });

  it('should error with "functions" and "builds"', async () => {
    const error = validateConfig({
      builds: [
        {
          src: 'index.html',
          use: '@vercel/static',
        },
      ],
      functions: {
        'api/test.js': {
          memory: 1024,
        },
      },
    });
    expect(error!.message).toEqual(
      'The `functions` property cannot be used in conjunction with the `builds` property. Please remove one of them.'
    );

    expect(error!.link).toEqual('https://vercel.link/functions-and-builds');
  });

  it('should error when crons have missing schedule', () => {
    const error = validateConfig({
      // @ts-ignore
      crons: [{ path: '/api/test.js' }],
    });
    expect(error!.message).toEqual(
      'Invalid vercel.json - `crons[0]` missing required property `schedule`.'
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#crons'
    );
  });

  it('should error when crons have missing path', () => {
    const error = validateConfig({
      // @ts-ignore
      crons: [{ schedule: '* * * * *' }],
    });
    expect(error!.message).toEqual(
      'Invalid vercel.json - `crons[0]` missing required property `path`.'
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#crons'
    );
  });

  it('should error when path is too long', () => {
    const error = validateConfig({
      crons: [{ path: '/' + 'x'.repeat(512), schedule: '* * * * *' }],
    });
    expect(error!.message).toEqual(
      'Invalid vercel.json - `crons[0].path` should NOT be longer than 512 characters.'
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#crons'
    );
  });

  it('should error when schedule is too long', () => {
    const error = validateConfig({
      crons: [{ path: '/', schedule: '*'.repeat(257) }],
    });
    expect(error!.message).toEqual(
      'Invalid vercel.json - `crons[0].schedule` should NOT be longer than 256 characters.'
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#crons'
    );
  });

  it('should error when path is empty', () => {
    const error = validateConfig({
      crons: [{ path: '', schedule: '* * * * *' }],
    });
    expect(error!.message).toEqual(
      'Invalid vercel.json - `crons[0].path` should NOT be shorter than 1 characters.'
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#crons'
    );
  });

  it('should error when schedule is too short', () => {
    const error = validateConfig({
      crons: [{ path: '/', schedule: '* * * * ' }],
    });
    expect(error!.message).toEqual(
      'Invalid vercel.json - `crons[0].schedule` should NOT be shorter than 9 characters.'
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#crons'
    );
  });

  it("should error when path doesn't start with `/`", () => {
    const error = validateConfig({
      crons: [{ path: 'api/cron', schedule: '* * * * *' }],
    });
    expect(error!.message).toEqual(
      'Invalid vercel.json - `crons[0].path` should match pattern "^/.*".'
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#crons'
    );
  });

  it.each([
    'x86_64',
    'arm64',
  ] as const)('should not error with valid architecture: %s', architecture => {
    const error = validateConfig({
      functions: {
        'api/user.go': { architecture, memory: 128, maxDuration: 5 },
      },
    });
    expect(error).toBeNull();
  });

  it('should error with invalid architecture', () => {
    const error = validateConfig({
      functions: {
        // @ts-ignore
        'api/user.go': { architecture: 'invalid', memory: 128, maxDuration: 5 },
      },
    });
    expect(error!.message).toEqual(
      "Invalid vercel.json - `functions['api/user.go'].architecture` should be equal to one of the allowed values."
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#functions'
    );
  });

  it('should not error with stable triggers', () => {
    const error = validateConfig({
      functions: {
        'api/webhook.js': {
          triggers: [{ type: 'queue/v2beta', topic: 'user-events' }],
        },
      },
    });
    expect(error).toBeNull();
  });

  it('should validate stable triggers with the experimentalTriggers schema', () => {
    const error = validateConfig({
      functions: {
        // @ts-ignore
        'api/test.js': { triggers: 'invalid' },
      },
    });
    expect(error!.message).toEqual(
      "Invalid vercel.json - `functions['api/test.js'].triggers` should be array."
    );
  });

  it.each([
    {
      name: 'functions',
      config: {
        functions: {
          'api/a.js': {
            triggers: [{ type: 'schedule/v1beta' as const }],
            experimentalTriggers: [{ type: 'schedule/v1beta' as const }],
          },
        },
      },
      path: 'functions["api/a.js"]',
    },
    {
      name: 'service functions',
      config: {
        services: {
          web: {
            root: 'web',
            functions: {
              'api/a.js': {
                triggers: [{ type: 'schedule/v1beta' as const }],
                experimentalTriggers: [{ type: 'schedule/v1beta' as const }],
              },
            },
          },
        },
      },
      path: 'services.web.functions["api/a.js"]',
    },
  ])('should error when $name set both triggers and experimentalTriggers', ({
    config,
    path,
  }) => {
    const error = validateConfig(config);
    expect(error!.code).toEqual('INVALID_FUNCTION_TRIGGERS');
    expect(error!.message).toEqual(
      `Invalid vercel.json - \`${path}\` cannot set both \`triggers\` and \`experimentalTriggers\`. Remove \`experimentalTriggers\`.`
    );
  });

  it('should not error with valid experimentalTriggers', () => {
    const error = validateConfig({
      functions: {
        'api/webhook.js': {
          experimentalTriggers: [
            {
              type: 'queue/v1beta',
              topic: 'user-events',
              consumer: 'webhook-processors',
              maxDeliveries: 3,
              retryAfterSeconds: 10,
              initialDelaySeconds: 0,
              maxConcurrency: 5,
            },
          ],
        },
      },
    });
    expect(error).toBeNull();
  });

  it('should not error with minimal experimentalTriggers configuration', () => {
    const error = validateConfig({
      functions: {
        'api/trigger.js': {
          experimentalTriggers: [
            {
              type: 'queue/v1beta',
              topic: 'test-topic',
              consumer: 'test-consumer',
            },
          ],
        },
      },
    });
    expect(error).toBeNull();
  });

  it('should error with invalid experimentalTriggers type', () => {
    const error = validateConfig({
      functions: {
        // @ts-ignore
        'api/test.js': { experimentalTriggers: 'invalid' },
      },
    });
    expect(error!.message).toEqual(
      "Invalid vercel.json - `functions['api/test.js'].experimentalTriggers` should be array."
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#functions'
    );
  });

  it('should error with invalid type', () => {
    const error = validateConfig({
      functions: {
        'api/test.js': {
          experimentalTriggers: [
            {
              // @ts-ignore - Intentionally testing invalid type for runtime validation
              type: 'invalid.type',
              topic: 'test-topic',
              consumer: 'test-consumer',
            },
          ],
        },
      },
    });
    expect(error!.message).toEqual(
      "Invalid vercel.json - `functions['api/test.js'].experimentalTriggers[0].type` should be equal to constant."
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#functions'
    );
  });

  it('should error with missing type', () => {
    const error = validateConfig({
      functions: {
        'api/test.js': {
          experimentalTriggers: [
            // @ts-expect-error - Testing missing required property
            {
              topic: 'test-topic',
              consumer: 'test-consumer',
            },
          ],
        },
      },
    });
    expect(error!.message).toEqual(
      "Invalid vercel.json - `functions['api/test.js'].experimentalTriggers[0]` missing required property `type`."
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#functions'
    );
  });

  it('should error with missing topic', () => {
    const error = validateConfig({
      functions: {
        'api/test.js': {
          experimentalTriggers: [
            // @ts-expect-error - Testing missing required property
            {
              type: 'queue/v1beta',
              consumer: 'test-consumer',
            },
          ],
        },
      },
    });
    expect(error!.message).toEqual(
      "Invalid vercel.json - `functions['api/test.js'].experimentalTriggers[0]` missing required property `topic`."
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#functions'
    );
  });

  it('should error with missing consumer', () => {
    const error = validateConfig({
      functions: {
        'api/test.js': {
          experimentalTriggers: [
            // @ts-expect-error - Testing missing required property
            {
              type: 'queue/v1beta',
              topic: 'test-topic',
            },
          ],
        },
      },
    });
    expect(error!.message).toEqual(
      "Invalid vercel.json - `functions['api/test.js'].experimentalTriggers[0]` missing required property `consumer`."
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#functions'
    );
  });

  it('should error with invalid maxDeliveries type', () => {
    const error = validateConfig({
      functions: {
        'api/test.js': {
          experimentalTriggers: [
            {
              type: 'queue/v1beta',
              topic: 'test-topic',
              consumer: 'test-consumer',
              // @ts-expect-error - Testing invalid maxDeliveries type
              maxDeliveries: 'three',
            },
          ],
        },
      },
    });
    expect(error!.message).toEqual(
      "Invalid vercel.json - `functions['api/test.js'].experimentalTriggers[0].maxDeliveries` should be number."
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#functions'
    );
  });

  it('should error with invalid maxDeliveries value', () => {
    const error = validateConfig({
      functions: {
        'api/test.js': {
          experimentalTriggers: [
            {
              type: 'queue/v1beta',
              topic: 'test-topic',
              consumer: 'test-consumer',
              maxDeliveries: 0,
            },
          ],
        },
      },
    });
    expect(error!.message).toEqual(
      "Invalid vercel.json - `functions['api/test.js'].experimentalTriggers[0].maxDeliveries` should be >= 1."
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#functions'
    );
  });

  it('should error with zero retryAfterSeconds', () => {
    const error = validateConfig({
      functions: {
        'api/test.js': {
          experimentalTriggers: [
            {
              type: 'queue/v1beta',
              topic: 'test-topic',
              consumer: 'test-consumer',
              retryAfterSeconds: 0,
            },
          ],
        },
      },
    });
    expect(error!.message).toEqual(
      "Invalid vercel.json - `functions['api/test.js'].experimentalTriggers[0].retryAfterSeconds` should be > 0."
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#functions'
    );
  });

  it('should error with negative initialDelaySeconds', () => {
    const error = validateConfig({
      functions: {
        'api/test.js': {
          experimentalTriggers: [
            {
              type: 'queue/v1beta',
              topic: 'test-topic',
              consumer: 'test-consumer',
              initialDelaySeconds: -1,
            },
          ],
        },
      },
    });
    expect(error!.message).toEqual(
      "Invalid vercel.json - `functions['api/test.js'].experimentalTriggers[0].initialDelaySeconds` should be >= 0."
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#functions'
    );
  });

  it('should allow zero initialDelaySeconds', () => {
    const error = validateConfig({
      functions: {
        'api/test.js': {
          experimentalTriggers: [
            {
              type: 'queue/v1beta',
              topic: 'test-topic',
              consumer: 'test-consumer',
              initialDelaySeconds: 0,
            },
          ],
        },
      },
    });
    expect(error).toBeNull();
  });

  it('should error with invalid maxConcurrency type', () => {
    const error = validateConfig({
      functions: {
        'api/test.js': {
          experimentalTriggers: [
            {
              type: 'queue/v1beta',
              topic: 'test-topic',
              consumer: 'test-consumer',
              // @ts-expect-error - Testing invalid maxConcurrency type
              maxConcurrency: 'five',
            },
          ],
        },
      },
    });
    expect(error!.message).toEqual(
      "Invalid vercel.json - `functions['api/test.js'].experimentalTriggers[0].maxConcurrency` should be number."
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#functions'
    );
  });

  it('should error with invalid maxConcurrency value', () => {
    const error = validateConfig({
      functions: {
        'api/test.js': {
          experimentalTriggers: [
            {
              type: 'queue/v1beta',
              topic: 'test-topic',
              consumer: 'test-consumer',
              maxConcurrency: 0,
            },
          ],
        },
      },
    });
    expect(error!.message).toEqual(
      "Invalid vercel.json - `functions['api/test.js'].experimentalTriggers[0].maxConcurrency` should be >= 1."
    );
    expect(error!.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#functions'
    );
  });

  it('should allow supportsCancellation boolean', () => {
    const error = validateConfig({
      functions: {
        'api/test.js': {
          supportsCancellation: true,
        },
      },
    });
    expect(error).toBeNull();
  });

  it('should allow strict function affinity', () => {
    const error = validateConfig({
      services: {
        api: {
          root: 'api',
          functions: {
            'test.js': {
              affinity: { mode: 'strict' },
            },
          },
        },
      },
    });
    expect(error).toBeNull();
  });

  it.each([
    {},
    { mode: 'loose' },
    { mode: 'strict', extra: true },
  ])('should reject invalid function affinity %o', affinity => {
    const error = validateConfig({
      functions: {
        'api/test.js': {
          affinity: affinity as any,
        },
      },
    });
    expect(error).not.toBeNull();
  });

  it('should error with invalid supportsCancellation type', () => {
    const error = validateConfig({
      functions: {
        'api/test.js': {
          supportsCancellation: 'true' as any,
        },
      },
    });
    expect(error?.message).toMatch(
      "Invalid vercel.json - `functions['api/test.js'].supportsCancellation` should be boolean."
    );
    expect(error?.link).toEqual(
      'https://vercel.com/docs/concepts/projects/project-configuration#functions'
    );
  });

  describe('queue/v2beta', () => {
    it('should allow valid v2beta trigger without consumer', () => {
      const error = validateConfig({
        functions: {
          'api/test.js': {
            experimentalTriggers: [
              {
                type: 'queue/v2beta',
                topic: 'test-topic',
              },
            ],
          },
        },
      });
      expect(error).toBeNull();
    });

    it('should allow v2beta trigger with optional fields', () => {
      const error = validateConfig({
        functions: {
          'api/test.js': {
            experimentalTriggers: [
              {
                type: 'queue/v2beta',
                topic: 'test-topic',
                maxDeliveries: 3,
                retryAfterSeconds: 10,
                initialDelaySeconds: 60,
                maxConcurrency: 5,
              },
            ],
          },
        },
      });
      expect(error).toBeNull();
    });

    it('should error when v2beta has consumer field', () => {
      const error = validateConfig({
        functions: {
          'api/test.js': {
            experimentalTriggers: [
              {
                type: 'queue/v2beta',
                topic: 'test-topic',
                consumer: 'should-not-be-here',
              } as any,
            ],
          },
        },
      });
      expect(error).not.toBeNull();
      expect(error!.link).toEqual(
        'https://vercel.com/docs/concepts/projects/project-configuration#functions'
      );
    });

    it('should error when v2beta has missing topic', () => {
      const error = validateConfig({
        functions: {
          'api/test.js': {
            experimentalTriggers: [
              {
                type: 'queue/v2beta',
              } as any,
            ],
          },
        },
      });
      expect(error).not.toBeNull();
      expect(error!.link).toEqual(
        'https://vercel.com/docs/concepts/projects/project-configuration#functions'
      );
    });

    it('should error when v2beta has invalid maxDeliveries', () => {
      const error = validateConfig({
        functions: {
          'api/test.js': {
            experimentalTriggers: [
              {
                type: 'queue/v2beta',
                topic: 'test-topic',
                maxDeliveries: 0,
              },
            ],
          },
        },
      });
      expect(error).not.toBeNull();
      expect(error!.link).toEqual(
        'https://vercel.com/docs/concepts/projects/project-configuration#functions'
      );
    });
  });

  describe('publishContainerImages', () => {
    it.each([
      true,
      false,
    ])('accepts top-level publishContainerImages = %s', publishContainerImages => {
      expect(validateConfig({ publishContainerImages })).toBeNull();
    });

    it.each([
      'true',
      1,
      null,
    ])('rejects non-boolean top-level publishContainerImages (%j)', publishContainerImages => {
      const error = validateConfig({
        publishContainerImages,
      } as unknown as Parameters<typeof validateConfig>[0]);
      expect(error).not.toBeNull();
      expect(error!.message).toContain('publishContainerImages');
    });

    it.each([
      true,
      false,
    ])('accepts services.<name>.publishContainerImages = %s', publishContainerImages => {
      expect(
        validateConfig({
          services: {
            api: {
              root: 'api',
              runtime: 'container',
              entrypoint: 'Dockerfile',
              publishContainerImages,
            },
          },
        })
      ).toBeNull();
    });

    it('rejects non-boolean services.<name>.publishContainerImages', () => {
      const error = validateConfig({
        services: {
          api: {
            root: 'api',
            publishContainerImages: 'true',
          },
        },
      } as unknown as Parameters<typeof validateConfig>[0]);
      expect(error).not.toBeNull();
      expect(error!.message).toContain('publishContainerImages');
    });

    it.each([
      true,
      false,
    ])('accepts schedules.<name>.publishContainerImages = %s on a command schedule', publishContainerImages => {
      expect(
        validateConfig({
          schedules: {
            nightly: {
              schedule: '0 0 * * *',
              root: 'jobs',
              entrypoint: 'Dockerfile',
              run: ['/job'],
              publishContainerImages,
            },
          },
        })
      ).toBeNull();
    });

    it.each([
      ['path schedule', { schedule: '0 0 * * *', path: '/api/nightly' }],
      ['function schedule', { schedule: '0 0 * * *', function: 'job.py' }],
      ['topic schedule', { schedule: '0 0 * * *', topic: 'jobs' }],
      [
        'python schedule',
        { root: 'jobs', entrypoint: 'jobs.tasks', runtime: 'python' },
      ],
      [
        'node schedule',
        { root: 'jobs', entrypoint: 'cleanup.ts', runtime: 'node' },
      ],
    ])('rejects schedules.<name>.publishContainerImages on a %s', (_, schedule) => {
      const error = validateConfig({
        schedules: {
          nightly: { ...schedule, publishContainerImages: true },
        },
      } as unknown as Parameters<typeof validateConfig>[0]);
      expect(error?.code).toBe('INVALID_SCHEDULE_COMMAND');
      expect(error?.message).toBe(
        'Invalid vercel.json - `schedules.nightly.publishContainerImages` is only valid with `run`, because only a schedule with `run` builds an image from a Dockerfile. Remove `schedules.nightly.publishContainerImages`.'
      );
    });

    it('rejects schedules.<name>.publishContainerImages on a prebuilt image schedule', () => {
      const error = validateConfig({
        schedules: {
          nightly: {
            schedule: '0 0 * * *',
            image: 'vcr.vercel.com/acme/shop/cli:v1',
            run: ['/job'],
            publishContainerImages: true,
          },
        },
      } as unknown as Parameters<typeof validateConfig>[0]);
      expect(error?.code).toBe('INVALID_SCHEDULE_COMMAND');
      expect(error?.message).toBe(
        'Invalid vercel.json - `schedules.nightly.publishContainerImages` cannot be used with `image`, because a prebuilt image is not built from a Dockerfile. Remove `schedules.nightly.publishContainerImages`.'
      );
    });

    it('rejects non-boolean schedules.<name>.publishContainerImages', () => {
      const error = validateConfig({
        schedules: {
          nightly: {
            schedule: '0 0 * * *',
            root: 'jobs',
            entrypoint: 'Dockerfile',
            run: ['/job'],
            publishContainerImages: 'true',
          },
        },
      } as unknown as Parameters<typeof validateConfig>[0]);
      expect(error).not.toBeNull();
      expect(error!.message).toContain('publishContainerImages');
    });
  });

  describe('queue/v1 function markers', () => {
    const marker = { type: 'queue/v1' } as const;

    const triggerKeys = ['triggers', 'experimentalTriggers'] as const;

    it.each(triggerKeys)('requires a bare marker in %s', key => {
      const validate = (trigger: typeof marker) =>
        validateConfig({
          functions: { 'api/worker.ts': { [key]: [trigger] } },
        });
      expect(validate(marker)).toBeNull();
      for (const extra of [
        { topic: 'orders', consumer: 'worker' },
        { initialDelaySeconds: 0 },
        { retryAfterSeconds: 1 },
      ]) {
        expect(validate({ ...marker, ...extra })).not.toBeNull();
      }
    });

    it.each(
      triggerKeys
    )('reports mixed %s before duplicate consumers at either scope', key => {
      const functions = {
        'worker.ts': {
          [key]: [marker, { type: 'queue/v2beta', topic: 'orders' } as const],
        },
      };
      for (const service of [undefined, 'api']) {
        const config = service
          ? { services: { [service]: { root: 'app', functions } } }
          : { functions };
        const consumer = service ? 'api_7Eworker_Dts' : 'worker_Dts';
        expect(
          validateConfig({
            ...config,
            subscribers: {
              [consumer]: { function: 'worker', service, topics: ['orders'] },
            },
          })
        ).toMatchObject({
          code: 'INVALID_FUNCTION_TRIGGERS',
          message: expect.stringContaining(
            `.${key}\` must contain only one item`
          ),
        });
      }
    });
  });

  describe('subscribers', () => {
    const dockerSub = {
      root: 'workers/docker',
      entrypoint: 'Dockerfile',
      topics: ['jobs'],
    };

    it('accepts function, runtime entrypoint, and Dockerfile entrypoint subscribers', () => {
      expect(
        validateConfig({
          services: { api: { root: 'apps/api' } },
          subscribers: {
            app_Sapi_Sorders_Sroute_Dts: {
              function: 'api/orders',
              service: 'api',
              topics: [
                'orders',
                {
                  topic: 'invoices',
                  maxDeliveries: 1048576,
                  maxConcurrency: 1024,
                },
              ],
            },
            node_sub: {
              root: 'workers/node',
              entrypoint: 'consumer.ts',
              runtime: 'node',
              topics: ['events'],
              bindings: [
                {
                  type: 'service',
                  service: 'api',
                  format: 'url',
                  env: 'API_URL',
                },
              ],
            },
            py_sub: {
              root: 'workers/py',
              entrypoint: 'jobs.consumer',
              runtime: 'python',
            },
            docker_sub: {
              root: 'workers/docker',
              entrypoint: 'Dockerfile#worker',
              command: ['python', 'worker.py'],
              topics: ['jobs'],
            },
          },
        })
      ).toBeNull();
    });

    it('rejects a prefixed subscriber key even when the function is marked', () => {
      expect(
        validateConfig({
          functions: {
            'api/worker.ts': { triggers: [{ type: 'queue/v1' }] },
          },
          subscribers: {
            'function:api/worker.ts': { topics: ['orders'] },
          },
        } as unknown as Parameters<typeof validateConfig>[0])?.code
      ).toBe('INVALID_VERCEL_CONFIG');
    });

    it('limits explicit consumer group names to 256 characters', () => {
      const subscriber = { function: 'api/worker', topics: ['orders'] };
      expect(
        validateConfig({ subscribers: { ['a'.repeat(256)]: subscriber } })
      ).toBeNull();
      expect(
        validateConfig({ subscribers: { ['a'.repeat(257)]: subscriber } })?.code
      ).toBe('INVALID_VERCEL_CONFIG');
    });

    it('requires either a function or an entrypoint', () => {
      expect(
        validateConfig({
          subscribers: { orders: { topics: ['orders'] } },
        } as unknown as Parameters<typeof validateConfig>[0])?.code
      ).toBe('INVALID_VERCEL_CONFIG');
    });

    it('validates function target rules and unknown services', () => {
      expect(
        validateConfig({
          subscribers: {
            orders: { function: 'api/worker', service: 'api', topics: ['a'] },
          },
        })?.code
      ).toBe('SUBSCRIBER_UNKNOWN_SERVICE');
      expect(
        validateConfig({
          subscribers: { orders: { function: 'api/worker' } as any },
        })
      ).not.toBeNull();
      expect(
        validateConfig({
          subscribers: {
            orders: {
              function: 'api/worker',
              topics: ['orders'],
              command: ['node'],
            } as any,
          },
        })
      ).not.toBeNull();
    });

    it.each([
      { retryAfterSeconds: 10 },
      { initialDelaySeconds: 10 },
      { maxConcurrency: 1025 },
      { maxDeliveries: 1048577 },
      { topic: 'orders-*', maxConcurrency: 1 },
    ])('rejects invalid subscriber topic options %j', options => {
      expect(
        validateConfig({
          subscribers: {
            orders: {
              function: 'api/worker',
              topics: [{ topic: 'orders', ...options }],
            },
          },
        })
      ).not.toBeNull();
    });

    it('rejects a consumer group that collides with an HTTP schedule', () => {
      expect(
        validateConfig({
          subscribers: {
            worker: { function: 'api/worker', topics: ['orders'] },
          },
          schedules: {
            worker: { path: '/api/scheduled', schedule: '0 0 * * *' },
          },
        })?.message
      ).toContain('conflicts with a service, daemon, or schedule');
    });

    it('requires service names on entrypoint subscribers and topics on Dockerfile entrypoints', () => {
      expect(
        validateConfig({
          subscribers: { AppWorker: dockerSub },
        })?.code
      ).toBe('INVALID_SUBSCRIBER');
      expect(
        validateConfig({
          subscribers: {
            worker: { root: 'workers', entrypoint: 'Dockerfile' } as any,
          },
        })?.code
      ).toBe('INVALID_SUBSCRIBER');
    });

    it('validates runtime and Dockerfile entrypoints', () => {
      expect(
        validateConfig({
          subscribers: {
            worker: {
              root: 'workers',
              entrypoint: 'consumer.ts',
              runtime: 'node',
              command: ['node', 'consumer.ts'],
            } as any,
          },
        })?.code
      ).toBe('INVALID_SUBSCRIBER_ENTRYPOINT');
      expect(
        validateConfig({
          subscribers: {
            worker: {
              root: 'workers',
              entrypoint: 'jobs/consumer.py',
              runtime: 'python',
            },
          },
        })?.message
      ).toContain('jobs.consumer');
      expect(
        validateConfig({
          subscribers: {
            worker: {
              root: 'workers',
              entrypoint: 'consumer.ts',
              topics: ['jobs'],
            },
          },
        })?.code
      ).toBe('INVALID_SUBSCRIBER_ENTRYPOINT');
      expect(
        validateConfig({
          subscribers: {
            worker: {
              root: 'workers',
              entrypoint: 'Dockerfile#InvalidStage',
              topics: ['jobs'],
            },
          },
        })?.code
      ).toBe('INVALID_SUBSCRIBER_ENTRYPOINT');
    });

    it.each([
      ['orders-*', 'orders-created-*'],
      ['orders-created-*', 'orders-*'],
    ])('rejects overlapping wildcard topics %s and %s', (first, second) => {
      expect(
        validateConfig({
          subscribers: {
            worker: { function: 'api/worker', topics: [first, second] },
          },
        })
      ).toMatchObject({
        code: 'INVALID_SUBSCRIBER',
        message: expect.stringContaining(`overlapping topic "${second}"`),
      });
    });

    it('rejects duplicate or overlapping topics within a subscriber and with legacy triggers', () => {
      expect(
        validateConfig({
          subscribers: {
            worker: {
              function: 'api/worker',
              topics: ['orders-*', 'orders-created'],
            },
          },
        })?.code
      ).toBe('INVALID_SUBSCRIBER');
      expect(
        validateConfig({
          functions: {
            'api/legacy.ts': {
              triggers: [
                {
                  type: 'queue/v1beta',
                  topic: 'orders-created',
                  consumer: 'worker',
                },
              ],
            },
          },
          subscribers: {
            worker: { function: 'api/worker', topics: ['orders-*'] },
          },
        })?.code
      ).toBe('INVALID_SUBSCRIBER');
    });

    it('rejects an explicit subscriber that overlaps a derived queue/v2beta consumer', () => {
      expect(
        validateConfig({
          services: {
            api: {
              root: 'app',
              functions: {
                'jobs/worker.ts': {
                  triggers: [{ type: 'queue/v2beta', topic: 'orders-created' }],
                },
              },
            },
          },
          subscribers: {
            api_7Ejobs_Sworker_Dts: {
              function: 'api/worker',
              topics: ['orders-*'],
            },
          },
        })?.code
      ).toBe('INVALID_SUBSCRIBER');
    });

    it('requires the service binding type on subscriber bindings', () => {
      const subscriber = {
        ...dockerSub,
        bindings: [{ service: 'api', format: 'url', env: 'API_URL' }],
      };
      expect(
        validateConfig({
          services: { api: { root: 'api' } },
          subscribers: { worker: subscriber as unknown as typeof dockerSub },
        })?.message
      ).toContain('type');
    });

    it('rejects name collisions, rewrites, and bindings targeting a subscriber', () => {
      expect(
        validateConfig({
          services: { worker: { root: 'worker' } },
          subscribers: {
            worker: { function: 'api/worker', topics: ['orders'] },
          },
        })?.code
      ).toBe('INVALID_SUBSCRIBER');
      expect(
        validateConfig({
          schedules: {
            worker: {
              schedule: '0 * * * *',
              root: 'jobs',
              entrypoint: 'Dockerfile',
              run: ['node', 'job.js'],
            },
          },
          subscribers: {
            worker: { function: 'api/worker', topics: ['orders'] },
          },
        })?.code
      ).toBe('INVALID_SUBSCRIBER');
      expect(
        validateConfig({
          rewrites: [{ source: '/w', destination: { service: 'worker' } }],
          subscribers: { worker: dockerSub },
        })?.code
      ).toBe('INVALID_SUBSCRIBER');
      expect(
        validateConfig({
          services: {
            api: {
              root: 'api',
              bindings: [{ service: 'worker', format: 'url', env: 'W_URL' }],
            },
          },
          subscribers: { worker: dockerSub },
        })?.code
      ).toBe('INVALID_SUBSCRIBER');
      expect(
        validateConfig({
          subscribers: {
            first: dockerSub,
            second: {
              ...dockerSub,
              bindings: [
                {
                  type: 'service',
                  service: 'first',
                  format: 'url',
                  env: 'FIRST_URL',
                },
              ],
            },
          },
        })?.code
      ).toBe('INVALID_SUBSCRIBER');
    });
  });
});
