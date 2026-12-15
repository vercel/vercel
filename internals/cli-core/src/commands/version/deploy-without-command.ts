import chalk from 'chalk';
import output from '../../output-manager';
import type Client from '../../util/client';
import { saveDeployWithoutCommand } from '../../util/deploy/deploy-without-command';
import { getConfigFilePath } from '../../util/config/files';
import humanizePath from '../../util/humanize-path';
import {
  runWithJsonOutput,
  writeJsonResult,
  writeJsonUsageError,
} from '../../util/json-output';
import { getCommandName } from '../../util/pkg-name';
import type { VersionTelemetryClient } from '../../util/telemetry/commands/version';

const ACTIONS = ['status', 'enable', 'disable'] as const;

function isAction(value: string): value is (typeof ACTIONS)[number] {
  return (ACTIONS as readonly string[]).includes(value);
}

/**
 * `vc version deploy-without-command enable|disable|status`: change or show
 * the answer to bare `vercel`'s one-time question. `status` is the default.
 */
export default async function deployWithoutCommand(
  client: Client,
  args: string[],
  json: boolean,
  telemetry: VersionTelemetryClient
): Promise<number> {
  const action = args[0];

  if (action !== undefined && !isAction(action)) {
    const message = `Invalid argument "${action}". Usage: ${getCommandName('version deploy-without-command enable|disable|status')}`;
    if (json) {
      return writeJsonUsageError(client, new Error(message));
    }
    output.fatal(message);
    return 2;
  }

  // Tracked only after validation, so a mistyped action is never recorded.
  telemetry.trackCliSubcommandDeployWithoutCommandAction(
    action ?? 'status',
    action ?? 'default'
  );

  if (json) {
    return runWithJsonOutput(client, async () => run(client, action, true));
  }
  return run(client, action, false);
}

async function run(
  client: Client,
  action: string | undefined,
  json: boolean
): Promise<number> {
  const saved = client.config.deployWithoutCommand;

  if (!action || action === 'status') {
    if (json) {
      return writeJsonResult(client, { deployWithoutCommand: saved ?? null });
    }
    client.stdout.write(`${describe(saved)}\n`);
    return 0;
  }

  const deploy = action === 'enable';
  if (saved === deploy) {
    if (json) {
      return writeJsonResult(client, {
        deployWithoutCommand: deploy,
        outcome: 'unchanged',
      });
    }
    output.print(`  ${describe(deploy, 'already')}\n`);
    return 0;
  }

  if (!saveDeployWithoutCommand(client, deploy)) {
    output.fatal(
      `Couldn't save the setting to ${humanizePath(getConfigFilePath())}. Check that the file can be written, then try again.`
    );
    return 1;
  }

  if (json) {
    return writeJsonResult(client, {
      deployWithoutCommand: deploy,
      outcome: deploy ? 'enabled' : 'disabled',
    });
  }
  output.print(`${chalk.green('✓')} ${describe(deploy, 'now')}\n`);
  if (!deploy) {
    output.print(`  To deploy, run ${getCommandName('deploy')}.\n`);
  }
  return 0;
}

/** What bare `vercel` does with this saved answer, as a sentence. */
function describe(
  saved: boolean | undefined,
  when?: 'already' | 'now'
): string {
  const bare = `${getCommandName()} with no command`;
  const adverb = when ? `${when} ` : '';
  if (saved === undefined) {
    return `${bare} asks once before it deploys a directory that isn't linked.`;
  }
  return saved
    ? `${bare} ${adverb}deploys without asking.`
    : `${bare} ${adverb}shows help instead of deploying.`;
}
