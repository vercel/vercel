import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { addonSubcommand } from '../../../../commands/buy/command';
import { isCustomEnvironmentAddonAlias } from '../../../buy/custom-environment-addon';
import { isObservabilityPlusAddonAlias } from '../../../buy/observability-plus-addon';

/**
 * How a `buy addon` run that exits `0` ended. Failures are recorded by error
 * telemetry, so they have no result here.
 */
export type AddonResult =
  // Observability Plus
  | 'enabled'
  | 'already_enabled'
  // Custom environment capacity
  | 'updated'
  | 'unchanged'
  // Either add-on: the person answered no at the confirmation prompt
  | 'declined';

export class BuyAddonTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof addonSubcommand>
{
  /** Records the canonical add-on name for any accepted alias. */
  trackCliArgumentAddonName(v: string | undefined) {
    if (!v) {
      return;
    }
    let value = this.redactedValue;
    if (isObservabilityPlusAddonAlias(v)) {
      value = 'observability-plus';
    } else if (isCustomEnvironmentAddonAlias(v)) {
      value = 'custom-environment';
    }
    this.trackCliArgument({ arg: 'addon-name', value });
  }

  /** A pack count is a small whole number, not a money value or PII. */
  trackCliArgumentQuantity(v: string | undefined) {
    if (v) {
      this.trackCliArgument({
        arg: 'quantity',
        value: /^\d+$/.test(v) ? v : this.redactedValue,
      });
    }
  }

  trackCliFlagYes(v: boolean | undefined) {
    if (v) {
      this.trackCliFlag('yes');
    }
  }

  trackCliFlagJson(v: boolean | undefined) {
    if (v) {
      this.trackCliFlag('json');
    }
  }

  trackCliOptionProject(v: string | undefined) {
    this.trackRedactedCliOption('project', v);
  }

  trackAddonResult(result: AddonResult) {
    this.trackCommandOutput({ key: 'addon-result', value: result });
  }
}
