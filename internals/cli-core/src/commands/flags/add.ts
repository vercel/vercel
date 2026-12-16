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
import { createFlag } from '../../util/flags/create-flag';
import output from '../../output-manager';
import { FlagsCreateTelemetryClient } from '../../util/telemetry/commands/flags/add';
import { createSubcommand } from './command';
import { formatProject } from '../../util/projects/format-project';
import { printFlagDetails } from '../../util/flags/print-flag-details';
import {
  generateVariantId,
  parseVariantInput,
  validateVariantValue,
} from '../../util/flags/variant-input';
import type {
  CreateFlagRequest,
  FlagEnvironmentConfig,
  FlagKind,
  FlagVariant,
} from '../../util/flags/types';
import { resolveVariantOrThrow } from '../../util/flags/resolve-variant';
import { normalizeOptionalInput } from '../../util/flags/normalize-optional-input';
import {
  STANDARD_ENVIRONMENTS,
  type StandardEnvironment,
} from '../../util/target/standard-environments';
import { getLinkedFlagsProject, getProjectNameFromFlags } from './project';

type EnvironmentVariantSelectors = Partial<Record<StandardEnvironment, string>>;

export default async function create(
  client: Client,
  argv: string[]
): Promise<number> {
  return runFlagsJsonMutation(client, () => runCreate(client, argv));
}

async function runCreate(client: Client, argv: string[]): Promise<number> {
  const telemetryClient = new FlagsCreateTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(createSubcommand.options);
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (err) {
    printError(err);
    return 2;
  }

  const { args, flags } = parsedArgs;
  telemetryClient.trackCliFlagJson(flags['--json']);
  const [slug] = args;

  if (!slug) {
    output.error('Please provide a slug for the feature flag');
    output.log(`Example: ${getCommandName('flags create my-feature')}`);
    return 2;
  }

  const kind = (flags['--kind'] as FlagKind | undefined) || 'boolean';
  const description = flags['--description'] as string | undefined;
  const variantInputs = (flags['--variant'] as string[] | undefined) || [];
  const defaultVariantSelector = normalizeOptionalInput(
    flags['--default-variant'] as string | undefined
  );
  const environmentVariantInputs =
    (flags['--environment-variant'] as string[] | undefined) || [];
  const projectName = getProjectNameFromFlags(flags);

  telemetryClient.trackCliArgumentSlug(slug);
  telemetryClient.trackCliOptionProject(projectName);
  telemetryClient.trackCliOptionKind(kind);
  telemetryClient.trackCliOptionDescription(description);
  telemetryClient.trackCliOptionVariant(variantInputs);
  telemetryClient.trackCliOptionDefaultVariant(defaultVariantSelector);
  telemetryClient.trackCliOptionEnvironmentVariant(environmentVariantInputs);

  if (
    kind !== 'boolean' &&
    kind !== 'string' &&
    kind !== 'number' &&
    kind !== 'json'
  ) {
    output.error(
      `Invalid kind: ${kind}. Must be one of: boolean, string, number, json`
    );
    return 2;
  }

  let environmentVariantSelectors: EnvironmentVariantSelectors;
  try {
    environmentVariantSelectors = parseEnvironmentVariantInputs(
      environmentVariantInputs
    );
  } catch (err) {
    output.error((err as Error).message);
    return 2;
  }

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
  const projectSlugLink = formatProject(link.org.slug, project.name);

  let variants: FlagVariant[];
  try {
    variants = await getVariants(client, kind, variantInputs);
  } catch (err) {
    output.error((err as Error).message);
    return 1;
  }

  let environments: CreateFlagRequest['environments'];
  try {
    environments = resolveEnvironments(
      kind,
      variants,
      defaultVariantSelector,
      environmentVariantSelectors
    );
  } catch (err) {
    output.error((err as Error).message);
    return 2;
  }

  const request: CreateFlagRequest = {
    slug,
    kind,
    description: description || '',
    variants,
    environments,
  };

  try {
    output.spinner('Creating feature flag...');
    const flag = await createFlag(client, project.id, request);
    output.stopSpinner();

    if (writeFlagsJson(client, 'flag', flag, 'created')) return 0;
    output.success(
      `Feature flag ${chalk.bold(flag.slug)} created successfully`
    );
    printFlagDetails({
      flag,
      projectSlugLink,
      orgSlug: link.org.slug,
      projectName: project.name,
      showTimestamps: false,
    });
  } catch (err) {
    output.stopSpinner();
    printError(err);
    return 1;
  }

  return 0;
}

async function getVariants(
  client: Client,
  kind: FlagKind,
  variantInputs: string[]
): Promise<FlagVariant[]> {
  if (kind === 'boolean') {
    if (variantInputs.length > 0) {
      throw new Error(
        'Boolean flags always use true/false variants. Omit --variant when creating a boolean flag.'
      );
    }

    return getDefaultVariants(kind);
  }

  if (variantInputs.length > 0) {
    return variantInputs.map((input, index) =>
      parseVariantInput(input, kind, index)
    );
  }

  if (!client.stdin.isTTY || isFlagsJsonOutput(client)) {
    throw new Error(
      'Missing required option --variant. Use --variant <value>[=label] (repeat as needed), or run interactively in a terminal.'
    );
  }

  return collectVariantsInteractively(client, kind);
}

async function collectVariantsInteractively(
  client: Client,
  kind: 'string' | 'number' | 'json'
): Promise<FlagVariant[]> {
  const variants: FlagVariant[] = [];
  let addAnother = true;

  while (addAnother || variants.length === 0) {
    const variantNumber = variants.length + 1;
    const valueInput = await client.input.text({
      message:
        kind === 'json'
          ? `Enter JSON value for variant ${variantNumber}:`
          : `Enter value for variant ${variantNumber}:`,
      validate: value => {
        const result = validateVariantValue(value, kind);
        return result === null ? true : result;
      },
    });
    const label = await client.input.text({
      message: `Enter an optional label for variant ${variantNumber}:`,
    });

    variants.push(
      parseVariantInput(
        formatVariantInput(valueInput, label),
        kind,
        variants.length
      )
    );
    addAnother = await client.input.confirm('Add another variant?', false);
  }

  return variants;
}

function parseEnvironmentVariantInputs(
  inputs: string[]
): EnvironmentVariantSelectors {
  const selectors: EnvironmentVariantSelectors = {};

  for (const input of inputs) {
    const separatorIndex = input.indexOf('=');
    const environment =
      separatorIndex === -1
        ? input.trim()
        : input.slice(0, separatorIndex).trim();
    const variant =
      separatorIndex === -1 ? '' : input.slice(separatorIndex + 1).trim();

    if (!environment || !variant) {
      throw new Error(
        `Invalid --environment-variant ${chalk.bold(input)}. Use ENVIRONMENT=VARIANT, for example development=true.`
      );
    }

    if (!STANDARD_ENVIRONMENTS.includes(environment as StandardEnvironment)) {
      throw new Error(
        `Invalid environment in --environment-variant ${chalk.bold(input)}. Must be one of: ${STANDARD_ENVIRONMENTS.join(', ')}`
      );
    }

    const standardEnvironment = environment as StandardEnvironment;
    if (selectors[standardEnvironment] !== undefined) {
      throw new Error(
        `--environment-variant was passed more than once for ${chalk.bold(environment)}. Pass each environment once.`
      );
    }

    selectors[standardEnvironment] = variant;
  }

  return selectors;
}

function resolveEnvironments(
  kind: FlagKind,
  variants: FlagVariant[],
  defaultVariantSelector: string | undefined,
  environmentVariantSelectors: EnvironmentVariantSelectors
): CreateFlagRequest['environments'] {
  const defaultVariant = defaultVariantSelector
    ? resolveVariantOrThrow(
        defaultVariantSelector,
        variants,
        '--default-variant'
      )
    : undefined;

  const environments: CreateFlagRequest['environments'] = {};
  for (const environment of STANDARD_ENVIRONMENTS) {
    const selector = environmentVariantSelectors[environment];
    const variant = selector
      ? resolveVariantOrThrow(
          selector,
          variants,
          '--environment-variant',
          `${environment}=${selector}`
        )
      : (defaultVariant ??
        getDefaultEnvironmentVariant(kind, variants, environment));

    environments[environment] = createEnvironmentConfig(
      variant.id,
      variant.id,
      false
    );
  }

  return environments;
}

function getDefaultEnvironmentVariant(
  kind: FlagKind,
  variants: FlagVariant[],
  environment: StandardEnvironment
): FlagVariant {
  if (kind === 'boolean' && environment === 'development') {
    return variants[1];
  }

  return variants[0];
}

function createEnvironmentConfig(
  pausedVariantId: string,
  fallthroughVariantId: string,
  active: boolean
): FlagEnvironmentConfig {
  return {
    revision: 0,
    active,
    pausedOutcome: {
      type: 'variant',
      variantId: pausedVariantId,
    },
    fallthrough: {
      type: 'variant',
      variantId: fallthroughVariantId,
    },
    rules: [],
    reuse: {
      active: false,
      environment: '',
    },
  };
}

function formatVariantInput(valueInput: string, label: string): string {
  const trimmedLabel = label.trim();
  return trimmedLabel ? `${valueInput}=${trimmedLabel}` : valueInput;
}

function getDefaultVariants(kind: FlagKind): FlagVariant[] {
  switch (kind) {
    case 'boolean':
      return [
        {
          id: generateVariantId(),
          value: false,
          label: 'Off',
          description: 'not enabled',
        },
        {
          id: generateVariantId(),
          value: true,
          label: 'On',
          description: 'enabled',
        },
      ];
    case 'string':
    case 'number':
    case 'json':
      throw new Error(`Default variants are not supported for kind: ${kind}`);
  }
}
