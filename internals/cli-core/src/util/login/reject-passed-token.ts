import output from '../../output-manager';
import {
  shouldEmitNonInteractiveCommandError,
  writeAgentError,
} from '../agent-output';
import { AGENT_REASON, AGENT_STATUS } from '../agent-output-constants';
import type Client from '../client';
import { wantsMachineReadableOutput } from '../output-format';
import { packageName } from '../pkg-name';
import { recordCliError } from '../telemetry/cli-error';

type SavedLoginCommand = 'login' | 'signup' | 'logout';

const GOALS: Record<SavedLoginCommand, string> = {
  login: 'log in',
  signup: 'sign up',
  logout: 'log out of your saved login',
};

/**
 * `login`, `signup`, and `logout` act on the saved login, so they can't run
 * with a token passed in `--token` or `VERCEL_TOKEN`. With one, startup never
 * loads the saved login, so `logout` would revoke the passed token and leave
 * the saved login in place. Returns the exit code (`2`) when a token was
 * passed, before any request or write, or `undefined` to go on.
 */
export function rejectPassedToken(
  client: Client,
  command: SavedLoginCommand
): number | undefined {
  const source = client.authConfig?.tokenSource;
  if (source !== 'flag' && source !== 'env') {
    return undefined;
  }

  const input = source === 'flag' ? '--token' : 'VERCEL_TOKEN';
  const consequence =
    command === 'logout'
      ? ' It would revoke that token and keep your saved login.'
      : '';
  const message = `Can't use ${input} with ${packageName} ${command}.${consequence}`;
  // The same command without the token: never `withGlobalFlags()`, which
  // would carry `--token` and its value into the suggestion.
  const argv = [packageName, command];
  const rerun = argv.join(' ');
  const instruction =
    source === 'flag'
      ? `To ${GOALS[command]}, run`
      : 'Unset VERCEL_TOKEN, then run';

  if (
    wantsMachineReadableOutput(undefined, client.argv) ||
    shouldEmitNonInteractiveCommandError(client)
  ) {
    writeAgentError(client, {
      status: AGENT_STATUS.ERROR,
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message,
      hint: `${instruction} ${rerun}.`,
      next: [
        {
          command: rerun,
          argv,
          ...(source === 'env' && { when: 'After unsetting VERCEL_TOKEN' }),
        },
      ],
    });
  } else {
    recordCliError({ code: AGENT_REASON.INVALID_ARGUMENTS });
    output.fatal(message);
    output.print(`\n  ${instruction}:\n    ${rerun}\n`);
  }
  return 2;
}
