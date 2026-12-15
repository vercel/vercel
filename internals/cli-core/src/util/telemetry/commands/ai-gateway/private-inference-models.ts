import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { privateInferenceModelsSubcommand } from '../../../../commands/ai-gateway/command';

export class AiGatewayPrivateInferenceModelsTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof privateInferenceModelsSubcommand>
{
  trackCliSubcommandList(actual: string) {
    this.trackCliSubcommand({ subcommand: 'list', value: actual });
  }

  trackCliSubcommandInspect(actual: string) {
    this.trackCliSubcommand({ subcommand: 'inspect', value: actual });
  }

  trackCliSubcommandCreate(actual: string) {
    this.trackCliSubcommand({ subcommand: 'create', value: actual });
  }

  trackCliSubcommandUpdate(actual: string) {
    this.trackCliSubcommand({ subcommand: 'update', value: actual });
  }

  trackCliSubcommandDelete(actual: string) {
    this.trackCliSubcommand({ subcommand: 'delete', value: actual });
  }

  trackCliOptionProvider(provider: string | undefined) {
    if (provider) {
      this.trackCliOption({ option: 'provider', value: this.redactedValue });
    }
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}
