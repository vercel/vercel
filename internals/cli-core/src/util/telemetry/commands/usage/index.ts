import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { usageCommand } from '../../../../commands/usage/command';

export class UsageTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof usageCommand>
{
  trackCliOptionSince(since: string | undefined) {
    if (since) {
      this.trackCliOption({
        option: 'since',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionUntil(until: string | undefined) {
    if (until) {
      this.trackCliOption({
        option: 'until',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionFrom(from: string | undefined) {
    if (from) {
      this.trackCliOption({
        option: 'from',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionTo(to: string | undefined) {
    if (to) {
      this.trackCliOption({
        option: 'to',
        value: this.redactedValue,
      });
    }
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }

  trackCliOptionBreakdown(breakdown: string | undefined) {
    if (breakdown) {
      this.trackCliOption({
        option: 'breakdown',
        value: breakdown,
      });
    }
  }

  trackCliOptionGroupBy(groupBy: string | undefined) {
    if (groupBy) {
      this.trackCliOption({
        option: 'group-by',
        value: groupBy,
      });
    }
  }

  trackCliOptionOrganization(organization: string | undefined) {
    if (organization) {
      this.trackCliOption({
        option: 'organization',
        value: this.redactedValue,
      });
    }
  }
}
