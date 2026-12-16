import type { TelemetryMethods } from '../../types';
import type { sessionsSubcommand } from '../../../../commands/ai-gateway/command';
import { AiGatewaySessionsListTelemetryClient } from './sessions-list';

export class AiGatewaySessionsTelemetryClient
  extends AiGatewaySessionsListTelemetryClient
  implements TelemetryMethods<typeof sessionsSubcommand>
{
  trackCliSubcommandList(actual: string) {
    this.trackCliSubcommand({ subcommand: 'list', value: actual });
  }

  trackCliSubcommandInspect(actual: string) {
    this.trackCliSubcommand({ subcommand: 'inspect', value: actual });
  }
}
