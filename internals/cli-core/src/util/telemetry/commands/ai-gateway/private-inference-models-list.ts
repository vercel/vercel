import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { privateInferenceModelsListSubcommand } from '../../../../commands/ai-gateway/command';

export class AiGatewayPrivateInferenceModelsListTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof privateInferenceModelsListSubcommand>
{
  trackCliOptionProvider(provider: string | undefined) {
    if (provider) {
      this.trackCliOption({ option: 'provider', value: this.redactedValue });
    }
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}
