import { isIP } from 'node:net';
import type Client from '../client';
import getScope from '../get-scope';
import { CONDITION_TYPES, type ConditionTypeMeta } from './condition-types';
import { validateHttpStatus } from './validate';

export interface PlanInfo {
  isEnterprise: boolean;
  hasSecurityPlus: boolean;
  /**
   * Whether the plan was actually read. False means the defaults below stood
   * in for a lookup that failed, which is safe for hiding plan-gated choices
   * but not for anything that would tell the reader what their plan allows.
   */
  known: boolean;
}

/**
 * Fetch team plan info from the API for condition type filtering.
 * Returns default (non-enterprise, no security-plus) if the fetch fails.
 */
export async function fetchPlanInfo(client: Client): Promise<PlanInfo> {
  try {
    const { team } = await getScope(client);
    if (team) {
      return {
        isEnterprise: team.billing.plan === 'enterprise',
        hasSecurityPlus: team.securityPlus?.enabled === true,
        known: true,
      };
    }
  } catch {
    // If we can't fetch team info, default to hiding plan-gated types
  }
  return { isEnterprise: false, hasSecurityPlus: false, known: false };
}

/**
 * Filter condition types by plan entitlements.
 * Enterprise types hidden for non-enterprise, Security Plus types for non-security-plus.
 */
export function getAvailableConditionTypes(
  planInfo?: PlanInfo
): ConditionTypeMeta[] {
  return CONDITION_TYPES.filter(ct => {
    if (ct.deprecated) return false;
    // Offered separately, once the rule is known to be a rate limit.
    if (ct.category === 'response') return false;
    if (ct.planRequirement === 'enterprise' && !planInfo?.isEnterprise)
      return false;
    if (ct.planRequirement === 'security-plus' && !planInfo?.hasSecurityPlus)
      return false;
    return true;
  });
}

export function getResponseConditionTypes(): ConditionTypeMeta[] {
  return CONDITION_TYPES.filter(ct => ct.category === 'response');
}

/**
 * Human-readable action label for interactive prompts.
 */
export function getActionLabel(action: string): string {
  const labels: Record<string, string> = {
    deny: 'Deny — Block traffic (403)',
    challenge: 'Challenge — Verify at security checkpoint',
    log: 'Log — Monitor without blocking',
    bypass: 'Bypass — Skip other custom rules',
    rate_limit: 'Rate Limit — Enforce request limits',
    redirect: 'Redirect — Send to a different URL',
  };
  return labels[action] || action;
}

/**
 * Human-readable operator label for interactive prompts.
 */
export function getOperatorDisplayName(op: string, neg: boolean): string {
  const labels: Record<string, [string, string]> = {
    eq: ['equals', 'does not equal'],
    inc: ['is any of', 'is not any of'],
    sub: ['contains', 'does not contain'],
    pre: ['starts with', 'does not start with'],
    suf: ['ends with', 'does not end with'],
    re: ['matches regex', 'does not match regex'],
    ex: ['exists', 'does not exist'],
  };
  // Only offered for types that don't take `neg`, so they have no negated label.
  const standaloneLabels: Record<string, string> = {
    neq: 'does not equal',
    ninc: 'is not any of',
    gt: 'is greater than',
    gte: 'is at least',
    lt: 'is less than',
    lte: 'is at most',
  };
  const pair = labels[op];
  if (pair) return neg ? pair[1] : pair[0];
  const label = standaloneLabels[op] ?? op;
  return neg ? `NOT ${label}` : label;
}

/**
 * Operator choices for a select prompt. A leading "!" on the value marks the
 * negated form, which is left out for types that don't take `neg`.
 */
export function getOperatorChoices(
  meta: ConditionTypeMeta | undefined
): { value: string; name: string }[] {
  const negatable = meta?.negatable !== false;
  return (meta?.operators || ['eq']).flatMap(op => [
    { value: op, name: getOperatorDisplayName(op, false) },
    ...(negatable
      ? [{ value: `!${op}`, name: getOperatorDisplayName(op, true) }]
      : []),
  ]);
}

/**
 * Per-type value validation for the interactive builder.
 * Only enforces format constraints where the API strictly requires a specific format.
 * Most types accept any string — the API validates semantics.
 */
export function validateConditionValue(
  val: string,
  meta: ConditionTypeMeta | undefined
): string | true {
  if (!meta?.valueValidation) return true;

  switch (meta.valueValidation) {
    case 'path':
      if (!val.startsWith('/')) return 'Path must start with /';
      return true;
    case 'ip': {
      if (isIP(val)) return true;
      // Check CIDR
      const slashIdx = val.lastIndexOf('/');
      if (slashIdx !== -1) {
        const ip = val.slice(0, slashIdx);
        const prefix = Number.parseInt(val.slice(slashIdx + 1), 10);
        if (isIP(ip) && !Number.isNaN(prefix) && prefix >= 0) return true;
      }
      return 'Please enter a valid IP address or CIDR range.';
    }
    case 'hostname':
      if (!/^[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})*$/.test(val))
        return 'Please enter a valid hostname.';
      return true;
    case 'digits':
      if (!/^\d+$/.test(val)) return 'Please enter digits only.';
      return true;
    case 'http-status':
      return validateHttpStatus(val) ?? true;
    default:
      return true;
  }
}
