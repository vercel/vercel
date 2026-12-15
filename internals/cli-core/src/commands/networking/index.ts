import type Client from '../../util/client';
import { parseArguments, takeCommand } from '../../util/get-args';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import getSubcommand from '../../util/get-subcommand';
import { getCommandAliases } from '..';
import { jsonNextStep, startJsonOutput } from '../../util/json-output';
import didYouMean from '../../util/did-you-mean';
import { packageName } from '../../util/pkg-name';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { NetworkingTelemetryClient } from '../../util/telemetry/commands/networking';
import { privateLinkCommand } from './command';
import {
  ENDPOINT_OPERATIONS,
  PrivateLinkError,
  validate,
  type Action,
  type Flags,
} from './shared';
import { reportError, type ErrorContext } from './errors';
import { resolveTarget } from './target';
import { safeSelector } from './next-steps';
import { resolveCommandMode } from './mode';
import showContext from './context';
import create, { collectCreateInputs, requireCreateInputs } from './create';
import deleteEndpoint from './delete';
import inspect from './inspect';
import list from './list';
import update from './update';

const routingFlags = getFlagsSpecification(
  privateLinkCommand.subcommands.flatMap(command => [...command.options])
);

function unknownCommand(
  client: Client,
  path: string[],
  segment: string | undefined,
  commands: string[]
): PrivateLinkError {
  const group = [packageName, ...path].join(' ');
  const suggestion = segment && didYouMean(segment, commands, 0.7);
  const message = segment
    ? `Unknown command ${safeSelector(segment, '<COMMAND>')} for ${group}.${suggestion ? ` Did you mean ${suggestion}?` : ''}`
    : `Missing command for ${group}.`;

  return new PrivateLinkError(message, {
    reason: segment
      ? AGENT_REASON.UNKNOWN_COMMAND
      : AGENT_REASON.MISSING_COMMAND,
    next: [jsonNextStep(client, [...path, '--help'], 'See all commands')],
  });
}

export default function networking(client: Client): Promise<number> {
  return client.withEscapePromptCancellation(() => runNetworking(client));
}

async function runNetworking(client: Client): Promise<number> {
  const asJson = client.argv.includes('--json');
  const previousInteraction = client.nonInteractive;

  if (asJson) {
    startJsonOutput(client);
  }

  const previousTeam = client.config.currentTeam;
  let errorContext: ErrorContext | undefined;

  try {
    const root = takeCommand(client.argv.slice(2), routingFlags);
    const group = takeCommand(root.args, routingFlags);

    if (group.command !== 'privatelink') {
      throw unknownCommand(client, ['networking'], group.command, [
        privateLinkCommand.name,
      ]);
    }

    const operation = takeCommand(group.args, routingFlags);
    const config = Object.fromEntries(
      privateLinkCommand.subcommands.map(command => [
        command.name,
        getCommandAliases(command),
      ])
    );
    const { subcommand, subcommandOriginal } = getSubcommand(
      operation.command ? [operation.command] : [],
      config
    );
    const command = privateLinkCommand.subcommands.find(
      command => command.name === subcommand
    );

    if (!command) {
      throw unknownCommand(
        client,
        ['networking', 'privatelink'],
        operation.command,
        privateLinkCommand.subcommands.flatMap(command => [
          command.name,
          ...command.aliases,
        ])
      );
    }

    const parsed = parseArguments(
      operation.args,
      getFlagsSpecification(command.options)
    );
    const flags: Flags = parsed.flags;
    const settings = validate(command.name, parsed.args, flags);

    errorContext = {
      operation: command.name,
      endpointId: ENDPOINT_OPERATIONS.has(command.name)
        ? parsed.args[0]
        : undefined,
    };

    new NetworkingTelemetryClient({
      opts: { store: client.telemetryEventStore },
    }).trackOperation(command.name, subcommandOriginal, parsed.args[0], flags);

    const mode = resolveCommandMode(client, flags);

    const context: ErrorContext = errorContext;
    const resolveAction = async (): Promise<Action> => {
      context.target = await resolveTarget(client, flags);

      return { client, target: context.target, flags, mode, settings };
    };

    if (command.name === 'create') {
      requireCreateInputs(parsed.args[0], flags, mode.interactive);

      const action = await resolveAction();

      return await create(
        action,
        await collectCreateInputs(action, parsed.args[0])
      );
    }

    const action = await resolveAction();

    switch (command.name) {
      case 'context':
        return await showContext(action);
      case 'list':
        return await list(action);
      case 'inspect':
        return await inspect(action, parsed.args[0]);
      case 'update':
        return await update(action, parsed.args[0]);
      case 'delete':
        return await deleteEndpoint(action, parsed.args[0]);
    }
  } catch (error) {
    return reportError(client, error, asJson, errorContext);
  } finally {
    client.nonInteractive = previousInteraction;
    client.config.currentTeam = previousTeam;
  }
}
