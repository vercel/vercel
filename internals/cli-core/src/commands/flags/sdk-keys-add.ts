import { open, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  writeFlagsJsonError,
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
  shouldEmitNonInteractiveCommandError,
  writeAgentError,
} from '../../util/agent-output';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import { createSdkKey } from '../../util/flags/sdk-keys';
import { quoteArg } from '../../util/flags/quote-arg';
import output from '../../output-manager';
import { FlagsSdkKeysAddTelemetryClient } from '../../util/telemetry/commands/flags/sdk-keys';
import { sdkKeysAddSubcommand } from './command';
import type { CreateSdkKeyRequest } from '../../util/flags/types';
import { getLinkedFlagsProject, getProjectNameFromFlags } from './project';

const VALID_TYPES = ['server'] as const;
const VALID_ENVIRONMENTS = ['production', 'preview', 'development'];

function buildSdkKeysCreateNextCommand(
  client: Client,
  options: {
    sdkKeyType: (typeof VALID_TYPES)[number];
    environment?: string;
    label?: string;
    outputPath?: string;
  }
): string {
  const parts = [
    'flags sdk-keys create',
    `--type ${options.sdkKeyType}`,
    options.environment && VALID_ENVIRONMENTS.includes(options.environment)
      ? `--environment ${options.environment}`
      : '--environment <production|preview|development>',
  ];
  if (options.label) {
    parts.push(`--label ${quoteArg(options.label)}`);
  }
  if (options.outputPath) {
    parts.push(`--output ${quoteArg(options.outputPath)}`);
  } else if (isFlagsJsonOutput(client)) {
    parts.push('--output <PATH>');
  }
  if (isFlagsJsonOutput(client)) {
    parts.push('--json');
  }
  return buildCommandWithGlobalFlags(client.argv, parts.join(' '), undefined, {
    preserveProject: true,
  });
}

export default async function sdkKeysAdd(
  client: Client,
  argv: string[]
): Promise<number> {
  return runFlagsJsonMutation(client, () => runSdkKeysAdd(client, argv));
}

async function runSdkKeysAdd(client: Client, argv: string[]): Promise<number> {
  const telemetryClient = new FlagsSdkKeysAddTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(
    sdkKeysAddSubcommand.options
  );
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (err) {
    printError(err);
    return 2;
  }

  const { flags } = parsedArgs;
  telemetryClient.trackCliFlagJson(flags['--json']);
  const explicitType = flags['--type'] as string | undefined;
  let environment = flags['--environment'] as string | undefined;
  const label = flags['--label'] as string | undefined;
  const outputPath = flags['--output'] as string | undefined;
  const projectName = getProjectNameFromFlags(flags);

  telemetryClient.trackCliOptionProject(projectName);
  telemetryClient.trackCliOptionType(explicitType);
  telemetryClient.trackCliOptionEnvironment(environment);
  telemetryClient.trackCliOptionLabel(label);
  telemetryClient.trackCliOptionOutput(outputPath);

  const sdkKeyType = (explicitType ?? 'server') as (typeof VALID_TYPES)[number];
  const emitNonInteractiveError = shouldEmitNonInteractiveCommandError(client);

  if (!VALID_TYPES.includes(sdkKeyType)) {
    if (emitNonInteractiveError) {
      writeAgentError(client, {
        status: AGENT_STATUS.ERROR,
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message: `Invalid type: ${sdkKeyType}. Must be one of: ${VALID_TYPES.join(', ')}`,
        next: [
          {
            command: buildSdkKeysCreateNextCommand(client, {
              sdkKeyType: 'server',
              environment,
              label,
              outputPath,
            }),
            when: 'use a valid type (server)',
          },
        ],
      });
      return 2;
    }
    output.error(
      `Invalid type: ${sdkKeyType}. Must be one of: ${VALID_TYPES.join(', ')}`
    );
    return 2;
  }

  if (environment !== undefined && !VALID_ENVIRONMENTS.includes(environment)) {
    if (emitNonInteractiveError) {
      writeAgentError(client, {
        status: AGENT_STATUS.ERROR,
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message: `Invalid environment: ${environment}. Must be one of: ${VALID_ENVIRONMENTS.join(', ')}`,
        next: [
          {
            command: buildSdkKeysCreateNextCommand(client, {
              sdkKeyType,
              label,
              outputPath,
            }),
            when: 'use a valid environment (production, preview, or development)',
          },
        ],
      });
      return 2;
    }
    output.error(
      `Invalid environment: ${environment}. Must be one of: ${VALID_ENVIRONMENTS.join(', ')}`
    );
    return 2;
  }

  const link = await getLinkedFlagsProject(client, projectName);
  if (link.status === 'error') {
    return link.exitCode;
  } else if (link.status === 'not_linked') {
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: AGENT_REASON.NOT_LINKED,
          message: 'Your codebase is not linked to a project. Run link first.',
          next: [
            {
              command: buildCommandWithGlobalFlags(client.argv, 'link'),
              when: 'link the project',
            },
          ],
        },
        1
      );
      return 1;
    }
    output.error(
      `Your codebase isn't linked to a project on Vercel. Pass --project <name>, or run ${getCommandName('link')} to link it.`
    );
    return 1;
  }

  client.config.currentTeam =
    link.org.type === 'team' ? link.org.id : undefined;

  const { project } = link;

  // Prompt for environment if not provided
  if (!environment) {
    if (emitNonInteractiveError) {
      writeAgentError(client, {
        status: AGENT_STATUS.ERROR,
        reason: AGENT_REASON.MISSING_ARGUMENTS,
        message:
          'Please provide --environment (production, preview, or development) for the SDK key.',
        next: [
          {
            command: buildSdkKeysCreateNextCommand(client, {
              sdkKeyType,
              label,
              outputPath,
            }),
            when: 'create an SDK key for a specific environment',
          },
        ],
      });
      return 2;
    }
    if (!client.stdin.isTTY) {
      output.error(
        'Please provide --environment (production, preview, or development) for the SDK key.'
      );
      return 2;
    }
    environment = await client.input.select({
      message: 'Select the environment:',
      choices: VALID_ENVIRONMENTS.map(env => ({
        name: env,
        value: env,
      })),
    });
  }

  // Optionally prompt for label (skip in non-interactive)
  let finalLabel = label;
  if (
    !finalLabel &&
    client.stdin.isTTY &&
    !isFlagsJsonOutput(client) &&
    !client.nonInteractive
  ) {
    finalLabel = await client.input.text({
      message:
        'Enter an optional label for this SDK key (press Enter to skip):',
    });
    if (finalLabel === '') {
      finalLabel = undefined;
    }
  }

  if (isFlagsJsonOutput(client) && !outputPath) {
    return writeFlagsJsonError(
      client,
      'missing_arguments',
      'SDK key credentials are only shown once. Pass --output <PATH> to save them securely.',
      ['--output', '<PATH>'],
      'Replace <PATH> with the credential output file path.'
    );
  }

  const request: CreateSdkKeyRequest = {
    sdkKeyType,
    environment,
    label: finalLabel,
  };

  let credentialFile: Awaited<ReturnType<typeof open>> | undefined;
  const resolvedOutputPath = outputPath ? resolve(outputPath) : undefined;

  try {
    if (resolvedOutputPath) {
      credentialFile = await open(resolvedOutputPath, 'wx', 0o600);
      await credentialFile.chmod(0o600);
    }

    output.spinner('Creating SDK key...');
    const key = await createSdkKey(client, project.id, request);
    output.stopSpinner();

    if (credentialFile) {
      const openCredentialFile = credentialFile;
      try {
        await openCredentialFile.writeFile(
          `${JSON.stringify(
            {
              keyValue: key.keyValue,
              connectionString: key.connectionString,
            },
            null,
            2
          )}
`
        );
        await openCredentialFile.close();
        credentialFile = undefined;
      } catch (error) {
        await openCredentialFile.close();
        credentialFile = undefined;
        if (resolvedOutputPath) {
          await unlink(resolvedOutputPath).catch(() => undefined);
        }
        throw new Error(
          `SDK key ${key.hashKey} was created, but its credential could not be written to ${resolvedOutputPath}. Revoke the key before creating another one.`,
          { cause: error }
        );
      }
    }

    if (
      writeFlagsJson(
        client,
        'sdkKey',
        {
          hashKey: key.hashKey,
          type: key.type,
          environment: key.environment,
          label: key.label,
        },
        'created',
        { credentialFile: resolvedOutputPath }
      )
    ) {
      return 0;
    }
    output.success('SDK key created successfully');
    output.print('\n');
    output.print(`  ${chalk.dim('Hash Key:')}     ${key.hashKey}\n`);
    output.print(`  ${chalk.dim('Type:')}         ${key.type}\n`);
    output.print(`  ${chalk.dim('Environment:')}  ${key.environment}\n`);
    if (key.label) {
      output.print(`  ${chalk.dim('Label:')}        ${key.label}\n`);
    }
    if (resolvedOutputPath) {
      output.print(
        `  ${chalk.dim('Credential file:')} ${resolvedOutputPath}\n`
      );
      return 0;
    }

    // Show the key value if it's returned (only on creation)
    if (key.keyValue) {
      output.print('\n');
      output.warn('Save this key - it will not be shown again:');
      output.print(`\n  ${chalk.cyan(key.keyValue)}\n`);
    }

    if (key.connectionString) {
      output.print('\n');
      output.log(`${chalk.dim('Connection string:')}`);
      output.print(`  ${chalk.cyan(key.connectionString)}\n`);
    }
  } catch (err) {
    output.stopSpinner();
    if (credentialFile) {
      await credentialFile.close();
      if (resolvedOutputPath) {
        await unlink(resolvedOutputPath).catch(() => undefined);
      }
    }
    printError(err);
    return 1;
  }

  return 0;
}
