import { VercelAppTokenError } from './auth-errors';
import { version } from './version';

/**
 * The Vercel token endpoint. Its URL is also the default audience (`aud`) that
 * the endpoint accepts on the workload's OIDC token.
 */
const TOKEN_ENDPOINT = 'https://api.vercel.com/login/oauth/token';

/** The `client_assertion_type` for OIDC token client authentication. */
const OIDC_BEARER_ASSERTION_TYPE =
  'urn:vercel:params:oauth:client-assertion-type:oidc-bearer';

const DEFAULT_EXPIRATION_BUFFER_MS = 60_000;

/**
 * Callers share one refresh (the OIDC token read and the token request), so a
 * refresh that hangs must not block all of them for long.
 */
const REQUEST_TIMEOUT_MS = 30_000;

/**
 * After a failed refresh, wait before the next token request, so that frequent
 * calls during an outage do not flood the token endpoint, which rate-limits
 * requests per IP address. The wait starts at `RETRY_DELAY_MS` and doubles
 * after each further failure, up to `MAX_RETRY_DELAY_MS`. A random factor from
 * 0.5 to 1.5 spreads the requests of many workloads behind one IP address. A
 * longer `Retry-After` time of the token endpoint replaces the wait, up to
 * `MAX_RETRY_AFTER_MS`.
 */
const RETRY_DELAY_MS = 5_000;
const MAX_RETRY_DELAY_MS = 30_000;
const MAX_RETRY_AFTER_MS = 300_000;

/**
 * Options for the `createVercelAppTokenProvider` function.
 *
 * Give exactly one of `oidcToken` and `clientSecret`. The provider reads the
 * OIDC token again each time it gets a new Vercel App token. For an OIDC token
 * that rotates, give a function, for example `oidcTokenFromFile`: a string is
 * sent unchanged, so the swap fails once that token expires.
 */
export interface VercelAppTokenProviderOptions {
  /** The client ID (`cl_*`) of the Vercel App. */
  clientId: string;
  /**
   * The team ID (`team_*`, not a slug) that the Vercel App token is limited
   * to. The Vercel App must be installed on this team.
   *
   * If you leave it out, the provider uses the `owner_id` claim of a Vercel
   * OIDC token (`https://oidc.vercel.com`), which is the ID of the team that
   * owns the project.
   *
   * Without a team ID, the token endpoint limits the token to the owning team
   * of a Vercel App that can only be installed on its owning team. For other
   * Vercel Apps, the token is not limited to one team, so each Vercel API
   * request must name its team (the `teamId` query parameter).
   */
  teamId?: string;
  /**
   * The workload's OIDC token (a JWT), or a function that returns it. For a
   * token in a file, use `oidcTokenFromFile`. The Vercel App must trust the
   * issuer of the token.
   */
  oidcToken?: string | (() => string | Promise<string>);
  /**
   * The client secret of the Vercel App. The provider sends it in the request
   * body (the `client_secret_post` client authentication method). Use it only
   * in server code: code that runs in a browser shows the secret to its users.
   */
  clientSecret?: string;
  /**
   * Get a new Vercel App token when the cached token expires within this time,
   * in milliseconds. The buffer is limited to half of the token's lifetime. In
   * the first half of the buffer, the new token is fetched in the background.
   * In the second half, calls wait for it, but for at most half of the time
   * that the cached token has left. Then they get the cached token.
   * @default 60000
   */
  expirationBufferMs?: number;
}

/**
 * Creates a function that returns a Vercel App token, for example for a
 * workload that runs outside Vercel, such as on a Kubernetes cluster.
 *
 * The function gets the token from the Vercel token endpoint
 * (`https://api.vercel.com/login/oauth/token`) with the `client_credentials`
 * grant, which the Vercel App must allow. It authenticates the Vercel App with
 * the workload's OIDC token (`oidcToken`) or with the client secret of the
 * Vercel App (`clientSecret`). For an OIDC token, the Vercel App must trust the
 * issuer of the token and allow the OIDC token client authentication method
 * (`oidc_token`). Set the audience (`aud`) of the OIDC token to
 * `https://api.vercel.com/login/oauth/token`, unless the trust rule of the
 * Vercel App requires another audience. The Vercel App token is
 * cached in memory and replaced shortly before it expires (see
 * `expirationBufferMs`). In the first half of that time, the replacement runs
 * in the background, and calls return the cached token at once. In the second
 * half, calls wait for the new token, but for at most half of the time that
 * the cached token has left. Then they get the cached token, and the
 * replacement continues. If the replacement fails, calls get the cached token
 * until it expires. Calls that run at the same time share one
 * refresh. The OIDC token read and the token request of a refresh must finish
 * within 30 seconds together. After a failed refresh, no new request is sent
 * for a time. The base time is 5 seconds, and each further failure doubles it,
 * up to 30 seconds. A random factor from 0.5 to 1.5 multiplies the base time,
 * to spread the requests of many workloads. So the first wait is 2.5 to 7.5
 * seconds, and the longest wait is 45 seconds. A longer `Retry-After` time of
 * the token endpoint replaces the wait, up to 5 minutes.
 *
 * @param {VercelAppTokenProviderOptions} options - The options for the provider.
 * @returns {() => Promise<string>} A function that resolves to a Vercel App token.
 * @throws {VercelAppTokenError} From the returned function, if the token endpoint returns an error or the OIDC token is empty. Network errors, timeouts, and errors of the `oidcToken` function, such as file read errors, are passed on as they are.
 *
 * @example
 *
 * ```js
 * const getVercelAppToken = createVercelAppTokenProvider({
 *   clientId: 'cl_abc123',
 *   teamId: 'team_xyz789',
 *   oidcToken: oidcTokenFromFile('/var/run/secrets/tokens/vercel'),
 * });
 *
 * const token = await getVercelAppToken();
 * ```
 */
export function createVercelAppTokenProvider(
  options: VercelAppTokenProviderOptions
): () => Promise<string> {
  const { clientId, teamId } = options;
  if (!clientId) {
    throw new TypeError('`clientId` is required.');
  }
  if (
    (options.oidcToken === undefined) ===
    (options.clientSecret === undefined)
  ) {
    throw new TypeError('Pass exactly one of `oidcToken` or `clientSecret`.');
  }
  if (options.clientSecret !== undefined && !options.clientSecret) {
    throw new TypeError('`clientSecret` must not be empty.');
  }
  if (options.oidcToken === '') {
    throw new TypeError('`oidcToken` must not be empty.');
  }
  const bufferMs = options.expirationBufferMs ?? DEFAULT_EXPIRATION_BUFFER_MS;
  if (!(bufferMs >= 0)) {
    throw new TypeError('`expirationBufferMs` must be 0 or more.');
  }

  let cached:
    | { token: string; expiresAt: number; refreshAt: number; waitAt: number }
    | undefined;
  let pending: Promise<string> | undefined;
  let failure: { error: unknown; retryAt: number } | undefined;
  /** The number of failed refreshes since the last successful refresh. */
  let failures = 0;

  async function getNewToken(): Promise<string> {
    try {
      // One deadline for the whole refresh, so that a read that never settles
      // (for example a function that calls a sidecar) cannot keep `pending`
      // set for every later call.
      const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      const auth: ClientAuthentication =
        options.clientSecret !== undefined
          ? { clientSecret: options.clientSecret }
          : {
              oidcToken: await untilAborted(
                readOidcToken(options.oidcToken),
                signal
              ),
            };
      const requestedAt = Date.now();
      const { accessToken, expiresIn } = await requestVercelAppToken({
        clientId,
        teamId:
          teamId ||
          ('oidcToken' in auth ? getOwnerId(auth.oidcToken) : undefined),
        auth,
        signal,
      });
      const lifetimeMs = expiresIn * 1000;
      const expiresAt = requestedAt + lifetimeMs;
      // A buffer as long as the lifetime would get a new token on each call.
      const refreshMs = Math.min(bufferMs, lifetimeMs / 2);
      cached = {
        token: accessToken,
        expiresAt,
        refreshAt: expiresAt - refreshMs,
        waitAt: expiresAt - refreshMs / 2,
      };
      failure = undefined;
      failures = 0;
      return accessToken;
    } catch (error) {
      failures += 1;
      failure = {
        error,
        retryAt: Date.now() + getRetryDelayMs(failures, error),
      };
      // An early replacement failed, but the cached token is still valid.
      if (cached !== undefined && Date.now() < cached.expiresAt) {
        return cached.token;
      }
      throw error;
    }
  }

  return () => {
    const now = Date.now();
    if (cached !== undefined && now < cached.refreshAt) {
      return Promise.resolve(cached.token);
    }
    const validToken =
      cached !== undefined && now < cached.expiresAt ? cached.token : undefined;
    // Shortly after a failed refresh, send no new request: answer with the
    // cached token while it is valid, or else with the last error.
    if (
      pending === undefined &&
      failure !== undefined &&
      now < failure.retryAt
    ) {
      return validToken !== undefined
        ? Promise.resolve(validToken)
        : Promise.reject(failure.error);
    }
    if (pending === undefined) {
      pending = getNewToken().finally(() => {
        pending = undefined;
      });
      // A refresh in the background can fail with no caller that waits for
      // it. `failure` keeps the error for the next call.
      pending.catch(() => {});
    }
    if (cached === undefined || now >= cached.expiresAt) {
      return pending;
    }
    // In the first half of the buffer, the refresh runs in the background, so
    // that no call waits for the token endpoint.
    if (now < cached.waitAt) {
      return Promise.resolve(cached.token);
    }
    // In the second half, calls wait for the new token, so that a returned
    // token stays valid for longer. A refresh can run until its 30-second
    // deadline, which can end after the cached token expires. So a call waits
    // for at most half of the time that the cached token has left, and then
    // gets the cached token. The refresh continues in the background.
    return waitAtMost(pending, (cached.expiresAt - now) / 2, cached.token);
  };
}

/**
 * Returns a function that builds the auth headers for a Vercel API request
 * with a Vercel App token, for the `getAuthHeaders` option of SDKs such as
 * `@vercel/connect`. The function gets, caches and renews the token in the
 * same way as the function of {@link createVercelAppTokenProvider}.
 *
 * A Vercel App token is a Bearer token, so the function returns an
 * `authorization` header only. The function takes the method and the URL of
 * the request, which a DPoP proof (RFC 9449) is signed for. So if Vercel App
 * tokens become DPoP-bound, the function can add the proof, and its callers
 * do not change.
 *
 * @param {VercelAppTokenProviderOptions} options - The options for the provider.
 * @returns {(method: string, url: string) => Promise<Record<string, string>>} A function that resolves to the auth headers for one request.
 * @throws {VercelAppTokenError} From the returned function, in the same cases as the function of {@link createVercelAppTokenProvider}.
 *
 * @example
 *
 * ```js
 * const getAuthHeaders = createVercelAppAuthHeaders({
 *   clientId: 'cl_abc123',
 *   teamId: 'team_xyz789',
 *   oidcToken: oidcTokenFromFile('/var/run/secrets/tokens/vercel'),
 * });
 *
 * const headers = await getAuthHeaders('GET', 'https://api.vercel.com/v2/user');
 * ```
 */
export function createVercelAppAuthHeaders(
  options: VercelAppTokenProviderOptions
): (method: string, url: string) => Promise<Record<string, string>> {
  const getVercelAppToken = createVercelAppTokenProvider(options);
  return async () => ({
    authorization: `Bearer ${await getVercelAppToken()}`,
  });
}

/** The wait before the next token request, after `failures` failed refreshes in a row. */
function getRetryDelayMs(failures: number, error: unknown): number {
  const backoffMs =
    Math.min(RETRY_DELAY_MS * 2 ** (failures - 1), MAX_RETRY_DELAY_MS) *
    (0.5 + Math.random());
  const retryAfterMs =
    error instanceof VercelAppTokenError && error.retryAfterMs !== undefined
      ? Math.min(error.retryAfterMs, MAX_RETRY_AFTER_MS)
      : 0;
  return Math.max(backoffMs, retryAfterMs);
}

/** Reads a `Retry-After` header: a number of seconds or an HTTP date. */
function parseRetryAfterMs(value: string | null): number | undefined {
  if (value === null || !value.trim()) {
    return undefined;
  }
  const seconds = Number(value);
  if (Number.isFinite(seconds)) {
    return Math.max(0, seconds * 1000);
  }
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

const VERCEL_OIDC_ISSUER = 'https://oidc.vercel.com';

/**
 * The `owner_id` team ID claim of a Vercel OIDC token: the ID of the team that
 * owns the project. Ignores non-Vercel issuers and non-team IDs so an external
 * OIDC token with its own `owner_id` claim does not send an invalid `team_id`.
 */
function getOwnerId(oidcToken: string): string | undefined {
  const payload = oidcToken.split('.')[1];
  if (!payload) {
    return undefined;
  }
  try {
    const claims = asRecord(
      JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')))
    );
    const iss = asString(claims?.iss);
    if (
      iss !== VERCEL_OIDC_ISSUER &&
      !iss?.startsWith(`${VERCEL_OIDC_ISSUER}/`)
    ) {
      return undefined;
    }
    const ownerId = asString(claims?.owner_id);
    return ownerId?.startsWith('team_') ? ownerId : undefined;
  } catch {
    // Not a JWT. The token endpoint rejects the token with its own error.
    return undefined;
  }
}

/** Settles like `promise`, or rejects with the signal's reason when it aborts first. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      error => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

/**
 * Settles like `promise`, or resolves with `fallback` after `ms` milliseconds
 * if `promise` has not settled by then.
 */
function waitAtMost<T>(
  promise: Promise<T>,
  ms: number,
  fallback: T
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

async function readOidcToken(
  oidcToken: VercelAppTokenProviderOptions['oidcToken']
): Promise<string> {
  const token = typeof oidcToken === 'function' ? await oidcToken() : oidcToken;
  if (typeof token !== 'string' || !token.trim()) {
    throw new VercelAppTokenError('The OIDC token is empty.');
  }
  return token.trim();
}

/** How the Vercel App authenticates: with an OIDC token or a client secret. */
type ClientAuthentication = { oidcToken: string } | { clientSecret: string };

async function requestVercelAppToken({
  clientId,
  teamId,
  auth,
  signal,
}: {
  clientId: string;
  teamId: string | undefined;
  auth: ClientAuthentication;
  signal: AbortSignal;
}): Promise<{ accessToken: string; expiresIn: number }> {
  const form = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: clientId,
  });
  // The token endpoint rejects a request with two client authentication
  // methods, so send only one.
  if ('clientSecret' in auth) {
    form.set('client_secret', auth.clientSecret);
  } else {
    form.set('client_assertion_type', OIDC_BEARER_ASSERTION_TYPE);
    form.set('client_assertion', auth.oidcToken);
  }
  if (teamId) {
    form.set('team_id', teamId);
  }
  const response = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
      'User-Agent': `@vercel/oidc@${version}`,
    },
    body: form,
    signal,
  });

  let data: unknown;
  try {
    data = await response.json();
  } catch (error) {
    // A body that is not JSON is reported below. Pass on other errors of a
    // successful response, such as a timeout while the body is read.
    if (response.ok && !(error instanceof SyntaxError)) {
      throw error;
    }
    data = undefined;
  }

  if (!response.ok) {
    throw createErrorFromResponse(response, data);
  }
  if (!data || typeof data !== 'object') {
    throw new VercelAppTokenError(
      'Failed to get a Vercel App token: response was not a JSON object',
      { status: response.status }
    );
  }
  const body = data as Record<string, unknown>;
  if (typeof body.access_token !== 'string' || !body.access_token) {
    throw new VercelAppTokenError(
      'Failed to get a Vercel App token: response did not contain an access token',
      { status: response.status }
    );
  }
  if (
    typeof body.token_type !== 'string' ||
    body.token_type.toLowerCase() !== 'bearer'
  ) {
    throw new VercelAppTokenError(
      'Failed to get a Vercel App token: response did not contain a Bearer token',
      { status: response.status }
    );
  }
  // `expires_in` is the token lifetime in seconds. Without it the token is not
  // cached, so the next call gets a new token.
  const expiresIn =
    typeof body.expires_in === 'number' &&
    Number.isFinite(body.expires_in) &&
    body.expires_in > 0
      ? body.expires_in
      : 0;
  return { accessToken: body.access_token, expiresIn };
}

/**
 * Builds the error for a non-2xx response. The token endpoint returns an OAuth
 * error object (`error`, `error_description`). A rate-limited request (HTTP
 * 429) gets the Vercel API error object instead: `{ error: { code, message } }`.
 * Fall back to the status text if the body is missing or malformed.
 */
function createErrorFromResponse(
  response: Response,
  data: unknown
): VercelAppTokenError {
  const body = asRecord(data);
  const apiError = asRecord(body?.error);
  const code = asString(body?.error) ?? asString(apiError?.code);
  const description =
    asString(body?.error_description) ?? asString(apiError?.message);
  const reason =
    [code, description].filter(Boolean).join(': ') ||
    response.statusText ||
    'unknown error';
  return new VercelAppTokenError(
    `Failed to get a Vercel App token (HTTP ${response.status}): ${reason}`,
    {
      code,
      status: response.status,
      retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after')),
    }
  );
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}
