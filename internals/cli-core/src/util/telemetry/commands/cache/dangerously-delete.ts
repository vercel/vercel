import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { dangerouslyDeleteSubcommand } from '../../../../commands/cache/command';

export class CacheDangerouslyDeleteTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof dangerouslyDeleteSubcommand>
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

  trackCliOptionTag(tag: string | undefined) {
    if (tag) {
      this.trackCliOption({
        option: 'tag',
        value: tag,
      });
    }
  }

  trackCliOptionSrcimg(srcimg: string | undefined) {
    if (srcimg) {
      this.trackCliOption({
        option: 'srcimg',
        value: srcimg,
      });
    }
  }

  trackCliOptionRevalidationDeadlineSeconds(seconds: number | undefined) {
    if (seconds) {
      this.trackCliOption({
        option: 'revalidation-deadline-seconds',
        value: seconds?.toString(),
      });
    }
  }
}
