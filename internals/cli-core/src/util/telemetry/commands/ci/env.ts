import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type {
  envAddSubcommand,
  envListSubcommand,
  envRemoveSubcommand,
  envSubcommand,
  envUpdateSubcommand,
} from '../../../../commands/ci/command';

export class CiEnvTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof envSubcommand>
{
  trackCliSubcommandList(actual: string) {
    this.trackCliSubcommand({ subcommand: 'list', value: actual });
  }

  trackCliSubcommandAdd(actual: string) {
    this.trackCliSubcommand({ subcommand: 'add', value: actual });
  }

  trackCliSubcommandUpdate(actual: string) {
    this.trackCliSubcommand({ subcommand: 'update', value: actual });
  }

  trackCliSubcommandRemove(actual: string) {
    this.trackCliSubcommand({ subcommand: 'remove', value: actual });
  }
}

// Names, values, and remote names are the user's own text, so only record
// that they were passed.
class CiEnvCommandTelemetryClient extends TelemetryClient {
  trackCliArgumentName(name: string | undefined) {
    if (name) {
      this.trackCliArgument({ arg: 'name', value: this.redactedValue });
    }
  }

  trackCliOptionValue(value: string | undefined) {
    if (value !== undefined) {
      this.trackCliOption({ option: 'value', value: this.redactedValue });
    }
  }

  trackCliOptionRemote(remote: string | undefined) {
    if (remote !== undefined) {
      this.trackCliOption({ option: 'remote', value: this.redactedValue });
    }
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}

export class CiEnvListTelemetryClient
  extends CiEnvCommandTelemetryClient
  implements TelemetryMethods<typeof envListSubcommand> {}

export class CiEnvAddTelemetryClient
  extends CiEnvCommandTelemetryClient
  implements TelemetryMethods<typeof envAddSubcommand>
{
  trackCliOptionType(type: string | undefined) {
    if (type !== undefined) {
      this.trackCliOption({
        option: 'type',
        value:
          type === 'secret' || type === 'config' ? type : this.redactedValue,
      });
    }
  }
}

export class CiEnvUpdateTelemetryClient
  extends CiEnvCommandTelemetryClient
  implements TelemetryMethods<typeof envUpdateSubcommand> {}

export class CiEnvRemoveTelemetryClient
  extends CiEnvCommandTelemetryClient
  implements TelemetryMethods<typeof envRemoveSubcommand>
{
  trackCliOptionConfirmName(name: string | undefined) {
    this.trackRedactedCliOption('confirm-name', name);
  }

  trackCliFlagYes(yes: boolean | undefined) {
    if (yes) {
      this.trackCliFlag('yes');
    }
  }
}
