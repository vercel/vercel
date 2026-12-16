import type Client from '../client';
import { isAPIError } from '../errors-ts';
import type {
  FindPageIntegrityResourceOptions,
  ListPageIntegrityResourcesOptions,
  PageIntegrityConfig,
  PageIntegrityConfigResult,
  PageIntegrityConfigUpdate,
  PageIntegrityKind,
  PageIntegrityPendingCounts,
  PageIntegrityResource,
  PageIntegrityResourcesPage,
  PageIntegrityReview,
  PageIntegrityReviewDecision,
  PageIntegrityReviewResult,
  PageIntegrityTarget,
} from './types';

const BASE = '/v1/security/page-integrity';

export async function getPageIntegrityConfig(
  client: Client,
  { teamId, projectId }: PageIntegrityTarget
): Promise<PageIntegrityConfigResult> {
  const query = new URLSearchParams({ teamId, projectId });
  try {
    const config = await client.fetch<PageIntegrityConfig>(
      `${BASE}/config?${query}`
    );
    return { available: true, config };
  } catch (error) {
    if (isAPIError(error) && error.status === 404) {
      return {
        available: false,
        config: null,
        apiMessage: error.serverMessage || undefined,
      };
    }
    throw error;
  }
}

/**
 * Builds a PUT /config body from the stored config plus `changes`. PUT
 * replaces the config and resets some omitted settings to their defaults, so
 * every setting the caller isn't changing has to be sent back. A new writable
 * setting needs a line here.
 *
 * The body can't just spread `config`. PUT rejects unknown fields, and GET
 * also returns read-only ones like `enforcementWarnings` and `updatedAt`. The
 * rules and `notifications` are left out too: GET returns the rules in a
 * different shape than PUT accepts, and the API keeps both when they're
 * missing.
 */
export function configUpdateFrom(
  config: PageIntegrityConfig,
  changes: Partial<PageIntegrityConfigUpdate>
): PageIntegrityConfigUpdate {
  return {
    enabled: config.enabled,
    mode: config.mode,
    enabledForPaths: config.enabledForPaths,
    enforcementScope: config.enforcementScope,
    enforcePercentage: config.enforcePercentage,
    newResourceBlockingPolicy: config.newResourceBlockingPolicy ?? 'allow',
    allowUnsafeScriptSrcKeywords: config.allowUnsafeScriptSrcKeywords ?? false,
    omitScriptNonce: config.omitScriptNonce ?? false,
    ...changes,
  };
}

/** Writes the whole config. Returns the config the API saved. */
export async function updatePageIntegrityConfig(
  client: Client,
  { teamId, projectId }: PageIntegrityTarget,
  update: PageIntegrityConfigUpdate
): Promise<PageIntegrityConfig> {
  const query = new URLSearchParams({ teamId, projectId });
  return client.fetch<PageIntegrityConfig>(`${BASE}/config?${query}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(update),
    // A failed write may have landed, and a retry several seconds later could
    // undo a change someone else made in between.
    retry: { retries: 0 },
  });
}

export async function listPageIntegrityResources(
  client: Client,
  {
    teamId,
    projectId,
    kind,
    limit,
    next,
    q,
    statuses,
  }: ListPageIntegrityResourcesOptions
): Promise<PageIntegrityResourcesPage> {
  const query = new URLSearchParams({
    teamId,
    projectId,
    kind,
    limit: String(limit),
  });
  if (next) {
    query.set('cursor', next);
  }
  if (q) {
    query.set('q', q);
  }
  if (statuses?.length) {
    query.set('status', statuses.join(','));
  }

  const response = await client.fetch<{
    items: PageIntegrityResource[];
    pagination: { next: string | null };
  }>(`${BASE}/resources?${query}`);
  return { items: response.items, next: response.pagination.next };
}

/**
 * Counts resources waiting for review. `limit=1` keeps each response small,
 * and `pagination.total` is the full count. Headers count header names, not
 * values, which matches the dashboard.
 */
export async function countPendingPageIntegrityResources(
  client: Client,
  { teamId, projectId }: PageIntegrityTarget
): Promise<PageIntegrityPendingCounts> {
  const count = async (kind: PageIntegrityKind) => {
    const query = new URLSearchParams({
      teamId,
      projectId,
      kind,
      status: 'pending',
      limit: '1',
    });
    const response = await client.fetch<{ pagination: { total: number } }>(
      `${BASE}/resources?${query}`
    );
    return response.pagination.total;
  };
  const [scripts, headers, connections] = await Promise.all([
    count('script'),
    count('header'),
    count('connectSrc'),
  ]);
  return { scripts, headers, connections };
}

/**
 * Approves or rejects one script, one connection, or one value of a header.
 * The API records the justification with the decision.
 */
export async function reviewPageIntegrityResource(
  client: Client,
  { teamId, projectId }: PageIntegrityTarget,
  decision: PageIntegrityReviewDecision,
  review: PageIntegrityReview
): Promise<PageIntegrityReviewResult> {
  const query = new URLSearchParams({ teamId, projectId });
  return client.fetch<PageIntegrityReviewResult>(
    `${BASE}/resources/${decision}?${query}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(review),
      // Each decision adds an entry to the resource's review history, so a
      // retry of one that landed would record it twice.
      retry: { retries: 0 },
    }
  );
}

// The API rejects a longer `q` with a 400. It counts code points, so cut by
// code point too. Cutting UTF-16 units can split an emoji in half.
const MAX_QUERY_LENGTH = 256;

/**
 * Finds the resource with exactly this ID, in any status. There's no endpoint
 * that reads one resource, so this narrows the list with `q` and matches the
 * ID here. `q` is a case-insensitive substring match, which means
 * `content-security-policy` also returns `content-security-policy-report-only`.
 */
export async function findPageIntegrityResource(
  client: Client,
  { teamId, projectId, kind, id }: FindPageIntegrityResourceOptions
): Promise<PageIntegrityResource | null> {
  // Header IDs are the lowercased header name.
  const wanted = kind === 'header' ? id.toLowerCase() : id;
  let next: string | undefined;
  do {
    const page = await listPageIntegrityResources(client, {
      teamId,
      projectId,
      kind,
      limit: 200,
      next,
      q: Array.from(id).slice(0, MAX_QUERY_LENGTH).join(''),
    });
    const match = page.items.find(item => item.id === wanted);
    if (match) return match;
    next = page.next ?? undefined;
  } while (next);
  return null;
}
