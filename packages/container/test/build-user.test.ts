import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addBuildUser } from '../src/buildpacks/lifecycle/build-user';

const { lchownSyncMock } = vi.hoisted(() => ({
  // Changing ownership to the CNB uid requires root.
  lchownSyncMock: vi.fn(),
}));

vi.mock('node:fs', async importActual => ({
  ...(await importActual<typeof import('node:fs')>()),
  lchownSync: lchownSyncMock,
}));

const DEBIAN_GROUP = 'root:x:0:\nusers:x:100:\n';
const DEBIAN_PASSWD =
  'root:x:0:0:root:/root:/bin/bash\nnobody:x:65534:65534:nobody:/nonexistent:/usr/sbin/nologin\n';

let temporaryDirectory: string;
let rootfs: string;

function seedRootfs(group = DEBIAN_GROUP, passwd = DEBIAN_PASSWD): void {
  mkdirSync(join(rootfs, 'etc'), { recursive: true });
  mkdirSync(join(rootfs, 'home'));
  writeFileSync(join(rootfs, 'etc', 'group'), group);
  writeFileSync(join(rootfs, 'etc', 'passwd'), passwd);
}

const readRootfs = (path: string) => readFileSync(join(rootfs, path), 'utf8');

beforeEach(() => {
  lchownSyncMock.mockReset();
  temporaryDirectory = mkdtempSync(join(tmpdir(), 'vercel-build-user-'));
  rootfs = join(temporaryDirectory, 'rootfs');
  mkdirSync(rootfs);
});

afterEach(() => {
  rmSync(temporaryDirectory, { recursive: true, force: true });
});

describe('addBuildUser', () => {
  it('adds the cnb user and group and its writable directories', () => {
    seedRootfs();

    addBuildUser(rootfs);

    expect(readRootfs('etc/group')).toBe(`${DEBIAN_GROUP}cnb:x:1001:\n`);
    expect(readRootfs('etc/passwd')).toBe(
      `${DEBIAN_PASSWD}cnb:x:1001:1001::/home/cnb:/bin/sh\n`
    );
    expect(lchownSyncMock).toHaveBeenCalledTimes(4);
    expect(lchownSyncMock.mock.calls).toEqual(
      expect.arrayContaining(
        ['layers', 'platform', 'workspace', join('home', 'cnb')].map(path => [
          join(rootfs, path),
          1001,
          1001,
        ])
      )
    );
  });

  it('starts the entry on a new line when the file has no trailing newline', () => {
    seedRootfs('root:x:0:', 'root:x:0:0:root:/root:/bin/bash');

    addBuildUser(rootfs);

    expect(readRootfs('etc/group')).toBe('root:x:0:\ncnb:x:1001:\n');
    expect(readRootfs('etc/passwd')).toBe(
      'root:x:0:0:root:/root:/bin/bash\ncnb:x:1001:1001::/home/cnb:/bin/sh\n'
    );
  });

  it('keeps an existing account with the same name and IDs', () => {
    const group = `${DEBIAN_GROUP}cnb:x:1001:\n`;
    const passwd = `${DEBIAN_PASSWD}cnb:x:1001:1001:CNB:/home/cnb:/bin/bash\n`;
    seedRootfs(group, passwd);
    mkdirSync(join(rootfs, 'home', 'cnb'));

    addBuildUser(rootfs);

    expect(readRootfs('etc/group')).toBe(group);
    expect(readRootfs('etc/passwd')).toBe(passwd);
    expect(lchownSyncMock).toHaveBeenCalledTimes(4);
  });

  it.each([
    [
      'a group with the gid',
      `${DEBIAN_GROUP}builders:x:1001:\n`,
      DEBIAN_PASSWD,
      'Cannot add the cnb build group to the build image: /etc/group already has "builders:x:1001:".',
    ],
    [
      'a group with the name',
      `${DEBIAN_GROUP}cnb:x:1000:\n`,
      DEBIAN_PASSWD,
      'Cannot add the cnb build group to the build image: /etc/group already has "cnb:x:1000:".',
    ],
    [
      'a user with the uid',
      DEBIAN_GROUP,
      `${DEBIAN_PASSWD}builder:x:1001:100::/home/builder:/bin/sh\n`,
      'Cannot add the cnb build user to the build image: /etc/passwd already has "builder:x:1001:100::/home/builder:/bin/sh".',
    ],
    [
      'a user with the name in another group',
      DEBIAN_GROUP,
      `${DEBIAN_PASSWD}cnb:x:1001:100::/home/cnb:/bin/sh\n`,
      'Cannot add the cnb build user to the build image: /etc/passwd already has "cnb:x:1001:100::/home/cnb:/bin/sh".',
    ],
  ])('fails when the image already has %s', (_case, group, passwd, message) => {
    seedRootfs(group, passwd);

    expect(() => addBuildUser(rootfs)).toThrow(message);
    expect(lchownSyncMock).not.toHaveBeenCalled();
  });

  it('requires an absolute mount point', () => {
    expect(() => addBuildUser('')).toThrow(
      `Expected the build image's mount point, got "".`
    );
  });
});

describe.runIf(process.platform !== 'win32')(
  'addBuildUser with symlinks in the image',
  () => {
    let host: string;

    beforeEach(() => {
      host = join(temporaryDirectory, 'host');
      mkdirSync(host);
    });

    it('does not follow a symlinked account file', () => {
      seedRootfs();
      const hostGroup = join(host, 'group');
      writeFileSync(hostGroup, DEBIAN_GROUP);
      rmSync(join(rootfs, 'etc', 'group'));
      symlinkSync(hostGroup, join(rootfs, 'etc', 'group'));

      expect(() => addBuildUser(rootfs)).toThrow(/ELOOP/);
      expect(readFileSync(hostGroup, 'utf8')).toBe(DEBIAN_GROUP);
    });

    it('does not follow a symlinked directory', () => {
      seedRootfs();
      symlinkSync(host, join(rootfs, 'workspace'));

      expect(() => addBuildUser(rootfs)).toThrow(
        '/workspace in the build image is missing or not a directory.'
      );
      expect(lchownSyncMock).not.toHaveBeenCalledWith(
        join(rootfs, 'workspace'),
        1001,
        1001
      );
    });

    it('does not create directories through a symlinked parent', () => {
      seedRootfs();
      rmSync(join(rootfs, 'home'), { recursive: true });
      symlinkSync(host, join(rootfs, 'home'));

      expect(() => addBuildUser(rootfs)).toThrow(
        '/home/cnb in the build image is missing or not a directory.'
      );
      expect(existsSync(join(host, 'cnb'))).toBe(false);
    });
  }
);
