import {
  BuildResultV2Typical,
  FileBlob,
  NodejsLambda,
} from '@vercel/build-utils';
import { build } from '../src/index';
import { join } from 'node:path';
import execa from 'execa';
import { describe, expect, it } from 'vitest';
import { pathToRegexp } from 'path-to-regexp';
import {
  readdir,
  readFile,
  writeFile,
  mkdtemp,
  cp,
  rm,
  mkdir,
  realpath,
  symlink,
  stat,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { IncomingMessage } from 'node:http';
import { Server as HttpServer } from 'node:http';
import { createServerlessEventHandler } from '../../node/src/serverless-functions/serverless-handler.mts';

const meta = { skipDownload: true };
const defaultConfig = {
  outputDirectory: undefined,
  zeroConfig: true,
  // Always use npm install to avoid pnpm workspace detection in monorepo
  projectSettings: { installCommand: 'npm install' },
};

interface VercelJson {
  rootDirectory?: string;
  installCommand?: string;
  buildCommand?: string;
  outputDirectory?: string;
  framework?: string;
  [key: string]: unknown;
}

interface FixtureMetadata {
  pathToProject?: string;
  skipLambdaExecution?: boolean;
}

const loadFixtureMetadata = async (fixtureSource: string) => {
  const fixtureJsonPath = join(fixtureSource, 'fixture.json');
  try {
    const content = await readFile(fixtureJsonPath, 'utf-8');
    return JSON.parse(content) as FixtureMetadata;
  } catch {
    return null;
  }
};

const loadVercelJson = async (projectSource: string) => {
  const vercelJsonPath = join(projectSource, 'vercel.json');
  try {
    const content = await readFile(vercelJsonPath, 'utf-8');
    return JSON.parse(content) as VercelJson;
  } catch {
    return null;
  }
};

const getFixtureConfig = (vercelJson: VercelJson | null) => {
  if (!vercelJson) {
    return defaultConfig;
  }
  const {
    rootDirectory,
    installCommand,
    buildCommand,
    outputDirectory,
    framework,
    functions,
  } = vercelJson;
  return {
    ...defaultConfig,
    // @ts-expect-error - functions is not typed
    ...(functions && { functions }),
    projectSettings: {
      ...defaultConfig.projectSettings,
      ...(rootDirectory && { rootDirectory }),
      ...(installCommand && { installCommand }),
      ...(buildCommand && { buildCommand }),
      ...(outputDirectory && { outputDirectory }),
      ...(framework && { framework }),
    },
  };
};

// Set to true to use packages/backends/debug instead of a temp directory
const USE_DEBUG_DIR = false;
// Uncomment to enable debug logs
process.env.VERCEL_BUILDER_DEBUG = '0';

const DEBUG_DIR = join(__dirname, 'debug');
const SERVICE_ROUTE_PREFIX_PATCH = Symbol.for(
  'vc.service.route-prefix-strip.patch'
);

const getWorkDir = async (fixtureName: string, fixtureSource: string) => {
  // Always copy source to a random tmp dir
  const tempDir = await realpath(
    await mkdtemp(join(tmpdir(), `fixture-${fixtureName}-`))
  );
  await cp(fixtureSource, tempDir, { recursive: true });

  // When USE_DEBUG_DIR is true, lambda output goes to debug/{fixtureName}
  // Otherwise, lambda output goes to the same temp dir
  let lambdaOutputDir = tempDir;
  if (USE_DEBUG_DIR) {
    lambdaOutputDir = join(DEBUG_DIR, fixtureName);
    await rm(lambdaOutputDir, { recursive: true, force: true });
    await mkdir(lambdaOutputDir, { recursive: true });
  }

  return { workDir: tempDir, lambdaOutputDir };
};

describe('successful builds', async () => {
  const fixtures = await readdir(join(__dirname, 'fixtures'));
  for (const fixtureName of fixtures) {
    // Windows is just too slow to build these fixtures
    it.skipIf(process.platform === 'win32')(
      `builds ${fixtureName}`,
      async () => {
        // Copy entire fixture to work dir so no parent node_modules can interfere
        const fixtureSource = join(__dirname, 'fixtures', fixtureName);
        const fixtureMetadata = await loadFixtureMetadata(fixtureSource);
        const projectSource = fixtureMetadata?.pathToProject
          ? join(fixtureSource, fixtureMetadata.pathToProject)
          : fixtureSource;
        const vercelJson = await loadVercelJson(projectSource);
        const config = getFixtureConfig(vercelJson);

        const { workDir, lambdaOutputDir } = await getWorkDir(
          fixtureName,
          fixtureSource
        );

        const repoRootPath = workDir;
        const projectPath = fixtureMetadata?.pathToProject
          ? join(workDir, fixtureMetadata.pathToProject)
          : workDir;
        // If vercel.json specifies rootDirectory, use it as the workPath
        const workPath = vercelJson?.rootDirectory
          ? join(projectPath, vercelJson.rootDirectory)
          : projectPath;

        const result = (await build({
          files: {},
          workPath,
          config,
          meta,
          entrypoint: 'package.json',
          repoRootPath,
        })) as BuildResultV2Typical;

        const lambda = result.output.index as unknown as NodejsLambda;

        const expectedRoutes = JSON.parse(
          await readFile(join(fixtureSource, 'routes.json'), 'utf-8')
        );
        expect(result.routes).toEqual(expectedRoutes);

        if (lambda.files) {
          // Assert includeFiles: if files.json exists, every listed file must be in the lambda
          try {
            const includeFilesJson = await readFile(
              join(fixtureSource, 'files.json'),
              'utf-8'
            );
            const expectedFiles: string[] = JSON.parse(includeFilesJson);
            const lambdaFileKeys = Object.keys(lambda.files);
            for (const file of expectedFiles) {
              expect(lambdaFileKeys).toContain(file);
            }
          } catch {
            // no files.json — skip include assertion
          }

          // Assert excludeFiles: if excludeFiles.json exists, none of the listed files should be in the lambda
          try {
            const excludeFilesJson = await readFile(
              join(fixtureSource, 'excludeFiles.json'),
              'utf-8'
            );
            const excludedFiles: string[] = JSON.parse(excludeFilesJson);
            const lambdaFileKeys = Object.keys(lambda.files);
            for (const file of excludedFiles) {
              expect(lambdaFileKeys).not.toContain(file);
            }
          } catch {
            // no excludeFiles.json — skip exclude assertion
          }
        }

        if (!fixtureMetadata?.skipLambdaExecution) {
          await expect(
            extractAndExecuteLambda(lambda, lambdaOutputDir, USE_DEBUG_DIR)
          ).resolves.toBeUndefined();
        }
      },
      // This fixture installs the Nest CLI and runs a full TypeScript build.
      // Cold dependency installation can consume the default CI budget alone.
      fixtureName === '09-nestjs-with-build-command' ? 120_000 : 50_000
    ); // copying fixture and running npm install so it takes a while
  }
});

it.skipIf(process.platform === 'win32')(
  'does not crash when a workspace dep cannot be resolved',
  async () => {
    const fixtureName = '17-turborepo-hono-monorepo';
    const fixtureSource = join(__dirname, 'fixtures', fixtureName);
    const { workDir } = await getWorkDir(fixtureName, fixtureSource);

    // Add an unresolvable workspace dep import to server.ts
    const serverPath = join(workDir, 'apps/api/server.ts');
    const serverContent = await readFile(serverPath, 'utf-8');
    await writeFile(
      serverPath,
      `// @ts-expect-error\nimport { MAGIC } from '@repo/unresolvable'\nconsole.log(MAGIC)\n${serverContent}`
    );

    // The workspace dep has no exports/main, so rolldown can't resolve it.
    // Before the fix, this caused: "File .../apps/api/@repo/unresolvable does not exist."
    await expect(
      build({
        files: {},
        workPath: join(workDir, 'apps/api'),
        config: getFixtureConfig(await loadVercelJson(fixtureSource)),
        meta,
        entrypoint: 'package.json',
        repoRootPath: workDir,
      })
    ).resolves.toBeDefined();
  },
  30000
);

it.skipIf(process.platform === 'win32')(
  'does not emit a directory symlink as a lambda file when outputDirectory is "."',
  async () => {
    // A workspace package linked into node_modules as a directory symlink must
    // not be globbed into the build when outputDirectory is the project root.
    const repoRoot = await realpath(
      await mkdtemp(join(tmpdir(), 'backends-outputdir-dot-'))
    );

    // Workspace package linked into the app's node_modules (never imported).
    const pkgDir = join(repoRoot, 'packages-internal/test-dd');
    await mkdir(join(pkgDir, 'bin'), { recursive: true });
    await writeFile(
      join(pkgDir, 'package.json'),
      JSON.stringify({ name: '@internal/test-dd', version: '1.0.0' })
    );
    await writeFile(join(pkgDir, 'utils.js'), 'module.exports = {};\n');

    const workDir = join(repoRoot, 'app');
    await mkdir(join(workDir, 'src'), { recursive: true });
    await writeFile(
      join(workDir, 'package.json'),
      JSON.stringify({
        name: '@testserver/create-server',
        version: '1.0.0',
        type: 'module',
        main: 'src/app.ts',
        dependencies: { hono: '4.10.0' },
        devDependencies: { '@internal/test-dd': '1.0.0' },
      })
    );
    await writeFile(
      join(workDir, 'src/app.ts'),
      [
        "import { Hono } from 'hono';",
        'const app = new Hono();',
        "app.get('/', c => c.text('ok'));",
        'export default app;',
      ].join('\n')
    );

    await mkdir(join(workDir, 'node_modules/@internal'), { recursive: true });
    await symlink(
      '../../../packages-internal/test-dd',
      join(workDir, 'node_modules/@internal/test-dd'),
      'dir'
    );
    // Minimal hono package so rolldown can resolve the entrypoint import.
    const honoDir = join(workDir, 'node_modules/hono');
    await mkdir(honoDir, { recursive: true });
    await writeFile(
      join(honoDir, 'package.json'),
      JSON.stringify({
        name: 'hono',
        version: '4.10.0',
        type: 'module',
        main: 'index.js',
      })
    );
    await writeFile(
      join(honoDir, 'index.js'),
      'export class Hono { get() {} }\n'
    );

    const result = (await build({
      files: {},
      workPath: workDir,
      config: {
        ...defaultConfig,
        outputDirectory: '.',
        buildCommand: "echo 'noop'",
        projectSettings: {
          ...defaultConfig.projectSettings,
          installCommand: 'true',
          buildCommand: "echo 'noop'",
          outputDirectory: '.',
        },
      },
      meta,
      entrypoint: 'package.json',
      repoRootPath: repoRoot,
    })) as BuildResultV2Typical;

    const lambda = result.output.index as unknown as NodejsLambda;
    const files = lambda.files ?? {};

    // No lambda file should resolve to a directory.
    const directoryEntries: string[] = [];
    for (const [key, file] of Object.entries(files)) {
      const fsPath = (file as { fsPath?: string }).fsPath;
      if (!fsPath) continue;
      try {
        if ((await stat(fsPath)).isDirectory()) {
          directoryEntries.push(key);
        }
      } catch {
        directoryEntries.push(key);
      }
    }

    expect(directoryEntries).toEqual([]);
  },
  30000
);

it.skipIf(process.platform === 'win32')(
  'traces CJS packages imported through pnpm workspace symlinks',
  async () => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), 'pnpm-cjs-shim-'))
    );
    const workPath = join(root, 'api');
    const packageStorePath = join(
      root,
      'node_modules/.pnpm/@nestjs+common@1.0.0/node_modules/@nestjs/common'
    );

    await mkdir(packageStorePath, { recursive: true });
    await mkdir(join(workPath, 'node_modules/@nestjs'), { recursive: true });
    await writeFile(
      join(workPath, 'package.json'),
      JSON.stringify({
        name: 'api',
        type: 'module',
        dependencies: { '@nestjs/common': '1.0.0' },
      })
    );
    await writeFile(
      join(workPath, 'server.ts'),
      [
        '// @ts-ignore - fixture package has no type declarations',
        "import { marker } from '@nestjs/common';",
        "import { readFileSync } from 'node:fs';",
        '',
        "if (process.env.NEVER_READ_IGNORED_FILE) readFileSync(new URL('./ignored.txt', import.meta.url));",
        '',
        'export default function handler(_req, res) {',
        '  res.end(marker);',
        '}',
      ].join('\n')
    );
    await writeFile(join(workPath, 'ignored.txt'), 'ignore me');
    await writeFile(
      join(packageStorePath, 'package.json'),
      JSON.stringify({
        name: '@nestjs/common',
        version: '1.0.0',
        main: 'index.js',
      })
    );
    await writeFile(
      join(packageStorePath, 'index.js'),
      "module.exports = { marker: 'pnpm-cjs-ok' };\n"
    );
    await symlink(
      '../../../node_modules/.pnpm/@nestjs+common@1.0.0/node_modules/@nestjs/common',
      join(workPath, 'node_modules/@nestjs/common')
    );

    try {
      const result = (await build({
        files: {},
        workPath,
        config: {
          ...defaultConfig,
          excludeFiles: 'ignored.txt',
          projectSettings: {
            ...defaultConfig.projectSettings,
            installCommand: 'true',
            buildCommand: 'echo build',
          },
        },
        meta,
        entrypoint: 'server.ts',
        repoRootPath: workPath,
      })) as BuildResultV2Typical;

      const lambda = result.output.index as unknown as NodejsLambda;
      const lambdaFiles = Object.keys(lambda.files ?? {});
      expect(lambdaFiles.some(file => file.startsWith('..'))).toBe(false);
      expect(lambdaFiles).not.toContain('ignored.txt');
      expect(lambdaFiles).toEqual(
        expect.arrayContaining([
          expect.stringContaining(
            'node_modules/.pnpm/@nestjs+common@1.0.0/node_modules/@nestjs/common/index.js'
          ),
        ])
      );

      const lambdaOutputDir = await realpath(
        await mkdtemp(join(tmpdir(), 'pnpm-cjs-lambda-'))
      );
      try {
        await expect(
          extractAndExecuteLambda(lambda, lambdaOutputDir)
        ).resolves.toBeUndefined();
      } finally {
        await rm(lambdaOutputDir, { recursive: true, force: true });
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  30000
);

it('extractAndExecuteLambda throws with invalid code', async () => {
  const validLambda = new NodejsLambda({
    runtime: 'nodejs22.x',
    handler: 'index.js',
    files: {
      'index.js': new FileBlob({
        data: 'export default (req, res) => res.end("hi");',
      }),
      'package.json': new FileBlob({ data: '{"type": "module"}' }),
    },
    shouldAddHelpers: false,
    shouldAddSourcemapSupport: true,
    awsLambdaHandler: '',
  });
  // esm/cjs mixture which will fail on node 20
  const invalidLambda = new NodejsLambda({
    runtime: 'nodejs22.x',
    handler: 'index.js',
    files: {
      'index.js': new FileBlob({
        data: 'module.exports = (req, res) => res.end("hi");',
      }),
      'package.json': new FileBlob({ data: '{"type": "module"}' }),
    },
    shouldAddHelpers: false,
    shouldAddSourcemapSupport: true,
    awsLambdaHandler: '',
  });
  const validTempDir = await mkdtemp(join(tmpdir(), 'lambda-test-valid-'));
  const invalidTempDir = await mkdtemp(join(tmpdir(), 'lambda-test-invalid-'));
  await expect(
    extractAndExecuteLambda(validLambda, validTempDir)
  ).resolves.toBeUndefined();
  await expect(
    extractAndExecuteLambda(invalidLambda, invalidTempDir)
  ).rejects.toThrow();
});

it('uses the natural index output for an isolated V2 service', async () => {
  // This checks output names, not framework installation. A dependency-free
  // handler keeps registry/Windows install latency out of the test deadline.
  const workDir = await realpath(
    await mkdtemp(join(tmpdir(), 'isolated-v2-service-'))
  );
  try {
    await writeFile(
      join(workDir, 'package.json'),
      JSON.stringify({ name: 'isolated-v2-service', type: 'module' })
    );
    await writeFile(
      join(workDir, 'index.js'),
      'export default (req, res) => res.end("hello");'
    );

    const result = (await build({
      files: {},
      workPath: workDir,
      config: {
        ...defaultConfig,
        projectSettings: { installCommand: '' },
        serviceName: 'js-api',
      },
      meta,
      entrypoint: 'package.json',
      repoRootPath: workDir,
      service: { name: 'js-api' },
    })) as BuildResultV2Typical;

    const lambda = result.output.index as unknown as NodejsLambda;
    expect(result.routes?.some(route => route.dest === '/index')).toBe(true);
    expect(result.output.index).toBeDefined();
    expect(result.output['_svc/js-api/index']).toBeUndefined();
    expect(result.output['/_svc/js-api/index']).toBeUndefined();
    expect(lambda.handler).toBe('index.mjs');
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}, 30000);

it('rejects a service whose entrypoint sets the Edge runtime', async () => {
  // Build the entrypoint in a temp dir rather than a committed fixture: the
  // "successful builds" loop above auto-discovers every directory under
  // fixtures/ and asserts it builds, but this entrypoint is meant to fail.
  const workDir = await realpath(
    await mkdtemp(join(tmpdir(), 'edge-runtime-service-'))
  );
  await writeFile(
    join(workDir, 'package.json'),
    JSON.stringify({
      name: 'edge-runtime-service',
      version: '1.0.0',
      type: 'module',
    })
  );
  await writeFile(
    join(workDir, 'index.js'),
    [
      "export const config = { runtime: 'edge' };",
      '',
      'export async function GET() {',
      "  return new Response('hello from the edge');",
      '}',
    ].join('\n')
  );

  await expect(
    build({
      files: {},
      workPath: workDir,
      config: {
        ...defaultConfig,
        // Skip install — the build must fail before any heavy work.
        projectSettings: { installCommand: '' },
        serviceName: 'edge-api',
      },
      meta,
      entrypoint: 'index.js',
      repoRootPath: workDir,
      service: { name: 'edge-api' },
    })
  ).rejects.toThrow(
    'Edge Runtime is not supported in services. Service "edge-api"'
  );
}, 30000);

it('prefixes emitted service route sources with routePrefix', async () => {
  const fixtureName = '01-express-index-ts-esm';
  const fixtureSource = join(__dirname, 'fixtures', fixtureName);
  const { workDir } = await getWorkDir(fixtureName, fixtureSource);

  const result = (await build({
    files: {},
    workPath: workDir,
    config: {
      ...defaultConfig,
      routePrefix: 'api/js',
      serviceName: 'js-api',
    },
    meta,
    entrypoint: 'package.json',
    repoRootPath: workDir,
  })) as BuildResultV2Typical;

  const lambda = getServiceLambda(result, 'js-api');
  expect(result.routes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        src: '^/api/js(?:/(.*))?$',
        dest: '/_svc/js-api/index',
      }),
    ])
  );
  expect(result.output.index).toBeUndefined();
  expect(lambda.handler).toContain('__vc_service_vc_init');
  expect(lambda.environment.VERCEL_SERVICE_ROUTE_PREFIX).toBe('/api/js');
  expect(lambda.environment.VERCEL_SERVICE_ROUTE_PREFIX_STRIP).toBe('1');
}, 30000);

it('emits a prefixed request.path transform so the runtime shim strips once', async () => {
  const fixtureName = '01-express-index-ts-esm';
  const fixtureSource = join(__dirname, 'fixtures', fixtureName);
  const { workDir } = await getWorkDir(fixtureName, fixtureSource);

  const result = (await build({
    files: {},
    workPath: workDir,
    config: {
      ...defaultConfig,
      routePrefix: 'api/js',
      serviceName: 'js-api',
    },
    meta,
    entrypoint: 'package.json',
    repoRootPath: workDir,
  })) as BuildResultV2Typical;

  // The catch-all capture group only matches the segment after the prefix, so
  // the transform must re-include the prefix. The runtime shim then performs
  // the single prefix strip, avoiding a double-strip when the suffix begins
  // with the prefix segment (e.g. `/api/js/api/js/...`).
  expect(result.routes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        src: '^/api/js(?:/(.*))?$',
        dest: '/_svc/js-api/index',
        transforms: [
          {
            type: 'request.path',
            op: 'set',
            args: '/api/js/$1',
          },
        ],
      }),
    ])
  );
}, 30000);

it('does not double-prefix routes already authored with routePrefix', async () => {
  const fixtureName = '04-hono-index-ts-esm';
  const fixtureSource = join(__dirname, 'fixtures', fixtureName);
  const { workDir } = await getWorkDir(fixtureName, fixtureSource);

  const result = (await build({
    files: {},
    workPath: workDir,
    config: {
      ...defaultConfig,
      routePrefix: 'api',
      serviceName: 'hono-api',
    },
    meta,
    entrypoint: 'package.json',
    repoRootPath: workDir,
  })) as BuildResultV2Typical;

  const lambda = getServiceLambda(result, 'hono-api');
  expect(result.routes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        src: pathToRegexp('/api/data').regexp.source,
        dest: '/_svc/hono-api/index',
        methods: ['GET'],
      }),
      expect.objectContaining({
        src: pathToRegexp('/api/user/:id').regexp.source,
        dest: '/_svc/hono-api/index',
        methods: ['GET'],
      }),
      expect.objectContaining({
        src: '^/api(?:/(.*))?$',
        dest: '/_svc/hono-api/index',
      }),
    ])
  );
  expect(result.output.index).toBeUndefined();
  expect(lambda.handler).toContain('__vc_service_vc_init');
}, 30000);

it('does not rewrite non-service route outputs', async () => {
  const fixtureName = '01-express-index-ts-esm';
  const fixtureSource = join(__dirname, 'fixtures', fixtureName);
  const { workDir } = await getWorkDir(fixtureName, fixtureSource);

  const result = (await build({
    files: {},
    workPath: workDir,
    config: defaultConfig,
    meta,
    entrypoint: 'package.json',
    repoRootPath: workDir,
  })) as BuildResultV2Typical;

  const lambda = result.output.index as unknown as NodejsLambda;
  expect(result.output['_svc/js-api/index']).toBeUndefined();
  expect(lambda.handler).toBe('index.mjs');
}, 30000);

it('strips service route prefixes for express apps at runtime', async () => {
  const fixtureName = '01-express-index-ts-esm';
  const fixtureSource = join(__dirname, 'fixtures', fixtureName);
  const { workDir, lambdaOutputDir } = await getWorkDir(
    fixtureName,
    fixtureSource
  );

  const result = (await build({
    files: {},
    workPath: workDir,
    config: {
      ...defaultConfig,
      routePrefix: 'api/js',
      serviceName: 'js-api',
    },
    meta,
    entrypoint: 'package.json',
    repoRootPath: workDir,
  })) as BuildResultV2Typical;

  const lambda = getServiceLambda(result, 'js-api');
  const response = await requestBuiltLambda({
    lambda,
    dir: lambdaOutputDir,
    path: '/api/js/user/123',
    routePrefix: '/api/js',
  });

  expect(response.status).toBe(200);
  expect(readLambdaResponseBody(response)).toBe('Hello World');
}, 30000);

it('emits crons[] and a dispatcher shim for a schedule-triggered service', async () => {
  const fixtureName = '20-cron-default-export';
  const fixtureSource = join(__dirname, 'fixtures', fixtureName);
  const { workDir } = await getWorkDir(fixtureName, fixtureSource);

  const result = (await build({
    files: {},
    workPath: workDir,
    config: {
      ...defaultConfig,
      serviceName: 'cleanup',
    },
    meta,
    entrypoint: 'index.mjs',
    repoRootPath: workDir,
    service: {
      name: 'cleanup',
      type: 'job',
      trigger: 'schedule',
      schedule: '0 0 * * *',
    },
  })) as BuildResultV2Typical;

  // Build result includes the cron entry the CLI/orchestrator consumes.
  expect(result.crons).toEqual([
    expect.objectContaining({
      path: '/_svc/cleanup/crons/index/cron',
      schedule: '0 0 * * *',
    }),
  ]);

  // Lambda is mounted at the internal service path.
  const lambda = getServiceLambda(result, 'cleanup');
  expect(lambda).toBeDefined();

  // Lambda handler points at the dispatcher shim, not the user file.
  expect(lambda.handler).toContain('__vc_cron_dispatch');

  // The dispatcher shim is in the lambda bundle and embeds the route
  // table inline (not via lambda env, since AWS Lambda rejects env var
  // names with leading underscores).
  expect(lambda.files).toBeDefined();
  const dispatcherFileKey = Object.keys(lambda.files!).find(k =>
    k.endsWith('__vc_cron_dispatch.mjs')
  );
  expect(dispatcherFileKey).toBeDefined();
  const dispatcherFile = lambda.files![dispatcherFileKey!] as unknown as {
    data: Buffer | string;
  };
  const dispatcherSource =
    typeof dispatcherFile.data === 'string'
      ? dispatcherFile.data
      : dispatcherFile.data.toString('utf-8');
  expect(dispatcherSource).toContain(
    `JSON.parse('{"/_svc/cleanup/crons/index/cron":"default"}')`
  );
  expect(lambda.environment.__VC_CRON_ROUTES).toBeUndefined();

  // No catchall route — cron services only respond at their internal cron path.
  const hasCatchall = result.routes?.some(
    r => typeof r.src === 'string' && r.src.includes('(.*)')
  );
  expect(hasCatchall).toBe(false);
}, 60000);

it('rejects entrypoints with named-function (module:function) syntax', async () => {
  const fixtureName = '01-express-index-ts-esm';
  const fixtureSource = join(__dirname, 'fixtures', fixtureName);
  const { workDir } = await getWorkDir(fixtureName, fixtureSource);

  await expect(
    build({
      files: {},
      workPath: workDir,
      config: {
        ...defaultConfig,
        // fs-detectors sets `handlerFunction` from `entrypoint:
        // "file.ts:foo"` colon syntax. JS-land has no precedent for
        // named-function entrypoints — the guard rejects it loudly.
        handlerFunction: 'someHandler',
      },
      meta,
      entrypoint: 'src/server.ts',
      repoRootPath: workDir,
    })
  ).rejects.toThrow(/Named-function entrypoints are not supported/);
}, 30000);

it('strips service route prefixes for hono apps at runtime', async () => {
  const fixtureName = '04-hono-index-ts-esm';
  const fixtureSource = join(__dirname, 'fixtures', fixtureName);
  const { workDir, lambdaOutputDir } = await getWorkDir(
    fixtureName,
    fixtureSource
  );

  const result = (await build({
    files: {},
    workPath: workDir,
    config: {
      ...defaultConfig,
      routePrefix: 'api',
      serviceName: 'hono-api',
    },
    meta,
    entrypoint: 'package.json',
    repoRootPath: workDir,
  })) as BuildResultV2Typical;

  const lambda = getServiceLambda(result, 'hono-api');
  const response = await requestBuiltLambda({
    lambda,
    dir: lambdaOutputDir,
    path: '/api/user/123',
    routePrefix: '/api',
  });

  expect(response.status).toBe(200);
  expect(readLambdaResponseBody(response)).toBe('User ID: 123');
}, 30000);

const extractAndExecuteLambda = async (
  lambda: NodejsLambda,
  dir: string,
  extractDirectly = false
) => {
  const { handlerPath, unzipPath } = await extractLambda(
    lambda,
    dir,
    extractDirectly
  );

  // Wrap in a Promise to properly wait for the process to exit
  await new Promise<void>((resolve, reject) => {
    const fakeLambdaProcess = execa('node', [handlerPath], {
      cwd: unzipPath,
      // Servers that listen on `PORT || 3000` get a free port instead, since
      // other packages' tests may hold port 3000 on the same CI runner.
      env: { PORT: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderr = '';
    let stdout = '';
    fakeLambdaProcess.stderr?.on('data', data => {
      stderr += data.toString();
    });
    fakeLambdaProcess.stdout?.on('data', data => {
      stdout += data.toString();
    });

    let settled = false;
    const settle = (fn: () => void) => {
      if (!settled) {
        settled = true;
        fn();
      }
    };

    fakeLambdaProcess.on('error', error => {
      console.error(error);
      settle(() => reject(error));
    });

    fakeLambdaProcess.on('exit', (code, signal) => {
      // Killed by our timeout - success
      if (signal === 'SIGTERM' || signal === 'SIGKILL') {
        return settle(() => resolve());
      }
      // Process exited on its own
      if (code !== 0) {
        const output = stderr || stdout || '(no output)';
        return settle(() =>
          reject(
            new Error(
              `Process exited with code ${code} and signal ${signal}\n${output}`
            )
          )
        );
      }
      settle(() => resolve());
    });

    // Kill the process after a short delay if it's still running
    setTimeout(() => {
      if (!fakeLambdaProcess.killed) {
        fakeLambdaProcess.kill('SIGTERM');
      }
    }, 1000);
    // Force kill if SIGTERM didn't work
    setTimeout(() => {
      if (!fakeLambdaProcess.killed) {
        fakeLambdaProcess.kill('SIGKILL');
      }
    }, 1500);
    // Force resolve after timeout even if exit event hasn't fired
    setTimeout(() => {
      settle(() => resolve());
    }, 2000);
  });
};

const extractLambda = async (
  lambda: NodejsLambda,
  dir: string,
  extractDirectly = false
) => {
  const out = await lambda.createZip();
  const lambdaZipPath = join(dir, 'lambda.zip');
  await writeFile(lambdaZipPath, new Uint8Array(out));

  // When extractDirectly is true, extract to dir directly (for debug output)
  // Otherwise, extract to dir/lambda subfolder
  const unzipPath = extractDirectly ? dir : join(dir, 'lambda');
  if (process.platform === 'win32') {
    const tar = join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32',
      'tar.exe'
    );
    await mkdir(unzipPath, { recursive: true });
    await execa(tar, ['-xf', lambdaZipPath, '-C', unzipPath], {
      stdio: 'ignore',
    });
  } else {
    await execa('unzip', ['-o', lambdaZipPath, '-d', unzipPath], {
      stdio: 'ignore',
    });
  }

  return {
    unzipPath,
    handlerPath: join(unzipPath, lambda.handler),
  };
};

const getServiceLambda = (result: BuildResultV2Typical, serviceName: string) =>
  result.output[`_svc/${serviceName}/index`] as unknown as NodejsLambda;

const requestBuiltLambda = async (args: {
  lambda: NodejsLambda;
  dir: string;
  path: string;
  routePrefix: string;
}) => {
  const { handlerPath } = await extractLambda(args.lambda, args.dir);
  const originalEmit = HttpServer.prototype.emit;
  const originalRoutePrefix = process.env.VERCEL_SERVICE_ROUTE_PREFIX;
  const originalStrip = process.env.VERCEL_SERVICE_ROUTE_PREFIX_STRIP;

  process.env.VERCEL_SERVICE_ROUTE_PREFIX = args.routePrefix;
  process.env.VERCEL_SERVICE_ROUTE_PREFIX_STRIP = '1';

  try {
    const { handler, onExit } = await createServerlessEventHandler(
      handlerPath,
      {
        mode: 'buffer',
        shouldAddHelpers: false,
      }
    );

    try {
      return await handler({
        method: 'GET',
        url: args.path,
        headers: {
          host: 'example.com',
          'x-forwarded-host': 'example.com',
        },
      } as unknown as IncomingMessage);
    } finally {
      await onExit();
    }
  } finally {
    HttpServer.prototype.emit = originalEmit;
    delete (globalThis as any)[SERVICE_ROUTE_PREFIX_PATCH];
    restoreEnvVar('VERCEL_SERVICE_ROUTE_PREFIX', originalRoutePrefix);
    restoreEnvVar('VERCEL_SERVICE_ROUTE_PREFIX_STRIP', originalStrip);
  }
};

const readLambdaResponseBody = (
  response: Awaited<ReturnType<typeof requestBuiltLambda>>
) => {
  if (response.body === null) {
    return '';
  }

  return Buffer.isBuffer(response.body)
    ? response.body.toString(response.encoding)
    : '';
};

const restoreEnvVar = (name: string, value: string | undefined) => {
  if (typeof value === 'string') {
    process.env[name] = value;
  } else {
    delete process.env[name];
  }
};
