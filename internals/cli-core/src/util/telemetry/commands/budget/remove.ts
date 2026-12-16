import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { removeSubcommand } from '../../../../commands/budget/command';

export class BudgetRemoveTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof removeSubcommand>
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

  trackCliOptionProduct(product: string | undefined) {
    if (product) {
      this.trackCliOption({ option: 'product', value: this.redactedValue });
    }
  }

  trackCliOptionConfirmName(name: string | undefined) {
    this.trackRedactedCliOption('confirm-name', name);
  }

  trackCliFlagYes(yes: boolean | undefined) {
    if (yes) {
      this.trackCliFlag('yes');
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
