import { TelemetryClient } from '../..';
import type { setTtlSubcommand } from '../../../../commands/blob/command';
import type { TelemetryMethods } from '../../types';

export class BlobSetTtlTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof setTtlSubcommand>
{
  trackCliArgumentUrlsOrPathnames(value: string[]) {
    if (value.length > 0) {
      this.trackCliArgument({
        arg: 'urlsOrPathnames',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionTtlDays(value: number | undefined) {
    if (value !== undefined) {
      this.trackCliOption({
        option: 'ttl-days',
        value: String(value),
      });
    }
  }

  trackCliFlagClearTtl(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('clear-ttl');
    }
  }

  trackCliFlagJson(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('json');
    }
  }

  trackCliFlagYes(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('yes');
    }
  }
}
