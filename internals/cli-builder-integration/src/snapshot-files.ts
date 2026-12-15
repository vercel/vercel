import { randomUUID } from 'node:crypto';
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';

const SNAPSHOT_FILE_REGEX = /^[A-Za-z0-9_]{1,64}\.json$/;

export const GLOBAL_CONFIG_SNAPSHOT_FILE_REGEX = /^ecfg_[A-Za-z0-9]+\.json$/;
export const FLAGS_SNAPSHOT_FILE_REGEX =
  /^(prj_[A-Za-z0-9]+|[a-f0-9]{64})\.json$/;

/**
 * Reads the snapshot files in `dir`, keyed by file name.
 */
export async function readSnapshots(dir: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    if (isNotFoundError(error)) {
      return files;
    }
    throw error;
  }
  for (const name of names) {
    if (SNAPSHOT_FILE_REGEX.test(name)) {
      files.set(name, await readFile(join(dir, name), 'utf8'));
    }
  }
  return files;
}

/**
 * Writes `files` into `dir` as owner-only files and removes other files in
 * `dir` whose names match `snapshotFileRegex`, so a snapshot that could not be
 * refreshed is not left behind. Writes nothing and returns `false` when `dir`
 * is not strictly inside `root`, or when any path between them is a symlink or
 * not a directory.
 */
export async function writeSnapshots(
  dir: string,
  root: string,
  files: Map<string, string>,
  snapshotFileRegex: RegExp
): Promise<boolean> {
  if (!(await ensureDirectoryWithin(dir, root))) {
    return false;
  }
  await Promise.all(
    [...files].map(([name, content]) =>
      writeFileAtomically(join(dir, name), content)
    )
  );
  const stale = (await readdir(dir)).filter(
    name => snapshotFileRegex.test(name) && !files.has(name)
  );
  await Promise.all(stale.map(name => rm(join(dir, name), { force: true })));
  return true;
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (isNotFoundError(error)) {
      return false;
    }
    throw error;
  }
}

async function ensureDirectoryWithin(
  dir: string,
  root: string
): Promise<boolean> {
  const rel = relative(root, dir);
  if (
    rel === '' ||
    rel === '..' ||
    rel.startsWith(`..${sep}`) ||
    isAbsolute(rel)
  ) {
    return false;
  }
  let current = root;
  for (const part of rel.split(sep).filter(Boolean)) {
    current = join(current, part);
    try {
      const stats = await lstat(current);
      if (!stats.isDirectory()) {
        return false;
      }
    } catch (error) {
      if (!isNotFoundError(error)) {
        throw error;
      }
      await mkdir(current, { mode: 0o700 });
    }
  }
  return true;
}

/**
 * Writes to a new owner-only file and renames it into place, so an existing
 * file or symlink at `path` is replaced instead of written through.
 */
async function writeFileAtomically(
  path: string,
  content: string
): Promise<void> {
  const tempPath = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempPath, content, { flag: 'wx', mode: 0o600 });
    await rename(tempPath, path);
  } finally {
    await rm(tempPath, { force: true });
  }
}

function isNotFoundError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'ENOENT'
  );
}
