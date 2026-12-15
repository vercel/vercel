import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { tokensSubcommand } from '../../../../commands/global-config/command';

export class GlobalConfigTokensTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof tokensSubcommand>
{
  trackCliArgumentIdOrSlug(value: string | undefined) {
    this.trackCliArgument({ arg: 'id-or-slug', value });
  }

  trackCliOptionAdd(value: string | undefined) {
    if (value) {
      this.trackCliOption({ option: 'add', value: this.redactedValue });
    }
  }

  trackCliOptionRemove(values: string[] | undefined) {
    if (values?.length) {
      this.trackCliOption({
        option: 'remove',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionConfirmName(names: string[] | undefined) {
    if (names?.length) {
      this.trackCliOption({
        option: 'confirm-name',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionEffectsDigest(digest: string | undefined) {
    this.trackRedactedCliOption('effects-digest', digest);
  }

  trackCliFlagYes(yes: boolean | undefined) {
    if (yes) {
      this.trackCliFlag('yes');
    }
  }

  trackCliOptionFormat(format: string | undefined) {
    if (format) {
      this.trackCliOption({
        option: 'format',
        value: format,
      });
    }
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}
