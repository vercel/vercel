import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { validateJsonOutput } from '../../util/output-format';
import { isAPIError, type APIError } from '../../util/errors-ts';
import { remoteText } from '../../util/output/remote-text';
import { getCommandNamePlain } from '../../util/pkg-name';
import { buildCiCommand, ciDisplayText } from '../../util/ci/output';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import output from '../../output-manager';
import {
  getCiRepositorySettings,
  updateCiRepositorySettings,
  type CiRepositorySettings,
} from '../../util/ci/api';
import { CiEnableTelemetryClient } from '../../util/telemetry/commands/ci/enable';
import { CiDisableTelemetryClient } from '../../util/telemetry/commands/ci/disable';
import { disableSubcommand, enableSubcommand } from './command';
import { resolveCiContext } from './context';
import { failCi, invalidCiArguments } from './errors';

export default async function updateSettings(
  client: Client,
  argv: string[],
  action: 'enable' | 'disable'
): Promise<number> {
  const enabled = action === 'enable';
  const command = enabled ? enableSubcommand : disableSubcommand;
  const Telemetry = enabled
    ? CiEnableTelemetryClient
    : CiDisableTelemetryClient;
  const telemetry = new Telemetry({
    opts: { store: client.telemetryEventStore },
  });

  let parsedArgs;
  try {
    parsedArgs = parseArguments(argv, getFlagsSpecification(command.options));
  } catch (error) {
    printError(error, client);
    return 2;
  }
  const { args, flags } = parsedArgs;

  telemetry.trackCliOptionFormat(flags['--format']);
  telemetry.trackCliFlagJson(flags['--json']);
  telemetry.trackCliOptionRemote(flags['--remote']);

  if (args.length > 0) {
    return invalidCiArguments(
      client,
      `\`${getCommandNamePlain(`ci ${action}`)}\` doesn't take arguments. Run it inside the repository to ${action}.`
    );
  }

  const formatResult = validateJsonOutput(flags);
  if (!formatResult.valid) {
    return invalidCiArguments(client, formatResult.error);
  }
  const asJson = formatResult.jsonOutput || client.nonInteractive;

  const context = await resolveCiContext(client, {
    remote: flags['--remote'],
    nonInteractive: asJson,
    action: `${action} Vercel CI`,
  });
  if (typeof context === 'number') {
    return context;
  }
  const { git, repo, accountId } = context;
  const repoName = ciDisplayText(git.repository);

  if (!asJson) {
    output.spinner(enabled ? 'Enabling Vercel CI…' : 'Disabling Vercel CI…');
  }

  let settings: CiRepositorySettings;
  let outcome: 'enabled' | 'disabled' | 'unchanged';
  try {
    const current = await getCiRepositorySettings(client, repo, accountId);
    if (current.ciEnabled === enabled) {
      settings = current;
      outcome = 'unchanged';
    } else {
      settings = await updateCiRepositorySettings(
        client,
        repo,
        { ciEnabled: enabled },
        accountId
      );
      outcome = enabled ? 'enabled' : 'disabled';
    }
  } catch (err) {
    output.stopSpinner();
    return handleSettingsError(
      client,
      repoName,
      action,
      context.remoteName,
      err
    );
  }
  output.stopSpinner();

  const listCommand = buildCiCommand(client.argv, ['ci', 'list']);
  // Other CI commands currently resolve origin, so don't suggest a command
  // that would inspect a different repository than the one just enabled.
  const next =
    enabled && context.remoteName === 'origin'
      ? [
          {
            command: listCommand,
            when: 'List Vercel CI runs after you push a commit',
          },
        ]
      : [];
  const state = enabled ? 'enabled' : 'disabled';
  const verb = enabled ? 'Enabled' : 'Disabled';
  const message =
    outcome === 'unchanged'
      ? `Vercel CI is already ${state} for ${repoName}.`
      : `${verb} Vercel CI for ${repoName}.`;

  if (asJson) {
    const payload = {
      repository: settings,
      outcome,
      next,
    };
    const agentPayload = client.nonInteractive
      ? { status: AGENT_STATUS.OK, ...payload, message }
      : payload;
    client.stdout.write(`${JSON.stringify(agentPayload, null, 2)}\n`);
    return 0;
  }

  if (outcome !== 'unchanged') {
    printAlignedLabel(verb, 'Vercel CI', { gutter: '✓' });
    printAlignedLabel('Repository', repoName);
  } else {
    output.print(`  ${message}\n`);
  }
  if (next.length > 0) {
    output.print(`\n  ${next[0].when}:\n  ${listCommand}\n`);
  }
  return 0;
}

function handleSettingsError(
  client: Client,
  repoName: string,
  action: 'enable' | 'disable',
  remoteName: string,
  err: unknown
): number {
  if (!isAPIError(err)) {
    throw err;
  }
  switch (err.status) {
    case 400:
      return handleConfigurationError(
        client,
        repoName,
        action,
        remoteName,
        err
      );
    case 403:
      return failCi(client, {
        reason: AGENT_REASON.PERMISSION_DENIED,
        message: `Can't ${action} Vercel CI for ${repoName}. You don't have permission to change Vercel CI settings for this team.`,
      });
    case 404:
      return failCi(client, {
        reason: AGENT_REASON.NOT_FOUND,
        message: `Couldn't find ${repoName} connected to a project on this team. Connect the repository to a project, or pass the team that owns it with --scope.`,
        next: [
          {
            command: buildCiCommand(client.argv, ['git', 'connect']),
            when: 'Connect the linked project to this repository',
          },
        ],
      });
    case 409:
      return failCi(client, {
        reason: AGENT_REASON.CONFLICT,
        message:
          err.code === 'repository_linked_to_multiple_teams'
            ? `Can't ${action} Vercel CI for ${repoName}. It's connected to projects on more than one team; Vercel CI needs it connected to one team only.`
            : `Can't ${action} Vercel CI for ${repoName}. More than one connected repository matches it on this team.`,
      });
    case 429:
      return failCi(client, {
        reason: AGENT_REASON.RATE_LIMITED,
        message: `Failed to ${action} Vercel CI for ${repoName}. Too many requests. Wait a moment, then try again.`,
      });
    default:
      return failCi(client, {
        reason: AGENT_REASON.API_ERROR,
        message: `Failed to ${action} Vercel CI for ${repoName}.${
          err.status >= 500 && err.status < 600
            ? ` ${action === 'enable' ? 'Enabling' : 'Disabling'} is safe to repeat, so run the command again.`
            : ''
        }`,
        data: { httpStatus: err.status },
      });
  }
}

function handleConfigurationError(
  client: Client,
  repoName: string,
  action: 'enable' | 'disable',
  remoteName: string,
  err: APIError
): number {
  // A 400 can mean a missing app, a missing login connection, or insufficient
  // repository access. Never infer an installation problem from status alone.
  let hint: string;
  let userActionRequired = false;
  if (err.code === 'repo_no_access') {
    hint =
      'Ask a repository admin to grant your GitHub user write or admin access.';
    userActionRequired = true;
  } else if (err.action === 'Install GitHub App') {
    hint =
      'Install or configure the Vercel GitHub App with access to this repository.';
    userActionRequired = true;
  } else if (err.action === 'Open GitHub App Settings') {
    hint =
      'Configure the Vercel GitHub App to allow access to this repository.';
    userActionRequired = true;
  } else if (err.action === 'Add a Login Connection') {
    hint = 'Connect your GitHub account to your Vercel account.';
    userActionRequired = true;
  } else if (err.code === 'repo_not_found') {
    hint = 'Check the repository name and your GitHub access to it.';
  } else {
    hint =
      'Review the API detail and resolve the repository configuration before trying again.';
  }

  const link = configurationRecoveryLink(err.link);
  const retryCommand = buildCiCommand(client.argv, [
    'ci',
    action,
    '--remote',
    remoteName,
  ]);
  return failCi(client, {
    reason: AGENT_REASON.API_ERROR,
    message: `Can't ${action} Vercel CI for ${repoName}.`,
    hint,
    retryable: false,
    ...(userActionRequired && { userActionRequired }),
    ...(link && { verification_uri: link }),
    data: {
      httpStatus: err.status,
      ...(typeof err.code === 'string' && { code: remoteText(err.code) }),
      ...(typeof err.serverMessage === 'string' &&
        err.serverMessage && {
          remoteMessage: remoteText(err.serverMessage),
        }),
      ...(typeof err.action === 'string' && { action: remoteText(err.action) }),
    },
    next: [
      {
        command: retryCommand,
        when: 'After resolving the repository configuration, run',
      },
    ],
  });
}

/** Only expose credential-free GitHub or Vercel recovery URLs, never commands. */
function configurationRecoveryLink(value: unknown): string | undefined {
  if (typeof value !== 'string' || remoteText(value) !== value) return;
  try {
    const url = new URL(value);
    if (
      url.protocol === 'https:' &&
      ['github.com', 'vercel.com'].includes(url.hostname) &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.search
    ) {
      return url.href;
    }
  } catch {
    // Malformed API links aren't useful recovery destinations.
  }
}
