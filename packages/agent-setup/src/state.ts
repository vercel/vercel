import { randomBytes } from 'node:crypto';
import { chmod, mkdir, open, rename, stat, unlink } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';

export function agentSetupStateDir(home: string): string {
  const override = process.env.VERCEL_AGENT_SETUP_DIR;
  if (override) {
    if (!isAbsolute(override)) {
      throw new Error(
        `VERCEL_AGENT_SETUP_DIR must be an absolute path, not "${override}".`
      );
    }
    return resolve(override);
  }
  return join(home, '.vercel', 'agent-setup');
}

export function setupHistoryDir(home: string): string {
  return join(agentSetupStateDir(home), 'history');
}

const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));

/** So nobody else can plant a key or an entry: an existing directory must be this user's, and is made owner-only. */
export async function ensurePrivateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await stat(dir);
  if (!info.isDirectory()) throw new Error(`${dir} is not a directory.`);
  if (typeof process.getuid !== 'function') return;
  if (info.uid !== process.getuid()) {
    throw new Error(`${dir} belongs to another user.`);
  }
  if (info.mode & 0o077) {
    await chmod(dir, 0o700);
    if ((await stat(dir)).mode & 0o077) {
      throw new Error(`${dir} can't be made private.`);
    }
  }
}

const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES']);

/** Windows refuses to replace a file another process (an antivirus scan, a second writer) has open, briefly. */
export async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (process.platform !== 'win32' || !BUSY.has(code) || attempt >= 8) {
        throw error;
      }
      await sleep(Math.min(20 * 2 ** attempt, 500));
    }
  }
}

export function temporaryPath(path: string): string {
  return `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
}

export async function stageFile(
  path: string,
  data: string | Buffer,
  mode: number
): Promise<string> {
  const temporary = temporaryPath(path);
  const handle = await open(temporary, 'wx', mode);
  try {
    await handle.chmod(mode);
    await handle.writeFile(
      typeof data === 'string'
        ? data
        : new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    );
    await handle.sync();
  } catch (error) {
    await handle.close();
    await unlink(temporary).catch(() => {});
    throw error;
  }
  await handle.close();
  return temporary;
}

export async function writeFileAtomic(
  path: string,
  data: string | Buffer,
  mode = 0o600
): Promise<void> {
  const temporary = await stageFile(path, data, mode);
  try {
    await renameWithRetry(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}
