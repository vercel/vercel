import type Client from '../client';
import output from '../../output-manager';
import { createSignInWelcome } from '../output/sign-in-welcome';
import type { SignInWelcomeLayout } from '../output/sign-in-welcome';
import stripAnsi from 'strip-ansi';
import { parseArguments } from '../get-args';
import type { WelcomeColors } from './welcome-theme';
import { isGuidanceEnabled } from '../guidance/is-enabled';
import { isInteractiveHumanRun } from '../agent/is-interactive-human-run';
import { markOnboardingSeen } from '../config/mark-onboarding-seen';
import { countRows } from '../output/wait';

function isInteractiveHumanSignIn(client: Client): boolean {
  let command: string | undefined;
  try {
    command = parseArguments(client.argv.slice(2), {}, { permissive: true })
      .args[0];
  } catch {
    return false;
  }
  return (
    isInteractiveHumanRun(client, command, { allowAgentOverride: true }) &&
    output.stream === client.stderr &&
    (!output.spinnersHidden || client.isAgent || usePlainSignInWait()) &&
    !output.debugEnabled
  );
}

function isUnseen(
  client: Client,
  key: 'loginWelcomeSeen' | 'loginIntroductionSeen'
): boolean {
  // Startup marks a newly created config explicitly. Missing flags in an
  // older profile must not turn a re-login into first-run onboarding.
  return (
    client.config[key] === false ||
    (client.config[key] === undefined && client.config.usedBefore === false)
  );
}

export function canShowSignInIntroduction(client: Client): boolean {
  return (
    !client.isAgent &&
    isInteractiveHumanSignIn(client) &&
    isUnseen(client, 'loginIntroductionSeen') &&
    isGuidanceEnabled(client, undefined, true)
  );
}

export function canShowSignInWelcome(client: Client): boolean {
  return (
    isInteractiveHumanSignIn(client) &&
    isUnseen(client, 'loginWelcomeSeen') &&
    !output.colorDisabled &&
    !process.env.NO_COLOR &&
    process.env.FORCE_COLOR !== '0' &&
    process.env.TERM !== 'dumb' &&
    !usePlainSignInWait() &&
    client.stderr.columns >= 31 &&
    client.stderr.rows >= 16
  );
}

/** Measure the owned rows; the renderer reserves them only if it actually appears. */
export function reserveSignInWelcome(
  client: Client,
  instructions: string
): SignInWelcomeLayout | undefined {
  if (!canShowSignInWelcome(client)) return;
  const text = '\n  ' + instructions.trim() + '\n\n';
  const visible = stripAnsi(text);
  // Keep the ordinary flow for wide/custom text rather than guessing its
  // terminal-cell width and risking cursor corruption.
  if (/[^\x20-\x7e\n]/.test(visible)) return;
  const { columns, rows } = client.stderr;
  const footerRows = countRows(visible.slice(0, -1), columns);
  if (9 + footerRows >= rows) return;
  return { footerRows, columns, rows, instructions: text };
}

export function startSignInWelcome(
  client: Client,
  closeInputOnSignal?: () => void | Promise<void>,
  colors?: () => WelcomeColors | undefined,
  onShown?: () => void,
  layout?: SignInWelcomeLayout
) {
  if (!canShowSignInWelcome(client)) return null;
  if (
    layout &&
    (layout.columns !== client.stderr.columns ||
      layout.rows !== client.stderr.rows)
  )
    return null;
  try {
    const welcome = createSignInWelcome(
      output.stream,
      closeInputOnSignal,
      colors,
      onShown,
      layout
    );
    output.registerSpinner(welcome.stop);
    return welcome;
  } catch {
    return null;
  }
}

export function usePlainSignInWait(): boolean {
  return (
    process.env.NO_MOTION === '1' ||
    process.env.REDUCE_MOTION === '1' ||
    process.env.VERCEL_ACCESSIBLE === '1'
  );
}

export function markSignInWelcomeSeen(client: Client): void {
  markOnboardingSeen(client, 'loginWelcomeSeen');
}

export function markSignInIntroductionSeen(client: Client): void {
  markOnboardingSeen(client, 'loginIntroductionSeen');
}
