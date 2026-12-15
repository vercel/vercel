import chalk from 'chalk';
import type Client from '../../util/client';
import { getTypedOptionName, parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { isAPIError } from '../../util/errors-ts';
import { createConnection } from '../../util/flags/connections';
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
import { FlagsConnectionsAddTelemetryClient } from '../../util/telemetry/commands/flags/connections';
import { connectionsAddSubcommand } from './command';
import {
  connectionsError,
  resolveConnectionsProject,
  resolveConsumerProject,
} from './connections-common';

export default function connectionsAdd(
  client: Client,
  argv: string[]
): Promise<number> {
  return runFlagsJsonMutation(client, () => runConnectionsAdd(client, argv));
}

async function runConnectionsAdd(
  client: Client,
  argv: string[]
): Promise<number> {
  const telemetryClient = new FlagsConnectionsAddTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(
    connectionsAddSubcommand.options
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
          'flags connections add accepts only one consumer project. Pass one project per command. See vercel flags connections add --help.',
        next: [{ command: 'flags connections add --help', when: 'see usage' }],
      },
      2
    );
  }

  const [consumerNameOrId] = args;
  const json = isFlagsJsonOutput(client);

  telemetryClient.trackCliArgumentConsumerProject(consumerNameOrId);
  telemetryClient.trackCliOptionProject(flags['--project']);
  telemetryClient.trackCliOptionSourceProject(flags['--source-project']);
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
      ? ['flags', 'connections', 'add', consumerNameOrId]
      : ['flags', 'connections', 'add'],
  });
  if (typeof link === 'number') {
    return link;
  }

  const consumer = await resolveConsumerProject(
    client,
    link,
    consumerNameOrId,
    'flags connections add <consumer-project>',
    sourceSelector
  );
  if (typeof consumer === 'number') {
    return consumer;
  }

  const source = link.project;
  const warnings = withWarnings({}, [sourceProject.warning]);

  let connection;
  try {
    output.spinner('Connecting project...');
    connection = await createConnection(client, source.id, consumer.id);
    output.stopSpinner();
  } catch (err) {
    output.stopSpinner();
    if (isAPIError(err) && err.code === 'flags_project_connection_exists') {
      if (
        writeFlagsJson(
          client,
          'connection',
          { sourceProjectId: source.id, consumerProjectId: consumer.id },
          'unchanged',
          warnings
        )
      ) {
        return 0;
      }
      output.log(
        `${chalk.bold(consumer.name)} already may read the flags of ${chalk.bold(source.name)}`
      );
      return 0;
    }
    printError(err, client);
    return 1;
  }

  if (writeFlagsJson(client, 'connection', connection, 'connected', warnings)) {
    return 0;
  }

  output.success(
    `${chalk.bold(consumer.name)} may now read the flags of ${chalk.bold(source.name)}`
  );
  output.print('\n');
  output.print(
    '  Read these flags in the consumer project with @flags-sdk/vercel:\n'
  );
  output.print(
    `  createVercelAdapter({ projectId: ${JSON.stringify(source.id)} })\n`
  );

  return 0;
}
