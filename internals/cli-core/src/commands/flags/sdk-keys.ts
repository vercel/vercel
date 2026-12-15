import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import getInvalidSubcommand from '../../util/get-invalid-subcommand';
import getSubcommand from '../../util/get-subcommand';
import { type Command, help } from '../help';
import { printError } from '../../util/error';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import output from '../../output-manager';
import { getCommandAliases } from '..';
import { FlagsSdkKeysTelemetryClient } from '../../util/telemetry/commands/flags/sdk-keys';
import sdkKeysLs from './sdk-keys-ls';
import sdkKeysAdd from './sdk-keys-add';
import sdkKeysInspect from './sdk-keys-inspect';
import sdkKeysRm from './sdk-keys-rm';
import {
  flagsCommand,
  sdkKeysSubcommand,
  sdkKeysListSubcommand,
  sdkKeysAddSubcommand,
  sdkKeysInspectSubcommand,
  sdkKeysRemoveSubcommand,
} from './command';
import { warnDeprecatedSubcommand } from '../../util/warn-deprecated-subcommand';

const COMMAND_CONFIG = {
  ls: getCommandAliases(sdkKeysListSubcommand),
  add: getCommandAliases(sdkKeysAddSubcommand),
  inspect: getCommandAliases(sdkKeysInspectSubcommand),
  revoke: getCommandAliases(sdkKeysRemoveSubcommand),
};

export async function sdkKeys(client: Client): Promise<number> {
  const telemetry = new FlagsSdkKeysTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  const flagsSpecification = getFlagsSpecification(sdkKeysSubcommand.options);
  let parsedArgs: ReturnType<typeof parseArguments<typeof flagsSpecification>>;
  try {
    // Skip 'node', 'cli.js', 'flags', 'sdk-keys' to get the subcommand args
    parsedArgs = parseArguments(client.argv.slice(4), flagsSpecification, {
      permissive: true,
    });
  } catch (err) {
    printError(err);
    return 2;
  }

  const subArgs = parsedArgs.args.slice(0);
  const { subcommand, args, subcommandOriginal } = getSubcommand(
    subArgs,
    COMMAND_CONFIG
  );

  const needHelp = parsedArgs.flags['--help'];

  if (!subcommand && needHelp) {
    telemetry.trackCliFlagHelp('flags sdk-keys', subcommand);
    output.print(
      help(sdkKeysSubcommand, {
        stream: client.stderr,
        parent: flagsCommand,
        columns: client.stderr.columns,
      })
    );
    return 0;
  }

  function printHelp(command: Command) {
    output.print(
      help(command, {
        stream: client.stderr,
        parent: sdkKeysSubcommand,
        columns: client.stderr.columns,
      })
    );
  }

  switch (subcommand) {
    case 'ls':
      if (needHelp) {
        telemetry.trackCliFlagHelp('flags sdk-keys', subcommandOriginal);
        printHelp(sdkKeysListSubcommand);
        return 0;
      }
      telemetry.trackCliSubcommandList(subcommandOriginal);
      return sdkKeysLs(client, args);
    case 'add':
      if (needHelp) {
        telemetry.trackCliFlagHelp('flags sdk-keys', subcommandOriginal);
        printHelp(sdkKeysAddSubcommand);
        return 0;
      }
      telemetry.trackCliSubcommandCreate(subcommandOriginal);
      if (subcommandOriginal === 'add') {
        warnDeprecatedSubcommand(
          client,
          'flags sdk-keys add',
          'flags sdk-keys create'
        );
      }
      return sdkKeysAdd(client, args);
    case 'inspect':
      if (needHelp) {
        telemetry.trackCliFlagHelp('flags sdk-keys', subcommandOriginal);
        printHelp(sdkKeysInspectSubcommand);
        return 0;
      }
      telemetry.trackCliSubcommandInspect(subcommandOriginal);
      return sdkKeysInspect(client, args);
    case 'revoke':
      if (needHelp) {
        telemetry.trackCliFlagHelp('flags sdk-keys', subcommandOriginal);
        printHelp(sdkKeysRemoveSubcommand);
        return 0;
      }
      telemetry.trackCliSubcommandRevoke(subcommandOriginal);
      if (subcommandOriginal !== 'revoke') {
        warnDeprecatedSubcommand(
          client,
          `flags sdk-keys ${subcommandOriginal}`,
          'flags sdk-keys revoke'
        );
      }
      return sdkKeysRm(client, args);
    default:
      output.error(getInvalidSubcommand(COMMAND_CONFIG));
      output.print(
        help(sdkKeysSubcommand, {
          stream: client.stderr,
          parent: flagsCommand,
          columns: client.stderr.columns,
        })
      );
      return 2;
  }
}
