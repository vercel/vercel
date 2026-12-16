import chalk from 'chalk';
import output from '../../output-manager';
import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import getScope from '../../util/get-scope';
import { printError } from '../../util/error';
import { validateJsonOutput } from '../../util/output-format';
import { deleteResource as _deleteResource } from '../../util/integration-resource/delete-resource';
import {
  type DisconnectEffects,
  printDisconnectReceipt,
} from '../../util/integration-resource/disconnect-effects';
import {
  findResource,
  getResources,
} from '../../util/integration-resource/get-resources';
import {
  CancelledError,
  FailedError,
  type Resource,
} from '../../util/integration-resource/types';
import { IntegrationResourceRemoveTelemetryClient } from '../../util/telemetry/commands/integration-resource/remove';
import { removeSubcommand } from './command';
import {
  connectionsChanged,
  disconnectAllDigest,
  disconnectAllEffects,
  disconnectAllProjects,
  disconnectEffectsJson,
  handleDisconnectAllProjects,
  hasProjectsToDisconnect,
  mayProceed,
  previewDisconnectAllProjects,
  refuseUnlistedProjects,
} from './disconnect';
import { canPromptForApproval, requireApproval } from '../../util/approval';
import type { ApprovalFlags } from '../../util/approval/types';
import { remoteText } from '../../util/output/remote-text';
import { withWarnings } from '../../util/renamed-option';
import {
  argvSelectingResourceId,
  resourceApprovalTarget,
} from '../../util/integration-resource/approval';
import {
  buildCommandWithGlobalFlags,
  outputAgentError,
} from '../../util/agent-output';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { packageName } from '../../util/pkg-name';

const suggestRemoveOpts: {
  prependGlobalFlags: true;
  excludeFlags: string[];
} = {
  prependGlobalFlags: true,
  excludeFlags: ['--yes', '-y'],
};

export async function remove(client: Client, argv: string[]) {
  const telemetry = new IntegrationResourceRemoveTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArguments = null;
  const flagsSpecification = getFlagsSpecification(removeSubcommand.options);

  try {
    parsedArguments = parseArguments(argv, flagsSpecification);
  } catch (error) {
    printError(error);
    return 2;
  }

  const formatResult = validateJsonOutput(parsedArguments.flags);
  if (!formatResult.valid) {
    output.error(formatResult.error);
    return 2;
  }
  const asJson = formatResult.jsonOutput;

  const flags: ApprovalFlags = parsedArguments.flags;

  telemetry.trackCliOptionFormat(parsedArguments.flags['--format']);

  // A `--json` run never prompts. Agents get `confirmation_required` below.
  if (
    asJson &&
    !flags['--yes'] &&
    !flags['--confirm-name'] &&
    !client.isAgent
  ) {
    output.error('--json requires --confirm-name to skip confirmation prompts');
    return 2;
  }

  // A run that stops for approval reaches the lookups below too, so finding a
  // repository link in an untrusted checkout must not start a `git` process
  // from it (on Windows, a checkout's git.exe).
  client.filesystemOnlyRepoDiscovery = true;
  const { team } = await getScope(client, { allowOwnerLookupFallback: true });
  if (!team) {
    output.error('Team not found.');
    return 1;
  }
  client.config.currentTeam = team.id;

  const isMissingResource = parsedArguments.args.length < 1;
  if (isMissingResource) {
    const message = 'You must specify a resource. See `--help` for details.';
    outputAgentError(
      client,
      {
        status: 'error',
        reason: AGENT_REASON.MISSING_ARGUMENTS,
        message,
        hint: `Put global options first, then \`integration resource delete <resource>\`. Use \`--disconnect-all\` to detach projects before delete.`,
        next: [
          {
            command: buildCommandWithGlobalFlags(
              client.argv,
              'integration resource delete <resource>',
              packageName,
              suggestRemoveOpts
            ),
            when: 'Replace <resource> with the store name (angle brackets are not part of the command)',
          },
        ],
      },
      2
    );
    output.error(message);
    return 2;
  }

  const hasTooManyArguments = parsedArguments.args.length > 1;
  if (hasTooManyArguments) {
    const message = 'Cannot specify more than one resource at a time.';
    outputAgentError(
      client,
      {
        status: 'error',
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message,
        hint: `One resource per invocation: \`${packageName} [global options] integration resource delete <resource> [--disconnect-all]\`.`,
        next: [
          {
            command: buildCommandWithGlobalFlags(
              client.argv,
              'integration resource delete <resource> --disconnect-all',
              packageName,
              suggestRemoveOpts
            ),
            when: 'Single resource name in place of <resource>',
          },
        ],
      },
      2
    );
    output.error(message);
    return 2;
  }

  const disconnectAll = !!parsedArguments.flags['--disconnect-all'];
  const resourceReference = parsedArguments.args[0];

  telemetry.trackCliArgumentResource(resourceReference);
  telemetry.trackCliFlagDisconnectAll(disconnectAll);
  telemetry.trackCliOptionConfirmName(parsedArguments.flags['--confirm-name']);
  telemetry.trackCliOptionEffectsDigest(
    parsedArguments.flags['--effects-digest']
  );
  telemetry.trackCliFlagYes(flags['--yes']);

  output.spinner('Retrieving resource…', 500);
  const resources = await getResources(client);
  const targetedResource = findResource(resources, resourceReference);
  output.stopSpinner();

  if (!targetedResource) {
    output.error(`No resource ${chalk.bold(resourceReference)} found.`);
    return 1;
  }

  const hasProjects =
    !!targetedResource.projectsMetadata &&
    targetedResource.projectsMetadata.length > 0;
  if (!disconnectAll && hasProjects) {
    output.error(
      `Cannot delete resource ${chalk.bold(targetedResource.name)} while it has connected projects. Please disconnect any projects using this resource first or use the \`--disconnect-all\` option.`
    );
    return 1;
  }

  // People keep the two questions they got before: disconnect every project,
  // then delete. Agents and `--confirm-name` approve both at once below.
  if (disconnectAll && !client.isAgent && !flags['--confirm-name']) {
    let disconnectEffects: DisconnectEffects | undefined;
    try {
      disconnectEffects = await handleDisconnectAllProjects(
        client,
        targetedResource,
        !!flags['--yes'],
        asJson,
        'delete'
      );
    } catch (error) {
      if (error instanceof CancelledError) {
        output.log(error.message);
        return 0;
      }
      if (error instanceof FailedError) {
        output.error(error.message);
        return 1;
      }
      throw error;
    }
    let wroteJsonResult = false;
    try {
      // The projects are disconnected by now, so the delete question is the
      // one people got before, and a "no" says only "Canceled". `--yes` gets
      // its deprecation warning from the approval.
      let warnings: Parameters<typeof withWarnings>[1] = [];
      if (flags['--yes']) {
        const approval = await approveDelete(client, targetedResource, {
          team: team.slug,
          flags,
          stopStatus: false,
        });
        if (!approval.approved) {
          return approval.exitCode;
        }
        warnings = approval.warnings;
      } else if (!client.stdin.isTTY) {
        // As before: without a terminal, nobody can answer the question.
        output.error(
          'Confirmation required. Use `--yes` to skip the confirmation prompt.'
        );
        return 1;
      } else if (!(await confirmDeleteResource(client, targetedResource))) {
        output.log('Canceled');
        return 0;
      }
      const exitCode = await handleDeleteResource(client, targetedResource, {
        asJson,
        disconnectEffects,
        warnings,
      });
      wroteJsonResult = asJson && exitCode === 0;
      return exitCode;
    } finally {
      if (disconnectEffects && !wroteJsonResult) {
        printDisconnectReceipt(disconnectEffects, {
          projectsLabel: 'Disconnected',
        });
      }
    }
  }

  // One approval covers the disconnect and the delete, before either starts.
  const disconnects =
    disconnectAll && hasProjectsToDisconnect(targetedResource);
  if (disconnects) {
    const unlisted = refuseUnlistedProjects(client, targetedResource, flags);
    if (unlisted !== undefined) {
      return unlisted;
    }
  }
  const previewEffects =
    disconnects && mayProceed(client, flags, targetedResource)
      ? await previewDisconnectAllProjects(
          client,
          targetedResource,
          asJson,
          'delete'
        )
      : undefined;
  const approval = await approveDelete(client, targetedResource, {
    team: team.slug,
    flags,
    // An `error` document in non-interactive mode only when it was going to
    // disconnect projects first, as before.
    stopStatus: disconnects ? 'error' : false,
    disconnects: disconnects
      ? {
          digest: disconnectAllDigest(targetedResource),
          effects: disconnectAllEffects(targetedResource, previewEffects),
        }
      : undefined,
    argv: argvSelectingResourceId(
      client.argv,
      removeSubcommand,
      resourceReference,
      targetedResource
    ),
  });
  if (!approval.approved) {
    return approval.exitCode;
  }
  // The store is deleted right after, so connections made while an agent's
  // prompt was open must not be disconnected unseen. People keep today's
  // behavior: their answer goes ahead.
  if (
    disconnects &&
    client.isAgent &&
    approval.prompted &&
    (await connectionsChanged(client, targetedResource))
  ) {
    return 1;
  }

  let disconnectEffects: DisconnectEffects | undefined;
  if (disconnects) {
    try {
      await disconnectAllProjects(client, targetedResource, asJson);
    } catch (error) {
      if (error instanceof FailedError) {
        output.error(error.message);
        return 1;
      }
      throw error;
    }
    disconnectEffects = previewEffects;
  }

  // The disconnect is done at this point. The reader gets its receipt also
  // when the delete step fails, is canceled, or throws. A JSON result has the
  // same facts, so only a run that wrote none prints the receipt.
  let wroteJsonResult = false;
  try {
    const exitCode = await handleDeleteResource(client, targetedResource, {
      asJson,
      disconnectEffects,
      warnings: approval.warnings,
    });
    wroteJsonResult = asJson && exitCode === 0;
    return exitCode;
  } finally {
    if (disconnectEffects && !wroteJsonResult) {
      printDisconnectReceipt(disconnectEffects, {
        projectsLabel: 'Disconnected',
      });
    }
  }
}

/**
 * The approval to delete the resource. People are asked the y/N question they
 * got before; agents type the name, as for any severe work.
 */
async function approveDelete(
  client: Client,
  resource: Resource,
  options: {
    team: string;
    flags: ApprovalFlags;
    stopStatus: 'error' | false;
    disconnects?: { digest: string; effects: string[] };
    argv?: string[];
  }
) {
  const { flags, disconnects } = options;
  const product = resource.product?.name;
  // People saw this line above the question before.
  if (
    !client.isAgent &&
    !flags['--yes'] &&
    !flags['--confirm-name'] &&
    canPromptForApproval(client)
  ) {
    output.log(`${chalk.bold(resource.name)} will be deleted permanently.`);
  }
  return requireApproval(
    client,
    removeSubcommand.consequence,
    {
      kind: 'delete',
      noun: 'resource',
      ...resourceApprovalTarget(resource),
      team: options.team,
      // Only the bulk disconnect needs one: a plain delete acts on the
      // resource the approval names.
      ...(disconnects && { digest: disconnects.digest }),
      effects: [
        ...(disconnects ? disconnects.effects : []),
        `Deletes resource ${remoteText(resource.name)}${
          product ? ` (${remoteText(product)})` : ''
        } and all its data.`,
      ],
    },
    flags,
    {
      // What people and scripts got before: exit 1 without a confirmation,
      // and exit 0 when they answer no, after the same question as before.
      legacy: {
        stopExitCode: 1,
        stopStatus: options.stopStatus,
        declineExitCode: 0,
        question: chalk.red('Are you sure?'),
      },
      // Severe work continues with the resource's stable ID.
      ...(options.argv && { argv: options.argv }),
    }
  );
}

async function handleDeleteResource(
  client: Client,
  resource: Resource,
  options: {
    asJson: boolean;
    disconnectEffects?: DisconnectEffects;
    warnings: Parameters<typeof withWarnings>[1];
  }
): Promise<number> {
  try {
    output.spinner('Deleting resource…', 500);
    await _deleteResource(client, resource);
  } catch (error) {
    output.error(
      `A problem occurred when attempting to delete ${chalk.bold(resource.name)}: ${(error as Error).message}`
    );
    return 1;
  }

  if (options.asJson) {
    output.stopSpinner();
    client.stdout.write(
      `${JSON.stringify(withWarnings({ resource: resource.name, removed: true, ...disconnectEffectsJson(options.disconnectEffects) }, options.warnings), null, 2)}\n`
    );
    return 0;
  }

  output.success(`${chalk.bold(resource.name)} successfully deleted.`);
  return 0;
}

async function confirmDeleteResource(
  client: Client,
  resource: Resource
): Promise<boolean> {
  output.log(`${chalk.bold(resource.name)} will be deleted permanently.`);
  return client.input.confirm(`${chalk.red('Are you sure?')}`, false);
}
