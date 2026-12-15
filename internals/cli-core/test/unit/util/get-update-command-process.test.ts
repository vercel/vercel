import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'fs/promises';
import { tmpdir } from 'os';
import { delimiter, join } from 'path';

const { mockDirectory } = vi.hoisted(() => ({ mockDirectory: vi.fn() }));

vi.mock('../../../src/util/native-install', () => ({
  isNativeBinaryInstall: () => false,
}));
vi.mock('../../../src/util/pkg-name', () => ({ packageName: 'vercel' }));
vi.mock('../../../src/util/upgrade-environment', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../src/util/upgrade-environment')
  >()),
  getTrustedUpgradeDirectory: () => mockDirectory(),
}));

import { getUpdateCommandInfo } from '../../../src/util/get-update-command';

// These tests start real processes. The package manager is a shell script
// that records how it was started.
describe.skipIf(process.platform === 'win32')(
  'package-manager probes as real processes',
  () => {
    const originalArgv = process.argv;
    let root: string;
    let bin: string;
    let work: string;
    let globalDir: string;
    let record: string;

    async function script(file: string, lines: string[]) {
      await writeFile(file, ['#!/bin/sh', ...lines, ''].join('\n'));
      await chmod(file, 0o755);
    }

    beforeEach(async () => {
      root = await realpath(await mkdtemp(join(tmpdir(), 'vc-probe-')));
      bin = join(root, 'bin');
      work = join(root, 'work');
      globalDir = join(root, 'yarn-global');
      record = join(root, 'record');
      const packageDir = join(globalDir, 'node_modules', 'vercel');
      await mkdir(bin);
      await mkdir(work);
      await mkdir(join(packageDir, 'dist'), { recursive: true });
      await writeFile(join(packageDir, 'dist', 'vc.js'), '');
      // Yarn wrote this install, so only Yarn is asked.
      await writeFile(join(globalDir, 'node_modules', '.yarn-integrity'), '');
      process.argv = [originalArgv[0], join(packageDir, 'dist', 'vc.js')];
      mockDirectory.mockReturnValue(work);
      // A program of the same name in the working directory. A bare name
      // with a relative PATH entry would start it.
      await script(join(work, 'yarn'), [`echo decoy > "${record}"`]);
    });

    afterEach(async () => {
      process.argv = originalArgv;
      await rm(root, { recursive: true, force: true });
    });

    it('starts the program on PATH by its absolute path, in the working directory, with the detection settings', async () => {
      await script(join(bin, 'yarn'), [
        `printf '%s\\n' "$0" "$(pwd -P)" "$*" "$YARN_IGNORE_PATH" "$COREPACK_ENABLE_PROJECT_SPEC" > "${record}"`,
        `printf '%s\\n' "${globalDir}"`,
      ]);

      await expect(
        getUpdateCommandInfo({
          ...process.env,
          PATH: ['.', '', bin].join(delimiter),
        })
      ).resolves.toMatchObject({ packageManager: 'yarn', global: true });

      expect((await readFile(record, 'utf8')).trim().split('\n')).toEqual([
        join(bin, 'yarn'),
        work,
        '--silent global dir',
        '1',
        '0',
      ]);
    });

    it('starts nothing when the program is only in the working directory', async () => {
      await expect(
        getUpdateCommandInfo({
          ...process.env,
          PATH: ['.', ''].join(delimiter),
        })
      ).rejects.toThrow('Could not detect a supported global');

      await expect(readFile(record, 'utf8')).rejects.toThrow('ENOENT');
    });
  }
);
