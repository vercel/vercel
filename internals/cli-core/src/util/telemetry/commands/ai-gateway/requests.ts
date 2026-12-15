import type { TelemetryMethods } from '../../types';
import type { requestsSubcommand } from '../../../../commands/ai-gateway/command';
import { AiGatewayRequestsListTelemetryClient } from './requests-list';

export class AiGatewayRequestsTelemetryClient
  extends AiGatewayRequestsListTelemetryClient
  implements TelemetryMethods<typeof requestsSubcommand>
{
  trackCliSubcommandList(actual: string) {
    this.trackCliSubcommand({ subcommand: 'list', value: actual });
  }

  trackCliSubcommandInspect(actual: string) {
    this.trackCliSubcommand({ subcommand: 'inspect', value: actual });
  }
}
