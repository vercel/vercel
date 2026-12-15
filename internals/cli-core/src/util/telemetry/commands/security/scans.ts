import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type {
  scansCancelSubcommand,
  scansInspectSubcommand,
  scansPrepareSubcommand,
  scansStartSubcommand,
  scansSubcommand,
} from '../../../../commands/security/command';

class ScanTelemetryClient extends TelemetryClient {
  trackCliArgumentScan(scan: string | undefined) {
    if (scan) {
      this.trackCliArgument({ arg: 'scan', value: this.redactedValue });
    }
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}

export class SecurityScansPrepareTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof scansPrepareSubcommand>
{
  trackCliOptionProject(project: string | undefined) {
    if (project) {
      this.trackCliOption({ option: 'project', value: this.redactedValue });
    }
  }

  trackCliOptionRepository(repository: string | undefined) {
    if (repository) {
      this.trackCliOption({ option: 'repository', value: this.redactedValue });
    }
  }

  trackCliFlagSkipCache(skipCache: boolean | undefined) {
    if (skipCache) {
      this.trackCliFlag('skip-cache');
    }
  }

  trackCliFlagNoWait(noWait: boolean | undefined) {
    if (noWait) {
      this.trackCliFlag('no-wait');
    }
  }

  trackCliOptionTimeout(timeout: string | undefined) {
    if (timeout) {
      this.trackCliOption({ option: 'timeout', value: '[TIME]' });
    }
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}

/** The group takes the options of `prepare`, which it runs without a command. */
export class SecurityScansTelemetryClient
  extends SecurityScansPrepareTelemetryClient
  implements TelemetryMethods<typeof scansSubcommand>
{
  trackCliSubcommandPrepare(actual: string) {
    this.trackCliSubcommand({ subcommand: 'prepare', value: actual });
  }

  trackCliSubcommandStart(actual: string) {
    this.trackCliSubcommand({ subcommand: 'start', value: actual });
  }

  trackCliSubcommandInspect(actual: string) {
    this.trackCliSubcommand({ subcommand: 'inspect', value: actual });
  }

  trackCliSubcommandCancel(actual: string) {
    this.trackCliSubcommand({ subcommand: 'cancel', value: actual });
  }
}

export class SecurityScansStartTelemetryClient
  extends ScanTelemetryClient
  implements TelemetryMethods<typeof scansStartSubcommand>
{
  trackCliOptionProject(project: string | undefined) {
    if (project) {
      this.trackCliOption({ option: 'project', value: this.redactedValue });
    }
  }

  trackCliOptionTimeout(timeout: string | undefined) {
    if (timeout) {
      this.trackCliOption({ option: 'timeout', value: '[TIME]' });
    }
  }
}

export class SecurityScansInspectTelemetryClient
  extends ScanTelemetryClient
  implements TelemetryMethods<typeof scansInspectSubcommand> {}

export class SecurityScansCancelTelemetryClient
  extends ScanTelemetryClient
  implements TelemetryMethods<typeof scansCancelSubcommand> {}
