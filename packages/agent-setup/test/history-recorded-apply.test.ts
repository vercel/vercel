import { spawnSync } from 'node:child_process';
import {
  chmod,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getAgentById } from '../src/agents';
import {
  PlanConflictError,
  type SetupPlan,
  buildSetupPlan,
  planChanges,
} from '../src/apply';
import { entriesDir, listSetupHistory } from '../src/history/entries';
import { recoverSetupHistory } from '../src/history/maintenance';
import { applySetupPlanRecorded } from '../src/history/recorded-apply';
import { SetupHistoryRecorder } from '../src/history/recorder';
import { applySetupRunRollback } from '../src/history/rollback';
import { planSetupRunRollback } from '../src/history/runs';
import { resetSealingKeysForTests, sha256Hex } from '../src/history/sealing';

process.env.VERCEL_AGENT_SETUP_KEYCHAIN = '0';
const tool = { name: 'test' };
const posix = process.platform !== 'win32';
let home: string;
let dir: string;

beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), 'agent-setup-recorded-')));
  dir = join(home, 'state', 'history');
  resetSealingKeysForTests();
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const read = (path: string) => readFile(path, 'utf8').catch(() => '<absent>');

async function textPlan(
  edits: Array<{ path: string; text?: string; replace?: string; mode?: number }>
): Promise<SetupPlan> {
  const changes = await planChanges(
    edits.map(edit => ({
      path: edit.path,
      label: edit.path,
      format: 'text' as const,
      mode: edit.mode,
      owner: 'A',
      ownerIds: ['a'],
      transform: (current: string | null) =>
        edit.replace ??
        (edit.text === undefined ? current : `${current ?? ''}${edit.text}`),
    }))
  );
  return { changes, notes: [], envExports: [], migrations: [] };
}

const open = () => SetupHistoryRecorder.open({ dir, tool, operation: 'setup' });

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

async function rollBack(run: string) {
  const plan = await planSetupRunRollback(dir, run);
  return applySetupRunRollback(dir, plan, { tool });
}

describe('applySetupPlanRecorded', () => {
  it('records each write with what it meant to write, and keeps no plaintext backups', async () => {
    const path = join(home, 'settings.json');
    await writeFile(path, '{"token":"vck_previouskey0123456789"}\n');
    const recorder = await open();
    const { results, errors } = await applySetupPlanRecorded(
      await textPlan([{ path, text: 'more\n' }]),
      recorder
    );
    expect(errors).toEqual([]);
    expect(results).toMatchObject([{ path, action: 'updated' }]);
    expect(await readdir(home)).not.toContain('settings.json.bak');
    const entry = (await recorder.commit())!;
    expect(entry.files[0]).toMatchObject({
      path,
      owners: ['a'],
      intended: sha256Hex('{"token":"vck_previouskey0123456789"}\nmore\n'),
    });
  });

  it('records a backup it was asked to keep, so rolling back removes it', async () => {
    const path = join(home, 'config');
    await writeFile(path, 'original\n');
    const recorder = await open();
    const { results } = await applySetupPlanRecorded(
      await textPlan([{ path, text: 'setup\n' }]),
      recorder,
      { backup: true }
    );
    expect(results[0].backupPath).toBe(`${path}.bak`);
    const entry = (await recorder.commit())!;
    expect(entry.files.map(f => f.path)).toEqual([path, `${path}.bak`]);
    expect((await rollBack(entry.run)).ok).toBe(true);
    expect([await read(path), await read(`${path}.bak`)]).toEqual([
      'original\n',
      '<absent>',
    ]);
  });

  it('leaves a run that died before committing ready to roll back', async () => {
    const path = join(home, 'config');
    const auth = join(home, 'auth.json');
    await writeFile(path, 'original\n');
    await writeFile(auth, 'secret\n');
    await chmod(auth, 0o644);
    const recorder = await open();
    const { errors } = await applySetupPlanRecorded(
      await textPlan([
        { path, text: 'setup\n' },
        ...(posix ? [{ path: auth, mode: 0o600 }] : []),
      ]),
      recorder,
      { backup: true }
    );
    expect(errors).toEqual([]);
    await abandon(recorder);
    expect(await recoverSetupHistory(dir)).toBe(1);
    const plan = await planSetupRunRollback(dir, recorder.run);
    expect(plan.files.map(f => f.path).sort()).toEqual(
      [path, `${path}.bak`, ...(posix ? [auth] : [])].sort()
    );
    expect(plan.conflicts).toEqual([]);
  });

  it('refuses a plan whose file moved since, before writing or recording anything', async () => {
    const path = join(home, 'config');
    await writeFile(path, 'a\n');
    const plan = await textPlan([{ path, replace: 'b\n' }]);
    await writeFile(path, 'changed\n');
    const recorder = await open();
    await expect(applySetupPlanRecorded(plan, recorder)).rejects.toThrow(
      PlanConflictError
    );
    expect(await read(path)).toBe('changed\n');
    expect(await recorder.commit()).toBeNull();
  });

  it.runIf(posix)(
    'records a mode it repairs, so it can be put back',
    async () => {
      const path = join(home, 'auth.json');
      await writeFile(path, 'secret\n');
      await chmod(path, 0o644);
      const recorder = await open();
      await applySetupPlanRecorded(
        await textPlan([{ path, mode: 0o600 }]),
        recorder
      );
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      const entry = (await recorder.commit())!;
      expect(entry.files[0]).toMatchObject({
        before: { mode: 0o644 },
        after: { mode: 0o600 },
      });
      await rollBack(entry.run);
      expect((await stat(path)).mode & 0o777).toBe(0o644);
    }
  );

  it('reports a file it cannot write and still writes the rest', async () => {
    const blocker = join(home, 'blocker');
    const good = join(home, 'good');
    const plan = await textPlan([
      { path: join(blocker, 'config'), text: 'x\n' },
      { path: good, text: 'ok\n' },
    ]);
    await writeFile(blocker, 'a file, not a directory\n');
    const recorder = await open();
    const { results, errors } = await applySetupPlanRecorded(plan, recorder);
    expect(errors.map(e => e.path)).toEqual([join(blocker, 'config')]);
    expect(results.map(r => r.path)).toEqual([good]);
    expect(await read(good)).toBe('ok\n');
  });

  it('rolls a whole run back, shared shell block and created directories included', async () => {
    const rc = join(home, '.bashrc');
    await writeFile(rc, '# my rc\n');
    const agents = ['omp', 'codex'].map(id => getAgentById(id)!);
    const ctx = {
      apiKey: 'vck_TestKey1234567890',
      home,
      useKeychain: false,
      shellRcOverride: rc,
    };
    const before = await Promise.all(agents.map(a => a.detect(home)));
    const recorder = await SetupHistoryRecorder.open({
      dir,
      tool,
      operation: 'setup',
      agents: agents.map(a => ({ id: a.id, name: a.displayName })),
    });
    const { errors } = await applySetupPlanRecorded(
      await buildSetupPlan(agents, ctx),
      recorder
    );
    expect(errors).toEqual([]);
    const entry = (await recorder.commit())!;
    expect(await read(rc)).toContain('AI_GATEWAY_API_KEY');
    expect((await rollBack(entry.run)).ok).toBe(true);
    expect(await read(rc)).toBe('# my rc\n');
    expect(await read(join(home, '.codex', 'config.toml'))).toBe('<absent>');
    expect(await Promise.all(agents.map(a => a.detect(home)))).toEqual(before);
    expect((await listSetupHistory(dir)).map(e => e.operation)).toEqual([
      'rollback',
      'setup',
    ]);
  });
});
