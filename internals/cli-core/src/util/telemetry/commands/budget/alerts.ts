import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { alertsSubcommand } from '../../../../commands/budget/command';

export class BudgetAlertsTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof alertsSubcommand>
{
  trackCliOptionOrganization(organization: string | undefined) {
    if (organization) {
      this.trackCliOption({
        option: 'organization',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionProject(project: string | undefined) {
    if (project) {
      this.trackCliOption({ option: 'project', value: this.redactedValue });
    }
  }

  trackCliOptionType(types: string[] | undefined) {
    if (types?.length) {
      this.trackCliOption({ option: 'type', value: types.join(',') });
    }
  }

  trackCliOptionProduct(product: string | undefined) {
    if (product) {
      this.trackCliOption({ option: 'product', value: this.redactedValue });
    }
  }

  trackCliSubcommandList(actual: string) {
    this.trackCliSubcommand({ subcommand: 'list', value: actual });
  }

  trackCliOptionSince(since: string | undefined) {
    if (since) {
      this.trackCliOption({ option: 'since', value: this.redactedValue });
    }
  }

  trackCliOptionUntil(until: string | undefined) {
    if (until) {
      this.trackCliOption({ option: 'until', value: this.redactedValue });
    }
  }

  trackCliOptionLimit(limit: number | undefined) {
    if (limit !== undefined) {
      this.trackCliOption({ option: 'limit', value: String(limit) });
    }
  }

  trackCliOptionNext(next: string | undefined) {
    if (next) {
      this.trackCliOption({ option: 'next', value: this.redactedValue });
    }
  }

  trackCliOptionFormat(format: string | undefined) {
    if (format) {
      this.trackCliOption({ option: 'format', value: format });
    }
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}
