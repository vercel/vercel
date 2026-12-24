import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { purgeSubcommand } from '../../../../commands/cache/command';

export class CachePurgeTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof purgeSubcommand>
{
  trackCliFlagYes(yes: boolean | undefined) {
    if (yes) {
      this.trackCliFlag('yes');
    }
  }

  trackCliOptionConfirmName(name: string | undefined) {
    this.trackRedactedCliOption('confirm-name', name);
  }

  trackCliOptionEffectsDigest(digest: string | undefined) {
    this.trackRedactedCliOption('effects-digest', digest);
  }

  trackCliOptionType(type: string | undefined) {
    if (type) {
      this.trackCliOption({
        option: 'type',
        value: type,
      });
    }
  }
}
