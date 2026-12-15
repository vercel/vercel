import chalk from 'chalk';
import type Client from '../../util/client';
import output from '../../output-manager';
import { buildCommandWithGlobalFlags } from '../../util/agent-output';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { canPrompt } from '../../util/can-prompt';
import { isAPIError } from '../../util/errors-ts';
import { isArgumentError, parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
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
import { parsePathFlags } from '../../util/page-integrity/paths';
import type {
  PageIntegrityConfig,
  PageIntegrityConfigUpdate,
  PageIntegrityPathPattern,
} from '../../util/page-integrity/types';
import { printNextPageCommand } from '../../util/pagination';
import { isGuidanceEnabled } from '../../util/guidance/is-enabled';
import { PageIntegrityTelemetryClient } from '../../util/telemetry/commands/page-integrity';
import { enableCommand } from './command';
import {
  isPriorityProjectRefusal,
  type PageIntegrityProject,
  pageIntegrityActionRequired,
  pageIntegrityApiError,
  pageIntegrityChangedWhileWaiting,
  pageIntegrityConfigWriteError,
  pageIntegrityError,
  pageIntegrityNotAvailable,
  pageIntegrityPriorityRequired,
  printProjectIdentifier,
  resolvePageIntegrityProject,
  statusNext,
} from './shared';

const help = 'vercel page-integrity enable --help';
const failureMessage = "Couldn't enable page integrity monitoring.";
const MAX_LISTED_PATHS = 5;

/**
 * `vercel page-integrity enable`. `typed` is the word the user typed for the
 * subcommand, and `positionals` are the arguments after it.
 */
export default async function enable(
  client: Client,
  json: boolean,
  typed: string,
  positionals: string[]
): Promise<number> {
  let parsed;
  try {
    parsed = parseArguments(
      client.argv.slice(2),
      getFlagsSpecification(enableCommand.options)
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
      'Page Integrity enable does not accept positional arguments. Pass paths with --path, --exact, or --regex.'
    );
  }
  const requested = parsePathFlags(flags);
  if ('error' in requested) return usageError(client, json, requested.error);

  const telemetry = new PageIntegrityTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackCliSubcommandEnable(typed);
  telemetry.trackCliOptionPath(flags['--path']);
  telemetry.trackCliOptionExact(flags['--exact']);
  telemetry.trackCliOptionRegex(flags['--regex']);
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

  // An old config can be on with no paths. `status` shows that as off, so it
  // counts as off here too.
  const monitoring = config.enabled && config.enabledForPaths.length > 0;
  if (monitoring) {
    if (
      requested.paths.length > 0 &&
      !samePaths(requested.paths, config.enabledForPaths)
    ) {
      output.stopSpinner();
      return pathsNotApplied(client, json, config);
    }
    if (project.flagEnabled) {
      output.stopSpinner();
      return alreadyEnabled(client, json, project, config);
    }
  }

  // When the config is on but the project's flag is off, nothing is being
  // monitored. Sending the config back unchanged makes the API set the flag.
  let changes: Partial<PageIntegrityConfigUpdate> = {};
  if (!monitoring) {
    let paths = requested.paths;
    if (paths.length === 0) {
      output.stopSpinner();
      if (config.enabledForPaths.length === 0) {
        return usageError(
          client,
          json,
          'Pass at least one --path, --exact, or --regex to monitor.'
        );
      }
      const yes = Boolean(flags['--yes']);
      const confirmed = await confirmSavedPaths(
        client,
        json,
        project,
        config.enabledForPaths,
        yes
      );
      if (confirmed !== true) return confirmed;
      paths = config.enabledForPaths;
      if (!yes) {
        // The prompt can stay open for any length of time. Reading the config
        // again keeps the write from undoing a change made while it was open.
        const latest = await readConfig();
        if (typeof latest === 'number') return latest;
        if (
          latest.enabled !== config.enabled ||
          !samePaths(latest.enabledForPaths, paths)
        ) {
          return pageIntegrityChangedWhileWaiting(client, json);
        }
        config = latest;
      }
    }
    // enforcePercentage is 0 because blocking stays off, which is also what
    // the dashboard sends whenever blocking is off.
    changes = {
      enabled: true,
      mode: 'report-only',
      enabledForPaths: paths,
      enforcePercentage: 0,
    };
  }

  if (!json) output.spinner('Enabling page integrity monitoring…');
  let saved: PageIntegrityConfig;
  try {
    // A concurrent change between the read and this write is lost, as it is
    // in the dashboard.
    saved = await updatePageIntegrityConfig(
      client,
      project.target,
      configUpdateFrom(config, changes)
    );
  } catch (error) {
    return writeError(
      client,
      json,
      project,
      !monitoring && requested.paths.length > 0,
      error
    );
  }
  output.stopSpinner();

  const statusCommand = buildCommandWithGlobalFlags(
    client.argv,
    'page-integrity status',
    undefined,
    { preserveProject: true, excludeFlags: ['--yes', '-y'] }
  );
  const statusHint = 'See what it finds once traffic arrives';
  if (json) {
    client.stdout.write(
      `${JSON.stringify({
        configuration: getPageIntegrityEnabledState(saved),
        outcome: 'enabled',
        next: [{ command: statusCommand, when: statusHint }],
      })}\n`
    );
    return 0;
  }
  output.print(`${row('Project', project.displayName)}\n\n`);
  printAlignedLabel('Enabled', 'page integrity monitoring', { gutter: '✓' });
  output.print(`${row('Paths', formatPaths(saved.enabledForPaths))}\n`);
  // cli-ux: a list cut off at 5 ends with the command that shows all of it.
  if (saved.enabledForPaths.length > MAX_LISTED_PATHS) {
    const allPaths = buildCommandWithGlobalFlags(
      client.argv,
      'page-integrity status --json',
      undefined,
      { preserveProject: true, excludeFlags: ['--yes', '-y'] }
    );
    output.print(`${row('', chalk.cyan(allPaths))}\n`);
  }
  const state = getPageIntegrityEnabledState(saved);
  const blocking = state.blocking.enabled
    ? formatBlocking(state)
    : 'Disabled (resources are recorded, not blocked)';
  output.print(`${row('Blocking', blocking)}\n`);
  if (isGuidanceEnabled(client, undefined, true)) {
    output.print('\n');
    printNextPageCommand(statusCommand, statusHint);
  }
  printProjectIdentifier(client, project);
  return 0;
}

function alreadyEnabled(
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
  const count = config.enabledForPaths.length;
  output.print(
    `  Page integrity monitoring is already enabled for ${project.displayName} (${count} ${count === 1 ? 'path' : 'paths'}).\n`
  );
  printProjectIdentifier(client, project);
  return 0;
}

// `enable` doesn't change the paths of a project that's already monitored.
// Exiting 0 here would let a script go on as if its paths were in place.
function pathsNotApplied(
  client: Client,
  json: boolean,
  config: PageIntegrityConfig
): number {
  return pageIntegrityError(
    client,
    json,
    {
      reason: AGENT_REASON.PATHS_NOT_APPLIED,
      message:
        "Can't enable page integrity monitoring with these paths. Monitoring is already enabled with different paths.",
      data: { paths: config.enabledForPaths },
      next: [statusNext(client, 'See the monitored paths')],
    },
    1
  );
}

/**
 * Turning monitoring back on with no paths reuses the saved ones, which the
 * user didn't type, so they're shown and confirmed first. `--yes` is consent
 * to reuse them in every mode. Without it, non-interactive runs stop and say
 * how to go on. Returns true to go ahead, or an exit code.
 */
async function confirmSavedPaths(
  client: Client,
  json: boolean,
  project: PageIntegrityProject,
  paths: PageIntegrityPathPattern[],
  yes: boolean
): Promise<true | number> {
  if (yes) return true;
  if (!canPrompt(client)) {
    if (!json) {
      output.print('  Paths saved from when monitoring was last on:\n');
      printSavedPaths(paths);
    }
    // The saved paths are text anyone on the team can edit, so they go in
    // `data` and stay out of the message and the suggested command.
    return pageIntegrityActionRequired(
      client,
      json,
      {
        reason: AGENT_REASON.MISSING_ARGUMENTS,
        message:
          'Pass --path, --exact, or --regex to choose what to monitor, or --yes to reuse the saved paths.',
        data: { paths },
        next: [
          {
            command: buildCommandWithGlobalFlags(
              client.argv,
              'page-integrity enable --yes',
              undefined,
              { preserveProject: true, excludeFlags: ['--yes', '-y'] }
            ),
            when: 'Reuse the saved paths',
          },
        ],
      },
      2
    );
  }

  // Every saved path is listed, not just the first 5, because the user is
  // confirming exactly these and no other command shows them while
  // monitoring is off.
  const count = paths.length;
  output.print(
    `  Enabling page integrity for ${project.displayName}, reusing the ${count === 1 ? 'path' : `${count} paths`} saved from when monitoring was last on:\n`
  );
  printSavedPaths(paths);
  output.print(
    '  New scripts, headers, and connections will be recorded, not blocked.\n\n'
  );
  if (
    !(await client.input.confirm('Enable page integrity monitoring?', false))
  ) {
    output.log('Canceled');
    // cli-ux: declining a confirmation the operation needs exits 130.
    return 130;
  }
  return true;
}

function writeError(
  client: Client,
  json: boolean,
  project: PageIntegrityProject,
  fromArgs: boolean,
  error: unknown
): number {
  output.stopSpinner();
  if (isAPIError(error) && error.status === 404) {
    return pageIntegrityNotAvailable(
      client,
      json,
      error.serverMessage || undefined
    );
  }
  if (isPriorityProjectRefusal(error)) {
    return pageIntegrityPriorityRequired(client, json, project);
  }
  return pageIntegrityConfigWriteError(client, json, {
    failureMessage,
    action: 'enabling',
    fromArgs,
    error,
  });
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

function formatPaths(paths: PageIntegrityPathPattern[]): string {
  const listed = paths
    .slice(0, MAX_LISTED_PATHS)
    .map(path => remoteText(path.value))
    .join(', ');
  const hidden = paths.length - MAX_LISTED_PATHS;
  return hidden > 0 ? `${listed} and ${hidden} more` : listed;
}

function printSavedPaths(paths: PageIntegrityPathPattern[]): void {
  const labels: Record<string, string> = {
    equals: ' (exact)',
    regex: ' (regex)',
  };
  for (const path of paths) {
    output.print(`    ${remoteText(path.value)}${labels[path.match] ?? ''}\n`);
  }
}

// Order doesn't matter, so passing the stored paths again isn't a change.
function samePaths(
  a: PageIntegrityPathPattern[],
  b: PageIntegrityPathPattern[]
): boolean {
  const key = (path: PageIntegrityPathPattern) => `${path.match} ${path.value}`;
  const stored = new Set(b.map(key));
  return a.length === b.length && a.every(path => stored.has(key(path)));
}
