import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { prepareSubcommand } from '../../../../commands/flags/command';

export class FlagsPrepareTelemetryClient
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
}
