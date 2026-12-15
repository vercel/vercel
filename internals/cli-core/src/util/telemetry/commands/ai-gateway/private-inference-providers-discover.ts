import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { privateInferenceProvidersDiscoverSubcommand } from '../../../../commands/ai-gateway/command';

export class AiGatewayPrivateInferenceProvidersDiscoverTelemetryClient
  extends TelemetryClient
  implements
    TelemetryMethods<typeof privateInferenceProvidersDiscoverSubcommand>
{
  trackCliArgumentSlug(slug: string | undefined) {
    if (slug) {
      this.trackCliArgument({ arg: 'slug', value: this.redactedValue });
    }
  }

  trackCliOptionQuery(query: string | undefined) {
    if (query) {
      this.trackCliOption({ option: 'query', value: this.redactedValue });
    }
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}
