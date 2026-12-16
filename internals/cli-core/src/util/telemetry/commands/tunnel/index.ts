import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { tunnelCommand } from '../../../../commands/tunnel/command';

export class TunnelTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof tunnelCommand>
{
  trackCliOptionPort(port: number | undefined) {
    if (port !== undefined) {
      this.trackCliOption({ option: 'port', value: this.redactedValue });
    }
  }

  trackCliOptionName(name: string | undefined) {
    if (name !== undefined) {
      this.trackCliOption({ option: 'name', value: this.redactedValue });
    }
  }

  trackCliOptionProject(project: string | undefined) {
    if (project) {
      this.trackCliOption({ option: 'project', value: this.redactedValue });
    }
  }

  trackCliFlagYes(yes: boolean | undefined) {
    if (yes) {
      this.trackCliFlag('yes');
    }
  }
}
