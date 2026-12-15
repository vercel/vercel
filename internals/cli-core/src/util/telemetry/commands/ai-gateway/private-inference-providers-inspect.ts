import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { privateInferenceProvidersInspectSubcommand } from '../../../../commands/ai-gateway/command';

export class AiGatewayPrivateInferenceProvidersInspectTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof privateInferenceProvidersInspectSubcommand>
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
