import chalk from 'chalk';
import type Client from '../../util/client';
import { getContextName } from '../../util/get-scope';
import removeAliasById from '../../util/alias/remove-alias-by-id';
import stamp from '../../util/output/stamp';
import findAliasByAliasOrId from '../../util/alias/find-alias-by-alias-or-id';
import { isValidName } from '../../util/is-valid-name';
import { getCommandName } from '../../util/pkg-name';
import { AliasRemoveTelemetryClient } from '../../util/telemetry/commands/alias/remove';
import output from '../../output-manager';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { printError } from '../../util/error';
import { requireApproval } from '../../util/approval';
import { removeSubcommand } from './command';

export default async function rm(client: Client, argv: string[]) {
  let parsedArguments;

  const flagsSpecification = getFlagsSpecification(removeSubcommand.options);

  try {
    parsedArguments = parseArguments(argv, flagsSpecification);
  } catch (err) {
    printError(err);
    return 2;
  }

  const { args, flags: opts } = parsedArguments;

  const contextName = await getContextName(client, {
    allowOwnerLookupFallback: true,
  });
  const telemetryClient = new AliasRemoveTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });
  telemetryClient.trackCliOptionConfirmName(opts['--confirm-name']);
  telemetryClient.trackCliFlagYes(opts['--yes']);

  const [aliasOrId] = args;
  telemetryClient.trackCliArgumentAlias(aliasOrId);

  if (args.length !== 1) {
    output.error(
      `Invalid number of arguments. Usage: ${chalk.cyan(
        `${getCommandName('alias remove <alias>')}`
      )}`
    );
    return 2;
  }

  if (!aliasOrId) {
    output.error(
      `${getCommandName('alias remove <alias>')} expects one argument`
    );
    return 2;
  }

  // E.g. "/" would not be a valid alias or id
  if (!isValidName(aliasOrId)) {
    output.error(`The provided argument "${aliasOrId}" is not a valid alias`);
    return 2;
  }

  const alias = await findAliasByAliasOrId(client, aliasOrId);

  if (!alias) {
    output.error(
      `Alias not found by "${aliasOrId}" under ${chalk.bold(contextName)}`
    );
    output.log(`Run ${getCommandName('alias ls')} to see your aliases.`);
    return 1;
  }

  // The alias can be given by ID, so the approval names the hostname it
  // resolved to: what stops serving the deployment.
  const approval = await requireApproval(
    client,
    removeSubcommand.consequence,
    {
      kind: 'remove',
      noun: 'alias',
      target: alias.alias,
      team: contextName,
      effects: [
        alias.deployment
          ? `Removes the alias https://${alias.alias} from deployment ${alias.deployment.url}.`
          : `Removes the alias https://${alias.alias}.`,
      ],
    },
    opts,
    {
      // What people and scripts got before: no JSON, exit 0 when they answer
      // no, and a piped answer.
      legacy: {
        stopExitCode: 1,
        stopStatus: false,
        declineExitCode: 0,
        pipedAnswer: true,
      },
    }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  const removeStamp = stamp();
  await removeAliasById(client, alias.uid);
  output.success(`Alias ${chalk.bold(alias.alias)} removed ${removeStamp()}`);
  return 0;
}
