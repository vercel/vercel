import type Client from '../../util/client';
import type { JSONObject } from '@vercel-internals/types';
import { isAPIError, type APIError } from '../../util/errors-ts';
import { isInvalidTokenApiError } from '../../util/error-recovery';
import { INVALID_NEXT_MESSAGE } from '../../util/get-pagination-opts';
import { AGENT_REASON, AGENT_STATUS } from '../../util/agent-output-constants';
import { remoteText } from '../../util/output/remote-text';
import { fetchAllPages, PaginationError } from '../../util/pagination';
import {
  MalformedApiResponseError,
  normalizeAutomation,
  normalizePlan,
  normalizeRun,
  normalizeValidationResult,
  type ApprovalStatus,
  type Automation,
  type AutomationStatus,
  type ListPage,
  type Plan,
  type Run,
  type RunStatus,
  type TriggerType,
  type ValidationResult,
} from './types';
import { fail, step, type AutomationFailure } from './shared';
import type { JsonNextStep } from '../../util/json-output';

const AUTOMATIONS_BASE = '/v1/automations';
const MAX_FILTERED_PAGES = 100;

/**
 * Classifies network/dropped-connection failures vs HTTP API errors.
 */
export function isNetworkError(err: unknown): boolean {
  if (isAPIError(err)) return false;
  if (!(err instanceof Error)) return false;
  const code = (err as NodeJS.ErrnoException).code ?? '';
  if (
    [
      'ECONNRESET',
      'ECONNREFUSED',
      'ETIMEDOUT',
      'ENOTFOUND',
      'EAI_AGAIN',
      'EPIPE',
      'UND_ERR_CONNECT_TIMEOUT',
      'UND_ERR_SOCKET',
      'UND_ERR_HEADERS_TIMEOUT',
      'UND_ERR_BODY_TIMEOUT',
      'FETCH_ERROR',
    ].includes(code)
  ) {
    return true;
  }
  return (
    err.name === 'FetchError' ||
    err.name === 'TypeError' ||
    err.name === 'TimeoutError' ||
    /network|socket hang up|econnreset|fetch failed|timed out/i.test(
      err.message
    )
  );
}

/**
 * Maps an Automations API error (or dropped connection on a mutation) into the
 * RFC error envelope and exit code.
 */
export function handleAutomationsApiError(
  client: Client,
  json: boolean,
  err: unknown,
  context: {
    action: string;
    isMutation?: boolean;
    recoveryStep?: JsonNextStep;
    targetId?: string;
    resourceKind?: 'automation' | 'run' | 'plan';
    idempotencyKey?: string;
  }
): number {
  if (
    err instanceof MalformedApiResponseError ||
    err instanceof PaginationError
  ) {
    return fail(
      client,
      json,
      {
        reason: AGENT_REASON.API_ERROR,
        message: `Failed to ${context.action}. ${err.message}`,
      },
      1
    );
  }

  if (!isAPIError(err)) {
    if (isNetworkError(err)) {
      if (context.isMutation) {
        return fail(
          client,
          json,
          {
            reason: AGENT_REASON.UNKNOWN_OUTCOME,
            message: `Can't confirm whether ${context.action} finished. The connection failed before a response was received.`,
            retryable: false,
            data: {
              remote: 'unknown',
              ...(context.targetId ? { resourceId: context.targetId } : {}),
              ...(context.idempotencyKey
                ? { idempotencyKey: context.idempotencyKey }
                : {}),
            },
            ...(context.recoveryStep ? { next: [context.recoveryStep] } : {}),
          },
          1
        );
      }
      return fail(
        client,
        json,
        {
          reason: AGENT_REASON.NETWORK_ERROR,
          message: `Couldn't reach the Vercel API to ${context.action}.`,
          retryable: true,
        },
        1
      );
    }
    throw err;
  }

  return mapApiError(client, json, err, context);
}

function extractRequestId(err: APIError): string | undefined {
  const anyErr = err as unknown as Record<string, unknown>;
  if (typeof anyErr.requestId === 'string') return anyErr.requestId;
  return undefined;
}

function extractErrorData(err: APIError): Record<string, unknown> {
  const anyErr = err as unknown as Record<string, unknown>;
  const data: Record<string, unknown> = {};
  if (typeof anyErr.dashboardUrl === 'string') {
    data.dashboardUrl = anyErr.dashboardUrl;
  }
  if (typeof anyErr.link === 'string') {
    data.link = anyErr.link;
  }
  if (Array.isArray(anyErr.issues)) {
    data.issues = anyErr.issues;
  }
  if (Array.isArray(anyErr.matches)) {
    data.matches = anyErr.matches;
  }
  if (anyErr.data && typeof anyErr.data === 'object') {
    Object.assign(data, anyErr.data as Record<string, unknown>);
  }
  return data;
}

function mapApiError(
  client: Client,
  json: boolean,
  err: APIError,
  context: {
    action: string;
    isMutation?: boolean;
    recoveryStep?: JsonNextStep;
    targetId?: string;
    resourceKind?: 'automation' | 'run' | 'plan';
    idempotencyKey?: string;
  }
): number {
  const code = err.code ?? '';
  const remote = err.serverMessage ? remoteText(err.serverMessage) : '';
  const requestId = extractRequestId(err);
  const extraData = extractErrorData(err);

  const withRemote = (failure: AutomationFailure): AutomationFailure => ({
    ...failure,
    ...(requestId ? { requestId } : {}),
    ...(remote ? { detail: `Vercel API: ${remote}` } : {}),
    data: {
      ...extraData,
      ...(remote ? { remoteMessage: remote } : {}),
      ...failure.data,
    },
  });

  // Invalid or expired credentials take precedence over generic 401/403
  if (isInvalidTokenApiError(err)) {
    return fail(
      client,
      json,
      withRemote({
        status: AGENT_STATUS.ACTION_REQUIRED,
        reason: AGENT_REASON.LOGIN_REQUIRED,
        userActionRequired: true,
        message: `Your Vercel authentication token is missing or expired. Log in before trying to ${context.action}.`,
      }),
      1
    );
  }

  // Feature flags disabled on server
  if (code === 'feature_not_enabled') {
    return fail(
      client,
      json,
      withRemote({
        reason: AGENT_REASON.FEATURE_NOT_ENABLED,
        message: `Automations are not enabled for this team to ${context.action}.`,
      }),
      1
    );
  }

  // Write approval boundary (e.g. Vercel Agent session credential)
  if (code === 'user_action_required') {
    const link =
      typeof extraData.dashboardUrl === 'string'
        ? extraData.dashboardUrl
        : typeof extraData.link === 'string'
          ? extraData.link
          : undefined;
    return fail(
      client,
      json,
      withRemote({
        status: AGENT_STATUS.ACTION_REQUIRED,
        reason: AGENT_REASON.USER_ACTION_REQUIRED,
        userActionRequired: true,
        message: `A team member must approve this action in the Vercel dashboard.`,
        ...(link ? { data: { dashboardUrl: link } } : {}),
      }),
      1
    );
  }

  if (code === 'invalid_script') {
    return fail(
      client,
      json,
      withRemote({
        reason: AGENT_REASON.INVALID_SCRIPT,
        message: `Can't ${context.action}. The automation script is invalid.`,
      }),
      1
    );
  }

  if (code === 'invalid_pagination_cursor' || code === 'invalid_cursor') {
    return fail(
      client,
      json,
      withRemote({
        reason: AGENT_REASON.INVALID_NEXT,
        message: INVALID_NEXT_MESSAGE,
      }),
      2
    );
  }

  if (code === 'invalid_config') {
    return fail(
      client,
      json,
      withRemote({
        reason: AGENT_REASON.INVALID_INPUT,
        message: `Can't ${context.action}. The automation config is invalid.`,
      }),
      2
    );
  }

  if (code === 'invalid_input' || code === 'automation_run_input_rejected') {
    return fail(
      client,
      json,
      withRemote({
        reason: AGENT_REASON.INVALID_INPUT,
        message: `Can't ${context.action}. The run input is invalid.`,
      }),
      2
    );
  }

  if (code === 'package_in_use') {
    return fail(
      client,
      json,
      withRemote({
        reason: AGENT_REASON.PACKAGE_IN_USE,
        message: `Can't ${context.action}. An automation with that package name already exists.`,
        next: [step(client, ['list'], 'List existing automations')],
      }),
      1
    );
  }

  if (
    code === 'operation_not_allowed' ||
    code === 'automation_update_rejected'
  ) {
    return fail(
      client,
      json,
      withRemote({
        reason: AGENT_REASON.OPERATION_NOT_ALLOWED,
        message: `Can't ${context.action}. This automation does not allow that operation.`,
      }),
      1
    );
  }

  if (code === 'automation_update_conflict') {
    return fail(
      client,
      json,
      withRemote({
        reason: AGENT_REASON.AUTOMATION_UPDATE_CONFLICT,
        message: `Can't ${context.action}. The automation changed while it was being updated.`,
        retryable: false,
        next: context.targetId
          ? [
              step(
                client,
                ['inspect', context.targetId],
                'Inspect the latest automation state before retrying'
              ),
            ]
          : [step(client, ['list'], 'List automations')],
      }),
      1
    );
  }

  if (code === 'plan_not_approved' || code === 'automation_trigger_rejected') {
    const isManualRejected = /manual trigger/i.test(remote);
    if (isManualRejected) {
      return fail(
        client,
        json,
        withRemote({
          reason: AGENT_REASON.OPERATION_NOT_ALLOWED,
          message: `Can't ${context.action}. This automation does not declare a manual trigger.`,
        }),
        1
      );
    }
    return fail(
      client,
      json,
      withRemote({
        reason: AGENT_REASON.PLAN_NOT_APPROVED,
        message: `Can't ${context.action}. Permissions must be fully approved first.`,
      }),
      1
    );
  }

  if (code === 'plan_already_started') {
    return fail(
      client,
      json,
      withRemote({
        reason: AGENT_REASON.PLAN_ALREADY_STARTED,
        message: `Can't ${context.action}. This Plan has already started.`,
        ...(context.targetId
          ? {
              next: [
                step(
                  client,
                  ['plans', 'inspect', context.targetId],
                  'Inspect the Plan status'
                ),
              ],
            }
          : {}),
      }),
      1
    );
  }

  if (err.status === 404 || code === 'not_found') {
    if (context.resourceKind === 'run') {
      return fail(
        client,
        json,
        withRemote({
          reason: AGENT_REASON.AUTOMATION_RUN_NOT_FOUND,
          message: context.targetId
            ? `Couldn't find automation run ${context.targetId}.`
            : "Couldn't find that automation run.",
          next: [step(client, ['runs', 'list'], 'List recent runs')],
        }),
        1
      );
    }
    if (context.resourceKind === 'plan') {
      return fail(
        client,
        json,
        withRemote({
          reason: AGENT_REASON.PLAN_NOT_FOUND,
          message: context.targetId
            ? `Couldn't find Plan ${context.targetId}.`
            : "Couldn't find that Plan.",
          next: [step(client, ['plans', 'list'], 'List Plans')],
        }),
        1
      );
    }
    return fail(
      client,
      json,
      withRemote({
        reason: AGENT_REASON.AUTOMATION_NOT_FOUND,
        message: context.targetId
          ? `Couldn't find automation ${context.targetId}.`
          : "Couldn't find that automation.",
        next: [step(client, ['list'], 'List team automations')],
      }),
      1
    );
  }

  if (err.status === 403) {
    return fail(
      client,
      json,
      withRemote({
        reason: AGENT_REASON.PERMISSION_DENIED,
        message: `You can't ${context.action}. Your role or token lacks permission for this action.`,
      }),
      1
    );
  }

  if (err.status === 429) {
    const retryAfter =
      typeof err.retryAfterMs === 'number'
        ? Math.ceil(err.retryAfterMs / 1000)
        : undefined;
    return fail(
      client,
      json,
      withRemote({
        reason: AGENT_REASON.RATE_LIMITED,
        message: 'Too many requests to the Vercel API. Try again later.',
        ...(retryAfter !== undefined ? { retryAfter } : {}),
        retryable: !context.isMutation,
      }),
      1
    );
  }

  if (context.isMutation && err.status >= 500) {
    return fail(
      client,
      json,
      withRemote({
        reason: AGENT_REASON.UNKNOWN_OUTCOME,
        message: `Can't confirm whether ${context.action} finished. The Vercel API returned a server error.`,
        retryable: false,
        data: {
          remote: 'unknown',
          httpStatus: err.status,
          ...(context.targetId ? { resourceId: context.targetId } : {}),
          ...(context.idempotencyKey
            ? { idempotencyKey: context.idempotencyKey }
            : {}),
        },
        ...(context.recoveryStep ? { next: [context.recoveryStep] } : {}),
      }),
      1
    );
  }

  return fail(
    client,
    json,
    withRemote({
      reason: AGENT_REASON.API_ERROR,
      message: `Failed to ${context.action}.`,
      data: { httpStatus: err.status },
      retryable: !context.isMutation && err.status >= 500,
    }),
    1
  );
}

// ---------------------------------------------------------------------------
// Automations endpoints
// ---------------------------------------------------------------------------

function extractCollectionItems(
  data: unknown,
  altKey: 'automations' | 'runs' | 'plans',
  resourceLabel: string
): { items: unknown[]; next: string | null } {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new MalformedApiResponseError(
      `The Vercel API returned a malformed ${resourceLabel} list response.`
    );
  }
  const rec = data as Record<string, unknown>;
  const rawItems = Array.isArray(rec.items)
    ? rec.items
    : Array.isArray(rec[altKey])
      ? (rec[altKey] as unknown[])
      : undefined;
  if (!rawItems) {
    throw new MalformedApiResponseError(
      `The Vercel API returned a malformed ${resourceLabel} list response.`
    );
  }
  const pagination =
    rec.pagination && typeof rec.pagination === 'object'
      ? (rec.pagination as { next?: unknown })
      : undefined;
  const next =
    typeof pagination?.next === 'string' && pagination.next.length > 0
      ? pagination.next
      : null;
  return { items: rawItems, next };
}

export async function listAutomationsPage(
  client: Client,
  teamId: string,
  opts: {
    status?: AutomationStatus;
    approval?: ApprovalStatus;
    limit?: number;
    cursor?: string;
  } = {}
): Promise<ListPage<Automation>> {
  const query = new URLSearchParams();
  if (opts.limit !== undefined) query.set('limit', String(opts.limit));
  if (opts.cursor) query.set('cursor', opts.cursor);
  if (opts.status) query.set('status', opts.status);
  if (opts.approval) query.set('approval', opts.approval);
  const qs = query.toString();
  const data = await client.fetch<unknown>(
    `${AUTOMATIONS_BASE}${qs ? `?${qs}` : ''}`,
    {
      accountId: teamId,
    }
  );
  const { items, next } = extractCollectionItems(
    data,
    'automations',
    'automations'
  );
  return {
    items: items.map(item => normalizeAutomation(item)),
    pagination: { next },
  };
}

/**
 * Fetches up to `limit` automations matching optional filters, paging
 * internally if the server returns partial filtered pages.
 */
export async function listAutomationsFiltered(
  client: Client,
  teamId: string,
  opts: {
    status?: AutomationStatus;
    approval?: ApprovalStatus;
    limit: number;
    cursor?: string;
  }
): Promise<ListPage<Automation>> {
  const collected: Automation[] = [];
  const seenCursors = new Set<string>();
  let cursor = opts.cursor;
  let nextCursor: string | null = null;

  for (let pages = 0; pages < MAX_FILTERED_PAGES; pages++) {
    const remaining = opts.limit - collected.length;
    const page = await listAutomationsPage(client, teamId, {
      status: opts.status,
      approval: opts.approval,
      limit: remaining,
      cursor,
    });
    const matched = page.items.filter(item => {
      if (opts.status && item.status !== opts.status) return false;
      if (opts.approval && item.planTemplate.approval !== opts.approval) {
        return false;
      }
      return true;
    });
    collected.push(...matched);
    nextCursor = page.pagination.next;
    if (!nextCursor || collected.length >= opts.limit) break;
    if (seenCursors.has(nextCursor) || nextCursor === cursor) {
      throw new PaginationError(
        'Pagination returned a cursor it already returned. The list is incomplete.'
      );
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  return {
    items: collected.slice(0, opts.limit),
    pagination: { next: nextCursor },
  };
}

/**
 * Direct `GET /v1/automations/{id}` lookup (unified public API).
 */
export async function getAutomationById(
  client: Client,
  teamId: string,
  id: string,
  opts: { includeScript?: boolean } = {}
): Promise<Automation> {
  const query = new URLSearchParams();
  if (opts.includeScript) query.set('includeScript', 'true');
  const qs = query.toString();
  const data = await client.fetch<Record<string, unknown>>(
    `${AUTOMATIONS_BASE}/${encodeURIComponent(id)}${qs ? `?${qs}` : ''}`,
    { accountId: teamId }
  );
  const raw =
    data.automation && typeof data.automation === 'object'
      ? data.automation
      : data;
  return normalizeAutomation(raw);
}

export type ResolveAutomationResult =
  | { status: 'found'; automation: Automation }
  | { status: 'not_found' }
  | { status: 'ambiguous'; matches: Automation[] };

/**
 * Resolves `<automation>`: IDs (`auto_...`) via direct `GET /v1/automations/{id}`,
 * otherwise exact name match across the team's automations, followed by a direct
 * lookup by ID so callers always receive the full record.
 */
export async function resolveAutomationTarget(
  client: Client,
  teamId: string,
  target: string,
  opts: { includeScript?: boolean } = {}
): Promise<ResolveAutomationResult> {
  if (target.startsWith('auto_')) {
    try {
      const automation = await getAutomationById(client, teamId, target, opts);
      return { status: 'found', automation };
    } catch (err) {
      if (isAPIError(err) && err.status === 404) {
        return { status: 'not_found' };
      }
      throw err;
    }
  }

  // Exact name lookup across all team automations with cursor/page guards
  const allAutomations = await fetchAllPages<Automation>(async next => {
    const page = await listAutomationsPage(client, teamId, {
      limit: 100,
      cursor: next,
    });
    return {
      items: page.items,
      next: page.pagination.next,
    };
  });
  const matches = allAutomations.filter(item => item.name === target);

  if (matches.length === 0) {
    return { status: 'not_found' };
  }
  if (matches.length > 1) {
    return { status: 'ambiguous', matches };
  }
  const full = await getAutomationById(client, teamId, matches[0].id, {
    includeScript: opts.includeScript,
  });
  return { status: 'found', automation: full };
}

export async function createAutomation(
  client: Client,
  teamId: string,
  body: {
    script: string;
    configValues?: Record<string, unknown>;
    status: AutomationStatus;
  },
  idempotencyKey: string
): Promise<Automation> {
  const data = await client.fetch<Record<string, unknown>>(AUTOMATIONS_BASE, {
    method: 'POST',
    accountId: teamId,
    headers: { 'Idempotency-Key': idempotencyKey },
    body: body as unknown as JSONObject,
    retry: { retries: 0 },
  });
  const raw =
    data.automation && typeof data.automation === 'object'
      ? data.automation
      : data;
  return normalizeAutomation(raw);
}

export async function updateAutomation(
  client: Client,
  teamId: string,
  id: string,
  patch: {
    script?: string;
    configValues?: Record<string, unknown>;
    status?: AutomationStatus;
  },
  opts?: { ifMatch?: string }
): Promise<Automation> {
  const data = await client.fetch<Record<string, unknown>>(
    `${AUTOMATIONS_BASE}/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      accountId: teamId,
      ...(opts?.ifMatch ? { headers: { 'If-Match': opts.ifMatch } } : {}),
      body: patch as unknown as JSONObject,
      retry: { retries: 0 },
    }
  );
  const raw =
    data.automation && typeof data.automation === 'object'
      ? data.automation
      : data;
  return normalizeAutomation(raw);
}

export async function deleteAutomation(
  client: Client,
  teamId: string,
  id: string
): Promise<void> {
  await client.fetch(`${AUTOMATIONS_BASE}/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    accountId: teamId,
    json: false,
    retry: { retries: 0 },
  });
}

export async function approveAutomationTemplate(
  client: Client,
  teamId: string,
  id: string,
  body: { planTemplateId: string; scriptDigest: string },
  idempotencyKey: string
): Promise<{ automation: Automation; outcome?: string }> {
  const data = await client.fetch<Record<string, unknown>>(
    `${AUTOMATIONS_BASE}/${encodeURIComponent(id)}/approve`,
    {
      method: 'POST',
      accountId: teamId,
      headers: { 'Idempotency-Key': idempotencyKey },
      body,
      retry: { retries: 0 },
    }
  );
  const raw =
    data.automation && typeof data.automation === 'object'
      ? data.automation
      : data;
  return {
    automation: normalizeAutomation(raw),
    ...(typeof data.outcome === 'string' ? { outcome: data.outcome } : {}),
  };
}

export async function revokeAutomationTemplate(
  client: Client,
  teamId: string,
  id: string,
  body: { planTemplateId?: string }
): Promise<{ automation: Automation; outcome?: string }> {
  const data = await client.fetch<Record<string, unknown>>(
    `${AUTOMATIONS_BASE}/${encodeURIComponent(id)}/revoke`,
    {
      method: 'POST',
      accountId: teamId,
      body,
      retry: { retries: 0 },
    }
  );
  const raw =
    data.automation && typeof data.automation === 'object'
      ? data.automation
      : data;
  return {
    automation: normalizeAutomation(raw),
    ...(typeof data.outcome === 'string' ? { outcome: data.outcome } : {}),
  };
}

export async function triggerManualRun(
  client: Client,
  teamId: string,
  automationId: string,
  body: { input?: Record<string, unknown> },
  idempotencyKey: string
): Promise<Run> {
  const query = new URLSearchParams({ automationId });
  const data = await client.fetch<Record<string, unknown>>(
    `${AUTOMATIONS_BASE}/runs?${query}`,
    {
      method: 'POST',
      accountId: teamId,
      headers: { 'Idempotency-Key': idempotencyKey },
      body: body as unknown as JSONObject,
      retry: { retries: 0 },
    }
  );
  const raw = data.run && typeof data.run === 'object' ? data.run : data;
  return normalizeRun(raw);
}

export async function validateScriptServer(
  client: Client,
  teamId: string,
  script: string
): Promise<ValidationResult> {
  const data = await client.fetch<unknown>(`${AUTOMATIONS_BASE}/validate`, {
    method: 'POST',
    accountId: teamId,
    body: { script },
  });
  return normalizeValidationResult(data);
}

// ---------------------------------------------------------------------------
// Runs endpoints
// ---------------------------------------------------------------------------

export async function listRunsFiltered(
  client: Client,
  teamId: string,
  opts: {
    automationId?: string;
    status?: RunStatus;
    trigger?: TriggerType;
    since?: Date;
    until?: Date;
    limit: number;
    cursor?: string;
  }
): Promise<ListPage<Run>> {
  const collected: Run[] = [];
  const seenCursors = new Set<string>();
  let cursor = opts.cursor;
  let nextCursor: string | null = null;
  const path = opts.automationId
    ? `${AUTOMATIONS_BASE}/${encodeURIComponent(opts.automationId)}/runs`
    : `${AUTOMATIONS_BASE}/runs`;

  for (let pages = 0; pages < MAX_FILTERED_PAGES; pages++) {
    const query = new URLSearchParams();
    query.set('limit', String(opts.limit - collected.length));
    if (cursor) query.set('cursor', cursor);
    if (opts.status) query.set('status', opts.status);
    if (opts.trigger) query.set('trigger', opts.trigger);
    if (opts.since) query.set('since', opts.since.toISOString());
    if (opts.until) query.set('until', opts.until.toISOString());

    const data = await client.fetch<unknown>(`${path}?${query}`, {
      accountId: teamId,
    });

    const { items: rawItems, next } = extractCollectionItems(
      data,
      'runs',
      'runs'
    );
    const normalized = rawItems.map(item => normalizeRun(item));
    const filtered = normalized.filter(run => {
      if (opts.status && run.status !== opts.status) return false;
      if (opts.trigger && run.trigger.type !== opts.trigger) return false;
      const startedMs = Date.parse(run.startedAt);
      if (
        opts.since &&
        Number.isFinite(startedMs) &&
        startedMs < opts.since.getTime()
      ) {
        return false;
      }
      if (
        opts.until &&
        Number.isFinite(startedMs) &&
        startedMs > opts.until.getTime()
      ) {
        return false;
      }
      return true;
    });
    collected.push(...filtered);
    nextCursor = next;
    if (!nextCursor || collected.length >= opts.limit) break;
    if (seenCursors.has(nextCursor) || nextCursor === cursor) {
      throw new PaginationError(
        'Pagination returned a cursor it already returned. The list is incomplete.'
      );
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  return {
    items: collected.slice(0, opts.limit),
    pagination: { next: nextCursor },
  };
}

/** Bare run lookup (`GET /v1/automations/runs/{runId}`). */
export async function getRunById(
  client: Client,
  teamId: string,
  runId: string,
  opts?: { signal?: AbortSignal }
): Promise<Run> {
  const data = await client.fetch<Record<string, unknown>>(
    `${AUTOMATIONS_BASE}/runs/${encodeURIComponent(runId)}`,
    {
      accountId: teamId,
      ...(opts?.signal ? { signal: opts.signal } : {}),
    }
  );
  const raw = data.run && typeof data.run === 'object' ? data.run : data;
  return normalizeRun(raw);
}

export async function cancelRun(
  client: Client,
  teamId: string,
  runId: string
): Promise<{ run: Run; outcome?: string }> {
  const data = await client.fetch<Record<string, unknown>>(
    `${AUTOMATIONS_BASE}/runs/${encodeURIComponent(runId)}/cancel`,
    {
      method: 'POST',
      accountId: teamId,
      retry: { retries: 0 },
    }
  );
  const raw = data.run && typeof data.run === 'object' ? data.run : data;
  return {
    run: normalizeRun(raw),
    ...(typeof data.outcome === 'string' ? { outcome: data.outcome } : {}),
  };
}

// ---------------------------------------------------------------------------
// Plans endpoints
// ---------------------------------------------------------------------------

export async function listPlansFiltered(
  client: Client,
  teamId: string,
  opts: {
    status?: ApprovalStatus;
    automationId?: string;
    runId?: string;
    limit: number;
    cursor?: string;
  }
): Promise<ListPage<Plan>> {
  const collected: Plan[] = [];
  const seenCursors = new Set<string>();
  let cursor = opts.cursor;
  let nextCursor: string | null = null;

  for (let pages = 0; pages < MAX_FILTERED_PAGES; pages++) {
    const query = new URLSearchParams();
    query.set('limit', String(opts.limit - collected.length));
    if (cursor) query.set('cursor', cursor);
    if (opts.status) query.set('status', opts.status);
    if (opts.automationId) query.set('automationId', opts.automationId);
    if (opts.runId) query.set('runId', opts.runId);

    const data = await client.fetch<unknown>(
      `${AUTOMATIONS_BASE}/plans?${query}`,
      { accountId: teamId }
    );

    const { items: rawItems, next } = extractCollectionItems(
      data,
      'plans',
      'plans'
    );
    const normalized = rawItems.map(item => normalizePlan(item));
    const filtered = normalized.filter(plan => {
      if (opts.status && plan.approval !== opts.status) return false;
      if (opts.automationId && plan.automationId !== opts.automationId) {
        return false;
      }
      if (opts.runId && plan.runId !== opts.runId) return false;
      return true;
    });
    collected.push(...filtered);
    nextCursor = next;
    if (!nextCursor || collected.length >= opts.limit) break;
    if (seenCursors.has(nextCursor) || nextCursor === cursor) {
      throw new PaginationError(
        'Pagination returned a cursor it already returned. The list is incomplete.'
      );
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  return {
    items: collected.slice(0, opts.limit),
    pagination: { next: nextCursor },
  };
}

export async function getPlanById(
  client: Client,
  teamId: string,
  planId: string,
  opts?: { signal?: AbortSignal }
): Promise<Plan> {
  const data = await client.fetch<Record<string, unknown>>(
    `${AUTOMATIONS_BASE}/plans/${encodeURIComponent(planId)}`,
    {
      accountId: teamId,
      ...(opts?.signal ? { signal: opts.signal } : {}),
    }
  );
  const raw = data.plan && typeof data.plan === 'object' ? data.plan : data;
  return normalizePlan(raw);
}

export async function approvePlan(
  client: Client,
  teamId: string,
  planId: string,
  opts: { run: boolean },
  idempotencyKey: string
): Promise<{ plan: Plan; outcome?: string }> {
  const data = await client.fetch<Record<string, unknown>>(
    `${AUTOMATIONS_BASE}/plans/${encodeURIComponent(planId)}/approve`,
    {
      method: 'POST',
      accountId: teamId,
      headers: { 'Idempotency-Key': idempotencyKey },
      body: { run: opts.run },
      retry: { retries: 0 },
    }
  );
  const raw = data.plan && typeof data.plan === 'object' ? data.plan : data;
  return {
    plan: normalizePlan(raw),
    ...(typeof data.outcome === 'string' ? { outcome: data.outcome } : {}),
  };
}

export async function rejectPlan(
  client: Client,
  teamId: string,
  planId: string,
  body: { message?: string }
): Promise<{ plan: Plan; outcome?: string }> {
  const data = await client.fetch<Record<string, unknown>>(
    `${AUTOMATIONS_BASE}/plans/${encodeURIComponent(planId)}/reject`,
    {
      method: 'POST',
      accountId: teamId,
      body,
      retry: { retries: 0 },
    }
  );
  const raw = data.plan && typeof data.plan === 'object' ? data.plan : data;
  return {
    plan: normalizePlan(raw),
    ...(typeof data.outcome === 'string' ? { outcome: data.outcome } : {}),
  };
}

export async function revokePlan(
  client: Client,
  teamId: string,
  planId: string
): Promise<{ plan: Plan; outcome?: string }> {
  const data = await client.fetch<Record<string, unknown>>(
    `${AUTOMATIONS_BASE}/plans/${encodeURIComponent(planId)}/revoke`,
    {
      method: 'POST',
      accountId: teamId,
      retry: { retries: 0 },
    }
  );
  const raw = data.plan && typeof data.plan === 'object' ? data.plan : data;
  return {
    plan: normalizePlan(raw),
    ...(typeof data.outcome === 'string' ? { outcome: data.outcome } : {}),
  };
}

export async function runPlan(
  client: Client,
  teamId: string,
  planId: string,
  idempotencyKey: string
): Promise<{ plan: Plan; outcome?: string }> {
  const data = await client.fetch<Record<string, unknown>>(
    `${AUTOMATIONS_BASE}/plans/${encodeURIComponent(planId)}/run`,
    {
      method: 'POST',
      accountId: teamId,
      headers: { 'Idempotency-Key': idempotencyKey },
      retry: { retries: 0 },
    }
  );
  const raw = data.plan && typeof data.plan === 'object' ? data.plan : data;
  return {
    plan: normalizePlan(raw),
    ...(typeof data.outcome === 'string' ? { outcome: data.outcome } : {}),
  };
}
