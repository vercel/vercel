import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KeychainItem } from '../src/keychain';
import {
  type KeychainAccess,
  setKeychainAccessForTests,
} from '../src/keychain-access';
import { blobPath, entriesDir, listSetupHistory } from '../src/history/entries';
import { pruneSetupHistory } from '../src/history/maintenance';
import { SetupHistoryRecorder } from '../src/history/recorder';
import { applySetupRunRollback } from '../src/history/rollback';
import {
  computeRollback,
  listSetupRuns,
  planSetupRunRollback,
  type SetupRunRollbackPlan,
} from '../src/history/runs';
import { resetSealingKeysForTests } from '../src/history/sealing';
import * as state from '../src/state';

const denied = vi.hoisted(() => ({ path: '' }));

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const lstat = (async (...args: Parameters<typeof actual.lstat>) => {
    if (args[0] === denied.path) {
      const error = new Error(`EACCES: permission denied, '${args[0]}'`);
      throw Object.assign(error, { code: 'EACCES' });
    }
    return actual.lstat(...args);
  }) as typeof actual.lstat;
  return { ...actual, lstat };
});

vi.mock('../src/history/runs', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/history/runs')>();
  return { ...actual, computeRollback: vi.fn(actual.computeRollback) };
});

vi.mock('../src/state', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/state')>();
  return { ...actual, stageFile: vi.fn(actual.stageFile) };
});

process.env.VERCEL_AGENT_SETUP_KEYCHAIN = '0';
const tool = { name: 'test' };
const posix = process.platform !== 'win32';
let root: string;
let dir: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'agent-setup-rollback-')));
  dir = join(root, 'history');
  resetSealingKeysForTests();
});

afterEach(async () => {
  vi.restoreAllMocks();
  denied.path = '';
  process.env.VERCEL_AGENT_SETUP_KEYCHAIN = '0';
  setKeychainAccessForTests(undefined);
  await rm(root, { recursive: true, force: true });
});

const read = (path: string) => readFile(path, 'utf8').catch(() => '<absent>');

async function setup(
  edits: Array<{ path: string; text: string }>,
  run?: string
) {
  const recorder = await SetupHistoryRecorder.open({
    dir,
    tool,
    operation: 'setup',
    run,
  });
  for (const { path, text } of edits) {
    await recorder.capture(path, { next: text });
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, text);
  }
  return (await recorder.commit())!;
}

async function rollBack(run: string, force = false) {
  return applySetupRunRollback(dir, await planSetupRunRollback(dir, run), {
    tool,
    force,
  });
}

describe('applySetupRunRollback', () => {
  it('puts every file back byte for byte, removes what setup created, and records itself', async () => {
    const existing = join(root, 'settings.json');
    const created = join(root, '.codex', 'deep', 'config.toml');
    await writeFile(existing, 'original\n', { mode: 0o640 });
    const entry = await setup([
      { path: existing, text: 'setup\n' },
      { path: created, text: 'made\n' },
    ]);
    const result = await rollBack(entry.run);
    expect(result.ok).toBe(true);
    expect(result.files.map(f => f.outcome)).toEqual(['restored', 'deleted']);
    expect(await read(existing)).toBe('original\n');
    if (posix) expect((await stat(existing)).mode & 0o777).toBe(0o640);
    await expect(stat(join(root, '.codex'))).rejects.toThrow();
    expect(result.entry).toMatchObject({
      operation: 'rollback',
      rollbackOf: [entry.run],
    });
    const runs = await listSetupRuns(dir);
    expect(runs.map(run => [run.kind, run.status])).toEqual([
      ['rollback', 'live'],
      ['setup', 'rolled-back'],
    ]);
    expect(runs[1].rolledBackBy).toEqual([result.entry!.id]);
    expect((await planSetupRunRollback(dir, entry.run)).files).toEqual([]);
  });

  it('can be undone, and the chain always lands where it should', async () => {
    const path = join(root, 'cfg');
    await writeFile(path, 'b0\n');
    const s1 = await setup([{ path, text: 'b1\n' }]);
    const r1 = await rollBack(s1.run);
    expect(await read(path)).toBe('b0\n');
    const s2 = await setup([{ path, text: 'b2\n' }]);
    expect((await planSetupRunRollback(dir, s1.run)).files).toEqual([]);
    const undo = await planSetupRunRollback(dir, r1.entry!.run);
    expect(undo.runs).toEqual([s2.run, r1.entry!.run]);
    await applySetupRunRollback(dir, undo, { tool });
    expect(await read(path)).toBe('b1\n');
    const latest = (await listSetupRuns(dir))[0];
    expect(latest).toMatchObject({ kind: 'rollback', status: 'live' });
    await rollBack(latest.id);
    expect(await read(path)).toBe('b2\n');
  });

  it('rolls back the whole of a run whose entries share a millisecond', async () => {
    const path = join(root, 'settings.json');
    await writeFile(path, 'configured\n');
    vi.spyOn(Date.prototype, 'toISOString').mockReturnValue(
      '2026-10-27T10:00:00.000Z'
    );
    await setup([{ path, text: '' }], 'set-up-1');
    await setup([{ path, text: 'set up\n' }], 'set-up-1');
    expect((await rollBack('set-up-1')).ok).toBe(true);
    expect(await read(path)).toBe('configured\n');
  });

  it('refuses a file edited since unless forced, and keeps the edit so the rollback can be undone', async () => {
    const path = join(root, 'cfg');
    await writeFile(path, 'base\n');
    const entry = await setup([{ path, text: 'setup\n' }]);
    await writeFile(path, 'setup\nmine\n');
    const refused = await rollBack(entry.run);
    expect(refused).toMatchObject({
      ok: false,
      entry: null,
      plan: { conflicts: [path] },
    });
    expect(await read(path)).toBe('setup\nmine\n');
    const forced = await rollBack(entry.run, true);
    expect(forced.ok).toBe(true);
    expect(await read(path)).toBe('base\n');
    await rollBack(forced.entry!.run);
    expect(await read(path)).toBe('setup\nmine\n');
  });

  it('with force, skips a file whose copy is bad, restores the rest and says it did not finish', async () => {
    const [bad, good] = ['bad', 'good'].map(n => join(root, n));
    await writeFile(bad, 'bad original\n');
    await writeFile(good, 'good original\n');
    const entry = await setup([
      { path: bad, text: 'setup\n' },
      { path: good, text: 'setup\n' },
    ]);
    const name = (await readdir(entriesDir(dir)))[0];
    const before = entry.files[0].before;
    await rm(blobPath(dir, name, before.exists ? before.sha256 : ''));
    expect((await rollBack(entry.run)).ok).toBe(false);
    expect(await read(good)).toBe('setup\n');
    const forced = await rollBack(entry.run, true);
    expect(forced.ok).toBe(false);
    expect(forced.files.map(f => [f.path, f.outcome])).toEqual([
      [bad, 'skipped'],
      [good, 'restored'],
    ]);
    expect(await read(bad)).toBe('setup\n');
    expect(await read(good)).toBe('good original\n');
    expect(
      (await listSetupRuns(dir)).find(r => r.id === entry.run)?.status
    ).toBe('live');
  });

  it('does nothing when a file moved after the plan was shown', async () => {
    const path = join(root, 'cfg');
    await writeFile(path, 'base\n');
    const entry = await setup([{ path, text: 'setup\n' }]);
    const plan = await planSetupRunRollback(dir, entry.run);
    await writeFile(path, 'moved\n');
    const result = await applySetupRunRollback(dir, plan, {
      tool,
      force: true,
    });
    expect(result).toMatchObject({ ok: false, stale: true, entry: null });
    expect(result.plan.files[0].state).toBe('changed');
    expect(await read(path)).toBe('moved\n');
  });

  it.runIf(posix)(
    'does nothing when a mode changed after the plan was shown',
    async () => {
      const path = join(root, 'cfg');
      await writeFile(path, 'base\n', { mode: 0o644 });
      const entry = await setup([{ path, text: 'setup\n' }]);
      const plan = await planSetupRunRollback(dir, entry.run);
      await chmod(path, 0o600);
      expect(await applySetupRunRollback(dir, plan, { tool })).toMatchObject({
        ok: false,
        stale: true,
        entry: null,
      });
      expect(await read(path)).toBe('setup\n');
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    }
  );

  it.runIf(posix)(
    'does nothing when a symlink was pointed elsewhere after the plan was shown',
    async () => {
      const link = join(root, 'link');
      const [first, second] = ['first', 'second'].map(n => join(root, n));
      await writeFile(first, 'original\n');
      await symlink(first, link);
      const entry = await setup([{ path: link, text: 'setup\n' }]);
      await writeFile(first, 'mine\n');
      const plan = await planSetupRunRollback(dir, entry.run);
      expect(plan.files[0].state).toBe('changed');
      await writeFile(second, 'mine\n');
      await rm(link);
      await symlink(second, link);
      const result = await applySetupRunRollback(dir, plan, {
        tool,
        force: true,
      });
      expect(result).toMatchObject({ ok: false, stale: true, entry: null });
      expect([await read(first), await read(second)]).toEqual([
        'mine\n',
        'mine\n',
      ]);
    }
  );

  it('writes nothing when a file cannot be staged', async () => {
    const [a, b] = ['a', 'b'].map(n => join(root, n));
    await writeFile(a, 'a0\n');
    await writeFile(b, 'b0\n');
    const entry = await setup([
      { path: a, text: 'a1\n' },
      { path: b, text: 'b1\n' },
    ]);
    vi.mocked(state.stageFile)
      .mockImplementationOnce(
        vi.mocked(state.stageFile).getMockImplementation()!
      )
      .mockRejectedValueOnce(new Error('disk full'));
    const result = await rollBack(entry.run);
    expect(result.ok).toBe(false);
    expect([await read(a), await read(b)]).toEqual(['a1\n', 'b1\n']);
    expect((await readdir(root)).filter(n => n.endsWith('.tmp'))).toEqual([]);
    expect(
      (await listSetupRuns(dir)).find(r => r.id === entry.run)?.status
    ).toBe('live');
  });

  it('reports a file it cannot check instead of counting it as deleted', async () => {
    const existing = join(root, 'settings.json');
    const created = join(root, 'config.toml');
    await writeFile(existing, 'original\n');
    const entry = await setup([
      { path: existing, text: 'setup\n' },
      { path: created, text: 'made\n' },
    ]);
    const stage = vi.mocked(state.stageFile);
    const real = stage.getMockImplementation()!;
    stage.mockImplementationOnce(async (...args) => {
      denied.path = created;
      return real(...args);
    });
    const result = await rollBack(entry.run);
    denied.path = '';
    expect(result.ok).toBe(false);
    expect(result.files).toEqual([
      { path: existing, outcome: 'restored' },
      {
        path: created,
        outcome: 'error',
        message: expect.stringContaining('EACCES'),
      },
    ]);
    expect(await read(created)).toBe('made\n');
    expect(
      (await listSetupRuns(dir)).find(r => r.id === entry.run)?.status
    ).toBe('live');
  });

  it('refuses while a run is still writing, even one with nothing to undo yet', async () => {
    const live = await SetupHistoryRecorder.open({
      dir,
      tool,
      operation: 'setup',
    });
    const blocked = (plan: SetupRunRollbackPlan) => ({
      ...plan,
      blocked: [live.run],
    });
    const compute = vi.mocked(computeRollback);
    const real = compute.getMockImplementation()!;
    const apply = async () => {
      compute.mockImplementationOnce(async (...args) => {
        const { plan, restores } = await real(...args);
        return { plan: blocked(plan), restores };
      });
      const plan = await planSetupRunRollback(dir, live.run);
      return applySetupRunRollback(dir, blocked(plan), { tool });
    };
    expect(await apply()).toMatchObject({ ok: false, entry: null });
    await live.recordAction({
      kind: 'store-key',
      summary: 'stored the key',
      keychain: {
        service: 'Vercel AI Gateway',
        account: 'vercel-ai-gateway',
        created: true,
      },
    });
    expect(await apply()).toMatchObject({
      ok: false,
      entry: null,
      actions: [],
    });
  });

  it("removes the file a symlink points at and leaves the person's link", async () => {
    await symlink(join(root, 'target'), join(root, 'link'));
    const entry = await setup([
      { path: join(root, 'link'), text: 'export X=1\n' },
    ]);
    expect((await rollBack(entry.run)).ok).toBe(true);
    expect((await lstat(join(root, 'link'))).isSymbolicLink()).toBe(true);
    expect(await readlink(join(root, 'link'))).toBe(join(root, 'target'));
    expect(await read(join(root, 'target'))).toBe('<absent>');

    const plain = join(root, 'plain');
    const second = await setup([{ path: plain, text: 'setup made this\n' }]);
    await writeFile(join(root, 'mine'), 'my own file\n');
    await rm(plain);
    await symlink(join(root, 'mine'), plain);
    const forced = await rollBack(second.run, true);
    expect(forced.files[0]).toMatchObject({ outcome: 'error' });
    expect(await read(join(root, 'mine'))).toBe('my own file\n');
    expect((await lstat(plain)).isSymbolicLink()).toBe(true);
  });

  it('keeps every capture of two processes sharing an entry apart', async () => {
    const [x, y] = ['x.json', 'y.json'].map(n => join(root, n));
    await writeFile(x, 'X-ORIGINAL\n');
    await writeFile(y, 'Y-ORIGINAL\n');
    const app = await SetupHistoryRecorder.open({
      dir,
      tool,
      operation: 'setup',
    });
    const helper = await SetupHistoryRecorder.resume(dir, app.id);
    await app.capture(x);
    await writeFile(x, 'X-SETUP\n');
    await helper.capture(y);
    await writeFile(y, 'Y-SETUP\n');
    await app.commit();
    expect((await rollBack(app.run)).ok).toBe(true);
    expect([await read(x), await read(y)]).toEqual([
      'X-ORIGINAL\n',
      'Y-ORIGINAL\n',
    ]);
  });

  it('still goes back to the original after pruning', async () => {
    const [a, b] = ['a', 'b'].map(n => join(root, n));
    await writeFile(a, 'ORIGINAL-A\n');
    await writeFile(b, 'ORIGINAL-B\n');
    const entry = await setup([
      { path: a, text: 'setup-a\n' },
      { path: b, text: 'setup-b\n' },
    ]);
    for (let i = 0; i < 8; i++)
      await setup([{ path: a, text: `refresh ${i}\n` }]);
    const reverted = await setup([{ path: join(root, 'c'), text: 'c\n' }]);
    await rollBack(reverted.run);
    await pruneSetupHistory(dir, 3);
    const ids = (await listSetupHistory(dir)).map(e => e.run);
    expect(ids).not.toContain(reverted.run);
    expect(ids).toContain(entry.run);
    expect((await rollBack(entry.run)).ok).toBe(true);
    expect([await read(a), await read(b)]).toEqual([
      'ORIGINAL-A\n',
      'ORIGINAL-B\n',
    ]);
  });

  it('removes a Keychain item the run created, and keeps one it did not', async () => {
    delete process.env.VERCEL_AGENT_SETUP_KEYCHAIN;
    const removed: string[] = [];
    const keychain: KeychainAccess = {
      read: async () => null,
      exists: async () => false,
      addIfMissing: async () => {},
      remove: async (item: KeychainItem) => {
        removed.push(item.account);
        return true;
      },
    };
    setKeychainAccessForTests(keychain);
    const recorder = await SetupHistoryRecorder.open({
      dir,
      tool,
      operation: 'setup',
    });
    for (const [account, created] of [
      ['vercel-ai-gateway', true],
      ['vercel-desktop-key', false],
    ] as const) {
      await recorder.recordAction({
        kind: 'store-key',
        summary: account,
        keychain: { service: 'Vercel AI Gateway', account, created },
      });
    }
    await recorder.commit();
    const result = await rollBack(recorder.run);
    expect(result.actions.map(a => [a.summary, a.outcome])).toEqual([
      ['vercel-ai-gateway', 'deleted'],
      ['vercel-desktop-key', 'kept'],
    ]);
    expect(removed).toEqual(['vercel-ai-gateway']);
    expect(
      (await listSetupRuns(dir)).find(r => r.id === recorder.run)?.status
    ).toBe('rolled-back');
  });
});
