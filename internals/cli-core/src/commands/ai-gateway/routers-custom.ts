import type Client from '../../util/client';
import getSubcommand from '../../util/get-subcommand';
import { getCommandAliases } from '..';
import list from './routers-custom-list';
import inspect from './routers-custom-inspect';
import create from './routers-custom-create';
import update from './routers-custom-update';
import remove from './routers-custom-delete';
import {
  routersCustomListSubcommand,
  routersCustomInspectSubcommand,
  routersCustomCreateSubcommand,
  routersCustomUpdateSubcommand,
  routersCustomDeleteSubcommand,
} from './command';
import { AiGatewayRoutersCustomTelemetryClient } from '../../util/telemetry/commands/ai-gateway/routers-custom';
import {
  isDefaultRead,
  routedArgs,
  routeUnknownSubcommand,
} from '../../util/ai-gateway/private-inference-output';

const COMMAND_CONFIG = {
  list: getCommandAliases(routersCustomListSubcommand),
  inspect: getCommandAliases(routersCustomInspectSubcommand),
  create: getCommandAliases(routersCustomCreateSubcommand),
  update: getCommandAliases(routersCustomUpdateSubcommand),
  delete: getCommandAliases(routersCustomDeleteSubcommand),
};

export default async function routersCustom(client: Client) {
  const telemetry = new AiGatewayRoutersCustomTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  const subArgs = routedArgs(client, 3);
  if (typeof subArgs === 'number') {
    return subArgs;
  }
  const { subcommand, args, subcommandOriginal } = getSubcommand(
    subArgs,
    COMMAND_CONFIG
  );
  switch (subcommand) {
    case 'list':
      telemetry.trackCliSubcommandList(subcommandOriginal);
      return list(client, args);
    case 'inspect':
      telemetry.trackCliSubcommandInspect(subcommandOriginal);
      return inspect(client, args);
    case 'create':
      telemetry.trackCliSubcommandCreate(subcommandOriginal);
      return create(client, args);
    case 'update':
      telemetry.trackCliSubcommandUpdate(subcommandOriginal);
      return update(client, args);
    case 'delete':
      telemetry.trackCliSubcommandDelete(subcommandOriginal);
      return remove(client, args);
    default:
      if (isDefaultRead(subArgs)) {
        telemetry.trackCliSubcommandList(subcommandOriginal);
        return list(client, subArgs);
      }
      return routeUnknownSubcommand(client, ['routers', 'custom'], subArgs[0]);
  }
}
