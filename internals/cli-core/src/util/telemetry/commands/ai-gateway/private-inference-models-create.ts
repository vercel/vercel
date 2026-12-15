import { TelemetryClient } from '../..';
import { MODEL_TYPES } from '../../../ai-gateway/private-inference';

export class AiGatewayPrivateInferenceModelsCreateTelemetryClient extends TelemetryClient {
  trackCliArgumentSlug(slug: string | undefined) {
    this.trackCliArgument({ arg: 'slug', value: slug && this.redactedValue });
  }

  /**
   * Records which options were used. Values are redacted, except a known
   * `--type` and whether one `--api-model` or several were given.
   */
  trackOptions(flags: Record<string, unknown>) {
    for (const [flag, value] of Object.entries(flags)) {
      const option = flag.slice(2);
      if (typeof value === 'boolean') {
        if (value) this.trackCliFlag(option);
      } else if (Array.isArray(value) && option === 'api-model') {
        const count = this.redactedArgumentsLength(value);
        this.trackCliOption({ option, value: count });
      } else if (value !== undefined) {
        const known = (MODEL_TYPES as readonly unknown[]).includes(value);
        const shown = option === 'type' && known ? String(value) : undefined;
        this.trackCliOption({ option, value: shown ?? this.redactedValue });
      }
    }
  }
}
