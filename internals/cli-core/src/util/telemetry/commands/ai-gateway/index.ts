import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { aiGatewayCommand } from '../../../../commands/ai-gateway/command';

export class AiGatewayTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof aiGatewayCommand>
{
  trackCliSubcommandApiKeys(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'api-keys',
      value: actual,
    });
  }

  trackCliSubcommandBudgets(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'budgets',
      value: actual,
    });
  }

  trackCliSubcommandRules(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'rules',
      value: actual,
    });
  }

  trackCliSubcommandVirtualModels(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'virtual-models',
      value: actual,
    });
  }

  trackCliSubcommandPrivateInference(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'private-inference',
      value: actual,
    });
  }

  trackCliSubcommandRouters(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'routers',
      value: actual,
    });
  }

  trackCliSubcommandCodingAgents(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'coding-agents',
      value: actual,
    });
  }

  trackCliSubcommandSetup(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'setup',
      value: actual,
    });
  }

  trackCliSubcommandModels(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'models',
      value: actual,
    });
  }

  trackCliSubcommandLeaderboard(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'leaderboard',
      value: actual,
    });
  }

  trackCliSubcommandRequests(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'requests',
      value: actual,
    });
  }

  trackCliSubcommandSessions(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'sessions',
      value: actual,
    });
  }
}
