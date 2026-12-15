import { logArchivedFlagNotice } from '../../util/flags/archived-flag-notice';
import {
  runFlagsJsonMutation,
  isFlagsJsonOutput,
  writeFlagsJson,
} from '../../util/flags/output';
import chalk from 'chalk';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { getCommandName } from '../../util/pkg-name';
import {
  buildCommandWithGlobalFlags,
  outputAgentError,
} from '../../util/agent-output';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import { getFlag } from '../../util/flags/get-flags';
import { formatVariantForDisplay } from '../../util/flags/resolve-variant';
import { updateFlag } from '../../util/flags/update-flag';
import { logNonBooleanFlagGuidance } from '../../util/flags/log-non-boolean-guidance';
import { normalizeOptionalInput } from '../../util/flags/normalize-optional-input';
import {
  buildPausedEnvironmentConfig,
  getBooleanVariant,
  isPausingEnvironmentToVariant,
  resolveFlagEnvironment,
  resolveFlagUpdateMessage,
} from '../../util/flags/environment-variant';
import output from '../../output-manager';
import { FlagsEnableTelemetryClient } from '../../util/telemetry/commands/flags/enable';
import { enableSubcommand } from './command';
import { getLinkedFlagsProject, getProjectNameFromFlags } from './project';

export default async function enable(
  client: Client,
  argv: string[]
): Promise<number> {
  return runFlagsJsonMutation(client, () => runEnable(client, argv));
}

async function runEnable(client: Client, argv: string[]): Promise<number> {
  const telemetryClient = new FlagsEnableTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(enableSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (err) {
    printError(err);
    return 2;
  }

  const { args, flags } = parsedArgs;
  telemetryClient.trackCliFlagJson(flags['--json']);
  const [flagArg] = args;
  let environment = flags['--environment'] as string | undefined;
  const message = normalizeOptionalInput(
    flags['--message'] as string | undefined
  );
  const projectName = getProjectNameFromFlags(flags);

  if (!flagArg) {
    output.error('Please provide a flag slug or ID to enable');
    output.log(
      `Example: ${getCommandName('flags enable my-feature --environment production')}`
    );
    return 2;
  }

  telemetryClient.trackCliArgumentFlag(flagArg);
  telemetryClient.trackCliOptionProject(projectName);
  telemetryClient.trackCliOptionEnvironment(environment);
  telemetryClient.trackCliOptionMessage(message);

  const link = await getLinkedFlagsProject(client, projectName);
  if (link.status === 'error') {
    return link.exitCode;
  } else if (link.status === 'not_linked') {
    output.error(
      `Your codebase isn't linked to a project on Vercel. Pass --project <name>, or run ${getCommandName('link')} to link it.`
    );
    return 1;
  }

  client.config.currentTeam =
    link.org.type === 'team' ? link.org.id : undefined;

  const { project } = link;

  try {
    // Fetch the flag
    output.spinner('Fetching flag...');
    const flag = await getFlag(client, project.id, flagArg);
    output.stopSpinner();

    logArchivedFlagNotice(flag);

    // Only boolean flags can be enabled/disabled via CLI
    if (flag.kind !== 'boolean') {
      if (
        writeFlagsJson(client, 'flag', flag, 'unchanged', {
          warnings: [
            {
              reason: 'non_boolean_flag',
              message: 'Only boolean flags can be enabled with this command.',
            },
          ],
        })
      )
        return 0;
      logNonBooleanFlagGuidance(flag, {
        attemptedSubcommand: 'enable',
        environment,
        isInteractive: Boolean(
          client.stdin.isTTY && !isFlagsJsonOutput(client)
        ),
        teamSlug: link.org.slug,
        projectName: project.name,
      });
      return 0;
    }

    if (!environment && client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.MISSING_ARGUMENTS,
          message:
            'Please provide --environment (production, preview, or development) to enable the flag in.',
          next: [
            {
              command: buildCommandWithGlobalFlags(
                client.argv,
                `flags enable ${flagArg} --environment <production|preview|development>`
              ),
              when: 'enable the flag in a specific environment',
            },
          ],
        },
        2
      );
      return 2;
    }

    environment = await resolveFlagEnvironment(
      client,
      flag,
      environment,
      'Select an environment to enable the flag in:'
    );

    const envConfig = flag.environments[environment];
    const onVariant = getBooleanVariant(flag, true);

    if (isPausingEnvironmentToVariant(envConfig, onVariant.id)) {
      output.warn(
        `Flag ${chalk.bold(flag.slug)} is already enabled in ${environment}`
      );
      writeFlagsJson(client, 'flag', flag, 'unchanged');
      return 0;
    }

    const updateMessage = await resolveFlagUpdateMessage(
      client,
      message,
      getDefaultEnableMessage(environment)
    );

    output.spinner(`Enabling flag in ${environment}...`);
    const updatedFlag = await updateFlag(client, project.id, flagArg, {
      environments: {
        [environment]: buildPausedEnvironmentConfig(envConfig, onVariant.id),
      },
      message: updateMessage,
    });
    output.stopSpinner();

    if (writeFlagsJson(client, 'flag', updatedFlag, 'enabled')) return 0;
    output.success(
      `Feature flag ${chalk.bold(flag.slug)} ${flag.state === 'archived' ? 'configuration has been updated' : 'has been enabled'} in ${chalk.bold(environment)}`
    );
    output.log(
      `  ${chalk.dim(flag.state === 'archived' ? 'Configured variant:' : 'Serving variant:')} ${formatVariantForDisplay(onVariant)}`
    );
  } catch (err) {
    output.stopSpinner();
    const message = err instanceof Error ? err.message : String(err);
    if (client.nonInteractive && message.startsWith('Invalid environment:')) {
      outputAgentError(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.INVALID_ARGUMENTS,
          message,
          next: [
            {
              command: buildCommandWithGlobalFlags(
                client.argv,
                `flags enable ${flagArg} --environment <production|preview|development>`
              ),
              when: 'use a valid environment (production, preview, or development)',
            },
          ],
        },
        2
      );
      return 2;
    }
    printError(err);
    return 2;
  }

  return 0;
}

function getDefaultEnableMessage(environment: string): string {
  return `Enabled for ${environment} via CLI`;
}
