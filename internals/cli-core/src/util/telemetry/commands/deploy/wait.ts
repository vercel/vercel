import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { waitSubcommand } from '../../../../commands/deploy/command';

export class DeployWaitTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof waitSubcommand>
{
  trackCliArgumentDeployment(value: string | undefined) {
    if (value) {
      this.trackCliArgument({ arg: 'deployment', value: this.redactedValue });
    }
  }

  trackCliOptionTimeout(value: string | undefined) {
    if (value) {
      this.trackCliOption({ option: 'timeout', value: this.redactedValue });
    }
  }

  trackCliFlagJson(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('json');
    }
  }
}
