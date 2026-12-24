import { spawnSync } from 'node:child_process';
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withHistoryLock } from '../src/history/lock';
import {
  agentSetupStateDir,
  ensurePrivateDir,
  setupHistoryDir,
  writeFileAtomic,
} from '../src/state';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    rename: vi.fn(actual.rename),
    unlink: vi.fn(actual.unlink),
  };
});

const posix = process.platform !== 'win32';
const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));
let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'agent-setup-store-'));
});

afterEach(async () => {
  delete process.env.VERCEL_AGENT_SETUP_DIR;
  await rm(root, { recursive: true, force: true });
});

describe('state directory', () => {
  it('defaults under ~/.vercel and honors an absolute override only', () => {
    expect(setupHistoryDir('/home/me')).toBe(
      join('/home/me', '.vercel', 'agent-setup', 'history')
    );
    process.env.VERCEL_AGENT_SETUP_DIR = join(root, 'state');
    expect(agentSetupStateDir('/home/me')).toBe(join(root, 'state'));
    process.env.VERCEL_AGENT_SETUP_DIR = 'relative/state';
    expect(() => agentSetupStateDir('/home/me')).toThrow(/absolute path/);
  });

  it.runIf(posix)('makes an existing directory owner-only', async () => {
    const dir = join(root, 'shared');
    await ensurePrivateDir(dir);
    expect((await stat(dir)).mode & 0o777).toBe(0o700);
    await import('node:fs/promises').then(fs => fs.chmod(dir, 0o755));
    await ensurePrivateDir(dir);
    expect((await stat(dir)).mode & 0o777).toBe(0o700);
    await writeFile(join(root, 'file'), '');
    await expect(ensurePrivateDir(join(root, 'file'))).rejects.toThrow();
  });

  it.runIf(posix)(
    'writes atomically with exactly the mode asked for',
    async () => {
      const path = join(root, 'config.json');
      const umask = process.umask(0o077);
      try {
        await writeFileAtomic(path, 'data', 0o644);
      } finally {
        process.umask(umask);
      }
      expect((await stat(path)).mode & 0o777).toBe(0o644);
      expect(await readFile(path, 'utf8')).toBe('data');
      expect(await readdir(root)).toEqual(['config.json']);
    }
  );

  it('retries a rename Windows refuses while another process has the file open', async () => {
    const { rename } = await import('node:fs/promises');
    const busy = () => Object.assign(new Error('busy'), { code: 'EBUSY' });
    const platform = process.platform;
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      vi.mocked(rename)
        .mockRejectedValueOnce(busy())
        .mockRejectedValueOnce(busy());
      await writeFileAtomic(join(root, 'entry.json'), '{}');
      expect(await readFile(join(root, 'entry.json'), 'utf8')).toBe('{}');
      Object.defineProperty(process, 'platform', { value: 'linux' });
      vi.mocked(rename).mockRejectedValueOnce(busy());
      await expect(writeFileAtomic(join(root, 'other'), '{}')).rejects.toThrow(
        'busy'
      );
    } finally {
      Object.defineProperty(process, 'platform', { value: platform });
    }
    expect(await readdir(root)).toEqual(['entry.json']);
  });
});

describe('history lock', () => {
  it('lets one holder in at a time', async () => {
    let inside = 0;
    let overlapped = false;
    await Promise.all(
      Array.from({ length: 6 }, () =>
        withHistoryLock(root, async () => {
          inside++;
          if (inside > 1) overlapped = true;
          await new Promise(done => setTimeout(done, 5));
          inside--;
        })
      )
    );
    expect(overlapped).toBe(false);
    expect(await readdir(root)).toEqual([]);
  });

  it('takes over a lock whose holder died, and waits for a live one', async () => {
    const dead = spawnSync(process.execPath, ['-e', '0']).pid!;
    await writeFile(join(root, 'lock'), JSON.stringify({ pid: dead }));
    await expect(withHistoryLock(root, async () => 'ran')).resolves.toBe('ran');
    await writeFile(join(root, 'lock'), JSON.stringify({ pid: process.pid }));
    await expect(withHistoryLock(root, async () => 'ran', 50)).rejects.toThrow(
      /busy/
    );
  });

  it('lets only one of two waiters take over the same stale lock', async () => {
    const fs = await import('node:fs/promises');
    const actual =
      await vi.importActual<typeof import('node:fs/promises')>(
        'node:fs/promises'
      );
    const lock = join(root, 'lock');
    const dead = spawnSync(process.execPath, ['-e', '0']).pid!;
    await writeFile(lock, JSON.stringify({ pid: dead }));
    let holding = () => {};
    const held = new Promise<void>(done => {
      holding = done;
    });
    let paused = false;
    const pauseFirst = async (path: unknown) => {
      if (path !== lock || paused) return;
      paused = true;
      await Promise.race([held, sleep(100)]);
    };
    vi.mocked(fs.rename).mockImplementation(async (from, to) => {
      await pauseFirst(from);
      return actual.rename(from, to);
    });
    vi.mocked(fs.unlink).mockImplementation(async path => {
      await pauseFirst(path);
      return actual.unlink(path);
    });
    let inside = 0;
    let overlapped = false;
    try {
      await Promise.all(
        [1, 2].map(() =>
          withHistoryLock(root, async () => {
            if (++inside > 1) overlapped = true;
            holding();
            await sleep(100);
            inside--;
          })
        )
      );
    } finally {
      vi.mocked(fs.rename).mockImplementation(actual.rename);
      vi.mocked(fs.unlink).mockImplementation(actual.unlink);
    }
    expect(overlapped).toBe(false);
    expect(await readdir(root)).toEqual([]);
  });

  it('refuses to be taken again by the code holding it', async () => {
    await expect(
      withHistoryLock(root, () => withHistoryLock(root, async () => 1))
    ).rejects.toThrow(/already held/);
  });
});
