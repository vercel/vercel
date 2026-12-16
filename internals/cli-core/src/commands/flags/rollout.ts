import { logArchivedFlagNotice } from '../../util/flags/archived-flag-notice';
import { runFlagsJsonMutation, writeFlagsJson } from '../../util/flags/output';
import chalk from 'chalk';
import deepEqual from 'fast-deep-equal';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { getCommandName } from '../../util/pkg-name';
import { getFlag, getFlagSettings } from '../../util/flags/get-flags';
import { updateFlag } from '../../util/flags/update-flag';
import { normalizeOptionalInput } from '../../util/flags/normalize-optional-input';
import {
  buildOutcomeEnvConfig,
  resolveFlagEnvironment,
  resolveFlagUpdateMessage,
} from '../../util/flags/environment-variant';
import {
  resolveFlagRollout,
  type ResolvedFlagRollout,
} from '../../util/flags/rollout';
import output from '../../output-manager';
import { FlagsRolloutTelemetryClient } from '../../util/telemetry/commands/flags/rollout';
import { rolloutSubcommand } from './command';
import { getLinkedFlagsProject, getProjectNameFromFlags } from './project';

export default async function rollout(
  client: Client,
  argv: string[]
): Promise<number> {
  return runFlagsJsonMutation(client, () => runRollout(client, argv));
}

async function runRollout(client: Client, argv: string[]): Promise<number> {
  const telemetryClient = new FlagsRolloutTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(rolloutSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (err) {
    printError(err);
    return 2;
  }

  const { args, flags } = parsedArgs;
  telemetryClient.trackCliFlagJson(flags['--json']);
  const [flagArg] = args;
  const environment = flags['--environment'] as string | undefined;
  const rollFromVariantSelector = normalizeOptionalInput(
    flags['--from-variant'] as string | undefined
  );
  const rollToVariantSelector = normalizeOptionalInput(
    flags['--to-variant'] as string | undefined
  );
  const defaultVariantSelector = normalizeOptionalInput(
    flags['--default-variant'] as string | undefined
  );
  const baseSelector = normalizeOptionalInput(
    flags['--by'] as string | undefined
  );
  const stageInputs = ((flags['--stage'] as string[] | undefined) || []).map(
    input => input.trim()
  );
  const finalPercentage = flags['--final-percentage'] as string | undefined;
  const start = normalizeOptionalInput(flags['--start'] as string | undefined);
  const message = normalizeOptionalInput(
    flags['--message'] as string | undefined
  );
  const projectName = getProjectNameFromFlags(flags);

  if (!flagArg) {
    output.error('Please provide a flag slug or ID to roll out');
    output.log(
      `Example: ${getCommandName('flags rollout my-feature --environment production --by user.userId --stage 5,6h --stage 25,1d')}`
    );
    return 2;
  }

  telemetryClient.trackCliArgumentFlag(flagArg);
  telemetryClient.trackCliOptionProject(projectName);
  telemetryClient.trackCliOptionEnvironment(environment);
  telemetryClient.trackCliOptionFromVariant(rollFromVariantSelector);
  telemetryClient.trackCliOptionToVariant(rollToVariantSelector);
  telemetryClient.trackCliOptionDefaultVariant(defaultVariantSelector);
  telemetryClient.trackCliOptionBy(baseSelector);
  telemetryClient.trackCliOptionStage(
    stageInputs.length > 0 ? [stageInputs[0]] : undefined
  );
  telemetryClient.trackCliOptionFinalPercentage(finalPercentage);
  telemetryClient.trackCliOptionStart(start);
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
    output.spinner('Fetching flag...');
    const [flag, settings] = await Promise.all([
      getFlag(client, project.id, flagArg),
      getFlagSettings(client, project.id),
    ]);
    output.stopSpinner();

    logArchivedFlagNotice(flag);

    const selectedEnvironment = await resolveFlagEnvironment(
      client,
      flag,
      environment,
      'Select an environment to roll out in:',
      {
        showEnvironmentDetails: true,
        decorateChoices: false,
      }
    );

    const currentOutcome = flag.environments[selectedEnvironment].fallthrough;
    const rolloutConfig = resolveFlagRollout(flag, settings, {
      stageInputs,
      finalPercentage,
      baseSelector,
      rollFromVariantSelector,
      rollToVariantSelector,
      defaultVariantSelector,
      start,
      currentOutcome:
        currentOutcome.type === 'experiment' ? undefined : currentOutcome,
    });
    const nextEnvironmentConfig = buildOutcomeEnvConfig(
      flag.environments[selectedEnvironment],
      {
        outcome: rolloutConfig.outcome,
        defaultVariantId: rolloutConfig.defaultVariant.id,
      }
    );

    if (
      flag.environments[selectedEnvironment].active &&
      deepEqual(
        flag.environments[selectedEnvironment].fallthrough,
        rolloutConfig.outcome
      ) &&
      deepEqual(flag.environments[selectedEnvironment], nextEnvironmentConfig)
    ) {
      output.warn(
        `Flag ${chalk.bold(flag.slug)} is already configured with this rollout in ${selectedEnvironment}`
      );
      writeFlagsJson(client, 'flag', flag, 'unchanged');
      return 0;
    }

    const updateMessage = await resolveFlagUpdateMessage(
      client,
      message,
      getDefaultRolloutMessage(selectedEnvironment, rolloutConfig)
    );

    output.spinner(`Updating rollout in ${selectedEnvironment}...`);
    const updatedFlag = await updateFlag(
      client,
      project.id,
      flagArg,
      {
        environments: {
          [selectedEnvironment]: nextEnvironmentConfig,
        },
        message: updateMessage,
      },
      { context: { flag, action: 'change the rollout of' } }
    );
    output.stopSpinner();

    if (writeFlagsJson(client, 'flag', updatedFlag, 'updated')) return 0;
    output.success(
      `Feature flag ${chalk.bold(flag.slug)} rollout has been updated in ${chalk.bold(selectedEnvironment)}`
    );
    output.log(`  ${chalk.dim('Based on:')} ${rolloutConfig.baseLabel}`);
    output.log(
      `  ${chalk.dim('Roll from:')} ${formatVariantLabel(rolloutConfig.rollFromVariant)}`
    );
    output.log(
      `  ${chalk.dim('Roll to:')} ${formatVariantLabel(rolloutConfig.rollToVariant)}`
    );
    output.log(
      `  ${chalk.dim('Fallback:')} ${formatVariantLabel(rolloutConfig.defaultVariant)}`
    );
    output.log(`  ${chalk.dim('Start:')} ${rolloutConfig.startLabel}`);
    output.log(`  ${chalk.dim('Stages:')} ${rolloutConfig.summary}`);
  } catch (err) {
    output.stopSpinner();
    printError(err, client);
    return 1;
  }

  return 0;
}

function getDefaultRolloutMessage(
  environment: string,
  rolloutConfig: ResolvedFlagRollout
): string {
  return `Configure rollout for ${environment}: ${rolloutConfig.summary}`;
}

function formatVariantLabel(variant: { label?: string; id: string }) {
  return variant.label || variant.id;
}
