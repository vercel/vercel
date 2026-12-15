import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { monitorsCommand } from '../../../../commands/monitors/command';

export class MonitorsTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof monitorsCommand>
{
  trackCliSubcommandLs(actual: string) {
    this.trackCliSubcommand({ subcommand: 'ls', value: actual });
  }

  trackCliSubcommandSchema(actual: string) {
    this.trackCliSubcommand({ subcommand: 'schema', value: actual });
  }

  trackCliSubcommandAdd(actual: string) {
    this.trackCliSubcommand({ subcommand: 'add', value: actual });
  }

  trackCliSubcommandInspect(actual: string) {
    this.trackCliSubcommand({ subcommand: 'inspect', value: actual });
  }

  trackCliSubcommandRemove(actual: string) {
    this.trackCliSubcommand({ subcommand: 'remove', value: actual });
  }

  trackCliSubcommandUpdate(actual: string) {
    this.trackCliSubcommand({ subcommand: 'update', value: actual });
  }

  trackCliSubcommandNotifications(actual: string) {
    this.trackCliSubcommand({ subcommand: 'notifications', value: actual });
  }

  trackCliOptionType(v: string[] | undefined) {
    if (v && v.length > 0) {
      this.trackCliOption({ option: 'type', value: v.join(',') });
    }
  }

  trackCliFlagAll(v: boolean | undefined) {
    if (v) {
      this.trackCliFlag('all');
    }
  }

  trackCliOptionConfirmName(name: string | undefined) {
    this.trackRedactedCliOption('confirm-name', name);
  }

  trackCliFlagYes(yes: boolean | undefined) {
    if (yes) {
      this.trackCliFlag('yes');
    }
  }

  trackCliFlagJson(v: boolean | undefined) {
    if (v) {
      this.trackCliFlag('json');
    }
  }

  trackCliOptionFile(v: string | undefined) {
    if (v) {
      this.trackCliOption({ option: 'file', value: this.redactedValue });
    }
  }

  trackCliOptionData(v: string | undefined) {
    if (v) {
      this.trackCliOption({ option: 'data', value: this.redactedValue });
    }
  }

  // The deprecated name keeps its own key, to measure who still uses it.
  trackCliOptionBody(v: string | undefined) {
    if (v) {
      this.trackCliOption({ option: 'body', value: this.redactedValue });
    }
  }
}
