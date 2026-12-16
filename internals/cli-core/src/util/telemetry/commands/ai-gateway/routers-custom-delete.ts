import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { routersCustomDeleteSubcommand } from '../../../../commands/ai-gateway/command';

export class AiGatewayRoutersCustomDeleteTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof routersCustomDeleteSubcommand>
{
  trackCliArgumentRouter(router: string | undefined) {
    if (router) {
      this.trackCliArgument({ arg: 'router', value: this.redactedValue });
    }
  }

  trackCliOptionConfirmName(name: string | undefined) {
    this.trackRedactedCliOption('confirm-name', name);
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}
