import { runFlagsJsonMutation, writeFlagsJson } from '../../util/flags/output';
import chalk from 'chalk';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { getCommandName, getCommandNamePlain } from '../../util/pkg-name';
import {
  buildCommandWithGlobalFlags,
  outputAgentError,
  quoteSafeSuggestionPath,
} from '../../util/agent-output';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import { countFlagEvaluations } from '../../util/flags/flag-evaluations';
import { getGlobalFlagsFromArgs } from '../../util/arg-common';
import { deleteSdkKey } from '../../util/flags/sdk-keys';
import output from '../../output-manager';
import { FlagsSdkKeysRmTelemetryClient } from '../../util/telemetry/commands/flags/sdk-keys';
import { requireApproval } from '../../util/approval';
import { withWarnings } from '../../util/renamed-option';
import { sdkKeysRemoveSubcommand } from './command';
import {
  resolveSdkKeyHash,
  sdkKeyNotFoundMessage,
  SDK_KEY_EVALUATION_WINDOW_DAYS,
} from './sdk-keys-common';
import { getLinkedFlagsProject, getProjectNameFromFlags } from './project';

export default async function sdkKeysRm(
  client: Client,
  argv: string[]
): Promise<number> {
  return runFlagsJsonMutation(client, () => runSdkKeysRm(client, argv));
}

async function runSdkKeysRm(client: Client, argv: string[]): Promise<number> {
  const telemetryClient = new FlagsSdkKeysRmTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(
    sdkKeysRemoveSubcommand.options
  );
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (err) {
    printError(err);
    return 2;
  }

  const { args, flags } = parsedArgs;
  telemetryClient.trackCliFlagJson(flags['--json']);
  let [hashKey] = args;
  const projectName = getProjectNameFromFlags(flags);

  telemetryClient.trackCliArgumentKey(hashKey);
  telemetryClient.trackCliOptionProject(projectName);
  telemetryClient.trackCliOptionConfirmName(flags['--confirm-name']);
  telemetryClient.trackCliFlagYes(flags['--yes']);
  // An approval passed as an option skips the preview.
  const approvedByOption =
    Boolean(flags['--yes']) || flags['--confirm-name'] !== undefined;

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
          message:
            'Your codebase is not linked to a project. A user must run `vercel link` in a terminal to continue (this will prompt for login if needed).',
          next: [
            {
              command: buildCommandWithGlobalFlags(client.argv, 'link'),
              when: 'run in a terminal to log in if needed and link this codebase to a Vercel project, then retry this command',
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

  const { project, org } = link;

  try {
    const resolved = await resolveSdkKeyHash(client, project.id, hashKey, {
      subcommand: 'revoke',
      action: 'delete',
    });
    if ('exitCode' in resolved) {
      return resolved.exitCode;
    }
    hashKey = resolved.hashKey;
    if (!resolved.keys.some(key => key.hashKey === hashKey)) {
      output.error(sdkKeyNotFoundMessage(hashKey));
      return 1;
    }

    // `/metrics/v1` requires a team, so personal accounts skip the check.
    let evaluations: number | null | undefined;
    if (org.type === 'team') {
      output.spinner('Checking recent evaluations...');
      const endTime = new Date();
      const startTime = new Date(
        endTime.getTime() - SDK_KEY_EVALUATION_WINDOW_DAYS * 24 * 60 * 60 * 1000
      );
      evaluations = await countFlagEvaluations(client, {
        ownerId: org.id,
        projectId: project.id,
        sdkKeyId: hashKey,
        startTime,
        endTime,
      });
      output.stopSpinner();
    }

    // Flag values such as --cwd come from the user's argv. Quote them for the
    // platform's shell, and leave them out when no safe quoting exists.
    const quotedGlobalFlags = getGlobalFlagsFromArgs(client.argv.slice(2), {
      preserveProject: true,
    }).map(arg => quoteSafeSuggestionPath(arg));
    const inspectCommand = [
      'flags',
      'sdk-keys',
      'inspect',
      hashKey,
      '--since',
      '30d',
      ...(quotedGlobalFlags.every(arg => arg !== undefined)
        ? quotedGlobalFlags
        : []),
    ].join(' ');
    const shortHash = `${hashKey.slice(0, 12)}...`;
    const window = `the last ${SDK_KEY_EVALUATION_WINDOW_DAYS} days`;
    // What the recent evaluations say, styled for the terminal or plain for
    // the approval preview and its JSON.
    const describeEvaluations = (name: string, command: string) => {
      if (evaluations === undefined) {
        return undefined;
      }
      if (evaluations === null) {
        return `Could not check recent evaluations for SDK key ${name}. Run ${command} to verify it is no longer used.`;
      }
      if (evaluations > 0) {
        return `SDK key ${name} was used for ${evaluations.toLocaleString()} ${evaluations === 1 ? 'evaluation' : 'evaluations'} in ${window}. Revoking it breaks the clients that use it.`;
      }
      return `No evaluations reported for SDK key ${name} in ${window}. SDKs older than @vercel/flags-core 1.6.0 do not report evaluations.`;
    };

    // The approval preview lists the evaluations. Without a preview, print
    // them here.
    if (approvedByOption && evaluations !== undefined) {
      const line = describeEvaluations(
        chalk.bold(shortHash),
        getCommandName(inspectCommand)
      );
      if (line && evaluations !== null && evaluations > 0) {
        output.warning(line);
      } else if (line) {
        output.log(line);
      }
    }

    const approval = await requireApproval(
      client,
      sdkKeysRemoveSubcommand.consequence,
      {
        kind: 'revoke',
        noun: 'SDK Key',
        target: hashKey,
        identifier: 'hash',
        effects: [
          `Revokes SDK Key ${hashKey.slice(0, 12)}... of project ${org.slug}/${project.name}. Apps that use it can no longer load flags with it.`,
          describeEvaluations(
            shortHash,
            `\`${getCommandNamePlain(inspectCommand)}\``
          ),
          'This cannot be undone.',
        ].filter((effect): effect is string => effect !== undefined),
      },
      flags,
      {
        // What people and scripts got before: an `error` document with exit 1
        // in non-interactive mode, a piped answer, and exit 0 when it's no.
        legacy: {
          stopExitCode: 1,
          stopStatus: 'error',
          declineExitCode: 0,
          pipedAnswer: true,
        },
      }
    );
    if (!approval.approved) {
      return approval.exitCode;
    }

    output.spinner('Revoking SDK key...');
    await deleteSdkKey(client, project.id, hashKey);
    output.stopSpinner();

    if (
      writeFlagsJson(
        client,
        'sdkKey',
        { hashKey },
        'revoked',
        withWarnings(
          {
            // `null`: not checked (personal accounts). `total: null`: the
            // check failed, which is not the same as zero.
            evaluations:
              evaluations === undefined
                ? null
                : {
                    total: evaluations,
                    windowDays: SDK_KEY_EVALUATION_WINDOW_DAYS,
                  },
          },
          approval.warnings
        )
      )
    )
      return 0;
    output.success(
      `SDK key ${chalk.bold(hashKey.slice(0, 12) + '...')} has been revoked`
    );
  } catch (err) {
    output.stopSpinner();
    printError(err);
    return 1;
  }

  return 0;
}
