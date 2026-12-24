import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { routersCustomCreateSubcommand } from '../../../../commands/ai-gateway/command';

export class AiGatewayRoutersCustomCreateTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof routersCustomCreateSubcommand>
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

  trackCliOptionSelector(selector: string | undefined) {
    this.trackRedactedCliOption('selector', selector);
  }

  trackCliOptionDisplayName(name: string | undefined) {
    this.trackRedactedCliOption('display-name', name);
  }

  trackCliOptionDescription(description: string | undefined) {
    this.trackRedactedCliOption('description', description);
  }

  trackCliOptionHas(capabilities: string[] | undefined) {
    if (capabilities?.length) {
      this.trackCliOption({ option: 'has', value: this.redactedValue });
    }
  }

  trackCliFlagZeroDataRetention(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('zero-data-retention');
    }
  }

  trackCliFlagDisallowPromptTraining(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('disallow-prompt-training');
    }
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}
