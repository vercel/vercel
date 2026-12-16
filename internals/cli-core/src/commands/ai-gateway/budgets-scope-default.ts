import type Client from '../../util/client';
import {
  upsertScopeBudgetDefault,
  deleteScopeBudgetDefault,
  listScopeBudgetDefaults,
  BUDGET_DEFAULT_APPLIES_TO,
  BUDGET_DEFAULT_COVERED,
  type BudgetDefaultScopeType,
  type BudgetRefreshPeriod,
  reportBudgetChangeError,
} from '../../util/ai-gateway/budgets';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { getCommandName } from '../../util/pkg-name';
import {
  withWarnings,
  type DeprecatedOptionWarning,
} from '../../util/renamed-option';
import output from '../../output-manager';
import { isAPIError } from '../../util/errors-ts';
import { requireApproval, type ApprovalFlags } from '../../util/approval';
import { teamName } from '../../util/ai-gateway/private-inference-output';

/**
 * Shared implementation for setting a scope's default budget, used by both
 * `budgets set <scope> --default` and the deprecated `budgets defaults set`
 * while both live. Callers own parsing, validation, and telemetry.
 *
 * `refreshPeriod` is sent only when given: the upsert endpoint preserves the
 * scope's existing cadence when the field is omitted (and defaults a new
 * scope to monthly), so no client-side read is needed.
 */
export async function setScopeDefault(
  client: Client,
  opts: {
    scopeType: BudgetDefaultScopeType;
    limit: number;
    refreshPeriod: BudgetRefreshPeriod | undefined;
    justification?: string;
    asJson: boolean;
    /** Deprecation warnings for the JSON result. */
    warnings?: ReadonlyArray<DeprecatedOptionWarning | undefined>;
  }
) {
  output.spinner('Setting budget default…');

  try {
    const budgetDefault = await upsertScopeBudgetDefault(client, {
      scopeType: opts.scopeType,
      limitAmount: opts.limit,
      ...(opts.refreshPeriod ? { refreshPeriod: opts.refreshPeriod } : {}),
      justification: opts.justification,
    });

    output.stopSpinner();

    if (opts.asJson) {
      client.stdout.write(
        `${JSON.stringify(withWarnings(budgetDefault, opts.warnings ?? []), null, 2)}\n`
      );
    } else {
      printAlignedLabel('Set default', opts.scopeType, { gutter: '✓' });
      printAlignedLabel('Limit', `$${budgetDefault.limitAmount}`);
      printAlignedLabel('Refresh', budgetDefault.refreshPeriod);
      printAlignedLabel(
        'Applies to',
        `${BUDGET_DEFAULT_APPLIES_TO[opts.scopeType]}, including existing ones`
      );
      if (opts.justification) {
        printAlignedLabel('Reason', opts.justification);
      }
    }

    return 0;
  } catch (err: unknown) {
    output.stopSpinner();
    if (isAPIError(err)) {
      return reportBudgetChangeError(client, err, 'set');
    }
    throw err;
  }
}

/**
 * Shared implementation for removing a scope's default budget, used by both
 * `budgets rm <scope> --default` and the deprecated `budgets defaults remove`
 * while both live. Callers own parsing, validation, and telemetry.
 *
 * Removing a default that does not exist errors instead of reporting success:
 * the confirm copy implies a policy exists, so a no-op must say so.
 */
export async function removeScopeDefault(
  client: Client,
  scopeType: BudgetDefaultScopeType,
  {
    consequence,
    flags,
    asJson,
    justification,
  }: {
    consequence: 'destructive';
    flags: ApprovalFlags;
    asJson: boolean;
    justification?: string;
  }
) {
  const existing = await listScopeBudgetDefaults(client)
    .then(
      defaults =>
        defaults.find(d => d.scopeType === scopeType && d.active !== false) ??
        null
    )
    .catch(() => undefined);
  if (existing === null) {
    output.error(
      `No ${scopeType} budget default set. Set one with ${getCommandName(`ai-gateway budgets set ${scopeType} --default`)}.`
    );
    return 1;
  }

  // A default has no name of its own, so `--confirm-name` names its scope.
  const approval = await requireApproval(
    client,
    consequence,
    {
      kind: 'remove',
      noun: 'budget default',
      identifier: 'scope',
      target: scopeType,
      team: () => teamName(client),
      effects: [
        `Removes the ${scopeType} budget default.`,
        `${BUDGET_DEFAULT_COVERED[scopeType]} without their own budget will have no default cap.`,
      ],
    },
    flags,
    {
      // What people and scripts got before: an error with exit 1 and no JSON
      // without a terminal, and exit 130 when they answer no.
      legacy: { stopExitCode: 1, stopStatus: false, declineExitCode: 130 },
    }
  );
  if (!approval.approved) {
    return approval.exitCode;
  }

  output.spinner('Removing budget default…');

  try {
    await deleteScopeBudgetDefault(client, scopeType, justification);
    output.stopSpinner();
    if (asJson) {
      client.stdout.write(
        `${JSON.stringify(withWarnings({ scopeType, removed: true }, approval.warnings), null, 2)}\n`
      );
    } else {
      printAlignedLabel('Removed', `${scopeType} default`, { gutter: '✓' });
      if (justification) {
        printAlignedLabel('Reason', justification);
      }
    }
    return 0;
  } catch (err: unknown) {
    output.stopSpinner();
    if (isAPIError(err)) {
      return reportBudgetChangeError(client, err, 'remove');
    }
    throw err;
  }
}
