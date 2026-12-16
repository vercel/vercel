import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { privateInferenceSubcommand } from '../../../../commands/ai-gateway/command';

export class AiGatewayPrivateInferenceOverviewTelemetryClient
  extends TelemetryClient
  implements
    Pick<
      TelemetryMethods<typeof privateInferenceSubcommand>,
      'trackCliFlagJson'
    >
{
  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}
