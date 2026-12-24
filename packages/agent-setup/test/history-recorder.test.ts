import {
  chmod,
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
import { SetupHistoryRecorder } from '../src/history/recorder';
import { blobPath, entriesDir, listSetupHistory } from '../src/history/entries';
import {
  resetSealingKeysForTests,
  sha256Hex,
  unseal,
  unsealingKey,
} from '../src/history/sealing';

process.env.VERCEL_AGENT_SETUP_KEYCHAIN = '0';
const posix = process.platform !== 'win32';
const tool = { name: 'test' };
let root: string;
let dir: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'agent-setup-recorder-')));
  dir = join(root, 'history');
  resetSealingKeysForTests();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

const open = (run?: string) =>
  SetupHistoryRecorder.open({ dir, tool, operation: 'setup', run });

async function keptCopy(entryId: string, sha256: string): Promise<string> {
  const names = await readdir(entriesDir(dir));
  const dirName = names.find(name => name.endsWith(entryId))!;
  const sealed = await readFile(blobPath(dir, dirName, sha256));
  const key = (await unsealingKey(dir, 'file'))!;
  return unseal(sealed, key, sha256).toString();
}

async function rawEntries(): Promise<Array<{ path: string; json: any }>> {
  const names = await readdir(entriesDir(dir));
  return Promise.all(
    names.map(async name => {
      const path = join(entriesDir(dir), name, 'entry.json');
      return { path, json: JSON.parse(await readFile(path, 'utf8')) };
    })
  );
}

describe('setup history recorder', () => {
  it('keeps a sealed copy of each file before it is written', async () => {
    const existing = join(root, 'settings.json');
    const created = join(root, 'new', 'deep', 'config.toml');
    const secret = 'vck_alreadyinthefile0123456789';
    await writeFile(existing, `{"token":"${secret}"}\n`, { mode: 0o640 });
    const recorder = await open();
    await recorder.capture(existing, { owners: ['a'], next: 'next' });
    await recorder.capture(created, { owners: ['b'], kinds: ['mcp'] });
    await writeFile(existing, 'next');
    await mkdir(join(root, 'new', 'deep'), { recursive: true });
    await writeFile(created, 'made');
    const entry = (await recorder.commit())!;

    const [settings, config] = entry.files;
    expect(settings.before).toMatchObject({ exists: true, sealed: 'file' });
    if (posix) expect(settings.before).toMatchObject({ mode: 0o640 });
    expect(settings.intended).toBe(sha256Hex('next'));
    expect(settings.after).toMatchObject({ sha256: sha256Hex('next') });
    expect(config.before).toEqual({ exists: false });
    expect(config.createdDirs).toEqual([
      join(root, 'new'),
      join(root, 'new', 'deep'),
    ]);
    const sha = settings.before.exists ? settings.before.sha256 : '';
    expect(await keptCopy(entry.id, sha)).toBe(`{"token":"${secret}"}\n`);
    for (const name of await readdir(
      join(entriesDir(dir), (await readdir(entriesDir(dir)))[0], 'blobs')
    )) {
      expect(name).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(JSON.stringify(await rawEntries())).not.toContain(secret);
  });

  it('leaves no entry for a run that changed nothing', async () => {
    const recorder = await open();
    await recorder.capture(join(root, 'untouched'));
    expect(await recorder.commit()).toBeNull();
    expect(await listSetupHistory(dir)).toEqual([]);
  });

  it('keeps every capture when several recorders share an entry', async () => {
    const paths = Array.from({ length: 6 }, (_, i) => join(root, `f${i}`));
    await Promise.all(
      paths.map((path, i) => writeFile(path, `original ${i}\n`))
    );
    const app = await open();
    await Promise.all(
      paths.map(async path => {
        const helper = await SetupHistoryRecorder.resume(dir, app.id);
        await helper.capture(path);
      })
    );
    await Promise.all(paths.map(path => writeFile(path, 'written\n')));
    const entry = (await app.commit())!;
    expect(entry.files.map(file => file.path).sort()).toEqual(paths.sort());
    for (const file of entry.files) {
      const sha = file.before.exists ? file.before.sha256 : '';
      expect(await keptCopy(entry.id, sha)).toBe(
        `original ${paths.indexOf(file.path)}\n`
      );
    }
  });

  it('orders entries by sequence, not by the clock', async () => {
    const stamp = vi.spyOn(Date.prototype, 'toISOString');
    const ids: string[] = [];
    for (const time of [
      '2026-10-27T10:00:00.000Z',
      '2026-10-27T10:00:00.000Z',
      '2026-10-27T09:00:00.000Z',
    ]) {
      stamp.mockReturnValue(time);
      const recorder = await open();
      await recorder.recordAction({ kind: 'note', summary: time });
      ids.push(recorder.id);
      await recorder.commit();
    }
    const entries = await listSetupHistory(dir);
    expect(entries.map(entry => entry.id)).toEqual([...ids].reverse());
    expect(entries.map(entry => entry.seq)).toEqual([3, 2, 1]);
  });

  it('records one file once, however it is spelled', async () => {
    await mkdir(join(root, 'real'));
    await symlink(join(root, 'real'), join(root, 'alias'));
    const recorder = await open();
    await recorder.capture(join(root, 'real', 'x'), { owners: ['a'] });
    await recorder.capture(join(root, 'alias', 'x'), { owners: ['b'] });
    await writeFile(join(root, 'real', 'x'), 'x');
    const entry = (await recorder.commit())!;
    expect(entry.files).toHaveLength(1);
    expect(entry.files[0]).toMatchObject({
      path: join(root, 'real', 'x'),
      owners: ['a', 'b'],
    });
  });

  it.runIf(posix)('keeps a change of mode alone', async () => {
    const path = join(root, 'config');
    await writeFile(path, 'same', { mode: 0o644 });
    const recorder = await open();
    await recorder.capture(path);
    await chmod(path, 0o600);
    const entry = (await recorder.commit())!;
    expect(entry.files[0]).toMatchObject({
      before: { mode: 0o644 },
      after: { mode: 0o600 },
    });
  });

  it('refuses a path that is not a regular file and records nothing for it', async () => {
    const recorder = await open();
    await expect(recorder.capture(root)).rejects.toThrow(/not a regular file/);
    await recorder.recordAction({ kind: 'note', summary: 'x' });
    expect((await recorder.commit())!.files).toEqual([]);
  });

  it('scrubs the error before keeping it', async () => {
    const key = 'sk-ant-api03-RealAnthropicKey0123456789';
    const recorder = await open();
    const entry = await recorder.commit(new Error(`provider rejected ${key}`));
    expect(entry?.status).toBe('failed');
    expect(entry?.error).toBe('provider rejected ••••6789');
    expect(JSON.stringify(await rawEntries())).not.toContain('RealAnthropic');
  });

  it('records Keychain items of the gateway service only', async () => {
    const recorder = await open();
    await recorder.recordAction({
      kind: 'store-key',
      summary: 'Stored the key',
      keychain: {
        service: 'Vercel AI Gateway',
        account: 'vercel-ai-gateway',
        created: true,
      },
    });
    await expect(
      recorder.recordAction({
        kind: 'x',
        summary: 'x',
        keychain: {
          service: 'Vercel agent setup history',
          account: 'snapshot-key',
          created: true,
        },
      })
    ).rejects.toThrow(/only items/);
    expect((await recorder.commit())!.actions).toHaveLength(1);
  });
});

describe('a damaged entry', () => {
  it('does not stop the next commit', async () => {
    const target = join(root, 'cfg');
    await writeFile(target, 'before\n');
    const first = await open();
    await first.capture(target);
    await writeFile(target, 'after\n');
    await first.commit();
    await writeFile((await rawEntries())[0].path, '{ not json');
    const recorder = await open();
    await recorder.recordAction({ kind: 'note', summary: 'next' });
    await expect(recorder.commit()).resolves.not.toBeNull();
    expect((await listSetupHistory(dir)).map(entry => entry.seq)).toEqual([2]);
  });
});
