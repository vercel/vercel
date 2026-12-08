import type Client from '../../util/client';
import { takeCommand } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import getSubcommand from '../../util/get-subcommand';
import { getCommandAliases } from '..';
import { printUnknownCommand } from '../print-command-help';
import { QueuesTelemetryClient } from '../../util/telemetry/commands/queues';
import { listSubcommand, queuesCommand } from './command';
import list, { failure } from './list';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { getCommandNamePlain } from '../../util/pkg-name';
import { wantsMachineReadableOutput } from '../../util/output-format';

const COMMAND_CONFIG = {
  list: getCommandAliases(listSubcommand),
};

const routingFlags = getFlagsSpecification(
  queuesCommand.subcommands.flatMap(command => [...command.options])
);

export default async function queues(client: Client): Promise<number> {
  const group = takeCommand(client.argv.slice(2), routingFlags);
  const selected = takeCommand(group.args, routingFlags);
  const { subcommand, subcommandOriginal } = getSubcommand(
    selected.command ? [selected.command] : [],
    COMMAND_CONFIG
  );

  if (!subcommand && selected.command && !selected.command.startsWith('-')) {
    if (wantsMachineReadableOutput('queues', client.argv)) {
      return failure(
        client,
        AGENT_REASON.INVALID_ARGUMENTS,
        `Unknown command ${selected.command} for ${getCommandNamePlain('queues')}.`,
        { command: 'queues --help', when: 'See all commands' },
        2
      );
    }
    printUnknownCommand(client, selected.command, ['queues']);
    return 2;
  }

  new QueuesTelemetryClient({
    opts: { store: client.telemetryEventStore },
  }).trackCliSubcommandList(subcommandOriginal || 'list');
  return list(client, subcommand ? selected.args : group.args);
}
