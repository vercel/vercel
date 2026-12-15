import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { sessionsInspectSubcommand } from '../../../../commands/ai-gateway/command';

export class AiGatewaySessionsInspectTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof sessionsInspectSubcommand>
{
  trackCliArgumentSession(sessionId: string | undefined) {
    if (sessionId) {
      this.trackCliArgument({ arg: 'session', value: this.redactedValue });
    }
  }

  trackCliOptionSince(since: string | undefined) {
    this.trackRedactedCliOption('since', since);
  }

  trackCliOptionUntil(until: string | undefined) {
    this.trackRedactedCliOption('until', until);
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}
