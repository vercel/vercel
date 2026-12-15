import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { budgetsRemoveSubcommand } from '../../../../commands/ai-gateway/command';

export class AiGatewayBudgetsRemoveTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof budgetsRemoveSubcommand>
{
  trackCliArgumentScope(scope: string | undefined) {
    if (scope) {
      this.trackCliArgument({ arg: 'scope', value: scope });
    }
  }

  trackCliArgumentName(name: string | undefined) {
    if (name) {
      this.trackCliArgument({ arg: 'name', value: this.redactedValue });
    }
  }

  trackCliOptionConfirmName(name: string | undefined) {
    this.trackRedactedCliOption('confirm-name', name);
  }

  trackCliFlagYes(yes: boolean | undefined) {
    if (yes) {
      this.trackCliFlag('yes');
    }
  }

  trackCliOptionMessage(message: string | undefined) {
    if (message !== undefined) {
      this.trackCliOption({ option: 'message', value: this.redactedValue });
    }
  }

  trackCliFlagDefault(defaultValue: boolean | undefined) {
    if (defaultValue) {
      this.trackCliFlag('default');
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
}
