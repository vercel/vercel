import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { setSubcommand } from '../../../../commands/env/command';

/** Records which inputs a run had. It never records a name or a value. */
export class EnvSetTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof setSubcommand>
{
  trackCliArgumentVariable(variables: string[]) {
    if (variables.length > 0) {
      this.trackCliArgument({ arg: 'variable', value: this.redactedValue });
    }
  }

  trackCliOptionEnvironment(environments: string[] | undefined) {
    this.trackRedactedCliOption('environment', environments?.[0]);
  }

  trackCliOptionGitBranch(gitBranch: string | undefined) {
    this.trackRedactedCliOption('git-branch', gitBranch);
  }

  trackCliOptionType(type: string | undefined) {
    this.trackRedactedCliOption('type', type);
  }

  trackCliOptionFile(file: string | undefined) {
    this.trackRedactedCliOption('file', file);
  }

  /** `--from-file` is a second name of `--file`: the two give one event. */
  trackCliOptionFromFile(file: string | undefined) {
    this.trackCliOptionFile(file);
  }

  trackCliFlagForce(force: boolean | undefined) {
    if (force) {
      this.trackCliFlag('force');
    }
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}
