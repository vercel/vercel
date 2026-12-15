import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type {
  docsCommand,
  inspectSubcommand,
  searchSubcommand,
} from '../../../../commands/docs/command';

export class DocsTelemetryClient
  extends TelemetryClient
  implements
    TelemetryMethods<typeof docsCommand>,
    TelemetryMethods<typeof searchSubcommand>,
    TelemetryMethods<typeof inspectSubcommand>
{
  // `default` is a search typed without `search`, as in `vercel docs rewrites`.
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

  // Queries and page paths are user input, so only their presence is recorded.
  trackCliArgumentQuery(value: string[]) {
    this.trackCliArgument({
      arg: 'query',
      value: value.length ? this.redactedValue : undefined,
    });
  }

  trackCliArgumentPage(value?: string) {
    this.trackCliArgument({ arg: 'page', value: value && this.redactedValue });
  }

  trackCliOptionLimit(limit: number | undefined) {
    if (limit !== undefined) {
      this.trackCliOption({ option: 'limit', value: String(limit) });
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
