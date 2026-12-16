import {
  withRequestScope,
  type ConnectRequestScope,
} from './internal/request-scope.js';
import type { ConnectAuthorizationDetail } from './authorization-details.js';
import {
  credentialKey,
  explicitAuthHeaders,
  fetchWithVercelAuth,
  type GetAuthHeaders,
} from './internal/auth-headers.js';
import { resolveBaseUrl } from './internal/base-url.js';
import {
  normalizeTokenParams,
  normalizeTokenSubject,
} from './internal/normalize-token-params.js';

export type ConnectSubjectType = 'app' | 'user' | 'jwt-bearer' | 'token';

export type ConnectTokenSubject =
  | ConnectAppTokenSubject
  | ConnectUserTokenSubject
  | ConnectJwtBearerTokenSubject
  | ConnectTokenExchangeSubject;

export interface ConnectAppTokenSubject {
  type: 'app';
}

export interface ConnectUserTokenSubject {
  type: 'user';
  id: string;
  issuer?: string;
  /**
   * When specified, `id` and `issuer` identify the user in the namespace of
   * this IDP connector. The connector must be configured as an IDP.
   * The XAA/ID-JAG protocol is used to resolve the target access token when
   * configured by the target connector.
   *
   * @experimental Subject to change.
   */
  experimental_idp?: string;
}

export interface ConnectJwtBearerTokenSubject {
  type: 'jwt-bearer';
  sub: string;
  /** Defaults to the connector's OAuth client id. */
  iss?: string;
  /** Defaults to the connector's OAuth token endpoint. */
  aud?: string;
  additionalClaims?: Record<string, unknown>;
}

export interface ConnectTokenExchangeSubject {
  /** Inferred as `'token'` when omitted. */
  type?: 'token';
  token: string;
}

export interface ConnectTokenParams {
  subject: ConnectTokenSubject;
  installationId?: string;
  audience?: string[];
  /**
   * Access scopes to request. Defaults to `['*']`, which requests the default
   * scopes for the specified subject type.
   */
  scopes?: string[];
  resources?: string[];
  authorizationDetails?: ConnectAuthorizationDetail[];

  /**
   * Buffer time in milliseconds before token expiration to consider it invalid.
   * If the token expires within this buffer, it will be refreshed.
   * Defaults to 30 seconds.
   */
  validityBufferMs?: number;
}

export interface ConnectTokenResponse {
  token: string;
  /**
   * Per-issuance identifier for the token (`stk_…`), stable for its lifetime;
   * use it to correlate the token with its usage in Vercel observability data.
   */
  tokenId?: string;
  /** Token expiration timestamp in milliseconds since epoch. */
  expiresAt: number;
  connector: {
    /** Opaque Vercel Connect connector id. */
    id: string;
    /** Human-readable Vercel Connect connector UID. */
    uid: string;
    /** Vercel Connect connector type identifier. */
    type: string;
  };
  name?: string;
  installationId?: string;
  tenantId?: string;
  externalSubject?: string;
  /** Driver-specific metadata stored during OAuth */
  metadata?: Record<string, unknown>;
  /** Allow-listed claims propagated from the upstream OAuth token. */
  claims?: Record<string, unknown>;
}

export type ConnectVendorErrorPayload = Record<string, unknown>;

export interface ConnectErrorOptions {
  code?: string;
  status?: number;
  statusText?: string;
  vendor?: ConnectVendorErrorPayload;
}

export class ConnectError extends Error {
  readonly code?: string;
  readonly status?: number;
  readonly statusText?: string;
  readonly vendor?: ConnectVendorErrorPayload;

  constructor(message: string, options: ConnectErrorOptions = {}) {
    super(message);
    this.name = 'ConnectError';
    this.code = options.code;
    this.status = options.status;
    this.statusText = options.statusText;
    this.vendor = options.vendor;
  }
}

export class NoValidTokenError extends ConnectError {
  constructor(message: string, options?: ConnectErrorOptions) {
    super(message, options);
    this.name = 'NoValidTokenError';
  }
}

export class UserAuthorizationRequiredError extends ConnectError {
  constructor(message: string, options?: ConnectErrorOptions) {
    super(message, options);
    this.name = 'UserAuthorizationRequiredError';
  }
}

export class ConnectorInstallationRequiredError extends ConnectError {
  constructor(message: string, options?: ConnectErrorOptions) {
    super(message, options);
    this.name = 'ConnectorInstallationRequiredError';
  }
}

export interface ConnectOptions extends ConnectRequestScope {
  vercelToken?: string;

  /**
   * Builds the auth headers for each request to Vercel Connect, and takes the
   * place of `vercelToken`. Use it for a Vercel credential that is not one
   * fixed Bearer token: a token that is renewed, such as the Vercel App token
   * of `createVercelAppAuthHeaders` from `@vercel/oidc`, or a token that needs
   * a DPoP proof (RFC 9449) for each request.
   *
   * The function is called for each request, and before each lookup in the
   * token cache: the cache keeps the tokens of each credential apart by the
   * headers that the function returns, without the `dpop` proof. So a cached
   * token is served only while the function returns the same credential.
   *
   * One operation can call the function more than once (the provisioning of
   * an Eve connector, a resend with a new DPoP proof), and each call must
   * return the credential of the same caller: the result is cached for the
   * credential of the first call.
   */
  getAuthHeaders?: GetAuthHeaders;

  /**
   * Bypass the in-process token cache and re-fetch from Vercel Connect.
   *
   * The cache normally serves any token that is not within
   * {@link ConnectTokenParams.validityBufferMs} of expiry. That means a
   * grant the user revoked server-side keeps being handed back from the
   * local cache until it expires. Set `forceRefresh` when the caller
   * needs Connect to re-validate the grant on this call — a revoked grant
   * then surfaces as `no_token` / `user_authorization_required` instead of
   * a stale bearer.
   *
   * It also removes a cached error (see {@link getTokenResponse}) and the
   * wait after an HTTP 429 response, for every caller with the same
   * arguments. Thus a caller that sets it on every call sends a request on
   * every call.
   */
  forceRefresh?: boolean;

  /**
   * Region to send the request to, e.g. `sfo1`. Defaults to the
   * `VERCEL_REGION` environment variable; override it to target a
   * different region.
   */
  region?: string;
}

export async function getToken(
  connector: string,
  params: ConnectTokenParams,
  options?: ConnectOptions
): Promise<string> {
  const { token } = await getTokenResponse(connector, params, options);
  return token;
}

/**
 * Get a token for `connector` from Vercel Connect, or from the in-process
 * cache.
 *
 * Errors are cached under the same key as tokens, so they never affect a
 * different subject or different scopes:
 *
 * - An error that a retry cannot fix (HTTP 400, 401, 403, or 404) is thrown
 *   again for 10 seconds without a request.
 * - After an HTTP 429 response, the error is thrown again without a request
 *   until the `Retry-After` time, 10 seconds at most (10 seconds when the
 *   header is missing).
 * - HTTP 5xx errors and network errors are not cached.
 *
 * Like tokens, errors are not cached for a request without a subject.
 */
export async function getTokenResponse(
  connector: string,
  params: ConnectTokenParams,
  options?: ConnectOptions
): Promise<ConnectTokenResponse> {
  const requestParams = normalizeTokenParams(params);
  const bufferMs = requestParams.validityBufferMs ?? DEFAULT_VALIDITY_BUFFER_MS;
  const baseUrl = resolveBaseUrl(options);
  const endpoint = `${baseUrl}/v1/connect/token/${encodeURIComponent(connector)}`;
  const url = withRequestScope(endpoint, options);
  // A header function is called before the cache lookup, because the cache
  // key holds the credential that it returns. A cache miss sends these headers.
  const authHeaders = await explicitAuthHeaders(options, 'POST', url);
  const cacheKey = tokenCacheKey(
    connector,
    requestParams,
    options,
    authHeaders
  );
  // Without a subject, Connect resolves it from the caller's credential, which the
  // cache key doesn't include, so another caller could be served this token.
  const cacheable = requestParams.subject !== undefined;

  if (cacheable && options?.forceRefresh) {
    cache.delete(cacheKey);
  } else if (cacheable) {
    const cached = cache.get(cacheKey);
    if (cached) {
      const now = Date.now();
      if (cached.response.expiresAt - now > bufferMs) {
        cached.lastUsed = now;
        return cached.response;
      }
      cache.delete(cacheKey);
    }
  }

  const cachedError = cacheable
    ? getCachedError(cacheKey, options?.forceRefresh)
    : undefined;
  if (cachedError) {
    // Yield to the event loop first, so that a caller that retries in a
    // loop with no delay cannot block the process.
    await new Promise(resolve => setTimeout(resolve, 0));
    throw cachedError;
  }

  const response = await fetchWithVercelAuth(options, url, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(requestParams),
    authHeaders,
  });

  if (!response.ok) {
    const error = await createConnectErrorFromResponse(
      response,
      'Failed to get token'
    );
    if (cacheable) {
      cacheError(cacheKey, response, error);
    }
    throw error;
  }

  const data = await readTokenResponse(response);

  if (cacheable) {
    // A success also ends a wait that a concurrent HTTP 429 started.
    errorCache.delete(cacheKey);
    if (cache.size >= MAX_CACHE_SIZE) {
      evictLru();
    }
    cache.set(cacheKey, { response: data, lastUsed: Date.now() });
  }

  return data;
}

export async function revokeToken(
  connector: string,
  params: {
    subject: ConnectTokenSubject;
    installationId?: string;
  },
  options?: ConnectOptions
): Promise<void> {
  const baseUrl = resolveBaseUrl(options);
  const endpoint = `${baseUrl}/v1/connect/connectors/${encodeURIComponent(connector)}/tokens`;

  const url = withRequestScope(endpoint, options);
  const response = await fetchWithVercelAuth(options, url, {
    method: 'DELETE',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      ...params,
      subject: normalizeTokenSubject(params.subject),
    }),
  });

  if (!response.ok) {
    throw await createConnectErrorFromResponse(
      response,
      'Failed to revoke token'
    );
  }

  cache.clear();
}

/**
 * Remove a single cached token entry for `(connector, params)` from the
 * in-process cache.
 *
 * Targeted counterpart to {@link revokeToken}'s `cache.clear()`: it drops
 * exactly the entry {@link getTokenResponse} would serve for these
 * arguments, leaving every other connector/principal untouched. Use it
 * when a credential is known to be bad (the resource server rejected the
 * bearer with a `401`) so the next {@link getTokenResponse} re-fetches
 * instead of re-serving the rejected token — without paying for a Connect
 * round trip on every call the way {@link ConnectOptions.forceRefresh}
 * does.
 *
 * The cache key includes `connector`, every field of `params`, the
 * team/org scope, and the explicit {@link ConnectOptions.vercelToken} when
 * one was passed. Pass the same `params` and scope options used for the
 * original {@link getTokenResponse} call. Pass `options.vercelToken` to drop
 * only the entry fetched with that credential; omit it to drop the matching
 * entry for every credential. With {@link ConnectOptions.getAuthHeaders},
 * the matching entry is also dropped for every credential: this function is
 * synchronous, so it cannot call the header function. No-op when no matching
 * entry exists.
 *
 * It also drops a cached error for these arguments, but not the wait after
 * an HTTP 429 response.
 */
export function deleteTokenCacheEntry(
  connector: string,
  params: ConnectTokenParams,
  options?: TokenCacheKeyOptions
): void {
  const requestParams = normalizeTokenParams(params);
  deleteCachedError(connector, requestParams, options);
  if (
    options?.vercelToken !== undefined &&
    options.getAuthHeaders === undefined
  ) {
    cache.delete(tokenCacheKey(connector, requestParams, options));
    return;
  }
  const prefix = tokenRequestKey(connector, requestParams, options);
  for (const key of cache.keys()) {
    if (key.startsWith(prefix)) {
      cache.delete(key);
    }
  }
}

/**
 * Drop a cached error for `(connector, params)`, but not the wait after an
 * HTTP 429 response. `startAuthorization` calls it: the user can now give
 * consent, so the next {@link getTokenResponse} must ask Vercel Connect
 * again.
 *
 * `options` selects the entries the same way as for
 * {@link deleteTokenCacheEntry}.
 */
export function deleteCachedTokenError(
  connector: string,
  params: ConnectTokenParams,
  options?: TokenCacheKeyOptions
): void {
  deleteCachedError(connector, normalizeTokenParams(params), options);
}

const DEFAULT_VALIDITY_BUFFER_MS = 30_000;
const MAX_CACHE_SIZE = 100;

/**
 * How long a cached HTTP 400, 401, 403, or 404 error is thrown again.
 * Short, so that a new consent or a configuration fix shows quickly; long
 * enough that a loop with no delay sends one request in this time.
 */
const ERROR_CACHE_TTL_MS = 10_000;
/**
 * Longest wait after HTTP 429, and the wait when `Retry-After` is missing or
 * cannot be read. Connect's rate limits refill all the time, and its
 * `Retry-After` is the time to refill the whole limit, so Connect accepts a
 * new request long before that time.
 */
const MAX_RETRY_AFTER_MS = ERROR_CACHE_TTL_MS;
/** Statuses of errors that a retry with the same arguments cannot fix. */
const CACHED_ERROR_STATUSES = new Set([400, 401, 403, 404]);

interface CacheEntry {
  response: ConnectTokenResponse;
  lastUsed: number;
}

interface ErrorCacheEntry {
  error: ConnectError;
  expiresAt: number;
  /**
   * HTTP 429. `deleteTokenCacheEntry` and `startAuthorization` do not end
   * this wait.
   */
  rateLimited: boolean;
}

const cache = new Map<string, CacheEntry>();
const errorCache = new Map<string, ErrorCacheEntry>();

type TokenCacheKeyOptions = ConnectRequestScope &
  Pick<ConnectOptions, 'vercelToken' | 'getAuthHeaders'>;

/**
 * Cache key for a `(connector, params, scope, credential)` tuple. Stable
 * across calls with equal arguments so {@link getTokenResponse} and
 * {@link deleteTokenCacheEntry} address the same entry.
 *
 * An explicit `vercelToken` is part of the key: one process can call
 * Connect for several teams or projects, and a connector UID such as
 * `oauth/linear` with the same subject resolves to a different grant for
 * each of them, even within one team scope. For a header function, the
 * headers that it returned (`authHeaders`) take the place of the token (see
 * {@link credentialKey}). Calls that use the ambient OIDC token share one
 * partition, since a deployment's OIDC identity does not change between
 * calls.
 */
function tokenCacheKey(
  connector: string,
  params: ConnectTokenParams,
  options?: TokenCacheKeyOptions,
  authHeaders?: Record<string, string>
): string {
  return (
    tokenRequestKey(connector, params, options) +
    credentialKey(options?.vercelToken, authHeaders)
  );
}

/** The part of {@link tokenCacheKey} derived from the request and scope. */
function tokenRequestKey(
  connector: string,
  params: ConnectTokenParams,
  options?: ConnectRequestScope
): string {
  return `${JSON.stringify({
    connector,
    params,
    teamId: options?.teamId,
    orgId: options?.orgId,
  })}\n`;
}

async function readTokenResponse(
  response: Response
): Promise<ConnectTokenResponse> {
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new ConnectError(
      `Failed to get token: ${response.status} response is not valid JSON`,
      { status: response.status, statusText: response.statusText }
    );
  }
  if (
    !isRecord(data) ||
    typeof data.token !== 'string' ||
    typeof data.expiresAt !== 'number' ||
    !Number.isFinite(data.expiresAt)
  ) {
    throw new ConnectError(
      `Failed to get token: ${response.status} response is missing token or expiresAt`,
      { status: response.status, statusText: response.statusText }
    );
  }
  return data as unknown as ConnectTokenResponse;
}

function evictLru(): void {
  let oldestKey: string | undefined;
  let oldestTime = Infinity;
  for (const [key, entry] of cache) {
    if (entry.lastUsed < oldestTime) {
      oldestTime = entry.lastUsed;
      oldestKey = key;
    }
  }
  if (oldestKey !== undefined) {
    cache.delete(oldestKey);
  }
}

/**
 * Returns the cached error for `key`, if it is still valid. `forceRefresh`
 * drops a cached error, also the wait after an HTTP 429 response.
 */
function getCachedError(
  key: string,
  forceRefresh: boolean | undefined
): ConnectError | undefined {
  const entry = errorCache.get(key);
  if (!entry) {
    return undefined;
  }
  if (forceRefresh || entry.expiresAt <= Date.now()) {
    errorCache.delete(key);
    return undefined;
  }
  return entry.error;
}

function cacheError(
  key: string,
  response: Response,
  error: ConnectError
): void {
  const rateLimited = response.status === 429;
  const ttlMs = rateLimited
    ? retryAfterMs(response.headers.get('Retry-After'))
    : CACHED_ERROR_STATUSES.has(response.status)
      ? ERROR_CACHE_TTL_MS
      : 0;
  if (ttlMs <= 0) {
    return;
  }
  errorCache.delete(key);
  if (errorCache.size >= MAX_CACHE_SIZE) {
    // A `Map` keeps insertion order, so the first key is the oldest entry.
    const oldestKey = errorCache.keys().next().value;
    if (oldestKey !== undefined) {
      errorCache.delete(oldestKey);
    }
  }
  errorCache.set(key, { error, expiresAt: Date.now() + ttlMs, rateLimited });
}

/**
 * Drop the cached error for these arguments, but not the wait after an
 * HTTP 429 response. Like {@link deleteTokenCacheEntry}, it drops only the
 * entry for `options.vercelToken` when one is passed without
 * `options.getAuthHeaders`, and the entry for every credential otherwise.
 */
function deleteCachedError(
  connector: string,
  params: ConnectTokenParams,
  options?: TokenCacheKeyOptions
): void {
  if (
    options?.vercelToken !== undefined &&
    options.getAuthHeaders === undefined
  ) {
    const key = tokenCacheKey(connector, params, options);
    if (!errorCache.get(key)?.rateLimited) {
      errorCache.delete(key);
    }
    return;
  }
  const prefix = tokenRequestKey(connector, params, options);
  for (const [key, entry] of errorCache) {
    if (key.startsWith(prefix) && !entry.rateLimited) {
      errorCache.delete(key);
    }
  }
}

/**
 * Milliseconds to wait for a `Retry-After` header value: delay seconds or
 * an HTTP date.
 */
function retryAfterMs(value: string | null): number {
  const trimmed = value?.trim();
  if (!trimmed) {
    return MAX_RETRY_AFTER_MS;
  }
  const ms = /^\d+$/.test(trimmed)
    ? Number(trimmed) * 1000
    : Date.parse(trimmed) - Date.now();
  if (Number.isNaN(ms)) {
    return MAX_RETRY_AFTER_MS;
  }
  return Math.min(Math.max(ms, 0), MAX_RETRY_AFTER_MS);
}

interface ParsedConnectErrorResponse {
  bodyText?: string;
  code?: string;
  message?: string;
  vendor?: ConnectVendorErrorPayload;
}

export async function createConnectErrorFromResponse(
  response: Response,
  fallbackMessage: string
): Promise<ConnectError> {
  const parsedError = await readConnectErrorResponse(response);
  return createConnectError(response, parsedError, fallbackMessage);
}

function createConnectError(
  response: Response,
  parsedError: ParsedConnectErrorResponse,
  fallbackMessage: string
): ConnectError {
  const { code, message, bodyText } = parsedError;
  const errorOptions = connectErrorOptions(response, parsedError);

  if (code === 'no_token') {
    return new NoValidTokenError(
      message || bodyText || 'No valid token available',
      errorOptions
    );
  }

  if (code === 'user_authorization_required') {
    return new UserAuthorizationRequiredError(
      message || bodyText || 'User authorization is required',
      errorOptions
    );
  }

  if (
    code === 'client_installation_required' ||
    code === 'connector_installation_required'
  ) {
    return new ConnectorInstallationRequiredError(
      message || bodyText || 'Connector installation is required',
      errorOptions
    );
  }

  return new ConnectError(
    buildConnectResponseErrorMessage(response, parsedError, fallbackMessage),
    errorOptions
  );
}

async function readConnectErrorResponse(
  response: Response
): Promise<ParsedConnectErrorResponse> {
  let bodyText: string | undefined;
  try {
    bodyText = await response.text();
  } catch {}

  if (!bodyText) {
    return {};
  }

  try {
    const body = JSON.parse(bodyText);
    if (!isRecord(body)) {
      return { bodyText };
    }

    const error = isRecord(body.error)
      ? body.error
      : isRecord(body.err)
        ? body.err
        : undefined;

    if (!error) {
      return { bodyText, vendor: vendorPayload(body) };
    }

    return {
      bodyText,
      code: typeof error.code === 'string' ? error.code : undefined,
      message: typeof error.message === 'string' ? error.message : undefined,
      vendor: vendorPayload(error) ?? vendorPayload(body),
    };
  } catch {
    return { bodyText };
  }
}

function connectErrorOptions(
  response: Response,
  parsedError: ParsedConnectErrorResponse
): ConnectErrorOptions {
  return {
    code: parsedError.code,
    status: response.status,
    statusText: response.statusText,
    vendor: parsedError.vendor,
  };
}

function buildConnectResponseErrorMessage(
  response: Response,
  parsedError: ParsedConnectErrorResponse,
  fallbackMessage: string
): string {
  if (parsedError.message) {
    return parsedError.message;
  }

  return [
    `${fallbackMessage}:`,
    `${response.status}`,
    response.statusText,
    parsedError.code ? ` - ${parsedError.code}` : '',
    parsedError.bodyText ? ` - ${parsedError.bodyText}` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

function vendorPayload(
  error: Record<string, unknown>
): ConnectVendorErrorPayload | undefined {
  if (isRecord(error.vendor)) {
    return error.vendor;
  }

  if (isRecord(error.meta) && isRecord(error.meta.vendor)) {
    return error.meta.vendor;
  }

  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
