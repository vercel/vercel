import { spawnSync } from 'node:child_process';
import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { entriesDir, listSetupHistory } from '../src/history/entries';
import {
  pruneSetupHistory,
  recoverSetupHistory,
} from '../src/history/maintenance';
import { SetupHistoryRecorder } from '../src/history/recorder';
import { resetSealingKeysForTests } from '../src/history/sealing';

vi.mock('../src/history/maintenance', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../src/history/maintenance')>();
  return { ...actual, pruneSetupHistory: vi.fn(actual.pruneSetupHistory) };
});

process.env.VERCEL_AGENT_SETUP_KEYCHAIN = '0';
const posix = process.platform !== 'win32';
const tool = { name: 'test' };
let root: string;
let dir: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'agent-setup-maint-')));
  dir = join(root, 'history');
  resetSealingKeysForTests();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const open = (operation = 'setup') =>
  SetupHistoryRecorder.open({ dir, tool, operation });

async function write(path: string, text: string, operation = 'setup') {
  const recorder = await open(operation);
  await recorder.capture(path, { next: text });
  await writeFile(path, text);
  return (await recorder.commit())!;
}

async function abandon(recorder: SetupHistoryRecorder) {
  const names = await readdir(entriesDir(dir));
  const path = join(
    entriesDir(dir),
    names.find(n => n.endsWith(recorder.id))!,
    'entry.json'
  );
  const json = JSON.parse(await readFile(path, 'utf8'));
  json.pid = spawnSync(process.execPath, ['-e', '0']).pid;
  await writeFile(path, JSON.stringify(json));
}

describe('recoverSetupHistory', () => {
  it('closes an entry whose writer died, trusting only what it meant to write', async () => {
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(n => join(root, n));
    for (const path of [a, b, c, d]) await writeFile(path, 'original\n');
    const recorder = await open();
    await recorder.capture(a, { next: 'a setup\n' });
    await recorder.capture(b, { next: 'b setup\n' });
    await recorder.capture(c);
    await recorder.capture(d, { next: 'd setup\n' });
    await writeFile(a, 'a setup\n');
    await writeFile(b, 'b edited by the person\n');
    await writeFile(c, 'c written\n');
    await abandon(recorder);

    expect(await recoverSetupHistory(dir)).toBe(1);
    const [entry] = await listSetupHistory(dir);
    expect(entry.status).toBe('interrupted');
    expect(entry.pid).toBeUndefined();
    const files = Object.fromEntries(entry.files.map(f => [f.path, f]));
    expect(Object.keys(files).sort()).toEqual([a, b, c]);
    expect(files[a].after).toMatchObject({ exists: true });
    expect(files[b].after).toBeUndefined();
    expect(files[c].after).toBeUndefined();
    expect(await recoverSetupHistory(dir)).toBe(0);
  });

  it.runIf(posix)(
    'trusts a symlinked file only while it points where it did',
    async () => {
      const [steady, moved] = ['steady', 'moved'].map(n => join(root, n));
      for (const name of ['t1', 't2', 'u']) {
        await writeFile(join(root, name), 'original\n');
      }
      await symlink(join(root, 'u'), steady);
      await symlink(join(root, 't1'), moved);
      const recorder = await open();
      await recorder.capture(steady, { next: 'setup\n' });
      await recorder.capture(moved, { next: 'setup\n' });
      await writeFile(steady, 'setup\n');
      await writeFile(moved, 'setup\n');
      await writeFile(join(root, 't2'), 'setup\n');
      await rm(moved);
      await symlink(join(root, 't2'), moved);
      await abandon(recorder);

      expect(await recoverSetupHistory(dir)).toBe(1);
      const [entry] = await listSetupHistory(dir);
      const files = Object.fromEntries(entry.files.map(f => [f.path, f]));
      expect(files[steady].after).toMatchObject({ link: join(root, 'u') });
      expect(files[moved].after).toBeUndefined();
    }
  );

  it('removes an abandoned entry that wrote nothing, and leaves a live one open', async () => {
    const path = join(root, 'cfg');
    const dead = await open();
    await dead.capture(path, { next: 'x' });
    await abandon(dead);
    const live = await open();
    await live.capture(path, { next: 'y' });
    expect(await recoverSetupHistory(dir)).toBe(1);
    expect((await listSetupHistory(dir)).map(e => [e.id, e.status])).toEqual([
      [live.id, 'open'],
    ]);
  });
});

describe('pruning', () => {
  it('keeps the original and the latest state of every file', async () => {
    const a = join(root, 'a');
    const b = join(root, 'b');
    await writeFile(a, 'ORIGINAL-A\n');
    await writeFile(b, 'ORIGINAL-B\n');
    const recorder = await open();
    await recorder.capture(a);
    await recorder.capture(b);
    await writeFile(a, 'setup-a\n');
    await writeFile(b, 'setup-b\n');
    const setup = (await recorder.commit())!;
    const refreshes = [];
    for (let i = 0; i < 12; i++) {
      refreshes.push(await write(a, `refresh ${i}\n`, 'refresh'));
    }
    const pending = await open();
    await pending.capture(a, { next: 'later' });

    const ids = async () => (await listSetupHistory(dir)).map(e => e.id);
    await pruneSetupHistory(dir, 5);
    expect(await ids()).toEqual([
      pending.id,
      ...refreshes
        .slice(9)
        .reverse()
        .map(e => e.id),
      setup.id,
    ]);
    await pruneSetupHistory(dir, 2);
    expect(await ids()).toEqual([pending.id, refreshes[11].id, setup.id]);
  });

  it('runs after a commit, and never fails it', async () => {
    const path = join(root, 'cfg');
    await write(path, 'one\n');
    await writeFile(join(dir, 'stale.tmp'), '');
    await writeFile(join(dir, 'fresh.tmp'), '');
    const hourAgo = (Date.now() - 2 * 60 * 60_000) / 1000;
    await utimes(join(dir, 'stale.tmp'), hourAgo, hourAgo);
    await write(path, 'two\n');
    const names = await readdir(dir);
    expect(names).not.toContain('stale.tmp');
    expect(names).toContain('fresh.tmp');

    vi.mocked(pruneSetupHistory)
      .mockClear()
      .mockRejectedValueOnce(new Error('disk full'));
    await expect(write(path, 'three\n')).resolves.toMatchObject({
      status: 'complete',
    });
    expect(pruneSetupHistory).toHaveBeenCalledTimes(1);
  });
});
