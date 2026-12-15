import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { privateInferenceModelsUpdateSubcommand } from '../../../../commands/ai-gateway/command';
import { MODEL_TYPES } from '../../../ai-gateway/private-inference';

export class AiGatewayPrivateInferenceModelsUpdateTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof privateInferenceModelsUpdateSubcommand>
{
  trackCliArgumentSlug(slug: string | undefined) {
    if (slug) this.trackCliArgument({ arg: 'slug', value: this.redactedValue });
  }

  trackCliOptionProvider(provider: string | undefined) {
    this.trackRedactedCliOption('provider', provider);
  }

  trackCliOptionApiModel(apiModel: string | undefined) {
    this.trackRedactedCliOption('api-model', apiModel);
  }

  trackCliOptionName(name: string | undefined) {
    this.trackRedactedCliOption('name', name);
  }

  trackCliOptionType(type: string | undefined) {
    if (type && (MODEL_TYPES as readonly string[]).includes(type)) {
      this.trackCliOption({ option: 'type', value: type });
    } else {
      this.trackRedactedCliOption('type', type);
    }
  }

  trackCliOptionDescription(description: string | undefined) {
    if (description !== undefined) {
      this.trackCliOption({ option: 'description', value: this.redactedValue });
    }
  }

  trackCliOptionContextWindow(contextWindow: number | undefined) {
    this.trackRedactedCliOption('context-window', contextWindow?.toString());
  }

  trackCliOptionMaxTokens(maxTokens: number | undefined) {
    this.trackRedactedCliOption('max-tokens', maxTokens?.toString());
  }

  trackCliOptionCapability(capabilities: string[] | undefined) {
    this.trackRedactedCliOption(
      'capability',
      capabilities && String(capabilities.length)
    );
  }

  trackCliFlagNoCapability(noCapability: boolean | undefined) {
    if (noCapability) this.trackCliFlag('no-capability');
  }

  trackCliOptionLabel(labels: string[] | undefined) {
    this.trackRedactedCliOption('label', labels && String(labels.length));
  }

  trackCliFlagNoLabel(noLabel: boolean | undefined) {
    if (noLabel) this.trackCliFlag('no-label');
  }

  trackCliFlagEnable(enable: boolean | undefined) {
    if (enable) this.trackCliFlag('enable');
  }

  trackCliFlagNoEnable(noEnable: boolean | undefined) {
    if (noEnable) this.trackCliFlag('no-enable');
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) this.trackCliFlag('json');
  }
}
