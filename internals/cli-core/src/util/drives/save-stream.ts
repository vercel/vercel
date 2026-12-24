import { randomUUID } from 'node:crypto';
import { constants, unlinkSync } from 'node:fs';
import {
  type FileHandle,
  link,
  lstat,
  open,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { Readable } from 'node:stream';
import { isErrnoException } from '@vercel/error-utils';
import { UnsafeWritePathError } from '../errors-ts';
import { getWriteCheckRoot, inspectWritableFile } from '../fs';

/**
 * Where a download goes: `path` itself, or a file named `name` in it when
 * `path` is a directory. Checks it the way `saveStream` will, so a bad path
 * fails before any request: it throws `UnsafeWritePathError` for a symbolic
 * link or a path that isn't a regular file, and `ENOENT` for a missing
 * directory. Returns `exists` when the file is already there.
 */
export async function resolveDownloadPath(
  path: string,
  name: string,
  cwd: string
) {
  const stats = await lstat(path).catch(() => undefined);
  const destination = stats?.isDirectory() ? join(path, name) : path;
  const directory = dirname(destination);
  const mode = await inspectWritableFile(
    destination,
    getWriteCheckRoot(cwd, directory)
  );
  if (!(await stat(directory).catch(() => undefined))?.isDirectory()) {
    throw Object.assign(new Error(`${directory} doesn't exist`), {
      code: 'ENOENT',
    });
  }
  return { path: destination, exists: mode !== undefined };
}

/**
 * Writes `stream` to `path` through a temporary file in the same directory,
 * so a failed or canceled download never leaves a partial file at `path`.
 * Without `replace`, an existing file at `path` fails with `EEXIST`, even one
 * created while the download ran. With it, the file is replaced, but never
 * through a symbolic link, and keeps its permissions and its group when the
 * user owns it. When the
 * group can't be kept, it fails with `EPERM` and leaves the file as it was.
 * Only the owner can read the temporary file until it is renamed or linked
 * to `path`, and a file that appears at `path` while the download runs
 * passes nothing on to it. Throws `UnsafeWritePathError` when another
 * program replaces the temporary file, the file being replaced, or on POSIX
 * the directory, while the download runs.
 * Throws `StreamReadError` when reading `stream` fails, and the error of the
 * local file system call otherwise. Ctrl+C or SIGTERM removes the temporary
 * file before the process exits. Returns the number of bytes written.
 */
export async function saveStream(
  stream: Readable,
  path: string,
  { cwd, replace }: { cwd: string; replace: boolean }
): Promise<number> {
  // Attach an error listener before the first await so a stream that fails
  // (e.g. a dropped HTTP socket) while local path checks run rejects with
  // StreamReadError instead of emitting an uncaught 'error' event.
  let earlyError: { error: unknown } | undefined =
    stream.errored !== null && stream.errored !== undefined
      ? { error: stream.errored }
      : undefined;
  let consumed = false;
  const onEarlyError = (error: unknown) => {
    earlyError ??= { error };
  };
  stream.on('error', onEarlyError);

  const takeStream = () => {
    if (earlyError !== undefined) {
      throw new StreamReadError(earlyError.error);
    }
    consumed = true;
    stream.off('error', onEarlyError);
  };

  try {
    const directory = dirname(path);
    const root = getWriteCheckRoot(cwd, directory);
    const parent = await openDirectory(directory).catch(async error => {
      await inspectWritableFile(path, root);
      throw error;
    });
    try {
      const exists = (await inspectWritableFile(path, root)) !== undefined;
      const opened =
        parent === null
          ? await stat(directory, { bigint: true })
          : await parent?.stat({ bigint: true });
      const checkDirectory = async () => {
        if (opened) await assertSameDirectory(directory, opened, path);
      };
      return await writeThroughTemporaryFile(stream, path, {
        replace,
        replacesFile: replace && exists,
        checkDirectory,
        takeStream,
      });
    } finally {
      await parent?.close().catch(() => undefined);
    }
  } finally {
    stream.off('error', onEarlyError);
    if (!consumed) {
      // Suppress any late error on an unconsumed stream (e.g. setup failed
      // before reading, or the stream errored before iteration began) and
      // release the underlying source.
      stream.on('error', () => {});
      if (!stream.destroyed) stream.destroy();
    }
  }
}

/**
 * Opens the directory so its inode can't be reused while the download runs.
 * Windows can't open a directory. A directory without read permission, which
 * still takes new files, gives `null` and is checked by path alone.
 */
async function openDirectory(directory: string) {
  if (process.platform === 'win32') return undefined;
  return open(directory, constants.O_RDONLY | constants.O_DIRECTORY).catch(
    error => {
      if (isErrnoException(error) && error.code === 'EACCES') return null;
      throw error;
    }
  );
}

/**
 * Throws `UnsafeWritePathError` when `directory` no longer names the
 * directory that was opened, as when another program replaced it or one of
 * its parents, so a file created or moved by its path stays in it.
 */
async function assertSameDirectory(
  directory: string,
  opened: { dev: bigint; ino: bigint },
  destination: string
) {
  const current = await stat(directory, { bigint: true }).catch(
    () => undefined
  );
  if (current?.dev !== opened.dev || current.ino !== opened.ino) {
    throw new UnsafeWritePathError(
      destination,
      directory,
      'directory_replaced'
    );
  }
}

/** Reading the stream failed, as when the connection dropped. */
export class StreamReadError extends Error {
  readonly cause: unknown;
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'StreamReadError';
    this.cause = cause;
  }
}

const TERMINATION_SIGNALS = ['SIGINT', 'SIGTERM'] as const;

/**
 * Removes `paths()` when the process gets SIGINT or SIGTERM, then
 * delivers the signal again so the process ends as it would have. Returns a
 * function that stops listening.
 */
function removeOnSignal(paths: () => string[]) {
  const stop = () => {
    for (const signal of TERMINATION_SIGNALS) process.off(signal, onSignal);
  };
  function onSignal(signal: NodeJS.Signals) {
    stop();
    for (const path of paths()) {
      try {
        unlinkSync(path);
      } catch {
        // Already gone, or can't be removed while the process ends.
      }
    }
    process.kill(process.pid, signal);
  }
  for (const signal of TERMINATION_SIGNALS) process.on(signal, onSignal);
  return stop;
}

async function writeThroughTemporaryFile(
  stream: Readable,
  path: string,
  {
    replace,
    replacesFile,
    checkDirectory,
    takeStream,
  }: {
    replace: boolean;
    replacesFile: boolean;
    checkDirectory: () => Promise<void>;
    takeStream: () => void;
  }
) {
  const replaced = replacesFile ? await replacedFile(path) : undefined;
  // Another user's file at the destination passes nothing on to the download.
  const kept =
    replaced && BigInt(process.getuid?.() ?? replaced.uid) === replaced.uid
      ? replaced
      : undefined;
  const mode = kept ? Number(kept.mode & 0o777n) : 0o666 & ~process.umask();
  // A new file can get a broader group than the file it replaces.
  const group =
    kept && process.platform !== 'win32' ? Number(kept.gid) : undefined;
  const temporaryPath = join(
    dirname(path),
    `.${basename(path).slice(0, 64)}.${randomUUID().slice(0, 8)}.tmp`
  );
  let size = 0;
  async function* count() {
    takeStream();
    try {
      for await (const chunk of stream as AsyncIterable<Uint8Array>) {
        size += chunk.length;
        yield chunk;
      }
    } catch (error) {
      throw new StreamReadError(error);
    }
  }
  let copy: string | undefined;
  const stopRemoving = removeOnSignal(() =>
    copy ? [temporaryPath, copy] : [temporaryPath]
  );
  try {
    const handle = await open(temporaryPath, 'wx+', 0o600);
    try {
      await checkDirectory();
      await writeFile(handle, count());
      await checkDirectory();
      if (replaced) await assertSameReplacedFile(path, replaced);
      if (group !== undefined && group !== (await handle.stat()).gid) {
        await handle.chown(-1, group);
      }
      await assertSameFile(handle, temporaryPath, path);
      if (replace) {
        await rename(temporaryPath, path);
        await handle.chmod(mode);
      } else {
        // Unlike rename(), link() fails when the destination exists. File
        // systems without hard links get an exclusive copy instead.
        await link(temporaryPath, path)
          .then(
            () => handle.chmod(mode),
            error => {
              if (isErrnoException(error) && error.code === 'EEXIST') {
                throw error;
              }
              return copyHandle(handle, path, mode, () => {
                copy = path;
              });
            }
          )
          .finally(() => {
            copy = undefined;
          });
      }
      await handle.close();
    } finally {
      await handle.close().catch(() => undefined);
      await rm(temporaryPath, { force: true }).catch(() => undefined);
    }
  } finally {
    stopRemoving();
  }
  return size;
}

/**
 * The regular file at `path` that a forced download replaces, which gives
 * the download its permissions and group.
 */
async function replacedFile(path: string) {
  const stats = await lstat(path, { bigint: true });
  if (!stats.isFile()) {
    throw new UnsafeWritePathError(
      path,
      path,
      stats.isSymbolicLink() ? 'symlink' : 'not_regular_file'
    );
  }
  return stats;
}

/**
 * Throws `UnsafeWritePathError` when `path` is no longer the file that
 * `replacedFile` found, so a file another program puts there can't pass its
 * permissions or group on to the download.
 */
async function assertSameReplacedFile(
  path: string,
  replaced: { dev: bigint; ino: bigint }
) {
  const current = await lstat(path, { bigint: true }).catch(() => undefined);
  if (current?.dev !== replaced.dev || current.ino !== replaced.ino) {
    throw new UnsafeWritePathError(path, path, 'destination_replaced');
  }
}

/**
 * Throws `UnsafeWritePathError` when `temporaryPath` is no longer the file
 * that `handle` created, so another program that swapped it can't get its
 * file moved to `destination`.
 */
async function assertSameFile(
  handle: FileHandle,
  temporaryPath: string,
  destination: string
) {
  const [created, current] = await Promise.all([
    handle.stat({ bigint: true }),
    lstat(temporaryPath, { bigint: true }),
  ]);
  if (
    !current.isFile() ||
    current.dev !== created.dev ||
    current.ino !== created.ino
  ) {
    throw new UnsafeWritePathError(destination, temporaryPath, 'replaced');
  }
}

async function copyHandle(
  handle: FileHandle,
  path: string,
  mode: number,
  onCreated: () => void
) {
  const copy = await open(path, 'wx', 0o600);
  onCreated();
  try {
    await writeFile(copy, readChunks(handle));
    await copy.chmod(mode);
    await copy.close();
  } catch (error) {
    await copy.close().catch(() => undefined);
    await rm(path, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function* readChunks(handle: FileHandle) {
  for (let position = 0; ; ) {
    const buffer = new Uint8Array(64 * 1024);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
    if (bytesRead === 0) return;
    position += bytesRead;
    yield buffer.subarray(0, bytesRead);
  }
}
