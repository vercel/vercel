import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { routersCustomInspectSubcommand } from '../../../../commands/ai-gateway/command';

export class AiGatewayRoutersCustomInspectTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof routersCustomInspectSubcommand>
{
  trackCliArgumentRouter(router: string | undefined) {
    if (router) {
      this.trackCliArgument({ arg: 'router', value: this.redactedValue });
    }
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}
