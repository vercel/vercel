import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { searchSubcommand } from '../../../../commands/help-command/command';

export class HelpTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof searchSubcommand>
{
  trackCliSubcommandSearch(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'search',
      value: actual,
    });
  }

  // The query is user input. Only its presence is recorded, never its text.
  trackCliArgumentQuery(value: string[]) {
    this.trackCliArgument({
      arg: 'query',
      value: value.length ? this.redactedValue : undefined,
    });
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }

  trackCliFlagWithHelp(withHelp: boolean | undefined) {
    if (withHelp) {
      this.trackCliFlag('with-help');
    }
  }
}
