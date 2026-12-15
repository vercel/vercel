import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import getInvalidSubcommand from '../../util/get-invalid-subcommand';
import getSubcommand from '../../util/get-subcommand';
import { printError } from '../../util/error';
import { type Command, help } from '../help';
import add from './add';
import ls from './ls';
import pull from './pull';
import rm from './rm';
import run, { needsHelpForRun } from './run';
import set, { protectVariableArgs } from './set';
import update from './update';
import {
  envCommand,
  addSubcommand,
  listSubcommand,
  pullSubcommand,
  removeSubcommand,
  runSubcommand,
  setSubcommand,
  updateSubcommand,
} from './command';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import output from '../../output-manager';
import { EnvTelemetryClient } from '../../util/telemetry/commands/env';
import { getCommandAliases } from '..';

const COMMAND_CONFIG = {
  ls: getCommandAliases(listSubcommand),
  add: getCommandAliases(addSubcommand),
  rm: getCommandAliases(removeSubcommand),
  pull: getCommandAliases(pullSubcommand),
  run: getCommandAliases(runSubcommand),
  set: getCommandAliases(setSubcommand),
  update: getCommandAliases(updateSubcommand),
};

export default async function main(client: Client) {
  const telemetry = new EnvTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(envCommand.options);
  try {
    parsedArgs = parseArguments(client.argv.slice(2), flagsSpecification, {
      permissive: true,
    });
  } catch (err) {
    printError(err);
    return 2;
  }

  const subArgs = parsedArgs.args.slice(1);
  const { subcommand, args, subcommandOriginal } = getSubcommand(
    subArgs,
    COMMAND_CONFIG
  );

  const needHelp = parsedArgs.flags['--help'];

  if (!subcommand && needHelp) {
    telemetry.trackCliFlagHelp('env', subcommand);
    output.print(
      help(envCommand, {
        stream: client.stderr,
        columns: client.stderr.columns,
      })
    );
    return 0;
  }

  function printHelp(command: Command) {
    output.print(
      help(command, {
        stream: client.stderr,
        parent: envCommand,
        columns: client.stderr.columns,
      })
    );
  }

  let exitCode: number;

  switch (subcommand) {
    case 'ls':
      if (needHelp) {
        telemetry.trackCliFlagHelp('env', subcommandOriginal);
        printHelp(listSubcommand);
        return 0;
      }
      telemetry.trackCliSubcommandList(subcommandOriginal);
      exitCode = await ls(client, args);
      break;
    case 'add':
      if (needHelp) {
        telemetry.trackCliFlagHelp('env', subcommandOriginal);
        printHelp(addSubcommand);
        return 0;
      }
      telemetry.trackCliSubcommandAdd(subcommandOriginal);
      exitCode = await add(client, args);
      break;
    case 'rm':
      if (needHelp) {
        telemetry.trackCliFlagHelp('env', subcommandOriginal);
        printHelp(removeSubcommand);
        return 0;
      }
      telemetry.trackCliSubcommandRemove(subcommandOriginal);
      exitCode = await rm(client, args);
      break;
    case 'pull':
      if (needHelp) {
        telemetry.trackCliFlagHelp('env', subcommandOriginal);
        printHelp(pullSubcommand);
        return 0;
      }
      telemetry.trackCliSubcommandPull(subcommandOriginal);
      exitCode = await pull(client, args);
      break;
    case 'run':
      /**
       * The run subcommand uses a helper to check for --help because of the
       * special `--` argument separator. The user's command (after `--`) might
       * include --help intended for their program, not for vercel. For example:
       *   `vercel env run --help` → shows vercel's help
       *   `vercel env run -- node --help` → runs node's help
       */
      if (needsHelpForRun(client)) {
        telemetry.trackCliFlagHelp('env', subcommandOriginal);
        printHelp(runSubcommand);
        return 0;
      }
      telemetry.trackCliSubcommandRun(subcommandOriginal);
      exitCode = await run(client, telemetry);
      break;
    case 'set':
      // Before all other work: no later output can repeat a value.
      protectVariableArgs(client.argv);
      if (needHelp) {
        telemetry.trackCliFlagHelp('env', subcommandOriginal);
        printHelp(setSubcommand);
        return 0;
      }
      telemetry.trackCliSubcommandSet(subcommandOriginal);
      exitCode = await set(client, args);
      break;
    case 'update':
      if (needHelp) {
        telemetry.trackCliFlagHelp('env', subcommandOriginal);
        printHelp(updateSubcommand);
        return 0;
      }
      telemetry.trackCliSubcommandUpdate(subcommandOriginal);
      exitCode = await update(client, args);
      break;
    default:
      output.error(getInvalidSubcommand(COMMAND_CONFIG));
      output.print(
        help(envCommand, {
          stream: client.stderr,
          columns: client.stderr.columns,
        })
      );
      return 2;
  }

  return exitCode;
}
