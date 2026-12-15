import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { routersSubcommand } from '../../../../commands/ai-gateway/command';

export class AiGatewayRoutersTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof routersSubcommand>
{
  trackCliSubcommandAuto(actual: string) {
    this.trackCliSubcommand({ subcommand: 'auto', value: actual });
  }

  trackCliSubcommandCustom(actual: string) {
    this.trackCliSubcommand({ subcommand: 'custom', value: actual });
  }
}
