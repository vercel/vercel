import { describe, expect, it } from 'vitest';
import path from 'path';
import stripAnsi from 'strip-ansi';
import {
  describePullPathFix,
  printUnsafeWritePathError,
  toEnvFileSymlinkError,
  warnEnvFileSymlink,
} from '../../../../src/util/env/env-file-symlink';
import {
  EnvFileSymlinkError,
  UnsafeWritePathError,
} from '../../../../src/util/errors-ts';
import humanizePath from '../../../../src/util/humanize-path';
import { client } from '../../../mocks/client';

const cwd = path.resolve('project');
const file = path.join(cwd, 'conf', '.env.local');

describe('toEnvFileSymlinkError', () => {
  it('reports a symbolic link at the env file', () => {
    const error = toEnvFileSymlinkError(
      new UnsafeWritePathError(file, file, 'symlink'),
      'conf/.env.local'
    );

    expect(error).toBeInstanceOf(EnvFileSymlinkError);
    expect((error as EnvFileSymlinkError).meta).toEqual({
      file: 'conf/.env.local',
      path: file,
      kind: 'file',
    });
    expect((error as EnvFileSymlinkError).message).toBe(
      "Can't write conf/.env.local. It's a symbolic link."
    );
  });

  it('reports a symbolic link at a directory with the path of the link', () => {
    const directory = path.join(cwd, 'conf');
    const error = toEnvFileSymlinkError(
      new UnsafeWritePathError(file, directory, 'symlink'),
      'conf/.env.local'
    );

    expect(error).toBeInstanceOf(EnvFileSymlinkError);
    expect((error as EnvFileSymlinkError).meta).toEqual({
      file: 'conf/.env.local',
      path: directory,
      kind: 'directory',
    });
    expect((error as EnvFileSymlinkError).message).toBe(
      "Can't write conf/.env.local. A directory in its path is a symbolic link."
    );
  });

  it('keeps each other error', () => {
    const notDirectory = new UnsafeWritePathError(
      file,
      path.join(cwd, 'conf'),
      'not_directory'
    );
    const notFile = new UnsafeWritePathError(file, file, 'not_regular_file');
    const other = new Error('ENOSPC');

    expect(toEnvFileSymlinkError(notDirectory, 'conf/.env.local')).toBe(
      notDirectory
    );
    expect(toEnvFileSymlinkError(notFile, 'conf/.env.local')).toBe(notFile);
    expect(toEnvFileSymlinkError(other, 'conf/.env.local')).toBe(other);
  });
});

describe('describePullPathFix', () => {
  const directory = path.join(cwd, 'conf');

  it.each([
    [
      'a symbolic link at the env file',
      new EnvFileSymlinkError('.env.local', file),
      'the symbolic link',
      'a regular file',
    ],
    [
      'a symbolic link at a directory of the env file path',
      new EnvFileSymlinkError('.env.local', directory, 'directory'),
      'the symbolic link',
      'a directory',
    ],
    [
      'a symbolic link at another file',
      new UnsafeWritePathError(file, file, 'symlink'),
      'the symbolic link',
      'a regular file',
    ],
    [
      'a destination that is not a regular file',
      new UnsafeWritePathError(file, file, 'not_regular_file'),
      'it',
      'a regular file',
    ],
    [
      'a parent that is not a directory',
      new UnsafeWritePathError(file, directory, 'not_directory'),
      'it',
      'a directory',
    ],
  ])('names the fix for %s', (_name, error, subject, replacement) => {
    expect(describePullPathFix(error)).toEqual({
      instruction: `Replace ${subject} with ${replacement}`,
      when: `After ${subject} is replaced with ${replacement}`,
    });
  });
});

describe('printUnsafeWritePathError', () => {
  it('prints the headline with the paths, then the recovery', () => {
    const error = new UnsafeWritePathError(file, file, 'not_regular_file');

    printUnsafeWritePathError(error, [
      {
        instruction: 'Replace it with a regular file, then run',
        command: 'vercel env pull',
      },
    ]);

    // The commands' tests check the full layout. Here the output has no
    // color, and the plain presentation changes the indent.
    const stderr = stripAnsi(client.stderr.getFullOutput());
    expect(stderr).toContain(
      `Can't write ${humanizePath(file)}. It's not a regular file.\n`
    );
    expect(stderr).toMatch(
      /\n\s*Replace it with a regular file, then run:\n\s+vercel env pull\n/
    );
    // The headline has the path. There is no `File` row.
    expect(stderr).not.toContain('File  ');
  });
});

describe('warnEnvFileSymlink', () => {
  it('prints one warning for a symbolic link at the env file', () => {
    client.setArgv('link');

    warnEnvFileSymlink(client, new EnvFileSymlinkError('.env.local', file));

    expect(stripAnsi(client.stderr.getFullOutput())).toBe(
      `! Can't write ${humanizePath(file)}. It's a symbolic link. Replace it with a regular file, then run \`vercel env pull\`.\n`
    );
  });

  it('names the directory for a symbolic link at a directory', () => {
    const directory = path.join(cwd, 'conf');
    client.setArgv('link');

    warnEnvFileSymlink(
      client,
      new EnvFileSymlinkError('conf/.env.local', directory, 'directory')
    );

    expect(stripAnsi(client.stderr.getFullOutput())).toBe(
      `! Can't write conf/.env.local. ${humanizePath(directory)} is a symbolic link. Replace it with a directory, then run \`vercel env pull\`.\n`
    );
  });
});
