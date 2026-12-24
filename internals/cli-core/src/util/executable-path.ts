import { accessSync, constants } from 'node:fs';
import { platform } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isPathKey(key: string): boolean {
  return (
    key === 'PATH' || (platform() === 'win32' && key.toUpperCase() === 'PATH')
  );
}

function pathValue(env: NodeJS.ProcessEnv): string {
  const key = Object.keys(env).find(isPathKey);
  return key === undefined ? '' : (env[key] ?? '');
}

// Relative and empty PATH entries resolve against the cwd, which may be an untrusted checkout.
// Windows writes PATH entries that contain spaces with surrounding double quotes.
function trustedPathEntries(env: NodeJS.ProcessEnv): string[] {
  return pathValue(env)
    .split(delimiter)
    .map(entry =>
      platform() === 'win32' ? entry.replace(/^"([^"]*)"$/, '$1') : entry
    )
    .filter(entry => isAbsolute(entry));
}

export function resolveExecutablePath(name: string): string | undefined {
  const extensions =
    platform() === 'win32'
      ? (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
          .split(';')
          .filter(Boolean)
      : [''];
  for (const directory of trustedPathEntries(process.env)) {
    for (const extension of extensions) {
      const candidate = join(directory, `${name}${extension}`);
      if (isExecutable(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

export function withTrustedPath(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const trusted: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (!isPathKey(key)) {
      trusted[key] = value;
    }
  }
  trusted.PATH = trustedPathEntries(env).join(delimiter);
  return trusted;
}

export function resolveCommandInterpreter(): string | undefined {
  const comspec = process.env.ComSpec;
  if (comspec && isAbsolute(comspec)) {
    return comspec;
  }
  const windowsDirectory = process.env.SystemRoot ?? process.env.windir;
  if (windowsDirectory) {
    const cmd = join(windowsDirectory, 'System32', 'cmd.exe');
    if (isExecutable(cmd)) {
      return cmd;
    }
  }
  return resolveExecutablePath('cmd');
}
