import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type {
  inspectSubcommand,
  kbCommand,
  searchSubcommand,
} from '../../../../commands/kb/command';

export class KbTelemetryClient
  extends TelemetryClient
  implements
    TelemetryMethods<typeof kbCommand>,
    TelemetryMethods<typeof searchSubcommand>,
    TelemetryMethods<typeof inspectSubcommand>
{
  // `default` is a search typed without `search`, as in `vercel kb rewrites`.
  private subcommand(name: 'search' | 'inspect', actual: string) {
    const known =
      actual === name || (name === 'search' && actual === 'default');
    this.trackCliSubcommand({
      subcommand: name,
      value: known ? actual : this.redactedValue,
    });
  }

  trackCliSubcommandSearch(actual: string) {
    this.subcommand('search', actual);
  }

  trackCliSubcommandInspect(actual: string) {
    this.subcommand('inspect', actual);
  }

  // Queries and guide names are user input, so only their presence is recorded.
  trackCliArgumentQuery(value: string[]) {
    this.trackCliArgument({
      arg: 'query',
      value: value.length ? this.redactedValue : undefined,
    });
  }

  trackCliArgumentGuide(value?: string) {
    this.trackCliArgument({ arg: 'guide', value: value && this.redactedValue });
  }

  trackCliOptionLimit(limit: number | undefined) {
    if (limit !== undefined) {
      this.trackCliOption({ option: 'limit', value: String(limit) });
    }
  }

  trackCliOptionNext(next: string | undefined) {
    this.trackRedactedCliOption('next', next);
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
