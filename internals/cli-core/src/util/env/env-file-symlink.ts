import output from '../../output-manager';
import { AGENT_REASON } from '../agent-output-constants';
import type Client from '../client';
import { EnvFileSymlinkError, UnsafeWritePathError } from '../errors-ts';
import humanizePath from '../humanize-path';
import { jsonNextStep } from '../json-output';
import { printAlignedLabel } from '../output/print-aligned-label';
import { recordCliError } from '../telemetry/cli-error';

/** One way to recover: an instruction, then the command that it names. */
export interface EnvFileSymlinkRecovery {
  instruction: string;
  command: string;
}

/**
 * Returns the error to report for a failed check or write of the env file
 * `file`. A symbolic link in the path becomes an `EnvFileSymlinkError`. Each
 * other error stays as it is.
 */
export function toEnvFileSymlinkError(err: unknown, file: string): unknown {
  if (
    !(err instanceof UnsafeWritePathError) ||
    err.meta.problem !== 'symlink'
  ) {
    return err;
  }
  const { destination, path } = err.meta;
  return new EnvFileSymlinkError(
    file,
    path,
    path === destination ? 'file' : 'directory'
  );
}

/** A refusal to write a file of a pull. */
export type PullPathError = EnvFileSymlinkError | UnsafeWritePathError;

/** How to fix the path of a refusal, for a recovery line and for JSON `when`. */
export interface PullPathFix {
  /** `Replace the symbolic link with a regular file` */
  instruction: string;
  /** `After the symbolic link is replaced with a regular file` */
  when: string;
}

/**
 * Tells what replaces the entry at the path of the error: a regular file at
 * the destination, a directory at each other path component.
 */
export function describePullPathFix(error: PullPathError): PullPathFix {
  let isSymlink: boolean;
  let isDestination: boolean;
  if (error instanceof EnvFileSymlinkError) {
    isSymlink = true;
    isDestination = error.meta.kind === 'file';
  } else {
    isSymlink = error.meta.problem === 'symlink';
    isDestination = error.meta.path === error.meta.destination;
  }
  const subject = isSymlink ? 'the symbolic link' : 'it';
  const replacement = isDestination ? 'a regular file' : 'a directory';
  return {
    instruction: `Replace ${subject} with ${replacement}`,
    when: `After ${subject} is replaced with ${replacement}`,
  };
}

function printRecoveries(recoveries: EnvFileSymlinkRecovery[]): void {
  output.print('\n');
  for (const { instruction, command } of recoveries) {
    output.print(`  ${instruction}:\n    ${command}\n`);
  }
}

/**
 * Prints the refusal of a symbolic link in the env file path as an error.
 * Use it in a command whose own job is the pull. The caller returns 1.
 */
export function printEnvFileSymlinkError(
  error: EnvFileSymlinkError,
  recoveries: EnvFileSymlinkRecovery[]
): void {
  output.stopSpinner();
  recordCliError({ code: AGENT_REASON.ENV_FILE_SYMLINK });
  output.fatal(error.message);
  printAlignedLabel(
    error.meta.kind === 'file' ? 'File' : 'Directory',
    humanizePath(error.meta.path)
  );
  printRecoveries(recoveries);
}

/**
 * Prints each other refusal to write a file of a pull as an error: a
 * symbolic link at the project settings file, a destination that is not a
 * regular file, a parent that is not a directory. The headline has the
 * paths. The caller returns 1.
 */
export function printUnsafeWritePathError(
  error: UnsafeWritePathError,
  recoveries: EnvFileSymlinkRecovery[]
): void {
  output.stopSpinner();
  recordCliError({ code: AGENT_REASON.UNSAFE_WRITE_PATH });
  output.fatal(error.message);
  printRecoveries(recoveries);
}

/**
 * Prints the refusal as one warning. Use it in a command that runs the pull
 * after its own work. That command keeps its result and its exit code. The
 * suggested command keeps the global options of the run, such as `--cwd`.
 */
export function warnEnvFileSymlink(
  client: Client,
  error: EnvFileSymlinkError
): void {
  output.stopSpinner();
  const { command } = jsonNextStep(client, ['env', 'pull']);
  const { file, path, kind } = error.meta;
  const cause =
    kind === 'file'
      ? `Can't write ${humanizePath(path)}. It's a symbolic link.`
      : `Can't write ${file}. ${humanizePath(path)} is a symbolic link.`;
  output.warning(
    `${cause} Replace it with ${kind === 'file' ? 'a regular file' : 'a directory'}, then run \`${command}\`.`
  );
}
