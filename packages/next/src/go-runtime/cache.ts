import { createHash } from 'crypto';
import { mkdir, utimes } from 'fs/promises';
import { tmpdir } from 'os';
import { isAbsolute, join, relative, resolve, sep } from 'path';
import { create, extract, list } from 'tar';
import {
  lstat,
  mkdirp,
  mkdtemp,
  pathExists,
  realpath,
  remove,
  rename,
} from 'fs-extra';
import {
  debug,
  glob,
  normalizePath,
  type Files,
  type PrepareCacheOptions,
} from '@vercel/build-utils';
import {
  localCacheDir,
  materializeGoCacheDirectory,
  removeGoCacheTree,
} from '@vercel/go/dist/toolchain';

const GO_BUILD_CACHE_ARCHIVE = 'go-build.tar';
const MAX_CACHE_ENTRY_DEPTH = 1024;

const pendingGoCacheOperations = new Map<
  string,
  { kind: string; promise: Promise<void> }
>();

async function withGoCacheLock(
  workPath: string,
  kind: string,
  run: () => Promise<void>
): Promise<void> {
  const key = resolve(workPath);
  const pending = pendingGoCacheOperations.get(key);
  if (pending?.kind === kind) return pending.promise;
  const operation = {
    kind,
    promise: (async () => {
      await pending?.promise;
      await run();
    })(),
  };
  pendingGoCacheOperations.set(key, operation);
  try {
    await operation.promise;
  } finally {
    if (pendingGoCacheOperations.get(key) === operation) {
      pendingGoCacheOperations.delete(key);
    }
  }
}

function goBuildCacheRoot(): string {
  const uid = process.getuid?.();
  return uid === undefined
    ? join(tmpdir(), 'vercel-next-go-build')
    : join(tmpdir(), `vercel-next-go-build-${uid}`);
}

function externalGoBuildCachePath(workPath: string): string {
  const hash = createHash('sha256')
    .update(resolve(workPath))
    .digest('hex')
    .slice(0, 16);
  return join(goBuildCacheRoot(), hash);
}

// lstat: a symlink here would point the cache at a directory we do not own.
async function isPrivateDirectory(dir: string): Promise<boolean> {
  try {
    const stats = await lstat(dir);
    if (!stats.isDirectory()) return false;
    if (process.platform === 'win32') return true;
    const uid = process.getuid?.();
    return (
      (stats.mode & 0o077) === 0 && (uid === undefined || stats.uid === uid)
    );
  } catch {
    return false;
  }
}

async function ensurePrivateDirectory(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (!(await isPrivateDirectory(dir))) {
    throw new Error(`Go build cache directory is not private: ${dir}`);
  }
}

function isWithin(root: string, path: string): boolean {
  const pathFromRoot = relative(root, path);
  return (
    pathFromRoot !== '..' &&
    !pathFromRoot.startsWith(`..${sep}`) &&
    !isAbsolute(pathFromRoot)
  );
}

async function restoreGoBuildCache(
  archive: string,
  cacheDir: string
): Promise<void> {
  const directoryTimes: Array<{ path: string; atime: Date; mtime: Date }> = [];
  // Validation handles corrupt snapshots before extraction starts. Keep
  // filesystem failures visible when restoring a validated archive.
  await extract({
    file: archive,
    cwd: cacheDir,
    strict: true,
    maxDepth: MAX_CACHE_ENTRY_DEPTH,
    preserveOwner: false,
    filter: (_path, entry) =>
      'type' in entry && (entry.type === 'File' || entry.type === 'Directory'),
    onReadEntry(entry) {
      if (entry.type === 'Directory' && entry.mtime) {
        const path = resolve(cacheDir, entry.path);
        if (isWithin(cacheDir, path)) {
          directoryTimes.push({
            path,
            atime: entry.atime || entry.mtime,
            mtime: entry.mtime,
          });
        }
      }
    },
  });
  // tar restores directory times before writing children, which changes them
  // again. Go also uses executable-cache directory mtimes to expire entries.
  const root = await realpath(cacheDir);
  for (const entry of directoryTimes.reverse()) {
    if (
      (await lstat(entry.path)).isDirectory() &&
      isWithin(root, await realpath(entry.path))
    ) {
      await utimes(entry.path, entry.atime, entry.mtime);
    }
  }
}

/** The compiler requires a physical build cache outside its source tree. */
export async function prepareGoBuildCache(workPath: string): Promise<string> {
  const externalCache = externalGoBuildCachePath(workPath);
  const archive = join(workPath, localCacheDir, GO_BUILD_CACHE_ARCHIVE);
  await withGoCacheLock(workPath, 'hydrate', async () => {
    await ensurePrivateDirectory(goBuildCacheRoot());
    await ensurePrivateDirectory(externalCache);
    if (await pathExists(archive)) {
      try {
        // Validate before extracting: tar can reject while entry writes are
        // still pending, leaving a partially restored cache behind.
        let invalidPath = false;
        await list({
          file: archive,
          strict: true,
          onReadEntry(entry) {
            const parts = entry.path.split('/');
            if (
              isAbsolute(entry.path) ||
              /^[A-Za-z]:/.test(entry.path) ||
              entry.path.includes('\\') ||
              entry.path.includes('\0') ||
              parts.includes('..') ||
              parts.length > MAX_CACHE_ENTRY_DEPTH
            ) {
              invalidPath = true;
            }
          },
        });
        if (invalidPath) {
          throw Object.assign(new Error('Invalid Go build-cache entry path'), {
            code: 'TAR_ENTRY_INVALID',
          });
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (
          !code ||
          (!code.startsWith('TAR_') &&
            code !== 'Z_DATA_ERROR' &&
            code !== 'Z_BUF_ERROR')
        ) {
          throw error;
        }
        debug(`Ignoring invalid Go build-cache archive: ${error}`);
        await remove(archive);
        return;
      }
      await restoreGoBuildCache(archive, externalCache);
    }
  });
  return externalCache;
}

/** Keep SDK and module paths physical and stable before a compiler probes them. */
export async function materializeGoCache(workPath: string): Promise<void> {
  await withGoCacheLock(workPath, 'materialize', () =>
    materializeGoCacheDirectory(join(workPath, localCacheDir))
  );
}

async function snapshotGoBuildCache(
  externalCache: string,
  goCacheDir: string
): Promise<void> {
  await mkdirp(goCacheDir);
  const stagingDir = await mkdtemp(join(goCacheDir, '.go-build-'));
  try {
    const stagedArchive = join(stagingDir, GO_BUILD_CACHE_ARCHIVE);
    // Cache transport does not retain filesystem timestamps. Keep them inside
    // the archive so copying a cache does not make every entry look recently used.
    await create({ file: stagedArchive, cwd: externalCache, strict: true }, [
      '.',
    ]);
    await rename(stagedArchive, join(goCacheDir, GO_BUILD_CACHE_ARCHIVE));
    // A full archive replaces the previous snapshot, including entries Go
    // trimmed. Do not upload a stale raw cache alongside it.
    const previousCache = join(goCacheDir, 'go-build');
    if (await pathExists(previousCache)) {
      await removeGoCacheTree(previousCache);
    }
  } finally {
    await remove(stagingDir);
  }
}

/** Returns the service-local cache with repo-relative paths for restoration. */
export async function prepareGoCache({
  workPath,
  repoRootPath,
  externalBuildCache = false,
}: Pick<PrepareCacheOptions, 'workPath' | 'repoRootPath'> & {
  externalBuildCache?: boolean;
}): Promise<Files> {
  const root = repoRootPath || workPath;
  const goCacheDir = join(workPath, localCacheDir);
  await withGoCacheLock(
    workPath,
    externalBuildCache ? 'snapshot:external' : 'snapshot',
    async () => {
      await materializeGoCacheDirectory(goCacheDir);
      if (externalBuildCache) {
        const externalCache = externalGoBuildCachePath(workPath);
        if (
          (await isPrivateDirectory(goBuildCacheRoot())) &&
          (await isPrivateDirectory(externalCache))
        ) {
          await snapshotGoBuildCache(externalCache, goCacheDir);
        }
      }
    }
  );
  const mountpoint = relative(root, workPath) || undefined;
  return glob(normalizePath(`${localCacheDir}/**`), workPath, mountpoint);
}
