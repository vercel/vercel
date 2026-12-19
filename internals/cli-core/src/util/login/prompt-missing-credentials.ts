import ciInfo from 'ci-info';
import login from '../../commands/login';
import output from '../../output-manager';
import type Client from '../client';
import getGlobalPathConfig from '../config/global-path';
import { printError } from '../error';
import hp from '../humanize-path';
import param from '../output/param';
import { getCommandName, getCommandNamePlain } from '../pkg-name';
import { wantsMachineReadableOutput } from '../output-format';
import { writeJsonError } from '../observability/jsonl';
import { AGENT_REASON } from '../agent-output-constants';
import { withGlobalFlags } from '../agent-output';
import {
  argvHasYes,
  argvRequestsNonInteractive,
} from '../agent/resolve-non-interactive';
import { TOKENS_URL } from '../error-recovery';

export default async function promptMissingCredentials(
  client: Client,
  onLoginError?: (error: unknown) => void
): Promise<number> {
  // `--json` never prompts, so a missing login is one error document on
  // stderr instead of the login flow or a human error.
  if (wantsMachineReadableOutput(undefined, client.argv)) {
    return writeJsonError(client, {
      status: 'error',
      reason: AGENT_REASON.LOGIN_REQUIRED,
      message: "You're not logged in.",
      // `login` does not need a TTY. It prints a URL and a code for a person to approve.
      hint: `Run \`${getCommandNamePlain('login')}\`. It prints a URL and a code. A person opens the URL to approve the login. Or set VERCEL_TOKEN or pass --token, then retry. Create a token at ${TOKENS_URL}.`,
      retryable: false,
      userActionRequired: true,
      next: [
        {
          command: withGlobalFlags(client, 'login'),
          when: 'To sign in; a person approves it in a browser',
        },
      ],
    });
  }

  const isTTY = process.stdout.isTTY;
  const isNonInteractive =
    client.nonInteractive ||
    argvRequestsNonInteractive(client.argv) ||
    argvHasYes(client.argv);
  // Piped stdin belongs to the requested command (a key for `kms import-key`,
  // a value for `env add`). Non-interactive runs (`--non-interactive`, `--yes`,
  // CI, or non-TTY stdin even for agents) must fail fast instead of hanging in
  // device OAuth polling.
  const hasInteractiveStdin = client.stdin.isTTY === true;
  if (
    !ciInfo.isCI &&
    !isNonInteractive &&
    hasInteractiveStdin &&
    (isTTY || client.isAgent)
  ) {
    output.log(
      isTTY
        ? 'No existing credentials found. Please log in:'
        : 'No existing credentials found. Starting login flow...'
    );
    try {
      const result = await login(client, { shouldParseArgs: false });
      if (result !== 0) {
        return result;
      }
    } catch (error) {
      printError(error);
      onLoginError?.(error);
      return 1;
    }
    output.debug(`Saved credentials in "${hp(getGlobalPathConfig())}"`);
    return 0;
  }
  output.prettyError({
    message:
      'No existing credentials found. Please run ' +
      `${getCommandName('login')} or pass ${param('--token')} (or set VERCEL_TOKEN)`,
    link: 'https://err.sh/vercel/no-credentials-found',
  });
  return 1;
}
