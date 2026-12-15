import type Client from '../../util/client';
import getSubcommand from '../../util/get-subcommand';
import { getCommandAliases } from '..';
import list from './routers-auto-list';
import inspect from './routers-auto-inspect';
import create from './routers-auto-create';
import update from './routers-auto-update';
import remove from './routers-auto-delete';
import {
  routersAutoListSubcommand,
  routersAutoInspectSubcommand,
  routersAutoCreateSubcommand,
  routersAutoUpdateSubcommand,
  routersAutoDeleteSubcommand,
} from './command';
import { AiGatewayRoutersAutoTelemetryClient } from '../../util/telemetry/commands/ai-gateway/routers-auto';
import {
  isDefaultRead,
  routedArgs,
  routeUnknownSubcommand,
} from '../../util/ai-gateway/private-inference-output';
import { namedAutoRoutersEnabled } from '../../util/ai-gateway/auto-routers';

const COMMAND_CONFIG = {
  list: getCommandAliases(routersAutoListSubcommand),
  inspect: getCommandAliases(routersAutoInspectSubcommand),
  create: getCommandAliases(routersAutoCreateSubcommand),
  update: getCommandAliases(routersAutoUpdateSubcommand),
  delete: getCommandAliases(routersAutoDeleteSubcommand),
};

export default async function routersAuto(client: Client) {
  const telemetry = new AiGatewayRoutersAutoTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  const subArgs = routedArgs(client, 3);
  if (typeof subArgs === 'number') {
    return subArgs;
  }
  const resolved = getSubcommand(subArgs, COMMAND_CONFIG);
  const { args, subcommandOriginal } = resolved;
  const subcommand =
    resolved.subcommand === 'list' ||
    resolved.subcommand === 'inspect' ||
    namedAutoRoutersEnabled()
      ? resolved.subcommand
      : undefined;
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
      return routeUnknownSubcommand(client, ['routers', 'auto'], subArgs[0]);
  }
}
