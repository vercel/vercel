import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { routersCustomListSubcommand } from '../../../../commands/ai-gateway/command';

export class AiGatewayRoutersCustomListTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof routersCustomListSubcommand>
{
  trackCliOptionLimit(limit: number | undefined) {
    if (limit !== undefined) {
      this.trackCliOption({ option: 'limit', value: String(limit) });
    }
  }

  trackCliOptionNext(next: string | undefined) {
    if (next) {
      this.trackCliOption({ option: 'next', value: this.redactedValue });
    }
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}
