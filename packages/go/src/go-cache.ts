import {
  chmod,
  copy,
  lstat,
  mkdtemp,
  readdir,
  readlink,
  realpath,
  remove,
  rename,
  symlink,
  unlink,
} from 'fs-extra';
import { join } from 'path';
import { debug } from '@vercel/build-utils';

/** Removes a Go cache tree, including read-only module directories. */
export async function removeGoCacheTree(path: string): Promise<void> {
  const stat = await lstat(path);
  if (stat.isDirectory()) {
    // Go's module cache contains read-only directories; don't follow symlinks.
    await chmod(path, stat.mode | 0o700);
    for (const entry of await readdir(path)) {
      await removeGoCacheTree(join(path, entry));
    }
  }
  await remove(path);
}

/**
 * Replaces a symlinked Go cache directory with a physical copy. The cache
 * uploader requires physical files inside the repo, not symlinked trees.
 */
export async function materializeGoCacheDirectory(
  goCacheDir: string
): Promise<void> {
  let source: string;
  let target: string;
  try {
    if (!(await lstat(goCacheDir)).isSymbolicLink()) return;
    target = await readlink(goCacheDir);
    source = await realpath(goCacheDir);
  } catch (err: any) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return;
    throw err;
  }

  const stagingDir = await mkdtemp(`${goCacheDir}.tmp-`);
  try {
    debug(`Preparing cache by copying ${source} -> ${goCacheDir}`);
    await copy(source, stagingDir);
    // Keep the link usable until the full copy is ready; never move the source.
    await unlink(goCacheDir);
    try {
      await rename(stagingDir, goCacheDir);
    } catch (err) {
      await symlink(target, goCacheDir).catch(
        (linkErr: NodeJS.ErrnoException) => {
          if (linkErr.code !== 'EEXIST') throw linkErr;
        }
      );
      throw err;
    }
  } catch (err) {
    await removeGoCacheTree(stagingDir).catch(cleanupErr => {
      debug(`Failed to remove Go cache staging directory: ${cleanupErr}`);
    });
    throw err;
  }
}
