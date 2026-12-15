import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { inviteSubcommand } from '../../../../commands/teams/command';

/** What a `teams invite` run did, as counts. Never the emails. */
export interface InviteResult {
  /** Emails passed as arguments, or entered at the prompt. */
  emails: number;
  /** Invites the API accepted. Each one can add a paid seat. */
  sent: number;
  /** Emails that weren't invited: an invalid address, or the API refused. */
  failed: number;
}

export class TeamsInviteTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof inviteSubcommand>
{
  trackCliArgumentEmail(values: string[]) {
    if (values) {
      this.trackCliArgument({
        arg: 'email',
        value: this.redactedArgumentsLength(values),
      });
    }
  }

  /**
   * Records `output:invite-emails`, `output:invites-sent`, and
   * `output:invites-failed` as numbers, so a run says how many seats it may
   * have added. An early stop leaves `emails` above `sent + failed`.
   */
  trackInviteResult({ emails, sent, failed }: InviteResult) {
    this.trackCommandOutput({ key: 'invite-emails', value: `${emails}` });
    this.trackCommandOutput({ key: 'invites-sent', value: `${sent}` });
    this.trackCommandOutput({ key: 'invites-failed', value: `${failed}` });
  }
}
