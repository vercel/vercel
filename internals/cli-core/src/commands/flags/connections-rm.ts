import chalk from 'chalk';
import type Client from '../../util/client';
import { getTypedOptionName, parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { deleteConnection } from '../../util/flags/connections';
import {
  isFlagsJsonOutput,
  runFlagsJsonMutation,
  writeFlagsJson,
} from '../../util/flags/output';
import {
  getRenamedOption,
  reportRenamedOptionError,
  withWarnings,
} from '../../util/renamed-option';
import output from '../../output-manager';
import { FlagsConnectionsRmTelemetryClient } from '../../util/telemetry/commands/flags/connections';
import { requireApproval } from '../../util/approval';
import { connectionsRemoveSubcommand } from './command';
import {
  connectionsError,
  resolveConnectionsProject,
  resolveConsumerProject,
} from './connections-common';

export default function connectionsRm(
  client: Client,
  argv: string[]
): Promise<number> {
  return runFlagsJsonMutation(client, () => runConnectionsRm(client, argv));
}

async function runConnectionsRm(
  client: Client,
  argv: string[]
): Promise<number> {
  const telemetryClient = new FlagsConnectionsRmTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(
    connectionsRemoveSubcommand.options
  );
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (err) {
    printError(err, client);
    return 2;
  }

  const { args, flags } = parsedArgs;
  if (args.length > 1) {
    return connectionsError(
      client,
      {
        reason: AGENT_REASON.INVALID_ARGUMENTS,
        message:
          'flags connections remove accepts only one consumer project. Pass one project per command. See vercel flags connections remove --help.',
        next: [
          { command: 'flags connections remove --help', when: 'see usage' },
        ],
      },
      2
    );
  }

  const [consumerNameOrId] = args;
  const json = isFlagsJsonOutput(client);

  telemetryClient.trackCliArgumentConsumerProject(consumerNameOrId);
  telemetryClient.trackCliOptionProject(flags['--project']);
  telemetryClient.trackCliOptionSourceProject(flags['--source-project']);
  telemetryClient.trackCliOptionConfirmName(flags['--confirm-name']);
  telemetryClient.trackCliFlagYes(flags['--yes']);
  telemetryClient.trackCliFlagJson(flags['--json'] as boolean | undefined);

  const sourceProject = getRenamedOption(
    flags,
    '--source-project',
    '--project',
    {
      json,
      typedName: getTypedOptionName(argv, flagsSpecification, '--project'),
    }
  );
  if ('error' in sourceProject) {
    return reportRenamedOptionError(client, sourceProject.error, { json });
  }

  const sourceSelector = {
    value: sourceProject.value,
    optionName: '--source-project' as const,
  };

  const link = await resolveConnectionsProject(client, sourceProject.value, {
    projectOptionName: '--source-project',
    commandName: consumerNameOrId
      ? ['flags', 'connections', 'remove', consumerNameOrId]
      : ['flags', 'connections', 'remove'],
  });
  if (typeof link === 'number') {
    return link;
  }

  const consumer = await resolveConsumerProject(
    client,
    link,
    consumerNameOrId,
    'flags connections remove <consumer-project>',
    sourceSelector
  );
  if (typeof consumer === 'number') {
    return consumer;
  }

  const source = link.project;

  // The consumer can be given by ID, so the approval names the project it
  // resolved to.
  const approval = await requireApproval(
    client,
    connectionsRemoveSubcommand.consequence,
    {
      kind: 'change',
      action: 'remove the flags connection',
      noun: 'project',
      target: consumer.name,
      team: link.org.slug,
      effects: [
        `Stops ${consumer.name} from reading the flags of ${source.name}. Its deployments lose access right away.`,
      ],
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

  try {
    output.spinner('Removing connection...');
    await deleteConnection(client, source.id, consumer.id);
    output.stopSpinner();

    if (
      writeFlagsJson(
        client,
        'connection',
        { sourceProjectId: source.id, consumerProjectId: consumer.id },
        'removed',
        withWarnings({}, [sourceProject.warning, ...approval.warnings])
      )
    ) {
      return 0;
    }
    output.success(
      `${chalk.bold(consumer.name)} may no longer read the flags of ${chalk.bold(source.name)}`
    );
  } catch (err) {
    output.stopSpinner();
    printError(err, client);
    return 1;
  }

  return 0;
}
