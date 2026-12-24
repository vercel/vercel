import { describe, expect, it, vi } from 'vitest';
import fs from 'fs-extra';
import { open } from 'node:fs/promises';
import path from 'path';
import { UnsafeWritePathError } from '../../../src/util/errors-ts';
import {
  getTempFileName,
  getWriteCheckRoot,
  inspectWritableFile,
  writeFileNoFollow,
} from '../../../src/util/fs';
import humanizePath from '../../../src/util/humanize-path';
import { setupTmpDir } from '../../helpers/setup-unit-fixture';

// `open` passes through, except in the test that makes the write fail.
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, open: vi.fn(actual.open) };
});

// Windows needs a privilege to create a symbolic link, and has no file modes.
const posixIt = it.skipIf(process.platform === 'win32');

async function inspectError(file: string, root: string) {
  const error = await inspectWritableFile(file, root).catch(
    (err: unknown) => err
  );
  expect(error).toBeInstanceOf(UnsafeWritePathError);
  return error as UnsafeWritePathError;
}

describe('getTempFileName', () => {
  it.each([
    ['.env.local', /^\.env\.[0-9a-f]{12}\.tmp\.local$/],
    [
      '.env.development.local',
      /^\.env\.development\.[0-9a-f]{12}\.tmp\.local$/,
    ],
    ['.env', /^\.env\.[0-9a-f]{12}\.tmp$/],
    ['project.json', /^project\.[0-9a-f]{12}\.tmp\.json$/],
  ])('keeps the extension of %s', (name, expected) => {
    expect(getTempFileName(name)).toMatch(expected);
  });
});

describe('getWriteCheckRoot', () => {
  const posix = path.posix;

  it('is the working directory for a write to that directory', () => {
    expect(getWriteCheckRoot('/work/app', '/work/app', undefined, posix)).toBe(
      '/work/app'
    );
  });

  it('is the working directory for a directory argument below it', () => {
    expect(getWriteCheckRoot('/work', 'apps/web', undefined, posix)).toBe(
      '/work'
    );
    expect(getWriteCheckRoot('/work', '/work/apps/web', undefined, posix)).toBe(
      '/work'
    );
  });

  it('is the directory itself when it is not below the working directory', () => {
    expect(getWriteCheckRoot('/work/app', '/other/app', undefined, posix)).toBe(
      '/other/app'
    );
    expect(getWriteCheckRoot('/work/app', '/work', undefined, posix)).toBe(
      '/work'
    );
  });

  it('is the repository root when it is above the working directory', () => {
    expect(
      getWriteCheckRoot('/repo/apps/web', '/repo/apps/web', '/repo', posix)
    ).toBe('/repo');
  });

  it('is the working directory for a repository root at or below it', () => {
    expect(getWriteCheckRoot('/repo', '/repo/apps/web', '/repo', posix)).toBe(
      '/repo'
    );
    // A repository root that the CLI found through a directory argument.
    expect(
      getWriteCheckRoot('/work', '/work/apps/web', '/work/apps', posix)
    ).toBe('/work');
  });

  it('keeps another Windows drive as its own root', () => {
    expect(
      getWriteCheckRoot('C:\\work', 'D:\\app', undefined, path.win32)
    ).toBe('D:\\app');
    expect(
      getWriteCheckRoot('C:\\work', 'apps\\web', undefined, path.win32)
    ).toBe('C:\\work');
  });
});

describe('inspectWritableFile', () => {
  it('returns nothing for a file that does not exist', async () => {
    const root = setupTmpDir();

    await expect(
      inspectWritableFile(path.join(root, 'a', 'b', '.env.local'), root)
    ).resolves.toBeUndefined();
  });

  posixIt('returns the permissions of an existing file', async () => {
    const root = setupTmpDir();
    const file = path.join(root, '.env.local');
    fs.writeFileSync(file, '');
    fs.chmodSync(file, 0o640);

    await expect(inspectWritableFile(file, root)).resolves.toBe(0o640);
  });

  posixIt('refuses a symbolic link at the destination', async () => {
    const root = setupTmpDir();
    const file = path.join(root, '.env.local');
    fs.writeFileSync(path.join(root, 'target'), '');
    fs.symlinkSync(path.join(root, 'target'), file);

    const error = await inspectError(file, root);

    expect(error.code).toBe('UNSAFE_WRITE_PATH');
    expect(error.meta).toEqual({
      destination: file,
      path: file,
      problem: 'symlink',
    });
    expect(error.message).toBe(
      `Can't write ${humanizePath(file)}. It's a symbolic link.`
    );
  });

  posixIt('refuses a symbolic link that has no target', async () => {
    const root = setupTmpDir();
    const file = path.join(root, '.env.local');
    fs.symlinkSync(path.join(root, 'missing'), file);

    const error = await inspectError(file, root);

    expect(error.meta.problem).toBe('symlink');
  });

  posixIt('refuses a symbolic link at a parent directory', async () => {
    const root = setupTmpDir();
    const outside = setupTmpDir();
    const directory = path.join(root, '.vercel');
    const file = path.join(directory, 'project.json');
    fs.symlinkSync(outside, directory);

    const error = await inspectError(file, root);

    expect(error.meta).toEqual({
      destination: file,
      path: directory,
      problem: 'symlink',
    });
    expect(error.message).toBe(
      `Can't write ${humanizePath(file)}. ${humanizePath(directory)} is a symbolic link.`
    );
  });

  posixIt('does not inspect the root or the directories above it', async () => {
    const real = setupTmpDir();
    const links = setupTmpDir();
    const root = path.join(links, 'project');
    fs.symlinkSync(real, root);

    await expect(
      inspectWritableFile(path.join(root, '.env.local'), root)
    ).resolves.toBeUndefined();
    // The same destination with the directory above as the root.
    const error = await inspectError(path.join(root, '.env.local'), links);
    expect(error.meta.path).toBe(root);
  });

  it('refuses a parent that is not a directory', async () => {
    const root = setupTmpDir();
    const parent = path.join(root, 'conf');
    fs.writeFileSync(parent, '');

    const error = await inspectError(path.join(parent, '.env.local'), root);

    expect(error.meta).toMatchObject({
      path: parent,
      problem: 'not_directory',
    });
    expect(error.message).toContain(
      `${humanizePath(parent)} is not a directory.`
    );
  });

  it('refuses a destination that is not a regular file', async () => {
    const root = setupTmpDir();
    const file = path.join(root, '.env.local');
    fs.mkdirSync(file);

    const error = await inspectError(file, root);

    expect(error.meta).toMatchObject({
      path: file,
      problem: 'not_regular_file',
    });
    expect(error.message).toBe(
      `Can't write ${humanizePath(file)}. It's not a regular file.`
    );
  });
});

describe('writeFileNoFollow', () => {
  posixIt('creates a file with the default permissions', async () => {
    const root = setupTmpDir();
    const file = path.join(root, '.vercel', '.env.development.local');

    await writeFileNoFollow(file, 'A="1"\n', root);

    expect(fs.readFileSync(file, 'utf8')).toBe('A="1"\n');
    expect(fs.statSync(file).mode & 0o777).toBe(0o666 & ~process.umask());
    expect(fs.readdirSync(path.dirname(file))).toEqual([
      '.env.development.local',
    ]);
  });

  posixIt('replaces a file and keeps its permissions', async () => {
    const root = setupTmpDir();
    const file = path.join(root, 'project.json');
    fs.writeFileSync(file, 'OLD\n');
    // Not the permissions of the temporary file (0600), and not the default.
    fs.chmodSync(file, 0o640);

    await writeFileNoFollow(file, 'NEW\n', root);

    expect(fs.readFileSync(file, 'utf8')).toBe('NEW\n');
    expect(fs.statSync(file).mode & 0o777).toBe(0o640);
    expect(fs.readdirSync(root)).toEqual(['project.json']);
  });

  posixIt(
    'gives the file the permissions that the caller asks for',
    async () => {
      const root = setupTmpDir();
      const created = path.join(root, '.env.local');
      const replaced = path.join(root, '.env.production.local');
      fs.writeFileSync(replaced, 'OLD\n');
      fs.chmodSync(replaced, 0o644);

      await writeFileNoFollow(created, 'NEW\n', root, { mode: 0o600 });
      await writeFileNoFollow(replaced, 'NEW\n', root, { mode: 0o600 });

      expect(fs.statSync(created).mode & 0o777).toBe(0o600);
      expect(fs.statSync(replaced).mode & 0o777).toBe(0o600);
      expect(fs.readFileSync(replaced, 'utf8')).toBe('NEW\n');
    }
  );

  posixIt('does not write through a symbolic link', async () => {
    const root = setupTmpDir();
    const target = path.join(root, 'target');
    fs.writeFileSync(target, 'ORIGINAL\n');
    fs.symlinkSync(target, path.join(root, '.env.local'));

    await expect(
      writeFileNoFollow(path.join(root, '.env.local'), 'NEW\n', root)
    ).rejects.toBeInstanceOf(UnsafeWritePathError);

    expect(fs.readFileSync(target, 'utf8')).toBe('ORIGINAL\n');
    expect(fs.readdirSync(root).sort()).toEqual(['.env.local', 'target']);
  });

  it('removes the temporary file when the write fails', async () => {
    const root = setupTmpDir();
    const file = path.join(root, '.env.local');
    const actual =
      await vi.importActual<typeof import('node:fs/promises')>(
        'node:fs/promises'
      );
    let tempPath: string | undefined;
    vi.mocked(open).mockImplementation(async (name, flags, mode) => {
      const handle = await actual.open(name, flags, mode);
      tempPath = String(name);
      vi.spyOn(handle, 'sync').mockRejectedValueOnce(
        new Error('ENOSPC: no space left on device')
      );
      return handle;
    });

    try {
      await expect(writeFileNoFollow(file, 'A="1"\n', root)).rejects.toThrow(
        'ENOSPC'
      );
    } finally {
      vi.mocked(open).mockImplementation(actual.open);
    }

    expect(tempPath).toBeDefined();
    // The name keeps the extension, so `.env*.local` ignore rules match it.
    expect(path.basename(tempPath!)).toMatch(
      /^\.env\.[0-9a-f]{12}\.tmp\.local$/
    );
    expect(path.dirname(tempPath!)).toBe(root);
    expect(fs.readdirSync(root)).toEqual([]);
  });
});
