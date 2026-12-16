import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { privateInferenceProvidersDeleteSubcommand } from '../../../../commands/ai-gateway/command';

export class AiGatewayPrivateInferenceProvidersDeleteTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof privateInferenceProvidersDeleteSubcommand>
{
  trackCliArgumentSlug(slug: string | undefined) {
    if (slug) {
      this.trackCliArgument({ arg: 'slug', value: this.redactedValue });
    }
  }

  trackCliFlagWithModels(withModels: boolean | undefined) {
    if (withModels) {
      this.trackCliFlag('with-models');
    }
  }

  trackCliOptionConfirmName(name: string | undefined) {
    this.trackRedactedCliOption('confirm-name', name);
  }

  trackCliFlagYes(yes: boolean | undefined) {
    if (yes) {
      this.trackCliFlag('yes');
    }
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}
