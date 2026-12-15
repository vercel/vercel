import type Client from '../../util/client';
import { takeCommand } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import getSubcommand from '../../util/get-subcommand';
import { getCommandNamePlain } from '../../util/pkg-name';
import { DrivesTelemetryClient } from '../../util/telemetry/commands/drives';
import { getCommandAliases } from '..';
import type { CommandOption } from '../help';
import { printUnknownCommand } from '../print-command-help';
import { snapshotsSubcommand } from './command';
import { failure, helpStep } from './shared';
import listSnapshots from './snapshot-list';
import forkSnapshot from './snapshot-fork';
import deleteSnapshot from './snapshot-delete';

const routes = {
  list: listSnapshots,
  fork: forkSnapshot,
  delete: deleteSnapshot,
};
const routingFlags = getFlagsSpecification(
  snapshotsSubcommand.subcommands.flatMap<CommandOption>(command => [
    ...command.options,
  ])
);
const commandAliases = Object.fromEntries(
  snapshotsSubcommand.subcommands.map(command => [
    command.name,
    getCommandAliases(command),
  ])
);

export default async function snapshots(client: Client, argv: string[]) {
  const selected = takeCommand(argv, routingFlags);
  const { subcommand, subcommandOriginal } = getSubcommand(
    selected.command ? [selected.command] : [],
    commandAliases
  );
  if (typeof subcommand !== 'string' || !(subcommand in routes)) {
    const command = selected.command ?? '';
    if (client.jsonMode) {
      return failure(
        client,
        'unknown_command',
        `Unknown command ${command} for ${getCommandNamePlain('drives snapshots')}.`,
        2,
        undefined,
        [helpStep('See all commands', ['drives', 'snapshots'])]
      );
    }
    printUnknownCommand(client, command, ['drives', 'snapshots']);
    return 2;
  }
  new DrivesTelemetryClient({
    opts: { store: client.telemetryEventStore },
  }).trackSubcommand(`snapshots:${subcommand}`, subcommandOriginal);
  return routes[subcommand as keyof typeof routes](client, selected.args);
}
