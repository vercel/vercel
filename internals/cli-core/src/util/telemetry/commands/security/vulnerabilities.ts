import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type {
  vulnerabilitiesAssignSubcommand,
  vulnerabilitiesDismissSubcommand,
  vulnerabilitiesInspectSubcommand,
  vulnerabilitiesListSubcommand,
  vulnerabilitiesReopenSubcommand,
  vulnerabilitiesSubcommand,
  vulnerabilitiesUnassignSubcommand,
} from '../../../../commands/security/command';

class VulnerabilityTelemetryClient extends TelemetryClient {
  trackCliArgumentVulnerability(vulnerability: string | undefined) {
    if (vulnerability) {
      this.trackCliArgument({
        arg: 'vulnerability',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionAssignee(assignee: string | undefined) {
    if (assignee) {
      this.trackCliOption({ option: 'assignee', value: this.redactedValue });
    }
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}

export class SecurityVulnerabilitiesListTelemetryClient
  extends VulnerabilityTelemetryClient
  implements TelemetryMethods<typeof vulnerabilitiesListSubcommand>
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

  trackCliOptionEnvironment(environment: string | undefined) {
    if (environment) {
      this.trackCliOption({ option: 'environment', value: this.redactedValue });
    }
  }

  trackCliOptionGitBranch(gitBranch: string | undefined) {
    if (gitBranch) {
      this.trackCliOption({ option: 'git-branch', value: this.redactedValue });
    }
  }

  trackCliOptionScan(scan: string | undefined) {
    if (scan) {
      this.trackCliOption({ option: 'scan', value: this.redactedValue });
    }
  }

  trackCliFlagUnassigned(unassigned: boolean | undefined) {
    if (unassigned) {
      this.trackCliFlag('unassigned');
    }
  }

  trackCliOptionStatus(status: string | undefined) {
    if (status) {
      this.trackCliOption({ option: 'status', value: status });
    }
  }

  trackCliOptionSeverity(severity: string | undefined) {
    if (severity) {
      this.trackCliOption({ option: 'severity', value: severity });
    }
  }

  trackCliOptionQuery(query: string | undefined) {
    if (query) {
      this.trackCliOption({ option: 'query', value: this.redactedValue });
    }
  }

  trackCliOptionLimit(limit: number | undefined) {
    if (limit !== undefined) {
      this.trackCliOption({ option: 'limit', value: String(limit) });
    }
  }

  trackCliOptionNext(next: string | undefined) {
    if (next) {
      this.trackCliOption({ option: 'next', value: this.redactedValue });
    }
  }
}

export class SecurityVulnerabilitiesTelemetryClient
  extends SecurityVulnerabilitiesListTelemetryClient
  implements TelemetryMethods<typeof vulnerabilitiesSubcommand>
{
  trackCliSubcommandList(actual: string) {
    this.trackCliSubcommand({ subcommand: 'list', value: actual });
  }

  trackCliSubcommandInspect(actual: string) {
    this.trackCliSubcommand({ subcommand: 'inspect', value: actual });
  }

  trackCliSubcommandDismiss(actual: string) {
    this.trackCliSubcommand({ subcommand: 'dismiss', value: actual });
  }

  trackCliSubcommandReopen(actual: string) {
    this.trackCliSubcommand({ subcommand: 'reopen', value: actual });
  }

  trackCliSubcommandAssign(actual: string) {
    this.trackCliSubcommand({ subcommand: 'assign', value: actual });
  }

  trackCliSubcommandUnassign(actual: string) {
    this.trackCliSubcommand({ subcommand: 'unassign', value: actual });
  }
}

export class SecurityVulnerabilitiesInspectTelemetryClient
  extends VulnerabilityTelemetryClient
  implements TelemetryMethods<typeof vulnerabilitiesInspectSubcommand> {}

export class SecurityVulnerabilitiesDismissTelemetryClient
  extends VulnerabilityTelemetryClient
  implements TelemetryMethods<typeof vulnerabilitiesDismissSubcommand>
{
  trackCliOptionReason(reason: string | undefined) {
    if (reason) {
      this.trackCliOption({ option: 'reason', value: reason });
    }
  }

  trackCliOptionMessage(message: string | undefined) {
    if (message) {
      this.trackCliOption({ option: 'message', value: this.redactedValue });
    }
  }
}

export class SecurityVulnerabilitiesReopenTelemetryClient
  extends VulnerabilityTelemetryClient
  implements TelemetryMethods<typeof vulnerabilitiesReopenSubcommand> {}

export class SecurityVulnerabilitiesAssignTelemetryClient
  extends VulnerabilityTelemetryClient
  implements TelemetryMethods<typeof vulnerabilitiesAssignSubcommand> {}

export class SecurityVulnerabilitiesUnassignTelemetryClient
  extends VulnerabilityTelemetryClient
  implements TelemetryMethods<typeof vulnerabilitiesUnassignSubcommand> {}
