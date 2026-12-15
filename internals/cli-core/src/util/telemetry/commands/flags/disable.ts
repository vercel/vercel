import { TelemetryClient } from '../..';
import {
  STANDARD_ENVIRONMENTS,
  type StandardEnvironment,
} from '../../../target/standard-environments';
import type { disableSubcommand } from '../../../../commands/flags/command';
import type { TelemetryMethods } from '../../types';
export class FlagsDisableTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof disableSubcommand>
{
  trackCliFlagJson(json: boolean | undefined) {
    if (json) this.trackCliFlag('json');
  }

  trackCliArgumentFlag(flag: string | undefined) {
    if (flag) {
      this.trackCliArgument({
        arg: 'flag',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionEnvironment(environment: string | undefined) {
    if (environment) {
      this.trackCliOption({
        option: 'environment',
        value: STANDARD_ENVIRONMENTS.includes(
          environment as StandardEnvironment
        )
          ? environment
          : this.redactedValue,
      });
    }
  }

  trackCliOptionVariant(variant: string | undefined) {
    if (variant) {
      this.trackCliOption({
        option: 'variant',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionMessage(message: string | undefined) {
    if (message) {
      this.trackCliOption({
        option: 'message',
        value: this.redactedValue,
      });
    }
  }
}
