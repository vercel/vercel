import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { prepareSubcommand } from '../../../../commands/global-config/command';

export class GlobalConfigPrepareTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof prepareSubcommand>
{
  trackCliOptionOutput(output: string | undefined) {
    if (output) {
      this.trackCliOption({
        option: 'output',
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
