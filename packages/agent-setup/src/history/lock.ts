import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { link, open, readFile, rename, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';

const WAIT_MS = 30_000;
const STALE_MS = 10 * 60_000;
const held = new AsyncLocalStorage<Set<string>>();

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function readLock(
  path: string
): Promise<{ raw: string; pid?: number; ageMs: number } | null> {
  try {
    const [raw, info] = await Promise.all([readFile(path, 'utf8'), stat(path)]);
    let pid: number | undefined;
    try {
      const parsed = JSON.parse(raw) as { pid?: unknown };
      if (Number.isInteger(parsed.pid)) pid = parsed.pid as number;
    } catch {}
    return { raw, pid, ageMs: Date.now() - info.mtimeMs };
  } catch {
    return null;
  }
}

async function removeIfUnchanged(path: string, raw: string): Promise<void> {
  const moved = `${path}.${randomUUID()}.tmp`;
  try {
    await rename(path, moved);
  } catch {
    return;
  }
  if ((await readFile(moved, 'utf8').catch(() => undefined)) !== raw) {
    await link(moved, path).catch(() => {});
  }
  await unlink(moved).catch(() => {});
}

/** A lock file created exclusively, naming its holder. One a dead holder left (or held for minutes) is taken over. */
export async function withHistoryLock<T>(
  dir: string,
  fn: () => Promise<T>,
  waitMs = WAIT_MS
): Promise<T> {
  const path = join(dir, 'lock');
  if (held.getStore()?.has(path)) {
    throw new Error('The setup history lock is already held here.');
  }
  const token = randomUUID();
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      const handle = await open(path, 'wx', 0o600);
      await handle.writeFile(JSON.stringify({ pid: process.pid, token }));
      await handle.close();
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const lock = await readLock(path);
    if (
      lock &&
      (lock.ageMs > STALE_MS ||
        (lock.pid === undefined ? lock.ageMs > 5_000 : !processAlive(lock.pid)))
    ) {
      await removeIfUnchanged(path, lock.raw);
      continue;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `The setup history in ${dir} is busy: another process${lock?.pid ? ` (${lock.pid})` : ''} is using it.`
      );
    }
    await new Promise(done => setTimeout(done, 10 + Math.random() * 40));
  }
  const holding = new Set(held.getStore() ?? []).add(path);
  try {
    return await held.run(holding, fn);
  } finally {
    const lock = await readLock(path);
    if (lock?.raw.includes(token)) await unlink(path).catch(() => {});
  }
}
