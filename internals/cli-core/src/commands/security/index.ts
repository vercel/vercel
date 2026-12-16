import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import getSubcommand from '../../util/get-subcommand';
import { printError } from '../../util/error';
import { help } from '../help';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { SecurityTelemetryClient } from '../../util/telemetry/commands/security';
import output from '../../output-manager';
import { getCommandAliases } from '..';
import check from './check';
import scans from './scans';
import vulnerabilities from './vulnerabilities';
import {
  securityCommand,
  checkSubcommand,
  scansSubcommand,
  vulnerabilitiesSubcommand,
} from './command';

const COMMAND_CONFIG = {
  check: ['check'],
  vulnerabilities: getCommandAliases(vulnerabilitiesSubcommand),
  scans: getCommandAliases(scansSubcommand),
};

export default async function security(client: Client) {
  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(securityCommand.options);
  try {
    parsedArgs = parseArguments(client.argv.slice(2), flagsSpecification, {
      permissive: true,
    });
  } catch (error) {
    printError(error);
    return 2;
  }

  const telemetry = new SecurityTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  const { subcommand, args, subcommandOriginal } = getSubcommand(
    parsedArgs.args.slice(1),
    COMMAND_CONFIG
  );

  if (subcommand === 'vulnerabilities') {
    telemetry.trackCliSubcommandVulnerabilities(subcommandOriginal);
    return vulnerabilities(client, args);
  }

  if (subcommand === 'scans') {
    telemetry.trackCliSubcommandScans(subcommandOriginal);
    return scans(client, args);
  }

  if (parsedArgs.flags['--help']) {
    telemetry.trackCliFlagHelp('security', subcommandOriginal);
    output.print(
      help(checkSubcommand, {
        stream: client.stderr,
        parent: securityCommand,
        columns: client.stderr.columns,
      })
    );
    return 0;
  }

  telemetry.trackCliSubcommandCheck(subcommandOriginal);
  return check(client, args);
}
