import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { metricsCommand } from '../../../../commands/metrics/command';

export class MetricsTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof metricsCommand>
{
  trackCliSubcommandQuery(v: string | undefined) {
    if (v) {
      this.trackCliSubcommand({
        subcommand: 'query',
        value: v,
      });
    }
  }

  trackCliSubcommandSchema(v: string | undefined) {
    if (v) {
      this.trackCliSubcommand({
        subcommand: 'schema',
        value: v,
      });
    }
  }

  trackCliArgumentMetricId(v: string | undefined) {
    if (v) {
      this.trackCliArgument({
        arg: 'metric-id',
        value: v,
      });
    }
  }

  trackCliOptionAggregation(v: string | undefined) {
    if (v) {
      this.trackCliOption({
        option: 'aggregation',
        value: v,
      });
    }
  }

  trackCliOptionGroupBy(v: string[] | undefined) {
    if (v && v.length > 0) {
      this.trackCliOption({
        option: 'group-by',
        value: v.join(','),
      });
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

  trackCliOptionOrderBy(v: string | undefined) {
    if (v) {
      this.trackCliOption({
        option: 'order-by',
        value: v,
      });
    }
  }

  trackCliOptionOrder(v: string | undefined) {
    if (v) {
      this.trackCliOption({
        option: 'order',
        value: v,
      });
    }
  }

  trackCliOptionQuery(v: string[] | undefined) {
    if (v && v.length > 0) {
      this.trackCliOption({
        option: 'query',
        value: this.redactedValue,
      });
    }
  }

  // The deprecated name keeps its own key, to measure who still uses it.
  trackCliOptionFilter(v: string[] | undefined) {
    if (v && v.length > 0) {
      this.trackCliOption({
        option: 'filter',
        value: this.redactedValue,
      });
    }
  }

  // The query carries customer identifiers and filters, so only the fact
  // that one was supplied is recorded.
  trackCliOptionData(v: string | undefined) {
    if (v) {
      this.trackCliOption({
        option: 'data',
        value: this.redactedValue,
      });
    }
  }

  trackCliFlagProd(v: boolean | undefined) {
    if (v) {
      this.trackCliFlag('prod');
    }
  }

  trackCliOptionEnvironment(v: string | undefined) {
    if (v) {
      this.trackCliOption({
        option: 'environment',
        value: this.redactedTargetName(v),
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

  trackCliOptionGranularity(v: string | undefined) {
    if (v) {
      this.trackCliOption({
        option: 'granularity',
        value: v,
      });
    }
  }

  trackCliOptionBucketTimezone(v: string | undefined) {
    if (v) {
      this.trackCliOption({
        option: 'bucket-timezone',
        value: v,
      });
    }
  }

  trackCliOptionProject(v: string | undefined) {
    if (v) {
      this.trackCliOption({
        option: 'project',
        value: this.redactedValue,
      });
    }
  }

  trackCliFlagAll(v: boolean | undefined) {
    if (v) {
      this.trackCliFlag('all');
    }
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }

  trackCliError(code: string, status?: number) {
    this.trackErrorCode(code);
    this.trackErrorStatus(status);
  }
}
