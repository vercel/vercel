import type Client from '../../util/client';
import getSubcommand from '../../util/get-subcommand';
import { getCommandAliases } from '..';
import list from './requests-list';
import inspect from './requests-inspect';
import { requestsListSubcommand, requestsInspectSubcommand } from './command';
import { AiGatewayRequestsTelemetryClient } from '../../util/telemetry/commands/ai-gateway/requests';
import {
  isDefaultRead,
  routedArgs,
  routeUnknownSubcommand,
} from '../../util/ai-gateway/private-inference-output';

const COMMAND_CONFIG = {
  list: getCommandAliases(requestsListSubcommand),
  inspect: getCommandAliases(requestsInspectSubcommand),
};

export default async function requests(client: Client) {
  const telemetry = new AiGatewayRequestsTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });
  const subArgs = routedArgs(client, 2);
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
    default:
      if (isDefaultRead(subArgs)) {
        telemetry.trackCliSubcommandList(subcommandOriginal);
        return list(client, subArgs);
      }
      return routeUnknownSubcommand(client, ['requests'], subArgs[0]);
  }
}
