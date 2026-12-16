import { spawnSync } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { blobPath, entriesDir } from '../src/history/entries';
import { SetupHistoryRecorder } from '../src/history/recorder';
import { listSetupRuns, planSetupRunRollback } from '../src/history/runs';
import { resetSealingKeysForTests } from '../src/history/sealing';

process.env.VERCEL_AGENT_SETUP_KEYCHAIN = '0';
const tool = { name: 'test' };
const posix = process.platform !== 'win32';
let root: string;
let dir: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'agent-setup-runs-')));
  dir = join(root, 'history');
  resetSealingKeysForTests();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

type Edit = { path: string; text: string };

async function setup(
  edits: Edit[],
  options: { run?: string; agent?: string } = {}
) {
  const recorder = await SetupHistoryRecorder.open({
    dir,
    tool,
    operation: 'setup',
    summary: `Set up ${options.agent ?? 'a'}`,
    run: options.run,
    agents: [{ id: options.agent ?? 'a', name: options.agent ?? 'A' }],
  });
  for (const edit of edits) {
    await recorder.capture(edit.path, {
      next: edit.text,
      owners: [options.agent ?? 'a'],
    });
    await mkdir(join(edit.path, '..'), { recursive: true });
    await writeFile(edit.path, edit.text);
  }
  return (await recorder.commit())!;
}

async function entryJson(id: string) {
  const name = (await readdir(entriesDir(dir))).find(n => n.endsWith(id))!;
  const path = join(entriesDir(dir), name, 'entry.json');
  return { name, path, json: JSON.parse(await readFile(path, 'utf8')) };
}

describe('listSetupRuns', () => {
  it('groups entries by run, newest first, with their status', async () => {
    const a = join(root, 'a');
    await setup([{ path: a, text: 'first\n' }], { run: 'set-up-1' });
    await setup([{ path: join(root, 'b'), text: 'b\n' }], {
      run: 'set-up-1',
      agent: 'b',
    });
    const failed = await SetupHistoryRecorder.open({
      dir,
      tool,
      operation: 'setup',
    });
    await failed.commit(new Error('no network'));
    const open = await SetupHistoryRecorder.open({
      dir,
      tool,
      operation: 'setup',
    });
    await open.capture(a, { next: 'x' });

    const runs = await listSetupRuns(dir);
    expect(runs.map(run => [run.id, run.status])).toEqual([
      [open.run, 'in-progress'],
      [failed.run, 'unchanged'],
      ['set-up-1', 'live'],
    ]);
    expect(runs[2]).toMatchObject({
      kind: 'setup',
      summary: 'Set up a',
      agents: [
        { id: 'a', name: 'A' },
        { id: 'b', name: 'b' },
      ],
      rolledBackBy: [],
    });
    expect(runs[2].entries).toHaveLength(2);
  });
});

describe('planSetupRunRollback', () => {
  it('restores what the run changed and deletes what it created', async () => {
    const existing = join(root, 'settings.json');
    const created = join(root, 'new', 'config.toml');
    await writeFile(existing, 'original\n');
    const entry = await setup([
      { path: existing, text: 'setup\n' },
      { path: created, text: 'made\n' },
    ]);
    const plan = await planSetupRunRollback(dir, entry.run);
    expect(plan.runs).toEqual([entry.run]);
    expect(plan.files.map(f => [f.path, f.action, f.state])).toEqual([
      [existing, 'restore', 'ready'],
      [created, 'delete', 'ready'],
    ]);
    expect(plan).toMatchObject({ conflicts: [], blocked: [] });
  });

  it('takes along every later run that changed the same files, and only those', async () => {
    const rc = join(root, '.bashrc');
    const other = join(root, 'other');
    await writeFile(rc, '# my rc\n');
    const first = await setup([{ path: rc, text: '# my rc\nexport A=1\n' }]);
    const unrelated = await setup([{ path: other, text: 'x\n' }], {
      agent: 'c',
    });
    const second = await setup(
      [{ path: rc, text: '# my rc\nexport A=1\nexport B=1\n' }],
      { agent: 'b' }
    );
    const plan = await planSetupRunRollback(dir, first.run);
    expect(plan.runs).toEqual([second.run, first.run]);
    expect(plan.files).toEqual([
      expect.objectContaining({
        path: rc,
        state: 'ready',
        runs: [second.run, first.run],
      }),
    ]);
    expect((await planSetupRunRollback(dir, second.run)).runs).toEqual([
      second.run,
    ]);
    expect((await planSetupRunRollback(dir, unrelated.run)).runs).toEqual([
      unrelated.run,
    ]);
  });

  it('finds the first entry of a run however the clock moved', async () => {
    const path = join(root, 'settings.json');
    await writeFile(path, 'configured\n');
    vi.spyOn(Date.prototype, 'toISOString').mockReturnValue(
      '2026-10-27T10:00:00.000Z'
    );
    await setup([{ path, text: '' }], { run: 'set-up-1' });
    await setup([{ path, text: 'set up\n' }], { run: 'set-up-1' });
    const plan = await planSetupRunRollback(dir, 'set-up-1');
    expect(plan.files.map(f => [f.state, f.runs])).toEqual([
      ['ready', ['set-up-1']],
    ]);
  });

  it('flags a file edited since, and one already as it was', async () => {
    const edited = join(root, 'edited');
    const back = join(root, 'back');
    await writeFile(edited, 'base\n');
    await writeFile(back, 'base\n');
    const entry = await setup([
      { path: edited, text: 'setup\n' },
      { path: back, text: 'setup\n' },
    ]);
    await writeFile(edited, 'setup\nmine\n');
    await writeFile(back, 'base\n');
    const plan = await planSetupRunRollback(dir, entry.run);
    expect(plan.files.map(f => [f.path, f.state, f.action])).toEqual([
      [edited, 'changed', 'restore'],
      [back, 'unchanged', 'none'],
    ]);
    expect(plan.conflicts).toEqual([edited]);
  });

  it('opens and checks every kept copy before anything is written', async () => {
    const paths = ['flipped', 'gone', 'fine'].map(n => join(root, n));
    for (const path of paths) await writeFile(path, `${path} original\n`);
    const entry = await setup(paths.map(path => ({ path, text: 'setup\n' })));
    const { name } = await entryJson(entry.id);
    const sha = (i: number) => {
      const before = entry.files[i].before;
      return before.exists ? before.sha256 : '';
    };
    const flipped = Uint8Array.from(
      await readFile(blobPath(dir, name, sha(0)))
    );
    flipped[flipped.length - 1] ^= 1;
    await writeFile(blobPath(dir, name, sha(0)), flipped);
    await rm(blobPath(dir, name, sha(1)));
    const plan = await planSetupRunRollback(dir, entry.run);
    expect(plan.files.map(f => f.state)).toEqual([
      'corrupt-copy',
      'corrupt-copy',
      'ready',
    ]);
    expect(plan.conflicts).toEqual(paths.slice(0, 2));

    await rm(join(dir, 'snapshot.key'));
    resetSealingKeysForTests();
    expect((await planSetupRunRollback(dir, entry.run)).files[2]).toMatchObject(
      {
        state: 'corrupt-copy',
        message: 'The key that sealed its copy is gone.',
      }
    );
  });

  it('reports a path it cannot read instead of failing the plan', async () => {
    const path = join(root, 'cfg');
    const other = join(root, 'other');
    await writeFile(other, 'o\n');
    const entry = await setup([
      { path, text: 'setup\n' },
      { path: other, text: 'setup\n' },
    ]);
    await rm(path);
    await mkdir(path);
    const plan = await planSetupRunRollback(dir, entry.run);
    expect(plan.files.map(f => f.state)).toEqual(['unreadable', 'ready']);
  });

  it('waits for a run still writing, and judges a dead one by what it meant to write', async () => {
    const path = join(root, 'cfg');
    await writeFile(path, 'base\n');
    const live = await SetupHistoryRecorder.open({
      dir,
      tool,
      operation: 'setup',
    });
    await live.capture(path, { next: 'meant\n' });
    await writeFile(path, 'meant\n');
    expect(await planSetupRunRollback(dir, live.run)).toMatchObject({
      blocked: [live.run],
      files: [expect.objectContaining({ state: 'in-progress' })],
    });

    const { path: file, json } = await entryJson(live.id);
    json.pid = spawnSync(process.execPath, ['-e', '0']).pid;
    await writeFile(file, JSON.stringify(json));
    expect((await planSetupRunRollback(dir, live.run)).files[0].state).toBe(
      'ready'
    );
    await writeFile(path, 'edited since\n');
    expect((await planSetupRunRollback(dir, live.run)).files[0].state).toBe(
      'changed'
    );
    delete json.files[0].intended;
    await writeFile(file, JSON.stringify(json));
    expect((await planSetupRunRollback(dir, live.run)).files[0].state).toBe(
      'unknown'
    );
  });

  it('blocks on a run still writing, whatever it has recorded so far', async () => {
    const path = join(root, 'cfg');
    await writeFile(path, 'base\n');
    const keys = await SetupHistoryRecorder.open({
      dir,
      tool,
      operation: 'setup',
    });
    const storeKey = (recorder: SetupHistoryRecorder) =>
      recorder.recordAction({
        kind: 'key',
        summary: 'stored the key',
        keychain: {
          service: 'Vercel AI Gateway',
          account: 'vercel-ai-gateway',
          created: true,
        },
      });
    await storeKey(keys);
    expect(await planSetupRunRollback(dir, keys.run)).toMatchObject({
      files: [],
      blocked: [keys.run],
    });

    const earlier = await setup([{ path, text: 'earlier\n' }]);
    await setup([{ path, text: 'later\n' }], { run: 'set-up-2' });
    const open = await SetupHistoryRecorder.open({
      dir,
      tool,
      operation: 'setup',
      run: 'set-up-2',
    });
    expect((await planSetupRunRollback(dir, 'set-up-2')).blocked).toEqual([
      'set-up-2',
    ]);
    await storeKey(open);
    expect(await planSetupRunRollback(dir, earlier.run)).toMatchObject({
      runs: ['set-up-2', earlier.run],
      files: [expect.objectContaining({ state: 'ready' })],
      blocked: ['set-up-2'],
    });
  });

  it('waits for a run still writing a path it cannot read', async () => {
    const path = join(root, 'cfg');
    await writeFile(path, 'base\n');
    const live = await SetupHistoryRecorder.open({
      dir,
      tool,
      operation: 'setup',
    });
    await live.capture(path, { next: 'meant\n' });
    await rm(path);
    await mkdir(path);
    const plan = await planSetupRunRollback(dir, live.run);
    expect(plan.files.map(f => f.state)).toEqual(['in-progress']);
    expect(plan).toMatchObject({ conflicts: [], blocked: [live.run] });
  });

  it.runIf(posix)(
    'judges a dead run by where a symlink points, not only by its bytes',
    async () => {
      const link = join(root, 'link');
      const [first, second] = ['first', 'second'].map(n => join(root, n));
      await writeFile(first, 'base\n');
      await symlink(first, link);
      const dead = await SetupHistoryRecorder.open({
        dir,
        tool,
        operation: 'setup',
      });
      await dead.capture(link, { next: 'meant\n' });
      await writeFile(link, 'meant\n');
      const { path: file, json } = await entryJson(dead.id);
      json.pid = spawnSync(process.execPath, ['-e', '0']).pid;
      await writeFile(file, JSON.stringify(json));
      expect((await planSetupRunRollback(dir, dead.run)).files[0].state).toBe(
        'ready'
      );
      await writeFile(second, 'meant\n');
      await rm(link);
      await symlink(second, link);
      expect((await planSetupRunRollback(dir, dead.run)).files[0].state).toBe(
        'changed'
      );
    }
  );

  it('plans to delete the file a symlink points at, not the link', async () => {
    await symlink(join(root, 'target'), join(root, 'link'));
    const entry = await setup([{ path: join(root, 'link'), text: 'x\n' }]);
    expect((await planSetupRunRollback(dir, entry.run)).files).toEqual([
      expect.objectContaining({
        path: join(root, 'link'),
        action: 'delete',
        state: 'ready',
      }),
    ]);
  });

  it('removes a Keychain item only when the run created it and no live run uses it', async () => {
    const item = (account: string, created: boolean) => ({
      service: 'Vercel AI Gateway',
      account,
      created,
    });
    const first = await SetupHistoryRecorder.open({
      dir,
      tool,
      operation: 'setup',
    });
    await first.recordAction({
      kind: 'key',
      summary: 'created',
      keychain: item('created', true),
    });
    await first.recordAction({
      kind: 'key',
      summary: 'shared',
      keychain: item('shared', true),
    });
    await first.recordAction({
      kind: 'key',
      summary: 'existed',
      keychain: item('existed', false),
    });
    await first.recordAction({ kind: 'copy', summary: 'copied sessions' });
    await first.commit();
    const later = await SetupHistoryRecorder.open({
      dir,
      tool,
      operation: 'setup',
    });
    await later.recordAction({
      kind: 'key',
      summary: 'uses',
      keychain: item('shared', false),
    });
    await later.commit();
    const plan = await planSetupRunRollback(dir, first.run);
    expect(plan.actions.map(a => [a.summary, a.outcome, a.reason])).toEqual([
      ['created', 'delete', undefined],
      ['shared', 'keep', 'still-used'],
      ['existed', 'keep', 'existed-before'],
      ['copied sessions', 'keep', 'nothing-to-undo'],
    ]);
    await expect(planSetupRunRollback(dir, 'no-such-run')).rejects.toThrow(
      /No setup run/
    );
  });
});
