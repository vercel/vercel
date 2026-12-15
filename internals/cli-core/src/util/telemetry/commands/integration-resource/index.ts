import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { integrationResourceCommand } from '../../../../commands/integration-resource/command';

export class IntegrationResourceTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof integrationResourceCommand>
{
  trackCliSubcommandCreateThreshold(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'create-threshold',
      value: actual,
    });
  }

  trackCliSubcommandDelete(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'delete',
      value: actual,
    });
  }

  trackCliSubcommandDisconnect(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'disconnect',
      value: actual,
    });
  }

  trackCliSubcommandClaim(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'claim',
      value: actual,
    });
  }

  trackCliSubcommandConnect(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'connect',
      value: actual,
    });
  }

  trackCliSubcommandInspect(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'inspect',
      value: actual,
    });
  }

  trackCliSubcommandToken(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'token',
      value: actual,
    });
  }

  trackCliSubcommandSecrets(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'secrets',
      value: actual,
    });
  }

  trackCliSubcommandRotate(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'rotate',
      value: actual,
    });
  }
}
