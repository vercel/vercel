import { getCommandAliases } from '..';
import output from '../../output-manager';
import type Client from '../../util/client';
import getInvalidSubcommand from '../../util/get-invalid-subcommand';
import getSubcommand from '../../util/get-subcommand';
import { RequestsTelemetryClient } from '../../util/telemetry/commands/connex/requests';
import { type Command, help } from '../help';
import {
  connexCommand,
  requestsApproveSubcommand,
  requestsCreateSubcommand,
  requestsInspectSubcommand,
  requestsListSubcommand,
  requestsRejectSubcommand,
  requestsSubcommand,
  requestsWithdrawSubcommand,
} from './command';
import { requestsCreate } from './requests-create';
import {
  requestsApprove,
  requestsReject,
  requestsWithdraw,
} from './requests-decide';
import { requestsInspect } from './requests-inspect';
import { requestsList } from './requests-list';

const COMMAND_CONFIG = {
  list: getCommandAliases(requestsListSubcommand),
  inspect: getCommandAliases(requestsInspectSubcommand),
  create: getCommandAliases(requestsCreateSubcommand),
  approve: getCommandAliases(requestsApproveSubcommand),
  reject: getCommandAliases(requestsRejectSubcommand),
  withdraw: getCommandAliases(requestsWithdrawSubcommand),
};

const SUBCOMMANDS = {
  list: { command: requestsListSubcommand, run: requestsList },
  inspect: { command: requestsInspectSubcommand, run: requestsInspect },
  create: { command: requestsCreateSubcommand, run: requestsCreate },
  approve: { command: requestsApproveSubcommand, run: requestsApprove },
  reject: { command: requestsRejectSubcommand, run: requestsReject },
  withdraw: { command: requestsWithdrawSubcommand, run: requestsWithdraw },
} as const;

/**
 * Routes `connect requests <subcommand>`. `argv` is everything after
 * `requests`; `needHelp` is the `--help` flag the parent already parsed.
 */
export async function requests(
  client: Client,
  argv: string[],
  needHelp: boolean | undefined
): Promise<number> {
  // Request commands only talk to the API, so finding a repository link in
  // an untrusted checkout must not start a `git` process from it.
  client.filesystemOnlyRepoDiscovery = true;
  const telemetry = new RequestsTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });
  const {
    subcommand,
    subcommandOriginal,
    args: subArgs,
  } = getSubcommand(argv, COMMAND_CONFIG);

  function printHelp(command: Command, parent: Command) {
    output.print(
      help(command, {
        stream: client.stderr,
        parent,
        columns: client.stderr.columns,
      })
    );
  }

  if (!subcommand) {
    if (needHelp) {
      telemetry.trackCliFlagHelp('connect requests');
      printHelp(requestsSubcommand, connexCommand);
      return 0;
    }
    output.error(getInvalidSubcommand(COMMAND_CONFIG));
    printHelp(requestsSubcommand, connexCommand);
    return 2;
  }

  const { command, run } = SUBCOMMANDS[subcommand as keyof typeof SUBCOMMANDS];
  if (needHelp) {
    telemetry.trackCliFlagHelp('connect requests', subcommandOriginal);
    printHelp(command, requestsSubcommand);
    return 0;
  }
  switch (subcommand) {
    case 'list':
      telemetry.trackCliSubcommandList(subcommandOriginal);
      break;
    case 'inspect':
      telemetry.trackCliSubcommandInspect(subcommandOriginal);
      break;
    case 'create':
      telemetry.trackCliSubcommandCreate(subcommandOriginal);
      break;
    case 'approve':
      telemetry.trackCliSubcommandApprove(subcommandOriginal);
      break;
    case 'reject':
      telemetry.trackCliSubcommandReject(subcommandOriginal);
      break;
    case 'withdraw':
      telemetry.trackCliSubcommandWithdraw(subcommandOriginal);
      break;
  }
  return run(client, subArgs);
}
