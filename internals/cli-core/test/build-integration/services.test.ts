import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs-extra';
import { dirname, join } from 'path';
import {
  type BuilderV2,
  getWriteableDirectory,
  sanitizeConsumerName,
} from '@vercel/build-utils';
import build from '../../src/commands/build';
import { client } from '../mocks/client';
import { defaultProject, useUnknownProject } from '../mocks/project';
import { useTeams } from '../mocks/team';
import { useUser } from '../mocks/user';
import { execSync } from 'child_process';
import * as linkModule from '../../src/util/projects/link';
import { devRouter, getRoutesTypes } from '../../src/util/dev/router';
import { applyRequestTransforms } from '../../src/util/dev/transforms';
import { buildWithFakeBuilders, copyFixture, fixture, flakey } from './helpers';

vi.setConfig({ testTimeout: 6 * 60 * 1000 });

describe.skipIf(flakey)('build (services)', () => {
  beforeEach(() => {
    delete process.env.__VERCEL_BUILD_RUNNING;
    delete process.env.VERCEL_TRACING_DISABLE_AUTOMATIC_FETCH_INSTRUMENTATION;
  });

  it.each([
    ['records the custom install command', true],
    ['records no command for the default install', false],
  ])('%s that ran before config compilation', async (_name, custom) => {
    // The build command resolves symlinks in the working directory.
    const cwd = await fs.realpath(await getWriteableDirectory());
    const installCommand = 'node install.js';
    await fs.outputJSON(join(cwd, '.vercel/project.json'), {
      orgId: '.',
      projectId: '.',
      settings: {
        framework: 'nextjs',
        ...(custom && { installCommand: ` ${installCommand} ` }),
      },
    });
    await fs.outputJSON(join(cwd, 'package.json'), { private: true });
    await fs.outputFile(
      join(cwd, 'install.js'),
      `require('fs').appendFileSync('installs.log', 'x');`
    );
    await fs.outputFile(join(cwd, 'vercel.toml'), '');
    const seen: Array<Record<string, string | undefined>> = [];
    const fakeBuild: BuilderV2['build'] = async options => {
      seen.push({
        completed: process.env.VERCEL_INSTALL_COMPLETED,
        command: process.env.VERCEL_INSTALL_COMPLETED_COMMAND,
        cwd: process.env.VERCEL_INSTALL_COMPLETED_COMMAND_CWD,
        // The command and the directory that `@vercel/next` compares with.
        builderCommand: (
          options.config.installCommand as string | undefined
        )?.trim(),
        builderCwd: join(options.workPath, dirname(options.entrypoint)),
      });
      return { output: {} };
    };
    try {
      expect(await buildWithFakeBuilders(cwd, fakeBuild)).toBe(0);
      const command = custom ? installCommand : undefined;
      expect(seen).toEqual([
        {
          completed: '1',
          command,
          cwd: custom ? cwd : undefined,
          builderCommand: command,
          builderCwd: cwd,
        },
      ]);
      expect(await fs.pathExists(join(cwd, 'installs.log'))).toBe(custom);
      // The build command removes the record, so it cannot leak into the next build.
      expect(process.env.VERCEL_INSTALL_COMPLETED_COMMAND).toBeUndefined();
      expect(process.env.VERCEL_INSTALL_COMPLETED_COMMAND_CWD).toBeUndefined();
    } finally {
      await fs.remove(cwd);
    }
  });

  it('should install a service with its own install root when a source config pre-compilation install ran', async () => {
    // Regression test: `vercel.toml` (a source config) triggers a dependency
    // install at the repo root before config compilation, which sets
    // VERCEL_INSTALL_COMPLETED. That marker must not suppress the install of
    // a service whose install root is a different `package.json` — here the
    // service's build script requires a dependency that only exists after
    // `frontend/` installs.
    const cwd = fixture('services-toml-workspace-install');
    const output = join(cwd, '.vercel', 'output');
    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toEqual(0);

    const result = await fs.readFile(
      join(output, 'services', 'web', 'static', 'index.txt'),
      'utf8'
    );
    expect(result.trim()).toEqual('installed');
  });

  it('should allow services to share the same builder source', async () => {
    const cwd = fixture('with-services-shared-source');
    const output = join(cwd, '.vercel', 'output');
    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toBe(0);

    const config = await fs.readJSON(join(output, 'config.json'));
    expect(config.services).toHaveLength(2);
    expect(config.services.map((s: any) => s.name).sort()).toEqual([
      'worker-topic1',
      'worker-topic2',
    ]);
  });

  it('should normalize vercel.json services to the V2 build output wire format', async () => {
    const cwd = await getWriteableDirectory();
    const output = join(cwd, '.vercel', 'output');
    await fs.ensureDir(join(cwd, '.vercel'));
    await fs.writeJSON(join(cwd, '.vercel', 'project.json'), {
      orgId: '.',
      projectId: '.',
      settings: {
        framework: null,
        installCommand: '',
      },
    });
    await fs.writeJSON(join(cwd, 'package.json'), {
      private: true,
    });
    await fs.writeJSON(join(cwd, 'vercel.json'), {
      services: {
        ui: {
          root: '.',
          entrypoint: 'ui.js',
          runtime: 'node',
          rewrites: [{ source: '/(.*)', destination: '/$1' }],
        },
        backend: {
          root: '.',
          entrypoint: 'backend.js',
          runtime: 'node',
          rewrites: [{ source: '/backend/(.*)', destination: '/$1' }],
        },
      },
    });
    const server = `
const { createServer } = require('node:http');

createServer((_req, res) => {
  res.statusCode = 200;
  res.end('ok');
}).listen(3000);
`;
    await fs.outputFile(join(cwd, 'ui.js'), server);
    await fs.outputFile(join(cwd, 'backend.js'), server);

    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toBe(0);

    const config = await fs.readJSON(join(output, 'config.json'));
    // `experimentalServicesV2` services are recorded in the `services` array,
    // each tagged with its `schema` discriminant so consumers can tell V1 from
    // V2 records.
    expect(config.services).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          schema: 'experimentalServicesV2',
          name: 'ui',
          runtime: 'node',
        }),
        expect.objectContaining({
          schema: 'experimentalServicesV2',
          name: 'backend',
          runtime: 'node',
        }),
      ])
    );
    expect(config.experimentalServicesV2).toEqual({
      backend: expect.objectContaining({
        root: '.',
        runtime: 'node',
        rewrites: [{ source: '/backend/(.*)', destination: '/$1' }],
      }),
      ui: expect.objectContaining({
        root: '.',
        runtime: 'node',
        rewrites: [{ source: '/(.*)', destination: '/$1' }],
      }),
    });
    expect(config.routes).toBeUndefined();
    expect(
      await fs.pathExists(
        join(output, 'services/ui/functions/index.func/.vc-config.json')
      )
    ).toBe(true);
    expect(
      await fs.pathExists(
        join(output, 'services/backend/functions/index.func/.vc-config.json')
      )
    ).toBe(true);
    const uiConfig = await fs.readJSON(join(output, 'services/ui/config.json'));
    expect(uiConfig.routes).toEqual(
      expect.arrayContaining([
        { handle: 'filesystem' },
        expect.objectContaining({ dest: '/$1', check: true }),
        expect.objectContaining({ dest: '/index' }),
      ])
    );
    const backendConfig = await fs.readJSON(
      join(output, 'services/backend/config.json')
    );
    expect(backendConfig.routes).toEqual(
      expect.arrayContaining([
        { handle: 'filesystem' },
        expect.objectContaining({ dest: '/$1', check: true }),
        expect.objectContaining({ dest: '/index' }),
      ])
    );
    expect(await fs.pathExists(join(output, 'functions'))).toBe(false);
  });

  it('preserves an explicit service request.path transform', async () => {
    const cwd = await getWriteableDirectory();
    const output = join(cwd, '.vercel', 'output');
    await fs.ensureDir(join(cwd, '.vercel'));
    await fs.writeJSON(join(cwd, '.vercel', 'project.json'), {
      orgId: '.',
      projectId: '.',
      settings: {
        framework: null,
        installCommand: '',
      },
    });
    await fs.writeJSON(join(cwd, 'package.json'), { private: true });
    await fs.writeJSON(join(cwd, 'vercel.json'), {
      services: {
        'context-ingestion': {
          root: '.',
          framework: 'node',
          entrypoint: 'handler.js',
          routes: [
            {
              src: '^/context-ingestion/(.*)$',
              transforms: [
                {
                  type: 'request.path',
                  op: 'set',
                  args: '/api/$1',
                },
              ],
            },
          ],
          rewrites: [
            {
              source: '/legacy/:path*',
              destination: '/rewritten/:path*',
            },
          ],
        },
      },
      rewrites: [
        {
          source: '/context-ingestion/:path*',
          destination: { service: 'context-ingestion' },
        },
      ],
    });
    await fs.writeFile(
      join(cwd, 'handler.js'),
      `
const { createServer } = require('node:http');

createServer((_req, res) => {
  res.statusCode = 200;
  res.end('ok');
}).listen(3000);
`
    );

    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toBe(0);

    const serviceConfig = await fs.readJSON(
      join(output, 'services/context-ingestion/config.json')
    );
    const requestPathTransforms = serviceConfig.routes.flatMap(
      (route: { transforms?: Array<{ type: string }> }) =>
        route.transforms?.filter(
          transform => transform.type === 'request.path'
        ) ?? []
    );
    expect(requestPathTransforms).toEqual([
      {
        type: 'request.path',
        op: 'set',
        args: '/api/$1',
      },
      {
        type: 'request.path',
        op: 'set',
        args: '/$1',
        fallback: true,
      },
    ]);
    expect(serviceConfig.routes).toContainEqual({
      src: '/(.*)',
      dest: '/index',
      transforms: [
        {
          type: 'request.path',
          op: 'set',
          args: '/$1',
          fallback: true,
        },
      ],
    });

    const routePhases = getRoutesTypes(serviceConfig.routes);
    const resolveRuntimeUrl = async (requestUrl: string) => {
      const beforeFilesystem = await devRouter(
        requestUrl,
        'GET',
        routePhases.get(null)
      );
      const filesystem = await devRouter(
        beforeFilesystem.dest,
        'GET',
        routePhases.get('filesystem'),
        {
          isCaseSensitive: () => false,
          hasFilesystem: async () => false,
          envConfigs: { runEnv: {} },
        } as never,
        {} as never
      );
      const request = { url: requestUrl, headers: {} };
      applyRequestTransforms(request, [
        ...(beforeFilesystem.requestTransforms ?? []),
        ...(filesystem.requestTransforms ?? []),
      ]);
      return request.url;
    };

    await expect(resolveRuntimeUrl('/context-ingestion/health')).resolves.toBe(
      '/api/health'
    );
    await expect(resolveRuntimeUrl('/legacy/health')).resolves.toBe(
      '/rewritten/health'
    );
  });

  it('should build a top-level `proxy` alongside services', async () => {
    const cwd = await getWriteableDirectory();
    const output = join(cwd, '.vercel', 'output');
    await fs.ensureDir(join(cwd, '.vercel'));
    await fs.writeJSON(join(cwd, '.vercel', 'project.json'), {
      orgId: '.',
      projectId: '.',
      settings: {
        framework: null,
        installCommand: '',
      },
    });
    await fs.writeJSON(join(cwd, 'package.json'), {
      private: true,
    });
    await fs.writeJSON(join(cwd, 'vercel.json'), {
      services: {
        ui: { root: '.', entrypoint: 'ui.js', runtime: 'node' },
      },
      rewrites: [{ source: '/(.*)', destination: { service: 'ui' } }],
      proxy: { entrypoint: 'proxy.js' },
    });
    await fs.outputFile(
      join(cwd, 'ui.js'),
      `
const { createServer } = require('node:http');

createServer((_req, res) => {
  res.statusCode = 200;
  res.end('ok');
}).listen(3000);
`
    );
    await fs.outputFile(
      join(cwd, 'proxy.js'),
      `module.exports = function proxy() { return new Response('proxy'); };\n`
    );

    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toBe(0);

    // The proxy is a project-level function, not a service.
    expect(await fs.readdir(join(output, 'functions'))).toEqual(['proxy.func']);
    const config = await fs.readJSON(join(output, 'config.json'));
    expect(config.services).toEqual([
      expect.objectContaining({
        schema: 'experimentalServicesV2',
        name: 'ui',
      }),
    ]);
    // The proxy runs before the filesystem phase, so it sees requests ahead of
    // the rewrites that hand traffic to a service.
    expect(config.routes).toEqual([
      expect.objectContaining({ middlewarePath: 'proxy', continue: true }),
      { handle: 'filesystem' },
      expect.objectContaining({
        destination: { service: 'ui', type: 'service' },
      }),
    ]);
  });

  it('should apply per-service `functions` config to the service lambda', async () => {
    const cwd = await getWriteableDirectory();
    const output = join(cwd, '.vercel', 'output');
    await fs.ensureDir(join(cwd, '.vercel'));
    await fs.writeJSON(join(cwd, '.vercel', 'project.json'), {
      orgId: '.',
      projectId: '.',
      settings: {
        framework: null,
        installCommand: '',
      },
    });
    await fs.writeJSON(join(cwd, 'package.json'), {
      private: true,
    });
    await fs.writeJSON(join(cwd, 'vercel.json'), {
      services: {
        worker: {
          root: '.',
          entrypoint: 'index.js',
          runtime: 'node',
          functions: {
            'index.js': {
              maxDuration: 30,
              experimentalTriggers: [{ type: 'queue/v2beta', topic: 'orders' }],
            },
          },
        },
      },
    });
    await fs.outputFile(
      join(cwd, 'index.js'),
      `
const { createServer } = require('node:http');

createServer((_req, res) => {
  res.statusCode = 200;
  res.end('ok');
}).listen(3000);
`
    );

    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toBe(0);

    const vcConfig = await fs.readJSON(
      join(output, 'services/worker/functions/index.func/.vc-config.json')
    );
    expect(vcConfig.maxDuration).toBe(30);
    // Consumer is scoped by service name so it stays unique across services.
    expect(vcConfig).not.toHaveProperty('experimentalTriggers');
    expect(vcConfig.triggers).toEqual([
      {
        type: 'queue/v2beta',
        topic: 'orders',
        consumer: sanitizeConsumerName('worker~index.js'),
      },
    ]);
  });

  it('should build experimentalServices discovered from generated Build Output config', async () => {
    const cwd = await getWriteableDirectory();
    const output = join(cwd, '.vercel', 'output');
    await fs.ensureDir(join(cwd, '.vercel'));
    await fs.writeJSON(join(cwd, '.vercel', 'project.json'), {
      orgId: '.',
      projectId: '.',
      settings: {
        framework: null,
        installCommand: '',
      },
    });
    await fs.writeJSON(join(cwd, 'package.json'), {
      scripts: {
        build: 'node build.mjs',
      },
    });
    await fs.outputFile(
      join(cwd, 'build.mjs'),
      `
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const countPath = join(process.cwd(), 'build-count.txt');
const count = existsSync(countPath) ? Number(readFileSync(countPath, 'utf8')) : 0;
writeFileSync(countPath, String(count + 1));

const outputDir = join(process.cwd(), '.vercel', 'output');
mkdirSync(join(outputDir, 'static'), { recursive: true });
writeFileSync(join(outputDir, 'static', 'index.html'), 'ok');
writeFileSync(
  join(outputDir, 'config.json'),
  JSON.stringify({
    version: 3,
    routes: [{ handle: 'filesystem' }],
    experimentalServices: {
      web: {
        type: 'web',
        root: '.',
        framework: 'vite',
        entrypoint: 'package.json',
        mount: '/'
      },
      processor: {
        type: 'job',
        trigger: 'queue',
        root: '.',
        entrypoint: 'worker.js',
        runtime: 'node',
        topics: ['jobs']
      }
    }
  }, null, 2)
);
`
    );
    await fs.outputFile(
      join(cwd, 'worker.js'),
      `
const { createServer } = require('node:http');

createServer((_req, res) => {
  res.statusCode = 200;
  res.end('ok');
}).listen(3000);
`
    );

    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toBe(0);

    const config = await fs.readJSON(join(output, 'config.json'));
    expect(config.experimentalServices).toEqual({
      processor: expect.objectContaining({
        type: 'job',
        trigger: 'queue',
        entrypoint: 'worker.js',
      }),
      web: expect.objectContaining({
        type: 'web',
        framework: 'vite',
        mount: '/',
      }),
    });
    expect(config.services).toBeUndefined();
    expect(await fs.readFile(join(cwd, 'build-count.txt'), 'utf8')).toBe('1');
    expect(
      await fs.pathExists(
        join(output, 'functions/_svc/processor/index.func/.vc-config.json')
      )
    ).toBe(true);
  });

  it('should preserve phased Build Output routes when no services are generated', async () => {
    const cwd = await getWriteableDirectory();
    const output = join(cwd, '.vercel', 'output');
    const routes = [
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
      { handle: 'filesystem' },
      { src: '^/index\\.rsc$', dest: '/', continue: true },
      { handle: 'miss' },
      {
        src: '^/(?<path>.+)\\.segments/.+\\.segment\\.rsc$',
        dest: '/$path.rsc',
        check: true,
      },
    ];
    await fs.ensureDir(join(cwd, '.vercel'));
    await fs.writeJSON(join(cwd, '.vercel', 'project.json'), {
      orgId: '.',
      projectId: '.',
      settings: { framework: null, installCommand: '' },
    });
    await fs.writeJSON(join(cwd, 'package.json'), {
      private: true,
      scripts: { build: 'node build.mjs' },
    });
    await fs.writeFile(
      join(cwd, 'build.mjs'),
      [
        `import fs from 'node:fs';`,
        `import path from 'node:path';`,
        `const out = path.join(process.cwd(), '.vercel', 'output');`,
        `fs.mkdirSync(path.join(out, 'static'), { recursive: true });`,
        `fs.writeFileSync(path.join(out, 'static', 'index.html'), 'ok');`,
        `fs.writeFileSync(path.join(out, 'config.json'), JSON.stringify({`,
        `  version: 3,`,
        `  routes: ${JSON.stringify(routes)},`,
        `}));`,
      ].join('\n')
    );

    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toBe(0);

    const config = await fs.readJSON(join(output, 'config.json'));
    const routeIndexes = routes.map(expected => {
      const matches = config.routes
        .map((actual: unknown, index: number) =>
          JSON.stringify(actual) === JSON.stringify(expected) ? index : -1
        )
        .filter((index: number) => index !== -1);
      expect(matches).toHaveLength(1);
      return matches[0];
    });
    expect(routeIndexes).toEqual([...routeIndexes].sort((a, b) => a - b));
    expect(config.services).toBeUndefined();
    expect(config.experimentalServicesV2).toBeUndefined();
  });

  it('should keep generated output at root and include nested service crons', async () => {
    const cwd = await getWriteableDirectory();
    const output = join(cwd, '.vercel', 'output');
    await fs.ensureDir(join(cwd, '.vercel'));
    await fs.writeJSON(join(cwd, '.vercel', 'project.json'), {
      orgId: '.',
      projectId: '.',
      settings: {
        framework: null,
        installCommand: '',
      },
    });
    await fs.writeJSON(join(cwd, 'package.json'), {
      private: true,
      scripts: {
        build: 'node build.mjs',
      },
    });
    await fs.writeJSON(join(cwd, 'vercel.json'), {
      rewrites: [{ source: '/docs/(.*)', destination: '/$1' }],
    });
    await fs.outputFile(
      join(cwd, 'build.mjs'),
      `
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const countPath = join(process.cwd(), 'build-count.txt');
const count = existsSync(countPath) ? Number(readFileSync(countPath, 'utf8')) : 0;
writeFileSync(countPath, String(count + 1));

const immutableEnvVars = [
  'VERCEL_IMMUTABLE_STATIC_FILES_ENABLED'
];
writeFileSync(
  join(process.cwd(), 'root-immutable-env.json'),
  JSON.stringify(
    Object.fromEntries(
      immutableEnvVars.map(name => [name, process.env[name] ?? null])
    ),
    null,
    2
  )
);

const outputDir = join(process.cwd(), '.vercel', 'output');
mkdirSync(outputDir, { recursive: true });
const staticDir = join(outputDir, 'static');
mkdirSync(staticDir, { recursive: true });
writeFileSync(join(staticDir, 'index.html'), 'root output');
writeFileSync(
  join(outputDir, 'config.json'),
  JSON.stringify({
    version: 3,
    routes: [
      { src: '/generated/(.*)', dest: '/generated-output/$1' },
      { src: '/backend/(.*)', service: 'backend' },
      { src: '/ui/(.*)', service: 'ui' }
    ],
    experimentalServicesV2: {
      ui: {
        root: '.',
        entrypoint: 'package.json',
        framework: 'vite',
        rewrites: [{ source: '/(.*)', destination: '/$1' }]
      },
      backend: {
        root: 'backend',
        entrypoint: 'package.json',
        framework: 'vite',
        rewrites: [{ source: '/backend/(.*)', destination: '/$1' }]
      }
    }
  }, null, 2)
);
`
    );
    await fs.outputJSON(join(cwd, 'backend', 'package.json'), {
      private: true,
      scripts: {
        build: 'node build.mjs',
      },
    });
    await fs.outputFile(
      join(cwd, 'backend', 'build.mjs'),
      `
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const immutableEnvVars = [
  'VERCEL_IMMUTABLE_STATIC_FILES_ENABLED'
];
const immutableEnvValues = Object.fromEntries(
  immutableEnvVars.map(name => [name, process.env[name] ?? null])
);
writeFileSync(
  join(process.cwd(), 'service-immutable-env.json'),
  JSON.stringify(immutableEnvValues, null, 2)
);
const leakedImmutableEnvVars = Object.entries(immutableEnvValues)
  .filter(([, value]) => value !== null)
  .map(([name]) => name);
if (leakedImmutableEnvVars.length > 0) {
  throw new Error(
    'Immutable env leaked into service build: ' + leakedImmutableEnvVars.join(', ')
  );
}

const outputDir = join(process.cwd(), '.vercel', 'output');
const staticDir = join(outputDir, 'static');
mkdirSync(staticDir, { recursive: true });
writeFileSync(join(staticDir, 'backend.html'), 'backend output');
writeFileSync(
  join(outputDir, 'config.json'),
  JSON.stringify({
    version: 3,
    crons: [{ path: '/backend/cron', schedule: '0 * * * *' }]
  }, null, 2)
);
`
    );

    const immutableEnvVars = ['VERCEL_IMMUTABLE_STATIC_FILES_ENABLED'];
    const originalImmutableEnv = new Map(
      immutableEnvVars.map(name => [name, process.env[name]])
    );

    try {
      for (const name of immutableEnvVars) {
        process.env[name] = '1';
      }

      client.cwd = cwd;
      const exitCode = await build(client);
      expect(exitCode).toBe(0);
      await expect(client.stderr).toOutput(
        'Detected already-built service "ui" from lazily generated `.vercel/output/config.json` (framework: vite, entrypoint: package.json). It will not be treated as a service because its build output already exists at the top level. Configure it in `vercel.json` as a `services` entry to remove this warning.'
      );

      const config = await fs.readJSON(join(output, 'config.json'));
      // Only services actually treated as services are recorded in the
      // `services` array. `ui` was already built at the root and skipped (see
      // the warning asserted above), so it must NOT appear here; only the newly
      // nested `backend` service is recorded, tagged with its `schema`.
      expect(config.services).toEqual([
        expect.objectContaining({
          schema: 'experimentalServicesV2',
          name: 'backend',
        }),
      ]);
      expect(config.services).not.toContainEqual(
        expect.objectContaining({ name: 'ui' })
      );
      expect(config.experimentalServices).toBeUndefined();
      expect(config.experimentalServicesV2).toEqual({
        backend: expect.objectContaining({
          root: 'backend',
          framework: 'vite',
          rewrites: [{ source: '/backend/(.*)', destination: '/$1' }],
        }),
        ui: expect.objectContaining({
          root: '.',
          framework: 'vite',
          rewrites: [{ source: '/(.*)', destination: '/$1' }],
        }),
      });
      expect(config.routes).toEqual(
        expect.arrayContaining([
          { handle: 'filesystem' },
          { src: '/generated/(.*)', dest: '/generated-output/$1' },
          { src: '/backend/(.*)', service: 'backend' },
          { src: '/ui/(.*)', service: 'ui' },
          expect.objectContaining({ dest: '/$1', check: true }),
        ])
      );
      expect(
        config.routes.filter(
          (route: { handle?: string }) => route.handle === 'filesystem'
        )
      ).toHaveLength(1);
      expect(
        config.routes.filter(
          (route: { src?: string }) => route.src === '/generated/(.*)'
        )
      ).toHaveLength(1);
      expect(config.crons).toEqual([
        { path: '/backend/cron', schedule: '0 * * * *' },
      ]);
      expect(await fs.readFile(join(cwd, 'build-count.txt'), 'utf8')).toBe('1');
      expect(await fs.readJSON(join(cwd, 'root-immutable-env.json'))).toEqual(
        Object.fromEntries(immutableEnvVars.map(name => [name, '1']))
      );
      expect(
        await fs.readJSON(join(cwd, 'backend', 'service-immutable-env.json'))
      ).toEqual(Object.fromEntries(immutableEnvVars.map(name => [name, null])));
      expect(await fs.readFile(join(output, 'static/index.html'), 'utf8')).toBe(
        'root output'
      );
      expect(await fs.pathExists(join(output, 'services/ui'))).toBe(false);

      const backendConfig = await fs.readJSON(
        join(output, 'services/backend/config.json')
      );
      expect(backendConfig.routes).toEqual(
        expect.arrayContaining([
          { handle: 'filesystem' },
          expect.objectContaining({ dest: '/$1', check: true }),
        ])
      );
      expect(
        backendConfig.routes.filter(
          (route: { handle?: string }) => route.handle === 'filesystem'
        )
      ).toHaveLength(1);
      expect(backendConfig.crons).toContainEqual({
        path: '/backend/cron',
        schedule: '0 * * * *',
      });
      expect(
        await fs.readFile(
          join(output, 'services/backend/static/backend.html'),
          'utf8'
        )
      ).toBe('backend output');
      expect(await fs.pathExists(join(output, 'functions'))).toBe(false);
    } finally {
      for (const [name, value] of originalImmutableEnv) {
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      }
    }
  });

  it('should detect generated services from build output config', async () => {
    const cwd = await getWriteableDirectory();
    const output = join(cwd, '.vercel', 'output');
    await fs.ensureDir(join(cwd, '.vercel'));
    await fs.writeJSON(join(cwd, '.vercel', 'project.json'), {
      orgId: '.',
      projectId: '.',
      settings: {
        framework: null,
        installCommand: '',
      },
    });
    await fs.writeJSON(join(cwd, 'package.json'), {
      private: true,
      scripts: {
        build: 'node build.mjs',
      },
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
    routes: [
      {
        src: '^/(?<path>.+?)(?:/)?$',
        dest: '/$path.segments/$segmentPath.segment.rsc',
        has: [{
          type: 'header',
          key: 'next-router-segment-prefetch',
          value: '/(?<segmentPath>.+)'
        }],
        continue: true
      },
      { src: '^/api/(.*)$', service: 'backend' },
      { handle: 'filesystem' },
      { src: '^/index\\.rsc$', dest: '/', continue: true }
    ],
    services: {
      backend: {
        root: 'backend',
        entrypoint: 'package.json',
        framework: 'vite'
      }
    }
  }, null, 2)
);
`
    );
    await fs.outputJSON(join(cwd, 'backend', 'package.json'), {
      private: true,
      scripts: {
        build: 'node build.mjs',
      },
    });
    await fs.outputFile(
      join(cwd, 'backend', 'build.mjs'),
      `
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const outputDir = join(process.cwd(), '.vercel', 'output');
mkdirSync(join(outputDir, 'static'), { recursive: true });
writeFileSync(join(outputDir, 'static', 'backend.html'), 'backend output');
writeFileSync(join(outputDir, 'config.json'), JSON.stringify({ version: 3 }, null, 2));
`
    );

    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toBe(0);

    const config = await fs.readJSON(join(output, 'config.json'));
    expect(config.experimentalServicesV2).toEqual({
      backend: expect.objectContaining({
        root: 'backend',
        framework: 'vite',
      }),
    });
    expect(config.services).toEqual([
      expect.objectContaining({
        schema: 'experimentalServicesV2',
        name: 'backend',
      }),
    ]);
    expect(config.routes).toEqual(
      expect.arrayContaining([{ src: '^/api/(.*)$', service: 'backend' }])
    );
    const segmentPrefetchSrc = '^/(?<path>.+?)(?:/)?$';
    const segmentPrefetchIndexes = config.routes
      .map((route: { src?: string }, index: number) =>
        route.src === segmentPrefetchSrc ? index : -1
      )
      .filter((index: number) => index !== -1);
    const serviceRouteIndexes = config.routes
      .map((route: { src?: string }, index: number) =>
        route.src === '^/api/(.*)$' ? index : -1
      )
      .filter((index: number) => index !== -1);
    const filesystemIndexes = config.routes
      .map((route: { handle?: string }, index: number) =>
        route.handle === 'filesystem' ? index : -1
      )
      .filter((index: number) => index !== -1);
    expect(segmentPrefetchIndexes).toHaveLength(1);
    expect(serviceRouteIndexes).toHaveLength(1);
    expect(filesystemIndexes).toHaveLength(1);
    expect(segmentPrefetchIndexes[0]).toBeLessThan(serviceRouteIndexes[0]);
    expect(serviceRouteIndexes[0]).toBeLessThan(filesystemIndexes[0]);
    expect(await fs.readFile(join(output, 'static/index.html'), 'utf8')).toBe(
      'root output'
    );
    expect(
      await fs.readFile(
        join(output, 'services/backend/static/backend.html'),
        'utf8'
      )
    ).toBe('backend output');
  });

  it('should detect generated stable services routes from default output when using --output', async () => {
    const cwd = await getWriteableDirectory();
    const output = join(cwd, 'custom-output');
    await fs.ensureDir(join(cwd, '.vercel'));
    await fs.writeJSON(join(cwd, '.vercel', 'project.json'), {
      orgId: '.',
      projectId: '.',
      settings: {
        framework: null,
        installCommand: '',
      },
    });
    await fs.writeJSON(join(cwd, 'package.json'), {
      private: true,
      scripts: {
        build: 'node build.mjs',
      },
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
    routes: [
      {
        src: '^/api/(.*)$',
        destination: {
          type: 'service',
          service: 'backend'
        }
      }
    ],
    services: {
      backend: {
        root: 'backend',
        entrypoint: 'package.json',
        framework: 'vite'
      }
    }
  }, null, 2)
);
`
    );
    await fs.outputJSON(join(cwd, 'backend', 'package.json'), {
      private: true,
      scripts: {
        build: 'node build.mjs',
      },
    });
    await fs.outputFile(
      join(cwd, 'backend', 'build.mjs'),
      `
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const outputDir = join(process.cwd(), '.vercel', 'output');
mkdirSync(join(outputDir, 'static'), { recursive: true });
writeFileSync(join(outputDir, 'static', 'backend.html'), 'backend output');
writeFileSync(join(outputDir, 'config.json'), JSON.stringify({ version: 3 }, null, 2));
`
    );

    client.cwd = cwd;
    client.setArgv('build', '--output', output);
    const exitCode = await build(client);
    expect(exitCode).toBe(0);

    const config = await fs.readJSON(join(output, 'config.json'));
    expect(config.experimentalServicesV2).toEqual({
      backend: expect.objectContaining({
        root: 'backend',
        framework: 'vite',
      }),
    });
    expect(config.routes).toEqual(
      expect.arrayContaining([
        {
          src: '^/api/(.*)$',
          destination: {
            type: 'service',
            service: 'backend',
          },
        },
      ])
    );
    expect(
      config.routes.filter(
        (route: { src?: string }) => route.src === '^/api/(.*)$'
      )
    ).toHaveLength(1);
    expect(await fs.readFile(join(output, 'static/index.html'), 'utf8')).toBe(
      'root output'
    );
    expect(
      await fs.readFile(
        join(output, 'services/backend/static/backend.html'),
        'utf8'
      )
    ).toBe('backend output');
  });

  it('should keep generated service routes ahead of framework routes from a separate Build Output config', async () => {
    const cwd = await getWriteableDirectory();
    const output = join(cwd, '.vercel', 'output');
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
      builds: [{ src: 'web/package.json', use: '@vercel/static-build' }],
    });
    await fs.outputJSON(join(cwd, 'web', 'package.json'), {
      private: true,
      scripts: {
        build: 'node build.mjs',
      },
    });
    // The framework writes its own Build Output config (a catch-all, no
    // services) while a separate generated config at the project root
    // supplies the services metadata and the service handoff route.
    await fs.outputFile(
      join(cwd, 'web', 'build.mjs'),
      `
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const frameworkOutputDir = join(process.cwd(), '.vercel', 'output');
mkdirSync(join(frameworkOutputDir, 'static'), { recursive: true });
writeFileSync(join(frameworkOutputDir, 'static', 'index.html'), 'web output');
writeFileSync(
  join(frameworkOutputDir, 'config.json'),
  JSON.stringify({
    version: 3,
    routes: [{ src: '^/(.*)$', dest: '/index.html' }]
  }, null, 2)
);

const generatedOutputDir = resolve(process.cwd(), '..', '.vercel', 'output');
mkdirSync(generatedOutputDir, { recursive: true });
writeFileSync(
  join(generatedOutputDir, 'config.json'),
  JSON.stringify({
    version: 3,
    routes: [{ src: '^/api/(.*)$', service: 'backend' }],
    services: {
      backend: {
        root: 'backend',
        entrypoint: 'package.json',
        framework: 'vite'
      }
    }
  }, null, 2)
);
`
    );
    await fs.outputJSON(join(cwd, 'backend', 'package.json'), {
      private: true,
      scripts: {
        build: 'node build.mjs',
      },
    });
    await fs.outputFile(
      join(cwd, 'backend', 'build.mjs'),
      `
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const outputDir = join(process.cwd(), '.vercel', 'output');
mkdirSync(join(outputDir, 'static'), { recursive: true });
writeFileSync(join(outputDir, 'static', 'backend.html'), 'backend output');
writeFileSync(join(outputDir, 'config.json'), JSON.stringify({ version: 3 }, null, 2));
`
    );

    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toBe(0);

    const config = await fs.readJSON(join(output, 'config.json'));
    expect(config.experimentalServicesV2).toEqual({
      backend: expect.objectContaining({
        root: 'backend',
        framework: 'vite',
      }),
    });
    const serviceRouteIndexes = config.routes
      .map((route: { src?: string }, index: number) =>
        route.src === '^/api/(.*)$' ? index : -1
      )
      .filter((index: number) => index !== -1);
    const catchAllIndexes = config.routes
      .map((route: { src?: string }, index: number) =>
        route.src === '^/(.*)$' ? index : -1
      )
      .filter((index: number) => index !== -1);
    expect(serviceRouteIndexes).toHaveLength(1);
    expect(catchAllIndexes).toHaveLength(1);
    expect(serviceRouteIndexes[0]).toBeLessThan(catchAllIndexes[0]);
    expect(await fs.readFile(join(output, 'static/index.html'), 'utf8')).toBe(
      'web output'
    );
    expect(
      await fs.readFile(
        join(output, 'services/backend/static/backend.html'),
        'utf8'
      )
    ).toBe('backend output');
  });

  it('should ignore generated experimentalServices when vercel.json configures experimentalServices', async () => {
    const cwd = await getWriteableDirectory();
    const output = join(cwd, '.vercel', 'output');
    await fs.ensureDir(join(cwd, '.vercel'));
    await fs.writeJSON(join(cwd, '.vercel', 'project.json'), {
      orgId: '.',
      projectId: '.',
      settings: {
        framework: null,
        installCommand: '',
      },
    });
    await fs.writeJSON(join(cwd, 'package.json'), {
      scripts: {
        build: 'node build.mjs',
      },
    });
    await fs.writeJSON(join(cwd, 'vercel.json'), {
      experimentalServices: {
        web: {
          type: 'web',
          root: '.',
          framework: 'vite',
          entrypoint: 'package.json',
          mount: '/',
        },
      },
    });
    await fs.outputFile(
      join(cwd, 'build.mjs'),
      `
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const outputDir = join(process.cwd(), '.vercel', 'output');
mkdirSync(join(outputDir, 'static'), { recursive: true });
writeFileSync(join(outputDir, 'static', 'index.html'), 'ok');
writeFileSync(
  join(outputDir, 'config.json'),
  JSON.stringify({
    version: 3,
    experimentalServices: {
      generated: {
        type: 'job',
        trigger: 'queue',
        root: '.',
        entrypoint: 'missing.js',
        runtime: 'node',
        topics: ['jobs']
      }
    }
  }, null, 2)
);
`
    );

    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toBe(0);

    const config = await fs.readJSON(join(output, 'config.json'));
    expect(config.experimentalServices).toBeUndefined();
    expect(config.services.map((s: any) => s.name)).toEqual(['web']);
    expect(
      await fs.pathExists(
        join(output, 'functions/_svc/generated/index.func/.vc-config.json')
      )
    ).toBe(false);
  });

  it('should not generate catch-all routes for Python cron services', async () => {
    const cwd = fixture('with-services-python-cron-no-catchall');
    const output = join(cwd, '.vercel', 'output');
    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toBe(0);

    const config = await fs.readJSON(join(output, 'config.json'));

    // Cron routes should only match their specific /_svc/ callback paths
    const cronRoutes = (config.routes as any[]).filter(
      (r: any) =>
        typeof r.dest === 'string' &&
        (r.dest.includes('/_svc/cleanup-minute/') ||
          r.dest.includes('/_svc/cleanup-daily/'))
    );
    for (const route of cronRoutes) {
      expect(route.src).toMatch(/\/_svc\//);
    }
  });

  it('should run preDeployCommand after build succeeds', async () => {
    const cwd = fixture('with-services-pre-deploy-command');
    const sideEffectFile = join(cwd, 'pre-deploy-ran.txt');

    await fs.remove(sideEffectFile);

    client.cwd = cwd;
    const exitCode = await build(client);
    expect(exitCode).toBe(0);

    expect(await fs.pathExists(sideEffectFile)).toBe(true);
    expect(await fs.readFile(sideEffectFile, 'utf8')).toBe('ok');

    await fs.remove(sideEffectFile);
  });

  it('should not write trace spans for non-build commands', async () => {
    const cwd = copyFixture('static');
    const tracePath = join(cwd, '.vercel/output/diagnostics/cli_traces.json');

    // Run a command that goes through index.ts but doesn't invoke build
    const cliPath = join(__dirname, '../../dist/vc.js');
    execSync(`node ${cliPath} --version`, { cwd, stdio: 'pipe' });

    // No trace file should be written
    expect(await fs.pathExists(tracePath)).toBe(false);
  });

  it('should emit expected trace spans to cli_traces.json', async () => {
    const cwd = copyFixture('static');
    const outputDir = join(cwd, '.vercel/output');

    // Run the full CLI entry point so index.ts writes cli_traces.json.
    // Framework detection is opt-in, so enable it to assert its spans.
    const cliPath = join(__dirname, '../../dist/vc.js');
    execSync(`node ${cliPath} build`, {
      cwd,
      stdio: 'pipe',
      env: { ...process.env, VERCEL_FRAMEWORK_DETECTION: '1' },
    });

    // Read trace events written to disk
    const tracePath = join(outputDir, 'diagnostics', 'cli_traces.json');
    const events = await fs.readJSON(tracePath);
    expect(events.length).toBeGreaterThan(0);

    // Build a parent-child tree from the trace events
    const idToName = new Map(events.map((e: any) => [e.id, e.name]));
    const spans = events.map((e: any) => ({
      name: e.name as string,
      parent: (e.parentId ? (idToName.get(e.parentId) ?? null) : null) as
        | string
        | null,
      duration: e.duration as number,
    }));

    // Every span should have a numeric duration > 0
    for (const span of spans) {
      expect(typeof span.duration).toBe('number');
      expect(span.duration).toBeGreaterThan(0);
    }

    // Check the span names and hierarchy (ignore timing values)
    const tree = spans.map(
      ({ name, parent }: { name: string; parent: string | null }) => ({
        name,
        parent,
      })
    );
    expect(tree).toEqual(
      expect.arrayContaining([
        { name: 'vc.cli', parent: null },
        { name: 'vc', parent: 'vc.cli' },
        { name: 'vc.cli.command', parent: 'vc.cli' },
        { name: 'vc.getProjectLink', parent: 'vc' },
        { name: 'vc.readProjectSettings', parent: 'vc' },
        { name: 'vc.doBuild', parent: 'vc' },
        { name: 'vc.loadEnv', parent: 'vc' },
        { name: 'vc.compileVercelConfig', parent: 'vc.doBuild' },
        { name: 'vc.readConfigInputs', parent: 'vc.doBuild' },
        { name: 'vc.detectFirstDeploymentFramework', parent: 'vc.doBuild' },
        { name: 'vc.prepareFlagsDefinitions', parent: 'vc.doBuild' },
        { name: 'vc.getFiles', parent: 'vc.doBuild' },
        { name: 'vc.detectAllFrameworks', parent: 'vc.doBuild' },
        { name: 'vc.detectBuilders', parent: 'vc.doBuild' },
        { name: 'vc.importBuilders', parent: 'vc.doBuild' },
        { name: 'vc.populateFilesMap', parent: 'vc.doBuild' },
        { name: 'vc.builder', parent: 'vc.doBuild' },
        { name: 'vc.frameworkCrossCheck', parent: 'vc.doBuild' },
        { name: 'vc.validateBuildOutput', parent: 'vc.doBuild' },
        { name: 'vc.finalizeBuildOutput', parent: 'vc.doBuild' },
        { name: 'vc.postCommand', parent: 'vc.cli' },
      ])
    );
  });

  describe('--project', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('fails fast with a clean error when the project does not exist anywhere', async () => {
      const cwd = await getWriteableDirectory();
      const getLinkedProjectSpy = vi.spyOn(linkModule, 'getLinkedProject');
      useUser();
      useTeams('team_dummy');
      useUnknownProject();

      client.cwd = cwd;
      client.setArgv('build', '--project=does-not-exist');
      const exitCodePromise = build(client);

      await expect(client.stderr).toOutput(
        'Project "does-not-exist" was not found'
      );
      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "build"').toEqual(1);
      expect(getLinkedProjectSpy).toHaveBeenCalledWith(client, {
        cwd: await fs.realpath(cwd),
        projectName: 'does-not-exist',
        projectNameIsExplicit: true,
        scopeIsExplicit: false,
        allowOwnerLookupFallback: true,
      });
      getLinkedProjectSpy.mockRestore();

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'option:project',
          value: '[REDACTED]',
        },
      ]);
    });

    it('uses the resolved explicit scope instead of a conflicting local link', async () => {
      const cwd = await getWriteableDirectory();
      const scopedProject = {
        ...defaultProject,
        id: 'prj_scoped',
        name: 'scoped-project',
        accountId: 'team_scope',
      };
      let requestedTeamId: unknown;

      useUser();
      useTeams('team_scope');
      client.config.currentTeam = 'team_scope';
      client.scenario.get('/v9/projects/scoped-project', (req, res) => {
        requestedTeamId = req.query.teamId;
        res.json(scopedProject);
      });
      await fs.outputJSON(join(cwd, '.vercel', 'project.json'), {
        orgId: 'team_stale',
        projectId: 'prj_stale',
      });

      client.cwd = cwd;
      client.setArgv('build', '--project=scoped-project', '--scope=team-scope');
      await build(client);

      expect(requestedTeamId).toEqual('team_scope');
    });

    it('tracks --project telemetry as [REDACTED]', async () => {
      const cwd = await getWriteableDirectory();
      useUser();
      useTeams('team_dummy');
      useUnknownProject();

      client.cwd = cwd;
      client.setArgv('build', '--project=my-app');
      await build(client);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'option:project',
          value: '[REDACTED]',
        },
      ]);
    });
  });
});
