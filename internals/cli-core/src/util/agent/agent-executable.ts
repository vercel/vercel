import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import which from 'which';

const WINDOWS_SHIM = /\.(cmd|bat)$/i;
const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD';

function hasLocalNode(projectRoot: string): boolean {
  const extensions = (process.env.PATHEXT || DEFAULT_PATHEXT)
    .split(';')
    .filter(Boolean);
  return extensions.some(extension =>
    existsSync(join(projectRoot, `node${extension}`))
  );
}

// The path from `directory` to `target`. Null when `target` is not `directory` or below it.
function pathInside(directory: string, target: string): string | null {
  const path = relative(directory, target);
  // Only a `..` segment leaves `directory`; a child named `..bin` stays inside.
  const outside =
    isAbsolute(path) || path === '..' || path.startsWith(`..${sep}`);
  return outside ? null : path;
}

// True when `directory` or a directory above it is a git work tree.
function inGitWorkTree(directory: string): boolean {
  let current = directory;
  for (;;) {
    if (existsSync(join(current, '.git'))) return true;
    const parent = dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

function containsHomeDirectory(directory: string): boolean {
  try {
    const home = homedir();
    return isAbsolute(home) && pathInside(directory, home) !== null;
  } catch {
    return false;
  }
}

// Agent CLIs are installed below a filesystem root, the home directory, and the directories above
// the home directory. From such a working directory, a deeper PATH match is an installed CLI.
// Two exceptions stay project content: a git work tree, and `node_modules`, which package managers
// add to PATH.
function isInstalledProgram(directory: string, segments: string[]): boolean {
  if (segments.some(segment => segment.toLowerCase() === 'node_modules')) {
    return false;
  }
  // `resolve` keeps the trailing separator only for a filesystem root.
  if (!directory.endsWith(sep) && !containsHomeDirectory(directory)) {
    return false;
  }
  return !inGitWorkTree(directory);
}

// Returns the PATH match for an agent CLI, or null when the project can supply that match.
export function resolveAgentExecutable(
  command: string,
  cwd: string = process.cwd()
): string | null {
  const executable: string | null = which.sync(command, { nothrow: true });
  if (!executable || !isAbsolute(executable)) return null;
  const projectRoot = resolve(cwd);
  const resolved = resolve(executable);
  const pathInProject = pathInside(projectRoot, resolved);
  if (pathInProject !== null) {
    const segments = pathInProject.split(sep);
    // which.sync also checks the working directory first on Windows; never run a match from there.
    if (segments.length < 2) return null;
    if (!isInstalledProgram(projectRoot, segments)) return null;
  }
  if (
    process.platform === 'win32' &&
    WINDOWS_SHIM.test(resolved) &&
    !existsSync(join(dirname(resolved), 'node.exe')) &&
    hasLocalNode(projectRoot)
  ) {
    return null;
  }
  return resolved;
}
