import { randomUUID } from 'node:crypto';
import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  canonicalPath,
  entriesDir,
  entryDirName,
  listSetupHistory,
  snapshot,
} from '../src/history/entries';
import { sha256Hex } from '../src/history/sealing';

const posix = process.platform !== 'win32';
let root: string;
let dir: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'agent-setup-entries-')));
  dir = join(root, 'history');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function entry(seq: number, createdAt = '2026-10-27T10:00:00.000Z') {
  const id = randomUUID();
  return {
    version: 2,
    id,
    seq,
    run: id,
    createdAt,
    tool: { name: 'test' },
    operation: 'setup',
    summary: 'Set up',
    agents: [{ id: 'a', name: 'A' }],
    status: 'complete',
    files: [
      {
        path: join(root, 'cfg'),
        label: 'cfg',
        owners: ['a'],
        kinds: ['gateway'],
        before: {
          exists: true,
          sha256: 'a'.repeat(64),
          size: 3,
          mode: 0o644,
          sealed: 'file',
        },
        after: { exists: true, sha256: 'b'.repeat(64), size: 3, mode: 0o644 },
      },
    ],
    actions: [] as unknown[],
  };
}

async function plant(json: ReturnType<typeof entry>, dirName?: string) {
  const location = join(
    entriesDir(dir),
    dirName ?? entryDirName(json.seq, json.id)
  );
  await mkdir(location, { recursive: true, mode: 0o700 });
  await writeFile(join(location, 'entry.json'), JSON.stringify(json));
}

describe('listSetupHistory', () => {
  it('lists entries newest first by sequence, whatever the clock said', async () => {
    const first = entry(1, '2026-10-27T10:00:00.000Z');
    const second = entry(2, '2026-10-27T09:00:00.000Z');
    const third = entry(3, '2026-10-27T09:00:00.000Z');
    for (const json of [second, third, first]) await plant(json);
    const entries = await listSetupHistory(dir);
    expect(entries.map(e => e.id)).toEqual([third.id, second.id, first.id]);
    expect(entries[0]).not.toHaveProperty('version');
    expect(Object.isFrozen(entries[0].files[0].before)).toBe(true);
    expect(() => {
      (entries[0] as { summary: string }).summary = 'changed';
    }).toThrow(TypeError);
  });

  it('reads nothing, and creates nothing, when there is no history', async () => {
    expect(await listSetupHistory(dir)).toEqual([]);
    await expect(stat(dir)).rejects.toThrow();
  });

  it.runIf(posix)('makes the history directory owner-only', async () => {
    await plant(entry(1));
    await chmod(dir, 0o755);
    await listSetupHistory(dir);
    expect((await stat(dir)).mode & 0o777).toBe(0o700);
  });

  type Json = ReturnType<typeof entry> & Record<string, any>;
  const tampering: Record<string, (json: Json) => void> = {
    'an id that does not match its directory': json => {
      json.id = '00000000-0000-4000-8000-000000000000';
    },
    'a sequence that does not match its directory': json => {
      json.seq = 9;
    },
    'a relative path': json => {
      json.files[0].path = '../../home/.zshrc';
    },
    'a path with ..': json => {
      json.files[0].path = `${root}/x/../../etc/passwd`;
    },
    'two records of one path': json => {
      json.files.push({ ...json.files[0] });
    },
    'a copy that is not sealed': json => {
      delete (json.files[0].before as Record<string, unknown>).sealed;
    },
    'a hash that is not one': json => {
      json.files[0].before.sha256 = '../../../.ssh/id_ed25519';
    },
    'a created directory outside the file': json => {
      (json.files[0] as Record<string, unknown>).createdDirs = [
        '/home/me/Projects',
      ];
    },
    'a Keychain item of another service': json => {
      json.actions = [
        {
          kind: 'k',
          summary: 'k',
          owners: [],
          keychain: { service: 'Other', account: 'a', created: true },
        },
      ];
    },
    'a missing createdAt': json => {
      delete (json as Record<string, unknown>).createdAt;
    },
    'actions that are not a list': json => {
      json.actions = null as unknown as unknown[];
    },
    'an unknown status': json => {
      json.status = 'done';
    },
  };

  for (const [name, tamper] of Object.entries(tampering)) {
    it(`skips an entry with ${name}`, async () => {
      const good = entry(1);
      const bad = entry(2) as Json;
      const dirName = entryDirName(bad.seq, bad.id);
      tamper(bad);
      await plant(good);
      await plant(bad, dirName);
      expect((await listSetupHistory(dir)).map(e => e.id)).toEqual([good.id]);
    });
  }

  it('skips unparseable entries and directories that are not entries', async () => {
    const good = entry(2);
    await plant(good);
    const broken = join(entriesDir(dir), entryDirName(1, randomUUID()));
    await mkdir(broken);
    await writeFile(join(broken, 'entry.json'), '{');
    await plant(entry(3), 'not-an-entry');
    expect((await listSetupHistory(dir)).map(e => e.id)).toEqual([good.id]);
  });
});

describe('snapshots', () => {
  it('records a file by lstat, and the directories a write would create', async () => {
    const file = join(root, 'f');
    await writeFile(file, 'data', { mode: 0o640 });
    const { snap, data } = await snapshot(file);
    expect(snap).toMatchObject({ exists: true, sha256: sha256Hex('data') });
    if (posix) expect(snap).toMatchObject({ mode: 0o640 });
    expect(data?.toString()).toBe('data');
    expect(await snapshot(join(root, 'a', 'b', 'c'))).toEqual({
      snap: { exists: false },
      missingDirs: [join(root, 'a'), join(root, 'a', 'b')],
    });
    await expect(snapshot(root)).rejects.toThrow(/not a regular file/);
  });

  it('records a symlink as a link to where its contents live', async () => {
    await symlink(join(root, 'target'), join(root, 'dangling'));
    expect((await snapshot(join(root, 'dangling'))).snap).toEqual({
      exists: false,
      link: join(root, 'target'),
    });
    await writeFile(join(root, 'target'), 'x');
    expect((await snapshot(join(root, 'dangling'))).snap).toMatchObject({
      exists: true,
      link: join(root, 'target'),
    });
  });

  it('spells one file one way', async () => {
    await mkdir(join(root, 'real'));
    await symlink(join(root, 'real'), join(root, 'alias'));
    for (const spelling of [
      join(root, 'real', 'x'),
      `${root}/alias/../real/./x`,
      join(root, 'alias', 'x'),
    ]) {
      expect(await canonicalPath(spelling)).toBe(join(root, 'real', 'x'));
    }
    expect(await canonicalPath(join(root, 'new', 'dir', 'x'))).toBe(
      join(root, 'new', 'dir', 'x')
    );
  });
});
