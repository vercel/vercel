import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import path from 'node:path';

const DEFAULT_WINDOWS_EXTENSIONS = '.COM;.EXE;.BAT;.CMD';

// `C:\tools` or `\\server\share`. Windows resolves `\tools` and `C:tools`
// against the drive or the directory of the process, so they are not absolute.
const WINDOWS_ABSOLUTE = /^(?:[a-zA-Z]:[\\/]|[\\/]{2}[^\\/])/;

async function isExecutableFile(file: string): Promise<boolean> {
  try {
    if (!(await stat(file)).isFile()) return false;
    if (process.platform !== 'win32') await access(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function envValue(
  env: NodeJS.ProcessEnv,
  name: string,
  platform: NodeJS.Platform
): string | undefined {
  if (platform !== 'win32') return env[name];
  // A copied environment keeps Windows' original key case, such as `Path`.
  const key = Object.keys(env).find(
    key => key.toLowerCase() === name.toLowerCase()
  );
  return key ? env[key] : undefined;
}

/**
 * The absolute path of the program `name` in the directories that `PATH`
 * lists, or null. The caller starts that path, not the bare name.
 *
 * A bare name leaves the lookup to the operating system, which resolves a
 * relative or empty `PATH` entry against the working directory of the new
 * process. On Windows, cmd.exe looks in that directory before `PATH`. Such
 * entries are skipped here, so the working directory never chooses the
 * program.
 */
export async function findTrustedExecutable(
  name: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  isExecutable: (file: string) => Promise<boolean> = isExecutableFile
): Promise<string | null> {
  const windows = platform === 'win32';
  const { delimiter, join } = windows ? path.win32 : path.posix;
  const isAbsolute = windows
    ? (directory: string) => WINDOWS_ABSOLUTE.test(directory)
    : path.posix.isAbsolute;
  const extensions = windows
    ? (envValue(env, 'PATHEXT', platform) || DEFAULT_WINDOWS_EXTENSIONS)
        .split(';')
        .filter(Boolean)
    : [''];

  for (const directory of (envValue(env, 'PATH', platform) ?? '').split(
    delimiter
  )) {
    if (!isAbsolute(directory)) continue;
    for (const extension of extensions) {
      const file = join(directory, `${name}${extension}`);
      if (await isExecutable(file)) return file;
    }
  }
  return null;
}
