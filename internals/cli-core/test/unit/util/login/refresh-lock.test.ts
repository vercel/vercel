import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withLoginRefreshLock } from '../../../../src/util/login/refresh-lock';
import '../../../mocks/client';

let dir: string;
let lockPath: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'login-refresh-lock-'));
  lockPath = join(dir, 'auth.json.lock');
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

/** The pid of a process that ran and stopped. */
function stoppedPid(): number {
  const { pid } = spawnSync(process.execPath, ['-e', '']);
  return pid;
}

describe('withLoginRefreshLock()', () => {
  it('holds the lock while the function runs, then removes it', async () => {
    const result = await withLoginRefreshLock(lockPath, async () => {
      expect(readFileSync(lockPath, 'utf8')).toMatch(
        new RegExp(`^${process.pid} `)
      );
      return 'done';
    });

    expect(result).toBe('done');
    expect(existsSync(lockPath)).toBe(false);
  });

  it('removes the lock when the function throws', async () => {
    await expect(
      withLoginRefreshLock(lockPath, async () => {
        throw new Error('refresh failed');
      })
    ).rejects.toThrow('refresh failed');

    expect(existsSync(lockPath)).toBe(false);
  });

  it('makes a second caller wait for the first', async () => {
    const order: string[] = [];
    let release!: () => void;
    const firstCanFinish = new Promise<void>(resolve => {
      release = resolve;
    });

    const first = withLoginRefreshLock(lockPath, async () => {
      order.push('first starts');
      await firstCanFinish;
      order.push('first ends');
    });
    const second = withLoginRefreshLock(lockPath, async () => {
      order.push('second starts');
    });

    await new Promise(resolve => setTimeout(resolve, 150));
    expect(order).toEqual(['first starts']);
    release();
    await Promise.all([first, second]);

    expect(order).toEqual(['first starts', 'first ends', 'second starts']);
    expect(existsSync(lockPath)).toBe(false);
  });

  it('takes a lock whose process stopped, without a wait', async () => {
    writeFileSync(lockPath, `${stoppedPid()} left-over`);
    const startedAt = Date.now();

    await withLoginRefreshLock(lockPath, async () => {
      expect(readFileSync(lockPath, 'utf8')).toMatch(
        new RegExp(`^${process.pid} `)
      );
    });

    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(existsSync(lockPath)).toBe(false);
  });

  it('takes a lock that is older than 30 seconds', async () => {
    writeFileSync(lockPath, `${process.pid} left-over`);
    const old = new Date(Date.now() - 31_000);
    utimesSync(lockPath, old, old);

    await withLoginRefreshLock(lockPath, async () => {
      expect(readFileSync(lockPath, 'utf8')).not.toContain('left-over');
    });

    expect(existsSync(lockPath)).toBe(false);
  });

  it('runs without the lock after 10 seconds, and leaves the lock of the other process', async () => {
    vi.useFakeTimers();
    const other = `${process.pid} other-process`;
    writeFileSync(lockPath, other);
    let ran = false;

    const pending = withLoginRefreshLock(lockPath, async () => {
      ran = true;
    });
    await vi.advanceTimersByTimeAsync(9_900);
    expect(ran).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    await pending;

    expect(ran).toBe(true);
    expect(readFileSync(lockPath, 'utf8')).toBe(other);
  });

  it('runs without the lock when the directory does not exist', async () => {
    const missing = join(dir, 'missing', 'auth.json.lock');

    await expect(
      withLoginRefreshLock(missing, async () => 'done')
    ).resolves.toBe('done');

    expect(existsSync(missing)).toBe(false);
  });

  it('does not remove a lock that another process took over', async () => {
    const other = '424242 other-process';

    await withLoginRefreshLock(lockPath, async () => {
      // This process held the lock for too long, and another one replaced it.
      writeFileSync(lockPath, other);
    });

    expect(readFileSync(lockPath, 'utf8')).toBe(other);
  });
});
