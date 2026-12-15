import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { addSubcommand } from '../../../../commands/integration/command';
import type { BillingPlan } from '../../../integration/types';

const BILLING_PLAN_TYPES = ['prepayment', 'subscription'];

export class IntegrationAddTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof addSubcommand>
{
  trackCliArgumentIntegration(v: string | undefined, known?: boolean) {
    if (v) {
      this.trackCliArgument({
        arg: 'integration',
        value: known ? v : this.redactedValue,
      });
    }
  }

  trackCliOptionName(v: string | undefined) {
    if (v) {
      this.trackCliOption({
        option: 'name',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionMeta(v: string[] | undefined) {
    if (v?.length) {
      this.trackCliOption({
        option: 'meta',
        value: this.redactedValue,
      });
    }
  }

  // The deprecated names keep their own keys, to measure who still uses them.
  trackCliOptionMetadata(v: string[] | undefined) {
    if (v?.length) {
      this.trackCliOption({
        option: 'metadata',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionBillingPlan(v: string | undefined) {
    if (v) {
      this.trackCliOption({
        option: 'billing-plan',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionPlan(v: string | undefined) {
    if (v) {
      this.trackCliOption({
        option: 'plan',
        value: this.redactedValue,
      });
    }
  }

  trackCliFlagNoConnect(v: boolean | undefined) {
    if (v) {
      this.trackCliFlag('no-connect');
    }
  }

  trackCliFlagNoEnvPull(v: boolean | undefined) {
    if (v) {
      this.trackCliFlag('no-env-pull');
    }
  }

  trackCliOptionEnvironment(v: string[] | undefined) {
    if (v?.length) {
      this.trackCliOption({
        option: 'environment',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionInstallation(v: string | undefined) {
    if (v) {
      this.trackCliOption({
        option: 'installation',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionInstallationId(v: string | undefined) {
    if (v) {
      this.trackCliOption({
        option: 'installation-id',
        value: this.redactedValue,
      });
    }
  }

  trackMarketplaceEvent(event: string, props: Record<string, unknown>) {
    this.trackCommandOutput({
      key: event,
      value: JSON.stringify(props),
    });
  }

  trackCliOptionPrefix(v: string | undefined) {
    if (v) {
      this.trackCliOption({
        option: 'prefix',
        value: this.redactedValue,
      });
    }
  }

  // The values are a closed set (`static`, `oidc`), validated before this.
  trackCliOptionCredentialTypes(v: string[] | undefined) {
    if (v?.length) {
      this.trackCliOption({
        option: 'credential-types',
        value: v.join(','),
      });
    }
  }

  trackCliFlagClaim(v: boolean | undefined) {
    if (v) {
      this.trackCliFlag('claim');
    }
  }

  trackCliFlagNoClaim(v: boolean | undefined) {
    if (v) {
      this.trackCliFlag('no-claim');
    }
  }

  trackCliFlagJson(json: boolean | undefined) {
    if (json) {
      this.trackCliFlag('json');
    }
  }

  /**
   * The billing plan the server provisioned the resource on, whether it came
   * from `--billing-plan` or was the server's default. The ID comes from the
   * integration's catalog (`marketplace_checkout_plan_selected` records the
   * same ID when it is passed as a flag). The plan name is left out.
   */
  trackProvisionedBillingPlan(plan: BillingPlan | null | undefined) {
    if (!plan) {
      return;
    }
    if (plan.id) {
      this.trackCommandOutput({ key: 'billing-plan-id', value: plan.id });
    }
    if (plan.type) {
      this.trackCommandOutput({
        key: 'billing-plan-type',
        value: BILLING_PLAN_TYPES.includes(plan.type)
          ? plan.type
          : this.redactedValue,
      });
    }
  }
}
