import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type {
  requestsApproveSubcommand,
  requestsCreateSubcommand,
  requestsInspectSubcommand,
  requestsListSubcommand,
  requestsRejectSubcommand,
  requestsSubcommand,
  requestsWithdrawSubcommand,
} from '../../../../commands/connex/command';

const STATUSES = new Set([
  'pending',
  'approved',
  'rejected',
  'withdrawn',
  'provisioning',
  'provisioned',
  'provisioning-unknown',
]);

export class RequestsTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof requestsSubcommand>
{
  trackCliSubcommandList(actual: string) {
    this.trackCliSubcommand({ subcommand: 'list', value: actual });
  }

  trackCliSubcommandInspect(actual: string) {
    this.trackCliSubcommand({ subcommand: 'inspect', value: actual });
  }

  trackCliSubcommandCreate(actual: string) {
    this.trackCliSubcommand({ subcommand: 'create', value: actual });
  }

  trackCliSubcommandApprove(actual: string) {
    this.trackCliSubcommand({ subcommand: 'approve', value: actual });
  }

  trackCliSubcommandReject(actual: string) {
    this.trackCliSubcommand({ subcommand: 'reject', value: actual });
  }

  trackCliSubcommandWithdraw(actual: string) {
    this.trackCliSubcommand({ subcommand: 'withdraw', value: actual });
  }
}

/** Shared tracking for the request subcommands; options are redacted. */
class RequestsActionTelemetryClient extends TelemetryClient {
  trackCliArgumentRequest(v: string | undefined) {
    if (v) {
      this.trackCliArgument({ arg: 'request', value: this.redactedValue });
    }
  }

  trackCliFlagJson(v: boolean | undefined) {
    if (v) {
      this.trackCliFlag('json');
    }
  }

  trackCliOptionReason(v: string | undefined) {
    if (v) {
      this.trackCliOption({ option: 'reason', value: this.redactedValue });
    }
  }

  trackCliOptionRevision(v: string | undefined) {
    if (v) {
      this.trackCliOption({ option: 'revision', value: this.redactedValue });
    }
  }

  trackCliOptionProject(v: string | undefined) {
    if (v) {
      this.trackCliOption({ option: 'project', value: this.redactedValue });
    }
  }
}

export class RequestsListTelemetryClient
  extends RequestsActionTelemetryClient
  implements TelemetryMethods<typeof requestsListSubcommand>
{
  trackCliOptionStatus(v: string | undefined) {
    if (v) {
      this.trackCliOption({
        option: 'status',
        value: STATUSES.has(v) ? v : this.redactedValue,
      });
    }
  }

  trackCliFlagMine(v: boolean | undefined) {
    if (v) {
      this.trackCliFlag('mine');
    }
  }

  trackCliOptionNext(v: string | undefined) {
    if (v) {
      this.trackCliOption({ option: 'next', value: this.redactedValue });
    }
  }
}

export class RequestsInspectTelemetryClient
  extends RequestsActionTelemetryClient
  implements TelemetryMethods<typeof requestsInspectSubcommand> {}

export class RequestsCreateTelemetryClient
  extends RequestsActionTelemetryClient
  implements TelemetryMethods<typeof requestsCreateSubcommand>
{
  trackCliOptionName(v: string | undefined) {
    if (v) {
      this.trackCliOption({ option: 'name', value: this.redactedValue });
    }
  }

  trackCliOptionData(v: string | undefined) {
    if (v) {
      // Only the source kind; never the manifest or a path.
      this.trackCliOption({
        option: 'data',
        value: v === '@-' ? '@-' : v.startsWith('@') ? '@file' : 'inline',
      });
    }
  }

  trackCliFlagNoProject(v: boolean | undefined) {
    if (v) {
      this.trackCliFlag('no-project');
    }
  }

  trackCliOptionEnvironment(v: string[] | undefined) {
    if (v && v.length > 0) {
      this.trackCliOption({
        option: 'environment',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionGitBranch(v: string | undefined) {
    if (v) {
      this.trackCliOption({ option: 'git-branch', value: this.redactedValue });
    }
  }
}

export class RequestsApproveTelemetryClient
  extends RequestsActionTelemetryClient
  implements TelemetryMethods<typeof requestsApproveSubcommand> {}

export class RequestsRejectTelemetryClient
  extends RequestsActionTelemetryClient
  implements TelemetryMethods<typeof requestsRejectSubcommand> {}

export class RequestsWithdrawTelemetryClient
  extends RequestsActionTelemetryClient
  implements TelemetryMethods<typeof requestsWithdrawSubcommand> {}
