import { TelemetryClient } from '../..';

export class FlagsSdkKeysTelemetryClient extends TelemetryClient {
  trackCliSubcommandList(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'ls',
      value: actual,
    });
  }

  trackCliSubcommandCreate(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'create',
      value: actual,
    });
  }

  trackCliSubcommandInspect(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'inspect',
      value: actual,
    });
  }

  trackCliSubcommandRevoke(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'revoke',
      value: actual,
    });
  }
}

export class FlagsSdkKeysLsTelemetryClient extends TelemetryClient {
  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}

export class FlagsSdkKeysAddTelemetryClient extends TelemetryClient {
  trackCliOptionOutput(outputPath: string | undefined) {
    if (outputPath) {
      this.trackCliOption({ option: 'output', value: this.redactedValue });
    }
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }

  trackCliOptionType(type: string | undefined) {
    if (type) {
      this.trackCliOption({
        option: 'type',
        value: type,
      });
    }
  }

  trackCliOptionEnvironment(environment: string | undefined) {
    if (environment) {
      this.trackCliOption({
        option: 'environment',
        value: environment,
      });
    }
  }

  trackCliOptionLabel(label: string | undefined) {
    if (label) {
      this.trackCliOption({
        option: 'label',
        value: this.redactedValue,
      });
    }
  }
}

export class FlagsSdkKeysRmTelemetryClient extends TelemetryClient {
  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }

  trackCliArgumentKey(key: string | undefined) {
    if (key) {
      this.trackCliArgument({
        arg: 'key',
        value: this.redactedValue,
      });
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
}

export class FlagsSdkKeysInspectTelemetryClient extends TelemetryClient {
  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }

  trackCliArgumentKey(key: string | undefined) {
    if (key) {
      this.trackCliArgument({
        arg: 'key',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionSince(since: string | undefined) {
    this.trackRedactedCliOption('since', since);
  }

  trackCliOptionUntil(until: string | undefined) {
    this.trackRedactedCliOption('until', until);
  }
}
