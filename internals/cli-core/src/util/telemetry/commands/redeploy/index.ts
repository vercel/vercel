import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { redeployCommand } from '../../../../commands/redeploy/command';
import type { CommitAuthorApproval } from '../../../deploy/commit-author-approval';

/**
 * How a redeploy's commit author approval ended:
 * - `not_required`: `--approve-commit-author` was passed, but the API didn't
 *   ask for the approval, so no one was added.
 * - `added`: approved (by the flag or at the prompt) and the redeploy was
 *   created, so the author was added or their role changed.
 * - `declined`: the person said No or canceled at the prompt.
 * - `needs_approval`: the run stopped without the flag in non-interactive
 *   mode, `--json`, or without a terminal.
 * - `failed`: the approved request failed, so no one was added.
 */
export type CommitAuthorApprovalOutcome =
  | 'not_required'
  | 'added'
  | 'declined'
  | 'needs_approval'
  | 'failed';

export class RedeployTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof redeployCommand>
{
  trackCliArgumentDeployment(value: string | undefined) {
    if (value) {
      this.trackCliArgument({
        arg: 'urlOrDeploymentId',
        value: this.redactedValue,
      });
    }
  }

  trackCliFlagNoWait(noWait: boolean | undefined) {
    if (noWait) {
      this.trackCliFlag('no-wait');
    }
  }

  trackCliOptionTarget(target: string | undefined) {
    if (target) {
      this.trackCliArgument({
        arg: 'target',
        value: this.redactedTargetName(target),
      });
    }
  }
  trackCliOptionEnvironment(environment: string | undefined) {
    if (environment) {
      this.trackCliOption({
        option: 'environment',
        value: this.redactedTargetName(environment),
      });
    }
  }

  trackCliFlagApproveCommitAuthor(approve: boolean | undefined) {
    if (approve) {
      this.trackCliFlag('approve-commit-author');
    }
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }

  /**
   * Records whether the commit author was added to the team, which can add a
   * paid seat, as `output:commit-author-approval`. When the API asked for the
   * approval, also records its `action` (`add_member`,
   * `approve_access_request`, `upgrade_viewer`, or `unknown`) and, when it
   * sent one, whether the change is `billable`.
   */
  trackCommitAuthorApproval(
    outcome: CommitAuthorApprovalOutcome,
    approval?: Pick<CommitAuthorApproval, 'action' | 'billable'>
  ) {
    this.trackCommandOutput({
      key: 'commit-author-approval',
      value: outcome,
    });
    if (!approval) {
      return;
    }
    this.trackCommandOutput({
      key: 'commit-author-approval-action',
      value: approval.action ?? 'unknown',
    });
    if (approval.billable !== undefined) {
      this.trackCommandOutput({
        key: 'commit-author-approval-billable',
        value: `${approval.billable}`,
      });
    }
  }
}
