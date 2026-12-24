import type Client from '../../util/client';
import getSubcommand from '../../util/get-subcommand';
import { getCommandAliases } from '..';
import list from './private-inference-models-list';
import inspect from './private-inference-models-inspect';
import create from './private-inference-models-create';
import update from './private-inference-models-update';
import remove from './private-inference-models-delete';
import {
  privateInferenceModelsListSubcommand,
  privateInferenceModelsInspectSubcommand,
  privateInferenceModelsCreateSubcommand,
  privateInferenceModelsUpdateSubcommand,
  privateInferenceModelsDeleteSubcommand,
} from './command';
import { AiGatewayPrivateInferenceModelsTelemetryClient } from '../../util/telemetry/commands/ai-gateway/private-inference-models';
import {
  isDefaultRead,
  routedArgs,
  routeUnknownSubcommand,
} from '../../util/ai-gateway/private-inference-output';

const COMMAND_CONFIG = {
  list: getCommandAliases(privateInferenceModelsListSubcommand),
  inspect: getCommandAliases(privateInferenceModelsInspectSubcommand),
  create: getCommandAliases(privateInferenceModelsCreateSubcommand),
  update: getCommandAliases(privateInferenceModelsUpdateSubcommand),
  delete: getCommandAliases(privateInferenceModelsDeleteSubcommand),
};

export default async function privateInferenceModels(client: Client) {
  const telemetry = new AiGatewayPrivateInferenceModelsTelemetryClient({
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
        ['private-inference', 'models'],
        subArgs[0]
      );
  }
}
