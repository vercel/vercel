import type { Project } from '@vercel-internals/types';
import type Client from '../../util/client';
import didYouMean from '../../util/did-you-mean';
import { printError } from '../../util/error';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { getCommandName, getCommandNamePlain } from '../../util/pkg-name';
import { validateJsonOutput } from '../../util/output-format';
import {
  buildCommandWithGlobalFlags,
  exitWithNonInteractiveError,
  outputAgentError,
  shouldEmitNonInteractiveCommandError,
} from '../../util/agent-output';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import {
  getErrorRecovery,
  isInvalidTokenApiError,
} from '../../util/error-recovery';
import { isAPIError } from '../../util/errors-ts';
import { quoteArg } from '../../util/flags/quote-arg';
import { apiServerMessage } from '../../util/firewall/server-message';
import {
  getNetworkFailureCause,
  isRequestNotSent,
} from '../../util/network-error';
import { remoteText } from '../../util/output/remote-text';
import getProjectByCwdOrLink from '../../util/projects/get-project-by-cwd-or-link';
import {
  parseSandboxRegionList,
  validateSandboxConfig,
} from '../../util/projects/sandbox-config';
import getScope from '../../util/get-scope';
import getTeamByIdOrSlug from '../../util/teams/get-team-by-id-or-slug';
import { ProjectUpdateTelemetryClient } from '../../util/telemetry/commands/project/update';
import type { DeprecatedOptionWarning } from '../../util/renamed-option';
import output from '../../output-manager';
import { updateSubcommand } from './command';
import {
  advancedSettingDefinitions,
  autoDetectSettings,
  buildSettingDefinitions,
  displayAdvanced,
  formatProductionBranch,
  frameworkSlugs,
  getProductionBranch,
  hasSetting,
  parseAdvanced,
  parseAutoDetectSettings,
  parseProductionBranch,
  PRODUCTION_BRANCH_KEY,
  PRODUCTION_BRANCH_LABEL,
  resolveFramework,
  settingLabels,
  settingOrder,
  validateSettingValue,
  type AutoDetectSetting,
  type ProjectSettingKey,
  type ProjectSettingsUpdate,
  type ProvidedAdvancedSetting,
} from './update-setting-definitions';
import {
  computeSettingsChanges,
  fetchProject,
  patchProductionBranch,
  patchProjectSettings,
  type ProjectSettingsChanges,
} from './update-changes';
import {
  writeUpdateFailure,
  writeUpdateResult,
  type ProductionBranchResult,
} from './update-output';
import {
  readOnOffOption,
  rewriteLegacyOnOffValues,
} from '../../util/on-off-option';

function getUpdateCommand(framework = '<slug>') {
  return `project update <name> --framework ${framework}`;
}

function printUsageError(
  client: Client,
  message: string,
  exitCode: number,
  reason: 'invalid_arguments' | 'missing_arguments',
  suggestedCommand = getUpdateCommand()
): number {
  outputAgentError(
    client,
    {
      status: 'error',
      reason,
      message,
      next: [
        {
          // `--yes` has no effect here, so the next step doesn't repeat it.
          command: buildCommandWithGlobalFlags(
            client.argv,
            suggestedCommand,
            undefined,
            { excludeFlags: ['--yes'] }
          ),
          when: 'Update project settings',
        },
      ],
    },
    exitCode
  );
  output.error(message);
  return exitCode;
}

function printPlanError(
  client: Client,
  message: string,
  teamOwned: boolean
): number {
  const nextCommand = teamOwned ? 'buy pro' : 'teams switch';
  outputAgentError(
    client,
    {
      status: AGENT_STATUS.ERROR,
      reason: AGENT_REASON.PLAN_UPGRADE_REQUIRED,
      message,
      userActionRequired: true,
      next: [
        {
          command: buildCommandWithGlobalFlags(
            client.argv,
            nextCommand,
            undefined,
            { excludeFlags: ['--non-interactive', '--yes'] }
          ),
          when: teamOwned
            ? 'Upgrade this team interactively'
            : 'Switch to a Pro or Enterprise team',
        },
      ],
    },
    1
  );
  output.error(message);
  output.log(
    teamOwned
      ? `Upgrade with ${getCommandName('buy pro')}.`
      : `Switch teams with ${getCommandName('teams switch')}.`
  );
  return 1;
}

function getSandboxValidationError(
  project: Project,
  requestedSettings: ProjectSettingsUpdate
): string | undefined {
  if (
    !hasSetting(requestedSettings, 'sandboxRegion') &&
    !hasSetting(requestedSettings, 'sandboxFailoverRegions')
  ) {
    return;
  }

  const mergedSandbox = { ...project.sandbox };
  if (hasSetting(requestedSettings, 'sandboxRegion')) {
    const region = requestedSettings.sandboxRegion;
    if (region === null || region === undefined) {
      delete mergedSandbox.region;
    } else {
      mergedSandbox.region = region;
    }
  }
  if (hasSetting(requestedSettings, 'sandboxFailoverRegions')) {
    mergedSandbox.failoverRegions =
      requestedSettings.sandboxFailoverRegions ?? [];
  }
  return validateSandboxConfig(mergedSandbox);
}

type Row = readonly [label: string, value: string];

interface FailedRequest {
  /**
   * `failed` when the request changed nothing: the API rejected it, or the
   * client did not send it. `unknown` when the error does not tell if the API
   * applied the request.
   */
  outcome: 'failed' | 'unknown';
  /** A sentence of CLI copy for a headline that names the cause. */
  cause: string;
  /** The detail row. Absent when it repeats `cause`. */
  row?: Row;
  data: Record<string, unknown>;
}

/**
 * A 4xx response means that the API rejected the request. A 5xx response, a
 * timeout, or a connection that closed can come after the API applied it. A
 * connection that did not open means that the client sent nothing.
 *
 * These rules hold only for a request that the client sends one time. The
 * error of a retried request is the error of its last attempt, and an
 * earlier attempt can have reached the API. Thus a run that sets the
 * Production Branch sends each of its two requests one time.
 */
function describeFailedRequest(error: unknown): FailedRequest {
  if (isAPIError(error) && typeof error.status === 'number') {
    const httpStatus: Row = ['HTTP Status', String(error.status)];
    const data = {
      httpStatus: error.status,
      ...(typeof error.code === 'string' && { code: remoteText(error.code) }),
    };
    if (error.status >= 500) {
      // The client reads the body of each failed response. The message of a
      // 5xx response does not tell the user what to do, and it can come from
      // a gateway, so the row shows the HTTP status.
      return {
        outcome: 'unknown',
        cause: 'The Vercel API returned a server error.',
        row: httpStatus,
        data,
      };
    }
    // A response with no message gets a fixed text from the client. That
    // text is not from the API.
    const serverMessage = apiServerMessage(error);
    if (serverMessage === undefined) {
      return { outcome: 'failed', cause: '', row: httpStatus, data };
    }
    const remoteMessage = remoteText(serverMessage);
    return {
      outcome: 'failed',
      cause: '',
      row: ['Vercel API', remoteMessage],
      data: { ...data, remoteMessage },
    };
  }
  const networkCause = getNetworkFailureCause(error);
  if (networkCause) {
    return {
      outcome: isRequestNotSent(error) ? 'failed' : 'unknown',
      cause: networkCause,
      data: { cause: networkCause },
    };
  }
  const message = remoteText(
    error instanceof Error ? error.message : String(error)
  );
  return {
    outcome: 'unknown',
    cause: 'The request did not complete.',
    row: ['Cause', message],
    data: { cause: message },
  };
}

/** The host of the API, for the headline of a network error. */
function getApiHost(client: Client): string {
  try {
    return new URL(client.apiUrl).host;
  } catch {
    return 'the Vercel API';
  }
}

/** The reason for a request that the API rejected with no code that has CLI copy. */
function getRejectedRequestReason(error: unknown): string {
  if (isInvalidTokenApiError(error)) {
    return AGENT_REASON.LOGIN_REQUIRED;
  }
  switch (isAPIError(error) ? error.status : undefined) {
    case 401:
      return 'not_authorized';
    case 402:
      return 'payment_required';
    case 403:
      return 'forbidden';
    case 404:
      return AGENT_REASON.NOT_FOUND;
    case 409:
      return AGENT_REASON.CONFLICT;
    case 429:
      return AGENT_REASON.RATE_LIMITED;
    default:
      return AGENT_REASON.API_ERROR;
  }
}

function getProjectFailureData(project: Project): Record<string, unknown> {
  return { projectId: project.id, projectName: project.name };
}

/**
 * `git connect` acts on the project that the directory is linked to. When the
 * command line names the project, the recovery names it too.
 */
function printNoGitRepositoryError(
  client: Client,
  project: Project,
  projectNameOrId: string | undefined
): number {
  return writeUpdateFailure(client, {
    reason: AGENT_REASON.GIT_NOT_CONNECTED,
    message: `Can't set the ${PRODUCTION_BRANCH_LABEL}. The project has no connected Git repository.`,
    rows: [['Project', remoteText(project.name)]],
    next: {
      command: getGitConnectCommand(projectNameOrId),
      when: 'Connect a Git repository',
    },
    data: getProjectFailureData(project),
  });
}

function getGitConnectCommand(projectNameOrId: string | undefined): string {
  if (!projectNameOrId) {
    return 'git connect';
  }
  const value = quoteArg(projectNameOrId);
  // A value that starts with a dash parses as an option without the `=`.
  return value.startsWith('-')
    ? `git connect --project=${value}`
    : `git connect --project ${value}`;
}

const NOTHING_CHANGED = 'Nothing was changed.';
const RUN_AGAIN = 'Run the same command again.';

/**
 * CLI copy for the Production Branch errors that depend on the branch name.
 * The API returns each of them before it changes the project.
 */
function getProductionBranchFailure(
  code: unknown,
  branch: string
):
  | {
      reason: string;
      message: string;
      recovery: string;
      showApiMessage: boolean;
    }
  | undefined {
  switch (code) {
    case 'git_branch_not_found':
      return {
        reason: AGENT_REASON.BRANCH_NOT_FOUND,
        message: `Couldn't find Git branch ${branch} in the connected Git repository.`,
        // The API returns the same code when Vercel can't read the repository.
        recovery: `${NOTHING_CHANGED} Push the branch to the Git repository, or pass a branch that exists. If the branch exists, make sure that Vercel can read the Git repository.`,
        // The API message repeats the headline.
        showApiMessage: false,
      };
    case 'branch_used_for_env_variable':
      return {
        reason: AGENT_REASON.BRANCH_USED_FOR_ENV_VARIABLE,
        message: `Can't set the ${PRODUCTION_BRANCH_LABEL} to ${branch}. A Preview environment variable uses this Git branch.`,
        recovery: `${NOTHING_CHANGED} Remove the Git branch from each environment variable that uses it, or pass a different branch.`,
        showApiMessage: true,
      };
    case 'branch_used_for_domain':
      return {
        reason: AGENT_REASON.BRANCH_USED_FOR_DOMAIN,
        message: `Can't set the ${PRODUCTION_BRANCH_LABEL} to ${branch}. A Preview domain uses this Git branch.`,
        recovery: `${NOTHING_CHANGED} Remove the Git branch from each domain that uses it, or pass a different branch.`,
        showApiMessage: true,
      };
  }
}

/**
 * Reports a failed Production Branch request. The settings PATCH is not sent
 * after it.
 */
function printProductionBranchError(
  client: Client,
  {
    project,
    branch,
    error,
    hasOtherSettings,
  }: {
    project: Project;
    /** The branch from the command line. It is not remote text. */
    branch: string;
    error: unknown;
    /** The command line has settings that go in the settings PATCH. */
    hasOtherSettings: boolean;
  }
): number {
  const failure = describeFailedRequest(error);
  const projectRow: Row = ['Project', remoteText(project.name)];
  const data = { ...getProjectFailureData(project), ...failure.data };
  const notSent = hasOtherSettings ? ' The other settings were not sent.' : '';

  if (failure.outcome === 'unknown') {
    return writeUpdateFailure(client, {
      reason: AGENT_REASON.UNKNOWN_OUTCOME,
      message: `Can't confirm whether the ${PRODUCTION_BRANCH_LABEL} changed. ${failure.cause}`,
      rows: [projectRow, ...(failure.row ? [failure.row] : [])],
      recovery: `${RUN_AGAIN} It is safe, because an unchanged ${PRODUCTION_BRANCH_LABEL} sends no request.${notSent}`,
      data: { ...data, remote: 'unknown' },
      payload: { retryable: false },
    });
  }

  if (!isAPIError(error)) {
    // The client did not send the request.
    return writeUpdateFailure(client, {
      reason: AGENT_REASON.NETWORK_ERROR,
      message: `Couldn't reach ${getApiHost(client)}. ${failure.cause}`,
      rows: [projectRow],
      recovery: `${NOTHING_CHANGED}${notSent} Check your network connection and proxy settings, then run the same command again.`,
      data,
      payload: { retryable: true },
    });
  }

  const mapped = getProductionBranchFailure(error.code, branch);
  if (mapped) {
    return writeUpdateFailure(client, {
      reason: mapped.reason,
      message: mapped.message,
      rows: [
        projectRow,
        ...(mapped.showApiMessage && failure.row ? [failure.row] : []),
      ],
      recovery: mapped.recovery,
      data,
    });
  }

  const recovery = getErrorRecovery(error, client);
  return writeUpdateFailure(client, {
    reason: getRejectedRequestReason(error),
    message: `Couldn't set the ${PRODUCTION_BRANCH_LABEL}.`,
    rows: [projectRow, ...(failure.row ? [failure.row] : [])],
    recovery: `${NOTHING_CHANGED}${notSent}${recovery.hint ? ` ${recovery.hint}` : ''}`,
    data,
    payload: recovery,
  });
}

const MAX_LISTED_SETTINGS = 5;

function listSettingLabels(
  changes: ProjectSettingsChanges,
  keys: readonly string[]
): string {
  const labels = keys.map(
    key =>
      changes.advancedRows.find(row => row.key === key)?.label ??
      settingLabels[key as ProjectSettingKey] ??
      key
  );
  const more = labels.length - MAX_LISTED_SETTINGS;
  return more > 0
    ? `${labels.slice(0, MAX_LISTED_SETTINGS).join(', ')}, and ${more} more`
    : labels.join(', ');
}

/**
 * Reports a failure that occurs after the Production Branch request. That
 * request has its own endpoint, so the branch stays changed when the other
 * settings fail.
 */
function printPartialFailure(
  client: Client,
  {
    project,
    branch,
    previousBranch,
    changes,
    failure,
    recovery,
  }: {
    /** The project after the Production Branch request. */
    project: Project;
    /** The branch from the command line. It is not remote text. */
    branch: string;
    previousBranch: string | null;
    /** The settings that the command did not update. */
    changes: ProjectSettingsChanges;
    failure: FailedRequest;
    recovery?: ReturnType<typeof getErrorRecovery>;
  }
): number {
  const current = getProductionBranch(project);
  const settings = changes.changedSettings;
  const unknown = failure.outcome === 'unknown';
  const stays = `The ${PRODUCTION_BRANCH_LABEL} stays ${branch}.`;
  return writeUpdateFailure(client, {
    reason: AGENT_REASON.PARTIAL_FAILURE,
    message: `Updated 1 of ${settings.length + 1} project settings. ${settings.length} ${unknown ? 'unknown' : 'failed'}. The ${PRODUCTION_BRANCH_LABEL} was already changed to ${branch}.`,
    rows: [
      ['Project', remoteText(project.name)],
      [
        PRODUCTION_BRANCH_LABEL,
        `${formatProductionBranch(previousBranch)} → ${formatProductionBranch(current)}`,
      ],
      [
        unknown ? 'Not Confirmed' : 'Not Updated',
        listSettingLabels(changes, settings),
      ],
      failure.row ?? ['Cause', failure.cause],
    ],
    recovery: unknown
      ? `${RUN_AGAIN} It is safe, because the command sends only the settings that still differ.`
      : recovery?.hint
        ? `${recovery.hint} ${stays}`
        : `Correct the cause, then run the same command again. ${stays}`,
    data: {
      ...getProjectFailureData(project),
      changedSettings: [PRODUCTION_BRANCH_KEY],
      failedSettings: unknown ? [] : settings,
      unknownSettings: unknown ? settings : [],
      settings: { [PRODUCTION_BRANCH_KEY]: current },
      previousSettings: { [PRODUCTION_BRANCH_KEY]: previousBranch },
      ...failure.data,
      ...(unknown && { remote: 'unknown' }),
    },
    payload: unknown ? { ...recovery, retryable: false } : recovery,
  });
}

/** A copy of the project with the Production Branch that the API accepted. */
function withProductionBranch(project: Project, branch: string): Project {
  return {
    ...project,
    link: project.link && { ...project.link, productionBranch: branch },
  };
}

async function refreshProjectForNestedUpdate(
  client: Client,
  project: Project,
  body: Record<string, unknown>
): Promise<Project> {
  if (
    body.resourceConfig === undefined &&
    body.sandbox === undefined &&
    body.gitComments === undefined
  ) {
    return project;
  }
  return fetchProject(client, project);
}

export default async function update(
  client: Client,
  argv: string[]
): Promise<number> {
  const telemetry = new ProjectUpdateTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });

  // `--fluid-compute on|off` and `--elastic-concurrency on|off` still work.
  const rewritten = rewriteLegacyOnOffValues(
    argv,
    updateSubcommand.options,
    client
  );
  if ('error' in rewritten) {
    return printUsageError(client, rewritten.error, 2, 'invalid_arguments');
  }

  let parsedArgs;
  try {
    parsedArgs = parseArguments(
      rewritten.args,
      getFlagsSpecification(updateSubcommand.options)
    );
  } catch (error) {
    outputAgentError(
      client,
      {
        status: 'error',
        reason: 'invalid_arguments',
        message: error instanceof Error ? error.message : String(error),
      },
      2
    );
    printError(error);
    return 2;
  }

  const { args, flags } = parsedArgs;
  const [projectNameOrId] = args;
  const frameworkInput = flags['--framework'];
  const autoDetectInputs =
    (flags['--auto-detect'] as string[] | undefined) ?? [];

  telemetry.trackCliArgumentName(projectNameOrId);
  telemetry.trackCliOptionFramework(frameworkInput);
  telemetry.trackCliOptionBuildCommand(flags['--build-command']);
  telemetry.trackCliOptionDevCommand(flags['--dev-command']);
  telemetry.trackCliOptionInstallCommand(flags['--install-command']);
  telemetry.trackCliOptionOutputDirectory(flags['--output-directory']);
  telemetry.trackCliOptionRootDirectory(flags['--root-directory']);
  telemetry.trackCliOptionIgnoreCommand(flags['--ignore-command']);
  telemetry.trackCliOptionAutoDetect(
    flags['--auto-detect'] as [string] | undefined
  );
  telemetry.trackCliFlagSourceFilesOutsideRootDirectory(
    flags['--source-files-outside-root-directory']
  );
  telemetry.trackCliFlagNoSourceFilesOutsideRootDirectory(
    flags['--no-source-files-outside-root-directory']
  );
  telemetry.trackCliOptionSandboxRegion(flags['--sandbox-region']);
  telemetry.trackCliOptionSandboxFailoverRegions(
    flags['--sandbox-failover-regions']
  );
  telemetry.trackCliOptionFormat(flags['--format']);
  telemetry.trackCliFlagJson(flags['--json']);
  telemetry.trackCliFlagYes(flags['--yes']);
  telemetry.trackCliOptionFluidCompute(rewritten.legacy.get('--fluid-compute'));
  if (!rewritten.legacy.has('--fluid-compute')) {
    telemetry.trackCliFlagFluidCompute(flags['--fluid-compute']);
    telemetry.trackCliFlagNoFluidCompute(flags['--no-fluid-compute']);
  }
  telemetry.trackCliOptionFunctionCpu(flags['--function-cpu']);
  telemetry.trackCliOptionBuildMachine(flags['--build-machine']);
  telemetry.trackCliOptionElasticConcurrency(
    rewritten.legacy.get('--elastic-concurrency')
  );
  if (!rewritten.legacy.has('--elastic-concurrency')) {
    telemetry.trackCliFlagElasticConcurrency(flags['--elastic-concurrency']);
    telemetry.trackCliFlagNoElasticConcurrency(
      flags['--no-elastic-concurrency']
    );
  }
  telemetry.trackCliOptionNodeVersion(flags['--node-version']);
  telemetry.trackCliOptionGitBranch(flags['--git-branch']);
  telemetry.trackCliFlagGitCommitStatus(flags['--git-commit-status']);
  telemetry.trackCliFlagNoGitCommitStatus(flags['--no-git-commit-status']);
  telemetry.trackCliFlagGitPrComments(flags['--git-pr-comments']);
  telemetry.trackCliFlagNoGitPrComments(flags['--no-git-pr-comments']);
  telemetry.trackCliFlagGithubDeploymentEvents(
    flags['--github-deployment-events']
  );
  telemetry.trackCliFlagNoGithubDeploymentEvents(
    flags['--no-github-deployment-events']
  );
  telemetry.trackCliFlagRequireVerifiedCommits(
    flags['--require-verified-commits']
  );
  telemetry.trackCliFlagNoRequireVerifiedCommits(
    flags['--no-require-verified-commits']
  );
  telemetry.trackCliFlagInheritVerifiedCommits(
    flags['--inherit-verified-commits']
  );
  telemetry.trackCliFlagRepositoryDispatchEvents(
    flags['--repository-dispatch-events']
  );
  telemetry.trackCliFlagNoRepositoryDispatchEvents(
    flags['--no-repository-dispatch-events']
  );

  if (args.length > 1) {
    return printUsageError(
      client,
      `Invalid number of arguments. Usage: ${getCommandNamePlain(
        'project update [name] [options]'
      )}`,
      2,
      'invalid_arguments'
    );
  }

  const formatResult = validateJsonOutput(flags);
  if (!formatResult.valid) {
    return printUsageError(client, formatResult.error, 2, 'invalid_arguments');
  }
  const asJson =
    formatResult.jsonOutput || shouldEmitNonInteractiveCommandError(client);

  // Settings always applied without a prompt, so `--yes` never did anything.
  const typedYes =
    client.argv.includes('-y') && !client.argv.includes('--yes')
      ? '-y'
      : '--yes';
  const yesWarning: DeprecatedOptionWarning | undefined = flags['--yes']
    ? {
        reason: AGENT_REASON.DEPRECATED,
        message: `${typedYes} is deprecated for this command and has no effect. Remove it.`,
      }
    : undefined;
  if (yesWarning && !asJson) {
    output.warning(yesWarning.message);
  }

  const requestedSettings: ProjectSettingsUpdate = {};
  if (frameworkInput !== undefined) {
    const framework = resolveFramework(frameworkInput);
    if (!framework) {
      const normalizedInput = frameworkInput.trim().toLowerCase();
      const suggestion = normalizedInput
        ? (didYouMean(normalizedInput, frameworkSlugs, 0.7) as
            | string
            | undefined)
        : undefined;
      const message = suggestion
        ? `Unsupported framework preset ${JSON.stringify(frameworkInput)}. Did you mean ${JSON.stringify(suggestion)}?`
        : `Unsupported framework preset ${JSON.stringify(frameworkInput)}. Use a framework slug such as "nextjs", or "other" to clear the preset.`;
      return printUsageError(
        client,
        message,
        2,
        'invalid_arguments',
        getUpdateCommand(suggestion)
      );
    }
    requestedSettings.framework = framework.slug;
  }

  const requestedAutoDetect = parseAutoDetectSettings(autoDetectInputs);
  const autoDetectSet = new Set<AutoDetectSetting>();
  for (const setting of requestedAutoDetect) {
    if (!autoDetectSettings.includes(setting as AutoDetectSetting)) {
      const suggestion = setting
        ? (didYouMean(setting, autoDetectSettings, 0.7) as string | undefined)
        : undefined;
      const message = suggestion
        ? `Unknown auto-detect setting ${JSON.stringify(setting)}. Did you mean ${JSON.stringify(suggestion)}?`
        : `Unknown auto-detect setting ${JSON.stringify(setting)}. Accepted settings: ${autoDetectSettings.join(', ')}.`;
      return printUsageError(
        client,
        message,
        2,
        'invalid_arguments',
        `project update <name> --auto-detect ${suggestion ?? '<setting>'}`
      );
    }
    autoDetectSet.add(setting as AutoDetectSetting);
  }

  for (const definition of buildSettingDefinitions) {
    const value = flags[definition.flag] as string | undefined;
    if (value !== undefined && autoDetectSet.has(definition.autoDetect)) {
      return printUsageError(
        client,
        `Can't use "${definition.flag}" and "--auto-detect ${definition.autoDetect}" together. Choose one.`,
        2,
        'invalid_arguments',
        `project update <name> ${definition.flag} <value>`
      );
    }
    if (value !== undefined) {
      const validationError = validateSettingValue(definition, value);
      if (validationError) {
        return printUsageError(
          client,
          validationError,
          2,
          'invalid_arguments',
          `project update <name> ${definition.flag} <value>`
        );
      }
      requestedSettings[definition.key] = value;
    } else if (autoDetectSet.has(definition.autoDetect)) {
      requestedSettings[definition.key] = null;
    }
  }

  const sandboxRegionInput = flags['--sandbox-region'];
  if (sandboxRegionInput !== undefined) {
    const normalizedRegion = sandboxRegionInput.trim().toLowerCase();
    requestedSettings.sandboxRegion =
      normalizedRegion === '' ? null : normalizedRegion;
  }

  const sandboxFailoverInput = flags['--sandbox-failover-regions'];
  if (sandboxFailoverInput !== undefined) {
    requestedSettings.sandboxFailoverRegions =
      parseSandboxRegionList(sandboxFailoverInput);
  }

  const providedAdvanced: ProvidedAdvancedSetting[] = [];
  for (const definition of advancedSettingDefinitions) {
    if (definition.kind === 'toggle') {
      const toggle = readOnOffOption(client, flags, {
        on: definition.flag as `--${string}`,
        off: `--no-${definition.flag.slice(2)}`,
      });
      if ('error' in toggle) {
        return printUsageError(
          client,
          toggle.error,
          2,
          'invalid_arguments',
          `project update <name> ${definition.flag}`
        );
      }
      if (toggle.value !== undefined) {
        providedAdvanced.push({ definition, value: toggle.value });
      }
      if (
        definition.inheritFlag &&
        (flags as Record<string, unknown>)[definition.inheritFlag] === true
      ) {
        if (toggle.value !== undefined) {
          const used = toggle.value
            ? definition.flag
            : `--no-${definition.flag.slice(2)}`;
          return printUsageError(
            client,
            `Can't use ${used} with ${definition.inheritFlag}.`,
            2,
            'invalid_arguments',
            `project update <name> ${definition.inheritFlag}`
          );
        }
        providedAdvanced.push({ definition, value: null });
      }
      continue;
    }
    const raw = (flags as Record<string, unknown>)[definition.flag] as
      | string
      | undefined;
    if (raw === undefined) {
      continue;
    }
    const result = parseAdvanced(definition, raw);
    if (!result.ok) {
      return printUsageError(
        client,
        result.message,
        2,
        'invalid_arguments',
        `project update <name> ${definition.flag} <value>`
      );
    }
    providedAdvanced.push({ definition, value: result.value });
  }

  let requestedBranch: string | undefined;
  const branchInput = flags['--git-branch'];
  if (branchInput !== undefined) {
    const result = parseProductionBranch(branchInput);
    if (!result.ok) {
      return printUsageError(
        client,
        result.message,
        2,
        'invalid_arguments',
        'project update <name> --git-branch <BRANCH>'
      );
    }
    requestedBranch = result.value;
  }

  if (
    settingOrder.every(key => !hasSetting(requestedSettings, key)) &&
    providedAdvanced.length === 0 &&
    requestedBranch === undefined
  ) {
    return printUsageError(
      client,
      'Provide at least one setting option. Run "vercel project update --help" to see every available option.',
      2,
      'missing_arguments'
    );
  }

  let project: Project;
  try {
    project = await getProjectByCwdOrLink({
      client,
      commandName: 'project update',
      projectNameOrId,
      forReadOnlyCommand: true,
    });
  } catch (error) {
    exitWithNonInteractiveError(client, error, 1, { variant: 'update' });
    printError(error);
    return 1;
  }

  if (requestedBranch !== undefined && !project.link) {
    return printNoGitRepositoryError(client, project, projectNameOrId);
  }
  const previousBranch = getProductionBranch(project);
  const branchToSet =
    requestedBranch !== previousBranch ? requestedBranch : undefined;
  const productionBranch: ProductionBranchResult | undefined =
    requestedBranch === undefined
      ? undefined
      : { previous: previousBranch, changed: branchToSet !== undefined };

  const sandboxError = getSandboxValidationError(project, requestedSettings);
  if (sandboxError) {
    return printUsageError(client, sandboxError, 1, 'invalid_arguments');
  }

  let changes = computeSettingsChanges(
    project,
    requestedSettings,
    providedAdvanced
  );
  const changeCount = changes.changedSettings.length;
  const gatedProvided = providedAdvanced.filter(
    ({ definition, value }) =>
      changes.changedSettings.includes(definition.key) &&
      definition.requiresPaidPlan?.(value)
  );

  if (gatedProvided.length > 0) {
    let team;
    let user;
    const teamOwned = project.accountId.startsWith('team_');
    try {
      if (projectNameOrId) {
        ({ team, user } = await getScope(client));
      } else {
        ({ team, user } = await getScope(client, { resolveLocalScope: true }));
      }
      if (teamOwned && team?.id !== project.accountId) {
        team = await getTeamByIdOrSlug(client, project.accountId);
      }
    } catch (error) {
      exitWithNonInteractiveError(client, error, 1, { variant: 'update' });
      printError(error);
      return 1;
    }
    const plan = (teamOwned ? team?.billing : user?.billing)?.plan;
    const hasPaidPlan = plan === 'pro' || plan === 'enterprise';
    if (!hasPaidPlan) {
      const phrases = gatedProvided.map(
        ({ definition, value }) =>
          `${definition.label} "${displayAdvanced(definition, value)}"`
      );
      const list =
        phrases.length === 1
          ? phrases[0]
          : `${phrases.slice(0, -1).join(', ')} and ${phrases[phrases.length - 1]}`;
      const verb = phrases.length > 1 ? 'require' : 'requires';
      return printPlanError(
        client,
        `${list} ${verb} a Pro or Enterprise plan.`,
        teamOwned
      );
    }
  }

  // The Production Branch request goes first. Its usual failures depend on the
  // branch name, and they leave the project unchanged.
  if (branchToSet !== undefined) {
    let response: Partial<Project> | null;
    try {
      response = await patchProductionBranch(client, project, branchToSet);
    } catch (error) {
      return printProductionBranchError(client, {
        project,
        branch: branchToSet,
        error,
        // Only settings that differ from the project have a request.
        hasOtherSettings: changeCount > 0,
      });
    }
    if (typeof response?.id === 'string') {
      project = response as Project;
    } else {
      // The response has no project. Read the project, so that the result
      // and the settings PATCH use data from the API.
      const changed = withProductionBranch(project, branchToSet);
      try {
        project = await fetchProject(client, project);
      } catch (error) {
        if (changeCount > 0) {
          // The settings PATCH needs a current project, so it is not sent.
          return printPartialFailure(client, {
            project: changed,
            branch: branchToSet,
            previousBranch,
            changes,
            failure: { ...describeFailedRequest(error), outcome: 'failed' },
          });
        }
        project = changed;
      }
    }
  }

  if (changeCount > 0) {
    // The Production Branch request already returned the current project.
    if (branchToSet === undefined) {
      try {
        project = await refreshProjectForNestedUpdate(
          client,
          project,
          changes.body
        );
      } catch (error) {
        exitWithNonInteractiveError(client, error, 1, { variant: 'update' });
        printError(error);
        return 1;
      }
    }
    const refreshedSandboxError = getSandboxValidationError(
      project,
      requestedSettings
    );
    if (refreshedSandboxError) {
      if (branchToSet !== undefined) {
        return printPartialFailure(client, {
          project,
          branch: branchToSet,
          previousBranch,
          changes,
          failure: {
            outcome: 'failed',
            cause: refreshedSandboxError,
            data: { cause: refreshedSandboxError },
          },
        });
      }
      return printUsageError(
        client,
        refreshedSandboxError,
        1,
        'invalid_arguments'
      );
    }
    changes = computeSettingsChanges(
      project,
      requestedSettings,
      providedAdvanced
    );
  }

  let updatedProject = project;
  if (changes.changedSettings.length > 0) {
    try {
      updatedProject = await patchProjectSettings(
        client,
        project,
        changes.body,
        // After the Production Branch request, the report must be exact.
        { sendOnce: branchToSet !== undefined }
      );
    } catch (error) {
      if (branchToSet !== undefined) {
        return printPartialFailure(client, {
          project,
          branch: branchToSet,
          previousBranch,
          changes,
          failure: describeFailedRequest(error),
          recovery: isAPIError(error)
            ? getErrorRecovery(error, client)
            : undefined,
        });
      }
      exitWithNonInteractiveError(client, error, 1, { variant: 'update' });
      printError(error);
      return 1;
    }
  }

  writeUpdateResult({
    changedSettings:
      branchToSet !== undefined
        ? [...changes.changedSettings, PRODUCTION_BRANCH_KEY]
        : changes.changedSettings,
    project: updatedProject,
    previousSettings: changes.previousSettings,
    requestedSettings,
    advancedRows: changes.advancedRows,
    productionBranch,
    asJson,
    warnings: [yesWarning],
    client,
  });
  return 0;
}
