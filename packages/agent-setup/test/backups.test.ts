import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  backupPathFor,
  createBackup,
  newReceipt,
  revertReceipt,
  sha256,
} from '../src/backups';

let home: string;
// File modes are POSIX-only.
const posix = process.platform !== 'win32';

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'agent-setup-backups-'));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('backups', () => {
  it('names backups per policy', () => {
    const now = new Date('2026-10-21T10:11:12.345Z');
    const file = join(home, 'b.json');
    const state = join(home, 'state');
    expect(backupPathFor(file, { strategy: 'none' })).toBeNull();
    expect(backupPathFor(file, { strategy: 'sibling' })).toBe(`${file}.bak`);
    expect(backupPathFor(file, { strategy: 'timestamped' }, now)).toBe(
      `${file}.20261021T101112.345Z.bak`
    );
    const stamped = backupPathFor(
      file,
      { strategy: 'directory', dir: state },
      now
    ) as string;
    expect(dirname(stamped)).toBe(state);
    expect(basename(stamped)).toMatch(
      /^b\.json\.[0-9a-f]{8}\.20261021T101112\.345Z\.bak$/
    );
  });

  it('prunes stamped backups past `keep`, oldest first', async () => {
    const path = join(home, 'c.json');
    await writeFile(path, '{}');
    const dir = join(home, 'backups');
    for (let i = 0; i < 4; i++) {
      await createBackup(
        path,
        { strategy: 'directory', dir, keep: 2 },
        undefined,
        new Date(Date.UTC(2026, 0, 1, 0, 0, i))
      );
    }
    const left = (await readdir(dir)).sort();
    expect(left).toHaveLength(2);
    expect(left[0]).toMatch(/20260101T000002\.000Z\.bak$/);
    expect(left[1]).toMatch(/20260101T000003\.000Z\.bak$/);
  });

  it('creates a private backup of a private file', async () => {
    const path = join(home, 'secret.json');
    await writeFile(path, '{"k":"v"}', { mode: 0o600 });
    const backup = await createBackup(path, { strategy: 'sibling' }, 0o600);
    if (posix) expect((await stat(backup!)).mode & 0o777).toBe(0o600);
    expect(await readFile(backup!, 'utf8')).toBe('{"k":"v"}');
  });

  it('reverts a write only when every kind it holds is asked for', async () => {
    const path = join(home, 'config.toml');
    await writeFile(path, 'gateway and mcp');
    const receipt = newReceipt([
      {
        path,
        label: 'Config',
        owners: ['Codex'],
        kinds: ['gateway', 'mcp'],
        action: 'created',
        afterSha256: sha256('gateway and mcp'),
      },
    ]);
    const result = await revertReceipt(receipt, { kinds: ['mcp'] });
    expect(result.errors[0].message).toMatch(/gateway changes too/);
    expect(await readFile(path, 'utf8')).toBe('gateway and mcp');
  });
});
