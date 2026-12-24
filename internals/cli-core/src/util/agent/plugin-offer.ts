import { homedir } from 'node:os';
import type Client from '../client';
import output from '../../output-manager';
import { parseArguments } from '../get-args';
import { isPromptCanceledError } from '../input/prompt-cancellation';
import { isInteractiveHumanRun } from './is-interactive-human-run';
import { markOnboardingSeen } from '../config/mark-onboarding-seen';
import { getCommandName } from '../pkg-name';
import { PluginOfferTelemetryClient } from '../telemetry/plugin-offer';
import { claudeCode } from '../ai-gateway/coding-agents/agents/claude-code';
import { codex } from '../ai-gateway/coding-agents/agents/codex';
import {
  getSavedPluginAnswer,
  hasClaudeVercelPlugin,
  savePluginAnswer,
  setupVercelPlugin,
} from './auto-install-agentic';
import { hasCodexVercelPlugin, setupCodexPlugin } from './setup-codex-plugin';

/** Long enough to answer, short enough that an unattended run moves on. */
export const PLUGIN_OFFER_TIMEOUT_MS = 30_000;

/** How long to read and drop keys typed while the command ran. */
const TYPE_AHEAD_WINDOW_MS = 50;

interface PluginSetup {
  agent: 'claude-code' | 'codex';
  setup: typeof setupVercelPlugin;
}

/**
 * Offers the Vercel plugin once, after a first-time user's first successful
 * interactive command. Runs that can't prompt (agents, CI, scripts, `--json`)
 * skip it and leave the offer for that first interactive run, so they never
 * wait on a prompt. An unanswered prompt is skipped after
 * `PLUGIN_OFFER_TIMEOUT_MS`, for a harness that gives the CLI a terminal
 * without identifying itself as an agent.
 */
export async function offerVercelPluginToNewUser(
  client: Client,
  exitCode: number | undefined,
  command: string | undefined
): Promise<void> {
  if (
    client.config.usedBefore !== false ||
    exitCode !== 0 ||
    // Help and `--version` finish without running a command, except for
    // commands that render their own help, so check the flags too.
    !command ||
    client.argv.includes('--help') ||
    client.argv.includes('-h') ||
    isPull(client, command) ||
    !isInteractiveHumanRun(client, command)
  ) {
    return;
  }

  markOnboardingSeen(client, 'usedBefore');
  // Setup is explicit; login has its own onboarding and must not add a prompt.
  if (
    command === 'setup' ||
    command === 'login' ||
    (await getSavedPluginAnswer(client)) !== undefined
  ) {
    return;
  }

  const home = homedir();
  const setups = await getSetupsForMissingPlugins(home);
  if (setups.length === 0) {
    return;
  }

  // The run's telemetry was saved before the offer, so send the offer's
  // events on their own.
  const store = client.telemetryEventStore;
  store.reset();
  const telemetry = new PluginOfferTelemetryClient({ opts: { store } });
  let canceled = false;
  try {
    canceled = await offerAndInstall(client, setups, home, telemetry);
  } finally {
    await store.save();
  }
  if (canceled) {
    process.exit(130);
  }
}

/** Returns true when the user canceled the prompt. */
async function offerAndInstall(
  client: Client,
  setups: PluginSetup[],
  home: string,
  telemetry: PluginOfferTelemetryClient
): Promise<boolean> {
  await discardTypeAhead(client);
  output.print('\n');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PLUGIN_OFFER_TIMEOUT_MS);
  // Ctrl+C can close the prompt without settling it, so the timer must not
  // keep the CLI running.
  timer.unref();
  // Without a listener of its own, Ctrl+C ends the CLI before the offer's
  // events are saved.
  let interrupted = false;
  const onSigint = () => {
    interrupted = true;
    controller.abort();
  };
  process.on('SIGINT', onSigint);
  let accepted: boolean;
  try {
    accepted = await client.input.confirm(
      'Install Vercel Plugin for coding agents?',
      true,
      { signal: controller.signal }
    );
  } catch (err) {
    if (interrupted || isPromptCanceledError(err)) {
      telemetry.trackPluginOffer('canceled');
      return true;
    }
    if (controller.signal.aborted) {
      telemetry.trackPluginOffer('timed_out');
      output.log(
        `No answer after ${PLUGIN_OFFER_TIMEOUT_MS / 1000} seconds. Run ${getCommandName('setup plugin')} to install it later.`
      );
      return false;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    process.off('SIGINT', onSigint);
  }

  telemetry.trackPluginOffer(accepted ? 'accepted' : 'declined');
  await savePluginAnswer(client, accepted);
  if (!accepted) {
    return false;
  }

  for (const { agent, setup } of setups) {
    const result = await setup(client, {
      yes: true,
      dryRun: false,
      canPrompt: false,
      home,
    });
    telemetry.trackPluginInstall(agent, result.status);
    output.print(`  ${result.message}\n`);
  }
  return false;
}

/**
 * Drops keys typed while the command ran. The terminal buffers them and the
 * prompt would read them, so a stray Enter would accept the default and
 * install plugins without the user choosing to.
 */
async function discardTypeAhead(client: Client): Promise<void> {
  const { stdin } = client;
  const wasRaw = stdin.isRaw === true;
  // Raw mode also releases a partly typed line.
  stdin.setRawMode?.(true);
  const discard = () => {};
  stdin.on('data', discard);
  stdin.resume();
  await new Promise(resolve => setTimeout(resolve, TYPE_AHEAD_WINDOW_MS));
  stdin.off('data', discard);
  stdin.pause();
  stdin.setRawMode?.(wasRaw);
}

// `vercel pull` and `vercel env pull` run in setup scripts, often in a
// terminal, where the offer would wait for an answer.
function isPull(client: Client, command: string): boolean {
  return (
    command === 'pull' ||
    (command === 'env' &&
      parseArguments(client.argv, {}, { permissive: true }).args[3] === 'pull')
  );
}

/**
 * Reads each agent's config files instead of running `claude` or `codex`, so
 * the offer never holds up the exit of the command the user ran. A wrong
 * guess only means an extra offer: setup asks the agent before installing and
 * reports a plugin that is already there.
 */
async function getSetupsForMissingPlugins(
  home: string
): Promise<PluginSetup[]> {
  const [claudeMissing, codexMissing] = await Promise.all([
    (async () =>
      (await claudeCode.detect(home)) &&
      !(await hasClaudeVercelPlugin(home)))(),
    (async () =>
      (await codex.detect(home)) && !(await hasCodexVercelPlugin(home)))(),
  ]);
  const setups: PluginSetup[] = [];
  if (claudeMissing)
    setups.push({ agent: 'claude-code', setup: setupVercelPlugin });
  if (codexMissing) setups.push({ agent: 'codex', setup: setupCodexPlugin });
  return setups;
}
