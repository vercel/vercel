import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { delimiter, join } from 'path';
import { findTrustedExecutable } from '../../../src/util/trusted-executable';

const anyFile = async () => true;

describe('findTrustedExecutable', () => {
  it('returns the absolute path from the first PATH directory that has the program', async () => {
    const found = new Set(['/usr/local/bin/yarn', '/usr/bin/yarn']);
    await expect(
      findTrustedExecutable(
        'yarn',
        { PATH: '/opt/bin:/usr/local/bin:/usr/bin' },
        'linux',
        async file => found.has(file)
      )
    ).resolves.toBe('/usr/local/bin/yarn');
  });

  it.each([
    '.',
    '',
    'bin',
    'node_modules/.bin',
    '../tools',
  ])('skips the PATH entry %j, which resolves against the working directory', async entry => {
    await expect(
      findTrustedExecutable('yarn', { PATH: entry }, 'linux', anyFile)
    ).resolves.toBeNull();
    await expect(
      findTrustedExecutable(
        'yarn',
        { PATH: `${entry}:/usr/bin` },
        'linux',
        anyFile
      )
    ).resolves.toBe('/usr/bin/yarn');
  });

  it('returns null without PATH or without the program', async () => {
    await expect(
      findTrustedExecutable('yarn', {}, 'linux', anyFile)
    ).resolves.toBeNull();
    await expect(
      findTrustedExecutable('yarn', { PATH: '/usr/bin' }, 'linux', async () => {
        return false;
      })
    ).resolves.toBeNull();
  });

  it('reads the PATH it is given, not the current one', async () => {
    const original = process.env.PATH;
    process.env.PATH = '/attacker';
    try {
      await expect(
        findTrustedExecutable('npm', { PATH: '/usr/bin' }, 'linux', anyFile)
      ).resolves.toBe('/usr/bin/npm');
    } finally {
      process.env.PATH = original;
    }
  });

  describe('on Windows', () => {
    it('tries each PATHEXT extension in each directory, like cmd.exe', async () => {
      const found = new Set([
        'C:\\Program Files\\nodejs\\npm.CMD',
        'C:\\Program Files\\nodejs\\npm.PS1',
        'D:\\tools\\npm.EXE',
      ]);
      await expect(
        findTrustedExecutable(
          'npm',
          {
            Path: 'C:\\Windows;C:\\Program Files\\nodejs;D:\\tools',
            PATHEXT: '.COM;.EXE;.BAT;.CMD;.PS1',
          },
          'win32',
          async file => found.has(file)
        )
      ).resolves.toBe('C:\\Program Files\\nodejs\\npm.CMD');
    });

    it('uses the default extensions without PATHEXT', async () => {
      await expect(
        findTrustedExecutable(
          'bun',
          { PATH: 'C:\\Users\\me\\.bun\\bin' },
          'win32',
          async file => file.endsWith('.EXE')
        )
      ).resolves.toBe('C:\\Users\\me\\.bun\\bin\\bun.EXE');
    });

    it.each([
      '.',
      '',
      'node_modules\\.bin',
      // Windows resolves these against the drive of the working directory.
      'C:tools',
      '\\tools',
      '/tools',
    ])('skips the PATH entry %j', async entry => {
      await expect(
        findTrustedExecutable(
          'yarn',
          { PATH: `${entry};C:\\yarn\\bin` },
          'win32',
          anyFile
        )
      ).resolves.toBe('C:\\yarn\\bin\\yarn.COM');
    });

    it('accepts a directory on a network share', async () => {
      await expect(
        findTrustedExecutable(
          'yarn',
          { PATH: '\\\\server\\tools', PATHEXT: '.CMD' },
          'win32',
          anyFile
        )
      ).resolves.toBe('\\\\server\\tools\\yarn.CMD');
    });
  });

  describe.skipIf(process.platform === 'win32')('on disk', () => {
    let directory: string;

    beforeEach(async () => {
      directory = await mkdtemp(join(tmpdir(), 'vc-path-'));
    });

    afterEach(async () => {
      await rm(directory, { recursive: true, force: true });
    });

    it('finds an executable file and skips a file that cannot run and a directory', async () => {
      const first = join(directory, 'first');
      const second = join(directory, 'second');
      await mkdir(join(first, 'yarn'), { recursive: true });
      await mkdir(second);
      await writeFile(join(first, 'npm'), '#!/bin/sh\n');
      await chmod(join(first, 'npm'), 0o644);
      for (const name of ['npm', 'yarn']) {
        await writeFile(join(second, name), '#!/bin/sh\n');
        await chmod(join(second, name), 0o755);
      }
      const env = { PATH: [first, second].join(delimiter) };

      await expect(findTrustedExecutable('npm', env)).resolves.toBe(
        join(second, 'npm')
      );
      await expect(findTrustedExecutable('yarn', env)).resolves.toBe(
        join(second, 'yarn')
      );
      await expect(findTrustedExecutable('pnpm', env)).resolves.toBeNull();
    });
  });
});
