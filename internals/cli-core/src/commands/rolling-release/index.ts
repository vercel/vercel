import type Client from '../../util/client';
import { isArgumentError, parseArguments } from '../../util/get-args';
import { wantsMachineReadableOutput } from '../../util/output-format';
import {
  getFlagsSpecification,
  getShortFlagLongName,
} from '../../util/get-flags-specification';
import { type Command, help } from '../help';
import { tokensAfterCommand } from '../print-command-help';
import {
  abortSubcommand,
  approveSubcommand,
  completeSubcommand,
  configureSubcommand,
  fetchSubcommand,
  rollingReleaseCommand,
  startSubcommand,
} from './command';
import requestRollingRelease from './request-rolling-release';
import startRollingRelease from './start-rolling-release';
import configureRollingRelease, {
  buildConfigurePayload,
} from './configure-rolling-release';
import approveRollingRelease from './approve-rolling-release';
import abortRollingRelease from './abort-rolling-release';
import completeRollingRelease from './complete-rolling-release';
import { printError } from '../../util/error';
import output from '../../output-manager';
import { RollingReleaseTelemetryClient } from '../../util/telemetry/commands/rolling-release';
import { resolveProjectContext } from '../../util/projects/resolve-project-context';
import getSubcommand from '../../util/get-subcommand';
import { getCommandAliases } from '..';
import getInvalidSubcommand from '../../util/get-invalid-subcommand';
import { outputAgentError, writeAgentError } from '../../util/agent-output';
import { stripSensitiveAuthArgs } from '../../util/redact-args';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import { packageName } from '../../util/pkg-name';
import { isAPIError } from '../../util/errors-ts';
import {
  warnDeprecatedInput,
  warnDeprecatedSubcommand,
} from '../../util/warn-deprecated-subcommand';
import {
  getRenamedOption,
  renameOptionInArgs,
  reportRenamedOptionError,
} from '../../util/renamed-option';

const COMMAND_CONFIG = {
  update: getCommandAliases(configureSubcommand),
  start: getCommandAliases(startSubcommand),
  approve: getCommandAliases(approveSubcommand),
  abort: getCommandAliases(abortSubcommand),
  complete: getCommandAliases(completeSubcommand),
  inspect: getCommandAliases(fetchSubcommand),
};

const SUBCOMMANDS = {
  update: configureSubcommand,
  start: startSubcommand,
  approve: approveSubcommand,
  abort: abortSubcommand,
  complete: completeSubcommand,
  inspect: fetchSubcommand,
} as const;

type RollingReleaseSubcommand = keyof typeof SUBCOMMANDS;

function getRollingReleaseSubcommand(
  subcommand: string | string[] | undefined
): RollingReleaseSubcommand | undefined {
  return typeof subcommand === 'string' && subcommand in SUBCOMMANDS
    ? (subcommand as RollingReleaseSubcommand)
    : undefined;
}

function buildDeploymentSuggestionCommands(
  client: Client,
  subcmd: 'start' | 'abort' | 'approve' | 'complete'
): { listCommand: string; subcommandCommand: string } {
  // Suggestions teach `--deployment`, even when `--dpl` was typed.
  const args = renameOptionInArgs(
    stripSensitiveAuthArgs(client.argv.slice(2)),
    '--dpl',
    '--deployment'
  );
  const preservedParts: string[] = [];
  const listParts: string[] = [];
  let hasNonInteractive = false;
  // args[0] = 'rolling-release', args[1] = subcmd
  for (let i = 2; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--non-interactive') {
      hasNonInteractive = true;
      continue;
    }
    if (arg.startsWith('--cwd=')) {
      const cwdPath = arg.slice(6);
      if (cwdPath) {
        preservedParts.push('--cwd', cwdPath);
        listParts.push('--cwd', cwdPath);
      }
      continue;
    }
    if (arg === '--cwd') {
      if (i + 1 < args.length) {
        preservedParts.push('--cwd', args[i + 1]);
        listParts.push('--cwd', args[i + 1]);
        i++;
      }
      continue;
    }
    if (arg.startsWith('--project=')) {
      const projectName = arg.slice('--project='.length);
      if (projectName) {
        listParts.push(projectName);
      }
      preservedParts.push(arg);
      continue;
    }
    if (arg === '--project' || getShortFlagLongName(arg) === '--project') {
      if (i + 1 < args.length) {
        listParts.push(args[i + 1]);
        preservedParts.push(arg, args[i + 1]);
        i++;
      }
      continue;
    }
    preservedParts.push(arg);
    listParts.push(arg);
  }
  const preservedSuffix = preservedParts.join(' ');
  const listSuffix = listParts.join(' ');
  const listCommand = listSuffix
    ? `${packageName} ls ${listSuffix}`
    : `${packageName} ls`;
  const base = preservedSuffix
    ? `${packageName} rolling-release ${subcmd} ${preservedSuffix}`
    : `${packageName} rolling-release ${subcmd}`;
  const defaultSuffix =
    subcmd === 'approve'
      ? '--deployment dpl_123 --currentStageIndex=0'
      : '--deployment dpl_123';
  const subcommandCommand = hasNonInteractive
    ? `${base} ${defaultSuffix} --non-interactive`
    : `${base} ${defaultSuffix}`;
  return { listCommand, subcommandCommand };
}

type RollingReleaseSubcmdWithDpl = 'start' | 'abort' | 'approve' | 'complete';

/**
 * Non-interactive rolling-release errors that should suggest `ls` and a concrete
 * subcommand example with --deployment (and approve extras). Centralizes the repeated
 * outputAgentError + buildDeploymentSuggestionCommands pattern.
 */
function outputRollingReleaseErrorWithDeploymentSuggestions(
  client: Client,
  subcmd: RollingReleaseSubcmdWithDpl,
  reason: string,
  message: string
): void {
  const { listCommand, subcommandCommand } = buildDeploymentSuggestionCommands(
    client,
    subcmd
  );
  outputAgentError(
    client,
    {
      status: 'error',
      reason,
      message,
      next: [{ command: listCommand }, { command: subcommandCommand }],
    },
    1
  );
}

/**
 * The deployment from `--deployment`, or from `--dpl`, its deprecated old
 * name. Returns exit code 2 when both are given or the value is empty.
 */
function getDeploymentFlag(
  client: Client,
  flags: Readonly<Record<string, unknown>>,
  telemetry: RollingReleaseTelemetryClient
): string | undefined | number {
  telemetry.trackCliOptionDeployment(
    flags['--deployment'] as string | undefined
  );
  telemetry.trackCliOptionDpl(flags['--dpl'] as string | undefined);
  const deployment = getRenamedOption(flags, '--deployment', '--dpl');
  if ('error' in deployment) {
    return reportRenamedOptionError(client, deployment.error);
  }
  return deployment.value;
}

export default async function rollingRelease(client: Client): Promise<number> {
  const telemetry = new RollingReleaseTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  const {
    subcommand,
    args: subcommandArgs,
    subcommandOriginal,
  } = getSubcommand(client.argv.slice(3), COMMAND_CONFIG);

  // The command name typed, after any global options.
  const commandIndex =
    client.argv.length - tokensAfterCommand(client.argv).length - 1;
  if (client.argv[commandIndex] === 'rr') {
    warnDeprecatedSubcommand(client, 'rr', 'rolling-release');
  }

  const needHelp = client.argv.includes('--help') || client.argv.includes('-h');

  if (!subcommand && needHelp) {
    telemetry.trackCliFlagHelp('rolling-release');
    output.print(
      help(rollingReleaseCommand, {
        stream: client.stderr,
        columns: client.stderr.columns,
      })
    );
    return 0;
  }

  function printHelp(command: Command) {
    output.print(
      help(command, {
        stream: client.stderr,
        parent: rollingReleaseCommand,
        columns: client.stderr.columns,
      })
    );
  }

  try {
    const subcommandName = getRollingReleaseSubcommand(subcommand);
    const subcommandConfig = subcommandName
      ? SUBCOMMANDS[subcommandName]
      : undefined;

    if (subcommandConfig && needHelp) {
      telemetry.trackCliFlagHelp('rolling-release', subcommandOriginal);
      printHelp(subcommandConfig);
      return 0;
    }

    let subcommandFlags;
    let projectName;
    let deployment: string | undefined;
    if (subcommandConfig) {
      try {
        subcommandFlags = parseArguments(
          subcommandArgs,
          getFlagsSpecification(subcommandConfig.options)
        );
      } catch (err: unknown) {
        if (!isArgumentError(err)) {
          throw err;
        }
        // A rejected flag is a usage error, and `--json` asked for a JSON one.
        if (wantsMachineReadableOutput(undefined, subcommandArgs)) {
          writeAgentError(client, {
            status: AGENT_STATUS.ERROR,
            reason: AGENT_REASON.INVALID_ARGUMENTS,
            message: err.message,
          });
        } else {
          printError(err);
        }
        return 2;
      }
      projectName = subcommandFlags.flags['--project'];
      telemetry.trackCliOptionProject(projectName);
      if (subcommandConfig.options.some(({ name }) => name === 'deployment')) {
        const deploymentFlag = getDeploymentFlag(
          client,
          subcommandFlags.flags,
          telemetry
        );
        if (typeof deploymentFlag === 'number') {
          return deploymentFlag;
        }
        deployment = deploymentFlag;
      }
    }

    const link = await resolveProjectContext({
      client,
      projectNameOrId: projectName,
      // Only the owner's ID is used, so a token that can't read the team works.
      skipOwnerLookup: true,
    });
    if (link.status === 'error') {
      return link.exitCode;
    }
    if (link.status === 'not_linked') {
      if (client.nonInteractive) {
        outputAgentError(
          client,
          {
            status: 'error',
            reason: 'not_linked',
            message:
              'No project found for rolling releases. Specify a project with --project <name-or-id>, or link your project first.',
            next: [{ command: `${packageName} link` }],
          },
          1
        );
      }
      output.error(
        `No project found. Specify a project with \`--project <name-or-id>\`, or run \`${packageName} link\` to link your project first.`
      );
      return 1;
    }

    const { project, org } = link;
    client.config.currentTeam = org.type === 'team' ? org.id : undefined;

    if (!subcommandName || !subcommandFlags) {
      output.debug(`Invalid subcommand: ${subcommand}`);
      output.error(getInvalidSubcommand(COMMAND_CONFIG));
      output.print(
        help(rollingReleaseCommand, {
          stream: client.stderr,
          columns: client.stderr.columns,
        })
      );
      return 2;
    }

    switch (subcommandName) {
      case 'update': {
        telemetry.trackCliSubcommandUpdate(subcommandOriginal);
        if (subcommandOriginal === 'configure') {
          warnDeprecatedSubcommand(
            client,
            'rolling-release configure',
            'rolling-release update'
          );
        }
        const cfgString = subcommandFlags.flags['--cfg'];
        const enableFlag = subcommandFlags.flags['--enable'];
        const noEnableFlag = subcommandFlags.flags['--no-enable'];
        const disableFlag = subcommandFlags.flags['--disable'];
        const advancementType = subcommandFlags.flags['--advancement-type'];
        const stageFlags = subcommandFlags.flags['--stage'];
        const jsonOutput = subcommandFlags.flags['--json'] ?? false;

        telemetry.trackCliFlagEnable(enableFlag);
        telemetry.trackCliFlagNoEnable(noEnableFlag);
        telemetry.trackCliFlagDisable(disableFlag);
        if (disableFlag && !enableFlag) {
          warnDeprecatedInput(client, '--disable', '--no-enable');
        }
        telemetry.trackCliOptionAdvancementType(advancementType);
        telemetry.trackCliOptionStage(stageFlags);
        telemetry.trackCliFlagJson(jsonOutput);

        const configResult = await buildConfigurePayload({
          client,
          cfgString,
          enableFlag,
          disableFlag: noEnableFlag || disableFlag,
          disableName: noEnableFlag ? '--no-enable' : '--disable',
          advancementType,
          stageFlags,
          jsonOutput,
        });

        if (configResult.exitCode !== undefined) {
          return configResult.exitCode;
        }

        try {
          await configureRollingRelease({
            client,
            projectId: project.id,
            teamId: org.id,
            rollingReleaseConfig: configResult.config,
            jsonOutput,
          });
        } catch (err: unknown) {
          if (jsonOutput && isAPIError(err)) {
            writeAgentError(client, {
              status: AGENT_STATUS.ERROR,
              reason: AGENT_REASON.API_ERROR,
              message:
                err.message || 'Updating rolling release settings failed.',
            });
            return 1;
          }
          throw err;
        }
        break;
      }
      case 'start': {
        if (deployment === undefined) {
          if (client.nonInteractive) {
            outputRollingReleaseErrorWithDeploymentSuggestions(
              client,
              'start',
              'missing_flags',
              'Starting a rolling release in non-interactive mode requires the --deployment option.'
            );
          }
          output.error(
            'starting a rolling release requires --deployment option.'
          );
          return 2;
        }
        try {
          await startRollingRelease({
            client,
            dpl: deployment,
            projectId: project.id,
            teamId: project.accountId,
            yes: subcommandFlags.flags['--yes'] ?? false,
          });
        } catch (err: unknown) {
          if (client.nonInteractive && isAPIError(err)) {
            outputRollingReleaseErrorWithDeploymentSuggestions(
              client,
              'start',
              'api_error',
              err.message ||
                'Starting the rolling release failed for this deployment.'
            );
            return 1;
          }
          throw err;
        }
        break;
      }
      case 'approve': {
        const currentStageIndex = subcommandFlags.flags['--currentStageIndex'];
        const activeStageIndex = parseInt(currentStageIndex ?? '');
        if (!deployment) {
          if (client.nonInteractive) {
            outputRollingReleaseErrorWithDeploymentSuggestions(
              client,
              'approve',
              'missing_flags',
              'Approving a rolling release in non-interactive mode requires --deployment and --currentStageIndex.'
            );
          }
          output.error('Missing required option --deployment');
          return 2;
        }
        if (currentStageIndex === undefined) {
          if (client.nonInteractive) {
            outputRollingReleaseErrorWithDeploymentSuggestions(
              client,
              'approve',
              'missing_flags',
              'Approving a rolling release in non-interactive mode requires --currentStageIndex.'
            );
          }
          output.error('Missing required option --currentStageIndex');
          return 2;
        }
        if (isNaN(activeStageIndex)) {
          if (client.nonInteractive) {
            outputRollingReleaseErrorWithDeploymentSuggestions(
              client,
              'approve',
              'invalid_flag',
              '--currentStageIndex must be a valid number.'
            );
          }
          output.error('--currentStageIndex must be a valid number.');
          return 2;
        }
        await approveRollingRelease({
          client,
          projectId: project.id,
          teamId: org.id,
          activeStageIndex,
          dpl: deployment,
        });
        break;
      }
      case 'abort': {
        if (!deployment) {
          if (client.nonInteractive) {
            outputRollingReleaseErrorWithDeploymentSuggestions(
              client,
              'abort',
              'missing_flags',
              'Aborting a rolling release in non-interactive mode requires the --deployment option.'
            );
          }
          output.error('Missing required option --deployment');
          return 2;
        }
        try {
          await abortRollingRelease({
            client,
            projectId: project.id,
            teamId: org.id,
            dpl: deployment,
          });
        } catch (err: unknown) {
          if (client.nonInteractive && isAPIError(err)) {
            outputRollingReleaseErrorWithDeploymentSuggestions(
              client,
              'abort',
              'api_error',
              err.message ||
                'Aborting the rolling release failed for this deployment.'
            );
            return 1;
          }
          throw err;
        }
        break;
      }
      case 'complete': {
        if (!deployment) {
          if (client.nonInteractive) {
            outputRollingReleaseErrorWithDeploymentSuggestions(
              client,
              'complete',
              'missing_flags',
              'Completing a rolling release in non-interactive mode requires the --deployment option.'
            );
          }
          output.error('Missing required option --deployment');
          return 2;
        }
        await completeRollingRelease({
          client,
          projectId: project.id,
          teamId: org.id,
          dpl: deployment,
        });
        break;
      }
      case 'inspect': {
        telemetry.trackCliSubcommandInspect(subcommandOriginal);
        if (subcommandOriginal === 'fetch') {
          warnDeprecatedSubcommand(
            client,
            'rolling-release fetch',
            'rolling-release inspect'
          );
        }
        const result = await requestRollingRelease({
          client,
          projectId: project.id,
          teamId: org.id,
        });
        if (subcommandFlags?.flags['--json']) {
          client.stdout.write(
            `${JSON.stringify({ rollingRelease: result }, null, 2)}\n`
          );
        } else {
          output.log(JSON.stringify(result, null, 2));
        }
        break;
      }
    }

    return 0;
  } catch (err: unknown) {
    if (client.nonInteractive && isAPIError(err)) {
      outputAgentError(
        client,
        {
          status: 'error',
          reason: 'api_error',
          message: err.message || 'Rolling release command failed.',
        },
        1
      );
    }
    printError(err);
    return 1;
  }
}
