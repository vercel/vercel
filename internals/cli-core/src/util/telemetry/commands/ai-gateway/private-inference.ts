import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { privateInferenceSubcommand } from '../../../../commands/ai-gateway/command';

export class AiGatewayPrivateInferenceTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof privateInferenceSubcommand>
{
  trackCliSubcommandProviders(actual: string) {
    this.trackCliSubcommand({ subcommand: 'providers', value: actual });
  }

  trackCliSubcommandModels(actual: string) {
    this.trackCliSubcommand({ subcommand: 'models', value: actual });
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}
