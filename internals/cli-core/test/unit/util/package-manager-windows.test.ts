import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { execPackageManager } from '../../../src/util/package-manager-invocation';
import { findTrustedExecutable } from '../../../src/util/trusted-executable';

// These tests start cmd.exe for real, so they run on Windows only. npm, pnpm,
// and Yarn are `.cmd` launchers there.
describe.skipIf(process.platform !== 'win32')(
  'package managers through cmd.exe',
  () => {
    let directory: string;
    let launchers: string;

    beforeEach(async () => {
      // Like `C:\Program Files (x86)\Yarn\bin`.
      directory = await mkdtemp(join(tmpdir(), 'vc cmd (x86) '));
      launchers = join(directory, 'node js');
      await mkdir(launchers);
      await writeFile(
        join(launchers, 'tool.cmd'),
        '@echo off\r\necho ran:%~1:%~2\r\n'
      );
      // A launcher of the same name in the working directory, which cmd.exe
      // starts first when it gets a bare name.
      await writeFile(
        join(directory, 'tool.cmd'),
        '@echo off\r\necho decoy\r\n'
      );
    });

    afterEach(async () => {
      await rm(directory, { recursive: true, force: true });
    });

    it('runs the launcher that PATH names from a path with spaces and parentheses', async () => {
      const executable = await findTrustedExecutable('tool', {
        PATH: ['.', '', launchers].join(';'),
        PATHEXT: '.COM;.EXE;.BAT;.CMD',
      });
      expect(executable?.toLowerCase()).toBe(
        join(launchers, 'tool.cmd').toLowerCase()
      );

      const stdout = await execPackageManager(executable!, ['root', '-g'], {
        cwd: directory,
        env: process.env,
        timeout: 30_000,
      });
      expect(stdout.trim()).toBe('ran:root:-g');
    });
  }
);
