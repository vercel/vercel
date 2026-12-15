import { TelemetryClient } from '../..';

/**
 * The project-fee tier of a `microfrontends create-group` or `add-to-group`
 * run, as the CLI computes it from the team's microfrontends project count:
 * - `free_tier`: the projects stay within the free projects.
 * - `billable`: the projects go past the free projects and add a project fee.
 * - `blocked`: they go past the free projects on a Hobby or Pro Trial plan,
 *   which can't pay for more.
 */
export type MicrofrontendsBillingTier = 'free_tier' | 'billable' | 'blocked';

/**
 * How a run ended once it reached a billing check, the confirmation, or the
 * API. Usage and validation errors record no result.
 * - `created` / `added`: the API call succeeded.
 * - `declined`: the person answered no at the confirmation.
 * - `upgrade_required`: the CLI stopped at a Hobby or Pro Trial limit.
 * - `requires_interactive`: the CLI stopped a billable change that wasn't
 *   run interactively.
 * - `failed`: the API call failed.
 */
export type MicrofrontendsGroupResult =
  | 'created'
  | 'added'
  | 'declined'
  | 'upgrade_required'
  | 'requires_interactive'
  | 'failed';

export function getMicrofrontendsBillingTier({
  totalAfter,
  freeProjects,
  isLimitedPlan,
}: {
  totalAfter: number;
  freeProjects: number;
  isLimitedPlan: boolean;
}): MicrofrontendsBillingTier {
  if (totalAfter <= freeProjects) return 'free_tier';
  return isLimitedPlan ? 'blocked' : 'billable';
}

/** Billing telemetry for the microfrontends commands that add projects. */
export class MicrofrontendsBillingTelemetryClient extends TelemetryClient {
  trackBillable(tier: MicrofrontendsBillingTier) {
    this.trackCommandOutput({ key: 'billable', value: tier });
  }

  trackResult(
    subcommand: 'create-group' | 'add-to-group',
    result: MicrofrontendsGroupResult
  ) {
    this.trackCommandOutput({ key: `${subcommand}-result`, value: result });
  }
}
