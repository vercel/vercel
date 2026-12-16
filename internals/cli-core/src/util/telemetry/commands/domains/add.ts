import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { addSubcommand } from '../../../../commands/domains/command';

export class DomainsAddTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof addSubcommand>
{
  trackCliFlagForce(force: boolean | undefined) {
    if (force) {
      this.trackCliFlag('force');
    }
  }

  trackCliArgumentDomain(domainName: string | undefined) {
    if (domainName) {
      this.trackCliArgument({
        arg: 'domain',
        value: this.redactedValue,
      });
    }
  }

  trackCliArgumentProject(projectName: string | undefined) {
    if (projectName) {
      this.trackCliArgument({
        arg: 'project',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionConfirmName(name: string | undefined) {
    this.trackRedactedCliOption('confirm-name', name);
  }

  trackCliOptionRedirect(redirect: string | undefined) {
    this.trackRedactedCliOption('redirect', redirect);
  }

  trackCliOptionRedirectStatusCode(code: number | undefined) {
    if (code !== undefined) {
      this.trackCliOption({
        option: 'redirect-status-code',
        value: [301, 302, 307, 308].includes(code)
          ? String(code)
          : this.redactedValue,
      });
    }
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }
}
