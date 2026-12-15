import type Client from '../../util/client';
import getSubcommand from '../../util/get-subcommand';
import { getCommandAliases } from '..';
import list from './sessions-list';
import inspect from './sessions-inspect';
import { sessionsInspectSubcommand, sessionsListSubcommand } from './command';
import { AiGatewaySessionsTelemetryClient } from '../../util/telemetry/commands/ai-gateway/sessions';
import {
  isDefaultRead,
  routedArgs,
  routeUnknownSubcommand,
} from '../../util/ai-gateway/private-inference-output';

const COMMAND_CONFIG = {
  list: getCommandAliases(sessionsListSubcommand),
  inspect: getCommandAliases(sessionsInspectSubcommand),
};

export default async function sessions(client: Client) {
  const telemetry = new AiGatewaySessionsTelemetryClient({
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
      return inspect(client, withSeparator(client, args));
    default:
      if (isDefaultRead(subArgs)) {
        telemetry.trackCliSubcommandList(subcommandOriginal);
        return list(client, subArgs);
      }
      return routeUnknownSubcommand(client, ['sessions'], subArgs[0]);
  }
}

// Routing drops `--`, which a session ID that starts with `-` needs.
function withSeparator(client: Client, args: string[]): string[] {
  const at = client.argv.indexOf('--');
  const split = args.length - (client.argv.length - at - 1);
  return at === -1 || split < 0
    ? args
    : [...args.slice(0, split), '--', ...args.slice(split)];
}
