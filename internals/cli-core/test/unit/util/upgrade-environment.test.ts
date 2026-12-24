import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chmod, mkdir, mkdtemp, realpath, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  type DirectoryReader,
  findPrivateDirectory,
  resolveTrustedUpgradeDirectory,
  withEnvironmentOverrides,
} from '../../../src/util/upgrade-environment';

const ME = 501;
const OTHER = 502;
const ROOT = 0;

type Entry = { uid: number; mode: number; file?: boolean };

/** A directory tree given as owner and mode for each path. */
function tree(
  entries: Record<string, Entry>,
  links: Record<string, string> = {}
): DirectoryReader {
  return {
    realpath: path => links[path] ?? path,
    stat: path => {
      const entry = entries[path];
      if (!entry) throw new Error(`ENOENT: ${path}`);
      return {
        uid: entry.uid,
        mode: entry.mode,
        isDirectory: () => !entry.file,
      };
    },
  };
}

const root = { '/': { uid: ROOT, mode: 0o755 } };
const home = {
  ...root,
  '/home': { uid: ROOT, mode: 0o755 },
  '/home/me': { uid: ME, mode: 0o750 },
};
const sharedTemp = { '/tmp': { uid: ROOT, mode: 0o1777 } };

describe('findPrivateDirectory', () => {
  it('accepts a directory the user owns below directories only root can write to', () => {
    expect(findPrivateDirectory(['/home/me'], ME, tree(home))).toBe('/home/me');
  });

  it('refuses the shared temporary directory and takes the next candidate', () => {
    expect(
      findPrivateDirectory(
        ['/tmp', '/home/me'],
        ME,
        tree({ ...home, ...sharedTemp })
      )
    ).toBe('/home/me');
  });

  it('refuses a private folder inside the shared temporary directory', () => {
    // Package managers read /tmp/.yarnrc from a folder inside /tmp too.
    expect(
      findPrivateDirectory(
        ['/tmp/vercel-x1'],
        ME,
        tree({
          ...root,
          ...sharedTemp,
          '/tmp/vercel-x1': { uid: ME, mode: 0o700 },
        })
      )
    ).toBeUndefined();
  });

  it.each([
    ['is writable by its group', { '/home/me': { uid: ME, mode: 0o770 } }],
    ['is writable by everyone', { '/home/me': { uid: ME, mode: 0o757 } }],
    ['belongs to another user', { '/home/me': { uid: OTHER, mode: 0o755 } }],
    ['belongs to root', { '/home/me': { uid: ROOT, mode: 0o755 } }],
    ['is a file', { '/home/me': { uid: ME, mode: 0o600, file: true } }],
    [
      'is below a directory of another user',
      { '/home': { uid: OTHER, mode: 0o755 } },
    ],
    [
      'is below a directory its group can write to',
      { '/home': { uid: ROOT, mode: 0o775 } },
    ],
    [
      'is below a root everyone can write to',
      { '/': { uid: ROOT, mode: 0o777 } },
    ],
  ])('refuses a directory that %s', (_reason, change) => {
    expect(
      findPrivateDirectory(['/home/me'], ME, tree({ ...home, ...change }))
    ).toBeUndefined();
  });

  it('checks the real path of a directory behind a symbolic link', () => {
    const reader = tree(
      {
        ...home,
        '/private': { uid: ROOT, mode: 0o755 },
        '/private/tmp': { uid: ROOT, mode: 0o1777 },
        '/data': { uid: ROOT, mode: 0o755 },
        '/data/me': { uid: ME, mode: 0o700 },
      },
      { '/tmp': '/private/tmp', '/home/me/data': '/data/me' }
    );
    expect(findPrivateDirectory(['/tmp'], ME, reader)).toBeUndefined();
    expect(findPrivateDirectory(['/home/me/data'], ME, reader)).toBe(
      '/data/me'
    );
  });

  it('skips a directory that cannot be read', () => {
    expect(findPrivateDirectory(['/missing', '/home/me'], ME, tree(home))).toBe(
      '/home/me'
    );
    expect(findPrivateDirectory(['/missing'], ME, tree(home))).toBeUndefined();
    expect(findPrivateDirectory([], ME, tree(home))).toBeUndefined();
  });

  it("accepts root's own directory for root", () => {
    const reader = tree({
      ...root,
      ...sharedTemp,
      '/root': { uid: ROOT, mode: 0o700 },
    });
    expect(findPrivateDirectory(['/tmp', '/root'], ROOT, reader)).toBe('/root');
  });

  describe.skipIf(process.platform === 'win32')('on disk', () => {
    let directory: string;

    beforeEach(async () => {
      directory = await realpath(await mkdtemp(join(tmpdir(), 'vc-private-')));
    });

    afterEach(async () => {
      await chmod(directory, 0o700);
      await rm(directory, { recursive: true, force: true });
    });

    it('refuses a private folder inside a directory that everyone can write to', async () => {
      const inside = join(directory, 'inside');
      await mkdir(inside, { mode: 0o700 });
      await chmod(directory, 0o1777);

      expect(
        findPrivateDirectory([inside, directory], process.getuid!())
      ).toBeUndefined();
    });
  });
});

describe('resolveTrustedUpgradeDirectory', () => {
  const linux = tree({
    ...home,
    ...sharedTemp,
    '/run': { uid: ROOT, mode: 0o755 },
    '/run/user': { uid: ROOT, mode: 0o755 },
    '/run/user/501': { uid: ME, mode: 0o700 },
    '/root': { uid: ROOT, mode: 0o700 },
    '/var': { uid: ROOT, mode: 0o755 },
    '/var/folders': { uid: ROOT, mode: 0o755 },
    '/var/folders/T': { uid: ME, mode: 0o700 },
  });

  it('keeps a temporary directory that is private, such as the one of macOS', () => {
    expect(
      resolveTrustedUpgradeDirectory(
        {
          temporary: '/var/folders/T',
          runtime: '/run/user/501',
          home: '/home/me',
        },
        ME,
        linux
      )
    ).toBe('/var/folders/T');
  });

  it('takes the runtime directory before the home directory when /tmp is shared', () => {
    expect(
      resolveTrustedUpgradeDirectory(
        { temporary: '/tmp', runtime: '/run/user/501', home: '/home/me' },
        ME,
        linux
      )
    ).toBe('/run/user/501');
    expect(
      resolveTrustedUpgradeDirectory(
        { temporary: '/tmp', home: '/home/me' },
        ME,
        linux
      )
    ).toBe('/home/me');
  });

  it("uses the account's home directory when HOME belongs to another user", () => {
    // `sudo` can keep the HOME of the user who ran it.
    const accountHome = vi.fn(() => '/root');
    expect(
      resolveTrustedUpgradeDirectory(
        { temporary: '/tmp', home: '/home/me', accountHome },
        ROOT,
        linux
      )
    ).toBe('/root');
    expect(accountHome).toHaveBeenCalledOnce();
  });

  it('does not look up the account when an earlier directory is private', () => {
    const accountHome = vi.fn(() => '/root');
    expect(
      resolveTrustedUpgradeDirectory(
        { temporary: '/tmp', home: '/home/me', accountHome },
        ME,
        linux
      )
    ).toBe('/home/me');
    expect(accountHome).not.toHaveBeenCalled();
  });

  it.each([
    'home/me',
    './me',
    '',
  ])('ignores the relative directory %j, which resolves against the project', relative => {
    const reader = tree({ ...home, [relative]: { uid: ME, mode: 0o700 } });
    expect(
      resolveTrustedUpgradeDirectory(
        { temporary: relative, runtime: relative, home: relative },
        ME,
        reader
      )
    ).toBeUndefined();
  });

  it('returns nothing when no directory is private', () => {
    expect(
      resolveTrustedUpgradeDirectory(
        { temporary: '/tmp', home: '/tmp', accountHome: () => undefined },
        ME,
        linux
      )
    ).toBeUndefined();
    expect(resolveTrustedUpgradeDirectory({}, ME, linux)).toBeUndefined();
  });

  describe('on Windows, which has no owner to check', () => {
    const profile = 'C:\\Users\\me';
    const windows = (links: Record<string, string> = {}) => tree({}, links);

    it('keeps a temporary directory inside the profile directory', () => {
      const temporary = `${profile}\\AppData\\Local\\Temp`;
      expect(
        resolveTrustedUpgradeDirectory(
          { temporary, home: profile },
          undefined,
          windows()
        )
      ).toBe(temporary);
    });

    it('compares the long form of a short name', () => {
      const temporary = 'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp';
      const home = 'C:\\Users\\runneradmin';
      expect(
        resolveTrustedUpgradeDirectory(
          { temporary, home },
          undefined,
          windows({ [temporary]: `${home}\\AppData\\Local\\Temp` })
        )
      ).toBe(temporary);
    });

    it.each([
      'C:\\Windows\\Temp',
      'D:\\Temp',
      'C:\\Users\\meanwhile\\Temp',
      'Temp',
      profile,
    ])('uses the profile directory when the temporary directory is %j', temporary => {
      expect(
        resolveTrustedUpgradeDirectory(
          { temporary, home: profile },
          undefined,
          windows()
        )
      ).toBe(profile);
    });

    it('returns nothing without an absolute profile directory', () => {
      expect(
        resolveTrustedUpgradeDirectory(
          { temporary: 'C:\\Temp' },
          undefined,
          windows()
        )
      ).toBeUndefined();
      expect(
        resolveTrustedUpgradeDirectory(
          { temporary: 'C:\\Temp', home: 'me' },
          undefined,
          windows()
        )
      ).toBeUndefined();
    });
  });
});

describe('getTrustedUpgradeDirectory', () => {
  afterEach(() => {
    vi.doUnmock('node:os');
    vi.doUnmock('node:fs');
    vi.resetModules();
  });

  it('uses the directories of CLI startup, not ones set later', async () => {
    const directories = { temporary: '/startup/tmp', home: '/startup/home' };
    const owned = () => ({
      uid: process.getuid?.() ?? 0,
      mode: 0o700,
      isDirectory: () => true,
    });
    vi.resetModules();
    vi.doMock('node:os', () => ({
      tmpdir: () => directories.temporary,
      homedir: () => directories.home,
      userInfo: () => ({ homedir: directories.home }),
    }));
    vi.doMock('node:fs', () => ({
      realpathSync: { native: (path: string) => path },
      lstatSync: owned,
    }));
    const fresh = await import('../../../src/util/upgrade-environment');

    // Such as a dotenv file of the project that a command loads.
    directories.temporary = '/later/tmp';
    directories.home = '/later/home';

    const expected =
      process.platform === 'win32' ? '/startup/home' : '/startup/tmp';
    expect(fresh.getTrustedUpgradeDirectory()).toBe(expected);
    expect(fresh.getTrustedUpgradeDirectory()).toBe(expected);
  });
});

describe('withEnvironmentOverrides', () => {
  it('sets the overrides on a copy', () => {
    const env = Object.freeze({ PATH: '/usr/bin', HOME: '/home/me' });
    expect(withEnvironmentOverrides(env, { YARN_IGNORE_PATH: '1' })).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/me',
      YARN_IGNORE_PATH: '1',
    });
    expect(env).not.toHaveProperty('YARN_IGNORE_PATH');
  });

  it('removes a name that differs only in case', () => {
    expect(
      withEnvironmentOverrides(
        { yarn_ignore_path: '0', Yarn_Ignore_Path: 'false', PATH: '/usr/bin' },
        { YARN_IGNORE_PATH: '1' }
      )
    ).toEqual({ PATH: '/usr/bin', YARN_IGNORE_PATH: '1' });
  });
});
