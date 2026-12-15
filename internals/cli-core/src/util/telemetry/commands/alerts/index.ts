import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import {
  ALERT_VIEWS,
  type alertsCommand,
} from '../../../../commands/alerts/command';
import { BUILT_IN_ALERT_TYPES } from '../../../../commands/monitors/types';
import { parseMuteDuration } from '../../../../commands/alerts/mute-duration';

// Only these alert types are recorded verbatim; any other --type value is
// redacted, since it could be a mistyped secret.
const KNOWN_ALERT_TYPES: ReadonlySet<string> = new Set([
  ...BUILT_IN_ALERT_TYPES,
  'custom_alert',
]);

export class AlertsTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof alertsCommand>
{
  trackCliSubcommandLs(v: string | undefined) {
    if (v) {
      this.trackCliSubcommand({
        subcommand: 'ls',
        value: v,
      });
    }
  }

  trackCliSubcommandInspect(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'inspect',
      value: actual,
    });
  }

  trackCliSubcommandAcknowledge(actual: string) {
    this.trackCliSubcommand({ subcommand: 'acknowledge', value: actual });
  }

  trackCliSubcommandUnacknowledge(actual: string) {
    this.trackCliSubcommand({ subcommand: 'unacknowledge', value: actual });
  }

  trackCliSubcommandMute(actual: string) {
    this.trackCliSubcommand({ subcommand: 'mute', value: actual });
  }

  trackCliSubcommandUnmute(actual: string) {
    this.trackCliSubcommand({ subcommand: 'unmute', value: actual });
  }

  trackCliArgumentGroup(v: string | undefined) {
    if (v) {
      this.trackCliArgument({ arg: 'group', value: this.redactedValue });
    }
  }

  trackCliOptionDuration(v: string | undefined) {
    if (v) {
      // Only a duration the command accepts is recorded; anything else could
      // be a mistyped secret.
      this.trackCliOption({
        option: 'duration',
        value: parseMuteDuration(v).valid
          ? v.trim().toLowerCase()
          : this.redactedValue,
      });
    }
  }

  trackCliOptionDetection(v: string | undefined) {
    if (v) {
      this.trackCliOption({ option: 'detection', value: this.redactedValue });
    }
  }

  trackCliOptionConfirmName(v: string | string[] | undefined) {
    if (v !== undefined) {
      this.trackCliOption({
        option: 'confirm-name',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionEffectsDigest(v: string | undefined) {
    if (v !== undefined) {
      this.trackCliOption({
        option: 'effects-digest',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionType(v: string[] | undefined) {
    if (v && v.length > 0) {
      this.trackCliOption({
        option: 'type',
        value: v
          .map(type =>
            KNOWN_ALERT_TYPES.has(type) ? type : this.redactedValue
          )
          .join(','),
      });
    }
  }

  trackCliOptionView(v: string | undefined) {
    if (v) {
      this.trackCliOption({
        option: 'view',
        value: (ALERT_VIEWS as readonly string[]).includes(v)
          ? v
          : this.redactedValue,
      });
    }
  }

  trackCliOptionSince(v: string | undefined) {
    if (v) {
      this.trackCliOption({
        option: 'since',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionUntil(v: string | undefined) {
    if (v) {
      this.trackCliOption({
        option: 'until',
        value: this.redactedValue,
      });
    }
  }

  trackCliFlagAll(v: boolean | undefined) {
    if (v) {
      this.trackCliFlag('all');
    }
  }

  trackCliFlagAi(v: boolean | undefined) {
    if (v) {
      this.trackCliFlag('ai');
    }
  }

  trackCliOptionLimit(v: number | undefined) {
    if (typeof v === 'number') {
      this.trackCliOption({
        option: 'limit',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionNext(v: string | undefined) {
    if (v) {
      this.trackCliOption({ option: 'next', value: this.redactedValue });
    }
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}
