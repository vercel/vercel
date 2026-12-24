import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { routersAutoCreateSubcommand } from '../../../../commands/ai-gateway/command';

export class AiGatewayRoutersAutoCreateTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof routersAutoCreateSubcommand>
{
  trackCliArgumentName(name: string | undefined) {
    if (name) {
      this.trackCliArgument({ arg: 'name', value: this.redactedValue });
    }
  }

  trackCliOptionModel(models: string[] | undefined) {
    if (models?.length) {
      this.trackCliOption({ option: 'model', value: this.redactedValue });
    }
  }

  trackCliOptionDecisionModel(model: string | undefined) {
    if (model) {
      this.trackCliOption({
        option: 'decision-model',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionPreference(preference: string | undefined) {
    if (preference) {
      this.trackCliOption({ option: 'preference', value: this.redactedValue });
    }
  }

  trackCliOptionTierDescriptions(file: string | undefined) {
    if (file) {
      this.trackCliOption({
        option: 'tier-descriptions',
        value: this.redactedValue,
      });
    }
  }

  trackCliFlagNoTierDescriptions(flag: boolean | undefined) {
    if (flag) {
      this.trackCliFlag('no-tier-descriptions');
    }
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}
