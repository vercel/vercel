import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { requestsListSubcommand } from '../../../../commands/ai-gateway/command';

export class AiGatewayRequestsListTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof requestsListSubcommand>
{
  private redacted = (option: string) => (value?: string | string[] | number) =>
    this.trackRedactedCliOption(option, value?.toString());

  trackCliOptionSince = this.redacted('since');
  trackCliOptionUntil = this.redacted('until');
  trackCliOptionEnvironment = this.redacted('environment');
  trackCliOptionModel = this.redacted('model');
  trackCliOptionProvider = this.redacted('provider');
  trackCliOptionKey = this.redacted('key');
  trackCliOptionStatus = this.redacted('status');
  trackCliOptionSession = this.redacted('session');
  trackCliOptionAgent = this.redacted('agent');
  trackCliOptionAuthMethod = this.redacted('auth-method');
  trackCliOptionUser = this.redacted('user');
  trackCliOptionOrder = this.redacted('order');
  trackCliOptionNext = this.redacted('next');
  trackCliOptionLimit = this.redacted('limit');

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}
