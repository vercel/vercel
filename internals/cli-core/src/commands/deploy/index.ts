import {
  getPlatformEnv,
  getPrettyError,
  getSupportedNodeVersion,
  findPackageJson,
  normalizeFunctionTriggers,
} from '@vercel/build-utils';
import {
  fileNameSymbol,
  continueDeployment,
  VALID_ARCHIVE_FORMATS,
  inspectDeploymentFiles,
  type ArchiveFormat,
  type Dictionary,
  type VercelConfig,
} from '@vercel/client';
import { errorToString, isError } from '@vercel/error-utils';
import { getFetchDispatcher } from '../../util/fetch';
import { warnRetryAfterWait } from '../../util/rate-limit-retry';
import type {
  Deployment,
  Project,
  ProjectLinked,
} from '@vercel-internals/types';
import type { DeploymentFramework } from '../../util/deploy/resolve-deployment-framework-preset';
import bytes from 'bytes';
import chalk from 'chalk';
import fs from 'fs-extra';
import ms from 'ms';
import { tmpdir } from 'os';
import { basename, dirname, extname, join, relative, resolve, sep } from 'path';
import Now, { type CreateOptions } from '../../util';
import type Client from '../../util/client';
import { readLocalConfig } from '../../util/config/files';
import { localConfigFlagPath } from '../../util/config/local-path';
import { compileVercelConfig } from '../../util/compile-vercel-config';
import { createGitMeta } from '../../util/create-git-meta';
import { getGitExecutable } from '../../util/git-executable';
import createDeploy from '../../util/deploy/create-deploy';
import {
  buildCreateIfMissingCommand,
  ENV_VALUE_PLACEHOLDER,
  findEnvPlaceholder,
  PROJECT_PLACEHOLDER,
} from '../../util/deploy/create-if-missing-command';
import {
  FIRST_DEPLOYMENT_PRODUCTION_NOTICE,
  hasEarlierDeployment,
  isNonProductionTarget,
  refuseFirstDeployment,
} from '../../util/deploy/first-deployment-environment';
import {
  isIgnoredFile,
  resolveSingleFileProject,
  getSingleFileNameError,
  singleFileConfig,
  singleFileMeta,
  singleFileProjectSettings,
  singleFileTargetArgs,
  stageSingleFile,
} from '../../util/deploy/single-file';
import {
  aliasLonePageInOutput,
  isStaticFolderDeploy,
} from '../../util/deploy/static-folder';
import { getBuildMachineResourceConfig } from '../../util/deploy/get-build-machine-resource-config';
import { getDeploymentChecks } from '../../util/deploy/get-deployment-checks';
import { getDeploymentCheckRuns } from '../../util/deploy/get-deployment-check-runs';
import { getDeploymentCheckRunLogs } from '../../util/deploy/get-deployment-check-run-logs';
import getPrebuiltJson from '../../util/deploy/get-prebuilt-json';
import { printDeploymentStatus } from '../../util/deploy/print-deployment-status';
import {
  getEnabledProtection,
  getProtectionForDeployment,
} from '../../util/deploy/get-enabled-protection';
import { getProductionUrl } from '../../util/deploy/get-production-url';
import {
  type DeploymentVerification,
  formatVerificationsFailure,
  parseVerifyPaths,
  type PathVerification,
  verifyDeployment,
  verifyDeploymentPaths,
} from '../../util/deploy/verify-deployment';
import { printPrebuiltFilePathMapIgnoreWarning } from '../../util/deploy/print-prebuilt-filepathmap-warning';
import {
  PREBUILT_REFERENCE_SKIPPED,
  reportSkippedPrebuiltReferences,
} from '../../util/deploy/prebuilt-reference-warning';
import type { JsonWarning } from '../../util/json-output';
import { getGitConnectRecommendation } from '../../util/deploy/get-git-connect-recommendation';
import { isValidArchive } from '../../util/deploy/validate-archive-format';
import { emoji, prependEmoji } from '../../util/emoji';
import { printError } from '../../util/error';
import {
  getRenamedOption,
  reportRenamedOptionError,
} from '../../util/renamed-option';
import {
  cliErrorFromUnknown,
  recordCliError,
} from '../../util/telemetry/cli-error';
import { SchemaValidationFailed } from '../../util/errors-ts';
import {
  AliasDomainConfigured,
  BuildError,
  BuildsRateLimited,
  ConflictingConfigFiles,
  ConflictingFilePath,
  ConflictingPathSegment,
  DeploymentNotFound,
  DeploymentsRateLimited,
  DomainNotFound,
  DomainNotVerified,
  DomainPermissionDenied,
  DomainVerificationFailed,
  DeprecatedNowJson,
  InvalidDomain,
  isAPIError,
  MissingBuildScript,
  NotDomainOwner,
  ProjectNotFound,
  TooManyRequests,
  UserAborted,
} from '../../util/errors-ts';
import getProjectByNameOrId from '../../util/projects/get-project-by-id-or-name';
import { parseArguments } from '../../util/get-args';
import getDeployment from '../../util/get-deployment';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import {
  getDeployFlagsSpecification,
  warnDeprecatedShorthands,
} from './deprecated-shorthands';
import { quoteArg } from '../../util/flags/quote-arg';
import getSubcommand from '../../util/get-subcommand';
import toHumanPath from '../../util/humanize-path';
import code from '../../util/output/code';
import highlight from '../../util/output/highlight';
import param from '../../util/output/param';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import stamp from '../../util/output/stamp';
import { parseEnv } from '../../util/parse-env';
import parseMeta from '../../util/parse-meta';
import {
  buildCommandWithYes,
  outputActionRequired,
  outputAgentError,
  quoteSafeSuggestionPath,
  quoteSuggestionToken,
  withGlobalFlags,
  writeAgentError,
} from '../../util/agent-output';
import { stripSensitiveAuthArgs } from '../../util/redact-args';
import {
  getCommandName,
  getCommandNamePlain,
  packageName,
} from '../../util/pkg-name';
import { getErrorCta } from '../../util/get-error-cta';
import link from '../../util/output/link';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import { pickOverrides } from '../../util/projects/project-settings';
import validatePaths, {
  resolvesInside,
  validateRootDirectory,
  validateUploadRoot,
} from '../../util/validate-paths';
import { type Command, help } from '../help';
import { getCommandAliases } from '..';
import {
  deployCommand,
  deprecatedArchiveSplitTgz,
  initSubcommand,
  continueSubcommand,
  describeSubcommand,
  waitSubcommand,
} from './command';
import parseTarget, {
  applyDeprecatedTargetFlag,
} from '../../util/parse-target';
import { DeployTelemetryClient } from '../../util/telemetry/commands/deploy';

const SAFE_DEPLOYMENT_TARGET = /^[A-Za-z0-9._-]+$/;

function getDeploymentStatusUnavailable(
  err: unknown,
  fallbackTarget?: string | null
): { message: string; deploymentId?: string } | undefined {
  if (
    !err ||
    typeof err !== 'object' ||
    !('code' in err) ||
    err.code !== 'deployment_status_unavailable'
  ) {
    return undefined;
  }
  const deploymentId =
    'deploymentId' in err &&
    typeof err.deploymentId === 'string' &&
    err.deploymentId
      ? err.deploymentId
      : fallbackTarget || undefined;
  const message =
    err instanceof Error
      ? err.message
      : 'message' in err && typeof err.message === 'string'
        ? err.message
        : 'Could not confirm deployment status.';
  return { message, deploymentId };
}

function buildDeploymentStatusUnavailablePayload(
  client: Client,
  info: { message: string; deploymentId?: string },
  extraWarnings: Record<string, unknown> = {}
) {
  const safeTarget =
    info.deploymentId && SAFE_DEPLOYMENT_TARGET.test(info.deploymentId)
      ? info.deploymentId
      : undefined;
  return {
    status: AGENT_STATUS.ERROR,
    reason: AGENT_REASON.UNKNOWN_OUTCOME,
    retryable: false,
    ...extraWarnings,
    message: info.message,
    data: {
      remote: 'may_continue' as const,
      ...(info.deploymentId ? { deploymentId: info.deploymentId } : {}),
    },
    ...(safeTarget
      ? {
          next: [
            {
              command: withGlobalFlags(client, `inspect ${safeTarget}`),
              when: 'check deployment status',
            },
          ],
        }
      : {}),
  };
}
import output from '../../output-manager';
import { PROJECT_EXPIRATION_TIMEFRAMES } from '../../util/projects/create-project';
import formatDate from '../../util/format-date';
import { ensureLink } from '../../util/link/ensure-link';
import { promptExperimentalServicesMigration } from '../../util/services/prompt-experimental-services-migration';
import { detectExplicitScope } from '../../util/get-scope';
import {
  hasLocalProjectLink,
  isOwnerLookupUnavailableLink,
  isProjectReadLink,
  isRemoteLookupSkippedLink,
} from '../../util/projects/link';
import { UploadErrorMissingArchive } from '../../util/deploy/process-deployment';
import {
  BLOCKED_DEPLOYMENT_REASON,
  getBlockedDeploymentDetails,
  getBlockedDeploymentMessage,
  getBlockedDeploymentNext,
  isBlockedDeployment,
  printBlockedDeployment,
} from '../../util/deploy/blocked-deployment';
import { isGuidanceEnabled } from '../../util/guidance/is-enabled';
import { validateJsonOutput } from '../../util/output-format';
import {
  handleAnonymousDeploymentError,
  runImplicitBuild,
  setupAnonymousDeployment,
  validateAnonymousTarget,
} from './anonymous';
import {
  getDeploymentEnvironment,
  getDeploymentEnvironmentLabel,
} from '../../util/deploy/deployment-environment';
import { isDeploying } from '../../util/deploy/is-deploying';

const COMMAND_CONFIG = {
  init: getCommandAliases(initSubcommand),
  continue: getCommandAliases(continueSubcommand),
  describe: getCommandAliases(describeSubcommand),
  wait: getCommandAliases(waitSubcommand),
};

const SAFE_TEAM_SLUG = /^[a-z0-9._-]+$/i;

function normalizePositionalPathForSuggestion(pathValue: string): string {
  return pathValue.startsWith('-') ? `./${pathValue}` : pathValue;
}

/** The `--scope` option for the team of a link, when no option names a scope. */
function getLinkScopeFlag(
  client: Client,
  link: ProjectLinked
): string | undefined {
  return !detectExplicitScope(client) &&
    link.org.type === 'team' &&
    link.org.slug &&
    !isOwnerLookupUnavailableLink(link) &&
    SAFE_TEAM_SLUG.test(link.org.slug)
    ? `--scope ${quoteSuggestionToken(link.org.slug)}`
    : undefined;
}

/**
 * Returns the canonical `vercel link` command when a `--project` directory
 * deploy ran in an unlinked directory, or `undefined` if the directory is
 * already linked locally, pinned through `VERCEL_PROJECT_ID`, or has a path
 * that cannot be quoted safely for the platform's shell.
 */
async function getUnlinkedProjectLinkCommand(
  client: Client,
  projectCwd: string,
  link: ProjectLinked,
  positionalPath?: string
): Promise<string | undefined> {
  if (getPlatformEnv('PROJECT_ID')) {
    return undefined;
  }
  if (await hasLocalProjectLink(client, projectCwd)) {
    return undefined;
  }
  const parts = ['link'];
  if (positionalPath) {
    const hasExplicitCwd = client.argv
      .slice(2)
      .some(arg => arg === '--cwd' || arg.startsWith('--cwd='));
    const rawTarget = hasExplicitCwd
      ? projectCwd
      : normalizePositionalPathForSuggestion(positionalPath);
    const quotedTarget = quoteSafeSuggestionPath(rawTarget);
    if (!quotedTarget) {
      return undefined;
    }
    parts.push(`--cwd ${quotedTarget}`);
  }
  const scopeFlag = getLinkScopeFlag(client, link);
  if (scopeFlag) {
    parts.push(scopeFlag);
  }
  return withGlobalFlags(client, parts.join(' '), { preserveProject: true });
}

function retryDeployNext(
  command: string | undefined,
  when = 'retry deploy'
): Array<{ command: string; when: string }> {
  return command ? [{ command, when }] : [];
}

function buildDeployFollowUpCommand(
  client: Client,
  options: {
    positionalPath?: string;
    prod?: boolean;
    temporary?: boolean;
    preserveProject?: boolean;
  }
): string | undefined {
  const parts = ['deploy'];
  if (options.positionalPath) {
    const quoted = quoteSafeSuggestionPath(
      normalizePositionalPathForSuggestion(options.positionalPath)
    );
    if (!quoted) {
      return undefined;
    }
    parts.push(quoted);
  }
  if (options.prod) {
    parts.push('--prod');
  }
  if (options.temporary) {
    parts.push('--temporary');
  }
  return withGlobalFlags(client, parts.join(' '), {
    preserveProject: options.preserveProject,
  });
}

export default async (client: Client): Promise<number> => {
  const telemetryClient = new DeployTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArguments = null;

  const flagsSpecification = getDeployFlagsSpecification(deployCommand.options);

  // #region Argument Parsing
  try {
    parsedArguments = parseArguments(client.argv.slice(2), flagsSpecification, {
      permissive: true,
    });
  } catch (error) {
    printError(error);
    return 2;
  }

  // Strip the command name from the args
  const subArgs =
    parsedArguments.args[0] === deployCommand.name
      ? parsedArguments.args.slice(1)
      : parsedArguments.args;

  const { subcommand, subcommandOriginal } = getSubcommand(
    subArgs,
    COMMAND_CONFIG
  );

  function printSubcommandHelp(command: Command) {
    output.print(
      help(command, {
        stream: client.stderr,
        parent: deployCommand,
        columns: client.stderr.columns,
      })
    );
  }

  switch (subcommand) {
    case 'init':
      if (parsedArguments.flags['--help']) {
        telemetryClient.trackCliFlagHelp('deploy', subcommandOriginal);
        printSubcommandHelp(initSubcommand);
        return 0;
      }
      telemetryClient.trackCliSubcommandInit(subcommandOriginal);
      return handleInitDeployment(client, telemetryClient);

    case 'continue':
      if (parsedArguments.flags['--help']) {
        telemetryClient.trackCliFlagHelp('deploy', subcommandOriginal);
        printSubcommandHelp(continueSubcommand);
        return 0;
      }
      telemetryClient.trackCliSubcommandContinue(subcommandOriginal);
      return handleContinueSubcommand(client, telemetryClient);

    case 'describe':
      if (parsedArguments.flags['--help']) {
        telemetryClient.trackCliFlagHelp('deploy', subcommandOriginal);
        printSubcommandHelp(describeSubcommand);
        return 0;
      }
      telemetryClient.trackCliSubcommandDescribe(subcommandOriginal);
      // Loaded here: it pulls in zod and YAML parsing that a deploy never uses.
      return (await import('./describe')).default(client);

    case 'wait':
      if (parsedArguments.flags['--help']) {
        telemetryClient.trackCliFlagHelp('deploy', subcommandOriginal);
        printSubcommandHelp(waitSubcommand);
        return 0;
      }
      telemetryClient.trackCliSubcommandWait(subcommandOriginal);
      return (await import('./wait')).default(client);

    default:
      if (parsedArguments.flags['--help']) {
        telemetryClient.trackCliFlagHelp('deploy');
        output.print(
          help(deployCommand, {
            stream: client.stderr,
            columns: client.stderr.columns,
          })
        );
        return 0;
      }
      return handleDefaultDeploy(client, telemetryClient);
  }
};

function hasLocalConfigOverride(): boolean {
  return Boolean(localConfigFlagPath());
}

async function compileConfigUnlessOverridden(workPath: string): Promise<void> {
  // --local-config names the config outright; compiling the checkout runs its code.
  if (!hasLocalConfigOverride()) {
    await compileVercelConfig(workPath);
  }
}

async function handleInitDeployment(
  client: Client,
  telemetryClient: DeployTelemetryClient
): Promise<number> {
  // Re-parse with init-specific flags
  const flagsSpecification = getDeployFlagsSpecification(
    initSubcommand.options
  );
  let parsedArguments;
  try {
    parsedArguments = parseArguments(client.argv.slice(2), flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }
  warnDeprecatedShorthands(client, initSubcommand.options);

  telemetryClient.trackCliFlagJson(parsedArguments.flags['--json']);
  telemetryClient.trackCliOptionFormat(parsedArguments.flags['--format']);
  telemetryClient.trackCliOptionProject(parsedArguments.flags['--project']);

  const projectNameOrId = parsedArguments.flags['--project'];

  const formatResult = validateJsonOutput(parsedArguments.flags);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }
  const asJson = formatResult.jsonOutput || client.nonInteractive;

  if (!applyDeprecatedTargetFlag(client, parsedArguments.flags)) {
    return 2;
  }

  const envPlaceholderExit = rejectEnvPlaceholder(
    client,
    parsedArguments.flags,
    'deploy init --help'
  );
  if (envPlaceholderExit !== undefined) {
    return envPlaceholderExit;
  }

  // Strip 'deploy' and 'init' from args
  let args = parsedArguments.args;
  if (args[0] === 'deploy') args = args.slice(1);
  if (args[0] === 'init') args = args.slice(1);

  let paths;
  if (args.length > 0) {
    paths = args.map(item => resolve(client.cwd, item));
    telemetryClient.trackCliArgumentProjectPath(paths[0]);
  } else {
    paths = [client.cwd];
  }

  const pathValidation = await validatePaths(client, paths);
  if (!pathValidation.valid) {
    return pathValidation.exitCode;
  }

  await compileConfigUnlessOverridden(paths[0]);
  const shouldUseEarlyLocalConfig = paths[0] === client.cwd;
  let localConfig = shouldUseEarlyLocalConfig
    ? client.localConfig || readLocalConfig(paths[0])
    : readLocalConfig(paths[0]);

  if (localConfig) {
    client.localConfig = localConfig;
    const { version } = localConfig;
    const file = highlight(localConfig[fileNameSymbol]!);
    const prop = code('version');

    if (version) {
      if (typeof version === 'number') {
        if (version !== 2) {
          const two = code(String(2));
          output.error(
            `The value of the ${prop} property within ${file} can only be ${two}.`
          );
          return 1;
        }
      } else {
        output.error(
          `The ${prop} property inside your ${file} file must be a number.`
        );
        return 1;
      }
    }
  }

  const { log, debug, error } = output;
  const quiet = !client.stdout.isTTY;
  let { path: cwd } = pathValidation;
  const autoConfirm = parsedArguments.flags['--yes'];

  const target = parseTarget({
    flagName: 'environment',
    flags: parsedArguments.flags,
  });
  telemetryClient.trackTargetEnvironment(target);

  const parsedArchive = parsedArguments.flags['--archive'];
  if (
    typeof parsedArchive === 'string' &&
    !(
      isValidArchive(parsedArchive) ||
      parsedArchive === deprecatedArchiveSplitTgz
    )
  ) {
    output.error(`Format must be one of: ${VALID_ARCHIVE_FORMATS.join(', ')}`);
    return 2;
  }
  if (parsedArchive === deprecatedArchiveSplitTgz) {
    output.print(
      `${prependEmoji(
        `${param('--archive=tgz')} now has the same behavior as ${param(
          '--archive=split-tgz'
        )}. Please use ${param('--archive=tgz')} instead.`,
        emoji('warning')
      )}\n`
    );
  }

  const cliMeta = parseMeta(parsedArguments.flags['--meta']);
  const isV0 = cliMeta.v0 === 'true';

  // Resolve the Git launcher while project lookup is in progress.
  void getGitExecutable(cwd);
  const refuseInitFirstDeployment = (newProject: boolean) =>
    refuseFirstDeployment(client, {
      target: target as string,
      newProject,
      prodCommand: buildProdCommand(
        ['init', ...args],
        parsedArguments.flags,
        client.argv
      ),
    });
  const link = await ensureLink('deploy', client, cwd, {
    autoConfirm,
    // Only explicit names: the folder-name fallback is derived inside
    // `setupAndLink`, and passing it would suppress Git-match suggestions.
    projectName: projectNameOrId ?? localConfig?.name,
    failIfNotFound: !!projectNameOrId,
    allowOwnerLookupFallback: true,
    v0: isV0,
    beforeCreateProject: isNonProductionTarget(target)
      ? () => refuseInitFirstDeployment(true)
      : undefined,
  });
  if (typeof link === 'number') {
    return link;
  }

  const { org, project } = link;
  const rootDirectory = project.rootDirectory;
  const sourceFilesOutsideRootDirectory =
    project.sourceFilesOutsideRootDirectory ?? true;
  const uploadRoot = await validateUploadRoot(client, cwd, link.repoRoot);
  if (!uploadRoot.valid) {
    return uploadRoot.exitCode;
  }
  cwd = uploadRoot.path;

  const contextName = org.slug;
  client.config.currentTeam = org.type === 'team' ? org.id : undefined;

  if (
    isNonProductionTarget(target) &&
    !(await hasEarlierDeployment(
      client,
      org,
      project.id,
      isRemoteLookupSkippedLink(link) ? undefined : project.latestDeployments
    ))
  ) {
    return refuseInitFirstDeployment(false);
  }

  if (
    rootDirectory &&
    (await validateRootDirectory(
      cwd,
      join(cwd, rootDirectory),
      project
        ? `To change your Project Settings, go to https://vercel.com/${org?.slug}/${project.name}/settings`
        : ''
    )) === false
  ) {
    return 1;
  }

  if (
    !hasLocalConfigOverride() &&
    (await promptExperimentalServicesMigration({
      client,
      cwd: join(cwd, rootDirectory || ''),
      autoConfirm: Boolean(parsedArguments.flags['--yes']),
      nonInteractive: client.nonInteractive,
    }))
  ) {
    localConfig = readLocalConfig(join(cwd, rootDirectory || ''));
  }

  if (rootDirectory) {
    const rootDirectoryPath = join(cwd, rootDirectory);
    await compileConfigUnlessOverridden(rootDirectoryPath);
    const rootDirectoryConfig = readLocalConfig(rootDirectoryPath);

    if (rootDirectoryConfig) {
      debug(`Read local config from root directory (${rootDirectory})`);
      localConfig = rootDirectoryConfig;
    } else if (localConfig) {
      output.print(
        `${prependEmoji(
          `The ${highlight(
            localConfig[fileNameSymbol]!
          )} file should be inside of the provided root directory.`,
          emoji('warning')
        )}\n`
      );
    }
  }

  localConfig = localConfig || {};

  if (localConfig.name) {
    output.print(
      `${prependEmoji(
        `The ${code('name')} property in ${highlight(
          localConfig[fileNameSymbol]!
        )} is deprecated (https://vercel.link/name-prop)`,
        emoji('warning')
      )}\n`
    );
  }

  const isObject = (item: any) =>
    Object.prototype.toString.call(item) === '[object Object]';

  if (typeof localConfig.env !== 'undefined' && !isObject(localConfig.env)) {
    error(
      `The ${code('env')} property in ${highlight(
        localConfig[fileNameSymbol]!
      )} needs to be an object`
    );
    return 1;
  }

  if (typeof localConfig.build !== 'undefined') {
    if (!isObject(localConfig.build)) {
      error(
        `The ${code('build')} property in ${highlight(
          localConfig[fileNameSymbol]!
        )} needs to be an object`
      );
      return 1;
    }

    if (
      typeof localConfig.build.env !== 'undefined' &&
      !isObject(localConfig.build.env)
    ) {
      error(
        `The ${code('build.env')} property in ${highlight(
          localConfig[fileNameSymbol]!
        )} needs to be an object`
      );
      return 1;
    }
  }

  const meta = Object.assign({}, parseMeta(localConfig.meta), cliMeta);

  // Observational path of the project dir relative to the git root — not the
  // project `rootDirectory` setting (though they often resolve to the same path).
  const gitMetadata = client.withTrace('vc.cli.deploy.git_metadata', () =>
    createGitMeta(join(cwd, project.rootDirectory || ''), project)
  );
  void gitMetadata.catch(() => {});

  const deploymentEnv = Object.assign(
    {},
    parseEnv(localConfig.env),
    parseEnv(parsedArguments.flags['--env'])
  );

  const deploymentBuildEnv = Object.assign(
    {},
    parseEnv(localConfig.build && localConfig.build.env),
    parseEnv(parsedArguments.flags['--build-env'])
  );

  try {
    await addProcessEnv(log, deploymentEnv);
    await addProcessEnv(log, deploymentBuildEnv);
  } catch (err: unknown) {
    error(errorToString(err));
    return 1;
  }

  const regionFlag = (parsedArguments.flags['--regions'] || '')
    .split(',')
    .map((s: string) => s.trim())
    .filter(Boolean);
  const regions = regionFlag.length > 0 ? regionFlag : localConfig.regions;

  const currentTeam = org.type === 'team' ? org.id : undefined;
  const now = new Now({
    client,
    currentTeam,
  });
  const deployStamp = stamp();
  const localConfigurationOverrides = pickOverrides(localConfig);

  const name = project.name;
  if (!name) {
    throw new Error(
      '`name` not found on project or provided by existing project'
    );
  }

  // init implies prebuilt, manual, and noWait
  const noWait = true;

  try {
    const autoAssignCustomDomains = parsedArguments.flags['--skip-domain']
      ? false
      : undefined;

    const createArgs: CreateOptions = {
      name,
      env: deploymentEnv as Dictionary<string>,
      build: { env: deploymentBuildEnv as Dictionary<string> },
      forceNew: parsedArguments.flags['--force'],
      withCache: parsedArguments.flags['--with-cache'],
      prebuilt: true,
      vercelOutputDir: undefined,
      rootDirectory,
      quiet,
      nowConfig: {
        ...normalizeFunctionTriggers(localConfig),
        images: undefined,
      },
      regions,
      meta,
      gitMetadata,
      deployStamp,
      target,
      skipAutoDetectionConfirmation: autoConfirm,
      noWait,
      withFullLogs: false,
      autoAssignCustomDomains,
      manual: true,
      jsonOutput: asJson,
      printUrlRows: !formatResult.jsonOutput,
      linkedProject: project,
    };

    if (!localConfig.builds || localConfig.builds.length === 0) {
      createArgs.projectSettings = {
        sourceFilesOutsideRootDirectory,
        rootDirectory,
        ...localConfigurationOverrides,
      };
    }

    const { packageJson } = await findPackageJson(
      join(cwd, project?.rootDirectory ?? ''),
      true,
      cwd
    );
    let nodeVersion: string | undefined;
    if (packageJson?.engines?.node) {
      try {
        const { range } = await getSupportedNodeVersion(
          packageJson.engines.node
        );
        nodeVersion = range;
      } catch (error) {
        if (error instanceof Error) {
          output.warn(error.message);
        }
      }
    }
    if (!createArgs.projectSettings) createArgs.projectSettings = {};
    createArgs.projectSettings.nodeVersion = nodeVersion;

    const deployment = await createDeploy(
      client,
      now,
      contextName,
      cwd,
      createArgs,
      org,
      !project,
      parsedArchive ? 'tgz' : undefined
    );

    const prebuiltRetryCommand = buildDeployFollowUpCommand(client, {
      positionalPath: args[0],
      preserveProject: true,
    });

    if (deployment instanceof NotDomainOwner) {
      recordCliError({ code: 'not_domain_owner' });
      if (client.nonInteractive) {
        client.stdout.write(
          `${JSON.stringify(
            {
              status: AGENT_STATUS.ERROR,
              reason: 'not_domain_owner',
              message: deployment.message,
              next: retryDeployNext(prebuiltRetryCommand),
            },
            null,
            2
          )}\n`
        );
        return 1;
      } else {
        output.error(deployment.message);
        return 1;
      }
    }

    if (deployment instanceof Error) {
      const deployError = cliErrorFromUnknown(deployment);
      recordCliError({
        ...deployError,
        code: deployError.code ?? 'deploy_failed',
      });
      const msg =
        deployment.message ||
        'An unexpected error occurred while deploying your project';
      if (client.nonInteractive) {
        const statusUnavailable = getDeploymentStatusUnavailable(
          deployment,
          now.url
        );
        client.stdout.write(
          `${JSON.stringify(
            statusUnavailable
              ? buildDeploymentStatusUnavailablePayload(
                  client,
                  statusUnavailable
                )
              : {
                  status: AGENT_STATUS.ERROR,
                  reason: 'deploy_failed',
                  message: msg,
                  next: retryDeployNext(prebuiltRetryCommand),
                },
            null,
            2
          )}\n`
        );
        return 1;
      } else {
        output.error(
          msg,
          undefined,
          'https://vercel.link/help',
          'Contact Support'
        );
        return 1;
      }
    }

    if (deployment.readyState === 'CANCELED') {
      recordCliError({ code: 'deployment_canceled' });
      if (asJson) {
        output.stopSpinner();
        const deploymentJson = getDeploymentOutputJson(
          deployment,
          client.apiUrl,
          {
            name: 'DEPLOYMENT_CANCELED',
            message: 'The deployment has been canceled.',
          }
        );
        const payload = client.nonInteractive
          ? {
              status: AGENT_STATUS.ERROR,
              reason: 'deployment_canceled',
              message: 'The deployment has been canceled.',
              deployment: deploymentJson,
              next: retryDeployNext(prebuiltRetryCommand),
            }
          : deploymentJson;
        client.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
      } else {
        output.print('The deployment has been canceled.\n');
      }
      return 1;
    }

    if (isBlockedDeployment(deployment)) {
      return handleBlockedDeployment(
        client,
        deployment,
        asJson,
        org.type === 'team' ? org.slug : undefined,
        prebuiltRetryCommand
      );
    }

    // Deployment Checks: deployment-alias check failed
    if (deployment.checks?.['deployment-alias']?.state === 'failed') {
      return handleFailedCheckRuns(
        client,
        deployment,
        asJson,
        prebuiltRetryCommand
      );
    }

    // v1 checks: uses checksConclusion from the deployment object
    if (deployment.checksConclusion === 'failed') {
      recordCliError({ code: 'checks_failed' });
      const { checks } = await getDeploymentChecks(client, deployment.id);
      const counters = new Map<string, number>();
      checks.forEach(c => {
        counters.set(c.conclusion, (counters.get(c.conclusion) ?? 0) + 1);
      });

      const counterList = Array.from(counters)
        .map(([name, no]) => `${no} ${name}`)
        .join(', ');
      if (asJson) {
        output.stopSpinner();
        const message = `Running Checks: ${counterList}`;
        const deploymentJson = getDeploymentOutputJson(
          deployment,
          client.apiUrl,
          {
            name: 'CHECKS_FAILED',
            message,
          }
        );
        const payload = client.nonInteractive
          ? {
              status: AGENT_STATUS.ERROR,
              reason: 'checks_failed',
              message,
              deployment: deploymentJson,
              next: retryDeployNext(prebuiltRetryCommand),
            }
          : deploymentJson;
        client.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
      } else {
        output.error(`Running Checks: ${counterList}`);
      }
      return 1;
    }

    if (deployment === null) {
      recordCliError({ code: 'upload_failed' });
      if (client.nonInteractive) {
        client.stdout.write(
          `${JSON.stringify(
            {
              status: AGENT_STATUS.ERROR,
              reason: 'upload_failed',
              message: 'Uploading failed. Please try again.',
              next: retryDeployNext(prebuiltRetryCommand),
            },
            null,
            2
          )}\n`
        );
        return 1;
      } else {
        error('Uploading failed. Please try again.');
        return 1;
      }
    }

    const prebuiltGuidanceEnabled = isGuidanceEnabled(client, undefined, true);
    const unlinkedProjectLinkCommand =
      (asJson || prebuiltGuidanceEnabled) && projectNameOrId
        ? await getUnlinkedProjectLinkCommand(client, cwd, link, args[0])
        : undefined;

    if (asJson) {
      output.stopSpinner();
      const deploymentJson = getDeploymentOutputJson(deployment, client.apiUrl);
      const isProduction = deployment.target === 'production';
      const isImplicitProduction = isProduction && target !== 'production';
      const payload = client.nonInteractive
        ? {
            status: AGENT_STATUS.OK,
            deployment: deploymentJson,
            message: formatReadyMessage(
              deployment.url,
              deploymentJson.productionUrl
            ),
            ...(isImplicitProduction
              ? {
                  hint: 'This is the project\u2019s first deployment, so it was assigned to production. Future deployments will be preview deployments unless you use --prod.',
                }
              : {}),
            next: [
              ...(unlinkedProjectLinkCommand
                ? [
                    {
                      command: unlinkedProjectLinkCommand,
                      when: 'Link this directory to the project',
                    },
                  ]
                : []),
              {
                command: withGlobalFlags(client, `inspect ${deployment.url}`),
                when: 'Inspect deployment',
              },
              // This step is `deploy --prod`, which makes a new deployment.
              // Offer it only after a deployment outside Production.
              ...(() => {
                if (isProduction) return [];
                const promoteCommand = buildDeployFollowUpCommand(client, {
                  positionalPath: args[0],
                  prod: true,
                  preserveProject: true,
                });
                return promoteCommand
                  ? [
                      {
                        command: promoteCommand,
                        when: 'Promote to production',
                      },
                    ]
                  : [];
              })(),
            ],
          }
        : deploymentJson;
      client.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
      return 0;
    }

    return printDeploymentStatus(
      client,
      deployment,
      deployStamp,
      noWait,
      false,
      true,
      undefined,
      undefined,
      undefined,
      prebuiltGuidanceEnabled ? unlinkedProjectLinkCommand : undefined,
      args[0]
    );
  } catch (err: unknown) {
    recordCliError(cliErrorFromUnknown(err));
    if (isError(err)) {
      debug(`Error: ${err}\n${err.stack}`);
    }

    if (err instanceof UploadErrorMissingArchive) {
      output.prettyError(err);
      return 1;
    }

    if (err instanceof NotDomainOwner) {
      // Replaces the class's NOT_DOMAIN_OWNER code to match the agent reason
      recordCliError({ code: 'not_domain_owner' }, { override: true });
      output.error(err.message);
      return 1;
    }

    if (
      err instanceof DomainNotFound ||
      err instanceof DomainNotVerified ||
      err instanceof NotDomainOwner ||
      err instanceof DomainPermissionDenied ||
      err instanceof DomainVerificationFailed ||
      err instanceof SchemaValidationFailed ||
      err instanceof InvalidDomain ||
      err instanceof DeploymentNotFound ||
      err instanceof BuildsRateLimited ||
      err instanceof DeploymentsRateLimited ||
      err instanceof AliasDomainConfigured ||
      err instanceof MissingBuildScript ||
      err instanceof ConflictingFilePath ||
      err instanceof ConflictingPathSegment ||
      err instanceof ConflictingConfigFiles ||
      err instanceof DeprecatedNowJson
    ) {
      handleCreateDeployError(err, localConfig);
      return 1;
    }

    if (isAPIError(err) && err.code === 'size_limit_exceeded') {
      const { sizeLimit = 0 } = err;
      const message = `File size limit exceeded (${bytes(sizeLimit)})`;
      error(message);
      return 1;
    }

    printError(err);
    return 1;
  }
}

async function handleContinueSubcommand(
  client: Client,
  telemetryClient: DeployTelemetryClient
): Promise<number> {
  // Parse continue-specific flags
  const flagsSpecification = getFlagsSpecification(continueSubcommand.options);
  let parsedArguments;
  try {
    parsedArguments = parseArguments(client.argv.slice(2), flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }

  telemetryClient.trackCliOptionDeployment(
    parsedArguments.flags['--deployment']
  );
  telemetryClient.trackCliOptionId(parsedArguments.flags['--id']);
  const deployment = getRenamedOption(
    parsedArguments.flags,
    '--deployment',
    '--id'
  );
  if ('error' in deployment) {
    return reportRenamedOptionError(client, deployment.error);
  }
  const idFlag = deployment.value;
  const parsedArchive = parsedArguments.flags['--archive'];
  const errorMessage = parsedArguments.flags['--error'];

  if (typeof parsedArchive === 'string' && !isValidArchive(parsedArchive)) {
    output.error(`Format must be one of: ${VALID_ARCHIVE_FORMATS.join(', ')}`);
    return 2;
  }

  telemetryClient.trackCliOptionArchive(parsedArchive);

  if (parsedArchive && errorMessage !== undefined) {
    output.error(`Cannot use ${param('--archive')} with ${param('--error')}`);
    return 2;
  }

  if (errorMessage !== undefined && errorMessage.trim() === '') {
    output.error(`${param('--error')} requires an error message`);
    return 1;
  }

  if (!idFlag) {
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: 'missing_id',
          message:
            'Missing required --deployment option. Provide the deployment ID to continue.',
          next: [
            {
              command: withGlobalFlags(
                client,
                'deploy continue --deployment <DEPLOYMENT>'
              ),
              when: 'provide deployment ID',
            },
          ],
        },
        2
      );
      return 2;
    } else {
      output.error(
        `Missing required ${param('--deployment')} option. Usage: ${getCommandName('deploy continue --deployment <DEPLOYMENT>')}`
      );
      return 2;
    }
  }

  // Validate paths and get project context
  const paths = [client.cwd];
  const pathValidation = await validatePaths(client, paths);
  if (!pathValidation.valid) {
    return pathValidation.exitCode;
  }

  await compileConfigUnlessOverridden(paths[0]);
  const localConfig = client.localConfig || readLocalConfig(paths[0]);
  if (localConfig) {
    client.localConfig = localConfig;
  }

  let { path: cwd } = pathValidation;

  const link = await ensureLink('deploy', client, cwd, {
    autoConfirm: true,
    // Only explicit names: the folder-name fallback is derived inside
    // `setupAndLink`, and passing it would suppress Git-match suggestions.
    projectName: localConfig?.name,
    allowOwnerLookupFallback: true,
  });
  if (typeof link === 'number') {
    return link;
  }

  const { org } = link;

  client.config.currentTeam = org.type === 'team' ? org.id : undefined;

  if (errorMessage !== undefined) {
    try {
      await client.fetch(`/deployments/${idFlag}/continue`, {
        method: 'POST',
        body: { errorMessage },
      });
      output.success(`Marked deployment ${idFlag} as errored`);
      return 0;
    } catch (error) {
      printError(error);
      return 1;
    }
  }

  const uploadRoot = await validateUploadRoot(client, cwd, link.repoRoot);
  if (!uploadRoot.valid) {
    return uploadRoot.exitCode;
  }
  cwd = uploadRoot.path;

  // Resolve vercelOutputDir - prebuilt is implicit for continue
  let vercelOutputDir: string = join(cwd, '.vercel/output');
  if (link.repoRoot && link.project.rootDirectory) {
    vercelOutputDir = join(cwd, link.project.rootDirectory, '.vercel/output');
  }

  const prebuiltExists = await fs.pathExists(vercelOutputDir);
  if (!prebuiltExists) {
    if (client.nonInteractive) {
      outputAgentError(
        client,
        {
          status: AGENT_STATUS.ERROR,
          reason: 'prebuilt_not_found',
          message:
            'No prebuilt output found in ".vercel/output". Run build first.',
          next: [
            {
              command: withGlobalFlags(client, 'build'),
              when: 'generate prebuilt output',
            },
            {
              command: withGlobalFlags(
                client,
                `deploy continue --deployment ${idFlag}`
              ),
              when: 'deploy prebuilt output',
            },
          ],
        },
        1
      );
      return 1;
    } else {
      output.error(
        `No prebuilt output found in ".vercel/output". Run ${getCommandName(
          'build'
        )} to generate a local build.`
      );
      return 1;
    }
  }

  const deployStamp = stamp();

  return handleContinueDeployment({
    client,
    telemetryClient,
    deploymentId: idFlag,
    cwd,
    deployStamp,
    noWait: false,
    org,
    vercelOutputDir,
    archive: parsedArchive ? 'tgz' : undefined,
  });
}

async function handleDefaultDeploy(
  client: Client,
  telemetryClient: DeployTelemetryClient
): Promise<number> {
  // Temporary directories are removed here so that every exit path, including
  // thrown errors and early returns, cleans up after the deployment.
  const tempDirs: string[] = [];
  try {
    return await runDefaultDeploy(client, telemetryClient, tempDirs);
  } finally {
    await Promise.all(tempDirs.map(dir => fs.remove(dir)));
  }
}

async function runDefaultDeploy(
  client: Client,
  telemetryClient: DeployTelemetryClient,
  tempDirs: string[]
): Promise<number> {
  // Re-parse without permissive mode for stricter validation
  const flagsSpecification = getDeployFlagsSpecification(deployCommand.options);
  let parsedArguments;
  try {
    parsedArguments = parseArguments(client.argv.slice(2), flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }
  warnDeprecatedShorthands(client, deployCommand.options);

  const buildMachine = parsedArguments.flags['--turbo']
    ? ('turbo' as const)
    : undefined;

  telemetryClient.trackCliOptionArchive(parsedArguments.flags['--archive']);
  telemetryClient.trackCliFlagTurbo(parsedArguments.flags['--turbo']);
  telemetryClient.trackCliOptionEnv(parsedArguments.flags['--env']);
  telemetryClient.trackCliOptionBuildEnv(parsedArguments.flags['--build-env']);
  telemetryClient.trackCliOptionMeta(parsedArguments.flags['--meta']);
  telemetryClient.trackCliFlagPrebuilt(parsedArguments.flags['--prebuilt']);
  telemetryClient.trackCliOptionRegions(parsedArguments.flags['--regions']);
  telemetryClient.trackCliOptionDeleteProjectAfter(
    parsedArguments.flags['--delete-project-after']
  );
  telemetryClient.trackCliFlagNoWait(parsedArguments.flags['--no-wait']);
  telemetryClient.trackCliFlagDry(parsedArguments.flags['--dry']);
  telemetryClient.trackCliFlagCreateIfMissing(
    parsedArguments.flags['--create-if-missing']
  );
  telemetryClient.trackCliFlagVerify(parsedArguments.flags['--verify']);
  telemetryClient.trackCliOptionVerifyPath(
    parsedArguments.flags['--verify-path']
  );
  telemetryClient.trackCliFlagYes(parsedArguments.flags['--yes']);
  telemetryClient.trackCliOptionTarget(parsedArguments.flags['--target']);
  telemetryClient.trackCliOptionEnvironment(
    parsedArguments.flags['--environment']
  );
  telemetryClient.trackCliFlagProd(parsedArguments.flags['--prod']);
  telemetryClient.trackCliFlagTemporary(parsedArguments.flags['--temporary']);
  telemetryClient.trackCliFlagSkipDomain(
    parsedArguments.flags['--skip-domain']
  );
  telemetryClient.trackCliFlagLogs(parsedArguments.flags['--logs']);
  telemetryClient.trackCliFlagNoLogs(parsedArguments.flags['--no-logs']);
  telemetryClient.trackCliFlagGuidance(parsedArguments.flags['--guidance']);
  telemetryClient.trackCliFlagForce(parsedArguments.flags['--force']);
  telemetryClient.trackCliFlagWithCache(parsedArguments.flags['--with-cache']);
  telemetryClient.trackCliFlagJson(parsedArguments.flags['--json']);
  telemetryClient.trackCliOptionFormat(parsedArguments.flags['--format']);
  telemetryClient.trackCliOptionProject(parsedArguments.flags['--project']);

  const projectNameOrId = parsedArguments.flags['--project'];

  const formatResult = validateJsonOutput(parsedArguments.flags);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }
  const asJson = formatResult.jsonOutput || client.nonInteractive;

  const createIfMissing = !!parsedArguments.flags['--create-if-missing'];
  const envPlaceholderExit = rejectEnvPlaceholder(
    client,
    parsedArguments.flags,
    'deploy --help'
  );
  if (envPlaceholderExit !== undefined) {
    return envPlaceholderExit;
  }
  if (createIfMissing && (!projectNameOrId || parsedArguments.flags['--dry'])) {
    // Both rules stay; the errors now name the way forward.
    const typedPaths =
      parsedArguments.args[0] === deployCommand.name
        ? parsedArguments.args.slice(1)
        : parsedArguments.args;
    let message: string;
    let next: Array<{ command: string; when: string }>;
    if (!projectNameOrId) {
      // Creating needs a real deploy, so the suggestion drops `--dry`.
      const { '--dry': _dry, ...createFlags } = parsedArguments.flags;
      const create = buildCreateIfMissingCommand(
        typedPaths,
        createFlags,
        client.argv,
        { addProjectPlaceholder: true }
      );
      message = `--create-if-missing requires --project ${PROJECT_PLACEHOLDER}. To create a project and deploy to it, add --project with the new project's name. A linked directory deploys without --create-if-missing.`;
      next = [
        {
          command: create.command,
          when: `create the project and deploy to it; ${create.note}`,
        },
        {
          command: withGlobalFlags(client, 'link'),
          when: 'link this directory to an existing project',
        },
      ];
    } else {
      const dryRun = buildCreateIfMissingCommand(
        typedPaths,
        parsedArguments.flags,
        client.argv,
        { createIfMissing: false }
      );
      message =
        "Can't use --create-if-missing with --dry. --dry never creates anything. Drop --create-if-missing to dry-run an existing project, or create the project first.";
      next = [
        {
          command: dryRun.command,
          when: `dry-run an existing project${dryRun.note ? `; ${dryRun.note}` : ''}`,
        },
        {
          command: withGlobalFlags(
            client,
            `project create ${quoteArg(projectNameOrId)}`
          ),
          when: 'create the project, then run the dry run again',
        },
      ];
    }
    output.error(
      `${message}\n\n${next.map(step => `To ${step.when}:\n  ${step.command}`).join('\n')}`
    );
    outputAgentError(client, {
      status: AGENT_STATUS.ERROR,
      reason: AGENT_REASON.INVALID_ARGUMENTS,
      message,
      next,
    });
    return 2;
  }

  if (!applyDeprecatedTargetFlag(client, parsedArguments.flags)) {
    return 2;
  }

  // `--verify-path` turns on `--verify` and names the paths to load in
  // place of the root.
  const verifyPathValues = parsedArguments.flags['--verify-path'] ?? [];
  const verifyOption = parsedArguments.flags['--verify']
    ? '--verify'
    : '--verify-path';
  const verify =
    Boolean(parsedArguments.flags['--verify']) || verifyPathValues.length > 0;
  const verifyConflict = (['--no-wait', '--dry'] as const).find(
    flag => parsedArguments.flags[flag]
  );
  const parsedVerifyPaths = parseVerifyPaths(verifyPathValues);
  const verifyUsageError =
    verify && verifyConflict
      ? `Can't use ${verifyOption} with ${verifyConflict}. ${verifyOption} loads the deployment once it's ready.`
      : 'error' in parsedVerifyPaths
        ? parsedVerifyPaths.error
        : undefined;
  if (verifyUsageError) {
    if (client.nonInteractive) {
      writeAgentError(client, {
        status: AGENT_STATUS.ERROR,
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message: verifyUsageError,
      });
    }
    output.error(verifyUsageError);
    return 2;
  }
  const verifyPaths =
    'paths' in parsedVerifyPaths ? parsedVerifyPaths.paths : [];

  if ('--confirm' in parsedArguments.flags) {
    telemetryClient.trackCliFlagConfirm(parsedArguments.flags['--confirm']);
    output.warn('`--confirm` is deprecated, please use `--yes` instead');
    parsedArguments.flags['--yes'] = parsedArguments.flags['--confirm'];
  }

  if ('--no-logs' in parsedArguments.flags) {
    output.warn('`--no-logs` is deprecated and now the default behavior.');
  }

  if (parsedArguments.args[0] === deployCommand.name) {
    parsedArguments.args.shift();
  }

  // #region Path validation
  let paths;
  if (parsedArguments.args.length > 0) {
    paths = parsedArguments.args.map(item => resolve(client.cwd, item));
    telemetryClient.trackCliArgumentProjectPath(paths[0]);
  } else {
    paths = [client.cwd];
  }

  const pathValidation = await validatePaths(client, paths, {
    allowFiles: true,
  });

  if (!pathValidation.valid) {
    return pathValidation.exitCode;
  }
  const singleFile = pathValidation.isFile ? pathValidation.path : undefined;
  if (singleFile) {
    const incompatibleFlag = (
      [
        '--prebuilt',
        '--archive',
        '--local-config',
        '--create-if-missing',
      ] as const
    ).find(flag => parsedArguments.flags[flag]);
    const message = incompatibleFlag
      ? `Single-file deployments don't support ${incompatibleFlag}. Deploy a directory to use this option.`
      : !client.authConfig.token &&
          parsedArguments.flags['--temporary'] &&
          extname(singleFile).toLowerCase() !== '.html'
        ? 'Temporary single-file deployments support only `.html` files. Log in or deploy a directory to deploy other files.'
        : (await isIgnoredFile(singleFile, client.cwd))
          ? `${basename(singleFile)} matches \`.vercelignore\` or the default ignore list, so it can't be deployed.`
          : getSingleFileNameError(basename(singleFile));
    if (message) {
      if (asJson) {
        client.stdout.write(
          `${JSON.stringify({ status: 'error', reason: 'invalid_file_deployment_option', message })}\n`
        );
      } else {
        output.fatal(message);
      }
      return 1;
    }

    // Hidden files such as `.env` are often credentials, and the deployment
    // serves the file publicly, so require an explicit `--yes` or a prompt.
    if (
      basename(singleFile).startsWith('.') &&
      !parsedArguments.flags['--yes'] &&
      !parsedArguments.flags['--dry']
    ) {
      const warning = `${basename(singleFile)} is a hidden file and will be publicly accessible once deployed.`;
      if (client.nonInteractive || !client.stdin.isTTY) {
        if (asJson) {
          client.stdout.write(
            `${JSON.stringify(
              {
                status: AGENT_STATUS.ACTION_REQUIRED,
                reason: AGENT_REASON.CONFIRMATION_REQUIRED,
                message: `${warning} Use option --yes to deploy it.`,
                next: [
                  {
                    command: buildCommandWithYes(client.argv),
                    when: 'Deploy the hidden file',
                  },
                ],
              },
              null,
              2
            )}\n`
          );
        } else {
          output.error(`${warning} Use option ${param('--yes')} to deploy it.`);
        }
        return 1;
      }
      if (!(await client.input.confirm(`${warning} Continue?`, false))) {
        output.print('Canceled\n');
        return 0;
      }
    }
  }
  // #endregion

  // #region Config loading
  try {
    if (!singleFile) await compileConfigUnlessOverridden(paths[0]);
  } catch (err) {
    if (
      err instanceof ConflictingConfigFiles ||
      err instanceof DeprecatedNowJson
    ) {
      output.prettyError(err);
      return 1;
    }
    throw err;
  }

  const shouldUseEarlyLocalConfig = paths[0] === client.cwd;
  let localConfig = singleFile
    ? { ...singleFileConfig }
    : shouldUseEarlyLocalConfig
      ? client.localConfig || readLocalConfig(paths[0])
      : readLocalConfig(paths[0]);

  if (localConfig) {
    client.localConfig = localConfig;
    const { version } = localConfig;
    const file = highlight(localConfig[fileNameSymbol]!);
    const prop = code('version');

    if (version) {
      if (typeof version === 'number') {
        if (version !== 2) {
          const two = code(String(2));

          output.error(
            `The value of the ${prop} property within ${file} can only be ${two}.`
          );
          return 1;
        }
      } else {
        output.error(
          `The ${prop} property inside your ${file} file must be a number.`
        );
        return 1;
      }
    }
  }

  const { log, debug, error, prettyError } = output;

  const quiet = !client.stdout.isTTY;

  // Temporary deployment state needs a directory, so a file uses its parent;
  // file collection still uploads only the explicitly selected file.
  let cwd = singleFile ? dirname(singleFile) : pathValidation.path;
  const autoConfirm = parsedArguments.flags['--yes'] || client.nonInteractive;
  // #endregion

  // #region Warning on flags
  if (parsedArguments.flags['--name']) {
    output.print(
      `${prependEmoji(
        `The ${param(
          '--name'
        )} option is deprecated (https://vercel.link/name-flag)`,
        emoji('warning')
      )}\n`
    );
    telemetryClient.trackCliOptionName(parsedArguments.flags['--name']);
  }

  if (parsedArguments.flags['--no-clipboard']) {
    output.print(
      `${prependEmoji(
        `The ${param(
          '--no-clipboard'
        )} option was ignored because it is the default behavior. Please remove it.`,
        emoji('warning')
      )}\n`
    );
    telemetryClient.trackCliFlagNoClipboard(true);
  }
  // #endregion

  let isAnonymous =
    !client.authConfig.token && Boolean(parsedArguments.flags['--temporary']);

  if (!client.authConfig.token && !isAnonymous) {
    output.prettyError({
      message: `No existing credentials found. Run ${getCommandName('deploy --temporary')} to create a temporary deployment you can claim later, or ${getCommandName('login')} to log in.`,
      link: 'https://err.sh/vercel/no-credentials-found',
    });
    return 1;
  }

  if (
    client.authConfig.token &&
    parsedArguments.flags['--temporary'] &&
    parsedArguments.flags['--delete-project-after'] === undefined
  ) {
    const message =
      '--temporary only applies when you are not logged in. To create a temporary project while logged in, use --delete-project-after.';
    const args = stripSensitiveAuthArgs(client.argv.slice(2)).filter(
      arg => arg !== '--temporary'
    );
    outputActionRequired(
      client,
      {
        status: AGENT_STATUS.ACTION_REQUIRED,
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message,
        next: [
          {
            command: `${packageName} ${[...args, '--delete-project-after', '1h'].map(quoteArg).join(' ')}`,
            when: 'Create a temporary project that is deleted after 1 hour',
          },
        ],
      },
      2
    );
    output.warn(message);
  }

  let target = parseTarget({
    flagName: 'environment',
    flags: parsedArguments.flags,
  });
  telemetryClient.trackTargetEnvironment(target);
  if (!validateAnonymousTarget(isAnonymous, target)) {
    return 1;
  }

  // Validate that --skip-domain is only used with production deployments
  const skipDomain = parsedArguments.flags['--skip-domain'];
  if (skipDomain && target !== 'production') {
    output.error(
      'The `--skip-domain` option can only be used with production deployments. Use `--prod` or `--environment production`.'
    );
    return 1;
  }

  const parsedArchive = parsedArguments.flags['--archive'];
  if (
    typeof parsedArchive === 'string' &&
    !(
      isValidArchive(parsedArchive) ||
      parsedArchive === deprecatedArchiveSplitTgz
    )
  ) {
    output.error(`Format must be one of: ${VALID_ARCHIVE_FORMATS.join(', ')}`);
    return 2;
  }
  if (parsedArchive === deprecatedArchiveSplitTgz) {
    output.print(
      `${prependEmoji(
        `${param('--archive=tgz')} now has the same behavior as ${param(
          '--archive=split-tgz'
        )}. Please use ${param('--archive=tgz')} instead.`,
        emoji('warning')
      )}\n`
    );
  }

  const deleteProjectAfter = parsedArguments.flags['--delete-project-after'];
  if (
    deleteProjectAfter !== undefined &&
    !Object.hasOwn(PROJECT_EXPIRATION_TIMEFRAMES, deleteProjectAfter)
  ) {
    output.error(
      `${param('--delete-project-after')} must be one of: ${Object.keys(PROJECT_EXPIRATION_TIMEFRAMES).join(', ')}`
    );
    return 2;
  }
  if (deleteProjectAfter !== undefined && isAnonymous) {
    output.error(
      `${param('--delete-project-after')} can't be used with temporary deployments, which already expire.`
    );
    return 2;
  }
  const expiration =
    deleteProjectAfter === undefined
      ? undefined
      : PROJECT_EXPIRATION_TIMEFRAMES[
          deleteProjectAfter as keyof typeof PROJECT_EXPIRATION_TIMEFRAMES
        ];

  const cliMeta = parseMeta(parsedArguments.flags['--meta']);
  const isV0 = cliMeta.v0 === 'true';

  // Executable discovery is independent of the remote project settings.
  // createGitMeta reuses it when the deployment directory is unchanged.
  if (!singleFile && !parsedArguments.flags['--dry'])
    void getGitExecutable(cwd);
  // A logged-in single-file deploy must not clear the temporary state of the
  // directory that contains the file.
  const anonymousSetup =
    singleFile && !isAnonymous
      ? { isAnonymous: false, anonymousLink: undefined }
      : await setupAnonymousDeployment(client, cwd, {
          isAnonymous,
          dryRun: Boolean(parsedArguments.flags['--dry']),
        });
  if (typeof anonymousSetup === 'number') {
    return anonymousSetup;
  }
  isAnonymous = anonymousSetup.isAnonymous;
  const anonymousLink = anonymousSetup.anonymousLink;
  if (anonymousLink) {
    target = 'production';
  }

  // A first deployment goes to Production whatever the environment, so an
  // explicit other environment stops before a project is created or a
  // first deployment uploaded.
  const checkFirstDeployment =
    isNonProductionTarget(target) &&
    !isAnonymous &&
    !parsedArguments.flags['--dry'];
  // The folder being deployed; `cwd` moves to the repository root later.
  const deployPath = cwd;
  const refuseDefaultFirstDeployment = (newProject: boolean) => {
    const prebuilt = Boolean(parsedArguments.flags['--prebuilt']);
    // Output built for another environment can't be deployed to Production.
    // A project that doesn't exist yet can't be pulled or built against, so
    // its retry drops `--prebuilt` and Vercel builds it. Otherwise the retry
    // pulls Production settings and Environment Variables and builds again,
    // in the folder being deployed.
    const prodCommand = buildProdCommand(
      parsedArguments.args,
      parsedArguments.flags,
      client.argv,
      { keepCreateIfMissing: newProject, dropPrebuilt: newProject }
    );
    return refuseFirstDeployment(client, {
      target: target as string,
      newProject,
      prodCommand:
        newProject && prebuilt
          ? {
              ...prodCommand,
              note: [
                prodCommand.note,
                'without --prebuilt, so Vercel builds it',
              ]
                .filter(Boolean)
                .join('; '),
            }
          : prodCommand,
      prepareCommands:
        prebuilt && !newProject
          ? [
              {
                command: withGlobalFlags(
                  client,
                  `pull --yes --environment production --cwd ${quoteArg(deployPath)}`,
                  { preserveProject: true }
                ),
                action: 'pull Production settings and Environment Variables',
              },
              {
                command: withGlobalFlags(
                  client,
                  `build --prod --cwd ${quoteArg(deployPath)}`,
                  { preserveProject: true }
                ),
                action: 'build for Production',
              },
            ]
          : undefined,
    });
  };
  // A deploy without an environment also goes to Production when it creates
  // the project. Tell the user before the CLI creates the project or uploads
  // files.
  const beforeCreateProject = checkFirstDeployment
    ? () => refuseDefaultFirstDeployment(true)
    : !target && !isAnonymous && !parsedArguments.flags['--dry']
      ? () => {
          output.warning(FIRST_DEPLOYMENT_PRODUCTION_NOTICE);
          return undefined;
        }
      : undefined;

  const link =
    anonymousLink ??
    (singleFile
      ? await resolveSingleFileProject(client, singleFile, {
          project: projectNameOrId,
          name: parsedArguments.flags['--name'],
          dryRun: Boolean(parsedArguments.flags['--dry']),
          production: target === 'production',
          asJson,
          v0: isV0,
          expiration,
          beforeCreateProject,
        })
      : await ensureLink('deploy', client, cwd, {
          autoConfirm,
          // Only explicit names: the folder-name fallback is derived inside
          // `setupAndLink`, and passing it would suppress Git-match suggestions.
          projectName:
            projectNameOrId ??
            parsedArguments.flags['--name'] ??
            localConfig?.name,
          failIfNotFound: !!projectNameOrId,
          // A directory deploy creates a missing `--project` name in a terminal,
          // where the setup questions come first. With `--yes` or without a
          // terminal (agents, CI) a typo would create silently, so creating
          // there needs `--create-if-missing`. `--dry` creates nothing.
          createIfNotFound:
            !!projectNameOrId &&
            !parsedArguments.flags['--dry'] &&
            (createIfMissing || !autoConfirm),
          // The command as typed plus `--create-if-missing`, so the retry is the
          // same deploy (path, `--yes`, `--prebuilt`, and the rest).
          createCommand:
            projectNameOrId && !parsedArguments.flags['--dry']
              ? buildCreateIfMissingCommand(
                  parsedArguments.args,
                  parsedArguments.flags,
                  client.argv
                )
              : undefined,
          requireExistingLink: parsedArguments.flags['--dry'],
          allowOwnerLookupFallback: true,
          skipRemoteLookup: !parsedArguments.flags['--dry'],
          v0: isV0,
          expiration,
          beforeCreateProject,
        }));
  if (typeof link === 'number') {
    return link;
  }

  if (expiration) {
    const { expiration: projectExpiration, name } = link.project;
    if (projectExpiration && 'expiresAt' in projectExpiration) {
      output.warn(
        `Project ${name} will be deleted on ${formatDate(projectExpiration.expiresAt)}. Run ${getCommandName(`project keep ${quoteArg(name)} --scope ${quoteArg(link.org.slug || link.org.id)}`)} to keep it.`
      );
    } else {
      output.warn(
        `${param('--delete-project-after')} only applies when the deploy creates the project. ${name} already exists, so its expiration was not changed.`
      );
    }
  }

  // A file deploy's follow-up commands name the project it resolved, so
  // following one can't reach another project through the file's name.
  const singleFileTarget =
    singleFile && !anonymousLink
      ? singleFileTargetArgs(client, link)
      : undefined;
  const redeployCommand = singleFile
    ? withGlobalFlags(
        client,
        `deploy ${quoteArg(singleFile)}${isAnonymous ? ' --temporary' : ''}${singleFileTarget ?? ''}`,
        { preserveProject: !singleFileTarget }
      )
    : buildDeployFollowUpCommand(client, {
        positionalPath: parsedArguments.args[0],
        temporary: isAnonymous,
        preserveProject: !singleFileTarget,
      });

  const { org, project } = link;
  // A link read from `.vercel/project.json` holds only that file's fields.
  // The deploy reads the full project once, and the notices printed after the
  // deploy reuse it instead of fetching the project again.
  let linkedProjectRead: Promise<Project | ProjectNotFound> | undefined;
  const lookUpLinkedProject = isRemoteLookupSkippedLink(link)
    ? () =>
        (linkedProjectRead ??= getProjectByNameOrId(
          client,
          project.id,
          project.accountId
        ))
    : undefined;
  // Started now so the lookup overlaps the local setup below.
  const deployedBefore = checkFirstDeployment
    ? hasEarlierDeployment(
        client,
        org,
        project.id,
        // A link read from `.vercel/project.json` holds that file's fields.
        isRemoteLookupSkippedLink(link) ? undefined : project.latestDeployments
      )
    : undefined;
  const rootDirectory = singleFile ? null : project.rootDirectory;
  const sourceFilesOutsideRootDirectory =
    project.sourceFilesOutsideRootDirectory ?? true;
  const projectCwd = cwd;

  // A repository link uploads from the root of the repository. That root is
  // validated before the deploy collects files from it.
  const validatedRoot = await validateUploadRoot(
    client,
    cwd,
    singleFile ? undefined : link.repoRoot
  );
  if (!validatedRoot.valid) {
    return validatedRoot.exitCode;
  }
  cwd = validatedRoot.path;

  const postDeployGuidanceEnabled =
    !singleFile &&
    !anonymousLink &&
    (client.nonInteractive || !asJson) &&
    isGuidanceEnabled(client, parsedArguments.flags['--guidance'], true);
  // #region Build `--prebuilt`
  // A single file always deploys as prebuilt static output, logged in or not.
  // As a source upload, its name could select a builder: a file named
  // `middleware.ts` would run as Routing Middleware instead of being served.
  const prebuilt =
    isAnonymous || Boolean(singleFile) || !!parsedArguments.flags['--prebuilt'];
  let vercelOutputDir: string | undefined;
  let prebuiltBuild: Awaited<ReturnType<typeof getPrebuiltJson>> = null;
  // Temporary deployments must upload prebuilt output. A single file is copied
  // into the static directory of a Build Output directory of its own, where
  // its name is only an asset path.
  let singleFileOutputRoot: string | undefined;
  if (prebuilt) {
    vercelOutputDir = join(cwd, '.vercel/output');

    if (link.repoRoot && link.project.rootDirectory) {
      vercelOutputDir = join(cwd, link.project.rootDirectory, '.vercel/output');
    }

    let prebuiltExists = await fs.pathExists(vercelOutputDir);
    if (singleFile) {
      singleFileOutputRoot = await fs.mkdtemp(join(tmpdir(), 'vercel-file-'));
      tempDirs.push(singleFileOutputRoot);
      vercelOutputDir = join(singleFileOutputRoot, '.vercel/output');
      await stageSingleFile(singleFile, join(vercelOutputDir, 'static'));
      await fs.outputJSON(join(vercelOutputDir, 'config.json'), {
        version: 3,
      });
      prebuiltExists = true;
    } else if (
      isAnonymous &&
      !parsedArguments.flags['--prebuilt'] &&
      !parsedArguments.flags['--dry']
    ) {
      const buildExitCode = await runImplicitBuild(client, cwd);
      if (buildExitCode !== 0) {
        return buildExitCode;
      }
      prebuiltExists = await fs.pathExists(vercelOutputDir);
    }
    if (!prebuiltExists) {
      error(
        `The ${param(
          '--prebuilt'
        )} option was used, but no prebuilt output found in ".vercel/output". Run ${getCommandName(
          'build'
        )} to generate a local build.`
      );
      return 1;
    }

    // The staged copy of a single file is in a directory that the CLI made.
    if (
      !singleFile &&
      !(await validatePrebuiltOutputDir(cwd, vercelOutputDir))
    ) {
      return 1;
    }

    prebuiltBuild = await getPrebuiltJson(vercelOutputDir);

    const prebuiltError =
      prebuiltBuild?.error ||
      prebuiltBuild?.builds?.find(build => 'error' in build)?.error;
    if (prebuiltError) {
      output.log(
        `Prebuilt deployment cannot be created because ${getCommandName(
          'build'
        )} failed with error:\n`
      );
      prettyError(prebuiltError);
      return 1;
    }

    // Logged-out deploys upload the output they just built, which skips
    // `servePageAtRoot`, so give a static site's only page `/` here, as Drop
    // does. Output passed with --prebuilt is the user's and stays as it is.
    if (
      isAnonymous &&
      !singleFile &&
      !parsedArguments.flags['--prebuilt'] &&
      !prebuiltBuild?.detectedFramework?.slug &&
      isStaticFolderDeploy(project, localConfig || {}, rootDirectory)
    ) {
      await aliasLonePageInOutput(vercelOutputDir);
    }

    const assumedTarget = target || 'preview';
    if (prebuiltBuild?.target && prebuiltBuild.target !== assumedTarget) {
      let specifyTarget = '';
      if (prebuiltBuild.target === 'production') {
        specifyTarget = ` --prod`;
      }

      prettyError({
        message: `The ${param(
          '--prebuilt'
        )} option was used with the target environment "${assumedTarget}", but the prebuilt output found in ".vercel/output" was built with target environment "${
          prebuiltBuild.target
        }". Please run ${getCommandName(`--prebuilt${specifyTarget}`)}.`,
        link: 'https://vercel.link/prebuilt-environment-mismatch',
      });
      return 1;
    }
  }
  // #endregion

  // A file deploys only from its staged copy. Its own path is never an upload
  // root, where the file would be source.
  if (singleFile && !singleFileOutputRoot) {
    throw new Error('The file was not staged for deployment.');
  }
  const uploadRoot = singleFileOutputRoot ?? cwd;

  const orgSlug = isRemoteLookupSkippedLink(link) ? undefined : org.slug;
  const contextName = orgSlug ?? 'the linked account';
  const currentTeam =
    isOwnerLookupUnavailableLink(link) || org.type !== 'team'
      ? undefined
      : org.id;
  client.config.currentTeam = currentTeam;

  if (
    rootDirectory &&
    (await validateRootDirectory(
      cwd,
      join(cwd, rootDirectory),
      project && orgSlug
        ? `To change your Project Settings, go to https://vercel.com/${orgSlug}/${project.name}/settings`
        : ''
    )) === false
  ) {
    return 1;
  }

  if (
    !singleFile &&
    !parsedArguments.flags['--dry'] &&
    !prebuilt &&
    !hasLocalConfigOverride() &&
    (await promptExperimentalServicesMigration({
      client,
      cwd: join(cwd, rootDirectory || ''),
      autoConfirm: Boolean(parsedArguments.flags['--yes']),
      nonInteractive: client.nonInteractive,
    }))
  ) {
    localConfig = readLocalConfig(join(cwd, rootDirectory || ''));
  }

  if (rootDirectory) {
    const rootDirectoryPath = join(cwd, rootDirectory);
    await compileConfigUnlessOverridden(rootDirectoryPath);
    const rootDirectoryConfig = readLocalConfig(rootDirectoryPath);

    if (rootDirectoryConfig) {
      debug(`Read local config from root directory (${rootDirectory})`);
      localConfig = rootDirectoryConfig;
    } else if (localConfig) {
      output.print(
        `${prependEmoji(
          `The ${highlight(
            localConfig[fileNameSymbol]!
          )} file should be inside of the provided root directory.`,
          emoji('warning')
        )}\n`
      );
    }
  }

  localConfig = localConfig || {};

  // A page with any name opens at `/`, not a 404 (see `servePageAtRoot`). A
  // single file gets its `index.html` copy in `stageSingleFile` instead.
  const servePageAtRoot =
    !singleFile &&
    !parsedArchive &&
    isStaticFolderDeploy(project, localConfig, rootDirectory);

  if (parsedArguments.flags['--dry']) {
    try {
      const summary = await inspectDeploymentFiles({
        path: uploadRoot,
        archive: parsedArchive ? 'tgz' : undefined,
        debug: output.isDebugEnabled(),
        prebuilt,
        vercelOutputDir,
        projectName: project.name,
        rootDirectory,
        bulkRedirectsPath: localConfig.bulkRedirectsPath,
        servePageAtRoot,
      });
      const { resolveDeploymentFrameworkPreset } = await import(
        '../../util/deploy/resolve-deployment-framework-preset'
      );
      const framework = resolveDeploymentFrameworkPreset({
        localFramework: localConfig.framework,
        projectFramework: project.framework,
      });

      // The staged copy is in a temporary directory that is removed on exit.
      if (singleFile) summary.basePath = singleFile;

      if (summary.warning) {
        printPrebuiltFilePathMapIgnoreWarning(summary.warning, telemetryClient);
      }
      const warnings = summary.referenceWarning
        ? [reportSkippedPrebuiltReferences(summary.referenceWarning)]
        : [];

      await printDeploymentDryRun(
        client,
        summary,
        framework,
        asJson || !client.stdout.isTTY,
        warnings
      );
      return 0;
    } catch (err: unknown) {
      printError(err);
      return 1;
    }
  }

  if (deployedBefore && !(await deployedBefore)) {
    return refuseDefaultFirstDeployment(false);
  }

  if (localConfig.name) {
    output.print(
      `${prependEmoji(
        `The ${code('name')} property in ${highlight(
          localConfig[fileNameSymbol]!
        )} is deprecated (https://vercel.link/name-prop)`,
        emoji('warning')
      )}\n`
    );
  }

  // #region Build deployment
  const isObject = (item: any) =>
    Object.prototype.toString.call(item) === '[object Object]';

  if (typeof localConfig.env !== 'undefined' && !isObject(localConfig.env)) {
    error(
      `The ${code('env')} property in ${highlight(
        localConfig[fileNameSymbol]!
      )} needs to be an object`
    );
    return 1;
  }

  if (typeof localConfig.build !== 'undefined') {
    if (!isObject(localConfig.build)) {
      error(
        `The ${code('build')} property in ${highlight(
          localConfig[fileNameSymbol]!
        )} needs to be an object`
      );
      return 1;
    }

    if (
      typeof localConfig.build.env !== 'undefined' &&
      !isObject(localConfig.build.env)
    ) {
      error(
        `The ${code('build.env')} property in ${highlight(
          localConfig[fileNameSymbol]!
        )} needs to be an object`
      );
      return 1;
    }
  }

  // #region Meta
  const meta = Object.assign(
    {},
    parseMeta(localConfig.meta),
    cliMeta,
    singleFile ? singleFileMeta : {}
  );

  // Observational path of the project dir relative to the git root — not the
  // project `rootDirectory` setting (though they often resolve to the same path).
  const gitMetadata = singleFile
    ? Promise.resolve(undefined)
    : client.withTrace('vc.cli.deploy.git_metadata', () =>
        createGitMeta(join(cwd, project.rootDirectory || ''), project)
      );
  // Validation can return before metadata is consumed; retain errors for the
  // eventual await without allowing an unhandled rejection in the meantime.
  void gitMetadata.catch(() => {});
  // #endregion

  // #region Env vars validation
  const deploymentEnv = Object.assign(
    {},
    parseEnv(localConfig.env),
    parseEnv(parsedArguments.flags['--env'])
  );

  const deploymentBuildEnv = Object.assign(
    {},
    parseEnv(localConfig.build && localConfig.build.env),
    parseEnv(parsedArguments.flags['--build-env'])
  );

  try {
    await addProcessEnv(log, deploymentEnv);
    await addProcessEnv(log, deploymentBuildEnv);
  } catch (err: unknown) {
    error(errorToString(err));
    return 1;
  }
  // #endregion

  // #region Regions
  const regionFlag = (parsedArguments.flags['--regions'] || '')
    .split(',')
    .map((s: string) => s.trim())
    .filter(Boolean);
  const regions = regionFlag.length > 0 ? regionFlag : localConfig.regions;
  // #endregion

  const now = new Now({
    client,
    currentTeam,
  });
  // The warnings that the CLI printed for this deployment. An error payload
  // with no deployment lists them itself.
  const reportedWarnings = () =>
    now.cliWarnings.length > 0 ? { warnings: now.cliWarnings } : {};
  const deployStamp = stamp();
  let deployment = null;
  const noWait = !!parsedArguments.flags['--no-wait'];
  const withFullLogs = !!parsedArguments.flags['--logs'];

  const localConfigurationOverrides = pickOverrides(localConfig);

  const name = project.name;
  if (!name) {
    throw new Error(
      '`name` not found on project or provided by existing project'
    );
  }

  try {
    const autoAssignCustomDomains = parsedArguments.flags['--skip-domain']
      ? false
      : undefined;

    const createArgs: CreateOptions = {
      name,
      project: project.id,
      env: deploymentEnv as Dictionary<string>,
      build: { env: deploymentBuildEnv as Dictionary<string> },
      buildMachine,
      forceNew: parsedArguments.flags['--force'],
      withCache: parsedArguments.flags['--with-cache'],
      prebuilt,
      anonymous: isAnonymous,
      vercelOutputDir,
      rootDirectory,
      quiet,
      nowConfig: {
        ...normalizeFunctionTriggers(localConfig),
        images: undefined,
      },
      regions,
      meta,
      gitMetadata,
      deployStamp,
      target,
      skipAutoDetectionConfirmation: autoConfirm || isAnonymous,
      noWait,
      withFullLogs,
      autoAssignCustomDomains,
      agentName: client.agentName,
      jsonOutput: asJson,
      // `--json` prints no progress. An agent without it gets stage lines
      // and the URL rows.
      printStages: !formatResult.jsonOutput,
      printUrlRows: !formatResult.jsonOutput,
      servePageAtRoot,
      linkedProject: project,
      lookUpLinkedProject,
      // A project with no deployments has none of its files on the server,
      // so small deployments can send them inline. A link read from
      // `.vercel/project.json` doesn't list deployments, so it never counts.
      firstDeployment:
        !isRemoteLookupSkippedLink(link) &&
        Array.isArray(project.latestDeployments) &&
        project.latestDeployments.length === 0,
    };

    if (!localConfig.builds || localConfig.builds.length === 0) {
      createArgs.projectSettings = {
        sourceFilesOutsideRootDirectory,
        rootDirectory,
        ...localConfigurationOverrides,
        ...(singleFile && singleFileProjectSettings),
      };
    }

    const { packageJson } = singleFile
      ? { packageJson: null }
      : await findPackageJson(
          join(cwd, project?.rootDirectory ?? ''),
          true,
          cwd
        );
    let nodeVersion: string | undefined;
    if (packageJson?.engines?.node) {
      try {
        const { range } = await getSupportedNodeVersion(
          packageJson.engines.node
        );
        nodeVersion = range;
      } catch (error) {
        if (error instanceof Error) {
          output.warn(error.message);
        }
      }
    }
    if (!createArgs.projectSettings) createArgs.projectSettings = {};
    if (
      isAnonymous &&
      !Object.hasOwn(localConfig, 'framework') &&
      createArgs.projectSettings.framework === undefined &&
      prebuiltBuild?.detectedFramework?.status === 'detected' &&
      prebuiltBuild.detectedFramework.slug
    ) {
      createArgs.projectSettings.framework =
        prebuiltBuild.detectedFramework.slug;
    }
    createArgs.projectSettings.nodeVersion = nodeVersion;

    deployment = await createDeploy(
      client,
      now,
      contextName,
      uploadRoot,
      createArgs,
      org,
      !project,
      parsedArchive ? 'tgz' : undefined
    );

    if (deployment && !(deployment instanceof Error)) {
      telemetryClient.trackDeploymentId(deployment.id);
    }

    if (deployment instanceof NotDomainOwner) {
      recordCliError({ code: 'not_domain_owner' });
      if (client.nonInteractive) {
        client.stdout.write(
          `${JSON.stringify(
            {
              status: AGENT_STATUS.ERROR,
              reason: 'not_domain_owner',
              ...reportedWarnings(),
              message: deployment.message,
              next: retryDeployNext(redeployCommand),
            },
            null,
            2
          )}\n`
        );
        return 1;
      } else {
        output.error(deployment.message);
        return 1;
      }
    }

    if (deployment instanceof Error) {
      const deployError = cliErrorFromUnknown(deployment);
      recordCliError({
        ...deployError,
        code: deployError.code ?? 'deploy_failed',
      });
      const msg =
        deployment.message ||
        'An unexpected error occurred while deploying your project';
      if (client.nonInteractive) {
        const statusUnavailable = getDeploymentStatusUnavailable(
          deployment,
          now.url
        );
        client.stdout.write(
          `${JSON.stringify(
            statusUnavailable
              ? buildDeploymentStatusUnavailablePayload(
                  client,
                  statusUnavailable,
                  reportedWarnings()
                )
              : {
                  status: AGENT_STATUS.ERROR,
                  reason: 'deploy_failed',
                  ...reportedWarnings(),
                  message: msg,
                  next: retryDeployNext(redeployCommand),
                },
            null,
            2
          )}\n`
        );
        return 1;
      } else {
        output.error(
          msg,
          undefined,
          'https://vercel.link/help',
          'Contact Support'
        );
        return 1;
      }
    }

    if (deployment.readyState === 'CANCELED') {
      recordCliError({ code: 'deployment_canceled' });
      if (asJson) {
        output.stopSpinner();
        const deploymentJson = getDeploymentOutputJson(
          deployment,
          client.apiUrl,
          {
            name: 'DEPLOYMENT_CANCELED',
            message: 'The deployment has been canceled.',
          }
        );
        const payload = client.nonInteractive
          ? {
              status: AGENT_STATUS.ERROR,
              reason: 'deployment_canceled',
              message: 'The deployment has been canceled.',
              deployment: deploymentJson,
              next: retryDeployNext(redeployCommand),
            }
          : deploymentJson;
        client.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
      } else {
        output.print('The deployment has been canceled.\n');
      }
      return 1;
    }

    if (isBlockedDeployment(deployment)) {
      return handleBlockedDeployment(
        client,
        deployment,
        asJson,
        org.type === 'team' ? orgSlug : undefined,
        redeployCommand
      );
    }

    // Deployment Checks: deployment-alias check failed
    if (deployment.checks?.['deployment-alias']?.state === 'failed') {
      return handleFailedCheckRuns(client, deployment, asJson, redeployCommand);
    }

    // v1 checks: uses checksConclusion from the deployment object
    if (deployment.checksConclusion === 'failed') {
      recordCliError({ code: 'checks_failed' });
      const { checks } = await getDeploymentChecks(client, deployment.id);
      const counters = new Map<string, number>();
      checks.forEach(c => {
        counters.set(c.conclusion, (counters.get(c.conclusion) ?? 0) + 1);
      });

      const counterList = Array.from(counters)
        .map(([name, no]) => `${no} ${name}`)
        .join(', ');
      if (asJson) {
        output.stopSpinner();
        const message = `Running Checks: ${counterList}`;
        const deploymentJson = getDeploymentOutputJson(
          deployment,
          client.apiUrl,
          {
            name: 'CHECKS_FAILED',
            message,
          }
        );
        const payload = client.nonInteractive
          ? {
              status: AGENT_STATUS.ERROR,
              reason: 'checks_failed',
              message,
              deployment: deploymentJson,
              next: retryDeployNext(redeployCommand),
            }
          : deploymentJson;
        client.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
      } else {
        output.error(`Running Checks: ${counterList}`);
      }
      return 1;
    }

    // The deploy status loop already returns the final payload for the normal
    // READY + alias-assigned path, so skip the old no-op success refetch.
    if (!noWait && shouldReconcileFinalDeployment(deployment)) {
      await getDeployment(client, contextName, deployment.id);
    }

    if (deployment === null) {
      recordCliError({ code: 'upload_failed' });
      if (client.nonInteractive) {
        client.stdout.write(
          `${JSON.stringify(
            {
              status: AGENT_STATUS.ERROR,
              reason: 'upload_failed',
              ...reportedWarnings(),
              message: 'Uploading failed. Please try again.',
              next: retryDeployNext(redeployCommand),
            },
            null,
            2
          )}\n`
        );
        return 1;
      } else {
        error('Uploading failed. Please try again.');
        return 1;
      }
    }
  } catch (err: unknown) {
    recordCliError(cliErrorFromUnknown(err));
    if (isError(err)) {
      debug(`Error: ${err}\n${err.stack}`);
    }
    const anonymousExitCode = await handleAnonymousDeploymentError({
      client,
      cwd,
      error: err,
      link: anonymousLink,
      isV0,
      retry: () => handleDefaultDeploy(client, telemetryClient),
    });
    if (anonymousExitCode !== undefined) {
      return anonymousExitCode;
    }

    if (err instanceof UploadErrorMissingArchive) {
      if (client.nonInteractive) {
        // The same deploy with `--archive=tgz` added, so that a retry keeps
        // options such as `--prebuilt`.
        const retry = buildCreateIfMissingCommand(
          parsedArguments.args,
          parsedArguments.flags,
          client.argv,
          { createIfMissing: false }
        );
        client.stdout.write(
          `${JSON.stringify(
            {
              status: AGENT_STATUS.ERROR,
              reason: 'missing_archive',
              ...reportedWarnings(),
              message: err.message,
              next: [
                {
                  command: `${retry.command} --archive=tgz`,
                  when: `retry deploy with an archive${retry.note ? `; ${retry.note}` : ''}`,
                },
              ],
            },
            null,
            2
          )}\n`
        );
        return 1;
      } else {
        output.prettyError(err);
        return 1;
      }
    }

    if (err instanceof NotDomainOwner) {
      // Replaces the class's NOT_DOMAIN_OWNER code to match the agent reason
      recordCliError({ code: 'not_domain_owner' }, { override: true });
      if (client.nonInteractive) {
        client.stdout.write(
          `${JSON.stringify(
            {
              status: AGENT_STATUS.ERROR,
              reason: 'not_domain_owner',
              ...reportedWarnings(),
              message: err.message,
              next: retryDeployNext(redeployCommand),
            },
            null,
            2
          )}\n`
        );
        return 1;
      } else {
        output.error(err.message);
        return 1;
      }
    }

    if (err instanceof DomainNotFound && err.meta && err.meta.domain) {
      output.debug(
        `The domain ${err.meta.domain} was not found, trying to purchase it`
      );

      const { default: purchaseDomainIfAvailable } = await import(
        '../../util/domains/purchase-domain-if-available'
      );
      const purchase = await purchaseDomainIfAvailable(
        client,
        err.meta.domain,
        contextName
      );

      if (purchase === true) {
        output.success(`Successfully purchased the domain ${err.meta.domain}!`);
        return 0;
      }
      // An earlier order bought it; this run's order failed.
      if (typeof purchase === 'object' && !(purchase instanceof Error)) {
        output.log(
          `${err.meta.domain} is already registered to ${contextName} by an earlier purchase. This run's order ${purchase.orderId} ${
            purchase.orderOutcome === 'refunded'
              ? 'failed, and its charge was refunded'
              : 'failed'
          }.`
        );
        return 0;
      }

      if (purchase === false || purchase instanceof UserAborted) {
        handleCreateDeployError(deployment, localConfig);
        return 1;
      }

      // Purchase errors (a changed price, a declined card) aren't deploy
      // errors, so print them here instead of exiting without a message.
      if (handleCreateDeployError(purchase, localConfig) !== 1) {
        output.error(purchase.message);
      }
      return 1;
    }

    if (
      err instanceof DomainNotFound ||
      err instanceof DomainNotVerified ||
      err instanceof NotDomainOwner ||
      err instanceof DomainPermissionDenied ||
      err instanceof DomainVerificationFailed ||
      err instanceof SchemaValidationFailed ||
      err instanceof InvalidDomain ||
      err instanceof DeploymentNotFound ||
      err instanceof BuildsRateLimited ||
      err instanceof DeploymentsRateLimited ||
      err instanceof AliasDomainConfigured ||
      err instanceof MissingBuildScript ||
      err instanceof ConflictingFilePath ||
      err instanceof ConflictingPathSegment ||
      err instanceof ConflictingConfigFiles
    ) {
      if (client.nonInteractive) {
        client.stdout.write(
          `${JSON.stringify(
            {
              status: AGENT_STATUS.ERROR,
              reason: 'deploy_failed',
              ...reportedWarnings(),
              message: err instanceof Error ? err.message : String(err),
              next: retryDeployNext(redeployCommand),
            },
            null,
            2
          )}\n`
        );
      }
      handleCreateDeployError(err, localConfig);
      return 1;
    }

    if (err instanceof BuildError) {
      const buildFailedNext = [
        ...(now.url
          ? [
              {
                command: withGlobalFlags(client, `inspect ${now.url} --logs`),
                when: 'read build logs',
              },
            ]
          : []),
        ...retryDeployNext(redeployCommand),
      ];

      if (now.url) {
        try {
          const failedDeployment = await getDeployment(
            client,
            contextName,
            now.url
          );

          if (asJson) {
            output.stopSpinner();
            const deploymentJson = getDeploymentOutputJson(
              { ...failedDeployment, cliWarnings: now.cliWarnings },
              client.apiUrl,
              {
                name: 'BUILD_ERROR',
                message: err.message,
              }
            );
            const payload = client.nonInteractive
              ? {
                  status: AGENT_STATUS.ERROR,
                  reason: 'build_failed',
                  message: err.message,
                  deployment: deploymentJson,
                  next: buildFailedNext,
                }
              : deploymentJson;
            client.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
          } else if (withFullLogs === false) {
            const { displayBuildLogsUntilFinalError } = await import(
              '../../util/logs'
            );
            await displayBuildLogsUntilFinalError(
              client,
              failedDeployment,
              err.message
            );
          }
        } catch (_) {
          if (asJson) {
            output.stopSpinner();
            const payload = client.nonInteractive
              ? {
                  status: AGENT_STATUS.ERROR,
                  reason: 'build_failed',
                  ...reportedWarnings(),
                  message: err.message,
                  url: `https://${now.url}`,
                  next: buildFailedNext,
                }
              : {
                  error: {
                    name: 'BUILD_ERROR',
                    message: err.message,
                  },
                  url: `https://${now.url}`,
                  ...reportedWarnings(),
                };
            client.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
          } else {
            output.log(
              `To check build logs run: ${getCommandName(
                `inspect ${now.url} --logs`
              )}`
            );
            output.log(
              `Or inspect them in your browser at https://${now.url}/_logs`
            );
          }
        }
      } else if (client.nonInteractive) {
        output.stopSpinner();
        client.stdout.write(
          `${JSON.stringify(
            {
              status: AGENT_STATUS.ERROR,
              reason: 'build_failed',
              ...reportedWarnings(),
              message: err.message,
              next: buildFailedNext,
            },
            null,
            2
          )}\n`
        );
      }

      return 1;
    }

    if (isAPIError(err) && err.code === 'size_limit_exceeded') {
      const { sizeLimit = 0 } = err;
      const message = `File size limit exceeded (${bytes(sizeLimit)})`;
      if (client.nonInteractive) {
        client.stdout.write(
          `${JSON.stringify(
            {
              status: AGENT_STATUS.ERROR,
              reason: 'size_limit_exceeded',
              ...reportedWarnings(),
              message,
              next: retryDeployNext(redeployCommand),
            },
            null,
            2
          )}\n`
        );
      }
      error(message);
      return 1;
    }

    const statusUnavailable = getDeploymentStatusUnavailable(err, now.url);
    if (statusUnavailable) {
      if (client.nonInteractive) {
        client.stdout.write(
          `${JSON.stringify(
            buildDeploymentStatusUnavailablePayload(
              client,
              statusUnavailable,
              reportedWarnings()
            ),
            null,
            2
          )}\n`
        );
      }
      printError(err);
      return 1;
    }

    if (client.nonInteractive) {
      client.stdout.write(
        `${JSON.stringify(
          {
            status: AGENT_STATUS.ERROR,
            reason: 'deploy_failed',
            ...reportedWarnings(),
            message: err instanceof Error ? err.message : String(err),
            next: retryDeployNext(redeployCommand),
          },
          null,
          2
        )}\n`
      );
    }
    // `--json` printed no URL row, so name the deployment with the error.
    if (formatResult.jsonOutput && now.url) {
      printAlignedLabel('Deployment', `https://${now.url}`);
    }
    printError(err);
    return 1;
  }

  // Reuse the project read in this run: by the link, or during the deploy. If
  // the deploy's read failed, fall back to fetching.
  const fetchedProject = isProjectReadLink(link)
    ? project
    : await linkedProjectRead?.then(
        read => (read instanceof ProjectNotFound ? undefined : read),
        () => undefined
      );
  const [gitConnectCommand, protection, unlinkedProjectLinkCommand] =
    await Promise.all([
      postDeployGuidanceEnabled
        ? getGitConnectRecommendation(client, projectCwd, project, {
            alreadyOffered:
              'gitConnectOffered' in link && link.gitConnectOffered === true,
            fetchedProject,
          })
        : undefined,
      // Anonymous deployments have no project settings to read. Vercel
      // Passport counts: it blocks the URL when Vercel Authentication is off.
      anonymousLink
        ? null
        : getEnabledProtection(client, project, fetchedProject, {
            passport: true,
          }),
      (asJson || postDeployGuidanceEnabled) &&
      projectNameOrId &&
      !singleFile &&
      !anonymousLink
        ? getUnlinkedProjectLinkCommand(
            client,
            projectCwd,
            link,
            parsedArguments.args[0]
          )
        : undefined,
    ]);

  // `vercel deploy wait` continues the wait that `--no-wait` skips. It names
  // the team of the deployment, so that it also runs from a directory with no
  // link. An anonymous deploy has no login for it to read the deployment with.
  const waitCommand =
    noWait && isDeploying(deployment.readyState) && !anonymousLink
      ? withGlobalFlags(
          client,
          ['deploy wait', deployment.id, getLinkScopeFlag(client, link)]
            .filter(Boolean)
            .join(' ')
        )
      : undefined;

  const anonymousUrl = anonymousLink ? deployment.alias?.[0] : undefined;
  const claimUrl = anonymousLink?.claimUrl;
  const expiresIn = anonymousLink
    ? ms(anonymousLink.expiresAt - Date.now(), { long: true })
    : undefined;
  let verification: DeploymentVerification | undefined;
  // One result for each `--verify-path`, in the order they were passed.
  let verifications: PathVerification[] | undefined;
  if (verify) {
    const verifyUrl = anonymousUrl
      ? `https://${anonymousUrl}`
      : (getProductionUrl(deployment) ?? `https://${deployment.url}`);
    const verifyOptions = {
      project: anonymousLink ? undefined : project,
      org: anonymousLink ? undefined : org,
      // Standard Protection leaves a production domain public, so a 401 from
      // that domain comes from the app. Vercel Passport does not count here:
      // the check for Deployment Protection does not know its 401.
      protectionEnabled: getProtectionForDeployment(
        protection,
        deployment
      ).some(method => method.id !== 'passport'),
      deploymentUrl: `https://${deployment.url}`,
    };
    if (verifyPaths.length > 0) {
      output.spinner(
        `Loading ${verifyPaths.length === 1 ? '1 path' : `${verifyPaths.length} paths`} of ${verifyUrl}…`,
        0
      );
      verifications = await verifyDeploymentPaths(
        client,
        verifyUrl,
        verifyPaths,
        verifyOptions
      );
      // The first failed path, so `verification.ok` is true only when every
      // path loaded.
      const { path, headers, ...first } =
        verifications.find(result => !result.ok) ?? verifications[0];
      verification = first;
    } else {
      output.spinner(`Loading ${verifyUrl}…`, 0);
      verification = await verifyDeployment(client, verifyUrl, verifyOptions);
    }
    output.stopSpinner();
    if (!verification.ok) {
      recordCliError({ code: 'verification_failed' });
    }
  }

  if (asJson) {
    output.stopSpinner();
    const deploymentJson = {
      ...getDeploymentOutputJson(deployment, client.apiUrl),
      ...(anonymousLink
        ? {
            expiresAt: anonymousLink.expiresAt,
            claimUrl,
          }
        : {}),
      ...(anonymousUrl
        ? {
            url: `https://${anonymousUrl}`,
            inspectorUrl: null,
            productionUrl: null,
          }
        : {}),
      ...(anonymousLink
        ? {}
        : {
            deploymentProtection: protection?.map(method => method.id) ?? null,
          }),
      ...(verification ? { verification } : {}),
      ...(verifications ? { verifications } : {}),
    };

    if (verification && !verification.ok) {
      const message = formatVerificationsFailure(
        verifications ?? [verification]
      );
      const payload = client.nonInteractive
        ? {
            status: AGENT_STATUS.ERROR,
            reason: 'verification_failed',
            message,
            deployment: deploymentJson,
            next: [
              {
                // A path can have `?`, `&` and other shell characters.
                command: `${packageName} curl ${quoteSuggestionToken(verification.url)}`,
                when: 'See the full response',
              },
              {
                command: withGlobalFlags(
                  client,
                  `inspect ${deployment.url} --logs`
                ),
                when: 'read build logs',
              },
            ],
          }
        : {
            ...deploymentJson,
            error: { name: 'VERIFICATION_FAILED', message },
          };
      client.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
      return 1;
    }

    const isProduction = deployment.target === 'production';
    // Also when another environment was requested: the API still assigns a
    // project's first deployment to Production.
    const isImplicitProduction = isProduction && target !== 'production';
    const payload = client.nonInteractive
      ? {
          status: AGENT_STATUS.OK,
          deployment: deploymentJson,
          stages: deployment.stages,
          message: anonymousLink
            ? `Anonymous deployment ${anonymousUrl ?? deployment.url} ready. It expires in ${expiresIn}.${claimUrl ? ` Claim it at ${claimUrl} to keep it.` : ''}`
            : waitCommand
              ? `Deployment ${deployment.url} accepted. It is not ready yet.`
              : formatReadyMessage(
                  deployment.url,
                  deploymentJson.productionUrl
                ),
          ...(isImplicitProduction
            ? {
                hint: 'This is the project\u2019s first deployment, so it was assigned to production. Future deployments will be preview deployments unless you use --prod.',
              }
            : {}),
          next: anonymousLink
            ? [
                ...retryDeployNext(
                  redeployCommand,
                  'Redeploy changes to the same anonymous deployment'
                ),
                {
                  command: withGlobalFlags(client, 'login'),
                  when: 'Create an account to keep deploying',
                },
              ]
            : [
                ...(waitCommand
                  ? [
                      {
                        command: waitCommand,
                        when: 'Wait for the deployment to be ready',
                      },
                    ]
                  : []),
                ...(unlinkedProjectLinkCommand
                  ? [
                      {
                        command: unlinkedProjectLinkCommand,
                        when: 'Link this directory to the project',
                      },
                    ]
                  : []),
                ...(gitConnectCommand
                  ? [
                      {
                        command: gitConnectCommand,
                        when: 'Automatically deploy changes on every push',
                      },
                    ]
                  : []),
                // `--verify` already loaded the URL.
                ...(verification
                  ? []
                  : [
                      {
                        command: `${packageName} curl ${deploymentJson.productionUrl ?? `https://${deployment.url}`}`,
                        when: 'Verify deployment, including when Deployment Protection is enabled',
                      },
                    ]),
                {
                  command: withGlobalFlags(client, `inspect ${deployment.url}`),
                  when: 'Inspect deployment',
                },
                ...(isImplicitProduction
                  ? [
                      {
                        // Deleting the deployment also removes its
                        // production alias. There is no earlier production
                        // deployment to roll back to. The step carries no
                        // approval (`--confirm-name`, `--yes`): `remove`
                        // stops, shows what it deletes, and names the
                        // approval a person gives.
                        command: withGlobalFlags(
                          client,
                          `remove ${deployment.id}`
                        ),
                        when: "Delete this deployment and its production alias. The command stops and asks for a person's approval first.",
                      },
                    ]
                  : []),
                // This step is `deploy --prod`, which makes a new deployment.
                // Offer it only after a deployment outside Production.
                ...(() => {
                  if (isProduction) return [];
                  // A file deploy keeps its file and resolved project,
                  // or the suggestion would deploy the whole current
                  // folder, or reach another project by the file's name.
                  const promoteCommand = singleFile
                    ? withGlobalFlags(
                        client,
                        `deploy ${quoteArg(singleFile)} --prod${singleFileTarget ?? ''}`
                      )
                    : buildDeployFollowUpCommand(client, {
                        positionalPath: parsedArguments.args[0],
                        prod: true,
                        preserveProject: true,
                      });
                  return promoteCommand
                    ? [
                        {
                          command: promoteCommand,
                          when: 'Promote to production',
                        },
                      ]
                    : [];
                })(),
              ],
        }
      : { ...deploymentJson, stages: deployment.stages };
    client.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return 0;
  }

  if (anonymousLink) {
    output.print('\n');
    log(
      `This deployment expires in ${expiresIn}.${claimUrl ? ` Claim it to keep it live (don't share this link): ${chalk.cyan(claimUrl)}` : ''}`
    );
  }
  return await printDeploymentStatus(
    client,
    deployment,
    deployStamp,
    noWait,
    postDeployGuidanceEnabled,
    undefined,
    gitConnectCommand,
    // Standard Protection leaves production domains public, so the notice
    // only shows when the URL people open is protected.
    getProtectionForDeployment(protection, deployment).map(
      method => method.name
    ),
    verifications ?? verification,
    postDeployGuidanceEnabled ? unlinkedProjectLinkCommand : undefined,
    singleFile ? undefined : parsedArguments.args[0],
    waitCommand
  );
}

function handleCreateDeployError(error: Error, localConfig: VercelConfig) {
  if (error instanceof InvalidDomain) {
    output.error(`The domain ${error.meta.domain} is not valid`);
    return 1;
  }
  if (error instanceof DomainVerificationFailed) {
    output.error(
      `The domain used as a suffix ${chalk.underline(
        error.meta.domain
      )} is not verified and can't be used as custom suffix.`
    );
    return 1;
  }
  if (error instanceof DomainPermissionDenied) {
    output.error(
      `You don't have permissions to access the domain used as a suffix ${chalk.underline(
        error.meta.domain
      )}.`
    );
    return 1;
  }
  if (error instanceof SchemaValidationFailed) {
    const niceError = getPrettyError(error.meta);
    const fileName = localConfig[fileNameSymbol] || 'vercel.json';
    niceError.message = `Invalid ${fileName} - ${niceError.message}`;
    output.prettyError(niceError);
    return 1;
  }
  if (error instanceof TooManyRequests) {
    output.error(
      `Too many requests detected for ${error.meta.api} API. Try again in ${ms(
        error.meta.retryAfterMs,
        {
          long: true,
        }
      )}.`
    );
    return 1;
  }
  if (error instanceof DomainNotVerified) {
    output.error(
      `The domain used as an alias ${chalk.underline(
        error.meta.domain
      )} is not verified yet. Please verify it.`
    );
    return 1;
  }
  if (error instanceof BuildsRateLimited) {
    output.error(error.message);
    // Surface the backend's plan-appropriate call to action when present;
    // otherwise fall back to a plan-agnostic nudge.
    const cta = getErrorCta(error.meta);
    output.note(
      cta
        ? `${cta.label}: ${link(cta.url)}`
        : 'Upgrade your plan to increase your builds limit.'
    );
    return 1;
  }
  if (
    error instanceof DeploymentNotFound ||
    error instanceof NotDomainOwner ||
    error instanceof DeploymentsRateLimited ||
    error instanceof AliasDomainConfigured ||
    error instanceof MissingBuildScript ||
    error instanceof ConflictingFilePath ||
    error instanceof ConflictingPathSegment ||
    error instanceof ConflictingConfigFiles ||
    error instanceof DeprecatedNowJson
  ) {
    output.error(error.message);
    return 1;
  }

  return error;
}

type DeploymentDryRunSummary = Awaited<
  ReturnType<typeof inspectDeploymentFiles>
>;

async function printDeploymentDryRun(
  client: Client,
  summary: DeploymentDryRunSummary,
  framework: DeploymentFramework,
  asJson: boolean,
  warnings: JsonWarning[]
) {
  const directories = getDirectoryDistribution(summary.files);
  const largestFiles = [...summary.files]
    .sort((a, b) => b.size - a.size || a.path.localeCompare(b.path))
    .slice(0, 10);

  if (asJson) {
    client.stdout.write(
      `${JSON.stringify(
        {
          framework,
          basePath: summary.basePath,
          fileCount: summary.fileCount,
          totalSize: summary.totalSize,
          ignoredCount: summary.ignoredCount,
          ignored: summary.ignored,
          ...(summary.warning
            ? {
                warning: {
                  code: 'PREBUILT_FILEPATHMAP_IGNORED',
                  message: summary.warning,
                },
              }
            : {}),
          ...(warnings.length > 0 ? { warnings } : {}),
          directories,
          largestFiles,
          files: summary.files,
        },
        null,
        2
      )}\n`
    );
    return;
  }

  const lines = [
    `${chalk.bold('Deployment Dry Run')}\n`,
    `${chalk.bold('Detected Framework Preset')}: ${framework.name}${
      framework.slug ? ` (${framework.slug})` : ''
    }`,
    `Included: ${summary.fileCount} ${pluralize(
      'file',
      summary.fileCount
    )}, ${formatBytes(summary.totalSize)}`,
    `Ignored: ${summary.ignoredCount} ${pluralize(
      'path',
      summary.ignoredCount
    )}\n`,
  ];

  // Only `--dry` prints tables, so the table code loads here.
  const { default: table } = await import('../../util/output/table');
  if (directories.length > 0) {
    lines.push(
      table(
        [
          ['Path', 'Files', 'Size'],
          ...directories.map(item => [
            item.path,
            String(item.fileCount),
            formatBytes(item.size),
          ]),
        ],
        { align: ['l', 'r', 'r'], hsep: 4 }
      ),
      ''
    );
  }

  if (largestFiles.length > 0) {
    lines.push(
      chalk.bold('Largest Files'),
      table(
        largestFiles.map(file => [file.path, formatBytes(file.size)]),
        { align: ['l', 'r'], hsep: 4 }
      ),
      ''
    );
  }

  output.print(`${lines.join('\n')}\n`);
}

function getDirectoryDistribution(
  files: DeploymentDryRunSummary['files']
): Array<{ path: string; fileCount: number; size: number }> {
  const directories = new Map<
    string,
    { path: string; fileCount: number; size: number }
  >();

  for (const file of files) {
    const [segment] = file.path.split('/');
    const key = file.path.includes('/') ? segment : file.path;
    const current = directories.get(key) ?? {
      path: key,
      fileCount: 0,
      size: 0,
    };
    current.fileCount += 1;
    current.size += file.size;
    directories.set(key, current);
  }

  return Array.from(directories.values()).sort(
    (a, b) => b.size - a.size || a.path.localeCompare(b.path)
  );
}

function formatBytes(size: number): string {
  return bytes.format(size, { decimalPlaces: 1 });
}

function pluralize(word: string, count: number): string {
  return count === 1 ? word : `${word}s`;
}

const addProcessEnv = async (
  log: (str: string) => void,
  env: typeof process.env
): Promise<void> => {
  let val;

  for (const key of Object.keys(env)) {
    if (typeof env[key] !== 'undefined') {
      continue;
    }

    val = process.env[key];

    if (typeof val === 'string') {
      log(
        `Reading ${chalk.bold(
          `"${chalk.bold(key)}"`
        )} from your env (as no value was specified)`
      );
      env[key] = val.replace(/^@/, '\\@');
    } else {
      throw new Error(
        `No value specified for env variable ${chalk.bold(
          `"${chalk.bold(key)}"`
        )} and it was not found in your env. If you meant to specify an environment to deploy to, use ${param('--environment')}`
      );
    }
  }
};

/**
 * Validates the prebuilt output directory before the deploy reads it. The
 * deploy uploads this directory, and a symbolic link in its path can take it
 * out of `uploadRoot`, the directory to upload. Prints the error and returns
 * `false` for a directory that does not resolve to a directory in
 * `uploadRoot`.
 */
async function validatePrebuiltOutputDir(
  uploadRoot: string,
  vercelOutputDir: string
): Promise<boolean> {
  if (await resolvesInside(uploadRoot, vercelOutputDir)) {
    return true;
  }
  output.fatal(
    "Can't deploy the prebuilt output. With symbolic links resolved, it is not in the directory to upload."
  );
  printAlignedLabel('Directory', toHumanPath(uploadRoot));
  // The path can hold the Root Directory, which is remote text. A row shows
  // the path only when it is a plain path, and the headline never shows it.
  // Loaded here: the module has dependencies that a deploy does not need.
  const { isPlainPath } = await import('../../util/build/repo-root');
  const outputPath = relative(uploadRoot, vercelOutputDir).split(sep).join('/');
  if (isPlainPath(outputPath)) {
    printAlignedLabel('Output', outputPath);
  }
  output.print(
    '\n  Check the symbolic links in the path of the prebuilt output.\n'
  );
  return false;
}

async function handleContinueDeployment({
  client,
  telemetryClient,
  deploymentId,
  cwd,
  deployStamp,
  noWait,
  org,
  vercelOutputDir,
  archive,
}: {
  client: Client;
  telemetryClient: DeployTelemetryClient;
  deploymentId: string;
  cwd: string;
  deployStamp: () => string;
  noWait: boolean;
  org: { type: string; id: string; slug: string };
  vercelOutputDir: string | undefined;
  archive?: ArchiveFormat;
}): Promise<number> {
  const { debug, error } = output;

  debug(`Continuing deployment: ${deploymentId}`);

  if (!vercelOutputDir) {
    error('Could not determine vercel output directory');
    return 1;
  }

  if (!(await validatePrebuiltOutputDir(cwd, vercelOutputDir))) {
    return 1;
  }

  const token = client.authConfig.token;
  if (!token) {
    error('Missing authentication token');
    return 1;
  }

  output.spinner(`Continuing deployment…`, 0);

  try {
    let finalDeployment: any = null;
    let prebuiltFilePathMapWarning:
      | { code: 'PREBUILT_FILEPATHMAP_IGNORED'; message: string }
      | undefined;

    for await (const event of continueDeployment({
      dispatcher: getFetchDispatcher(),
      apiUrl: client.apiUrl,
      debug: output.isDebugEnabled(),
      deploymentId,
      archive,
      path: cwd,
      teamId: org.type === 'team' ? org.id : undefined,
      token,
      getAuthHeaders: client.getAuthHeaders,
      vercelOutputDir,
      noRetry: client.noRetry,
      onRetryAfterWait: info => {
        warnRetryAfterWait(info);
        if (client.stderr.isTTY) {
          output.spinner(`Continuing deployment…`, 0);
        }
      },
    })) {
      debug(`Event: ${event.type}`);

      if (
        event.type === 'warning' &&
        'code' in event &&
        event.code === 'PREBUILT_FILEPATHMAP_IGNORED'
      ) {
        const message = String(event.payload);
        prebuiltFilePathMapWarning = {
          code: 'PREBUILT_FILEPATHMAP_IGNORED',
          message,
        };
        printPrebuiltFilePathMapIgnoreWarning(message, telemetryClient);
        if (client.stderr.isTTY) {
          output.spinner(`Continuing deployment…`, 0);
        }
        continue;
      }

      if (
        event.type === 'warning' &&
        'code' in event &&
        event.code === PREBUILT_REFERENCE_SKIPPED
      ) {
        reportSkippedPrebuiltReferences(String(event.payload));
        if (client.stderr.isTTY) {
          output.spinner(`Continuing deployment…`, 0);
        }
        continue;
      }

      if (event.type === 'hashes-calculated') {
        const hashCount = Object.keys(event.payload).length;
        debug(`Calculated ${hashCount} hashes`);
      }

      if (event.type === 'file-count') {
        const { total, missing } = event.payload;
        output.spinner(
          `Uploading ${missing.length} of ${total.size} files…`,
          0
        );
      }

      if (event.type === 'file-uploaded') {
        debug(`Uploaded: ${event.payload.file.names.join(' ')}`);
      }

      if (event.type === 'all-files-uploaded') {
        output.spinner('Continuing deployment…', 0);
      }

      if (event.type === 'created') {
        finalDeployment = event.payload;
        output.stopSpinner();

        if (finalDeployment.inspectorUrl) {
          printAlignedLabel(
            'Inspect',
            chalk.cyan(finalDeployment.inspectorUrl)
          );
        }

        if (isBlockedDeployment(finalDeployment)) {
          return handleBlockedDeployment(
            client,
            finalDeployment,
            false,
            org.type === 'team' ? org.slug : undefined,
            undefined
          );
        }

        const isProdDeployment = finalDeployment.target === 'production';
        const previewUrl = `https://${finalDeployment.url}`;
        // The ▲ gutter belongs on the Aliased row, which only prints when we
        // wait for alias assignment — with noWait it falls back to Production.
        printAlignedLabel(
          getDeploymentEnvironmentLabel(finalDeployment),
          chalk.cyan(previewUrl),
          isProdDeployment && noWait ? { gutter: '▲' } : {}
        );

        if (noWait) {
          if (prebuiltFilePathMapWarning) {
            finalDeployment.warning = prebuiltFilePathMapWarning;
          }
          return printDeploymentStatus(
            client,
            finalDeployment,
            deployStamp,
            noWait,
            false
          );
        }

        output.spinner('Building…', 0);
      }

      if (event.type === 'building') {
        output.spinner('Building…', 0);
      }

      if (event.type === 'ready') {
        finalDeployment = event.payload;
        output.stopSpinner();
      }

      if (event.type === 'alias-assigned') {
        finalDeployment = event.payload;
        output.stopSpinner();

        if (
          finalDeployment.target === 'production' &&
          finalDeployment.alias &&
          finalDeployment.alias.length > 0
        ) {
          const primaryDomain = finalDeployment.alias[0];
          const prodUrl = `https://${primaryDomain}`;
          printAlignedLabel('Aliased', chalk.cyan(prodUrl), { gutter: '▲' });
        }
      }

      if (event.type === 'checks-v2-failed') {
        output.stopSpinner();
        return handleFailedCheckRuns(client, event.payload, false, undefined);
      }

      if (event.type === 'blocked') {
        output.stopSpinner();
        return handleBlockedDeployment(
          client,
          event.payload,
          false,
          org.type === 'team' ? org.slug : undefined,
          undefined
        );
      }

      if (event.type === 'error') {
        output.stopSpinner();
        const payload = event.payload;
        recordCliError(cliErrorFromUnknown(payload));
        const statusUnavailable = getDeploymentStatusUnavailable(
          payload,
          deploymentId
        );
        if (client.nonInteractive && statusUnavailable) {
          client.stdout.write(
            `${JSON.stringify(
              buildDeploymentStatusUnavailablePayload(
                client,
                statusUnavailable
              ),
              null,
              2
            )}\n`
          );
        }
        error(payload.message || 'An error occurred during deployment');
        return 1;
      }
    }

    if (!finalDeployment) {
      error('Deployment failed: no deployment returned');
      return 1;
    }

    if (prebuiltFilePathMapWarning) {
      finalDeployment.warning = prebuiltFilePathMapWarning;
    }

    return printDeploymentStatus(
      client,
      finalDeployment,
      deployStamp,
      noWait,
      false
    );
  } catch (err: unknown) {
    recordCliError(cliErrorFromUnknown(err));
    output.stopSpinner();
    if (isError(err)) {
      debug(`Error: ${err}\n${err.stack}`);
      error(err.message);
    } else {
      error('An unexpected error occurred');
    }
    return 1;
  }
}

/**
 * A suggested command run without filling in its placeholders would deploy
 * the literal `<VALUE>`, so stop before anything is created. Returns the exit
 * code to stop with.
 */
function rejectEnvPlaceholder(
  client: Client,
  flags: Record<string, unknown>,
  helpTemplate: string
): number | undefined {
  const envPlaceholder = findEnvPlaceholder(flags);
  if (!envPlaceholder) {
    return undefined;
  }
  const message = `${envPlaceholder.flag} ${envPlaceholder.key} is still the placeholder ${ENV_VALUE_PLACEHOLDER}. Replace it with the Environment Variable's value.`;
  const helpCommand = getCommandNamePlain(helpTemplate);
  output.error(`${message}\n\nSee all options:\n  ${helpCommand}`);
  outputAgentError(client, {
    status: AGENT_STATUS.ERROR,
    reason: AGENT_REASON.INVALID_ARGUMENTS,
    message,
    next: [{ command: helpCommand, when: 'see all options' }],
  });
  return 2;
}

/**
 * The typed deploy with `--prod` in place of its environment. Once the
 * project exists, `--create-if-missing` is left out.
 */
function buildProdCommand(
  positionals: string[],
  flags: Record<string, unknown>,
  argv: string[],
  {
    keepCreateIfMissing = false,
    dropPrebuilt = false,
  }: { keepCreateIfMissing?: boolean; dropPrebuilt?: boolean } = {}
) {
  const {
    '--environment': _environment,
    '--target': _target,
    '--prod': _prod,
    ...rest
  } = flags;
  if (dropPrebuilt) {
    delete rest['--prebuilt'];
  }
  return buildCreateIfMissingCommand(
    positionals,
    { ...rest, '--prod': true },
    argv,
    {
      createIfMissing:
        keepCreateIfMissing && Boolean(flags['--create-if-missing']),
    }
  );
}

function formatReadyMessage(url: string, productionUrl: string | null) {
  return productionUrl
    ? `Deployment ${url} ready. Production URL: ${productionUrl}`
    : `Deployment ${url} ready.`;
}

/** The fields of a deployment in a JSON result. `deploy wait` has them too. */
export function getDeploymentOutputJson(
  deployment: Pick<
    Deployment,
    | 'id'
    | 'url'
    | 'inspectorUrl'
    | 'readyState'
    | 'target'
    | 'resourceConfig'
    | 'aliasWarning'
    | 'aliasError'
  > &
    Partial<
      Pick<Deployment, 'alias' | 'aliasAssigned' | 'customEnvironment'>
    > & {
      warning?: { code: string; message: string };
      /** The warnings that the CLI reported; see `Now.cliWarnings`. */
      cliWarnings?: JsonWarning[];
    },
  apiUrl: string,
  error?: { name: string; message: string }
) {
  const buildMachine = getBuildMachineResourceConfig(deployment);
  return {
    id: deployment.id,
    url: `https://${deployment.url}`,
    productionUrl: getProductionUrl(deployment),
    inspectorUrl: deployment.inspectorUrl ?? null,
    readyState: deployment.readyState,
    target: deployment.target ?? null,
    // `target` is `null` for Preview and for custom environments alike, so
    // `environment` names the one this deployment belongs to.
    environment: getDeploymentEnvironment(deployment),
    deploymentApiUrl: `${apiUrl}/v13/deployments/${deployment.id}`,
    ...(buildMachine ? { buildMachine } : {}),
    ...(deployment.warning ? { warning: deployment.warning } : {}),
    ...(deployment.cliWarnings?.length
      ? { warnings: deployment.cliWarnings }
      : {}),
    ...(deployment.aliasWarning
      ? { aliasWarning: deployment.aliasWarning }
      : {}),
    ...(deployment.aliasError ? { aliasError: deployment.aliasError } : {}),
    ...(error ? { error } : {}),
  };
}

// Keep one reconciliation fetch for ambiguous terminal states where alias/check
// details may have changed after the payload we are holding was produced.
function shouldReconcileFinalDeployment(
  deployment:
    | {
        readyState?: string;
        aliasAssigned?: boolean | number | null;
        aliasError?: unknown;
        checksConclusion?: string;
        checks?: {
          'deployment-alias'?: {
            state?: string;
          };
        };
      }
    | null
    | undefined
): boolean {
  if (!deployment) {
    return false;
  }

  if (deployment.readyState !== 'READY') {
    return true;
  }

  if (deployment.aliasError || !deployment.aliasAssigned) {
    return true;
  }

  if (
    deployment.checksConclusion === 'failed' ||
    deployment.checks?.['deployment-alias']?.state === 'failed'
  ) {
    return true;
  }

  return false;
}

// v2 checks: fetch check runs and print failures
/**
 * Reports a deployment the API created as `BLOCKED` (for example, the commit
 * author lacks team access). It never builds and can't be redeployed, so the
 * next steps point to team access rather than `vercel redeploy`.
 */
function handleBlockedDeployment(
  client: Client,
  deployment: Parameters<typeof getDeploymentOutputJson>[0] &
    Pick<Deployment, 'readyStateReason' | 'errorLink' | 'seatBlock'>,
  asJson: boolean,
  teamSlug: string | undefined,
  retryCommand: string | undefined
): number {
  recordCliError({ code: BLOCKED_DEPLOYMENT_REASON });
  output.stopSpinner();
  const message = getBlockedDeploymentMessage(deployment);
  const blocked = getBlockedDeploymentDetails(deployment, teamSlug);
  if (asJson) {
    const deploymentJson = {
      ...getDeploymentOutputJson(deployment, client.apiUrl, {
        name: 'DEPLOYMENT_BLOCKED',
        message,
      }),
      blocked,
    };
    const payload = client.nonInteractive
      ? {
          status: AGENT_STATUS.ERROR,
          reason: BLOCKED_DEPLOYMENT_REASON,
          message,
          userActionRequired: true,
          deployment: deploymentJson,
          next: getBlockedDeploymentNext(client, deployment, retryCommand),
        }
      : deploymentJson;
    client.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    printBlockedDeployment(client, deployment, teamSlug);
  }
  return 1;
}

async function handleFailedCheckRuns(
  client: Client,
  deployment: Pick<
    Deployment,
    'id' | 'url' | 'inspectorUrl' | 'readyState' | 'target' | 'resourceConfig'
  >,
  asJson: boolean,
  retryCommand: string | undefined
): Promise<number> {
  recordCliError({ code: 'checks_failed' });
  const { runs } = await getDeploymentCheckRuns(client, deployment.id);

  const failedRuns = (runs ?? []).filter(run => run.conclusion === 'failed');
  const counters = new Map<string, number>();
  (runs ?? []).forEach(r => {
    counters.set(r.conclusion, (counters.get(r.conclusion) ?? 0) + 1);
  });
  const counterList = Array.from(counters)
    .map(([name, no]) => `${no} ${name}`)
    .join(', ');

  const message = `Running Checks: ${counterList}`;

  const getCheckRunUrl = (run: {
    id: string;
    externalUrl?: string | null;
    detailsUrl?: string | null;
  }) => {
    if (run.externalUrl) return run.externalUrl;
    if (run.detailsUrl) return run.detailsUrl;
    return deployment.inspectorUrl
      ? `${deployment.inspectorUrl}?checkRunLog=${encodeURIComponent(run.id)}`
      : null;
  };

  if (asJson) {
    output.stopSpinner();
    const deploymentJson = getDeploymentOutputJson(deployment, client.apiUrl, {
      name: 'CHECKS_FAILED',
      message,
    });

    let payload;
    if (client.nonInteractive) {
      const failedCheckRunsWithLogs = await Promise.all(
        failedRuns.map(async run => {
          let logs: { level: string; timestamp: number; message: string }[] =
            [];
          try {
            logs = await getDeploymentCheckRunLogs(
              client,
              deployment.id,
              run.id
            );
          } catch {
            // best-effort: if log fetching fails, continue without logs
          }
          return {
            id: run.id,
            name: run.name,
            conclusion: run.conclusion,
            source: run.source,
            url: getCheckRunUrl(run),
            logs,
          };
        })
      );

      payload = {
        status: AGENT_STATUS.ERROR,
        reason: 'checks_failed',
        message,
        deployment: deploymentJson,
        failedCheckRuns: failedCheckRunsWithLogs,
        next: retryDeployNext(
          retryCommand,
          'retry deploy after fixing check failures'
        ),
      };
    } else {
      payload = deploymentJson;
    }

    client.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    output.error(message);
    for (const run of failedRuns) {
      const dashboardUrl = getCheckRunUrl(run);
      const label = dashboardUrl
        ? output.link(run.name, dashboardUrl)
        : run.name;
      output.print(`  ${chalk.red('✗')} ${label}\n`);
    }
  }

  return 1;
}
