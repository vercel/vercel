import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { routersAutoUpdateSubcommand } from '../../../../commands/ai-gateway/command';

export class AiGatewayRoutersAutoUpdateTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof routersAutoUpdateSubcommand>
{
  trackCliArgumentRouter(router: string | undefined) {
    if (router) {
      this.trackCliArgument({ arg: 'router', value: this.redactedValue });
    }
  }

  trackCliOptionModel(models: string[] | undefined) {
    this.trackRedacted('model', models?.length);
  }

  trackCliOptionAddModel(models: string[] | undefined) {
    this.trackRedacted('add-model', models?.length);
  }

  trackCliOptionRemoveModel(models: string[] | undefined) {
    this.trackRedacted('remove-model', models?.length);
  }

  trackCliOptionDecisionModel(model: string | undefined) {
    this.trackRedacted('decision-model', model);
  }

  trackCliOptionPreference(preference: string | undefined) {
    this.trackRedacted('preference', preference);
  }

  trackCliOptionTierDescriptions(file: string | undefined) {
    this.trackRedacted('tier-descriptions', file);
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

  private trackRedacted(option: string, value: unknown) {
    if (value) {
      this.trackCliOption({ option, value: this.redactedValue });
    }
  }
}
