import { loadEnvConfig } from '@next/env';
import chalk from 'chalk';
import execa from 'execa';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { printError } from '../../util/error';
import { runSubcommand } from './command';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import output from '../../output-manager';
import { resolveProjectContext } from '../../util/projects/resolve-project-context';
import {
  getSelectedScope,
  rejectTargetConflict,
} from '../../util/projects/target-conflict';
import getEnvRecords, { pullEnvRecords } from '../../util/env/get-env-records';
import parseTarget from '../../util/parse-target';
import { getCommandName, getCommandNamePlain } from '../../util/pkg-name';
import { outputActionRequired } from '../../util/agent-output';
import type { EnvTelemetryClient } from '../../util/telemetry/commands/env';
import {
  SENSITIVE_ENV_VALUE_PLACEHOLDER,
  VERCEL_OIDC_TOKEN,
} from '../../util/env/constants';
import { isSecretEnvVar } from '../../util/env/env-var-config-secret-ui';
import {
  getLocalSecretFallbackMessage,
  getUnavailableSecretValuesMessage,
} from '../../util/env/secret-read-guidance';
import { toNativeChildCommand } from '../../util/native-child-command';

function printEnvRunWarning(message: string): void {
  output.print(`${chalk.yellow('!')} ${message}\n`);
}

export function omitUnavailableSecretPlaceholders(
  localEnv: Record<string, string | undefined>,
  secretKeys: Iterable<string>
): Record<string, string | undefined> {
  const safeLocalEnv = { ...localEnv };
  for (const key of secretKeys) {
    if (safeLocalEnv[key] === SENSITIVE_ENV_VALUE_PLACEHOLDER) {
      delete safeLocalEnv[key];
    }
  }
  return safeLocalEnv;
}

/**
 * Parses argv for the run subcommand, splitting on `--` to separate
 * vercel flags from the user's command.
 */
function parseRunArgs(argv: string[]) {
  const argvIndex = argv.indexOf('--');
  const hasDoubleDash = argvIndex !== -1;

  // Everything before '--' are the vercel env run flags
  const vercelArgs = hasDoubleDash ? argv.slice(2, argvIndex) : argv.slice(2);

  // Everything after '--' is the user's command
  const userCommand = hasDoubleDash ? argv.slice(argvIndex + 1) : [];

  return { vercelArgs, userCommand };
}

/**
 * Checks if --help was passed in the vercel args (before `--`).
 * Used by the parent to handle help consistently with other subcommands.
 */
export function needsHelpForRun(client: Client): boolean {
  const { vercelArgs } = parseRunArgs(client.argv);
  const flagsSpecification = getFlagsSpecification(runSubcommand.options);

  try {
    const parsedArgs = parseArguments(vercelArgs, flagsSpecification);
    return Boolean(parsedArgs.flags['--help']);
  } catch {
    return false;
  }
}

function resolveChildCommand(command: string[]): string[] | null {
  try {
    return toNativeChildCommand(command);
  } catch (err: unknown) {
    output.prettyError(err);
    return null;
  }
}

export default async function run(
  client: Client,
  telemetry: EnvTelemetryClient
): Promise<number> {
  const { vercelArgs, userCommand } = parseRunArgs(client.argv);

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(runSubcommand.options);

  try {
    parsedArgs = parseArguments(vercelArgs, flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }

  if (userCommand.length === 0) {
    outputActionRequired(
      client,
      {
        status: 'action_required',
        reason: 'missing_command',
        message:
          'No command provided. Use `--` to separate Vercel options from your command.',
        next: [{ command: getCommandNamePlain('env run -- <command>') }],
      },
      2
    );
    output.error(
      `No command provided. Use \`--\` to separate vercel options from your command.`
    );
    return 2;
  }

  // Resolve the selected project
  const projectFlag = parsedArgs.flags['--project'];
  const projectName = projectFlag?.trim() ? projectFlag : undefined;
  telemetry.trackCliOptionProject(projectName);

  // Read before the lookup: a linked project sets the current team below.
  const selectedScope = getSelectedScope(client);
  const link = await resolveProjectContext({
    client,
    projectNameOrId: projectName,
    allowOwnerLookupFallback: true,
    allowProjectLookupFallback: true,
  });
  if (link.status === 'error') {
    return link.exitCode;
  } else if (link.status === 'not_linked') {
    outputActionRequired(
      client,
      {
        status: 'action_required',
        reason: 'not_linked',
        message:
          "Your codebase isn't linked to a project on Vercel. Run `vercel link`, then retry this command.",
        next: [{ command: getCommandNamePlain('link') }],
      },
      1
    );
    output.error(
      `Your codebase isn't linked to a project on Vercel. Run ${getCommandName(
        'link'
      )} to begin.`
    );
    return 1;
  }

  // A linked directory names its own team. A scope that disagrees stops here.
  const conflict = await rejectTargetConflict(client, link, selectedScope, {
    commandName: 'vercel env run',
    projectOption: projectName,
    // What this check returned before the commands shared it.
    exitCode: 2,
    argumentsHint: '-- <command>',
  });
  if (conflict !== undefined) {
    return conflict;
  }

  client.config.currentTeam =
    link.org.type === 'team' ? link.org.id : undefined;

  const environment =
    parseTarget({
      flagName: 'environment',
      flags: parsedArgs.flags,
    }) || 'development';

  const gitBranch = parsedArgs.flags['--git-branch'];

  output.spinner(`Downloading \`${environment}\` environment variables`);

  const records = await pullEnvRecords(
    client,
    link.project.id,
    'vercel-cli:env:run',
    {
      target: environment,
      gitBranch,
    }
  );

  output.stopSpinner();

  output.debug(
    `Running command with ${Object.keys(records.env).length} environment variables`
  );

  // Read this before the local env files load. The loader writes file values
  // into `process.env`, and after that a value from a file looks like a value
  // from the caller.
  const callerOidcToken = process.env[VERCEL_OIDC_TOKEN];

  // A local env file must not choose the child's executable.
  const nativeCommand = resolveChildCommand(userCommand);
  if (nativeCommand === null) {
    return 1;
  }

  let localEnv: Record<string, string | undefined> = {};
  try {
    localEnv = loadEnvConfig(client.cwd, true).combinedEnv;
  } catch (err) {
    output.debug(`Failed to load local env files: ${err}`);
  }

  const localPlaceholderKeys = Object.entries(localEnv)
    .filter(([, value]) => value === SENSITIVE_ENV_VALUE_PLACEHOLDER)
    .map(([key]) => key);
  const safeLocalEnv = omitUnavailableSecretPlaceholders(
    localEnv,
    localPlaceholderKeys
  );
  const processPlaceholderKeys = Object.keys(records.env).filter(
    key => process.env[key] === SENSITIVE_ENV_VALUE_PLACEHOLDER
  );
  const safeProcessEnv = omitUnavailableSecretPlaceholders(
    process.env,
    processPlaceholderKeys
  );
  const unavailableCandidateKeys = new Set(
    Object.entries(records.env)
      .filter(
        ([key, value]) => !value && !safeLocalEnv[key] && !safeProcessEnv[key]
      )
      .map(([key]) => key)
  );
  if (unavailableCandidateKeys.size > 0) {
    try {
      const { envs } = await getEnvRecords(
        client,
        link.project.id,
        'vercel-cli:env:run',
        { target: environment, gitBranch }
      );
      const unavailableSecretKeys = envs.filter(
        env => isSecretEnvVar(env) && unavailableCandidateKeys.has(env.key)
      );
      if (unavailableSecretKeys.length > 0) {
        printEnvRunWarning(
          `${getUnavailableSecretValuesMessage(
            environment,
            unavailableSecretKeys.length
          )}${getLocalSecretFallbackMessage(unavailableSecretKeys.length)}`
        );
      }
    } catch {
      // The command can still run with the values returned by the pull API.
    }
  }

  const childEnv: Record<string, string | undefined> = {
    ...records.env,
    ...safeLocalEnv,
    ...safeProcessEnv,
  };
  // `vercel link` and `vercel env pull` write `VERCEL_OIDC_TOKEN` into a local
  // env file, and the token expires. The copy in the file is older than the
  // token that Vercel returned for this run, so it does not replace that
  // token. A token in the caller's process environment still wins.
  const pulledOidcToken = records.env[VERCEL_OIDC_TOKEN];
  if (pulledOidcToken && callerOidcToken === undefined) {
    if (childEnv[VERCEL_OIDC_TOKEN] !== pulledOidcToken) {
      output.debug(
        `Using the ${VERCEL_OIDC_TOKEN} from Vercel, not the copy in a local env file`
      );
    }
    childEnv[VERCEL_OIDC_TOKEN] = pulledOidcToken;
  }

  try {
    const [file, ...args] = nativeCommand;
    const result = await execa(file, args, {
      cwd: client.cwd,
      stdio: 'inherit',
      reject: false,
      env: childEnv,
    });

    if (result instanceof Error && typeof result.exitCode !== 'number') {
      // Command does not exist or is not executable
      output.prettyError(result);
      return 1;
    }

    return result.exitCode;
  } catch (err: unknown) {
    output.prettyError(err);
    return 1;
  }
}
