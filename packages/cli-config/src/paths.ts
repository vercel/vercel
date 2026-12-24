// Zod-free path helpers so hot paths (e.g. the `vc.js` shim) can locate and
// read the global config without loading zod and the config schemas.
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';

type XDGAppPathsFactory = typeof import('xdg-app-paths');

function isReadableDirectory(targetPath: string): boolean {
  try {
    return fs.lstatSync(targetPath).isDirectory();
  } catch (_) {
    return false;
  }
}

function getAppPaths(appName: string) {
  // xdg-app-paths infers a default app name when loaded, which requires a
  // process entrypoint that is not present in every server runtime.
  const XDGAppPaths = require('xdg-app-paths') as XDGAppPathsFactory;
  return XDGAppPaths(appName);
}

function getDataDirectories(appName: string): string[] {
  return getAppPaths(appName).dataDirs();
}

/** Canonical platform application-data directory for the Vercel CLI. */
export function getDataPath(): string {
  return getDataDirectories('com.vercel.cli')[0];
}

/** Canonical platform cache directory for the Vercel CLI. */
export function getCachePath(): string {
  // The same path xdg-app-paths returns when XDG_CACHE_HOME is set. On
  // Windows it resolves LOCALAPPDATA, else the home directory, before checking
  // XDG_CACHE_HOME, so without this a set XDG_CACHE_HOME still throws where
  // os.homedir() does (a sandbox user without a profile).
  const xdgCacheHome = process.env.XDG_CACHE_HOME;
  if (xdgCacheHome) return path.join(xdgCacheHome, 'com.vercel.cli');
  return getAppPaths('com.vercel.cli').cache();
}

/**
 * The Windows data directory of xdg-app-paths 5.5, which installs resolved
 * from this package's earlier `5` range: `%APPDATA%\xdg.data\com.vercel.cli`
 * instead of 5.1.0's `%APPDATA%\com.vercel.cli\Data`. With XDG_DATA_HOME set,
 * both versions use it, so there is nothing to fall back to.
 */
function getLegacyWindowsDataDirectory(): string | undefined {
  if (process.platform !== 'win32' || process.env.XDG_DATA_HOME) {
    return undefined;
  }
  const appData =
    process.env.APPDATA || path.join(homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'xdg.data', 'com.vercel.cli');
}

export function getGlobalPathConfig(): string {
  const vercelDirectories = getDataDirectories('com.vercel.cli');
  const legacyWindowsDirectory = getLegacyWindowsDataDirectory();

  const possibleConfigPaths = [
    ...vercelDirectories, // latest vercel directory
    // config and auth written through xdg-app-paths 5.5 on Windows
    ...(legacyWindowsDirectory ? [legacyWindowsDirectory] : []),
    path.join(homedir(), '.now'), // legacy config in user's home directory
    ...getDataDirectories('now'), // legacy XDG directory
  ];

  return (
    possibleConfigPaths.find(configPath => isReadableDirectory(configPath)) ||
    vercelDirectories[0]
  );
}

export function getConfigFilePath(configDir: string): string {
  return path.join(configDir, 'config.json');
}

export function getAuthConfigFilePath(configDir: string): string {
  return path.join(configDir, 'auth.json');
}

/** Where a DPoP login is saved, apart from `auth.json` so older CLIs never read it. */
export function getDpopAuthConfigFilePath(configDir: string): string {
  return path.join(configDir, 'credentials.json');
}

// Reads a single key from the global config file without schema validation,
// for cheap feature-gate reads on hot paths.
export function readGlobalConfigFlag(configPath: string, key: string): unknown {
  try {
    const content = fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(content);
    if (parsed && typeof parsed === 'object') {
      return (parsed as Record<string, unknown>)[key];
    }
  } catch {
    // Missing/unreadable/invalid config is treated as "no value".
  }
  return undefined;
}
