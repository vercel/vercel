import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { modelsListSubcommand } from '../../../../commands/ai-gateway/command';

export class AiGatewayModelsListTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof modelsListSubcommand>
{
  trackCliOptionQuery(query: string | undefined) {
    if (query) {
      this.trackCliOption({ option: 'query', value: this.redactedValue });
    }
  }

  trackCliOptionFormat(format: string | undefined) {
    if (format) {
      this.trackCliOption({ option: 'format', value: format });
    }
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }

  trackCliFlagVirtual(virtual: boolean | undefined) {
    if (virtual) {
      this.trackCliFlag('virtual');
    }
  }

  trackCliFlagNoVirtual(noVirtual: boolean | undefined) {
    if (noVirtual) {
      this.trackCliFlag('no-virtual');
    }
  }
}
