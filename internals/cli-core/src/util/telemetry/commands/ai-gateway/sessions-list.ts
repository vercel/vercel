import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { sessionsListSubcommand } from '../../../../commands/ai-gateway/command';

export class AiGatewaySessionsListTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof sessionsListSubcommand>
{
  trackCliOptionSince(since: string | undefined) {
    this.trackRedactedCliOption('since', since);
  }

  trackCliOptionUntil(until: string | undefined) {
    this.trackRedactedCliOption('until', until);
  }

  trackCliOptionProject(project: string | undefined) {
    this.trackRedactedCliOption('project', project);
  }

  trackCliOptionKey(keys: string[] | undefined) {
    this.trackRedactedCliOption('key', keys?.join(','));
  }

  trackCliOptionAgent(agents: string[] | undefined) {
    this.trackRedactedCliOption('agent', agents?.join(','));
  }

  trackCliOptionAuthMethod(authMethods: string[] | undefined) {
    this.trackRedactedCliOption('auth-method', authMethods?.join(','));
  }

  trackCliOptionUser(users: string[] | undefined) {
    this.trackRedactedCliOption('user', users?.join(','));
  }

  trackCliOptionLimit(limit: number | undefined) {
    this.trackRedactedCliOption('limit', limit?.toString());
  }

  trackCliOptionNext(next: string | undefined) {
    this.trackRedactedCliOption('next', next);
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}
