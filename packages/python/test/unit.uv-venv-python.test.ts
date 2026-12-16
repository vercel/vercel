import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs-extra';
import path from 'path';
import { tmpdir } from 'os';
import { UvRunner } from '../src/uv';
import { getVenvPythonBin } from '../src/utils';

const isWin = process.platform === 'win32';

function makeRecordingUv(
  dir: string,
  outputPath: string,
  syncPythonVersion?: string
): string {
  const scriptPath = path.join(dir, 'record-uv.js');
  fs.writeFileSync(
    scriptPath,
    `const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
const syncPythonVersion = ${JSON.stringify(syncPythonVersion ?? null)};
fs.writeFileSync(${JSON.stringify(outputPath)}, JSON.stringify({ args, downloads: process.env.UV_PYTHON_DOWNLOADS }));
if (args[0] === 'sync' && syncPythonVersion) {
  fs.writeFileSync(path.join(process.env.VIRTUAL_ENV, 'pyvenv.cfg'), 'version_info = ' + syncPythonVersion + '\\n');
}
`,
    'utf8'
  );

  const uvBin = path.join(dir, `uv${isWin ? '.cmd' : ''}`);
  if (isWin) {
    fs.writeFileSync(
      uvBin,
      `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`,
      'utf8'
    );
  } else {
    fs.writeFileSync(
      uvBin,
      `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`,
      'utf8'
    );
    fs.chmodSync(uvBin, 0o755);
  }
  return uvBin;
}

describe('UvRunner Python downloads', () => {
  let dir: string;
  let outputPath: string;
  let venvPath: string;
  let runner: UvRunner;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(tmpdir(), 'vc-test-uv-venv-python-'));
    outputPath = path.join(dir, 'uv-call.json');
    venvPath = path.join(dir, '.venv');
    runner = new UvRunner(makeRecordingUv(dir, outputPath));
    vi.stubEnv('VERCEL_BUILD_IMAGE', '1');
    vi.stubEnv('UV_PYTHON_DOWNLOADS', 'never');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.removeSync(dir);
  });

  const projectCommands: [string, () => Promise<unknown>][] = [
    ['sync', () => runner.sync({ venvPath, projectDir: dir })],
    [
      'add',
      () =>
        runner.addDependencies({
          venvPath,
          projectDir: dir,
          dependencies: ['six'],
        }),
    ],
    [
      'add -r',
      () =>
        runner.addFromFile({
          venvPath,
          projectDir: dir,
          requirementsPath: 'requirements.txt',
        }),
    ],
    [
      'run',
      () => runner.run({ venvPath, projectDir: dir, args: ['python', '-V'] }),
    ],
  ];

  it.each(projectCommands)('uv %s can download Python', async (_, invoke) => {
    await invoke();
    const { args, downloads } = fs.readJsonSync(outputPath);
    expect(downloads).toBe('automatic');
    expect(args).not.toContain('--python');
  });

  it('still pins uv lock to the venv interpreter', async () => {
    await runner.lock({ venvPath, projectDir: dir });
    expect(fs.readJsonSync(outputPath)).toEqual({
      args: ['lock', '--python', getVenvPythonBin(venvPath)],
      downloads: 'automatic',
    });
  });

  describe('automatic Python download warning', () => {
    const installedVersion = '3.12.16';
    const requestedVersion = '3.12.1';

    function writeInstalledVersion() {
      fs.writeFileSync(
        path.join(venvPath, 'pyvenv.cfg'),
        `version = ${installedVersion}\n`
      );
    }

    beforeEach(() => {
      fs.mkdirSync(venvPath);
      writeInstalledVersion();
      vi.spyOn(console, 'warn').mockImplementation(() => {});
    });

    it('warns once when a frozen sync switches Python versions', async () => {
      runner = new UvRunner(makeRecordingUv(dir, outputPath, requestedVersion));
      const options = { venvPath, projectDir: dir, frozen: true };
      await runner.sync(options);

      const { args, downloads } = fs.readJsonSync(outputPath);
      expect(downloads).toBe('automatic');
      expect(args).toContain('--frozen');
      expect(args).not.toContain('--python');
      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          `uv switched from Python ${installedVersion} to ${requestedVersion}`
        )
      );
      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          'use preinstalled Python by default in a future release'
        )
      );

      writeInstalledVersion();
      await runner.sync(options);
      expect(console.warn).toHaveBeenCalledTimes(1);
    });

    it('does not warn when sync keeps the installed Python', async () => {
      runner = new UvRunner(makeRecordingUv(dir, outputPath, installedVersion));
      await runner.sync({ venvPath, projectDir: dir, frozen: true });

      expect(console.warn).not.toHaveBeenCalled();
    });
  });
});
