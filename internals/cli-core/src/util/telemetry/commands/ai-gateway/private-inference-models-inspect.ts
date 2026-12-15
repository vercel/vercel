import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { privateInferenceModelsInspectSubcommand } from '../../../../commands/ai-gateway/command';

export class AiGatewayPrivateInferenceModelsInspectTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof privateInferenceModelsInspectSubcommand>
{
  trackCliArgumentSlug(slug: string | undefined) {
    if (slug) {
      this.trackCliArgument({ arg: 'slug', value: this.redactedValue });
    }
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}
