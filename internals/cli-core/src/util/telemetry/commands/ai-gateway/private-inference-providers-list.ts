import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { privateInferenceProvidersListSubcommand } from '../../../../commands/ai-gateway/command';

export class AiGatewayPrivateInferenceProvidersListTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof privateInferenceProvidersListSubcommand>
{
  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}
