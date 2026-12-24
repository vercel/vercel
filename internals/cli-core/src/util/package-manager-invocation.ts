import { type ChildProcess, execFile, spawnSync } from 'child_process';
import { win32 } from 'path';

// npm, pnpm and Yarn (and Bun when installed with npm) are `.cmd` launchers on
// Windows, which Node can't start without a shell: execFile and spawn fail
// with ENOENT. On Windows, package managers run through cmd.exe instead.
//
// Every argument comes from the CLI itself: package manager subcommands and
// flags, and `vercel@<version>`. Rather than quoting for cmd.exe, anything it
// would interpret (spaces, quotes, &, |, <, >, ^, %, !, parentheses) is
// refused.
const SAFE_ARGUMENT = /^[\w@./:=+-]+$/;

// A package manager given by its absolute path can hold spaces, such as
// `C:\Program Files\nodejs\npm.cmd`, so it runs in quotes. A quote would end
// them, and cmd.exe expands `%NAME%` and `!NAME!` inside them. A path with
// one of those, or with another character cmd.exe gives a meaning, is refused.
const UNSAFE_EXECUTABLE_PATH = /["%!^&|<>\x00-\x1f]/;

export interface PackageManagerInvocation {
  file: string;
  args: string[];
  /** Pass the cmd.exe command line through as is. */
  windowsVerbatimArguments?: boolean;
}

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  // A copied environment keeps Windows' original key case, such as `ComSpec`.
  const key = Object.keys(env).find(
    key => key.toLowerCase() === name.toLowerCase()
  );
  return key ? env[key] : undefined;
}

/** How to start `command args` without a shell on this platform. */
export function packageManagerInvocation(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): PackageManagerInvocation {
  if (platform !== 'win32') {
    return { file: command, args };
  }
  const absolute = win32.isAbsolute(command);
  for (const arg of [command, ...args]) {
    const safe =
      absolute && arg === command
        ? !UNSAFE_EXECUTABLE_PATH.test(arg)
        : SAFE_ARGUMENT.test(arg);
    if (!safe) {
      throw new Error(
        `Refusing to pass ${JSON.stringify(arg)} to cmd.exe for ${command}`
      );
    }
  }
  const systemRoot = envValue(env, 'SystemRoot');
  return {
    file:
      envValue(env, 'ComSpec') ||
      (systemRoot ? `${systemRoot}\\System32\\cmd.exe` : 'cmd.exe'),
    // /d skips AutoRun commands; /s with /c runs the quoted line as is.
    args: [
      '/d',
      '/s',
      '/c',
      `"${[absolute ? `"${command}"` : command, ...args].join(' ')}"`,
    ],
    windowsVerbatimArguments: true,
  };
}

export interface ExecPackageManagerOptions {
  cwd?: string;
  env: NodeJS.ProcessEnv;
  timeout: number;
  signal?: AbortSignal;
}

/**
 * Runs a package manager query and resolves with its stdout. On Windows it
 * runs under cmd.exe, and Node's own timeout and abort would kill only cmd.exe:
 * the package manager would keep running and hold the output pipes open, so
 * the call would never return. There, the whole process tree is stopped.
 */
export function execPackageManager(
  command: string,
  args: string[],
  { cwd, env, timeout, signal }: ExecPackageManagerOptions,
  platform: NodeJS.Platform = process.platform
): Promise<string> {
  return new Promise((resolve, reject) => {
    const invocation = packageManagerInvocation(command, args, env, platform);
    const windows = platform === 'win32';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => stopProcessTree(child, env);
    // The native packager wraps execFile without Node's promisify metadata.
    // Use the callback API so stdout is a string in both runtimes.
    const child = execFile(
      invocation.file,
      invocation.args,
      {
        encoding: 'utf8',
        windowsHide: true,
        windowsVerbatimArguments: invocation.windowsVerbatimArguments,
        cwd,
        // The native wrapper adds PKG_EXECPATH; keep the caller's copy intact.
        env: { ...env },
        ...(windows ? {} : { timeout, signal }),
      },
      (error, stdout) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
        if (error) reject(error);
        else resolve(String(stdout));
      }
    );
    if (windows) {
      timer = setTimeout(stop, timeout);
      if (signal?.aborted) stop();
      else signal?.addEventListener('abort', stop, { once: true });
    }
  });
}

function stopProcessTree(
  child: ChildProcess | undefined,
  env: NodeJS.ProcessEnv
): void {
  if (!child?.pid) return;
  const systemRoot = envValue(env, 'SystemRoot');
  spawnSync(
    systemRoot ? `${systemRoot}\\System32\\taskkill.exe` : 'taskkill.exe',
    ['/pid', String(child.pid), '/T', '/F'],
    { stdio: 'ignore', windowsHide: true }
  );
}
