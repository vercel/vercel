import { TelemetryClient } from '../..';
import { CONNECTION_TYPES } from '../../../ai-gateway/private-inference';
import type { ProviderFlags } from '../../../ai-gateway/private-inference-provider-write';

/** Records each option used, like drains; values are redacted unless a known type. */
export class AiGatewayPrivateInferenceProvidersUpdateTelemetryClient extends TelemetryClient {
  trackInput(slug: string | undefined, flags: ProviderFlags) {
    if (slug) {
      this.trackCliArgument({ arg: 'slug', value: this.redactedValue });
    }
    for (const [flag, value] of Object.entries(flags)) {
      const option = flag.slice(2);
      if (value === true) {
        this.trackCliFlag(option);
      } else if (typeof value === 'string') {
        const known =
          option === 'connection-type' &&
          (CONNECTION_TYPES as readonly string[]).includes(value);
        this.trackCliOption({
          option,
          value: known ? value : this.redactedValue,
        });
      }
    }
  }
}
