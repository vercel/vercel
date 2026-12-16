import type Client from '../../../util/client';
import getSubcommand from '../../../util/get-subcommand';
import { CiEnvTelemetryClient } from '../../../util/telemetry/commands/ci/env';
import { printUnknownCommand } from '../../print-command-help';
import { getCommandAliases } from '../..';
import {
  envAddSubcommand,
  envListSubcommand,
  envRemoveSubcommand,
  envUpdateSubcommand,
} from '../command';
import add from './add';
import list from './list';
import remove from './remove';
import update from './update';

const COMMAND_CONFIG = {
  list: getCommandAliases(envListSubcommand),
  add: getCommandAliases(envAddSubcommand),
  update: getCommandAliases(envUpdateSubcommand),
  remove: getCommandAliases(envRemoveSubcommand),
};

/**
 * Routes `vercel ci env <subcommand>`. `argv` starts after `env`. The entry
 * point answers `--help` and a bare `vercel ci env`, so the only other thing
 * that gets here is a subcommand that doesn't exist.
 */
export default async function env(
  client: Client,
  argv: string[]
): Promise<number> {
  const telemetry = new CiEnvTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });

  const { subcommand, args, subcommandOriginal } = getSubcommand(
    argv,
    COMMAND_CONFIG
  );

  switch (subcommand) {
    case 'list':
      telemetry.trackCliSubcommandList(subcommandOriginal);
      return list(client, args);
    case 'add':
      telemetry.trackCliSubcommandAdd(subcommandOriginal);
      return add(client, args);
    case 'update':
      telemetry.trackCliSubcommandUpdate(subcommandOriginal);
      return update(client, args);
    case 'remove':
      telemetry.trackCliSubcommandRemove(subcommandOriginal);
      return remove(client, args);
    default:
      printUnknownCommand(client, argv[0], ['ci', 'env']);
      return 2;
  }
}
