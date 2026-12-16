import {
  chmod,
  chown,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  AmbiguousConfigPathError,
  MANAGED_BLOCK_END,
  MANAGED_BLOCK_START,
  mergeJson,
  markedEnvBlocks,
  mergeJsonc,
  removeJsonPaths,
  removeJsoncPaths,
  removeMarkedEnvBlocks,
  upsertManagedBlock,
  writeConfigFile,
} from '../src/config-files';

describe.skipIf(process.platform === 'win32')(
  'safe POSIX config writes',
  () => {
    it('publishes a complete replacement while existing readers keep the original', async () => {
      const home = await mkdtemp(join(tmpdir(), 'agent-setup-write-'));
      try {
        const target = join(home, 'config.json');
        await writeFile(target, 'before', { mode: 0o644 });
        const old = await open(target, 'r');
        try {
          await writeConfigFile(target, 'after', 0o600, home);
          expect(await old.readFile('utf8')).toBe('before');
          expect(await readFile(target, 'utf8')).toBe('after');
          expect((await stat(target)).mode & 0o777).toBe(0o600);
        } finally {
          await old.close();
        }
      } finally {
        await rm(home, { recursive: true });
      }
    });

    it('does not write credentials through links to a separate dotfiles directory', async () => {
      const root = await mkdtemp(join(tmpdir(), 'agent-setup-write-'));
      try {
        const home = join(root, 'home');
        const external = join(root, 'dotfiles');
        await mkdir(home);
        await mkdir(external);
        const target = join(external, 'config.json');
        await writeFile(target, 'before');
        const leaf = join(home, '.config.json');
        await symlink(target, leaf);
        await expect(
          writeConfigFile(leaf, 'fixture', 0o600, home)
        ).rejects.toThrow(/symlink/);
        const parent = join(home, '.config');
        await symlink(external, parent);
        await expect(
          writeConfigFile(join(parent, 'config.json'), 'fixture', 0o600, home)
        ).rejects.toThrow(/symlink/);
        expect(await readFile(target, 'utf8')).toBe('before');
      } finally {
        await rm(root, { recursive: true });
      }
    });

    it('writes the file a path names through the filesystem, a symlink before the .. after it, as reading it does', async () => {
      const root = await mkdtemp(join(tmpdir(), 'agent-setup-dotdot-'));
      try {
        const home = join(root, 'home');
        const deep = join(root, 'private', 'deep');
        await mkdir(join(home, 'a'), { recursive: true });
        await mkdir(deep, { recursive: true });
        await writeFile(join(root, 'private', 'conf.json'), '{"kept":1}');
        await symlink(deep, join(home, 'a', 'link'));
        // Read through the link, `..` is private/; collapsed lexically, it would be home/a/.
        const path = join(home, 'a', 'link') + '/../conf.json';
        expect(await readFile(path, 'utf8')).toBe('{"kept":1}');
        await writeConfigFile(path, '{"kept":2}');
        expect(await readFile(join(root, 'private', 'conf.json'), 'utf8')).toBe(
          '{"kept":2}'
        );
        await expect(stat(join(home, 'a', 'conf.json'))).rejects.toThrow();

        // Out of a folder that isn't there: reading fails, so a write can't say which file it means.
        const missing = join(home, 'a', 'missing') + '/../conf.json';
        await expect(writeConfigFile(missing, '{}')).rejects.toThrow(
          AmbiguousConfigPathError
        );
        await expect(stat(join(home, 'a', 'conf.json'))).rejects.toThrow();
      } finally {
        await rm(root, { recursive: true });
      }
    });

    // A group other than the one new files in this folder get, or nothing to test with.
    const otherGroup = async (dir: string) => {
      const folder = (await stat(dir)).gid;
      return process.getgroups?.().find(gid => gid !== folder);
    };

    it("keeps a file's own group, so its group bits mean the same people", async ctx => {
      const dir = await mkdtemp(join(tmpdir(), 'agent-setup-group-'));
      try {
        const gid = await otherGroup(dir);
        if (gid === undefined) return ctx.skip();
        const path = join(dir, 'mcp.json');
        await writeFile(path, '{"other":{"token":"secret"}}');
        await chown(path, process.getuid!(), gid);
        await chmod(path, 0o640);
        await writeConfigFile(path, '{"other":{"token":"secret"},"kit":{}}');
        const after = await stat(path);
        expect(after.gid).toBe(gid);
        expect(after.mode & 0o777).toBe(0o640);
      } finally {
        await rm(dir, { recursive: true });
      }
    });

    it("gives the group nothing when the file's group can't be kept", async ctx => {
      const dir = await mkdtemp(join(tmpdir(), 'agent-setup-group-'));
      const path = join(dir, 'mcp.json');
      await writeFile(path, '{"other":{"token":"secret"}}');
      const probe = await open(path, 'r');
      const FileHandle = Object.getPrototypeOf(probe);
      await probe.close();
      const chownSpy = vi
        .spyOn(FileHandle, 'chown')
        .mockRejectedValue(
          Object.assign(new Error('EPERM'), { code: 'EPERM' })
        );
      try {
        const gid = await otherGroup(dir);
        if (gid === undefined) return ctx.skip();
        await chown(path, process.getuid!(), gid);
        await chmod(path, 0o644);
        await writeConfigFile(path, '{"other":{"token":"secret"},"kit":{}}');
        const after = await stat(path);
        expect(chownSpy).toHaveBeenCalled();
        expect(after.gid).not.toBe(gid);
        // No group access, and the owner's and others' bits as they were.
        expect(after.mode & 0o777).toBe(0o604);
      } finally {
        chownSpy.mockRestore();
        await rm(dir, { recursive: true });
      }
    });
  }
);

describe('mergeJson', () => {
  it('splices keys in place and keeps the rest byte-for-byte', () => {
    const current = '{\n    "theme": "dark",\n    "env": { "A": "1" }\n}\n';
    const next = mergeJson(current, { env: { B: '2' } });
    expect(JSON.parse(next)).toEqual({
      theme: 'dark',
      env: { A: '1', B: '2' },
    });
    expect(next.startsWith('{\n    "theme": "dark",')).toBe(true);
  });

  it('returns the input untouched when the patch already holds', () => {
    const current = '{"env":{"A":"1"}}';
    expect(mergeJson(current, { env: { A: '1' } })).toBe(current);
  });

  it('keeps comments in JSONC files', () => {
    const current = '{\n  // my theme\n  "theme": "dark",\n}\n';
    const next = mergeJsonc(current, { model: 'x' });
    expect(next).toContain('// my theme');
    expect(next).toContain('"model": "x"');
  });
});

describe('removeJsonPaths', () => {
  it('removes nested keys and leaves siblings alone', () => {
    const current =
      '{\n  "mcpServers": {\n    "kit": { "command": "kit" },\n    "other": { "command": "o" }\n  },\n  "theme": "dark"\n}\n';
    const next = removeJsonPaths(current, [['mcpServers', 'kit']]);
    expect(JSON.parse(next!)).toEqual({
      mcpServers: { other: { command: 'o' } },
      theme: 'dark',
    });
  });

  it('removes every copy of a key written twice', () => {
    const current = '{"env":{"TOKEN":"old1","TOKEN":"old2","KEEP":"1"}}';
    expect(
      JSON.parse(removeJsonPaths(current, [['env', 'TOKEN']]) ?? '')
    ).toEqual({
      env: { KEEP: '1' },
    });
  });

  it('returns the same text when no path is present', () => {
    const current = '{ "a": 1 }';
    expect(removeJsonPaths(current, [['mcpServers', 'kit']])).toBe(current);
    expect(removeJsonPaths(null, [['a']])).toBeNull();
  });

  it('keeps a single-line file on one line', () => {
    const next = removeJsonPaths('{"mcpServers":{"kit":{},"o":{}},"a":1}', [
      ['mcpServers', 'kit'],
    ]);
    expect(next).toBe('{"mcpServers":{"o":{}},"a":1}');
  });

  it('keeps comments in JSONC files', () => {
    const current = '{\n  // servers\n  "servers": { "a": {}, "b": {} }\n}\n';
    const next = removeJsoncPaths(current, [['servers', 'a']]);
    expect(next).toContain('// servers');
    expect(next).not.toContain('"a"');
  });

  it('refuses a file that is not a JSON object', () => {
    expect(() => removeJsonPaths('[1]', [['a']])).toThrow(/JSON object/);
  });
});

describe('upsertManagedBlock', () => {
  it('replaces an existing block and appends a new one after a blank line', () => {
    const appended = upsertManagedBlock('alias ll="ls -l"\n', 'export A=1');
    expect(appended).toBe(
      `alias ll="ls -l"\n\n${MANAGED_BLOCK_START}\nexport A=1\n${MANAGED_BLOCK_END}\n`
    );
    expect(upsertManagedBlock(appended, 'export A=2')).toBe(
      `alias ll="ls -l"\n\n${MANAGED_BLOCK_START}\nexport A=2\n${MANAGED_BLOCK_END}\n`
    );
  });
});

describe('removeMarkedEnvBlocks', () => {
  const vars = new Set(['TOKEN']);

  it('takes out only the replaced exports, and the block once it has none', () => {
    const current =
      "\n# mine\n\n# >>> old >>>\nexport TOKEN='x'\nexport OTHER='1'\n# <<< old <<<\n\n# >>> gone >>>\nexport TOKEN='y'\n# <<< gone <<<\n";
    expect(removeMarkedEnvBlocks(current, ['old', 'gone'], vars)).toBe(
      "\n# mine\n\n# >>> old >>>\nexport OTHER='1'\n# <<< old <<<\n"
    );
  });

  it('matches markers only on their own lines, in CRLF files too', () => {
    const quoted = "echo '# >>> old >>>'\nexport TOKEN='x'\n";
    expect(removeMarkedEnvBlocks(quoted, ['old'], vars)).toBe(quoted);
    expect(
      removeMarkedEnvBlocks(
        "a\r\n# >>> old >>>\r\nexport TOKEN='x'\r\n# <<< old <<<\r\nb\r\n",
        ['old'],
        vars
      )
    ).toBe('a\r\nb\r\n');
    expect(
      markedEnvBlocks('# >>> old >>>\r\nset -gx TOKEN x\r\n# <<< old <<<\r\n', [
        'old',
      ])
    ).toEqual([{ name: 'old', exports: ['TOKEN'] }]);
  });
});

describe.runIf(process.platform === 'win32')('Windows config writes', () => {
  const icacls = async (path: string) => {
    const { execFileSync } = await import('node:child_process');
    return execFileSync('icacls', [path], { encoding: 'utf8' });
  };
  const grant = async (path: string, who: string) => {
    const { execFileSync } = await import('node:child_process');
    execFileSync('icacls', [path, '/grant', who]);
  };

  it('a new owner-only file holds no entry of its folder, and one for this user alone', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agent-setup-dacl-'));
    try {
      const path = join(dir, 'auth.json');
      await writeConfigFile(path, '{"token":"secret"}', 0o600);
      expect(await readFile(path, 'utf8')).toBe('{"token":"secret"}');
      // No entry inherited from the folder, none for a broad group, and full control for this user. (icacls also
      // lists a mandatory label, and an elevated runner can add entries of its own: not a count, then.)
      const listed = await icacls(path);
      expect(listed, listed).not.toContain('(I)');
      expect(listed, listed).not.toMatch(
        /Everyone|BUILTIN\\Users|Authenticated Users/i
      );
      const { username } = (await import('node:os')).userInfo();
      expect(listed, listed).toMatch(
        new RegExp(`\\\\${username}:\\(F\\)`, 'i')
      );
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it("a replacement keeps the file's own DACL, unless it's made owner-only", async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agent-setup-dacl-'));
    try {
      const path = join(dir, 'config.json');
      await writeFile(path, '{}');
      // Everyone (S-1-1-0) may read it: an explicit entry of the file's own, not its folder's.
      await grant(path, '*S-1-1-0:(R)');
      await writeConfigFile(path, '{"a":1}');
      expect(await readFile(path, 'utf8')).toBe('{"a":1}');
      expect(await icacls(path)).toMatch(/Everyone:\(R\)/);
      await writeConfigFile(path, '{"token":"secret"}', 0o600);
      expect(await icacls(path)).not.toMatch(/Everyone/);
    } finally {
      await rm(dir, { recursive: true });
    }
  });
});
