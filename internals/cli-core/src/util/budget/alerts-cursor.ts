import type { ValidatedResult } from '../command-validation';
import { INVALID_NEXT_MESSAGE } from '../get-pagination-opts';
import type { BudgetOwner, BudgetQuery, BudgetScope } from './api';
import { isBudgetScope } from './scopes';

/**
 * The `--next` cursor `budgets alerts` prints. The API cursor only marks a
 * position in the list, so this wraps it with the team, the scope filter, and
 * the time window the first page resolved, and every later page reads the
 * same ones.
 */
export interface BudgetAlertsCursor {
  cursor: string;
  /** The team, or the organization for `--organization`. */
  teamId: string;
  /** Omitted means a team. */
  owner?: BudgetOwner['type'];
  /** Epoch ms. */
  since?: number;
  /** Epoch ms. */
  until?: number;
  /** The `--type` or scope option filter, or none for every scope. */
  selector?: BudgetQuery;
}

export function encodeBudgetAlertsCursor(value: BudgetAlertsCursor): string {
  return Buffer.from(
    JSON.stringify({
      c: value.cursor,
      t: value.teamId,
      o: value.owner === 'organization' ? value.owner : undefined,
      s: value.since,
      u: value.until,
      sc: value.selector?.scope,
      si:
        value.selector && 'scopeId' in value.selector
          ? value.selector.scopeId
          : undefined,
    })
  ).toString('base64url');
}

export function decodeBudgetAlertsCursor(
  value: string | undefined
): ValidatedResult<BudgetAlertsCursor | undefined> {
  if (value === undefined) {
    return { valid: true, value: undefined };
  }
  const invalid = {
    valid: false as const,
    code: 'INVALID_NEXT',
    message: INVALID_NEXT_MESSAGE,
  };
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  } catch {
    return invalid;
  }
  if (typeof raw !== 'object' || raw === null) {
    return invalid;
  }
  const { c, t, o, s, u, sc, si } = raw as Record<string, unknown>;
  if (
    typeof c !== 'string' ||
    typeof t !== 'string' ||
    !(
      o === undefined ||
      (o === 'organization' && sc === 'organization' && si === undefined)
    ) ||
    !isOptionalMs(s) ||
    !isOptionalMs(u) ||
    !(sc === undefined || isBudgetScope(sc) || isScopeList(sc)) ||
    !(si === undefined || (typeof si === 'string' && isBudgetScope(sc)))
  ) {
    return invalid;
  }
  let selector: BudgetQuery | undefined;
  if (isScopeList(sc)) {
    selector = { scope: sc };
  } else if (isBudgetScope(sc)) {
    selector = si === undefined ? { scope: sc } : { scope: sc, scopeId: si };
  }
  if (o === 'organization') {
    return {
      valid: true,
      value: {
        cursor: c,
        teamId: t,
        owner: o,
        since: s,
        until: u,
        selector: { scope: 'organization', orgId: t },
      },
    };
  }
  return {
    valid: true,
    value: { cursor: c, teamId: t, since: s, until: u, selector },
  };
}

function isScopeList(value: unknown): value is BudgetScope[] {
  return Array.isArray(value) && value.length > 0 && value.every(isBudgetScope);
}

function isOptionalMs(value: unknown): value is number | undefined {
  return value === undefined || Number.isFinite(value);
}
