import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { oidcPoliciesCommand } from '../../../../commands/oidc-policies/command';
import {
  OIDC_POLICY_APP_SLUGS,
  VCR_ACCESS_LEVELS,
} from '../../../oidc-policies/api';

/** Options whose values come from a closed set, so they're recorded as is. */
const KNOWN_VALUES: Record<string, readonly string[]> = {
  app: OIDC_POLICY_APP_SLUGS,
  access: VCR_ACCESS_LEVELS,
};

export class OidcPoliciesTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof oidcPoliciesCommand>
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
  trackCliSubcommandUpdate(actual: string) {
    this.trackCliSubcommand({ subcommand: 'update', value: actual });
  }
  trackCliSubcommandDelete(actual: string) {
    this.trackCliSubcommand({ subcommand: 'delete', value: actual });
  }

  /**
   * Records which options a subcommand used. Values are redacted unless they
   * come from a closed set: names, issuers, claims, commands, and projects can
   * hold customer data.
   */
  trackOptions(flags: Record<string, unknown>) {
    for (const [flag, value] of Object.entries(flags)) {
      if (!flag.startsWith('--') || value === undefined) continue;
      const option = flag.slice(2);
      if (typeof value === 'boolean') {
        if (value) this.trackCliFlag(option);
        continue;
      }
      const values = Array.isArray(value) ? value : [value];
      const known = KNOWN_VALUES[option];
      this.trackCliOption({
        option,
        value: values
          .map(item =>
            known?.includes(String(item)) ? String(item) : this.redactedValue
          )
          .join(','),
      });
    }
  }
}
