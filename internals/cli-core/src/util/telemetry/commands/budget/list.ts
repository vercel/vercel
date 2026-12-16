import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { listSubcommand } from '../../../../commands/budget/command';

export class BudgetListTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof listSubcommand>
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
