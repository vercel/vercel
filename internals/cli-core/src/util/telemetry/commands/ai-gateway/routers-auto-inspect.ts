import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { routersAutoInspectSubcommand } from '../../../../commands/ai-gateway/command';

export class AiGatewayRoutersAutoInspectTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof routersAutoInspectSubcommand>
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
