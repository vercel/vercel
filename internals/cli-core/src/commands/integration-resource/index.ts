import { getCommandAliases } from '..';
import output from '../../output-manager';
import {
  buildCommandWithGlobalFlags,
  outputAgentError,
} from '../../util/agent-output';
import { AGENT_REASON } from '../../util/agent-output-constants';
import type Client from '../../util/client';
import { quoteShellArg } from '../../util/pagination';
import { parseArguments } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import getInvalidSubcommand from '../../util/get-invalid-subcommand';
import getSubcommand from '../../util/get-subcommand';
import { IntegrationResourceTelemetryClient } from '../../util/telemetry/commands/integration-resource';
import { type Command, help } from '../help';
import { addSubcommand } from '../integration/command';
import {
  claimSubcommand,
  connectSubcommand,
  createThresholdSubcommand,
  disconnectSubcommand,
  inspectSubcommand,
  integrationResourceCommand,
  removeSubcommand,
  secretsRotateSubcommand,
  secretsSubcommand,
  tokenSubcommand,
} from './command';
import { claim } from './claim';
import { connect } from './connect';
import { createThreshold } from './create-threshold';
import { disconnect } from './disconnect';
import { inspect } from './inspect';
import { remove } from './remove-resource';
import { secretsRotate } from './secrets-rotate';
import { token } from './token';
import { warnDeprecatedSubcommand } from '../../util/warn-deprecated-subcommand';

const COMMAND_CONFIG = {
  delete: getCommandAliases(removeSubcommand),
  disconnect: getCommandAliases(disconnectSubcommand),
  connect: getCommandAliases(connectSubcommand),
  'create-threshold': getCommandAliases(createThresholdSubcommand),
  claim: getCommandAliases(claimSubcommand),
  inspect: getCommandAliases(inspectSubcommand),
  token: getCommandAliases(tokenSubcommand),
  secrets: getCommandAliases(secretsSubcommand),
};

const SECRETS_COMMAND_CONFIG = {
  rotate: getCommandAliases(secretsRotateSubcommand),
};

const CREATE_GUESSES = new Set(['create', 'add', 'new']);
const INTEGRATION_SLUG = /^[a-z0-9][a-z0-9-]*(\/[a-z0-9][a-z0-9-]*)?$/i;

/**
 * The `vercel install` command equivalent to a guessed
 * `integration resource create <integration> [options]`. It keeps every
 * install option the caller passed, such as `--no-connect` or
 * `--environment preview`, because dropping one would suggest a broader
 * operation than they asked for. Values are shell-quoted, and the integration
 * must look like a slug. Returns `undefined` when the arguments aren't valid
 * install arguments, so the caller points at install's help instead.
 */
function buildInstallRedirect(args: string[]): string | undefined {
  let parsed;
  try {
    parsed = parseArguments(
      args,
      getFlagsSpecification(addSubcommand.options),
      {
        warnDeprecated: false,
      }
    );
  } catch {
    return undefined;
  }
  const [integration, ...extra] = parsed.args;
  if (
    extra.length > 0 ||
    (integration !== undefined && !INTEGRATION_SLUG.test(integration))
  ) {
    return undefined;
  }
  const flags = parsed.flags as Record<string, unknown>;
  const tokens = ['install', integration ?? '<integration>'];
  for (const option of addSubcommand.options) {
    const name = `--${option.name}`;
    const value = flags[name];
    if (value === undefined || value === false) {
      continue;
    }
    if (value === true) {
      tokens.push(name);
      continue;
    }
    for (const item of Array.isArray(value) ? value : [value]) {
      tokens.push(name, quoteShellArg(String(item)));
    }
  }
  return tokens.join(' ');
}

interface DispatchOptions {
  helpBreadcrumb: string;
  parentForChildHelp: Command;
}

export async function dispatchResourceSubcommand(
  client: Client,
  subArgs: string[],
  needHelp: boolean,
  options: DispatchOptions
): Promise<number> {
  const telemetry = new IntegrationResourceTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  const {
    subcommand,
    subcommandOriginal,
    args: innerArgs,
  } = getSubcommand(subArgs, COMMAND_CONFIG);

  if (!subcommand && needHelp) {
    telemetry.trackCliFlagHelp(options.helpBreadcrumb);
    output.print(
      help(integrationResourceCommand, {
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
        columns: client.stderr.columns,
        parent: options.parentForChildHelp,
      })
    );
  }

  switch (subcommand) {
    case 'create-threshold': {
      if (needHelp) {
        telemetry.trackCliFlagHelp(options.helpBreadcrumb, subcommandOriginal);
        printHelp(createThresholdSubcommand);
        return 0;
      }
      telemetry.trackCliSubcommandCreateThreshold(subcommandOriginal);
      return createThreshold(client, innerArgs);
    }
    case 'delete': {
      if (needHelp) {
        telemetry.trackCliFlagHelp(options.helpBreadcrumb, subcommandOriginal);
        printHelp(removeSubcommand);
        return 0;
      }
      telemetry.trackCliSubcommandDelete(subcommandOriginal);
      if (subcommandOriginal === 'remove') {
        warnDeprecatedSubcommand(
          client,
          `${options.helpBreadcrumb} remove`,
          'integration resource delete'
        );
      }
      return remove(client, innerArgs);
    }
    case 'disconnect': {
      if (needHelp) {
        telemetry.trackCliFlagHelp(options.helpBreadcrumb, subcommandOriginal);
        printHelp(disconnectSubcommand);
        return 0;
      }
      telemetry.trackCliSubcommandDisconnect(subcommandOriginal);
      return disconnect(client, innerArgs);
    }
    case 'connect': {
      if (needHelp) {
        telemetry.trackCliFlagHelp(options.helpBreadcrumb, subcommandOriginal);
        printHelp(connectSubcommand);
        return 0;
      }
      telemetry.trackCliSubcommandConnect(subcommandOriginal);
      return connect(client, innerArgs);
    }
    case 'claim': {
      if (needHelp) {
        telemetry.trackCliFlagHelp(options.helpBreadcrumb, subcommandOriginal);
        printHelp(claimSubcommand);
        return 0;
      }
      telemetry.trackCliSubcommandClaim(subcommandOriginal);
      return claim(client, innerArgs);
    }
    case 'inspect': {
      if (needHelp) {
        telemetry.trackCliFlagHelp(options.helpBreadcrumb, subcommandOriginal);
        printHelp(inspectSubcommand);
        return 0;
      }
      telemetry.trackCliSubcommandInspect(subcommandOriginal);
      if (subcommandOriginal === 'status') {
        warnDeprecatedSubcommand(
          client,
          `${options.helpBreadcrumb} status`,
          'integration resource inspect'
        );
      }
      return inspect(client, innerArgs);
    }
    case 'token': {
      if (needHelp) {
        telemetry.trackCliFlagHelp(options.helpBreadcrumb, subcommandOriginal);
        printHelp(tokenSubcommand);
        return 0;
      }
      telemetry.trackCliSubcommandToken(subcommandOriginal);
      return token(client, innerArgs);
    }
    case 'secrets': {
      telemetry.trackCliSubcommandSecrets(subcommandOriginal);
      const secrets = getSubcommand(innerArgs, SECRETS_COMMAND_CONFIG);
      if (secrets.subcommand !== 'rotate') {
        output.error(getInvalidSubcommand(SECRETS_COMMAND_CONFIG));
        return 2;
      }
      telemetry.trackCliSubcommandRotate(secrets.subcommandOriginal);
      return secretsRotate(client, secrets.args);
    }
    default: {
      // Resources are created by `vercel install`, which also installs the
      // integration. People and agents guess `create` from `delete` next to
      // it, so send them there instead of a list that never mentions install.
      if (CREATE_GUESSES.has(subArgs[0])) {
        const install = buildInstallRedirect(subArgs.slice(1));
        const message = `Resources are created with \`vercel install <integration>\`, not \`vercel ${options.helpBreadcrumb} ${subArgs[0]}\`.`;
        outputAgentError(
          client,
          {
            status: 'error',
            reason: AGENT_REASON.INVALID_ARGUMENTS,
            message,
            next: [
              install
                ? {
                    command: buildCommandWithGlobalFlags(client.argv, install),
                    when: install.includes('<integration>')
                      ? 'create a resource (replace <integration>)'
                      : 'create the resource',
                  }
                : {
                    command: buildCommandWithGlobalFlags(
                      client.argv,
                      'install --help'
                    ),
                    when: 'see the options for creating a resource',
                  },
              {
                command: buildCommandWithGlobalFlags(
                  client.argv,
                  'integration discover'
                ),
                when: 'find integration and product slugs',
              },
            ],
          },
          2
        );
        output.error(message);
        return 2;
      }
      output.error(getInvalidSubcommand(COMMAND_CONFIG));
      return 2;
    }
  }
}

export default async function main(client: Client) {
  const { args, flags } = parseArguments(
    client.argv.slice(2),
    getFlagsSpecification(integrationResourceCommand.options),
    { permissive: true }
  );
  if (args[0] === 'integration-resource' || args[0] === 'ir') {
    warnDeprecatedSubcommand(client, args[0], 'integration resource');
  }
  return dispatchResourceSubcommand(client, args.slice(1), !!flags['--help'], {
    helpBreadcrumb: 'integration-resource',
    parentForChildHelp: integrationResourceCommand,
  });
}
