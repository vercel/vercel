import ciInfo from 'ci-info';
import {
  readGlobalConfigFile,
  writeGlobalConfigFile,
} from '@vercel/cli-config';
import type { User } from '@vercel-internals/types';
import type Client from '../client';
import output from '../../output-manager';
import getUser from '../get-user';
import { getConfigFilePath } from '../config/files';
import { isGuidanceEnabled } from '../guidance/is-enabled';
import { isInteractiveHumanRun } from '../agent/is-interactive-human-run';
import { wantsMachineReadableOutput } from '../output-format';

export const MFA_REMINDER_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;

export const MFA_SETUP_URL =
  'https://vercel.com/account/settings/authentication?setup=authenticator';

const MFA_REMINDER_COMMANDS: ReadonlySet<string> = new Set([
  'deploy',
  'login',
  'logout',
]);

// logout deletes the token, so look the user up before it runs.
const LOOKUP_BEFORE_COMMAND: ReadonlySet<string> = new Set(['logout']);

export interface MfaReminderState {
  command: string;
  userBeforeCommand?: User;
}

export async function prepareMfaReminder(
  client: Client,
  command: string | undefined
): Promise<MfaReminderState | undefined> {
  if (!command) return;
  const isFirstRun = client.config.usedBefore === false;
  if (!MFA_REMINDER_COMMANDS.has(command) && !isFirstRun) return;
  if (!canShowMfaReminder(client, command) || !isMfaReminderDue(client)) {
    return;
  }

  if (!LOOKUP_BEFORE_COMMAND.has(command)) {
    return { command };
  }
  if (!client.authConfig.token) return;
  return { command, userBeforeCommand: await lookUpUser(client) };
}

export async function showMfaReminder(
  client: Client,
  state: MfaReminderState | undefined,
  exitCode: number | undefined
): Promise<void> {
  if (!state || exitCode !== 0) return;

  let user = state.userBeforeCommand;
  if (!LOOKUP_BEFORE_COMMAND.has(state.command)) {
    // login may create the token.
    if (!client.authConfig.token) return;
    user = await lookUpUser(client);
  }

  recordMfaReminderCheck(client);
  if (!user || user.mfa?.enabled) return;

  const lines = [
    'Help protect your Vercel account from unauthorized access with two-factor authentication (2FA).',
    MFA_SETUP_URL,
  ];
  if (client.isAgent) {
    lines.push(
      'The account owner must enable 2FA in a browser. Give this link to the user.'
    );
  }
  output.print('\n');
  output.warning(lines.join('\n'));
}

function canShowMfaReminder(client: Client, command: string): boolean {
  if (!isGuidanceEnabled(client, undefined, true)) return false;
  if (client.argv.includes('--help') || client.argv.includes('-h')) {
    return false;
  }
  if (isInteractiveHumanRun(client, command)) return true;
  return (
    client.isAgent &&
    !ciInfo.isCI &&
    !wantsMachineReadableOutput(command, client.argv)
  );
}

function isMfaReminderDue(client: Client): boolean {
  const checkedAt = client.config.mfaReminderCheckedAt;
  if (typeof checkedAt !== 'number') return true;
  const elapsed = Date.now() - checkedAt;
  // elapsed < 0: the clock moved back.
  return elapsed < 0 || elapsed >= MFA_REMINDER_INTERVAL_MS;
}

async function lookUpUser(client: Client): Promise<User | undefined> {
  try {
    return await getUser(client);
  } catch (err: unknown) {
    output.debug(`2FA reminder: user lookup failed: ${err}`);
    return undefined;
  }
}

// Runs even when the lookup fails, so app tokens don't hit /v2/user every run.
function recordMfaReminderCheck(client: Client): void {
  const now = Date.now();
  client.config.mfaReminderCheckedAt = now;
  try {
    const path = getConfigFilePath();
    writeGlobalConfigFile(path, {
      ...readGlobalConfigFile(path),
      mfaReminderCheckedAt: now,
    });
  } catch {
    output.debug('Could not save mfaReminderCheckedAt.');
  }
}
