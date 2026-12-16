import { execFileSync } from 'node:child_process';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  linuxAclEntries,
  linuxGroupEntry,
  lsMarksAcl,
  minimalLinuxAcl,
  macAclEntries,
} from '../src/access-list';
import { writeConfigFile } from '../src/config-files';

const has = (program: string) => {
  try {
    execFileSync('sh', ['-c', `command -v ${program}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};
const sh = (program: string, args: string[]) =>
  execFileSync(program, args, { encoding: 'utf8' });

describe("an ls that can say there's no ACL", () => {
  it("is GNU coreutils' only: BusyBox's ls never marks one", () => {
    expect(
      lsMarksAcl(
        'ls (GNU coreutils) 9.4\nCopyright (C) 2023 Free Software Foundation, Inc.\n'
      )
    ).toBe(true);
    expect(
      lsMarksAcl(
        'BusyBox v1.36.1 (2024-06-10 07:11:47 UTC) multi-call binary.\n'
      )
    ).toBe(false);
    expect(lsMarksAcl('')).toBe(false);
  });
});

describe('the minimal ACL a mode says', () => {
  it('is the owner, group and other bits, for setfacl --set in one update', () => {
    expect(minimalLinuxAcl(0o600)).toBe('u::rw-,g::---,o::---');
    expect(minimalLinuxAcl(0o400)).toBe('u::r--,g::---,o::---');
    expect(minimalLinuxAcl(0o751)).toBe('u::rwx,g::r-x,o::--x');
  });
});

describe('ACL entries read for a replacement', () => {
  it('takes macOS entries without their index, and keeps inherited ones as the file’s own', () => {
    const listing = [
      '-rw-r-----  1 me  staff  17 Dec  1 20:56 /x/config.toml',
      ' 0: user:daemon deny write',
      ' 1: group:staff allow read',
      ' 2: user:Jane Doe allow read,write',
      ' 3: user:nobody inherited allow read',
      '',
    ].join('\n');
    expect(macAclEntries(listing)).toEqual([
      'user:daemon deny write',
      'group:staff allow read',
      'user:Jane Doe allow read,write',
      'user:nobody allow read',
    ]);
    expect(
      macAclEntries('-rw-r-----  1 me  staff  17 Dec  1 20:56 /x/config.toml\n')
    ).toEqual([]);
  });

  it('takes Linux named entries and the mask, never the base entries or comments', () => {
    const listing = [
      '# file: /x/config.toml',
      'user::rw-',
      'user:alice:r--\t#effective:r--',
      'group::r--',
      'group:dev:r--',
      'mask::r--',
      'other::---',
      '',
    ].join('\n');
    expect(linuxAclEntries(listing)).toEqual([
      'user:alice:r--',
      'group:dev:r--',
      'mask::r--',
    ]);
    expect(linuxAclEntries('user::rw-\ngroup::r--\nother::---\n')).toEqual([]);
    // The owning group's own entry, kept apart from the mask where there are named entries.
    expect(linuxGroupEntry(listing)).toBe('group::r--');
    expect(
      linuxGroupEntry('user::rw-\ngroup::---\t#effective:---\nmask::r--\n')
    ).toBe('group::---');
  });
});

describe('a replaced config keeps its own ACL, not its directory’s', () => {
  it.runIf(process.platform === 'darwin')(
    'macOS: an inheritable entry on the folder is not given to the replacement',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'agent-setup-acl-'));
      const conf = join(dir, 'conf');
      await mkdir(conf);
      try {
        const path = join(conf, 'config.toml');
        await writeFile(path, 'token = "a"\n');
        await chmod(path, 0o640);
        // Added after the file was made, so the file doesn't have it.
        sh('/bin/chmod', ['+a', 'user:nobody allow read,file_inherit', conf]);
        await writeConfigFile(path, 'token = "b"\n');
        expect(await readFile(path, 'utf8')).toBe('token = "b"\n');
        expect(macAclEntries(sh('/bin/ls', ['-led', path]))).toEqual([]);

        // A file with entries of its own keeps exactly those.
        sh('/bin/chmod', ['+a', 'group:staff allow read', path]);
        sh('/bin/chmod', ['+a', 'user:daemon deny write', path]);
        const own = macAclEntries(sh('/bin/ls', ['-led', path]));
        await writeConfigFile(path, 'token = "c"\n');
        expect(macAclEntries(sh('/bin/ls', ['-led', path]))).toEqual(own);

        // Made owner-only for the credentials now in it: no grant of the old file's is kept.
        await writeConfigFile(path, 'token = "secret"\n', 0o600);
        expect(macAclEntries(sh('/bin/ls', ['-led', path]))).toEqual([]);

        // A new owner-only file takes none of the folder's either; a new file of another mode keeps them.
        const fresh = join(conf, 'fresh.json');
        await writeConfigFile(fresh, '{"token":"secret"}\n', 0o600);
        expect(macAclEntries(sh('/bin/ls', ['-led', fresh]))).toEqual([]);
        const shared = join(conf, 'shared.json');
        await writeConfigFile(shared, '{}\n', 0o644);
        expect(macAclEntries(sh('/bin/ls', ['-led', shared]))).toEqual([
          'user:nobody allow read',
        ]);
      } finally {
        sh('/bin/chmod', ['-RN', dir]);
        await rm(dir, { recursive: true, force: true });
      }
    }
  );

  it.runIf(process.platform === 'linux' && has('setfacl') && has('getfacl'))(
    'Linux: a default ACL on the folder is not given to the replacement',
    async ctx => {
      const dir = await mkdtemp(join(tmpdir(), 'agent-setup-acl-'));
      try {
        const path = join(dir, 'config.toml');
        await writeFile(path, 'token = "a"\n');
        await chmod(path, 0o640);
        try {
          sh('setfacl', ['-d', '-m', 'u:nobody:r', dir]);
        } catch {
          return ctx.skip(); // A filesystem without ACLs.
        }
        await writeConfigFile(path, 'token = "b"\n');
        const read = () =>
          sh('getfacl', ['--omit-header', '--absolute-names', path]);
        expect(read()).not.toContain('user:nobody');

        // A named entry of the file's own is kept, with the mask the mode gives it, and the owning group's
        // own entry, which the mask doesn't say.
        sh('setfacl', ['-m', 'u:nobody:r,g::-', path]);
        await writeConfigFile(path, 'token = "c"\n');
        expect(linuxAclEntries(read())).toEqual([
          'user:nobody:r--',
          'mask::r--',
        ]);
        expect(linuxGroupEntry(read())).toBe('group::---');

        // Made owner-only for the credentials now in it: no grant of the old file's is kept.
        await writeConfigFile(path, 'token = "secret"\n', 0o600);
        expect(linuxAclEntries(read())).toEqual([]);

        // A new owner-only file under a default ACL whose group entry can read: clearing the ACL takes its mask,
        // and the group stays at none, as the mode says.
        sh('setfacl', ['-d', '-m', 'g::r', dir]);
        const fresh = join(dir, 'fresh.json');
        await writeConfigFile(fresh, '{"token":"secret"}\n', 0o600);
        const freshAcl = sh('getfacl', [
          '--omit-header',
          '--absolute-names',
          fresh,
        ]);
        expect(linuxAclEntries(freshAcl)).toEqual([]);
        expect(linuxGroupEntry(freshAcl)).toBe('group::---');
        expect((await stat(fresh)).mode & 0o777).toBe(0o600);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
  );
});
