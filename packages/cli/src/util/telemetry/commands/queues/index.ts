import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type * as commands from '../../../../commands/queues/command';

type Methods<K extends keyof typeof commands> = TelemetryMethods<
  (typeof commands)[K]
>;

/** Telemetry for every queues command. Values are redacted. */
export class QueuesTelemetryClient
  extends TelemetryClient
  implements Methods<'queuesCommand'>, Methods<'listSubcommand'>
{
  private option = (option: string) => (value?: string) =>
    this.trackRedactedCliOption(option, value);

  trackCliOptionEnvironment = this.option('environment');
  trackCliOptionGitBranch = this.option('git-branch');
  trackCliOptionPinnedDeployment = this.option('pinned-deployment');

  trackCliSubcommandList(value: string) {
    this.trackCliSubcommand({ subcommand: 'list', value });
  }

  trackCliOptionLimit(value: number | undefined) {
    if (value === undefined) return;
    this.trackCliOption({ option: 'limit', value: String(value) });
  }

  trackCliFlagJson(value: boolean | undefined) {
    if (value) this.trackCliFlag('json');
  }

  /** Tracks every option `queues list` accepts. */
  trackListOptions(flags: {
    '--environment'?: string;
    '--git-branch'?: string;
    '--pinned-deployment'?: string;
    '--limit'?: number;
    '--json'?: boolean;
  }) {
    this.trackCliOptionEnvironment(flags['--environment']);
    this.trackCliOptionGitBranch(flags['--git-branch']);
    this.trackCliOptionPinnedDeployment(flags['--pinned-deployment']);
    this.trackCliOptionLimit(flags['--limit']);
    this.trackCliFlagJson(flags['--json']);
  }
}
