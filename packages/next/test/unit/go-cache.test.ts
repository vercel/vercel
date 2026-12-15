import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  copy,
  lstat,
  mkdirp,
  mkdtemp,
  pathExists,
  readFile,
  readdir,
  realpath,
  remove,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'fs-extra';
import { tmpdir } from 'os';
import { join } from 'path';
import { create, extract, list } from 'tar';
import { download, normalizePath } from '@vercel/build-utils';
import { localCacheDir } from '@vercel/go/dist/toolchain';
import {
  materializeGoCache,
  prepareGoBuildCache,
  prepareGoCache,
} from '../../src/go-runtime/cache';

// Load the toolchain from source, as the @vercel/next bundle does, so the
// fs-extra mock below also applies to Go cache materialization.
vi.mock('@vercel/go/dist/toolchain', () => import('../../../go/src/toolchain'));
vi.mock('fs-extra', async importOriginal => {
  const { default: fs } = await importOriginal<{
    default: typeof import('fs-extra');
  }>();
  return { ...fs, default: fs, copy: vi.fn(fs.copy) };
});

vi.mock('tar', async importOriginal => {
  const tar = await importOriginal<typeof import('tar')>();
  return {
    ...tar,
    create: vi.fn(tar.create),
    extract: vi.fn(tar.extract),
    list: vi.fn(tar.list),
  };
});

const archiveName = 'go-build.tar';
const oldTime = new Date('2000-01-01T00:00:00Z');
let workPath: string;
const externalCaches = new Set<string>();

async function hydrate(project = workPath): Promise<string> {
  const externalCache = await prepareGoBuildCache(project);
  externalCaches.add(externalCache);
  return externalCache;
}

beforeEach(async () => {
  workPath = await mkdtemp(join(tmpdir(), 'shared-go-cache-'));
  const seed = join(workPath, 'seed');
  const cacheDir = join(workPath, localCacheDir);
  await mkdirp(seed);
  await mkdirp(cacheDir);
  await writeFile(join(seed, 'restored'), 'restored build cache');
  await utimes(join(seed, 'restored'), oldTime, oldTime);
  const tar = await vi.importActual<typeof import('tar')>('tar');
  await tar.create({ cwd: seed, file: join(cacheDir, archiveName) }, ['.']);
  await remove(seed);
});

afterEach(async () => {
  vi.clearAllMocks();
  await remove(workPath);
  for (const cache of externalCaches) await remove(cache);
  externalCaches.clear();
});

it('preserves entry ages through archive download and hydration without reviving removed entries', async () => {
  const externalCache = await hydrate();
  expect((await lstat(externalCache)).isSymbolicLink()).toBe(false);
  expect(await realpath(externalCache)).not.toContain(await realpath(workPath));
  expect(await readFile(join(externalCache, 'restored'), 'utf8')).toBe(
    'restored build cache'
  );
  expect((await stat(join(externalCache, 'restored'))).mtimeMs).toBe(
    oldTime.getTime()
  );

  const executableEntry = join('ab', `${'a'.repeat(64)}-d`);
  await mkdirp(join(externalCache, executableEntry));
  await writeFile(
    join(externalCache, executableEntry, 'program'),
    'executable'
  );
  await utimes(
    join(externalCache, executableEntry, 'program'),
    oldTime,
    oldTime
  );
  await utimes(join(externalCache, executableEntry), oldTime, oldTime);
  await writeFile(join(externalCache, 'compiled'), 'new build cache');
  await utimes(join(externalCache, 'compiled'), oldTime, oldTime);
  // An entry removed by Go's trim must not survive in a previous snapshot.
  await remove(join(externalCache, 'restored'));
  const legacyCache = join(workPath, localCacheDir, 'go-build');
  await mkdirp(legacyCache);
  await writeFile(join(legacyCache, 'restored'), 'stale snapshot entry');

  const files = await prepareGoCache({ workPath, externalBuildCache: true });
  expect(Object.keys(files).map(normalizePath)).toEqual([
    normalizePath(join(localCacheDir, archiveName)),
  ]);
  expect(await pathExists(legacyCache)).toBe(false);

  const freshProject = join(workPath, 'fresh');
  await download(files, freshProject);
  // The cache transport is free to change the archive file's own timestamps.
  const newTime = new Date('2025-01-01T00:00:00Z');
  await utimes(
    join(freshProject, localCacheDir, archiveName),
    newTime,
    newTime
  );
  const restored = await hydrate(freshProject);
  expect(await pathExists(join(restored, 'restored'))).toBe(false);
  expect(await readFile(join(restored, 'compiled'), 'utf8')).toBe(
    'new build cache'
  );
  expect((await stat(join(restored, 'compiled'))).mtimeMs).toBe(
    oldTime.getTime()
  );
  expect(
    await readFile(join(restored, executableEntry, 'program'), 'utf8')
  ).toBe('executable');
  expect((await stat(join(restored, executableEntry, 'program'))).mtimeMs).toBe(
    oldTime.getTime()
  );
  expect((await stat(join(restored, executableEntry))).mtimeMs).toBe(
    oldTime.getTime()
  );
});

it('omits the external build cache unless snapshotting is requested', async () => {
  const archivePath = join(workPath, localCacheDir, archiveName);
  const previousArchive = await readFile(archivePath);
  const externalCache = await hydrate();
  await writeFile(join(externalCache, 'next-only'), 'next build cache');
  const files = await prepareGoCache({ workPath });
  expect(Object.keys(files).map(normalizePath)).toEqual([
    normalizePath(join(localCacheDir, archiveName)),
  ]);
  expect(await readFile(archivePath)).toEqual(previousArchive);
});

const invalidEntryPaths: Record<string, string> = {
  'absolute path': '/incomplete',
  'Windows drive path': 'C:/incomplete',
  'Windows UNC path': '\\\\host\\share\\incomplete',
  'parent traversal': '../incomplete',
  'nested parent traversal': 'safe/../incomplete',
  'NUL path': 'incomplete\0suffix',
  'excessive depth': `${'a/'.repeat(1024)}incomplete`,
};

it.each([
  'truncated',
  'invalid checksum',
  'unrecognized',
  ...Object.keys(invalidEntryPaths),
])('discards a %s archive and restores a subsequent healthy cache', async corruption => {
  const seed = join(workPath, 'seed');
  const archivePath = join(workPath, localCacheDir, archiveName);
  await mkdirp(seed);
  await writeFile(join(seed, 'complete'), 'complete cache entry');
  await writeFile(join(seed, 'incomplete'), Buffer.alloc(4096, 'x'));
  const tar = await vi.importActual<typeof import('tar')>('tar');
  await tar.create(
    { cwd: seed, file: archivePath, portable: true, mtime: oldTime },
    ['complete', 'incomplete']
  );
  const archive = await readFile(archivePath);
  if (corruption === 'truncated') {
    // A complete entry precedes a second header with an incomplete body.
    await writeFile(archivePath, archive.subarray(0, 1536 + 100));
  } else if (corruption === 'invalid checksum') {
    // Alter the second header without updating its checksum.
    archive[1024] = 'x'.charCodeAt(0);
    await writeFile(archivePath, archive);
  } else if (corruption in invalidEntryPaths) {
    // A PAX header carries invalid paths in an otherwise valid archive.
    const metadata = new tar.Pax({
      path: invalidEntryPaths[corruption],
    }).encode();
    await writeFile(
      archivePath,
      Buffer.concat([
        archive.subarray(0, 1024),
        metadata,
        archive.subarray(1024),
      ])
    );
    await tar.list({ file: archivePath, strict: true });
  } else {
    await writeFile(archivePath, 'invalid tar archive');
  }
  await remove(seed);

  const externalCache = await hydrate();
  expect(await readdir(externalCache)).toEqual([]);
  expect(await pathExists(archivePath)).toBe(false);

  await writeFile(join(externalCache, 'compiled'), 'fresh build cache');
  const files = await prepareGoCache({
    workPath,
    externalBuildCache: true,
  });
  const freshProject = join(workPath, 'fresh');
  await download(files, freshProject);
  const restored = await hydrate(freshProject);
  expect(await readdir(restored)).toEqual(['compiled']);
  expect(await readFile(join(restored, 'compiled'), 'utf8')).toBe(
    'fresh build cache'
  );
});

it('preserves the archive and propagates filesystem read failures', async () => {
  const externalCache = await hydrate();
  const archivePath = join(workPath, localCacheDir, archiveName);
  const previousArchive = await readFile(archivePath);
  const error = Object.assign(new Error('permission denied'), {
    code: 'EACCES',
  });
  vi.mocked(list).mockImplementationOnce(async () => {
    throw error;
  });

  await expect(prepareGoBuildCache(workPath)).rejects.toBe(error);
  expect(await readFile(archivePath)).toEqual(previousArchive);
  expect(await readFile(join(externalCache, 'restored'), 'utf8')).toBe(
    'restored build cache'
  );
});

it('materializes a shared SDK once before a concurrent cache snapshot', async () => {
  const { default: fs } = await vi.importActual<{
    default: typeof import('fs-extra');
  }>('fs-extra');
  const cacheDir = join(workPath, localCacheDir);
  const globalSDK = join(workPath, 'shared-sdk');
  await remove(cacheDir);
  await mkdirp(join(globalSDK, 'bin'));
  await writeFile(join(globalSDK, 'bin/go'), 'shared Go executable');
  await symlink(globalSDK, cacheDir);
  let release!: () => void;
  const blocked = new Promise<void>(resolve => {
    release = resolve;
  });
  vi.mocked(copy).mockImplementationOnce(async (source, target) => {
    await blocked;
    await fs.copy(source, target);
  });
  const materializations = [
    materializeGoCache(workPath),
    materializeGoCache(workPath),
  ];
  const snapshot = prepareGoCache({ workPath });
  const settled = Promise.allSettled([...materializations, snapshot]);
  try {
    await vi.waitFor(() => expect(copy).toHaveBeenCalledTimes(1));
    expect((await lstat(cacheDir)).isSymbolicLink()).toBe(true);
  } finally {
    release();
    await settled;
  }
  await Promise.all(materializations);
  const files = await snapshot;
  expect(Object.keys(files).map(normalizePath)).toEqual([
    normalizePath(join(localCacheDir, 'bin/go')),
  ]);
  expect((await lstat(cacheDir)).isDirectory()).toBe(true);
  expect(await readFile(join(globalSDK, 'bin/go'), 'utf8')).toBe(
    'shared Go executable'
  );
  expect(copy).toHaveBeenCalledTimes(1);
});

it('serializes hydration and snapshotting while coalescing concurrent snapshots', async () => {
  const tar = await vi.importActual<typeof import('tar')>('tar');
  let release!: () => void;
  const blocked = new Promise<void>(resolve => {
    release = resolve;
  });
  vi.mocked(extract).mockImplementationOnce(async options => {
    externalCaches.add(options.cwd!);
    await blocked;
    await tar.extract(options);
    await writeFile(join(options.cwd!, 'compiled'), 'new build cache');
  });
  const hydration = hydrate();
  const snapshots = [
    prepareGoCache({ workPath, externalBuildCache: true }),
    prepareGoCache({ workPath, externalBuildCache: true }),
  ];
  const settled = Promise.allSettled([hydration, ...snapshots]);
  try {
    await vi.waitFor(() => expect(extract).toHaveBeenCalledTimes(1));
    expect(create).not.toHaveBeenCalled();
  } finally {
    release();
    await settled;
  }
  const externalCache = await hydration;
  const results = await Promise.all(snapshots);
  expect(results[0]).toEqual(results[1]);
  expect(create).toHaveBeenCalledTimes(1);
  await remove(externalCache);
  const restored = await hydrate();
  expect(await readFile(join(restored, 'compiled'), 'utf8')).toBe(
    'new build cache'
  );
});

it('preserves the prior archive and cleans staging files after a failed snapshot', async () => {
  const cacheDir = join(workPath, localCacheDir);
  const archivePath = join(cacheDir, archiveName);
  const previousArchive = await readFile(archivePath);
  const externalCache = await hydrate();
  await writeFile(join(externalCache, 'compiled'), 'new build cache');
  const legacyCache = join(cacheDir, 'go-build');
  await mkdirp(legacyCache);
  await writeFile(join(legacyCache, 'restored'), 'prior snapshot');
  vi.mocked(create).mockImplementationOnce(async options => {
    await writeFile(options.file, 'partial archive');
    throw new Error('archive creation failed');
  });

  await expect(
    prepareGoCache({ workPath, externalBuildCache: true })
  ).rejects.toThrow('archive creation failed');
  expect(await readFile(archivePath)).toEqual(previousArchive);
  expect(await readFile(join(legacyCache, 'restored'), 'utf8')).toBe(
    'prior snapshot'
  );
  expect((await readdir(cacheDir)).sort()).toEqual(['go-build', archiveName]);

  await prepareGoCache({ workPath, externalBuildCache: true });
  expect(await pathExists(legacyCache)).toBe(false);
  expect(await readdir(cacheDir)).toEqual([archiveName]);
  await remove(externalCache);
  expect(await readFile(join(await hydrate(), 'compiled'), 'utf8')).toBe(
    'new build cache'
  );
});
