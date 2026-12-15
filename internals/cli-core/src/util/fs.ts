import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import nodePath, {
  basename,
  dirname,
  extname,
  join,
  type PlatformPath,
} from 'node:path';
import { isErrnoException } from '@vercel/error-utils';
import { UnsafeWritePathError } from './errors-ts';

export function isDirectory(targetPath: string): boolean {
  try {
    return fs.lstatSync(targetPath).isDirectory();
  } catch {
    return false;
  }
}

async function lstatOrNull(path: string) {
  try {
    return await lstat(path);
  } catch (err: unknown) {
    if (
      isErrnoException(err) &&
      (err.code === 'ENOENT' || err.code === 'ENOTDIR')
    ) {
      return null;
    }
    throw err;
  }
}

const SYSTEM_ALIASES = new Set(['/etc', '/tmp', '/var']);

function commonAncestor(
  left: string,
  right: string,
  pathImpl: PlatformPath
): string {
  let ancestor = pathImpl.resolve(left);
  for (;;) {
    const rel = pathImpl.relative(ancestor, right);
    if (pathImpl.isAbsolute(rel)) return pathImpl.parse(right).root;
    if (rel !== '..' && !rel.startsWith(`..${pathImpl.sep}`)) return ancestor;
    const parent = pathImpl.dirname(ancestor);
    if (parent === ancestor) return ancestor;
    ancestor = parent;
  }
}

export function symlinkCheckPaths(
  path: string,
  root: string,
  pathImpl: PlatformPath = nodePath
): string[] {
  const destination = pathImpl.resolve(path);
  const resolvedRoot = pathImpl.resolve(root);
  const ancestor = commonAncestor(resolvedRoot, destination, pathImpl);
  const relativePath = pathImpl.relative(ancestor, destination);
  if (relativePath === '') return [destination];
  const segments = relativePath.split(pathImpl.sep);
  const paths = segments.map((_, index) =>
    pathImpl.join(ancestor, ...segments.slice(0, index + 1))
  );
  if (
    pathImpl.sep === '/' &&
    ancestor === '/' &&
    resolvedRoot !== '/' &&
    paths.length > 1 &&
    SYSTEM_ALIASES.has(paths[0])
  ) {
    return paths.slice(1);
  }
  return paths;
}

/**
 * Returns the directory where the symbolic link check of a write starts.
 * `directory` is the directory that the command writes to. `repoRoot` is the
 * repository root of a repository link. When that base is the working
 * directory or below it, the CLI built the path to it from checkout content
 * (a directory argument, a Root Directory), so the check starts at the
 * working directory. The working directory itself is always a real path.
 */
export function getWriteCheckRoot(
  workingDirectory: string,
  directory: string,
  repoRoot?: string,
  pathImpl: PlatformPath = nodePath
): string {
  const start = pathImpl.resolve(workingDirectory);
  const base = pathImpl.resolve(start, repoRoot ?? directory);
  const rel = pathImpl.relative(start, base);
  const isBelow =
    !pathImpl.isAbsolute(rel) &&
    rel !== '..' &&
    !rel.startsWith(`..${pathImpl.sep}`);
  return isBelow ? start : base;
}

/**
 * Throws `UnsafeWritePathError` for a symlinked or non-regular path below
 * `root`; returns an existing mode. Get `root` from `getWriteCheckRoot()`.
 * For a destination that is not below `root`, the check starts below the
 * common ancestor of the two.
 */
export async function inspectWritableFile(
  path: string,
  root: string
): Promise<number | undefined> {
  const paths = symlinkCheckPaths(path, root);
  const destination = paths[paths.length - 1];
  for (const [index, candidate] of paths.entries()) {
    const stats = await lstatOrNull(candidate);
    if (!stats) {
      return;
    }
    if (stats.isSymbolicLink()) {
      throw new UnsafeWritePathError(destination, candidate, 'symlink');
    }
    if (index < paths.length - 1) {
      if (!stats.isDirectory()) {
        throw new UnsafeWritePathError(destination, candidate, 'not_directory');
      }
      continue;
    }
    if (!stats.isFile()) {
      throw new UnsafeWritePathError(
        destination,
        candidate,
        'not_regular_file'
      );
    }
    return stats.mode & 0o777;
  }
}

/**
 * Returns a temporary file name that keeps the extension of `name`:
 * `.env.local` gives `.env.<random>.tmp.local`. The ignore rules for
 * `.env*.local` files then also apply to the temporary file.
 */
export function getTempFileName(name: string): string {
  const extension = extname(name);
  const stem = extension ? name.slice(0, -extension.length) : name;
  return `${stem}.${randomBytes(6).toString('hex')}.tmp${extension}`;
}

/**
 * Replaces `path` with a new file that holds `contents`, and never writes
 * through a symbolic link below `root` (see `inspectWritableFile`). The new
 * file gets `mode`. Without `mode`, it keeps the permissions of the file
 * that it replaces, or gets the default permissions of a new file.
 */
export async function writeFileNoFollow(
  path: string,
  contents: string,
  root: string,
  { mode }: { mode?: number } = {}
): Promise<void> {
  const existingMode = await inspectWritableFile(path, root);
  const directory = dirname(path);
  await mkdir(directory, { recursive: true });
  // Temp file + rename replaces the destination and does not follow it.
  const temp = join(directory, getTempFileName(basename(path)));
  const handle = await open(temp, 'wx', 0o600);
  try {
    await handle.writeFile(contents, 'utf8');
    await handle.chmod(mode ?? existingMode ?? 0o666 & ~process.umask());
    await handle.sync();
    await handle.close();
  } catch (error) {
    // The temporary file can hold secrets. Do not leave it on disk.
    await handle.close().catch(() => undefined);
    await unlink(temp).catch(() => undefined);
    throw error;
  }
  try {
    await rename(temp, path);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}
