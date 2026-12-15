import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { tokenSubcommand } from '../../../../commands/integration-resource/command';

export class IntegrationResourceTokenTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof tokenSubcommand>
{
  trackCliArgumentResource(v: string | undefined) {
    if (v) {
      this.trackCliArgument({
        arg: 'resource',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionRole(v: string | undefined) {
    if (v) {
      this.trackCliOption({
        option: 'role',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionProject(v: string | undefined) {
    if (v) {
      this.trackCliOption({
        option: 'project',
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
