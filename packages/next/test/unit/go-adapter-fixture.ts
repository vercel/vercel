import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import Module, { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';

// The upstream producer is implemented in Next.js PR #100130. This fixture
// supplies equivalent outputs to test the shipped consumer independently.

const exec = promisify(execFile);
const require = createRequire(import.meta.url);

const packageRoot = resolve(__dirname, '../..');
export const fixtureRoot = join(__dirname, 'fixtures/go-adapter');
export const adapterPath = join(packageRoot, 'dist/adapter/index.js');
export const packagerPath = join(packageRoot, 'dist/go-runtime/packager.js');

export type Adapter = { onBuildComplete(context: unknown): Promise<void> };

export const outputHash = (value: Buffer | string) =>
  createHash('sha256').update('file:').update(value).digest('hex');

/** Builds the fixture's Go route as a static linux/amd64 server in `work`. */
export async function buildGoRouteServer(work: string): Promise<string> {
  const userServerPath = join(work, 'route-linux-amd64');
  await exec(
    'go',
    ['build', '-o', userServerPath, join(fixtureRoot, 'main.go')],
    {
      env: {
        ...process.env,
        GOOS: 'linux',
        GOARCH: 'amd64',
        CGO_ENABLED: '0',
      },
      timeout: 120_000,
    }
  );
  return userServerPath;
}

/**
 * A new project in `work` and the adapter context `next build` would pass for
 * it: Go routes `/api/go-a` and `/api/go-b` (optionally with
 * `assets/message.txt`), and Node routes `/api/node-a` and `/api/node-b`.
 */
export async function makeAdapterContext({
  work,
  userServerPath,
  includeGo = true,
  includeNode = true,
  includeGoAssets = true,
  includeGoMiddleware = false,
}: {
  work: string;
  userServerPath: string;
  includeGo?: boolean;
  includeNode?: boolean;
  includeGoAssets?: boolean;
  includeGoMiddleware?: boolean;
}) {
  const projectDir = await mkdtemp(join(work, 'project-'));
  const distDir = join(projectDir, '.next');
  await mkdir(distDir, { recursive: true });
  await writeFile(
    join(projectDir, 'package.json'),
    JSON.stringify({ private: true, engines: { node: '22.x' } })
  );
  await writeFile(
    join(distDir, 'routes-manifest.json'),
    JSON.stringify({
      version: 3,
      basePath: '',
      headers: [],
      redirects: [],
      rewrites: { beforeFiles: [], afterFiles: [], fallback: [] },
      staticRoutes: [],
      dynamicRoutes: [],
      dataRoutes: [],
    })
  );
  const staticFile = join(distDir, 'fixture.txt');
  await writeFile(staticFile, 'static producer output');

  const nodeOutputs = includeNode
    ? await Promise.all(
        ['node-a', 'node-b'].map(async name => {
          const sourceFile = `app/api/${name}/route.js`;
          const filePath = join(distDir, `server/app/api/${name}/route.js`);
          await mkdir(join(projectDir, `app/api/${name}`), {
            recursive: true,
          });
          await mkdir(join(distDir, `server/app/api/${name}`), {
            recursive: true,
          });
          await writeFile(
            join(projectDir, sourceFile),
            'export function GET() {}'
          );
          await writeFile(
            filePath,
            'exports.handler = (_req, res) => res.end("node");'
          );
          return {
            type: 'APP_ROUTE',
            runtime: 'nodejs',
            id: `/api/${name}`,
            pathname: `/api/${name}`,
            sourcePage: `/api/${name}/route`,
            filePath,
            assets: {},
            assetsHashes: {},
            config: {},
          };
        })
      )
    : [];
  const goOutputs = includeGo
    ? await Promise.all(
        ['go-a', 'go-b'].map(async name => {
          const sourceFile = `app/api/${name}/route.go`;
          const filePath = join(distDir, `server/app/api/${name}/route`);
          await mkdir(join(projectDir, `app/api/${name}`), {
            recursive: true,
          });
          await cp(join(fixtureRoot, 'main.go'), join(projectDir, sourceFile));
          await mkdir(dirname(filePath), { recursive: true });
          await cp(userServerPath, filePath);

          const assets: Record<string, string> = {};
          const assetsHashes: Record<string, string> = {
            [relative(projectDir, filePath).replace(/\\/g, '/')]: outputHash(
              await readFile(filePath)
            ),
          };
          if (includeGoAssets) {
            const assetPath = join(projectDir, `${name}-message.txt`);
            const asset = `asset from ${name}`;
            await writeFile(assetPath, asset);
            assets['assets/message.txt'] = assetPath;
            assetsHashes['assets/message.txt'] = outputHash(asset);
          }

          return {
            type: 'APP_ROUTE',
            runtime: 'go',
            id: `/api/${name}`,
            pathname: `/api/${name}`,
            sourcePage: `/api/${name}/route`,
            filePath,
            assets,
            assetsHashes,
            config: name === 'go-b' ? { maxDuration: 19 } : {},
          };
        })
      )
    : [];

  // Next.js attaches no assets to a native Go proxy (vercel/next.js#102806).
  let middleware: Record<string, unknown> | undefined;
  if (includeGoMiddleware) {
    const filePath = join(distDir, 'server/proxy');
    await writeFile(join(projectDir, 'proxy.go'), 'package main');
    await mkdir(dirname(filePath), { recursive: true });
    await cp(userServerPath, filePath);
    middleware = {
      type: 'MIDDLEWARE',
      runtime: 'go',
      id: '/_middleware',
      pathname: '/_middleware',
      sourcePage: '/proxy',
      filePath,
      assets: {},
      assetsHashes: {},
      config: {
        matchers: [
          {
            source: '/protected/:path*',
            sourceRegex: '^/protected/.*$',
            has: undefined,
            missing: undefined,
          },
        ],
      },
    };
  }

  return {
    projectDir,
    repoRoot: projectDir,
    distDir,
    nextVersion: '16.3.0-canary.96',
    buildId: 'go-adapter-contract-fixture',
    config: {
      basePath: '',
      pageExtensions: ['js'],
      htmlLimitedBots: 'GoContractBot',
    },
    outputs: {
      appRoutes: [...nodeOutputs, ...goOutputs],
      appPages: [],
      pages: [],
      pagesApi: [],
      prerenders: [],
      ...(middleware && { middleware }),
      staticFiles: [
        {
          type: 'STATIC_FILE',
          id: 'fixture-static',
          pathname: '/_next/static/fixture.txt',
          filePath: staticFile,
        },
      ],
    },
    routing: {
      beforeMiddleware: [],
      beforeFiles: [],
      afterFiles: [],
      fallback: [],
      dynamicRoutes: [],
      onMatch: [],
      shouldNormalizeNextData: false,
      rsc: {
        header: 'RSC',
        prefetchHeader: 'Next-Router-Prefetch',
        prefetchSegmentHeader: 'Next-Router-Segment-Prefetch',
        prefetchSegmentDirSuffix: '.segments',
        prefetchSegmentSuffix: '.segment.rsc',
        varyHeader: 'RSC, Next-Router-State-Tree',
        contentTypeHeader: 'text/x-component',
      },
    },
  };
}

const originalAdapterConfig = process.env.NEXT_ADAPTER_VERCEL_CONFIG;
const originalPackagerPath = process.env.NEXT_ADAPTER_VERCEL_GO_PACKAGER_PATH;

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}

/**
 * The shipped adapter, freshly loaded with the fixture's function config, and
 * with the shipped Go packager unless `withGoHost` is false. Call
 * `unloadAdapter` afterwards to restore `NEXT_ADAPTER_VERCEL_*`.
 */
export function loadAdapter(withGoHost = true): Adapter {
  process.env.NEXT_ADAPTER_VERCEL_CONFIG = JSON.stringify({
    functions: {
      'app/api/go-a/route.go': {
        maxDuration: 17,
        architecture: 'x86_64',
        regions: ['sfo1'],
      },
      'app/api/go-b/route.go': { maxDuration: 7 },
    },
  });
  if (withGoHost) {
    process.env.NEXT_ADAPTER_VERCEL_GO_PACKAGER_PATH = packagerPath;
  } else {
    delete process.env.NEXT_ADAPTER_VERCEL_GO_PACKAGER_PATH;
  }
  delete require.cache[adapterPath];
  return require(adapterPath) as Adapter;
}

/**
 * Restores `NEXT_ADAPTER_VERCEL_*` and forgets the loaded adapter, so the next
 * `loadAdapter` reads the env again.
 */
export function unloadAdapter(): void {
  restoreEnv('NEXT_ADAPTER_VERCEL_CONFIG', originalAdapterConfig);
  restoreEnv('NEXT_ADAPTER_VERCEL_GO_PACKAGER_PATH', originalPackagerPath);
  delete require.cache[adapterPath];
}

/**
 * Replaces `@vercel/container` for the shipped Go packager, which loads it at
 * run time from `dist/go-runtime`, so tests can run the shipped adapter and
 * packager without building real images. Returns a function that restores it.
 */
export function stubShippedContainer(container: unknown): () => void {
  const resolved = createRequire(packagerPath).resolve('@vercel/container');
  const previous = require.cache[resolved];
  const stub = new Module(resolved);
  stub.filename = resolved;
  stub.loaded = true;
  stub.exports = container;
  require.cache[resolved] = stub;
  return () => {
    if (previous) require.cache[resolved] = previous;
    else delete require.cache[resolved];
  };
}
