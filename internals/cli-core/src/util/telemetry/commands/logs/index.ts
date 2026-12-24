import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { logsCommand } from '../../../../commands/logs/command';

export class LogsTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof logsCommand>
{
  /** `actual` is the typed subcommand, or `default` for implicit runtime. */
  trackCliSubcommandRuntime(actual: string) {
    this.trackCliSubcommand({ subcommand: 'runtime', value: actual });
  }

  trackCliSubcommandRequests(actual: string) {
    this.trackCliSubcommand({ subcommand: 'requests', value: actual });
  }

  trackCliSubcommandFunctionInvocations(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'function-invocations',
      value: actual,
    });
  }

  /**
   * A failure the command classifies itself, such as `OUTSIDE_FREE_WINDOW`.
   * The status is sent here, because the run's own error fields are sent only
   * for the code the run recorded.
   */
  trackCliError(code: string, status?: number) {
    this.trackErrorCode(code);
    this.trackErrorStatus(status);
  }

  /**
   * A removed option, recorded by name only, so its migration hint can be
   * retired once nobody uses it.
   */
  trackCliLegacyOption(name: string) {
    this.trackCliOption({ option: name, value: 'removed' });
  }

  /**
   * A positional argument, recorded by kind only: a deployment ID or URL, or
   * an unknown data source. Data sources themselves are subcommands.
   */
  trackCliArgumentPositional(kind: 'deployment' | 'unknown') {
    this.trackCliArgument({ arg: 'positional', value: kind });
  }

  trackCliFlagAll(v: boolean | undefined) {
    if (v) {
      this.trackCliFlag('all');
    }
  }

  trackCliOptionDeployment(v: string | undefined) {
    if (v) {
      this.trackCliOption({ option: 'deployment', value: this.redactedValue });
    }
  }

  trackCliOptionEnvironment(v: string | undefined) {
    if (v) {
      const value = ['production', 'preview'].includes(v)
        ? v
        : this.redactedValue;
      this.trackCliOption({ option: 'environment', value });
    }
  }

  trackCliOptionQuery(v: string | undefined) {
    if (v !== undefined) {
      this.trackCliOption({ option: 'query', value: this.redactedValue });
    }
  }

  trackCliOptionNext(v: string | undefined) {
    if (v !== undefined) {
      this.trackCliOption({ option: 'next', value: this.redactedValue });
    }
  }

  trackCliOptionFormat(v: string | undefined) {
    if (v) {
      const value = v.toLowerCase() === 'json' ? 'json' : this.redactedValue;
      this.trackCliOption({ option: 'format', value });
    }
  }

  trackCliFlagJson(v: boolean | undefined) {
    if (v) {
      this.trackCliFlag('json');
    }
  }

  trackCliOptionLimit(v: number | undefined) {
    if (typeof v === 'number') {
      this.trackCliOption({ option: 'limit', value: this.redactedValue });
    }
  }

  trackCliOptionSince(v: string | undefined) {
    if (v) {
      this.trackCliOption({ option: 'since', value: this.redactedValue });
    }
  }

  trackCliOptionUntil(v: string | undefined) {
    if (v) {
      this.trackCliOption({ option: 'until', value: this.redactedValue });
    }
  }

  trackCliFlagFollow(v: boolean | undefined) {
    if (v) {
      this.trackCliFlag('follow');
    }
  }
}
