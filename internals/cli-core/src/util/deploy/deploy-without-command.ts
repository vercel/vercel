import { getPlatformEnv } from '@vercel/build-utils';
import { resolve } from 'node:path';
import {
  readGlobalConfigFile,
  writeGlobalConfigFile,
} from '@vercel/cli-config';
import output from '../../output-manager';
import { isInteractiveHumanRun } from '../agent/is-interactive-human-run';
import { canPromptOnTerminal } from '../can-prompt';
import type Client from '../client';
import { getConfigFilePath } from '../config/files';
import humanizePath from '../humanize-path';
import { printAlignedLabel } from '../output/print-aligned-label';
import { getCommandName } from '../pkg-name';
import { isPromptCanceledError } from '../input/prompt-cancellation';
import { hasLocalProjectLink } from '../projects/link';

/**
 * How bare `vercel` decided, recorded in telemetry as `deploy-without-command`.
 * `saved-*` follows an earlier answer, `asked-*` is this run's answer, and
 * `not-asked` deploys as before (CI, agents, no terminal, linked directory).
 */
export type DeployWithoutCommand =
  | 'asked-yes'
  | 'asked-no'
  | 'saved-yes'
  | 'saved-no'
  | 'not-asked'
  | 'canceled';

/** Whether a `resolveDeployWithoutCommand` result goes on to deploy. */
export function deploysWithoutCommand(answer: DeployWithoutCommand): boolean {
  return (
    answer === 'asked-yes' || answer === 'saved-yes' || answer === 'not-asked'
  );
}

/**
 * Decides what bare `vercel` (no command, path, or deploy option) does.
 *
 * Runs nobody is watching (CI, agents, scripts) always deploy. For a person at
 * a terminal the saved `deployWithoutCommand` preference wins. Without one, it
 * deploys as before, except in a directory that isn't linked yet: they're
 * asked once, before anything is uploaded, and the answer is saved so they're
 * never asked again. CI, agents, scripts, and linked directories never see
 * the question.
 */
export async function resolveDeployWithoutCommand(
  client: Client,
  cwd: string
): Promise<DeployWithoutCommand> {
  // Only a person at a terminal is asked, and only their runs follow the
  // saved answer. Everything else deploys as before, even after a saved no:
  // CI, agents, scripts, git hooks, and builds run with nobody watching, so a
  // saved no would turn their deploys into exit 0 runs that deployed nothing.
  // A detected agent counts as unattended even in a terminal: it would wait
  // on the question, and its answer would become the person's preference.
  if (
    !isInteractiveHumanRun(client, undefined) ||
    !canPromptOnTerminal(client)
  ) {
    return 'not-asked';
  }

  const saved = client.config.deployWithoutCommand;
  if (saved === true) {
    return 'saved-yes';
  }
  if (saved === false) {
    // Help follows. Say why, for a person who has forgotten their answer.
    output.log(
      `${getCommandName()} shows help because you chose not to deploy without a command. To deploy, run ${getCommandName('deploy')}.`
    );
    output.print(
      `  To change this, run ${getCommandName('version deploy-without-command enable')}.\n`
    );
    return 'saved-no';
  }

  if (await isLinked(client, cwd)) {
    return 'not-asked';
  }

  printAlignedLabel('Directory', humanizePath(cwd));
  client.shownDirectory = resolve(cwd);

  let deploy: boolean;
  try {
    // `confirm`'s yes and no, but anything else asks again: `confirm` would
    // take it as the default, and this answer is saved for every later run.
    const answer = await client.withEscapePromptCancellation(() =>
      client.input.text({
        message: `Upload and deploy this directory? All future ${getCommandName()} invocations will cause a deployment. (y/N)`,
        validate: value =>
          parseAnswer(value) !== undefined || 'Type y to deploy or n not to.',
      })
    );
    deploy = parseAnswer(answer) === true;
  } catch (err: unknown) {
    if (isPromptCanceledError(err)) {
      return 'canceled';
    }
    throw err;
  }

  if (!saveDeployWithoutCommand(client, deploy)) {
    output.warning(
      `Couldn't save your answer, so ${getCommandName()} will ask again next time.`
    );
    return deploy ? 'asked-yes' : 'asked-no';
  }

  const change = `To change this, run ${getCommandName(
    `version deploy-without-command ${deploy ? 'disable' : 'enable'}`
  )}.`;
  if (deploy) {
    output.log(
      `Saved. The ${getCommandName()} command can now be used for deploying.`
    );
    output.print(`  ${change}\n`);
    return 'asked-yes';
  }

  output.log(
    `Saved. ${getCommandName()} will show help. To deploy, run ${getCommandName('deploy')}.`
  );
  output.print(`  ${change}\n`);
  return 'asked-no';
}

/**
 * Saves only `deployWithoutCommand`, on top of the file as it is now, so a
 * change another process made while the question was open (`vercel switch`
 * in another tab) isn't overwritten by the config read at startup. Returns
 * false when the write fails; `client.config` has the new value either way.
 */
export function saveDeployWithoutCommand(
  client: Client,
  deploy: boolean
): boolean {
  client.config = { ...client.config, deployWithoutCommand: deploy };
  try {
    const path = getConfigFilePath();
    writeGlobalConfigFile(path, {
      ...readGlobalConfigFile(path),
      deployWithoutCommand: deploy,
    });
    return true;
  } catch (err: unknown) {
    output.debug(`Could not save deployWithoutCommand: ${err}`);
    return false;
  }
}

/**
 * Reads an answer the way `@inquirer/confirm` does (`y…` is yes, `n…` is no,
 * Enter is the default, no), but returns undefined for anything else.
 */
function parseAnswer(value: string): boolean | undefined {
  if (/^(y|yes)/i.test(value)) return true;
  if (/^(n|no)/i.test(value)) return false;
  if (value === '') return false;
  return undefined;
}

/**
 * A link file, or the `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID` pair that the
 * link flow treats as an explicit link (`setup-and-link.ts`).
 */
async function isLinked(client: Client, cwd: string): Promise<boolean> {
  if (getPlatformEnv('ORG_ID') && getPlatformEnv('PROJECT_ID')) {
    return true;
  }
  return hasLocalProjectLink(client, cwd);
}
