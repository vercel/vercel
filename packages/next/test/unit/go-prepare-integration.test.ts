import { afterEach, expect, it, vi } from 'vitest';
import {
  chmod,
  copy,
  lstat,
  mkdtemp,
  mkdirp,
  pathExists,
  readFile,
  readdir,
  realpath,
  remove,
  utimes,
  writeFile,
} from 'fs-extra';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import execa from 'execa';
import crc32 from 'buffer-crc32';
import { download, normalizePath } from '@vercel/build-utils';
import { prepareCache } from '../../src';
import { prepareGoBuild } from '../../src/go-runtime/prepare';

let root: string | undefined;
const goExecutable = process.platform === 'win32' ? 'go.exe' : 'go';
const externalCaches = new Set<string>();
async function removeTree(directory: string): Promise<void> {
  if (!(await pathExists(directory))) return;
  // Downloaded Go modules deliberately have read-only directories.
  if ((await lstat(directory)).isDirectory()) {
    await chmod(directory, 0o700);
    for (const entry of await readdir(directory)) {
      await removeTree(join(directory, entry));
    }
  }
  await remove(directory);
}
afterEach(async () => {
  vi.unstubAllEnvs();
  if (root) await removeTree(root);
  for (const cache of externalCaches) await removeTree(cache);
  externalCaches.clear();
});

// Minimal stored ZIP for a local Go module proxy; no network service is needed.
function moduleZip(files: Record<string, string>): Buffer {
  const entries: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const filename = Buffer.from(`example.com/dependency@v1.0.0/${name}`);
    const data = Buffer.from(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc32.unsigned(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(filename.length, 26);
    entries.push(local, filename, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4, 28);
    central.writeUInt32LE(offset, 42);
    directory.push(central, filename);
    offset += local.length + filename.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...entries, ...directory, end]);
}

it.each([
  ['16.1.7', false],
  ['16.2.0-canary.27', false],
  ['16.2.0-canary.28', true],
] as const)('includes Go caches only when installed Next.js %s supports the adapter', async (nextVersion, supportsAdapter) => {
  root = await mkdtemp(join(tmpdir(), 'next-go-cache-version-'));
  await Promise.all([
    mkdirp(join(root, 'app/api')),
    mkdirp(join(root, 'node_modules/next')),
    mkdirp(join(root, '.next/cache')),
    mkdirp(join(root, '.vercel/cache/golang/pkg/mod')),
  ]);
  await Promise.all([
    writeFile(
      join(root, 'package.json'),
      JSON.stringify({ dependencies: { next: '16.4.0' } })
    ),
    writeFile(
      join(root, 'node_modules/next/package.json'),
      JSON.stringify({ name: 'next', version: nextVersion })
    ),
    writeFile(join(root, 'app/api/route.go'), 'package handler\n'),
    writeFile(join(root, '.next/cache/next-cache'), 'existing Next cache'),
    writeFile(
      join(root, '.vercel/cache/golang/pkg/mod/adapter-only'),
      'Go dependency cache'
    ),
  ]);
  vi.stubEnv('NEXT_ENABLE_ADAPTER', '0');
  vi.stubEnv('NEXT_BUILDER_INTEGRATION', '');
  const cacheOptions = {
    workPath: root,
    entrypoint: 'package.json',
    files: {},
    config: {},
  };
  const ordinaryCache = await prepareCache(cacheOptions);
  const ordinaryKeys = Object.keys(ordinaryCache).map(normalizePath).sort();
  vi.stubEnv('NEXT_ENABLE_ADAPTER', '1');

  const cache = await prepareCache(cacheOptions);
  const keys = Object.keys(cache).map(normalizePath);
  expect(
    keys.filter(key => !key.startsWith('.vercel/cache/golang/')).sort()
  ).toEqual(ordinaryKeys);
  if (process.platform !== 'win32') {
    expect(ordinaryKeys).toContain('.next/cache/next-cache');
    expect(ordinaryKeys).toContain('node_modules/next/package.json');
  }
  expect(keys.includes('.vercel/cache/golang/pkg/mod/adapter-only')).toBe(
    supportsAdapter
  );
});

it('prepares a cold dependency graph, preserves both Go caches through Next prepareCache, and builds offline after restoration', async () => {
  root = await mkdtemp(join(tmpdir(), 'next-go-dependency-cache-'));
  const repo = join(root, 'repo');
  const project = join(repo, 'services/web');
  const proxy = join(root, 'proxy');
  const versionDir = join(proxy, 'example.com/dependency/@v');
  const { stdout: version } = await execa('go', ['version'], {
    env: { ...process.env, GOTOOLCHAIN: 'local' },
  });
  const installedVersion = /go(\d+\.\d+\.\d+)/.exec(version)?.[1];
  expect(installedVersion).toBeDefined();
  await Promise.all([
    mkdirp(join(project, 'app/api')),
    mkdirp(versionDir),
    mkdirp(join(project, '.next/cache')),
    mkdirp(join(project, 'node_modules/next')),
  ]);
  const depMod = `module example.com/dependency\ngo ${installedVersion}\n`;
  await Promise.all([
    writeFile(join(versionDir, 'v1.0.0.mod'), depMod),
    writeFile(
      join(versionDir, 'v1.0.0.info'),
      JSON.stringify({ Version: 'v1.0.0', Time: '2026-01-01T00:00:00Z' })
    ),
    writeFile(
      join(versionDir, 'v1.0.0.zip'),
      moduleZip({
        'go.mod': depMod,
        'dependency.go':
          'package dependency\nconst Value = "prepared dependency"\n',
      })
    ),
    writeFile(
      join(project, 'package.json'),
      JSON.stringify({ dependencies: { next: '16.2.0' } })
    ),
    writeFile(
      join(project, 'node_modules/next/package.json'),
      JSON.stringify({ name: 'next', version: '16.2.0' })
    ),
    writeFile(
      join(project, 'go.mod'),
      `module example.com/app\ngo ${installedVersion}\nrequire example.com/dependency v1.0.0\n`
    ),
    writeFile(
      join(project, 'app/api/route.go'),
      'package handler\nimport "example.com/dependency"\nvar Value = dependency.Value\n'
    ),
    writeFile(join(project, '.next/cache/next-cache'), 'existing Next cache'),
  ]);
  const env = {
    ...process.env,
    GOPROXY: pathToFileURL(proxy).href,
    GOSUMDB: 'off',
    GOPRIVATE: 'example.com/*',
    GONOPROXY: 'none',
  };
  const prepared = await prepareGoBuild({
    entryPath: project,
    env,
    isAdapterEnabled: true,
  });
  expect(prepared).toBeDefined();
  expect(await realpath(prepared!.TURBOPACK_GO!)).toBe(
    join(await realpath(prepared!.GOROOT!), 'bin', goExecutable)
  );
  externalCaches.add(prepared!.GOCACHE!);
  // The compiler canonicalizes paths and rejects build-cache/source overlap.
  expect(await realpath(prepared!.GOCACHE!)).not.toContain(
    await realpath(project)
  );
  expect(await realpath(prepared!.GOCACHE!)).not.toContain(
    await realpath(prepared!.GOMODCACHE!)
  );
  expect(
    await pathExists(
      join(prepared!.GOMODCACHE!, 'example.com/dependency@v1.0.0/dependency.go')
    )
  ).toBe(true);
  expect(await readFile(join(project, 'go.sum'), 'utf8')).toContain(
    'example.com/dependency v1.0.0 h1:'
  );

  const offline = {
    ...prepared,
    GOPROXY: 'off',
    GOSUMDB: 'off',
    GOVCS: '*:off',
    CGO_ENABLED: '0',
  };
  await execa(
    prepared!.TURBOPACK_GO!,
    ['build', '-mod=readonly', './app/api'],
    { cwd: project, env: offline, extendEnv: false }
  );
  await writeFile(
    join(prepared!.GOCACHE!, 'host-build-sentinel'),
    'persisted build cache'
  );
  const cacheEntryTime = new Date('2000-01-01T00:00:00.000Z');
  const executableCacheEntry = join('ff', `${'f'.repeat(64)}-d`);
  await mkdirp(join(prepared!.GOCACHE!, executableCacheEntry));
  await writeFile(
    join(prepared!.GOCACHE!, executableCacheEntry, 'executable'),
    'cached executable'
  );
  for (const entry of ['host-build-sentinel', executableCacheEntry]) {
    await utimes(
      join(prepared!.GOCACHE!, entry),
      cacheEntryTime,
      cacheEntryTime
    );
  }
  vi.stubEnv('NEXT_ENABLE_ADAPTER', '0');
  vi.stubEnv('NEXT_BUILDER_INTEGRATION', '');
  const cacheOptions = {
    workPath: project,
    repoRootPath: repo,
    entrypoint: 'package.json',
    files: {},
    config: {},
  };
  const ordinaryCache = await prepareCache(cacheOptions);
  const ordinaryKeys = Object.keys(ordinaryCache).map(normalizePath).sort();
  vi.stubEnv('NEXT_ENABLE_ADAPTER', '1');
  const cache = await prepareCache(cacheOptions);
  const keys = Object.keys(cache).map(normalizePath);
  expect(keys).toContain('services/web/.vercel/cache/golang/go-build.tar');
  expect(
    keys
      .filter(key => !key.startsWith('services/web/.vercel/cache/golang/'))
      .sort()
  ).toEqual(ordinaryKeys);
  if (process.platform !== 'win32') {
    expect(ordinaryKeys).toContain('services/web/.next/cache/next-cache');
    expect(ordinaryKeys).toContain(
      'services/web/node_modules/next/package.json'
    );
  }
  expect(
    keys.some(key =>
      key.startsWith('services/web/.vercel/cache/golang/pkg/mod/')
    )
  ).toBe(true);
  expect(
    keys.some(key =>
      key.startsWith('services/web/.vercel/cache/golang/go-build/')
    )
  ).toBe(false);

  for (const [adapter, integration] of [
    ['0', ''],
    ['1', '1'],
  ]) {
    vi.stubEnv('NEXT_ENABLE_ADAPTER', adapter);
    vi.stubEnv('NEXT_BUILDER_INTEGRATION', integration);
    const unchanged = await prepareCache(cacheOptions);
    expect(Object.keys(unchanged).map(normalizePath).sort()).toEqual(
      ordinaryKeys
    );
  }

  const freshRepo = join(root, 'restored');
  const freshProject = join(freshRepo, 'services/web');
  await copy(project, freshProject, {
    filter: filename =>
      !normalizePath(filename).includes('/.vercel/') &&
      !normalizePath(filename).includes('/.next/'),
  });
  await download(cache, freshRepo);
  await Promise.all([
    removeTree(repo),
    removeTree(proxy),
    removeTree(prepared!.GOCACHE!),
  ]);
  const restored = await prepareGoBuild({
    entryPath: freshProject,
    env: { ...env, GOPROXY: 'off' },
    isAdapterEnabled: true,
  });
  externalCaches.add(restored!.GOCACHE!);
  expect(await realpath(restored!.TURBOPACK_GO!)).toBe(
    join(await realpath(restored!.GOROOT!), 'bin', goExecutable)
  );
  expect(restored!.GOMODCACHE).toBe(
    join(freshProject, '.vercel/cache/golang/pkg/mod')
  );
  expect(restored!.GOCACHE).not.toBe(prepared!.GOCACHE);
  expect(await realpath(restored!.GOCACHE!)).not.toContain(
    await realpath(freshProject)
  );
  expect(
    await readFile(join(restored!.GOCACHE!, 'host-build-sentinel'), 'utf8')
  ).toBe('persisted build cache');
  for (const entry of ['host-build-sentinel', executableCacheEntry]) {
    expect((await lstat(join(restored!.GOCACHE!, entry))).mtimeMs).toBe(
      cacheEntryTime.getTime()
    );
  }
  await execa(
    restored!.TURBOPACK_GO!,
    ['build', '-mod=readonly', './app/api'],
    {
      cwd: freshProject,
      env: {
        ...restored,
        GOPROXY: 'off',
        GOSUMDB: 'off',
        GOVCS: '*:off',
        CGO_ENABLED: '0',
      },
      extendEnv: false,
    }
  );
});
