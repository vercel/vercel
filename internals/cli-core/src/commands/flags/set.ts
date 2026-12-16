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
import { getFlag } from '../../util/flags/get-flags';
import {
  formatVariantForDisplay,
  resolveVariant,
} from '../../util/flags/resolve-variant';
import { updateFlag } from '../../util/flags/update-flag';
import { normalizeOptionalInput } from '../../util/flags/normalize-optional-input';
import {
  buildPausedEnvironmentConfig,
  isPausingEnvironmentToVariant,
  resolveFlagEnvironment,
  resolveFlagUpdateMessage,
} from '../../util/flags/environment-variant';
import output from '../../output-manager';
import { FlagsSetTelemetryClient } from '../../util/telemetry/commands/flags/set';
import { setSubcommand } from './command';
import type { Flag, FlagVariant } from '../../util/flags/types';
import { getLinkedFlagsProject, getProjectNameFromFlags } from './project';

export default async function set(
  client: Client,
  argv: string[]
): Promise<number> {
  return runFlagsJsonMutation(client, () => runSet(client, argv));
}

async function runSet(client: Client, argv: string[]): Promise<number> {
  const telemetryClient = new FlagsSetTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(setSubcommand.options);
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
  const variantSelector = normalizeOptionalInput(
    flags['--variant'] as string | undefined
  );
  const message = normalizeOptionalInput(
    flags['--message'] as string | undefined
  );
  const projectName = getProjectNameFromFlags(flags);

  if (!flagArg) {
    output.error('Please provide a flag slug or ID to set');
    output.log(
      `Example: ${getCommandName('flags set my-feature --environment production --variant true')}`
    );
    return 2;
  }

  telemetryClient.trackCliArgumentFlag(flagArg);
  telemetryClient.trackCliOptionProject(projectName);
  telemetryClient.trackCliOptionEnvironment(environment);
  telemetryClient.trackCliOptionVariant(variantSelector);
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
    const flag = await getFlag(client, project.id, flagArg);
    output.stopSpinner();

    logArchivedFlagNotice(flag);

    const selectedEnvironment = await resolveFlagEnvironment(
      client,
      flag,
      environment,
      'Select an environment to set the variant in:',
      {
        showEnvironmentDetails: true,
        decorateChoices: false,
      }
    );
    const selectedVariant = await resolveVariantToSet(
      client,
      flag,
      variantSelector
    );
    const envConfig = flag.environments[selectedEnvironment];

    if (isPausingEnvironmentToVariant(envConfig, selectedVariant.id)) {
      output.warning(
        `Flag ${chalk.bold(flag.slug)} is already ${flag.state === 'archived' ? 'configured with' : 'serving'} ${formatVariantForDisplay(selectedVariant)} in ${selectedEnvironment}`
      );
      writeFlagsJson(client, 'flag', flag, 'unchanged');
      return 0;
    }

    const presentation = getSetPresentation(flag, selectedVariant);
    const updateMessage = await resolveFlagUpdateMessage(
      client,
      message,
      presentation.defaultMessage(selectedEnvironment)
    );

    output.spinner(presentation.spinner(selectedEnvironment));
    const updatedFlag = await updateFlag(client, project.id, flagArg, {
      environments: {
        [selectedEnvironment]: buildPausedEnvironmentConfig(
          envConfig,
          selectedVariant.id
        ),
      },
      message: updateMessage,
    });
    output.stopSpinner();

    if (writeFlagsJson(client, 'flag', updatedFlag, 'set')) return 0;
    output.success(
      flag.state === 'archived'
        ? `Archived flag ${chalk.bold(flag.slug)} configuration has been updated in ${chalk.bold(selectedEnvironment)}`
        : presentation.success(flag.slug, selectedEnvironment)
    );
    output.log(
      `  ${chalk.dim(flag.state === 'archived' ? 'Configured variant:' : 'Serving variant:')} ${formatVariantForDisplay(selectedVariant)}`
    );
  } catch (err) {
    output.stopSpinner();
    printError(err);
    return 1;
  }

  return 0;
}

async function resolveVariantToSet(
  client: Client,
  flag: Flag,
  selector: string | undefined
): Promise<FlagVariant> {
  if (selector) {
    const result = resolveVariant(selector, flag.variants);
    if (result.error || !result.variant) {
      throw new Error(result.error || `Variant "${selector}" not found`);
    }

    return result.variant;
  }

  if (!client.stdin.isTTY || isFlagsJsonOutput(client)) {
    throw new Error(
      'Missing required option --variant. Use --variant <VARIANT>, or run interactively in a terminal.'
    );
  }

  const selectedVariantId = await client.input.select({
    message: 'Select a variant to serve:',
    choices: flag.variants.map(variant => ({
      name: formatVariantForDisplay(variant),
      value: variant.id,
    })),
  });

  const selectedVariant = flag.variants.find(
    variant => variant.id === selectedVariantId
  );
  if (!selectedVariant) {
    throw new Error('No variant selected');
  }

  return selectedVariant;
}

function getSetPresentation(flag: Flag, variant: FlagVariant) {
  if (flag.kind === 'boolean' && variant.value === true) {
    return {
      spinner: (environment: string) => `Enabling flag in ${environment}...`,
      success: (slug: string, environment: string) =>
        `Feature flag ${chalk.bold(slug)} has been enabled in ${chalk.bold(environment)}`,
      defaultMessage: (environment: string) =>
        `Enabled for ${environment} via CLI`,
    };
  }

  if (flag.kind === 'boolean' && variant.value === false) {
    return {
      spinner: (environment: string) => `Disabling flag in ${environment}...`,
      success: (slug: string, environment: string) =>
        `Feature flag ${chalk.bold(slug)} has been disabled in ${chalk.bold(environment)}`,
      defaultMessage: (environment: string) =>
        `Disabled for ${environment} via CLI`,
    };
  }

  return {
    spinner: (environment: string) => `Setting variant in ${environment}...`,
    success: (slug: string, environment: string) =>
      `Feature flag ${chalk.bold(slug)} has been set in ${chalk.bold(environment)}`,
    defaultMessage: (environment: string) =>
      `Set variant for ${environment} via CLI`,
  };
}
