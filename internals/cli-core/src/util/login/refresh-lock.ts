import { randomUUID } from 'node:crypto';
import {
  closeSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs';
import { isErrnoException } from '@vercel/error-utils';
import output from '../../output-manager';
import sleep from '../sleep';

/** A refresh is a few requests. A lock older than this is taken over. */
const STALE_AFTER_MS = 30_000;
/** After this wait, the refresh runs without the lock. */
const MAX_WAIT_MS = 10_000;
const POLL_INTERVAL_MS = 50;

/**
 * Run `fn` while this process holds the lock file at `lockPath`, so that one
 * CLI process at a time refreshes the saved login. The others wait, then find
 * the refreshed login and send no request.
 *
 * The lock is best effort, and no caller depends on it for a correct result.
 * If the lock file can't be created, or another process holds it for too
 * long, `fn` runs without it. Two processes that take over the same stale
 * lock at the same time can both run `fn`. The caller reads the saved login
 * again before a refresh and after a refusal, so a second refresh at the same
 * time can't remove a login.
 */
export async function withLoginRefreshLock<T>(
  lockPath: string,
  fn: () => Promise<T>
): Promise<T> {
  const owner = await acquire(lockPath);
  try {
    return await fn();
  } finally {
    if (owner) {
      release(lockPath, owner);
    }
  }
}

/** Returns the text that marks the lock as this caller's, or `undefined`. */
async function acquire(lockPath: string): Promise<string | undefined> {
  const owner = `${process.pid} ${randomUUID()}`;
  const deadline = Date.now() + MAX_WAIT_MS;

  for (;;) {
    try {
      const fd = openSync(lockPath, 'wx', 0o600);
      try {
        writeSync(fd, owner);
      } finally {
        closeSync(fd);
      }
      return owner;
    } catch (error) {
      if (!isErrnoException(error) || error.code !== 'EEXIST') {
        output.debug(
          `Couldn't create the login refresh lock, continuing without it: ${String(error)}`
        );
        return undefined;
      }
    }

    if (isAbandoned(lockPath)) {
      try {
        rmSync(lockPath);
      } catch (error) {
        // Another process removed it first. Any other error would repeat.
        if (!isErrnoException(error) || error.code !== 'ENOENT') {
          return undefined;
        }
      }
      continue;
    }

    if (Date.now() >= deadline) {
      output.debug(
        'Another process holds the login refresh lock, continuing without it.'
      );
      return undefined;
    }
    await sleep(POLL_INTERVAL_MS);
  }
}

function release(lockPath: string, owner: string): void {
  try {
    // A process that found this lock stale can have replaced it with its own.
    if (readFileSync(lockPath, 'utf8') === owner) {
      rmSync(lockPath, { force: true });
    }
  } catch {
    // The lock is gone, or can't be read. There is nothing to release.
  }
}

/** Whether the process that created the lock stopped before it released it. */
function isAbandoned(lockPath: string): boolean {
  try {
    if (Date.now() - statSync(lockPath).mtimeMs > STALE_AFTER_MS) {
      return true;
    }
    const pid = Number.parseInt(readFileSync(lockPath, 'utf8'), 10);
    // A lock that is created but not yet written has no pid. Its owner is live.
    return Number.isInteger(pid) && pid > 0 && !isProcessRunning(pid);
  } catch {
    // The owner released the lock between the two calls.
    return false;
  }
}

function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // `EPERM`: the process exists and belongs to another user.
    return isErrnoException(error) && error.code === 'EPERM';
  }
}
