import type Client from '../../util/client';
import {
  isArgumentError,
  parseArguments,
  takeCommand,
} from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import getSubcommand from '../../util/get-subcommand';
import { getCommandAliases } from '..';
import { startJsonOutput } from '../../util/json-output';
import { wantsMachineReadableOutput } from '../../util/output-format';
import { DrivesTelemetryClient } from '../../util/telemetry/commands/drives';
import { warnDeprecatedSubcommand } from '../../util/warn-deprecated-subcommand';
import { printUnknownCommand, tokensAfterCommand } from '../print-command-help';
import { resolveHelpTarget, type Command, type CommandOption } from '../help';
import { drivesCommand, filesSubcommand, snapshotSubcommand } from './command';
import list from './list';
import getOrCreate from './get-or-create';
import fork from './fork';
import deleteDrives from './delete';
import snapshot, { snapshotCreateInputError } from './snapshot';
import snapshots from './snapshots';
import filesList from './files-list';
import filesInspect from './files-inspect';
import filesDownload from './files-download';
import filesUpload from './files-upload';
import filesDelete from './files-delete';
import filesRename from './files-rename';
import filesFlush from './files-flush';
import exportDrive from './export';
import importDrive from './import';
import mount from './mount';
import { getCommandNamePlain } from '../../util/pkg-name';
import { failure, helpStep, reportError, usageError } from './shared';

type Run = (client: Client, argv: string[]) => Promise<number>;

const filesRoutes: Record<string, Run> = {
  list: filesList,
  inspect: filesInspect,
  download: filesDownload,
  upload: filesUpload,
  delete: filesDelete,
  rename: filesRename,
  flush: filesFlush,
};

const routes: Record<string, Run> = {
  list,
  'get-or-create': getOrCreate,
  fork,
  delete: deleteDrives,
  snapshot,
  snapshots,
  export: exportDrive,
  import: importDrive,
  mount,
  files: (client, argv) =>
    route(client, argv, filesSubcommand, filesRoutes, ['drives', 'files']),
};

function leafCommands(command: Command): Command[] {
  return command.subcommands?.length
    ? command.subcommands.flatMap(leafCommands)
    : [command];
}

const routingFlags = getFlagsSpecification(
  leafCommands(drivesCommand).flatMap<CommandOption>(command => [
    ...command.options,
  ])
);

function takeDrivesCommand(argv: string[]) {
  const group = takeCommand(argv.slice(2), routingFlags);
  return takeCommand(group.args, routingFlags);
}

export function preflightSnapshotCreate(client: Client): number | undefined {
  const { command } = resolveHelpTarget(
    drivesCommand,
    tokensAfterCommand(client.argv)
  );
  if (command !== snapshotSubcommand) return;

  let message: string | undefined;
  try {
    const selected = takeDrivesCommand(client.argv);
    const { args, flags } = parseArguments(
      selected.args,
      getFlagsSpecification(snapshotSubcommand.options),
      { warnDeprecated: false }
    );
    message = snapshotCreateInputError(args, flags['--project']);
  } catch (error) {
    if (!isArgumentError(error)) throw error;
    message = error.message;
  }
  if (!message) return;
  if (wantsMachineReadableOutput('drives', client.argv))
    startJsonOutput(client);
  return usageError(client, message);
}

export default async function drives(client: Client): Promise<number> {
  // Project discovery must not start Git from the checkout.
  client.filesystemOnlyRepoDiscovery = true;
  if (wantsMachineReadableOutput('drives', client.argv))
    startJsonOutput(client);
  try {
    const group = takeCommand(client.argv.slice(2), routingFlags);
    return await route(client, group.args, drivesCommand, routes, ['drives']);
  } catch (error) {
    return reportError(client, error, { action: 'run' });
  }
}

async function route(
  client: Client,
  argv: string[],
  parent: Command,
  table: Record<string, Run>,
  path: string[]
): Promise<number> {
  const selected = takeCommand(argv, routingFlags);
  const config = Object.fromEntries(
    (parent.subcommands ?? []).map(command => [
      command.name,
      getCommandAliases(command),
    ])
  );
  const { subcommand, subcommandOriginal } = getSubcommand(
    selected.command ? [selected.command] : [],
    config
  );
  if (typeof subcommand !== 'string' || !Object.hasOwn(table, subcommand)) {
    if (client.jsonMode) {
      return failure(
        client,
        'unknown_command',
        `Unknown command ${selected.command ?? ''} for ${getCommandNamePlain(path.join(' '))}.`,
        2,
        undefined,
        [helpStep('See all commands', path)]
      );
    }
    printUnknownCommand(client, selected.command ?? '', path);
    return 2;
  }
  new DrivesTelemetryClient({
    opts: { store: client.telemetryEventStore },
  }).trackSubcommand(
    // A nested command is tracked with its group, as `files:list`.
    [...path.slice(1), subcommand].join(':'),
    subcommandOriginal
  );
  if (path.length === 1 && subcommandOriginal === 'remove') {
    warnDeprecatedSubcommand(client, 'drives remove', 'drives delete');
  }
  return await table[subcommand](client, selected.args);
}
