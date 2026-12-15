import type Client from '../../util/client';
import getSubcommand from '../../util/get-subcommand';
import { getCommandAliases } from '..';
import list from './private-inference-providers-list';
import inspect from './private-inference-providers-inspect';
import discover from './private-inference-providers-discover';
import create from './private-inference-providers-create';
import update from './private-inference-providers-update';
import remove from './private-inference-providers-delete';
import {
  privateInferenceProvidersListSubcommand,
  privateInferenceProvidersInspectSubcommand,
  privateInferenceProvidersDiscoverSubcommand,
  privateInferenceProvidersCreateSubcommand,
  privateInferenceProvidersUpdateSubcommand,
  privateInferenceProvidersDeleteSubcommand,
} from './command';
import { AiGatewayPrivateInferenceProvidersTelemetryClient } from '../../util/telemetry/commands/ai-gateway/private-inference-providers';
import {
  isDefaultRead,
  routedArgs,
  routeUnknownSubcommand,
} from '../../util/ai-gateway/private-inference-output';

const COMMAND_CONFIG = {
  list: getCommandAliases(privateInferenceProvidersListSubcommand),
  inspect: getCommandAliases(privateInferenceProvidersInspectSubcommand),
  discover: getCommandAliases(privateInferenceProvidersDiscoverSubcommand),
  create: getCommandAliases(privateInferenceProvidersCreateSubcommand),
  update: getCommandAliases(privateInferenceProvidersUpdateSubcommand),
  delete: getCommandAliases(privateInferenceProvidersDeleteSubcommand),
};

export default async function privateInferenceProviders(client: Client) {
  const telemetry = new AiGatewayPrivateInferenceProvidersTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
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
    case 'discover':
      telemetry.trackCliSubcommandDiscover(subcommandOriginal);
      return discover(client, args);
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
      return routeUnknownSubcommand(
        client,
        ['private-inference', 'providers'],
        subArgs[0]
      );
  }
}
