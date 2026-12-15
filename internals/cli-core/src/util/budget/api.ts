import type Client from '../client';
import { isAPIError } from '../errors-ts';
import { fetchAllPages } from '../pagination';
import { isPerEntityScope, type BudgetScope } from './scopes';

export { BUDGET_SCOPES, type BudgetScope } from './scopes';

export type BudgetThreshold = {
  percent: number;
  sendNotifications: boolean;
  triggerWebhook: boolean;
  pauseUsage: boolean;
};

/**
 * Picks which budgets a command reads or writes. `scopeId` is the project or
 * product id; team and organization budgets have one slot per team. `orgId`
 * names the organization instead of the current team, which reaches only the
 * organization budget.
 */
export type BudgetSelector = {
  scope: BudgetScope;
  scopeId?: string;
  orgId?: string;
};

/** A list query: one budget's selector, or one or more whole scopes. */
export type BudgetQuery = BudgetSelector | { scope: BudgetScope[] };

export const TEAM_BUDGET: BudgetSelector = { scope: 'team' };

/** `GET /v2/budgets` hides `deleted` budgets unless asked for them. */
export type BudgetStatus = 'active' | 'disabled' | 'deleted';

export interface BudgetWebhook {
  id: string;
  /** Null when the API couldn't read the webhook. */
  url: string | null;
  /** Only in the response that created the webhook. */
  secret?: string;
}

/** A budget as every `/v2/budgets` response returns it. */
export interface Budget {
  id: string;
  /** The owning team. Null for an organization budget. */
  ownerId: string | null;
  scope: BudgetScope;
  /** What the budget covers: the team, organization, project, or product id. */
  scopeId: string | null;
  status: BudgetStatus;
  /** Whole dollars. */
  amount: number;
  thresholds: BudgetThreshold[];
  webhook: BudgetWebhook | null;
  /** Epoch ms. */
  createdAt: number;
  /** Epoch ms. */
  updatedAt: number;
}

/** One page of a v2 list. `next` is null on the last page. */
interface V2Page<T> {
  data: T[];
  pagination: { count: number; next: string | null };
}

export interface CreateBudgetInput {
  /** Whole dollars, minimum 1. */
  amount: number;
  thresholds: BudgetThreshold[];
  webhookUrl?: string;
}

/** Cents. `currentSpend` is null when there is no active subscription or upcoming invoice. */
export interface TeamSpend {
  currentSpend: number | null;
  avgSpend: number | null;
  prevMonthSpend?: number;
}

/** Same percents and flags as the dashboard's `buildBudgetThresholds`. */
export const BUDGET_THRESHOLD_PERCENTS = [50, 75, 100] as const;

/** `--pause` only ever sets `pauseUsage` on this percent. */
export const PAUSE_AT_PERCENT = 100;

export function buildThresholds({
  pause,
  webhookUrl,
}: {
  pause?: boolean;
  webhookUrl?: string;
}): BudgetThreshold[] {
  return BUDGET_THRESHOLD_PERCENTS.map(percent => ({
    percent,
    sendNotifications: true,
    triggerWebhook: Boolean(webhookUrl),
    pauseUsage: percent === PAUSE_AT_PERCENT ? Boolean(pause) : false,
  }));
}

/**
 * Create uses dashboard defaults. Update keeps existing percents and
 * notification flags, and only changes pause/webhook when those flags
 * were passed.
 */
export function thresholdsForSet({
  existing,
  pause,
  pauseSpecified,
  webhookUrl,
  webhookSpecified,
}: {
  existing?: BudgetThreshold[];
  pause: boolean;
  pauseSpecified: boolean;
  webhookUrl?: string;
  webhookSpecified: boolean;
}): BudgetThreshold[] {
  if (!existing?.length) {
    return buildThresholds({ pause, webhookUrl });
  }

  let next = existing.map(threshold => ({ ...threshold }));
  if (pauseSpecified) {
    next = applyPauseToThresholds(next, pause);
  }
  if (webhookSpecified) {
    const triggerWebhook = Boolean(webhookUrl);
    next = next.map(threshold => ({ ...threshold, triggerWebhook }));
  }
  return next;
}

export function hasPauseThreshold(thresholds: BudgetThreshold[]): boolean {
  return thresholds.some(threshold => threshold.percent === PAUSE_AT_PERCENT);
}

/** Percents that would pause somewhere other than 100%. */
export function pausePercentsOutside100(
  thresholds: BudgetThreshold[]
): number[] {
  return thresholds
    .filter(
      threshold =>
        threshold.pauseUsage && threshold.percent !== PAUSE_AT_PERCENT
    )
    .map(threshold => threshold.percent);
}

export function applyPauseToThresholds(
  thresholds: BudgetThreshold[],
  pause: boolean
): BudgetThreshold[] {
  if (!pause) {
    return thresholds.map(threshold => ({ ...threshold, pauseUsage: false }));
  }
  return thresholds.map(threshold => ({
    ...threshold,
    pauseUsage: threshold.percent === PAUSE_AT_PERCENT,
  }));
}

/** The spend endpoint reports cents; budgets, JSON, and tables use dollars. */
export function spendDollars(spend: TeamSpend | null): number | null {
  return spend?.currentSpend == null ? null : spend.currentSpend / 100;
}

export function percentUsed(
  spent: number | null,
  amount: number
): number | null {
  return spent !== null && amount > 0
    ? Math.round((spent / amount) * 100)
    : null;
}

/** The `spend` object in `inspect` and `list` JSON. */
export function spendPayload(spent: number | null, amount: number | null) {
  return {
    currentSpend: spent,
    percentUsed: amount === null ? null : percentUsed(spent, amount),
    unit: 'usd' as const,
  };
}

/**
 * For optional context (spend, recent alerts): fail on the first error
 * instead of retrying, so a 5xx or 429 doesn't stall the command.
 */
export const NO_RETRY = { retries: 0 } as const;

type FetchRetry = { retry?: { retries: number } };

export function budgetPauses(budget: Pick<Budget, 'thresholds'>): boolean {
  return budget.thresholds.some(t => t.pauseUsage);
}

export type BudgetTeam = {
  id: string;
  slug: string;
};

/**
 * Whose budgets a command reaches: the current team, or the organization that
 * `--organization` names.
 */
export type BudgetOwner = BudgetTeam & { type: 'team' | 'organization' };

/** Names the owner in JSON output. */
export function ownerJson(owner: BudgetOwner) {
  return owner.type === 'organization'
    ? { organizationId: owner.id, organizationSlug: owner.slug }
    : { teamId: owner.id, teamSlug: owner.slug };
}

/**
 * A budget as JSON output prints it: the v2 resource, minus the webhook
 * secret, which `set` prints once as `webhookSecret`.
 */
/**
 * Puts `scopeName` after `scopeId`: the team or organization slug, or the
 * project or product name, or null when it couldn't be found.
 */
function withScopeName<T extends { scopeId: string | null }>(
  item: T,
  scopeName: string | null
): T & { scopeName: string | null } {
  return Object.fromEntries(
    Object.entries(item).flatMap(([key, value]) =>
      key === 'scopeId'
        ? [
            [key, value],
            ['scopeName', scopeName],
          ]
        : [[key, value]]
    )
  ) as T & { scopeName: string | null };
}

export function budgetJson(budget: Budget, scopeName: string | null) {
  return withScopeName(
    {
      ...budget,
      webhook: budget.webhook
        ? { id: budget.webhook.id, url: budget.webhook.url }
        : null,
    },
    scopeName
  );
}

export function budgetAlertJson(alert: BudgetAlert, scopeName: string | null) {
  return withScopeName(alert, scopeName);
}

/** Names the budget a command targeted, including when there was none. */
export interface BudgetTargetJson {
  scope: BudgetScope | null;
  scopeId: string | null;
  name: string | null;
}

export function setReceipt({
  owner,
  target,
  outcome,
  budget,
}: {
  owner: BudgetOwner;
  target: BudgetTargetJson;
  outcome: 'created' | 'updated';
  budget: Budget;
}) {
  const webhookSecret = budget.webhook?.secret;
  return {
    ...ownerJson(owner),
    target,
    outcome,
    budget: budgetJson(budget, target.name),
    ...(webhookSecret ? { webhookSecret } : {}),
  };
}

/** `budget` is the deleted budget, or null when there was none. */
export function removeReceipt({
  owner,
  target,
  budget,
}: {
  owner: BudgetOwner;
  target: BudgetTargetJson;
  budget: Budget | null;
}) {
  return {
    ...ownerJson(owner),
    target,
    outcome: budget ? ('deleted' as const) : ('unchanged' as const),
    alreadyAbsent: budget === null,
    budget: budget ? budgetJson(budget, target.name) : null,
  };
}

/** Whole dollars, e.g. `$500` or `$5,000`. */
export function formatUsdWhole(dollars: number): string {
  return `$${dollars.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
}

/** Dollars with cents, e.g. `$125.00` or `$1,234.56`. */
export function formatUsd(dollars: number): string {
  return `$${dollars.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * The team's active budgets, newest first, one per slot. Without a selector,
 * every scope. v2 also lists the previous plan's budgets until they're
 * deleted after a plan change; the current plan's budget is the newer one.
 */
export async function listBudgets(
  client: Client,
  selector?: BudgetQuery
): Promise<Budget[]> {
  const budgets = await fetchAllPages(async next => {
    const params = new URLSearchParams({ limit: '100', status: 'active' });
    setSelectorParams(params, selector);
    if (next) {
      params.set('next', next);
    }
    const page = await client.fetch<V2Page<Budget>>(`/v2/budgets?${params}`, {
      method: 'GET',
      ...ownerOptions(selector),
    });
    return { items: page.data ?? [], next: page.pagination?.next ?? null };
  });
  return newestPerSlot(budgets);
}

/** Team and organization budgets have one slot per owner, whatever `scopeId` holds. */
function newestPerSlot(budgets: Budget[]): Budget[] {
  const seen = new Set<string>();
  return budgets.filter(budget => {
    const target = isPerEntityScope(budget.scope) ? (budget.scopeId ?? '') : '';
    const slot = `${budget.ownerId}:${budget.scope}:${target}`;
    if (seen.has(slot)) {
      return false;
    }
    seen.add(slot);
    return true;
  });
}

/** The newest active budget for this selector. Disabled budgets count as none. */
export async function findBudget(
  client: Client,
  selector: BudgetSelector = TEAM_BUDGET
): Promise<Budget | undefined> {
  const budgets = await listBudgets(client, selector);
  return budgets[0];
}

/**
 * Creates the budget. When the slot still holds a disabled budget, the API
 * answers `409 budget_exists` with its id and status, and that budget is overwritten
 * with these settings and turned on, as the dashboard does: none of its old
 * thresholds, pause, or webhook carry over.
 */
export async function createBudget(
  client: Client,
  input: CreateBudgetInput & BudgetSelector
): Promise<Budget> {
  try {
    return await client.fetch<Budget>(`/v2/budgets${orgQuery(input)}`, {
      method: 'POST',
      ...ownerOptions(input),
      retry: { retries: 0 },
      body: {
        scope: input.scope,
        ...(input.scopeId ? { scopeId: input.scopeId } : {}),
        amount: input.amount,
        thresholds: input.thresholds,
        ...(input.webhookUrl ? { webhookUrl: input.webhookUrl } : {}),
      },
    });
  } catch (err: unknown) {
    const budgetId = existingBudgetId(err);
    if (!budgetId) {
      throw err;
    }
    return updateBudget(
      client,
      budgetId,
      {
        amount: input.amount,
        thresholds: input.thresholds,
        webhookUrl: input.webhookUrl || null,
      },
      input
    );
  }
}

/**
 * A budget left from the team's previous plan, which the API only lets you
 * disable or delete. The current plan's slot is free until cleanup deletes it.
 */
export function isPreviousPlanBudgetError(err: unknown): boolean {
  return isAPIError(err) && err.code === 'budget_not_current';
}

/** The disabled budget holding the slot, from a `409 budget_exists`. An active one is left alone. */
function existingBudgetId(err: unknown): string | undefined {
  if (!isAPIError(err) || err.code !== 'budget_exists') {
    return undefined;
  }
  // APIError copies the error body over its own fields, so `status` is the
  // budget's status from the 409, not the HTTP status.
  const { budgetId, status } = err as { budgetId?: unknown; status?: unknown };
  return status === 'disabled' && typeof budgetId === 'string'
    ? budgetId
    : undefined;
}

export interface UpdateBudgetInput {
  amount: number;
  thresholds: BudgetThreshold[];
  /** A URL sets or replaces the webhook, `null` removes it, omit to keep it. */
  webhookUrl?: string | null;
}

/**
 * Also sends `status: active`, so a disabled budget is turned back on. Pass the
 * selector the budget was found with, so an organization budget is reached by
 * its `orgId`.
 */
export async function updateBudget(
  client: Client,
  budgetId: string,
  input: UpdateBudgetInput,
  selector?: BudgetSelector
): Promise<Budget> {
  return client.fetch<Budget>(budgetPath(budgetId, selector), {
    method: 'PATCH',
    ...ownerOptions(selector),
    retry: { retries: 0 },
    body: {
      amount: input.amount,
      thresholds: input.thresholds,
      status: 'active',
      ...(input.webhookUrl !== undefined
        ? { webhookUrl: input.webhookUrl }
        : {}),
    },
  });
}

/**
 * Deletes the budget and returns it; the API keeps it as history with
 * `status: 'deleted'`.
 */
export async function removeBudget(
  client: Client,
  budgetId: string,
  selector?: BudgetSelector
): Promise<Budget> {
  return client.fetch<Budget>(budgetPath(budgetId, selector), {
    method: 'DELETE',
    ...ownerOptions(selector),
  });
}

function budgetPath(budgetId: string, selector: BudgetSelector | undefined) {
  return `/v2/budgets/${encodeURIComponent(budgetId)}${orgQuery(selector)}`;
}

/**
 * Current spend only (`include=current`): the issued-invoice history is unused
 * here, and a failed history read would fail the whole response.
 * With `orgId`, the organization's spend, read by its ID instead of a team.
 */
export async function getTeamSpend(
  client: Client,
  teamId: string,
  selector: BudgetSelector = TEAM_BUDGET,
  { retry }: FetchRetry = {}
): Promise<TeamSpend> {
  if (selector.orgId) {
    // The organization is in the path; an `orgId` query would be ambiguous.
    const params = new URLSearchParams({
      scope: selector.scope,
      include: 'current',
    });
    const { data } = await client.fetch<{ data: TeamSpend }>(
      `/v2/organizations/${encodeURIComponent(selector.orgId)}/budget-spend?${params}`,
      { method: 'GET', ...ownerOptions(selector), ...(retry ? { retry } : {}) }
    );
    return data ?? { currentSpend: null, avgSpend: null };
  }
  // Unversioned: `GET /v1/teams/:id/spend` injects path `version` into the
  // query, and the spend schema rejects it (`additionalProperties: false`).
  // The team spend endpoint also rejects `scope`; omit it for the team gauge.
  const params = new URLSearchParams();
  if (selector.scope !== 'team') {
    setSelectorParams(params, selector);
  }
  params.set('include', 'current');
  const { data } = await client.fetch<{ data: TeamSpend }>(
    `/teams/${encodeURIComponent(teamId)}/spend?${params}`,
    { method: 'GET', ...(retry ? { retry } : {}) }
  );
  return data ?? { currentSpend: null, avgSpend: null };
}

/**
 * One threshold crossing, as `GET /v2/budget-alerts` returns it. The threshold
 * flags are what it was configured to do when it fired, not whether the action
 * ran. `budgetId` may name a budget that has since been deleted.
 */
export interface BudgetAlert {
  id: string;
  budgetId: string;
  /** The owning team. Null for an organization budget's alert. */
  ownerId: string | null;
  scope: BudgetScope;
  /** The budget's `scopeId` when the alert fired. */
  scopeId: string | null;
  /** Epoch ms. */
  triggeredAt: number;
  /** Epoch ms. */
  period: { start: number; end: number };
  /** Whole dollars the budget had when the alert fired. */
  budgetAmount: number;
  /** USD decimal string: spend when the alert fired. */
  spent: string;
  threshold: BudgetThreshold & { amount: string };
}

export interface BudgetAlertsPage {
  data: BudgetAlert[];
  next: string | null;
}

export interface BudgetAlertsQuery {
  budgetId?: string;
  /** Epoch ms. */
  since?: number;
  /** Epoch ms. */
  until?: number;
  /** 1–100; the API defaults to 20. */
  limit?: number;
  next?: string;
}

/** Without a selector, lists alerts from every scope. */
export async function listBudgetAlerts(
  client: Client,
  selector: BudgetQuery | undefined,
  query: BudgetAlertsQuery = {},
  { retry }: FetchRetry = {}
): Promise<BudgetAlertsPage> {
  const params = new URLSearchParams();
  setSelectorParams(params, selector);
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) {
      params.set(key, String(value));
    }
  }
  const page = await client.fetch<V2Page<BudgetAlert>>(
    `/v2/budget-alerts?${params}`,
    { method: 'GET', ...ownerOptions(selector), ...(retry ? { retry } : {}) }
  );
  return { data: page.data ?? [], next: page.pagination?.next ?? null };
}

/** A product a budget can cover, from `GET /v2/budget-products`. */
export interface BudgetProduct {
  /** Copper product id: the `scopeId` of a product budget. */
  id: string;
  name: string;
  /** The team's active or disabled budget for this product. */
  budgetId: string | null;
  /** The product's budgets can pause usage. Absent from older API responses. */
  pausable?: boolean;
}

/** The metered products on the team's plan. The API returns them on one page. */
export async function listBudgetProducts(
  client: Client
): Promise<BudgetProduct[]> {
  const page = await client.fetch<V2Page<BudgetProduct>>(
    '/v2/budget-products',
    { method: 'GET' }
  );
  return page.data ?? [];
}

function setSelectorParams(
  params: URLSearchParams,
  selector: BudgetQuery | undefined
) {
  if (!selector) {
    return;
  }
  if (Array.isArray(selector.scope)) {
    params.set('scope', selector.scope.join(','));
    return;
  }
  params.set('scope', selector.scope);
  if ('scopeId' in selector && selector.scopeId) {
    params.set('scopeId', selector.scopeId);
  }
  if ('orgId' in selector && selector.orgId) {
    params.set('orgId', selector.orgId);
  }
}

function orgIdOf(selector: BudgetQuery | undefined): string | undefined {
  return selector && 'orgId' in selector ? selector.orgId : undefined;
}

/** `orgId` and `teamId` together are ambiguous, so the client must not add the current team. */
function ownerOptions(selector: BudgetQuery | undefined) {
  return orgIdOf(selector) ? { useCurrentTeam: false } : {};
}

function orgQuery(selector: BudgetQuery | undefined): string {
  const orgId = orgIdOf(selector);
  return orgId ? `?${new URLSearchParams({ orgId })}` : '';
}
