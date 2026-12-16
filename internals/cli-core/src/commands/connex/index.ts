import { getCommandAliases } from '..';
import output from '../../output-manager';
import { warnDeprecatedSubcommand } from '../../util/warn-deprecated-subcommand';
import type Client from '../../util/client';
import { isArgumentError, parseArguments } from '../../util/get-args';
import { printError } from '../../util/error';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import getSubcommand from '../../util/get-subcommand';
import { ConnexTelemetryClient } from '../../util/telemetry/commands/connex';
import { type Command, type HelpOptions, help } from '../help';
import {
  discoverSubcommand,
  categoriesSubcommand,
  createSubcommand,
  updateSubcommand,
  listSubcommand,
  tokenSubcommand,
  attachSubcommand,
  detachSubcommand,
  removeSubcommand,
  revokeTokensSubcommand,
  openSubcommand,
  contactsSubcommand,
  requestsSubcommand,
  connexCommand,
} from './command';
import { discover } from './discover';
import { categories } from './categories';
import { create } from './create';
import { printCreateDynamicHelp } from './create-help';
import { update } from './update';
import { list } from './list';
import { token } from './token';
import { attach } from './attach';
import { detach } from './detach';
import { remove } from './remove';
import { revokeTokens } from './revoke-tokens';
import { openClient } from './open';
import { contacts } from './contacts';
import { requests } from './requests';
import {
  buildCommandWithGlobalFlags,
  outputAgentError,
} from '../../util/agent-output';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { packageName } from '../../util/pkg-name';

const COMMAND_CONFIG = {
  discover: getCommandAliases(discoverSubcommand),
  categories: getCommandAliases(categoriesSubcommand),
  create: getCommandAliases(createSubcommand),
  update: getCommandAliases(updateSubcommand),
  list: getCommandAliases(listSubcommand),
  token: getCommandAliases(tokenSubcommand),
  attach: getCommandAliases(attachSubcommand),
  detach: getCommandAliases(detachSubcommand),
  delete: getCommandAliases(removeSubcommand),
  'revoke-tokens': getCommandAliases(revokeTokensSubcommand),
  open: getCommandAliases(openSubcommand),
  contacts: getCommandAliases(contactsSubcommand),
  requests: getCommandAliases(requestsSubcommand),
};

export default async function connex(client: Client): Promise<number> {
  const telemetry = new ConnexTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  const { args, flags } = parseArguments(
    client.argv.slice(2),
    getFlagsSpecification(connexCommand.options),
    { permissive: true }
  );

  const {
    subcommand,
    subcommandOriginal,
    args: subArgs,
  } = getSubcommand(args.slice(1), COMMAND_CONFIG);

  const needHelp = flags['--help'];

  function printHelp(command: Command, options?: HelpOptions) {
    output.print(
      help(command, {
        ...options,
        columns: client.stderr.columns,
        stream: client.stderr,
        parent: connexCommand,
      })
    );
  }

  // `connect create` renders dynamic help itself, so it follows the same
  // `--help` contract as the rest of the CLI: stdout and exit code 0.
  function printHelpToStdout(command: Command, options?: HelpOptions) {
    client.stdout.write(
      help(command, {
        ...options,
        columns: client.stdout.columns ?? client.stderr.columns,
        stream: client.stdout,
        parent: connexCommand,
      })
    );
  }

  if (!subcommand && needHelp) {
    telemetry.trackCliFlagHelp('connect');
    output.print(
      help(connexCommand, {
        columns: client.stderr.columns,
        stream: client.stderr,
      })
    );
    return 0;
  }

  try {
    switch (subcommand) {
      case 'create': {
        if (needHelp) {
          telemetry.trackCliFlagHelp('connect', subcommandOriginal);

          // `create <service> --help` describes that service's connection
          // methods. Falls back to static help when the service is unknown or
          // the API is unreachable, so `--help` never depends on the network.
          const helpInput = findCreateHelpInput(subArgs);
          const printed = await printCreateDynamicHelp(
            client,
            helpInput.service,
            createSubcommand,
            printHelpToStdout,
            helpInput
          );

          if (!printed) {
            printHelpToStdout(createSubcommand);
          }
          return 0;
        }
        telemetry.trackCliSubcommandCreate(subcommandOriginal);

        const createFlagsSpec = getFlagsSpecification(createSubcommand.options);
        const createParsedArgs = parseArguments(
          normalizeCreateDataArgs(subArgs),
          createFlagsSpec
        );
        telemetry.trackCliArgumentService(createParsedArgs.args[0]);
        telemetry.trackCliOptionName(createParsedArgs.flags['--name']);
        telemetry.trackCliOptionIcon(createParsedArgs.flags['--icon']);
        telemetry.trackCliOptionBackgroundColor(
          createParsedArgs.flags['--background-color']
        );
        telemetry.trackCliOptionAccentColor(
          createParsedArgs.flags['--accent-color']
        );
        telemetry.trackCliOptionData(createParsedArgs.flags['--data']);
        telemetry.trackCliOptionTriggerInput(
          createParsedArgs.flags['--trigger-input']
        );
        telemetry.trackCliOptionConnectorType(
          createParsedArgs.flags['--connector-type']
        );
        telemetry.trackCliOptionTriggerEvent(
          createParsedArgs.flags['--trigger-event']
        );
        telemetry.trackCliOptionConnectionMethod(
          createParsedArgs.flags['--connection-method']
        );
        telemetry.trackCliOptionTarget(createParsedArgs.flags['--target']);
        telemetry.trackCliOptionParam(createParsedArgs.flags['--param']);
        telemetry.trackCliFlagYes(createParsedArgs.flags['--yes']);
        telemetry.trackCliFlagTriggers(createParsedArgs.flags['--triggers']);
        telemetry.trackCliOptionTriggerPath(
          createParsedArgs.flags['--trigger-path']
        );
        telemetry.trackCliOptionTriggerProject(
          createParsedArgs.flags['--trigger-project']
        );
        telemetry.trackCliOptionGitBranch(
          createParsedArgs.flags['--git-branch']
        );
        telemetry.trackCliOptionTriggerBranch(
          createParsedArgs.flags['--trigger-branch']
        );
        telemetry.trackCliOptionTriggerEnvironment(
          createParsedArgs.flags['--trigger-environment']
        );
        telemetry.trackCliOptionFormat(createParsedArgs.flags['--format']);
        return await create(
          client,
          createParsedArgs.args,
          createParsedArgs.flags
        );
      }
      case 'update': {
        if (needHelp) {
          telemetry.trackCliFlagHelp('connect', subcommandOriginal);
          printHelp(updateSubcommand);
          return 0;
        }
        telemetry.trackCliSubcommandUpdate(subcommandOriginal);

        const updateFlagsSpec = getFlagsSpecification(updateSubcommand.options);
        const updateParsedArgs = parseArguments(subArgs, updateFlagsSpec);
        telemetry.trackCliFlagTriggers(updateParsedArgs.flags['--triggers']);
        telemetry.trackCliOptionTriggerInput(
          updateParsedArgs.flags['--trigger-input']
        );
        telemetry.trackCliFlagNoTriggers(
          updateParsedArgs.flags['--no-triggers']
        );
        telemetry.trackCliArgumentId(updateParsedArgs.args[0]);
        telemetry.trackCliOptionIcon(updateParsedArgs.flags['--icon']);
        telemetry.trackCliOptionBackgroundColor(
          updateParsedArgs.flags['--background-color']
        );
        telemetry.trackCliOptionAccentColor(
          updateParsedArgs.flags['--accent-color']
        );
        telemetry.trackCliOptionFormat(updateParsedArgs.flags['--format']);
        return await update(
          client,
          updateParsedArgs.args,
          updateParsedArgs.flags
        );
      }
      case 'discover': {
        if (needHelp) {
          telemetry.trackCliFlagHelp('connect', subcommandOriginal);
          printHelp(discoverSubcommand);
          return 0;
        }
        telemetry.trackCliSubcommandDiscover(subcommandOriginal);

        const discoverParsedArgs = parseArguments(
          subArgs,
          getFlagsSpecification(discoverSubcommand.options)
        );
        telemetry.trackCliArgumentQuery(discoverParsedArgs.args[0]);
        telemetry.trackCliOptionCategory(
          discoverParsedArgs.flags['--category']
        );
        telemetry.trackCliOptionConnectionMethod(
          discoverParsedArgs.flags['--connection-method']
        );
        telemetry.trackCliOptionTarget(discoverParsedArgs.flags['--target']);
        telemetry.trackCliFlagSupportsTriggers(
          discoverParsedArgs.flags['--supports-triggers']
        );
        telemetry.trackCliOptionLimit(discoverParsedArgs.flags['--limit']);
        telemetry.trackCliOptionNext(discoverParsedArgs.flags['--next']);
        telemetry.trackCliOptionFormat(discoverParsedArgs.flags['--format']);
        return await discover(
          client,
          discoverParsedArgs.args,
          discoverParsedArgs.flags
        );
      }
      case 'categories': {
        if (needHelp) {
          telemetry.trackCliFlagHelp('connect', subcommandOriginal);
          printHelp(categoriesSubcommand);
          return 0;
        }
        telemetry.trackCliSubcommandCategories(subcommandOriginal);

        const categoriesParsedArgs = parseArguments(
          subArgs,
          getFlagsSpecification(categoriesSubcommand.options)
        );
        telemetry.trackCliOptionFormat(categoriesParsedArgs.flags['--format']);
        return await categories(
          client,
          categoriesParsedArgs.args,
          categoriesParsedArgs.flags
        );
      }
      case 'list': {
        if (needHelp) {
          telemetry.trackCliFlagHelp('connect', subcommandOriginal);
          printHelp(listSubcommand);
          return 0;
        }
        telemetry.trackCliSubcommandList(subcommandOriginal);

        const listFlagsSpec = getFlagsSpecification(listSubcommand.options);
        const listParsedArgs = parseArguments(subArgs, listFlagsSpec);
        telemetry.trackCliFlagAllProjects(
          listParsedArgs.flags['--all-projects']
        );
        telemetry.trackCliOptionLimit(listParsedArgs.flags['--limit']);
        telemetry.trackCliOptionNext(listParsedArgs.flags['--next']);
        telemetry.trackCliOptionQuery(listParsedArgs.flags['--query']);
        telemetry.trackCliOptionSearch(listParsedArgs.flags['--search']);
        telemetry.trackCliOptionService(listParsedArgs.flags['--service']);
        telemetry.trackCliOptionType(listParsedArgs.flags['--type']);
        telemetry.trackCliOptionFormat(listParsedArgs.flags['--format']);
        return await list(client, listParsedArgs.flags);
      }
      case 'token': {
        if (needHelp) {
          telemetry.trackCliFlagHelp('connect', subcommandOriginal);
          printHelp(tokenSubcommand);
          return 0;
        }
        telemetry.trackCliSubcommandToken(subcommandOriginal);

        const tokenFlagsSpec = getFlagsSpecification(tokenSubcommand.options);
        const tokenParsedArgs = parseArguments(subArgs, tokenFlagsSpec);
        telemetry.trackCliArgumentId(tokenParsedArgs.args[0]);
        telemetry.trackCliOptionSubject(tokenParsedArgs.flags['--subject']);
        telemetry.trackCliOptionInstallation(
          tokenParsedArgs.flags['--installation']
        );
        telemetry.trackCliOptionInstallationId(
          tokenParsedArgs.flags['--installation-id']
        );
        telemetry.trackCliOptionScopes(tokenParsedArgs.flags['--scopes']);
        telemetry.trackCliFlagNoDefaultScopes(
          tokenParsedArgs.flags['--no-default-scopes']
        );
        telemetry.trackCliFlagYes(tokenParsedArgs.flags['--yes']);
        telemetry.trackCliOptionFormat(tokenParsedArgs.flags['--format']);
        return await token(client, tokenParsedArgs.args, tokenParsedArgs.flags);
      }
      case 'attach': {
        if (needHelp) {
          telemetry.trackCliFlagHelp('connect', subcommandOriginal);
          printHelp(attachSubcommand);
          return 0;
        }
        telemetry.trackCliSubcommandAttach(subcommandOriginal);

        const attachFlagsSpec = getFlagsSpecification(attachSubcommand.options);
        const attachParsedArgs = parseArguments(subArgs, attachFlagsSpec);
        telemetry.trackCliArgumentClient(attachParsedArgs.args[0]);
        telemetry.trackCliOptionEnvironment(
          attachParsedArgs.flags['--environment']
        );
        telemetry.trackCliOptionProject(attachParsedArgs.flags['--project']);
        telemetry.trackCliFlagTriggers(attachParsedArgs.flags['--triggers']);
        telemetry.trackCliOptionGitBranch(
          attachParsedArgs.flags['--git-branch']
        );
        telemetry.trackCliOptionTriggerBranch(
          attachParsedArgs.flags['--trigger-branch']
        );
        telemetry.trackCliOptionTriggerEnvironment(
          attachParsedArgs.flags['--trigger-environment']
        );
        telemetry.trackCliOptionTriggerPath(
          attachParsedArgs.flags['--trigger-path']
        );
        telemetry.trackCliFlagYes(attachParsedArgs.flags['--yes']);
        telemetry.trackCliOptionFormat(attachParsedArgs.flags['--format']);
        return await attach(
          client,
          attachParsedArgs.args,
          attachParsedArgs.flags
        );
      }
      case 'detach': {
        if (needHelp) {
          telemetry.trackCliFlagHelp('connect', subcommandOriginal);
          printHelp(detachSubcommand);
          return 0;
        }
        telemetry.trackCliSubcommandDetach(subcommandOriginal);

        const detachFlagsSpec = getFlagsSpecification(detachSubcommand.options);
        const detachParsedArgs = parseArguments(subArgs, detachFlagsSpec);
        telemetry.trackCliArgumentClient(detachParsedArgs.args[0]);
        telemetry.trackCliOptionProject(detachParsedArgs.flags['--project']);
        telemetry.trackCliOptionConfirmName(
          detachParsedArgs.flags['--confirm-name']
        );
        telemetry.trackCliFlagYes(detachParsedArgs.flags['--yes']);
        telemetry.trackCliOptionFormat(detachParsedArgs.flags['--format']);
        return await detach(
          client,
          detachParsedArgs.args,
          detachParsedArgs.flags
        );
      }
      case 'delete': {
        if (needHelp) {
          telemetry.trackCliFlagHelp('connect', subcommandOriginal);
          printHelp(removeSubcommand);
          return 0;
        }
        telemetry.trackCliSubcommandDelete(subcommandOriginal);
        if (subcommandOriginal === 'remove') {
          warnDeprecatedSubcommand(client, 'connect remove', 'connect delete');
        }

        const removeFlagsSpec = getFlagsSpecification(removeSubcommand.options);
        const removeParsedArgs = parseArguments(subArgs, removeFlagsSpec);
        telemetry.trackCliArgumentClient(removeParsedArgs.args[0]);
        telemetry.trackCliOptionConfirmName(
          removeParsedArgs.flags['--confirm-name']
        );
        telemetry.trackCliOptionEffectsDigest(
          removeParsedArgs.flags['--effects-digest']
        );
        telemetry.trackCliFlagYes(removeParsedArgs.flags['--yes']);
        telemetry.trackCliFlagDisconnectAll(
          removeParsedArgs.flags['--disconnect-all']
        );
        telemetry.trackCliOptionFormat(removeParsedArgs.flags['--format']);
        return await remove(
          client,
          removeParsedArgs.args,
          removeParsedArgs.flags
        );
      }
      case 'revoke-tokens': {
        if (needHelp) {
          telemetry.trackCliFlagHelp('connect', subcommandOriginal);
          printHelp(revokeTokensSubcommand);
          return 0;
        }
        telemetry.trackCliSubcommandRevokeTokens(subcommandOriginal);

        const revokeTokensFlagsSpec = getFlagsSpecification(
          revokeTokensSubcommand.options
        );
        const revokeTokensParsedArgs = parseArguments(
          subArgs,
          revokeTokensFlagsSpec
        );
        telemetry.trackCliArgumentId(revokeTokensParsedArgs.args[0]);
        telemetry.trackCliFlagMyTokens(
          revokeTokensParsedArgs.flags['--my-tokens']
        );
        telemetry.trackCliFlagAllTokens(
          revokeTokensParsedArgs.flags['--all-tokens']
        );
        telemetry.trackCliOptionConfirmName(
          revokeTokensParsedArgs.flags['--confirm-name']
        );
        telemetry.trackCliOptionEffectsDigest(
          revokeTokensParsedArgs.flags['--effects-digest']
        );
        telemetry.trackCliFlagYes(revokeTokensParsedArgs.flags['--yes']);
        telemetry.trackCliOptionFormat(
          revokeTokensParsedArgs.flags['--format']
        );
        return await revokeTokens(
          client,
          revokeTokensParsedArgs.args,
          revokeTokensParsedArgs.flags
        );
      }
      case 'contacts': {
        telemetry.trackCliSubcommandContacts(subcommandOriginal);
        return await contacts(client);
      }
      case 'requests': {
        telemetry.trackCliSubcommandRequests(subcommandOriginal);
        return await requests(client, subArgs, needHelp);
      }
      case 'open': {
        if (needHelp) {
          telemetry.trackCliFlagHelp('connect', subcommandOriginal);
          printHelp(openSubcommand);
          return 0;
        }
        telemetry.trackCliSubcommandOpen(subcommandOriginal);

        const openFlagsSpec = getFlagsSpecification(openSubcommand.options);
        const openParsedArgs = parseArguments(subArgs, openFlagsSpec);
        telemetry.trackCliOptionFormat(openParsedArgs.flags['--format']);
        return await openClient(
          client,
          openParsedArgs.args,
          openParsedArgs.flags
        );
      }
      default: {
        // `requests` is hidden until connector requests are broadly available.
        const validSubcommands = Object.keys(COMMAND_CONFIG)
          .filter(name => name !== 'requests')
          .join(' | ');
        const missingSubcommand = subArgs.length === 0;
        const message = missingSubcommand
          ? `Please specify a valid subcommand: ${validSubcommands}`
          : `Unknown subcommand "${subArgs[0]}". Valid subcommands: ${validSubcommands}`;

        outputAgentError(
          client,
          {
            status: 'error',
            reason: missingSubcommand
              ? AGENT_REASON.MISSING_ARGUMENTS
              : AGENT_REASON.INVALID_ARGUMENTS,
            message,
            next: [
              {
                command: buildCommandWithGlobalFlags(
                  client.argv,
                  'connect --help',
                  packageName,
                  { prependGlobalFlags: true }
                ),
                when: 'Show all connect subcommands and options',
              },
            ],
          },
          2
        );
        output.error(message);
        return 2;
      }
    }
  } catch (err) {
    printError(err, client);
    return isArgumentError(err) ? 2 : 1;
  }
}

/**
 * The service positional in a `create … --help` invocation. Parses
 * permissively so `--help` and any typo'd flag stay harmless, and so a flag
 * value (`--name my-bot`) is never mistaken for the service. Returns
 * no service when there is no positional, which prints static help.
 */
function findCreateHelpInput(subArgs: string[]): {
  service?: string;
  connectionMethod?: string;
  json?: boolean;
} {
  try {
    const { args, flags } = parseArguments(
      normalizeCreateDataArgs(subArgs),
      getFlagsSpecification(createSubcommand.options),
      { permissive: true }
    );
    return {
      service: args.find(arg => !arg.startsWith('-')),
      connectionMethod: flags['--connection-method'],
      json: flags['--json'] === true || flags['--format'] === 'json',
    };
    /* c8 ignore next 4 -- permissive parsing has no known throwing input */
  } catch {
    return {};
  }
}

function normalizeCreateDataArgs(args: string[]): string[] {
  const normalized: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    normalized.push(arg);

    if (arg === '--data') {
      const next = args[i + 1];
      if (next === undefined || next.startsWith('-')) {
        normalized.push('');
      }
    }
  }
  return normalized;
}
