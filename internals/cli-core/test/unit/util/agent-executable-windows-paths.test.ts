import { beforeEach, describe, expect, it, vi } from 'vitest';

const whichSync = vi.hoisted(() => vi.fn());
const homedirMock = vi.hoisted(() => vi.fn());
const gitMarkers = vi.hoisted(() => new Set<string>());

vi.mock('which', () => ({ default: { sync: whichSync } }));
vi.mock('node:os', () => ({ homedir: homedirMock }));
vi.mock('node:fs', () => ({
  existsSync: (path: string) => gitMarkers.has(path),
}));
// Windows path rules on every runner: drive letters, case and UNC paths.
vi.mock(
  'node:path',
  async () =>
    (await vi.importActual<typeof import('node:path')>('node:path')).win32
);

import { resolveAgentExecutable } from '../../../src/util/agent/agent-executable';

describe('resolveAgentExecutable with Windows paths', () => {
  beforeEach(() => {
    homedirMock.mockReturnValue('C:\\Users\\dev');
    gitMarkers.clear();
  });

  it.each([
    [
      'directly in a project',
      'C:\\Users\\dev\\repo',
      'C:\\Users\\dev\\repo\\claude.exe',
    ],
    ['directly in a project at a drive root', 'R:\\', 'R:\\claude.exe'],
    [
      'below a project on a drive without the home directory',
      'D:\\repo',
      'D:\\repo\\tools\\claude.exe',
    ],
    [
      'below a drive root in the long path form',
      '\\\\?\\R:\\',
      '\\\\?\\R:\\tools\\claude.exe',
    ],
    [
      'in node_modules below the home directory, in another case',
      'C:\\Users\\dev',
      'C:\\Users\\dev\\Node_Modules\\.bin\\claude.exe',
    ],
    [
      'in node_modules at a drive root',
      'R:\\',
      'R:\\node_modules\\.bin\\claude.exe',
    ],
    [
      'below a project, in another case',
      'C:\\Users\\dev\\repo',
      'c:\\users\\dev\\repo\\node_modules\\.bin\\claude.exe',
    ],
    [
      'directly in a project on a network share',
      '\\\\server\\share\\repo',
      '\\\\server\\share\\repo\\claude.exe',
    ],
    [
      'directly in the home directory',
      'C:\\Users\\dev',
      'C:\\Users\\dev\\claude.exe',
    ],
    [
      'directly in the drive root of the home directory',
      'C:\\',
      'C:\\claude.exe',
    ],
  ])('returns null for a match %s', (_name, cwd, match) => {
    whichSync.mockReturnValue(match);

    expect(resolveAgentExecutable('claude', cwd)).toBeNull();
  });

  it.each([
    [
      'the home directory',
      'C:\\Users\\dev',
      'C:\\Users\\dev\\.git',
      'C:\\Users\\dev\\.local\\bin\\claude.exe',
    ],
    [
      'a directory above the home directory',
      'C:\\Users\\dev',
      'C:\\Users\\.git',
      'C:\\Users\\dev\\.local\\bin\\claude.exe',
    ],
    ['a drive root', 'R:\\', 'R:\\.git', 'R:\\tools\\bin\\claude.exe'],
  ])('returns null for a deeper match when %s is a git work tree', (_name, cwd, marker, match) => {
    whichSync.mockReturnValue(match);
    gitMarkers.add(marker);

    expect(resolveAgentExecutable('claude', cwd)).toBeNull();
  });

  it.each([
    [
      'below the home directory, from the home directory',
      'C:\\Users\\dev',
      'C:\\Users\\dev\\.local\\bin\\claude.exe',
    ],
    [
      'below the home directory, from the home directory in another case',
      'c:\\users\\DEV',
      'C:\\Users\\dev\\.local\\bin\\claude.exe',
    ],
    [
      'on the drive of the home directory, from the drive root',
      'C:\\',
      'C:\\Program Files\\nodejs\\claude.exe',
    ],
    [
      'on another drive than the project',
      'D:\\repo',
      'C:\\Users\\dev\\.local\\bin\\claude.exe',
    ],
    [
      'on a drive without the home directory, from the drive root',
      'D:\\',
      'D:\\tools\\nodejs\\claude.exe',
    ],
    [
      'on a network share, from the share root',
      '\\\\fs\\tools\\',
      '\\\\fs\\tools\\bin\\claude.exe',
    ],
  ])('keeps a match %s', (_name, cwd, match) => {
    whichSync.mockReturnValue(match);

    expect(resolveAgentExecutable('claude', cwd)).toBe(match);
  });
});
