import type Client from '../client';
import { PaginationError } from '../pagination';

type TokenUsage = {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cachedInputTokens: number;
  cacheCreationInputTokens: number;
};

export type GatewayRequest = TokenUsage & {
  generationId: string;
  timestamp: string;
  projectId: string;
  keyId: string;
  authMethod: string;
  environment: string;
  aiModel: string;
  aiModelType: string;
  aiProvider: string;
  servedSpeed: string;
  httpStatus: number;
  clientSessionId: string;
  clientSessionIdSource: string;
  codingAgent: string;
  credentialOwnerId: string;
  spendAttribution?: string;
  requestId: string;
  cost: number;
  billedCost: number;
  requestDurationMs: number;
  timeToFirstTokenMs: number;
  tokensPerSecond: number;
};

export type GatewaySessionLastTurn = TokenUsage & {
  generationId: string;
  aiModel: string;
  aiProvider: string;
  servedSpeed: string;
  httpStatus: number;
  codingAgent: string;
  clientSessionIdSource: string;
  keyId: string;
  projectId: string;
  authMethod: string;
  appName: string;
  credentialOwnerId: string;
  spendAttribution: string;
  billedCost: number;
  requestDurationMs: number;
};

export type GatewaySession = TokenUsage & {
  clientSessionId: string;
  requests: number;
  failedRequests: number;
  firstTimestamp: string;
  lastTimestamp: string;
  cost: number;
  billedCost: number;
  requestDurationMs: number;
  promptRequests: number;
  avgCacheHitRate: number | null;
  models: string[];
  providers: string[];
  last: GatewaySessionLastTurn;
};

type TimeWindowParams = { since?: string; until?: string };
type PageParams = { limit?: number; cursor?: string };
type Filters<Name extends string> = Partial<Record<Name, string[]>>;
type SessionFilter =
  | 'projectId'
  | 'keyId'
  | 'authMethod'
  | 'codingAgent'
  | 'credentialOwnerId';
type RequestFilter =
  | SessionFilter
  | 'environment'
  | 'aiModel'
  | 'aiProvider'
  | 'aiModelType'
  | 'httpStatus';

export type ListGatewayRequestsParams = TimeWindowParams &
  PageParams &
  Filters<RequestFilter> & {
    order?: 'asc' | 'desc';
    clientSessionId?: string;
  };

export type ListGatewaySessionsParams = TimeWindowParams &
  PageParams &
  Filters<SessionFilter>;

export type GatewayRequestsPage = {
  requests: GatewayRequest[];
  nextCursor: string | null;
};

export type GatewaySessionsPage = {
  sessions: GatewaySession[];
  nextCursor: string | null;
};

export type GatewayLogsErrorCode =
  | 'bad_request'
  | 'invalid_time_range'
  | 'invalid_cursor'
  | 'forbidden'
  | 'not_found'
  | 'rate_limited'
  | 'logs_unavailable';

const REQUESTS_PATH = '/ai-gateway/requests';
const SESSIONS_PATH = '/ai-gateway/sessions';
export const MAX_PAGE_LIMIT = 100;
// A sessions scan that times out isn't transient: a retry repeats it 30s later.
const NO_RETRIES = { retries: 0 };

type Query = Record<string, string | number | string[] | undefined>;

// The team is never sent here: client.fetch adds the current team. A filter's
// values travel as one comma-separated parameter.
function get<T>(client: Client, path: string, query: Query): Promise<T> {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    const text = Array.isArray(value) ? value.join(',') : value;
    if (text !== undefined && text !== '') {
      search.set(name, String(text));
    }
  }
  const retry = path.startsWith(SESSIONS_PATH) ? NO_RETRIES : undefined;
  return client.fetch<T>(`${path}?${search}`, { method: 'GET', retry });
}

export async function listGatewayRequests(
  client: Client,
  params: ListGatewayRequestsParams = {}
): Promise<GatewayRequestsPage> {
  const path = `${REQUESTS_PATH}/list`;
  const res = await get<Partial<GatewayRequestsPage>>(client, path, params);
  return { requests: res.requests ?? [], nextCursor: res.nextCursor ?? null };
}

export async function getGatewayRequest(
  client: Client,
  generationId: string
): Promise<GatewayRequest> {
  const path = `${REQUESTS_PATH}/get`;
  const query = { generationId };
  return (await get<{ request: GatewayRequest }>(client, path, query)).request;
}

export async function listGatewaySessions(
  client: Client,
  params: ListGatewaySessionsParams = {}
): Promise<GatewaySessionsPage> {
  const path = `${SESSIONS_PATH}/list`;
  const res = await get<Partial<GatewaySessionsPage>>(client, path, params);
  return { sessions: res.sessions ?? [], nextCursor: res.nextCursor ?? null };
}

export async function getGatewaySession(
  client: Client,
  params: TimeWindowParams & { clientSessionId: string }
): Promise<GatewaySession> {
  const path = `${SESSIONS_PATH}/get`;
  return (await get<{ session: GatewaySession }>(client, path, params)).session;
}

export type GatewayPage<T> = { rows: T[]; nextCursor: string | null };

/**
 * Follows `nextCursor` from `cursor` until `limit` rows or the last page. The
 * returned `nextCursor` continues after the last row, or is null at the end.
 * A failed page rejects with its error and leaves the page so far in `fetched`.
 */
export async function fetchGatewayPages<T>(
  {
    limit,
    cursor = null,
    fetched = { rows: [], nextCursor: cursor },
  }: { limit: number; cursor?: string | null; fetched?: GatewayPage<T> },
  fetchPage: (page: {
    limit: number;
    cursor?: string;
  }) => Promise<GatewayPage<T>>
): Promise<GatewayPage<T>> {
  const { rows } = fetched;
  const seen = new Set<string>();
  let next = cursor;
  do {
    if (next) {
      seen.add(next);
    }
    const page = await fetchPage({
      limit: Math.min(limit - rows.length, MAX_PAGE_LIMIT),
      ...(next ? { cursor: next } : {}),
    });
    rows.push(...page.rows);
    next = page.nextCursor;
    if (next && seen.has(next)) {
      fetched.nextCursor = null;
      throw new PaginationError(
        'The API returned a cursor it already returned.'
      );
    }
    fetched.nextCursor = next;
  } while (next && rows.length < limit);
  return { rows, nextCursor: next };
}
