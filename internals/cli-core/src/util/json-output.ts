import { errorToString, isErrnoException } from '@vercel/error-utils';
import type Client from './client';
import output from '../output-manager';
import { packageName } from './pkg-name';
import { getGlobalFlagsFromArgs } from './arg-common';
import { quoteArg } from './flags/quote-arg';
import {
  AGENT_REASON,
  AGENT_STATUS,
  getExitCodeForReason,
} from './agent-output-constants';
import { printError } from './error';
import { writeJsonError, type JsonErrorPayload } from './observability/jsonl';

/** One entry of a result's `next`: a command to run after this one. */
export interface JsonNextStep {
  command: string;
  argv: string[];
  when?: string;
}

/** One entry of a result's `warnings`: what a human run prints with `!`. */
export interface JsonWarning {
  reason: string;
  message: string;
}

/**
 * Turns on `--json` for the rest of the run. stdout then holds exactly one
 * result document, and stderr holds nothing but `--debug` output or, on
 * failure, one error document. `--json` also turns off prompts without
 * granting consent, so a run that needs an answer fails with
 * `action_required`, like any non-interactive run.
 */
export function startJsonOutput(client: Client): void {
  client.nonInteractive = true;
  client.jsonMode = { errorWritten: false };
  output.initialize({ quiet: true });
}

/**
 * Writes the result document: indented on a terminal, one line otherwise.
 * Returns exit code 0.
 */
export function writeJsonResult(
  client: Client,
  document: Record<string, unknown>
): number {
  output.stopSpinner();
  const indent = client.stdout.isTTY ? 2 : undefined;
  client.stdout.write(`${JSON.stringify(document, null, indent)}\n`);
  return 0;
}

/** Writes the one error document of a `--json` run and returns its exit code. */
export function writeJsonFailure(
  client: Client,
  payload: JsonErrorPayload,
  exitCode: number = getExitCodeForReason(payload.reason)
): number {
  if (client.jsonMode) {
    client.jsonMode.errorWritten = true;
  }
  return writeJsonError(client, payload, exitCode);
}

/**
 * Reports input the parser rejected in a run that asked for `--json`, so a
 * mistyped option still gets an error document. Returns exit code 2.
 */
export function writeJsonUsageError(client: Client, err: unknown): number {
  startJsonOutput(client);
  return writeJsonFailure(
    client,
    {
      status: AGENT_STATUS.ERROR,
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message: errorToString(err),
    },
    2
  );
}

/**
 * A `next` entry for `vercel <args>`, keeping the run's global options
 * (`--scope`, `--cwd`, …) so it targets the same team and directory.
 */
export function jsonNextStep(
  client: Client,
  args: string[],
  when?: string
): JsonNextStep {
  const argv = [
    packageName,
    ...args,
    ...getGlobalFlagsFromArgs(client.argv.slice(2)),
  ];
  return {
    command: argv.map(quoteArg).join(' '),
    argv,
    ...(when ? { when } : {}),
  };
}

/**
 * Runs a command with `--json` and keeps the error contract: every failure
 * writes exactly one error document. A thrown error is reported the way a
 * non-interactive run reports it, and a failure that only printed human copy
 * gets a `command_failed` document with that copy as its message.
 */
export async function runWithJsonOutput(
  client: Client,
  run: () => Promise<number>
): Promise<number> {
  startJsonOutput(client);
  let exitCode: number;
  try {
    exitCode = await run();
  } catch (err: unknown) {
    if (client.jsonMode?.errorWritten) {
      throw err;
    }
    // API, login, and usage errors already have documents of their own.
    printError(err, client);
    if (client.jsonMode?.errorWritten) {
      return 1;
    }
    const code =
      isErrnoException(err) && typeof err.code === 'string' ? err.code : '';
    return writeJsonFailure(
      client,
      {
        status: AGENT_STATUS.ERROR,
        reason: code
          ? code.toLowerCase().replace(/^err_/, '')
          : AGENT_REASON.INTERNAL_ERROR,
        message: errorToString(err),
      },
      1
    );
  }
  if (exitCode !== 0 && !client.jsonMode?.errorWritten) {
    writeJsonFailure(
      client,
      {
        status: AGENT_STATUS.ERROR,
        reason: AGENT_REASON.COMMAND_FAILED,
        message: output.quietError ?? 'The command failed.',
      },
      exitCode
    );
  }
  return exitCode;
}
