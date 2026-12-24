import type Client from '../../util/client';
import getSubcommand from '../../util/get-subcommand';
import { getCommandAliases } from '..';
import auto from './routers-auto';
import custom from './routers-custom';
import { routersAutoSubcommand, routersCustomSubcommand } from './command';
import { AiGatewayRoutersTelemetryClient } from '../../util/telemetry/commands/ai-gateway/routers';
import {
  routedArgs,
  routeUnknownSubcommand,
} from '../../util/ai-gateway/private-inference-output';

const COMMAND_CONFIG = {
  auto: getCommandAliases(routersAutoSubcommand),
  custom: getCommandAliases(routersCustomSubcommand),
};

export default async function routers(client: Client) {
  client.filesystemOnlyRepoDiscovery = true;
  const telemetry = new AiGatewayRoutersTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  const subArgs = routedArgs(client, 2);
  if (typeof subArgs === 'number') {
    return subArgs;
  }
  const { subcommand, subcommandOriginal } = getSubcommand(
    subArgs,
    COMMAND_CONFIG
  );
  switch (subcommand) {
    case 'auto':
      telemetry.trackCliSubcommandAuto(subcommandOriginal);
      return auto(client);
    case 'custom':
      telemetry.trackCliSubcommandCustom(subcommandOriginal);
      return custom(client);
    default:
      return routeUnknownSubcommand(client, ['routers'], subArgs[0]);
  }
}
