import chalk from 'chalk';
import type Client from '../../util/client';
import type { Project } from '@vercel-internals/types';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { canPrompt } from '../../util/can-prompt';
import { getCommandName, getCommandNamePlain } from '../../util/pkg-name';
import { getGlobalFlagsFromArgs } from '../../util/arg-common';
import {
  exitWithNonInteractiveError,
  outputAgentError,
  type ExitWithNonInteractiveErrorVariant,
} from '../../util/agent-output';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import {
  buySpeedInsightsPlusSubcommand,
  cancelSpeedInsightsPlusSubcommand,
  speedInsightsSubcommand,
} from './command';
import { validateJsonOutput } from '../../util/output-format';
import { runWithJsonOutput, writeJsonResult } from '../../util/json-output';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { warnDeprecatedSubcommand } from '../../util/warn-deprecated-subcommand';
import output from '../../output-manager';
import { resolveAddonProject } from '../../util/projects/addon-target';
import getProjectByCwdOrLink from '../../util/projects/get-project-by-cwd-or-link';
import {
  addonFailureResult,
  ProjectAddonTelemetryClient,
} from '../../util/telemetry/commands/project/addon';
import {
  projectNextStep,
  resolveProjectScope,
} from '../../util/projects/project-scope-args';

const ADDON = 'speed-insights-plus';
const BUY_COMMAND = `project buy ${ADDON}`;
const CANCEL_COMMAND = `project cancel ${ADDON}`;
const DEPRECATED_ENABLE_COMMAND = 'project speed-insights enable';
const DEPRECATED_DISABLE_COMMAND = 'project speed-insights disable';

interface ToggleResponse {
  /** Whether Speed Insights Plus is on after the request. */
  value: boolean;
  /**
   * Whether the request bought or canceled it: `false` for a project that was
   * already in the requested state, so a repeated `buy` or `cancel` reports
   * that nothing changed. An answer without it counts as a change, so a
   * purchase is never reported as nothing bought.
   */
  changed?: boolean;
}

/** Turns Speed Insights Plus on or off. Returns an exit code on failure. */
async function toggleSpeedInsightsPlus(
  client: Client,
  project: Project,
  enabled: boolean,
  variant: ExitWithNonInteractiveErrorVariant,
  telemetry: ProjectAddonTelemetryClient
): Promise<ToggleResponse | number> {
  try {
    const query = new URLSearchParams({ projectId: project.id });
    return await client.fetch<ToggleResponse>(
      `/speed-insights/toggle?${query.toString()}`,
      {
        method: 'POST',
        json: true,
        body: { value: enabled },
      }
    );
  } catch (err: unknown) {
    telemetry.trackAddonResult(addonFailureResult(err), project);
    exitWithNonInteractiveError(client, err, 1, { variant });
    printError(err);
    return 1;
  }
}

/** Reports that the API left the add-on in the wrong state. Exit code 1. */
function failUnconfirmed(client: Client, message: string): number {
  outputAgentError(
    client,
    {
      status: AGENT_STATUS.ERROR,
      reason: AGENT_REASON.COMMAND_FAILED,
      message,
    },
    1
  );
  output.error(message);
  return 1;
}

/** `<command> <project>` with `--scope` for the team that owns the project. */
function scopedCommand(
  command: string,
  project: Project,
  scope: string | undefined
): string {
  return `${command} ${project.name}${scope ? ` --scope ${scope}` : ''}`;
}

interface AddonArgs {
  projectNameOrId: string | undefined;
}

/** Parses the arguments of `buy` or `cancel`. Returns an exit code on a usage error. */
function parseAddonArgs(
  client: Client,
  argv: string[],
  options: typeof buySpeedInsightsPlusSubcommand.options,
  command: string
): AddonArgs | number {
  let parsedArgs;
  try {
    parsedArgs = parseArguments(argv, getFlagsSpecification(options));
  } catch (error) {
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.INVALID_ARGUMENTS,
          message: error instanceof Error ? error.message : String(error),
        },
        2
      );
    }
    printError(error);
    return 2;
  }

  if (parsedArgs.args.length > 1) {
    const message = `Invalid number of arguments. Usage: \`vercel ${command} <name>\``;
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.INVALID_ARGUMENTS,
          message,
        },
        2
      );
    }
    output.error(message);
    return 2;
  }
  return { projectNameOrId: parsedArgs.args[0] };
}

/**
 * `vercel project buy speed-insights-plus <name>`. Buying runs in every mode
 * with no confirmation: the command says it is a purchase and names its
 * project.
 */
export async function buySpeedInsightsPlus(
  client: Client,
  argv: string[]
): Promise<number> {
  // Read before `--json` turns prompts off.
  const noTerminal = !canPrompt(client);
  if (argv.includes('--json')) {
    return runWithJsonOutput(client, () => buy(client, argv, true, noTerminal));
  }
  return buy(client, argv, false, noTerminal);
}

async function buy(
  client: Client,
  argv: string[],
  json: boolean,
  noTerminal: boolean
): Promise<number> {
  const args = parseAddonArgs(
    client,
    argv,
    buySpeedInsightsPlusSubcommand.options,
    BUY_COMMAND
  );
  if (typeof args === 'number') {
    return args;
  }
  const telemetry = new ProjectAddonTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackCliArgumentProject(args.projectNameOrId);

  const project = await resolveAddonProject(client, {
    command: BUY_COMMAND,
    projectNameOrId: args.projectNameOrId,
    noTerminal,
    variant: 'speed-insights',
  });
  if (typeof project === 'number') {
    return project;
  }

  const result = await toggleSpeedInsightsPlus(
    client,
    project,
    true,
    'speed-insights',
    telemetry
  );
  if (typeof result === 'number') {
    return result;
  }
  if (!result.value) {
    telemetry.trackAddonResult('failed', project);
    return failUnconfirmed(
      client,
      `The API did not confirm Speed Insights Plus for ${project.name}. Nothing was bought.`
    );
  }
  const bought = result.changed !== false;

  telemetry.trackAddonResult(bought ? 'bought' : 'already_active', project);

  // Pinned to the project's team, so the command cancels this project and not
  // a same-named one in the selected team.
  const scope = await resolveProjectScope(client, project);
  if (json) {
    return writeJsonResult(client, {
      project: { id: project.id, name: project.name },
      addon: ADDON,
      outcome: bought ? 'bought' : 'unchanged',
      next: [
        projectNextStep(
          client,
          scope,
          ['project', 'cancel', ADDON, project.name],
          'Cancel Speed Insights Plus for this project'
        ),
      ],
    });
  }

  if (bought) {
    printAlignedLabel('Bought', 'Speed Insights Plus', { gutter: '✓' });
    printAlignedLabel('Project', project.name);
  } else {
    output.print(
      `  ${chalk.bold(project.name)} already has Speed Insights Plus. Nothing new was bought.\n`
    );
  }
  output.print(
    `\n  To cancel it and return to the Speed Insights free tier:\n    ${getCommandNamePlain(
      scopedCommand(CANCEL_COMMAND, project, scope)
    )}\n`
  );
  return 0;
}

/**
 * `vercel project cancel speed-insights-plus <name>`. Canceling runs in every
 * mode with no confirmation, so stopping is as easy as buying: the project
 * moves to the free tier and keeps collecting data.
 */
export async function cancelSpeedInsightsPlus(
  client: Client,
  argv: string[]
): Promise<number> {
  // Read before `--json` turns prompts off.
  const noTerminal = !canPrompt(client);
  if (argv.includes('--json')) {
    return runWithJsonOutput(client, () =>
      cancel(client, argv, true, noTerminal)
    );
  }
  return cancel(client, argv, false, noTerminal);
}

async function cancel(
  client: Client,
  argv: string[],
  json: boolean,
  noTerminal: boolean
): Promise<number> {
  const args = parseAddonArgs(
    client,
    argv,
    cancelSpeedInsightsPlusSubcommand.options,
    CANCEL_COMMAND
  );
  if (typeof args === 'number') {
    return args;
  }
  const telemetry = new ProjectAddonTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  telemetry.trackCliArgumentProject(args.projectNameOrId);

  const project = await resolveAddonProject(client, {
    command: CANCEL_COMMAND,
    projectNameOrId: args.projectNameOrId,
    noTerminal,
    variant: 'speed-insights-cancel',
  });
  if (typeof project === 'number') {
    return project;
  }

  const result = await toggleSpeedInsightsPlus(
    client,
    project,
    false,
    'speed-insights-cancel',
    telemetry
  );
  if (typeof result === 'number') {
    return result;
  }
  // The API answers with the state after the request, so `true` means that
  // Speed Insights Plus did not stop.
  if (result.value) {
    telemetry.trackAddonResult('failed', project);
    return failUnconfirmed(
      client,
      `The API did not cancel Speed Insights Plus for ${project.name}. It is still on.`
    );
  }
  const canceled = result.changed !== false;
  telemetry.trackAddonResult(canceled ? 'canceled' : 'not_active', project);

  const scope = await resolveProjectScope(client, project);
  if (json) {
    return writeJsonResult(client, {
      project: { id: project.id, name: project.name },
      addon: ADDON,
      outcome: canceled ? 'canceled' : 'unchanged',
      next: [
        projectNextStep(
          client,
          scope,
          ['project', 'buy', ADDON, project.name],
          'Buy Speed Insights Plus for this project again'
        ),
      ],
    });
  }

  if (canceled) {
    printAlignedLabel('Canceled', 'Speed Insights Plus', { gutter: '✓' });
    printAlignedLabel('Project', project.name);
    output.print(
      '\n  The project is now on the Speed Insights free tier. Data collection continues\n' +
        "  and will count toward your team's Speed Insights free tier allocation.\n" +
        '  Any charge for Speed Insights Plus on this project ends with the current\n' +
        '  billing period.\n'
    );
  } else {
    output.print(
      `  ${chalk.bold(project.name)} doesn't have Speed Insights Plus. Nothing was canceled.\n`
    );
  }
  output.print(
    `\n  To buy it again:\n    ${getCommandNamePlain(
      scopedCommand(BUY_COMMAND, project, scope)
    )}\n`
  );
  return 0;
}

/**
 * The new command to print for a deprecated one, with the project the run
 * named and its other options. It only reads the arguments: finding the
 * project of a linked folder would load the folder's configuration, and a
 * command that changes nothing must not run it.
 */
function replacementCommand(
  client: Client,
  command: string,
  projectNameOrId: string | undefined
): string {
  const globalFlags = getGlobalFlagsFromArgs(client.argv.slice(2)).filter(
    flag => !flag.startsWith('--non-interactive')
  );
  return getCommandNamePlain(
    `${command} ${projectNameOrId ?? '<name>'}${
      globalFlags.length ? ` ${globalFlags.join(' ')}` : ''
    }`
  );
}

/**
 * Deprecated `vercel project speed-insights enable [name]`. It buys nothing in
 * any mode: it names `project buy speed-insights-plus` for the project.
 */
function deprecatedEnable(
  client: Client,
  projectNameOrId: string | undefined,
  telemetry: ProjectAddonTelemetryClient
): number {
  telemetry.trackAddonResult('deprecated');
  warnDeprecatedSubcommand(client, DEPRECATED_ENABLE_COMMAND, BUY_COMMAND);
  const buyCommand = replacementCommand(client, BUY_COMMAND, projectNameOrId);
  const message = `\`vercel ${DEPRECATED_ENABLE_COMMAND}\` no longer buys Speed Insights Plus. Nothing was bought. Run \`${buyCommand}\`.`;
  outputAgentError(
    client,
    {
      status: AGENT_STATUS.ERROR,
      reason: AGENT_REASON.DEPRECATED,
      message,
      next: [
        {
          command: buyCommand,
          when: 'Buy Speed Insights Plus for this project',
        },
      ],
    },
    1
  );
  output.error(message);
  return 1;
}

/**
 * Deprecated `vercel project speed-insights disable [name]`. It keeps its old
 * contract, a confirmation in a terminal and nothing changed without one, and
 * names `project cancel speed-insights-plus`.
 */
async function deprecatedDisable(
  client: Client,
  projectNameOrId: string | undefined,
  asJson: boolean,
  telemetry: ProjectAddonTelemetryClient
): Promise<number> {
  warnDeprecatedSubcommand(client, DEPRECATED_DISABLE_COMMAND, CANCEL_COMMAND);

  if (!canPrompt(client)) {
    telemetry.trackAddonResult('deprecated');
    const cancelCommand = replacementCommand(
      client,
      CANCEL_COMMAND,
      projectNameOrId
    );
    const message = `\`vercel ${DEPRECATED_DISABLE_COMMAND}\` is deprecated and changed nothing. Run \`${cancelCommand}\`.`;
    outputAgentError(
      client,
      {
        status: AGENT_STATUS.ERROR,
        reason: AGENT_REASON.DEPRECATED,
        message,
        next: [
          {
            command: cancelCommand,
            when: 'Cancel Speed Insights Plus for this project',
          },
        ],
      },
      1
    );
    output.error(message);
    return 1;
  }

  let project: Project;
  try {
    project = await getProjectByCwdOrLink({
      client,
      commandName: 'project speed-insights',
      projectNameOrId,
      forReadOnlyCommand: true,
    });
  } catch (err: unknown) {
    printError(err);
    return 1;
  }

  output.print(
    `! Downgrading ${chalk.bold(
      project.name
    )} to the Speed Insights free tier leaves data collection available.\n`
  );
  const confirmed = await client.input.confirm(
    `Downgrade ${project.name} to the Speed Insights free tier?`,
    false
  );
  if (!confirmed) {
    telemetry.trackAddonResult('declined', project);
    output.log('Canceled');
    return 0;
  }

  const result = await toggleSpeedInsightsPlus(
    client,
    project,
    false,
    'speed-insights-cancel',
    telemetry
  );
  if (typeof result === 'number') {
    return result;
  }
  if (result.value) {
    telemetry.trackAddonResult('failed', project);
    return failUnconfirmed(
      client,
      `The API did not cancel Speed Insights Plus for ${project.name}. It is still on.`
    );
  }
  telemetry.trackAddonResult('canceled', project);
  if (asJson) {
    client.stdout.write(
      `${JSON.stringify(
        {
          enabled: result.value,
          projectId: project.id,
          projectName: project.name,
        },
        null,
        2
      )}\n`
    );
    return 0;
  }
  output.log(
    `Downgrade to the Speed Insights free tier confirmed for ${project.name}.`
  );
  output.log(
    "Data collection continues and will count toward your team's Speed Insights free tier allocation."
  );
  return 0;
}

/**
 * The deprecated `vercel project speed-insights` group. Speed Insights Plus is
 * bought with `project buy speed-insights-plus` and canceled with
 * `project cancel speed-insights-plus`.
 */
export default async function speedInsights(
  client: Client,
  argv: string[]
): Promise<number> {
  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(
    speedInsightsSubcommand.options
  );
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (error) {
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.INVALID_ARGUMENTS,
          message: error instanceof Error ? error.message : String(error),
        },
        2
      );
    }
    printError(error);
    return 2;
  }

  const telemetry = new ProjectAddonTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  const [action, projectNameOrId, ...extraArgs] = parsedArgs.args;
  if (action !== 'enable' && action !== 'disable') {
    // `speed-insights <name>` used to buy for that project. Now it buys
    // nothing and names the commands to move to, for that project.
    if (action !== undefined && projectNameOrId === undefined) {
      telemetry.trackCliArgumentProject(action);
      telemetry.trackAddonResult('deprecated');
      const buyCommand = replacementCommand(client, BUY_COMMAND, action);
      const cancelCommand = replacementCommand(client, CANCEL_COMMAND, action);
      const message = `\`vercel project speed-insights\` is deprecated and bought nothing. Buy Speed Insights Plus with \`${buyCommand}\`, and cancel it with \`${cancelCommand}\`.`;
      outputAgentError(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.DEPRECATED,
          message,
          next: [
            {
              command: buyCommand,
              when: 'Buy Speed Insights Plus for this project',
            },
            {
              command: cancelCommand,
              when: 'Cancel Speed Insights Plus for this project',
            },
          ],
        },
        1
      );
      output.error(message);
      return 1;
    }

    // Without a project name the CLI prints the group's help before it gets
    // here, so this is only a run with too many arguments.
    const message = `\`vercel project speed-insights\` is deprecated. Buy Speed Insights Plus with ${getCommandName(
      `${BUY_COMMAND} <name>`
    )}, and cancel it with ${getCommandName(`${CANCEL_COMMAND} <name>`)}.`;
    outputAgentError(
      client,
      {
        status: AGENT_STATUS.ERROR,
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message,
      },
      2
    );
    output.error(message);
    return 2;
  }

  if (extraArgs.length > 0) {
    output.error(
      `Invalid number of arguments. Usage: \`vercel project speed-insights ${action} [name]\``
    );
    return 2;
  }

  const formatResult = validateJsonOutput(parsedArgs.flags);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }

  telemetry.trackCliArgumentProject(projectNameOrId);
  telemetry.trackCliArgumentAction(action);
  if (action === 'enable') {
    return deprecatedEnable(client, projectNameOrId, telemetry);
  }
  return deprecatedDisable(
    client,
    projectNameOrId,
    formatResult.jsonOutput,
    telemetry
  );
}
