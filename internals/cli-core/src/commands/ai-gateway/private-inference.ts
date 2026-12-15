import type Client from '../../util/client';
import getSubcommand from '../../util/get-subcommand';
import { getCommandAliases } from '..';
import overview from './private-inference-overview';
import providers from './private-inference-providers';
import models from './private-inference-models';
import {
  privateInferenceProvidersSubcommand,
  privateInferenceModelsSubcommand,
} from './command';
import { AiGatewayPrivateInferenceTelemetryClient } from '../../util/telemetry/commands/ai-gateway/private-inference';
import {
  isDefaultRead,
  routedArgs,
  routeUnknownSubcommand,
} from '../../util/ai-gateway/private-inference-output';

const COMMAND_CONFIG = {
  providers: getCommandAliases(privateInferenceProvidersSubcommand),
  models: getCommandAliases(privateInferenceModelsSubcommand),
};

export default async function privateInference(client: Client) {
  const telemetry = new AiGatewayPrivateInferenceTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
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
    case 'providers':
      telemetry.trackCliSubcommandProviders(subcommandOriginal);
      return providers(client);
    case 'models':
      telemetry.trackCliSubcommandModels(subcommandOriginal);
      return models(client);
    default:
      if (isDefaultRead(subArgs)) {
        return overview(client, subArgs);
      }
      return routeUnknownSubcommand(client, ['private-inference'], subArgs[0]);
  }
}
