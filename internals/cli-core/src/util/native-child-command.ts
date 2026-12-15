import { getNodeExecPath } from '@vercel/build-utils';
import { readLaunch } from './telemetry/launch';

const NODE_EXEC_PATH_ENV = 'VERCEL_NODE_EXEC_PATH';

/**
 * Node.js for a user's `node`: `VERCEL_NODE_EXEC_PATH` if the caller set it,
 * else the first `node` on `PATH` that is not the CLI binary. Throws when
 * there is none.
 */
function findUserNode(): string {
  const callerValue = process.env[NODE_EXEC_PATH_ENV];
  try {
    return getNodeExecPath();
  } finally {
    // `getNodeExecPath()` keeps its result in `process.env`. The child gets
    // `process.env`, and the user did not set this variable.
    if (callerValue === undefined) {
      delete process.env[NODE_EXEC_PATH_ENV];
    }
  }
}

/**
 * Hides a `-c` or `/c` from the packager's wrapper. The wrapper finds these
 * flags with `===`, and a String object is not `===` to a string. Node.js
 * converts the object to the same text when it starts the child, so the child
 * gets the flag unchanged.
 */
function hideFromPackager(flag: string): string {
  return new String(flag) as unknown as string;
}

interface NativeChildCommandOptions {
  /**
   * Whether this process is the native binary. The default reads the
   * in-process launch marker, not `VERCEL_VC_NATIVE`: a JS CLI that the native
   * binary started inherits that variable.
   */
  isNative?: boolean;
  /** Finds Node.js for a bare `node`. Throws when there is none. */
  resolveNode?: () => string;
}

/**
 * Returns the user's command in a form that the native binary starts
 * unchanged. Give the result only to `execa` or `child_process`.
 *
 * The packager (pkg) wraps `child_process` in the native binary, so that the
 * binary can start its own workers. The wrapper replaces a spawned `node` with
 * the CLI binary. It also replaces a `node` at the start of the argument after
 * each `-c` or `/c`, for all programs. For a user's command that is wrong: the
 * CLI starts again and reads the Node.js arguments as its own, and
 * `vercel <path>` is a deployment.
 *
 * - A bare `node` becomes the path of Node.js (see `findUserNode`).
 * - Each `-c` and `/c` becomes a String object, which the wrapper does not
 *   find. The child gets each argument unchanged.
 *
 * Outside the native binary the command is not changed.
 */
export function toNativeChildCommand(
  command: readonly string[],
  {
    isNative = readLaunch()?.runtime === 'native',
    resolveNode = findUserNode,
  }: NativeChildCommandOptions = {}
): string[] {
  if (!isNative) {
    return [...command];
  }
  return command.map((arg, index) => {
    if (index === 0) {
      return arg === 'node' ? resolveNode() : arg;
    }
    return arg === '-c' || arg === '/c' ? hideFromPackager(arg) : arg;
  });
}
