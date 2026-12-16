import type Client from '../client';
import { wantsMachineReadableOutput } from '../output-format';
import {
  type JsonNextStep,
  runWithJsonOutput,
  writeJsonFailure,
  writeJsonResult,
} from '../json-output';
import { AGENT_REASON, AGENT_STATUS } from '../agent-output-constants';
import { stripSensitiveAuthArgs } from '../redact-args';
import { packageName } from '../pkg-name';
import { quoteArg } from './quote-arg';

export function isFlagsJsonOutput(client: Client): boolean {
  return wantsMachineReadableOutput('flags', client.argv);
}

export function writeFlagsJson(
  client: Client,
  resource: string,
  value: unknown,
  outcome: string,
  extras: Record<string, unknown> = {}
): boolean {
  if (!isFlagsJsonOutput(client)) {
    return false;
  }
  writeJsonResult(client, { [resource]: value, outcome, ...extras });
  return true;
}

export function runFlagsJsonMutation(
  client: Client,
  run: () => Promise<number>
): Promise<number> {
  return isFlagsJsonOutput(client) && !client.jsonMode
    ? runWithJsonOutput(client, run)
    : run();
}

export function writeFlagsJsonError(
  client: Client,
  reason: string,
  message: string,
  additionalArgs: string[],
  when: string,
  exitCode = 2
): number {
  const args = stripSensitiveAuthArgs(client.argv.slice(2));
  const delimiter = args.indexOf('--');
  args.splice(delimiter === -1 ? args.length : delimiter, 0, ...additionalArgs);
  const argv = [packageName, ...args];
  const needsApproval = reason === AGENT_REASON.CONFIRMATION_REQUIRED;
  const next: JsonNextStep = {
    command: argv.map(quoteArg).join(' '),
    argv,
    when,
  };
  return writeJsonFailure(
    client,
    {
      status: AGENT_STATUS.ACTION_REQUIRED,
      reason,
      message,
      ...(needsApproval ? { userActionRequired: true } : {}),
      next: [next],
    },
    exitCode
  );
}
