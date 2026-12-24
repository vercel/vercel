import type Client from '../../util/client';
import { parseArguments } from '../../util/get-args';
import getSubcommand from '../../util/get-subcommand';
import { printError } from '../../util/error';
import apiKeys from './api-keys';
import budgets from './budgets';
import rules from './rules';
import virtualModels from './virtual-models';
import privateInference from './private-inference';
import routers from './routers';
import codingAgents from './coding-agents';
import setup from './coding-agents-setup';
import models from './models';
import leaderboard from './leaderboard';
import requests from './requests';
import sessions from './sessions';
import {
  aiGatewayCommand,
  apiKeysSubcommand,
  budgetsSubcommand,
  rulesSubcommand,
  virtualModelsSubcommand,
  privateInferenceSubcommand,
  routersSubcommand,
  codingAgentsSubcommand,
  setupSubcommand,
  modelsSubcommand,
  leaderboardSubcommand,
  requestsSubcommand,
  sessionsSubcommand,
} from './command';
import { help } from '../help';
import { getCommandAliases } from '..';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { AiGatewayTelemetryClient } from '../../util/telemetry/commands/ai-gateway';
import output from '../../output-manager';

const COMMAND_CONFIG = {
  'api-keys': getCommandAliases(apiKeysSubcommand),
  budgets: getCommandAliases(budgetsSubcommand),
  rules: getCommandAliases(rulesSubcommand),
  'virtual-models': getCommandAliases(virtualModelsSubcommand),
  'private-inference': getCommandAliases(privateInferenceSubcommand),
  routers: getCommandAliases(routersSubcommand),
  'coding-agents': getCommandAliases(codingAgentsSubcommand),
  setup: getCommandAliases(setupSubcommand),
  models: getCommandAliases(modelsSubcommand),
  leaderboard: getCommandAliases(leaderboardSubcommand),
  requests: getCommandAliases(requestsSubcommand),
  sessions: getCommandAliases(sessionsSubcommand),
};

export default async function main(client: Client) {
  let parsedArgs;
  const flagsSpecification = getFlagsSpecification(aiGatewayCommand.options);
  try {
    parsedArgs = parseArguments(client.argv.slice(2), flagsSpecification, {
      permissive: true,
    });
  } catch (error) {
    printError(error);
    return 2;
  }

  const telemetry = new AiGatewayTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  const resolved = getSubcommand(parsedArgs.args.slice(1), COMMAND_CONFIG);
  const { args, subcommandOriginal } = resolved;
  const subcommand =
    resolved.subcommand === 'routers' && !routersEnabled()
      ? undefined
      : resolved.subcommand;

  const needHelp = parsedArgs.flags['--help'];

  if (!subcommand && needHelp) {
    telemetry.trackCliFlagHelp('ai-gateway');
    output.print(
      help(aiGatewayCommand, {
        stream: client.stderr,
        columns: client.stderr.columns,
      })
    );
    return 0;
  }

  switch (subcommand) {
    case 'api-keys':
      telemetry.trackCliSubcommandApiKeys(subcommandOriginal);
      return apiKeys(client);
    case 'budgets':
      telemetry.trackCliSubcommandBudgets(subcommandOriginal);
      return budgets(client);
    case 'rules':
      telemetry.trackCliSubcommandRules(subcommandOriginal);
      return rules(client);
    case 'virtual-models':
      telemetry.trackCliSubcommandVirtualModels(subcommandOriginal);
      return virtualModels(client);
    case 'private-inference':
      telemetry.trackCliSubcommandPrivateInference(subcommandOriginal);
      return privateInference(client);
    case 'routers':
      telemetry.trackCliSubcommandRouters(subcommandOriginal);
      return routers(client);
    case 'coding-agents':
      telemetry.trackCliSubcommandCodingAgents(subcommandOriginal);
      return codingAgents(client);
    case 'setup':
      if (needHelp) {
        telemetry.trackCliFlagHelp('ai-gateway', subcommandOriginal);
        output.print(
          help(setupSubcommand, {
            stream: client.stderr,
            parent: aiGatewayCommand,
            columns: client.stderr.columns,
          })
        );
        return 0;
      }
      telemetry.trackCliSubcommandSetup(subcommandOriginal);
      return setup(client, args);
    case 'models':
      telemetry.trackCliSubcommandModels(subcommandOriginal);
      return models(client);
    case 'leaderboard':
      telemetry.trackCliSubcommandLeaderboard(subcommandOriginal);
      return leaderboard(client);
    case 'requests':
      telemetry.trackCliSubcommandRequests(subcommandOriginal);
      return requests(client);
    case 'sessions':
      telemetry.trackCliSubcommandSessions(subcommandOriginal);
      return sessions(client);
    default:
      if (needHelp) {
        telemetry.trackCliFlagHelp('ai-gateway', subcommandOriginal);
        output.print(
          help(aiGatewayCommand, {
            stream: client.stderr,
            columns: client.stderr.columns,
          })
        );
        return 0;
      }
      output.error(
        'Please specify a subcommand. Run `vercel ai-gateway --help` for usage information.'
      );
      return 2;
  }
}

function routersEnabled(): boolean {
  return process.env.__VERCEL_FF_AI_GATEWAY_ROUTERS === '1';
}
