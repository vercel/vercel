import { lstatSync, realpathSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import path from 'node:path';

const temporaryDirectories = resolveTemporaryDirectories();
// An empty PATH makes process launch search the working directory.
const fallbackPath = ['/usr/local/bin', '/usr/bin', '/bin'].join(
  path.delimiter
);

// Capture process-derived values before commands can load project-controlled
// dotenv files. Update detection and installation must not execute binaries,
// inherit settings, or select a working directory introduced after CLI startup.
// Package runners prepend project bin directories (node_modules/.bin, temp folders) to PATH.
export const trustedUpgradeEnvironment: NodeJS.ProcessEnv = Object.freeze(
  withTrustedPath({ ...process.env })
);

export function trustedUpgradePath(searchPath: string | undefined): string {
  const entries = (searchPath ?? '')
    .split(path.delimiter)
    .filter(
      entry =>
        path.isAbsolute(entry) &&
        !entry.split(path.sep).includes('node_modules') &&
        !temporaryDirectories.some(base => isWithin(base, entry))
    );
  return entries.length > 0 ? entries.join(path.delimiter) : fallbackPath;
}

function resolveTemporaryDirectories(): string[] {
  const directory = path.resolve(tmpdir());
  try {
    return [directory, realpathSync.native(tmpdir())];
  } catch {
    return [directory];
  }
}

function isWithin(base: string, entry: string): boolean {
  const inside = path.relative(base, path.resolve(entry));
  return (
    inside === '' || (!inside.startsWith('..') && !path.isAbsolute(inside))
  );
}

function withTrustedPath(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === 'path') {
      env[key] = trustedUpgradePath(env[key]);
    }
  }
  return env;
}

function read(directory: () => string | undefined): string | undefined {
  try {
    return directory();
  } catch {
    // No home directory, such as a container user without a passwd entry.
    return undefined;
  }
}

/** Where the working directory can be, in the order they are tried. */
export interface WorkingDirectoryCandidates {
  temporary?: string;
  /** `XDG_RUNTIME_DIR`: per user, and not below a home directory. */
  runtime?: string;
  home?: string;
  /**
   * The home directory of the account, which `HOME` can differ from: `sudo`
   * can keep the `HOME` of the user who ran it.
   */
  accountHome?: () => string | undefined;
}

const startupDirectories: WorkingDirectoryCandidates = {
  temporary: read(tmpdir),
  runtime: process.env.XDG_RUNTIME_DIR,
  home: read(homedir),
  accountHome: () => read(() => userInfo().homedir),
};

interface DirectoryStats {
  uid: number;
  mode: number;
  isDirectory(): boolean;
}

export interface DirectoryReader {
  realpath(path: string): string;
  stat(path: string): DirectoryStats;
}

const fileSystem: DirectoryReader = {
  // The native call also expands a Windows short name, such as `RUNNER~1`.
  realpath: realpathSync.native,
  stat: lstatSync,
};

/** Write permission for the group and for everyone else. */
const SHARED_WRITE = 0o022;

function isPrivateDirectory(
  directory: string,
  uid: number,
  stat: DirectoryReader['stat']
): boolean {
  const own = stat(directory);
  if (!own.isDirectory() || own.uid !== uid) return false;
  for (let current = directory; ; ) {
    const { uid: owner, mode } = stat(current);
    if ((owner !== uid && owner !== 0) || (mode & SHARED_WRITE) !== 0) {
      return false;
    }
    const parent = path.dirname(current);
    if (parent === current) return true;
    current = parent;
  }
}

/**
 * The first candidate that is private to this user: the user owns it, and
 * only the user or root can create files in it or in a directory above it.
 *
 * Package managers read configuration from the working directory and from
 * every directory above it, such as a `.yarnrc` that names the Yarn to run. In
 * a directory that other users can write to, such as `/tmp` or a private
 * folder inside it, another user decides what the package manager runs.
 */
export function findPrivateDirectory(
  candidates: (string | undefined)[],
  uid: number,
  { realpath, stat }: DirectoryReader = fileSystem
): string | undefined {
  for (const candidate of candidates) {
    // A relative path would resolve against the project directory.
    if (!candidate || !path.isAbsolute(candidate)) continue;
    try {
      // The package manager sees the real path, so that is the one to check.
      const directory = realpath(candidate);
      if (isPrivateDirectory(directory, uid, stat)) return directory;
    } catch {
      // A directory that can't be read can't be checked.
    }
  }
  return undefined;
}

/**
 * Windows has no owner or mode to check. The profile directory belongs to
 * the user, and so does a temporary directory inside it, which is the
 * default. A temporary directory anywhere else can be shared.
 */
function findWindowsDirectory(
  { temporary, home }: WorkingDirectoryCandidates,
  { realpath }: DirectoryReader
): string | undefined {
  const { isAbsolute, relative } = path.win32;
  if (!home || !isAbsolute(home)) return undefined;
  try {
    if (temporary && isAbsolute(temporary)) {
      const inside = relative(realpath(home), realpath(temporary));
      if (inside && !inside.startsWith('..') && !isAbsolute(inside)) {
        return temporary;
      }
    }
  } catch {
    // A directory that can't be read can't be compared.
  }
  return home;
}

/**
 * The working directory for package managers, or undefined when no candidate
 * is private to this user. `uid` is undefined on Windows.
 *
 * The per-user temporary directory of macOS is private, and so is
 * `XDG_RUNTIME_DIR`. `/tmp` is not, so the home directory is next.
 */
export function resolveTrustedUpgradeDirectory(
  candidates: WorkingDirectoryCandidates,
  uid: number | undefined,
  reader: DirectoryReader = fileSystem
): string | undefined {
  if (uid === undefined) return findWindowsDirectory(candidates, reader);
  const { temporary, runtime, home, accountHome } = candidates;
  return (
    findPrivateDirectory([temporary, runtime, home], uid, reader) ??
    findPrivateDirectory([accountHome?.()], uid, reader)
  );
}

let trustedUpgradeDirectory: { path: string | undefined } | undefined;

/**
 * The working directory for every package manager that update detection and
 * installation start, or undefined when no directory is private to this user.
 * Callers must not start a package manager without it.
 */
export function getTrustedUpgradeDirectory(): string | undefined {
  trustedUpgradeDirectory ??= {
    path: resolveTrustedUpgradeDirectory(
      startupDirectories,
      process.getuid?.()
    ),
  };
  return trustedUpgradeDirectory.path;
}

/**
 * A copy of `env` with `overrides` set. A name that differs only in case is
 * removed first: Windows and Yarn read names without regard to case, so a
 * second spelling could win over the override.
 */
export function withEnvironmentOverrides(
  env: NodeJS.ProcessEnv,
  overrides: Record<string, string>
): NodeJS.ProcessEnv {
  const names = new Set(Object.keys(overrides).map(name => name.toLowerCase()));
  const result: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    if (!names.has(name.toLowerCase())) result[name] = value;
  }
  return Object.assign(result, overrides);
}
