import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { requestsInspectSubcommand } from '../../../../commands/ai-gateway/command';

export class AiGatewayRequestsInspectTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof requestsInspectSubcommand>
{
  trackCliArgumentRequest(generationId: string | undefined) {
    if (generationId) {
      this.trackCliArgument({
        arg: 'request',
        value: this.redactedValue,
      });
    }
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}
