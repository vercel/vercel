import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { createThresholdSubcommand } from '../../../../commands/integration-resource/command';

/**
 * How a `create-threshold` run that exits `0` ended. Failures are recorded by
 * error telemetry, so they have no result here.
 */
export type ThresholdResult =
  // No threshold existed, and one was created
  | 'created'
  // An existing threshold was overwritten
  | 'replaced'
  // The person answered no at a confirmation prompt
  | 'declined';

/**
 * Buckets an amount in cents into a coarse dollar range, so telemetry shows
 * the size of a commitment without its exact value.
 */
export function bucketDollarAmount(cents: number): string {
  if (cents < 10_00) return '<10';
  if (cents < 100_00) return '10-100';
  if (cents < 1000_00) return '100-1000';
  return '1000+';
}

export class IntegrationResourceCreateThresholdTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof createThresholdSubcommand>
{
  trackCliArgumentResource(v: string | undefined) {
    if (v) {
      this.trackCliArgument({
        arg: 'resource',
        value: this.redactedValue,
      });
    }
  }

  trackCliArgumentMinimum(v: string | undefined) {
    if (v) {
      this.trackCliArgument({
        arg: 'minimum',
        value: this.redactedValue,
      });
    }
  }

  trackCliArgumentSpend(v: string | undefined) {
    if (v) {
      this.trackCliArgument({
        arg: 'spend',
        value: this.redactedValue,
      });
    }
  }

  trackCliArgumentLimit(v: string | undefined) {
    if (v) {
      this.trackCliArgument({
        arg: 'limit',
        value: this.redactedValue,
      });
    }
  }

  trackCliFlagYes(v: boolean | undefined) {
    if (v) {
      this.trackCliFlag('yes');
    }
  }

  trackThresholdResult(result: ThresholdResult) {
    this.trackCommandOutput({ key: 'threshold-result', value: result });
  }

  /** Whether the threshold applies to one resource or the whole installation. */
  trackThresholdScope(scope: 'resource' | 'installation') {
    this.trackCommandOutput({ key: 'threshold-scope', value: scope });
  }

  /** The top-up amount (`spend`) and per-period cap (`limit`), bucketed. */
  trackThresholdAmounts(spendInCents: number, limitInCents: number) {
    this.trackCommandOutput({
      key: 'threshold-spend',
      value: bucketDollarAmount(spendInCents),
    });
    this.trackCommandOutput({
      key: 'threshold-limit',
      value: bucketDollarAmount(limitInCents),
    });
  }
}
