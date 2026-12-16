import { execFileSync } from 'node:child_process';
import {
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

/** What the temporary file and its folder were each time its ACL was set. */
const seen: { size: number; folder: string; folderMode: number }[] = [];
vi.mock('../src/access-list', async original => {
  const actual = await original<typeof import('../src/access-list')>();
  return {
    ...actual,
    keepAccessList: async (
      ...args: Parameters<typeof actual.keepAccessList>
    ) => {
      const folder = dirname(args[1]);
      seen.push({
        size: (await stat(args[1])).size,
        folder,
        folderMode: (await stat(folder)).mode & 0o777,
      });
      // The staging folder's own ACL, while the file is in it: none on macOS, whatever its parent's.
      if (process.platform === 'darwin') {
        const listing = execFileSync('/bin/ls', ['-led', folder], {
          encoding: 'utf8',
        });
        expect(listing.trim().split('\n')).toHaveLength(1);
      }
      return actual.keepAccessList(...args);
    },
  };
});

const { writeConfigFile } = await import('../src/config-files');

describe.skipIf(process.platform === 'win32')('a config write', () => {
  it('makes a replacement or an owner-only file in a private folder, empty until its ACL is set, and leaves nothing behind', async () => {
    seen.length = 0;
    // Its real path: the writer resolves the folder (`/var` is `/private/var` on macOS).
    const dir = await realpath(
      await mkdtemp(join(tmpdir(), 'agent-setup-order-'))
    );
    try {
      // Anyone the folder's ACL lets read may not reach the file before it's in place (macOS: an inheritable grant).
      if (process.platform === 'darwin') {
        execFileSync('/bin/chmod', [
          '+a',
          'user:nobody allow read,list,search,file_inherit,directory_inherit',
          dir,
        ]);
      }
      const path = join(dir, 'auth.json');
      await writeConfigFile(path, '{"token":"secret"}', 0o600);
      await writeFile(join(dir, 'config.json'), '{}');
      await writeConfigFile(join(dir, 'config.json'), '{"a":1}');
      expect(seen).toHaveLength(2);
      for (const { size, folder, folderMode } of seen) {
        expect(size).toBe(0);
        expect(dirname(folder)).toBe(dir);
        expect(folderMode).toBe(0o700);
      }
      expect(await readFile(path, 'utf8')).toBe('{"token":"secret"}');
      expect(await readFile(join(dir, 'config.json'), 'utf8')).toBe('{"a":1}');
      expect((await readdir(dir)).sort()).toEqual(['auth.json', 'config.json']);
    } finally {
      if (process.platform === 'darwin') {
        execFileSync('/bin/chmod', ['-RN', dir]);
      }
      await rm(dir, { recursive: true });
    }
  });
});
