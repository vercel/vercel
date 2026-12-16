import type Client from '../../util/client';
import output from '../../output-manager';
import { buildCommandWithGlobalFlags } from '../../util/agent-output';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { canPrompt } from '../../util/can-prompt';
import { isAPIError } from '../../util/errors-ts';
import { isArgumentError, parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import {
  configUpdateFrom,
  getPageIntegrityConfig,
  updatePageIntegrityConfig,
} from '../../util/page-integrity/api';
import { row } from '../../util/page-integrity/detail';
import {
  formatBlocking,
  getPageIntegrityEnabledState,
} from '../../util/page-integrity/format';
import type { PageIntegrityConfig } from '../../util/page-integrity/types';
import { PageIntegrityTelemetryClient } from '../../util/telemetry/commands/page-integrity';
import { disableCommand } from './command';
import {
  type PageIntegrityProject,
  pageIntegrityActionRequired,
  pageIntegrityApiError,
  pageIntegrityChangedWhileWaiting,
  pageIntegrityConfigWriteError,
  pageIntegrityError,
  pageIntegrityNotAvailable,
  printProjectIdentifier,
  resolvePageIntegrityProject,
  statusNext,
} from './shared';

const help = 'vercel page-integrity disable --help';
const failureMessage = "Couldn't disable page integrity monitoring.";

/**
 * `vercel page-integrity disable`. `typed` is the word the user typed for the
 * subcommand, and `positionals` are the arguments after it.
 */
export default async function disable(
  client: Client,
  json: boolean,
  typed: string,
  positionals: string[]
): Promise<number> {
  let parsed;
  try {
    parsed = parseArguments(
      client.argv.slice(2),
      getFlagsSpecification(disableCommand.options)
    );
  } catch (error) {
    if (!isArgumentError(error)) throw error;
    return usageError(client, json, error.message);
  }
  const { flags } = parsed;
  if (positionals.length > 0) {
    return usageError(
      client,
      json,
      'Page Integrity disable does not accept positional arguments.'
    );
  }

  const telemetry = new PageIntegrityTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackCliSubcommandDisable(typed);
  telemetry.trackCliFlagYes(flags['--yes']);
  telemetry.trackCliFlagJson(flags['--json']);
  telemetry.trackCliOptionProject(flags['--project']);

  const project = await resolvePageIntegrityProject(client, {
    json,
    project: flags['--project'],
    helpCommand: help,
  });
  if (typeof project === 'number') return project;

  const readConfig = async (): Promise<PageIntegrityConfig | number> => {
    try {
      const result = await getPageIntegrityConfig(client, project.target);
      if (!result.available) {
        output.stopSpinner();
        return pageIntegrityNotAvailable(client, json, result.apiMessage);
      }
      return result.config;
    } catch (error) {
      return pageIntegrityApiError(client, json, failureMessage, error);
    }
  };

  if (!json) output.spinner('Fetching Page Integrity settings…');
  let config = await readConfig();
  if (typeof config === 'number') return config;
  output.stopSpinner();

  // The project's flag counts too. If it's still on after the config was
  // turned off, the write below is what turns it off.
  if (!config.enabled && !project.flagEnabled) {
    return alreadyDisabled(client, json, project, config);
  }

  const yes = Boolean(flags['--yes']);
  if (!yes) {
    const confirmed = await confirmDisable(client, json, project, config);
    if (confirmed !== true) return confirmed;
    // The prompt can stay open for any length of time. Reading the config
    // again keeps the write from undoing a change made while it was open.
    const latest = await readConfig();
    if (typeof latest === 'number') return latest;
    if (previewOf(latest) !== previewOf(config)) {
      return pageIntegrityChangedWhileWaiting(client, json);
    }
    config = latest;
  }

  if (!json) output.spinner('Disabling page integrity monitoring…');
  let saved: PageIntegrityConfig;
  try {
    // The API won't keep blocking on while monitoring is off. The paths stay
    // saved so `enable` can turn monitoring back on with them.
    saved = await updatePageIntegrityConfig(
      client,
      project.target,
      configUpdateFrom(config, {
        enabled: false,
        mode: 'report-only',
        enforcePercentage: 0,
      })
    );
  } catch (error) {
    output.stopSpinner();
    if (isAPIError(error) && error.status === 404) {
      return pageIntegrityNotAvailable(
        client,
        json,
        error.serverMessage || undefined
      );
    }
    return pageIntegrityConfigWriteError(client, json, {
      failureMessage,
      action: 'disabling',
      fromArgs: false,
      error,
    });
  }
  output.stopSpinner();

  if (json) {
    client.stdout.write(
      `${JSON.stringify({
        configuration: getPageIntegrityEnabledState(saved),
        outcome: 'disabled',
        next: [statusNext(client)],
      })}\n`
    );
    return 0;
  }
  // Without --yes, the preview already showed the project.
  if (yes) output.print(`${row('Project', project.displayName)}\n\n`);
  printAlignedLabel('Disabled', 'page integrity monitoring', { gutter: '✓' });
  output.print(`${row('Blocking', 'Disabled')}\n`);
  printProjectIdentifier(client, project);
  return 0;
}

function alreadyDisabled(
  client: Client,
  json: boolean,
  project: PageIntegrityProject,
  config: PageIntegrityConfig
): number {
  if (json) {
    client.stdout.write(
      `${JSON.stringify({
        configuration: getPageIntegrityEnabledState(config),
        outcome: 'unchanged',
        next: [statusNext(client)],
      })}\n`
    );
    return 0;
  }
  output.print(
    `  Page integrity monitoring is already disabled for ${project.displayName}.\n`
  );
  printProjectIdentifier(client, project);
  return 0;
}

/**
 * Says what turning it off does, then asks. Non-interactive runs need
 * `--yes`. Returns true to go ahead, or an exit code.
 */
async function confirmDisable(
  client: Client,
  json: boolean,
  project: PageIntegrityProject,
  config: PageIntegrityConfig
): Promise<true | number> {
  if (!canPrompt(client)) {
    return pageIntegrityActionRequired(
      client,
      json,
      {
        reason: AGENT_REASON.CONFIRMATION_REQUIRED,
        message:
          "Can't disable page integrity monitoring without confirmation in non-interactive mode. Pass --yes to confirm.",
        next: [
          {
            command: buildCommandWithGlobalFlags(
              client.argv,
              'page-integrity disable --yes',
              undefined,
              { preserveProject: true, excludeFlags: ['--yes', '-y'] }
            ),
            when: 'Disable without a prompt',
          },
        ],
      },
      2
    );
  }

  output.print(`${row('Project', project.displayName)}\n\n`);
  const count = config.enabledForPaths.length;
  const state = getPageIntegrityEnabledState(config);
  // An old config can be on with no paths.
  if (count > 0) {
    output.print(
      `  Stops monitoring ${count} ${count === 1 ? 'path' : 'paths'}.\n`
    );
  }
  output.print(
    '  New scripts, headers, and connections are no longer recorded.\n'
  );
  if (state.blocking.enabled) {
    output.print(`  Turns off blocking (now ${describeBlocking(config)}).\n`);
  }
  output.print('  The inventory and its approvals are kept.\n');
  if (
    !(await client.input.confirm('Disable page integrity monitoring?', false))
  ) {
    output.log('Canceled');
    // cli-ux: declining a confirmation the operation needs exits 130.
    return 130;
  }
  output.print('\n');
  return true;
}

// What the confirmation showed. The user agreed to turn off exactly this.
function previewOf(config: PageIntegrityConfig): string {
  return [
    config.enabled,
    config.enabledForPaths.length,
    formatBlocking(getPageIntegrityEnabledState(config)),
  ].join();
}

// `formatBlocking` reads as a status ("Enabled", "50% non-production"). In
// the middle of a sentence it starts lowercase.
function describeBlocking(config: PageIntegrityConfig): string {
  const text = formatBlocking(getPageIntegrityEnabledState(config));
  return text.charAt(0).toLowerCase() + text.slice(1);
}

function usageError(client: Client, json: boolean, message: string): number {
  return pageIntegrityError(
    client,
    json,
    {
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message,
      next: [{ command: help }],
    },
    2
  );
}
