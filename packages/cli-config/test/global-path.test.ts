import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDataPath, getGlobalPathConfig } from '../src';

// Every directory the lookup can reach points into a temporary home, so the
// machine's real Vercel CLI config never counts.
let root: string;
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;

function onPlatform(value: NodeJS.Platform) {
  Object.defineProperty(process, 'platform', { ...platform, value });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cli-config-global-path-'));
  const home = join(root, 'home');
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('APPDATA', join(root, 'Roaming'));
  vi.stubEnv('LOCALAPPDATA', join(root, 'Local'));
  vi.stubEnv('XDG_DATA_HOME', undefined);
  vi.stubEnv('XDG_DATA_DIRS', join(root, 'system-data'));
});

afterEach(() => {
  Object.defineProperty(process, 'platform', platform);
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe('getGlobalPathConfig', () => {
  const legacyWindows = () =>
    join(root, 'Roaming', 'xdg.data', 'com.vercel.cli');

  it('finds config that xdg-app-paths 5.5 wrote on Windows', () => {
    onPlatform('win32');
    mkdirSync(legacyWindows(), { recursive: true });
    expect(getGlobalPathConfig()).toBe(legacyWindows());
  });

  it('looks in the home directory when APPDATA is unset', () => {
    onPlatform('win32');
    vi.stubEnv('APPDATA', undefined);
    const legacy = join(
      root,
      'home',
      'AppData',
      'Roaming',
      'xdg.data',
      'com.vercel.cli'
    );
    mkdirSync(legacy, { recursive: true });
    expect(getGlobalPathConfig()).toBe(legacy);
  });

  it('prefers the current directory when both exist', () => {
    onPlatform('win32');
    mkdirSync(legacyWindows(), { recursive: true });
    mkdirSync(getDataPath(), { recursive: true });
    expect(getGlobalPathConfig()).toBe(getDataPath());
  });

  it('defaults to the current directory when neither exists', () => {
    onPlatform('win32');
    expect(getGlobalPathConfig()).toBe(getDataPath());
  });

  it('ignores the 5.5 directory when XDG_DATA_HOME is set', () => {
    onPlatform('win32');
    vi.stubEnv('XDG_DATA_HOME', join(root, 'xdg-data'));
    mkdirSync(legacyWindows(), { recursive: true });
    expect(getGlobalPathConfig()).toBe(
      join(root, 'xdg-data', 'com.vercel.cli')
    );
  });

  it.each([
    'darwin',
    'linux',
  ] as const)('ignores the Windows directory on %s', value => {
    onPlatform(value);
    mkdirSync(legacyWindows(), { recursive: true });
    expect(getGlobalPathConfig()).toBe(getDataPath());
  });
});
