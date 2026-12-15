import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { secretsRotateSubcommand } from '../../../../commands/integration-resource/command';
import { CREDENTIAL_TYPES } from '../../../integration-resource/credential-types';

export class IntegrationResourceSecretsRotateTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof secretsRotateSubcommand>
{
  trackCliArgumentResource(v: string | undefined) {
    if (v) {
      this.trackCliArgument({
        arg: 'resource',
        value: this.redactedValue,
      });
    }
  }

  /** Records the credential types only when each is a known one. */
  trackCliOptionCredentialTypes(v: string[] | undefined) {
    if (!v) {
      return;
    }
    const items = v.flatMap(value => value.split(',')).map(i => i.trim());
    const known = items.every(item =>
      (CREDENTIAL_TYPES as readonly string[]).includes(item)
    );
    this.trackCliOption({
      option: 'credential-types',
      value: known ? items.join(',') : this.redactedValue,
    });
  }

  trackCliOptionDelayOldSecretsExpiration(v: string | undefined) {
    if (v) {
      this.trackCliOption({
        option: 'delay-old-secrets-expiration',
        value: '[TIME]',
      });
    }
  }

  trackCliOptionMessage(v: string | undefined) {
    this.trackRedactedCliOption('message', v);
  }

  trackCliOptionConfirmName(v: string | undefined) {
    this.trackRedactedCliOption('confirm-name', v);
  }

  trackCliFlagYes(v: boolean | undefined) {
    if (v) {
      this.trackCliFlag('yes');
    }
  }

  trackCliFlagJson(v: boolean | undefined) {
    if (v) {
      this.trackCliFlag('json');
    }
  }

  /** `rotated` when the provider rotated at once, `accepted` when later. */
  trackOutcome(outcome: 'rotated' | 'accepted') {
    this.trackCommandOutput({ key: 'outcome', value: outcome });
  }
}
