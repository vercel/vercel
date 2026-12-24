import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { routersCustomUpdateSubcommand } from '../../../../commands/ai-gateway/command';

export class AiGatewayRoutersCustomUpdateTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof routersCustomUpdateSubcommand>
{
  trackCliArgumentRouter(router: string | undefined) {
    if (router) {
      this.trackCliArgument({ arg: 'router', value: this.redactedValue });
    }
  }

  trackCliOptionModel(models: string[] | undefined) {
    this.trackRedactedCliOption('model', models?.[0]);
  }

  trackCliOptionAddModel(models: string[] | undefined) {
    this.trackRedactedCliOption('add-model', models?.[0]);
  }

  trackCliOptionRemoveModel(models: string[] | undefined) {
    this.trackRedactedCliOption('remove-model', models?.[0]);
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

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}
