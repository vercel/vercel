import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'fs';
import { readFile } from 'fs/promises';
import { tmpdir } from 'os';
import { isAbsolute, join } from 'path';
import { describe, beforeEach, expect, it, vi, afterEach } from 'vitest';
import { client } from '../../../mocks/client';

const { spawnMock, execFileMock } = vi.hoisted(() => ({
  spawnMock: vi.fn(),
  execFileMock: vi.fn(),
}));

vi.mock('child_process', async importOriginal => ({
  ...(await importOriginal<typeof import('child_process')>()),
  spawn: spawnMock,
  execFile: execFileMock,
}));

// Keep the real temp-dir helpers; only the disk reads are mocked.
vi.mock('fs/promises', async importOriginal => ({
  ...(await importOriginal<typeof import('fs/promises')>()),
  readFile: vi.fn().mockRejectedValue(new Error('ENOENT')),
  access: vi.fn().mockRejectedValue(new Error('ENOENT')),
}));

// Mock framework detection to return nothing by default
vi.mock('@vercel/fs-detectors', () => ({
  detectFrameworks: vi.fn().mockResolvedValue([]),
  LocalFileSystemDetector: vi.fn(),
}));

import skills from '../../../../src/commands/skills';

const mockSkillsResponse = {
  skills: [
    {
      skillId: 'next-auth-skill',
      name: 'NextAuth.js Skill',
      installs: 500,
      source: 'github.com/example/next-auth-skill',
    },
    {
      skillId: 'prisma-skill',
      name: 'Prisma Skill',
      installs: 300,
      source: 'github.com/example/prisma-skill',
    },
  ],
};

describe('skills', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let fetchSpy: any;
  // The CLI installs the installer below its global directory.
  let globalDir: string;
  const nodeVersion = Object.getOwnPropertyDescriptor(
    process.versions,
    'node'
  )!;

  // The installer release depends on the Node.js version. Each test sets it.
  function setNodeVersion(value: string) {
    Object.defineProperty(process.versions, 'node', {
      value,
      configurable: true,
    });
  }

  // A project with one notable dependency, and the installed `skills` package.
  function mockProjectFiles(skillsPackage: object) {
    vi.mocked(readFile).mockImplementation(async path =>
      String(path).endsWith(join('node_modules', 'skills', 'package.json'))
        ? JSON.stringify(skillsPackage)
        : JSON.stringify({ dependencies: { zod: '4.0.0' } })
    );
  }

  function mockSpawnExitCodes(exitCode: (args: string[]) => number) {
    spawnMock.mockImplementation((_cmd: string, args: string[]) => {
      const child = new EventEmitter() as unknown as ChildProcess;
      process.nextTick(() => child.emit('close', exitCode(args)));
      return child;
    });
  }

  beforeEach(() => {
    client.reset();
    spawnMock.mockReset();
    execFileMock.mockReset();
    setNodeVersion('24.0.0');
    globalDir = mkdtempSync(join(tmpdir(), 'skills-test-'));
    vi.spyOn(client, 'getGlobalPathConfig').mockReturnValue(globalDir);
    vi.mocked(readFile).mockReset();
    vi.mocked(readFile).mockRejectedValue(new Error('ENOENT'));
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(mockSkillsResponse), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    vi.mocked(client.getGlobalPathConfig).mockRestore();
    rmSync(globalDir, { recursive: true, force: true });
    vi.unstubAllEnvs();
    Object.defineProperty(process.versions, 'node', nodeVersion);
  });

  it('--help returns exit code 2', async () => {
    client.setArgv('skills', '--help');

    const exitCode = await skills(client);

    expect(exitCode).toBe(0);
    expect(client.stderr.getFullOutput()).toContain('--json');
    expect(client.stderr.getFullOutput()).not.toContain('--format');
  });

  it('direct search with a query displays results', async () => {
    client.setArgv('skills', 'nextjs');

    const exitCodePromise = skills(client);

    await expect(client.stderr).toOutput('next-auth-skill');
    expect(await exitCodePromise).toBe(0);
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('skills.sh/api/search?q=nextjs'),
      expect.anything()
    );
  });

  it('auto-detect with no framework or deps shows "Could not detect" message', async () => {
    client.setArgv('skills');

    const exitCodePromise = skills(client);

    await expect(client.stderr).toOutput(
      'Could not detect a framework or notable dependencies'
    );
    expect(await exitCodePromise).toBe(0);
  });

  it('runs the pinned installer from a CLI-controlled prefix', async () => {
    vi.mocked(readFile).mockImplementation(async path =>
      String(path).endsWith(join('node_modules', 'skills', 'package.json'))
        ? JSON.stringify({ name: 'skills', bin: { skills: 'bin/cli.mjs' } })
        : JSON.stringify({ dependencies: { zod: '4.0.0' } })
    );
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          skills: [
            {
              skillId: 'skill-a',
              name: 'Skill A',
              installs: 500,
              source: 'github.com/example/skills',
            },
            {
              skillId: 'skill-b',
              name: 'Skill B',
              installs: 300,
              source: 'github.com/example/skills',
            },
          ],
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }
      )
    );
    spawnMock.mockImplementation(() => {
      const child = new EventEmitter() as unknown as ChildProcess;
      process.nextTick(() => child.emit('close', 0));
      return child;
    });
    client.setArgv('skills', '--yes');

    expect(await skills(client)).toBe(0);
    expect(spawnMock).toHaveBeenCalledTimes(2);

    const [npmCmd, npmArgs, npmOptions] = spawnMock.mock.calls[0]!;
    expect(npmCmd).toBe('npm');
    const prefix = npmOptions.cwd;
    expect(
      prefix.startsWith(join(globalDir, 'cache', 'skills-installer-'))
    ).toBe(true);
    expect(npmArgs).toEqual([
      'install',
      '--prefix',
      prefix,
      '--no-save',
      '--no-package-lock',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      'skills@1.9.0',
    ]);
    expect(npmOptions).toEqual({ cwd: prefix, stdio: 'pipe' });

    const [cmd, args, options] = spawnMock.mock.calls[1]!;
    expect(cmd).toBe(process.execPath);
    expect(args).toEqual([
      join(prefix, 'node_modules', 'skills', 'bin', 'cli.mjs'),
      'add',
      'github.com/example/skills',
      '--skill',
      'skill-a',
      '--skill',
      'skill-b',
      '-y',
    ]);
    expect(isAbsolute(args[0])).toBe(true);
    expect(options).toEqual({ cwd: client.cwd, stdio: 'pipe' });
    expect(existsSync(prefix)).toBe(false);
  });

  it('exits non-zero when the pinned installer cannot be installed', async () => {
    // The package files are in place, so only the exit code of npm stops the
    // CLI before it starts the installer.
    mockProjectFiles({ name: 'skills', bin: { skills: 'bin/cli.mjs' } });
    mockSpawnExitCodes(() => 1);
    client.setArgv('skills', '--yes');

    const exitCodePromise = skills(client);

    await expect(client.stderr).toOutput('Failed to install:');
    expect(await exitCodePromise).toBe(1);
    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(existsSync(spawnMock.mock.calls[0]![2].cwd)).toBe(false);
  });

  it('exits non-zero when the pinned installer has no entry point', async () => {
    mockProjectFiles({ name: 'skills' });
    mockSpawnExitCodes(() => 0);
    client.setArgv('skills', '--yes');

    const exitCodePromise = skills(client);

    await expect(client.stderr).toOutput(
      'Failed to install: next-auth-skill, prisma-skill'
    );
    expect(await exitCodePromise).toBe(1);
    // npm ran. The CLI started no installer.
    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(spawnMock.mock.calls[0]![0]).toBe('npm');
  });

  it('exits non-zero when the installer fails for one source', async () => {
    mockProjectFiles({ name: 'skills', bin: { skills: 'bin/cli.mjs' } });
    mockSpawnExitCodes(args =>
      args.includes('github.com/example/prisma-skill') ? 1 : 0
    );
    client.setArgv('skills', '--yes');

    expect(await skills(client)).toBe(1);

    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('Installed 1 skill: next-auth-skill');
    expect(stderr).toContain('Failed to install: prisma-skill');
    expect(spawnMock).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['24.0.0', 'skills@1.9.0'],
    ['22.20.0', 'skills@1.9.0'],
    ['25.0.0-nightly20261101', 'skills@1.9.0'],
    ['22.19.0', 'skills@1.5.18'],
    ['20.19.6', 'skills@1.5.18'],
    ['18.0.0', 'skills@1.5.18'],
  ])('on Node.js %s, installs %s', async (version, spec) => {
    setNodeVersion(version);
    mockProjectFiles({ name: 'skills', bin: { skills: 'bin/cli.mjs' } });
    mockSpawnExitCodes(() => 0);
    client.setArgv('skills', '--yes');

    expect(await skills(client)).toBe(0);

    const [npmCmd, npmArgs] = spawnMock.mock.calls[0]!;
    expect(npmCmd).toBe('npm');
    expect(npmArgs[npmArgs.length - 1]).toBe(spec);
    // The CLI runs this Node.js. It does not start a second one for the version.
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it('uses the version of the Node.js that starts the installer', async () => {
    // The standalone CLI starts the installer with Node.js from PATH.
    vi.stubEnv('VERCEL_NODE_EXEC_PATH', '/opt/node/bin/node');
    execFileMock.mockImplementation((_file, _args, _options, callback) =>
      callback(null, '20.19.6\n', '')
    );
    mockProjectFiles({ name: 'skills', bin: { skills: 'bin/cli.mjs' } });
    mockSpawnExitCodes(() => 0);
    client.setArgv('skills', '--yes');

    expect(await skills(client)).toBe(0);

    const [npmCmd, npmArgs] = spawnMock.mock.calls[0]!;
    expect(npmCmd).toBe('npm');
    expect(npmArgs[npmArgs.length - 1]).toBe('skills@1.5.18');
    expect(execFileMock).toHaveBeenCalledTimes(1);
    expect(execFileMock.mock.calls[0]!.slice(0, 3)).toEqual([
      '/opt/node/bin/node',
      ['-p', 'process.versions.node'],
      { cwd: client.cwd },
    ]);
    expect(spawnMock.mock.calls[1]![0]).toBe('/opt/node/bin/node');
  });

  it.each([
    ['no release runs on the Node.js version', '16.20.2'],
    ['the Node.js version is not a version', 'unknown'],
  ])('does not start npm when %s', async (_name, version) => {
    setNodeVersion(version);
    mockProjectFiles({ name: 'skills', bin: { skills: 'bin/cli.mjs' } });
    client.setArgv('skills', '--yes');

    const exitCodePromise = skills(client);

    await expect(client.stderr).toOutput(
      'Failed to install: next-auth-skill, prisma-skill'
    );
    expect(await exitCodePromise).toBe(1);
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('does not start npm when the Node.js version cannot be read', async () => {
    vi.stubEnv('VERCEL_NODE_EXEC_PATH', '/opt/node/bin/node');
    execFileMock.mockImplementation((_file, _args, _options, callback) =>
      callback(new Error('spawn /opt/node/bin/node ENOENT'), '', '')
    );
    mockProjectFiles({ name: 'skills', bin: { skills: 'bin/cli.mjs' } });
    client.setArgv('skills', '--yes');

    const exitCodePromise = skills(client);

    await expect(client.stderr).toOutput('Failed to install:');
    expect(await exitCodePromise).toBe(1);
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('--format json outputs valid JSON to stdout', async () => {
    client.setArgv('skills', 'nextjs', '--format', 'json');

    const exitCode = await skills(client);

    expect(exitCode).toBe(0);
    const stdout = client.stdout.getFullOutput();
    const parsed = JSON.parse(stdout);
    expect(parsed).toHaveProperty('skills');
    expect(parsed.skills).toBeInstanceOf(Array);
    expect(parsed.skills[0]).toHaveProperty('skillId', 'next-auth-skill');
    expect(parsed.skills[0]).toHaveProperty('installed');
  });
});
