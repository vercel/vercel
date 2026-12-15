import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { keepSubcommand } from '../../../../commands/project/command';

export class ProjectKeepTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof keepSubcommand>
{
  trackCliArgumentProject(value: string | undefined) {
    if (value) {
      this.trackCliArgument({
        arg: 'project',
        value: this.redactedValue,
      });
    }
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}
