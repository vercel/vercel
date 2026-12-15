import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest';

const whichSync = vi.hoisted(() => vi.fn());
const homedirMock = vi.hoisted(() => vi.fn());
// The `.git` entries that the resolver sees. The run directory and the temporary directory can be
// in a git work tree, so the tests do not read `.git` from the real file system.
const gitMarkers = vi.hoisted(() => new Set<string>());

vi.mock('which', () => ({ default: { sync: whichSync } }));
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    existsSync: (path: string) =>
      path.endsWith('.git') ? gitMarkers.has(path) : fs.existsSync(path),
  };
});
vi.mock('node:os', async importOriginal => {
  const os = await importOriginal<typeof import('node:os')>();
  return { ...os, homedir: homedirMock };
});

import { resolveAgentExecutable } from '../../../src/util/agent/agent-executable';

const homeDir = resolve('/home/dev');

beforeEach(() => {
  homedirMock.mockReturnValue(homeDir);
  gitMarkers.clear();
});

describe('resolveAgentExecutable', () => {
  const projectDir = '/work/project';

  it('returns an absolute PATH match outside the working directory', () => {
    const installed = resolve('/usr/local/bin/claude');
    whichSync.mockReturnValue(installed);

    expect(resolveAgentExecutable('claude', projectDir)).toBe(installed);
  });

  it('keeps a sibling directory that shares the prefix', () => {
    const installed = resolve('/work/project-tools/claude');
    whichSync.mockReturnValue(installed);

    expect(resolveAgentExecutable('claude', projectDir)).toBe(installed);
  });

  it('returns null when the command is not on PATH', () => {
    whichSync.mockReturnValue(null);

    expect(resolveAgentExecutable('claude', projectDir)).toBeNull();
  });

  it('returns null for a relative match', () => {
    whichSync.mockReturnValue('./claude');

    expect(resolveAgentExecutable('claude', projectDir)).toBeNull();
  });

  it('returns null when the match is inside the working directory', () => {
    whichSync.mockReturnValue('/work/project/claude');

    expect(resolveAgentExecutable('claude', projectDir)).toBeNull();
  });

  it('ignores a local node program off Windows', () => {
    const spy = vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
    const root = mkdtempSync(join(tmpdir(), 'agent-executable-'));
    try {
      const projectRoot = join(root, 'project');
      const installed = join(root, 'install', 'claude.cmd');
      mkdirSync(projectRoot);
      mkdirSync(join(root, 'install'));
      writeFileSync(installed, '');
      writeFileSync(join(projectRoot, 'node.exe'), '');
      whichSync.mockReturnValue(installed);

      expect(resolveAgentExecutable('claude', projectRoot)).toBe(
        resolve(installed)
      );
    } finally {
      spy.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('resolveAgentExecutable above a project', () => {
  const installed = join(homeDir, '.local', 'bin', 'claude');

  it('keeps a match below the home directory when that is the working directory', () => {
    whichSync.mockReturnValue(installed);

    expect(resolveAgentExecutable('claude', homeDir)).toBe(installed);
  });

  it('keeps a match below the home directory when the working directory is above it', () => {
    whichSync.mockReturnValue(installed);

    expect(resolveAgentExecutable('claude', resolve('/home'))).toBe(installed);
  });

  it('keeps a PATH match when the working directory is the filesystem root', () => {
    const system = resolve('/usr/local/bin/claude');
    whichSync.mockReturnValue(system);

    expect(resolveAgentExecutable('claude', resolve('/'))).toBe(system);
  });

  it('returns null for a match directly in the home directory', () => {
    whichSync.mockReturnValue(join(homeDir, 'claude'));

    expect(resolveAgentExecutable('claude', homeDir)).toBeNull();
  });

  it('returns null for a match directly in the filesystem root', () => {
    whichSync.mockReturnValue(resolve('/claude'));

    expect(resolveAgentExecutable('claude', resolve('/'))).toBeNull();
  });

  it('returns null for a match below a project in the home directory', () => {
    const projectRoot = join(homeDir, 'project');
    whichSync.mockReturnValue(
      join(projectRoot, 'node_modules', '.bin', 'claude')
    );

    expect(resolveAgentExecutable('claude', projectRoot)).toBeNull();
  });

  it.each([
    ['the home directory', homeDir],
    ['a directory above the home directory', resolve('/home')],
    ['the filesystem root', resolve('/')],
  ])('returns null for a deeper match when %s is a git work tree', (_name, workTree) => {
    whichSync.mockReturnValue(installed);
    gitMarkers.add(join(workTree, '.git'));

    expect(resolveAgentExecutable('claude', homeDir)).toBeNull();
  });

  it.each([
    ['the home directory', join(homeDir, 'node_modules', '.bin', 'claude')],
    [
      'a directory in the home directory',
      join(homeDir, 'untrusted', 'node_modules', '.bin', 'claude'),
    ],
  ])('returns null for a match in node_modules of %s', (_name, match) => {
    whichSync.mockReturnValue(match);

    expect(resolveAgentExecutable('claude', homeDir)).toBeNull();
  });

  it('returns null for a match in node_modules from the filesystem root', () => {
    whichSync.mockReturnValue(resolve('/app/node_modules/.bin/claude'));

    expect(resolveAgentExecutable('claude', resolve('/'))).toBeNull();
  });

  it('returns null for a match below a project directory that starts with two dots', () => {
    const projectRoot = join(homeDir, 'project');
    whichSync.mockReturnValue(join(projectRoot, '..bin', 'claude'));

    expect(resolveAgentExecutable('claude', projectRoot)).toBeNull();
  });

  it.each([
    ['empty', ''],
    ['relative', '.'],
  ])('returns null when the home directory is %s', (_name, home) => {
    // A relative home directory resolves to the working directory of the test run.
    const cwd = process.cwd();
    whichSync.mockReturnValue(join(cwd, 'tools', 'bin', 'claude'));
    homedirMock.mockReturnValue(home);

    expect(resolveAgentExecutable('claude', cwd)).toBeNull();
  });

  it('returns null when the home directory cannot be read', () => {
    whichSync.mockReturnValue(installed);
    homedirMock.mockImplementation(() => {
      throw new Error('no home directory');
    });

    expect(resolveAgentExecutable('claude', homeDir)).toBeNull();
  });

  it('keeps a PATH match at the filesystem root when the home directory cannot be read', () => {
    const system = resolve('/usr/local/bin/claude');
    whichSync.mockReturnValue(system);
    homedirMock.mockImplementation(() => {
      throw new Error('no home directory');
    });

    expect(resolveAgentExecutable('claude', resolve('/'))).toBe(system);
  });
});

describe('resolveAgentExecutable for Windows shims', () => {
  const originalPathext = process.env.PATHEXT;
  let platform: MockInstance;
  let root: string;
  let projectRoot: string;
  let shim: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'agent-executable-'));
    projectRoot = join(root, 'project');
    shim = join(root, 'install', 'codex.cmd');
    mkdirSync(projectRoot);
    mkdirSync(join(root, 'install'));
    writeFileSync(shim, '');
    process.env.PATHEXT = '.com;.exe;.bat;.cmd';
    platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    whichSync.mockReturnValue(shim);
  });

  afterEach(() => {
    platform.mockRestore();
    if (originalPathext === undefined) {
      delete process.env.PATHEXT;
    } else {
      process.env.PATHEXT = originalPathext;
    }
    rmSync(root, { recursive: true, force: true });
  });

  it('keeps a shim when the working directory has no node', () => {
    expect(resolveAgentExecutable('codex', projectRoot)).toBe(resolve(shim));
  });

  it('returns null when the working directory has a node program', () => {
    writeFileSync(join(projectRoot, 'node.exe'), '');

    expect(resolveAgentExecutable('codex', projectRoot)).toBeNull();
  });

  it('keeps a shim that runs the node next to it', () => {
    writeFileSync(join(projectRoot, 'node.exe'), '');
    writeFileSync(join(root, 'install', 'node.exe'), '');

    expect(resolveAgentExecutable('codex', projectRoot)).toBe(resolve(shim));
  });
});
