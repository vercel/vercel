import { TelemetryClient } from '../..';
import type { emptyStoreSubcommand } from '../../../../commands/blob/command';
import type { TelemetryMethods } from '../../types';

export class BlobEmptyStoreTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof emptyStoreSubcommand>
{
  trackCliOptionConfirmName(name: string | undefined) {
    this.trackRedactedCliOption('confirm-name', name);
  }

  trackCliFlagYes(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('yes');
    }
  }
}
