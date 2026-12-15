import type Client from '../../../util/client';
import { parseArguments } from '../../../util/get-args';
import getInvalidSubcommand from '../../../util/get-invalid-subcommand';
import getSubcommand from '../../../util/get-subcommand';
import { printError } from '../../../util/error';
import { type Command, help } from '../../help';
import list from './list';
import { disable, enable } from './toggle';
import update from './update';
import {
  firewallCommand,
  managedRulesetsSubcommand,
  managedRulesetsListSubcommand,
  managedRulesetsEnableSubcommand,
  managedRulesetsDisableSubcommand,
  managedRulesetsUpdateSubcommand,
} from '../command';
import { getFlagsSpecification } from '../../../util/get-flags-specification';
import output from '../../../output-manager';
import { getCommandAliases } from '../..';
import type { FirewallTelemetryClient } from '../../../util/telemetry/commands/firewall';

const COMMAND_CONFIG = {
  list: getCommandAliases(managedRulesetsListSubcommand),
  enable: getCommandAliases(managedRulesetsEnableSubcommand),
  disable: getCommandAliases(managedRulesetsDisableSubcommand),
  update: getCommandAliases(managedRulesetsUpdateSubcommand),
};

export default async function main(
  client: Client,
  args: string[],
  telemetry: FirewallTelemetryClient
) {
  const flagsSpecification = getFlagsSpecification(
    managedRulesetsSubcommand.options
  );
  let parsedArgs;
  try {
    parsedArgs = parseArguments(args, flagsSpecification, {
      permissive: true,
    });
  } catch (err) {
    printError(err);
    return 2;
  }

  const {
    subcommand,
    args: subArgs,
    subcommandOriginal,
  } = getSubcommand(parsedArgs.args, COMMAND_CONFIG);

  const needHelp = parsedArgs.flags['--help'];

  if (!subcommand && needHelp) {
    telemetry.trackCliFlagHelp('firewall', 'managed-rulesets');
    output.print(
      help(managedRulesetsSubcommand, {
        stream: client.stderr,
        parent: firewallCommand,
        columns: client.stderr.columns,
      })
    );
    return 0;
  }

  function printHelp(command: Command) {
    telemetry.trackCliFlagHelp(
      'firewall',
      `managed-rulesets:${subcommandOriginal}`
    );
    output.print(
      help(command, {
        stream: client.stderr,
        parent: firewallCommand,
        columns: client.stderr.columns,
      })
    );
    return 0;
  }

  switch (subcommand) {
    case 'list':
      if (needHelp) return printHelp(managedRulesetsListSubcommand);
      telemetry.trackCliSubcommandManagedRulesetsList(subcommandOriginal);
      return list(client, subArgs);
    case 'enable':
      if (needHelp) return printHelp(managedRulesetsEnableSubcommand);
      telemetry.trackCliSubcommandManagedRulesetsEnable(subcommandOriginal);
      return enable(client, subArgs);
    case 'disable':
      if (needHelp) return printHelp(managedRulesetsDisableSubcommand);
      telemetry.trackCliSubcommandManagedRulesetsDisable(subcommandOriginal);
      return disable(client, subArgs);
    case 'update':
      if (needHelp) return printHelp(managedRulesetsUpdateSubcommand);
      telemetry.trackCliSubcommandManagedRulesetsUpdate(subcommandOriginal);
      return update(client, subArgs);
    default:
      output.error(getInvalidSubcommand(COMMAND_CONFIG));
      output.print(
        help(managedRulesetsSubcommand, {
          stream: client.stderr,
          parent: firewallCommand,
          columns: client.stderr.columns,
        })
      );
      return 2;
  }
}
