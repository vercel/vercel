import { getVercelOidcToken } from '@vercel/oidc';

/**
 * Builds the auth headers for one request to Vercel Connect. Return every
 * header that the request needs to authenticate, such as `authorization` and
 * a `dpop` proof (RFC 9449), which is signed for one method and URL.
 * `onResponse` is given the headers of each response, so that a DPoP proof
 * can carry the server's latest `DPoP-Nonce`.
 *
 * The shape is the same as `GetAuthHeaders` of `@vercel/client`.
 */
export interface GetAuthHeaders {
  (
    method: string,
    url: string
  ): Record<string, string> | Promise<Record<string, string>>;
  onResponse?: (
    url: string,
    headers: { get(name: string): string | null }
  ) => void;
}

/** The options that select the Vercel credential of a request. */
export interface VercelAuthOptions {
  vercelToken?: string;
  getAuthHeaders?: GetAuthHeaders;
}

/** A request whose body can be sent again, with headers as a plain object. */
export interface VercelRequestInit extends Omit<RequestInit, 'headers'> {
  method: string;
  headers?: Record<string, string>;
  /** The auth headers that the caller already built for this method and URL. */
  authHeaders?: Record<string, string>;
}

/**
 * The headers of {@link VercelAuthOptions.getAuthHeaders} for one request, or
 * `undefined` when no header function is set.
 */
export async function explicitAuthHeaders(
  options: VercelAuthOptions | undefined,
  method: string,
  url: string
): Promise<Record<string, string> | undefined> {
  if (options?.getAuthHeaders === undefined) {
    return undefined;
  }
  return { ...(await options.getAuthHeaders(method, url)) };
}

/**
 * The auth headers of one request: the headers of the header function, or
 * else a Bearer header with the explicit Vercel token or the deployment's
 * OIDC token.
 */
export async function resolveAuthHeaders(
  options: VercelAuthOptions | undefined,
  method: string,
  url: string
): Promise<Record<string, string>> {
  const explicit = await explicitAuthHeaders(options, method, url);
  if (explicit !== undefined) {
    return explicit;
  }
  const vercelToken = options?.vercelToken ?? (await getVercelOidcToken());
  return { Authorization: `Bearer ${vercelToken}` };
}

/**
 * Sends a request to the Vercel API with the caller's Vercel credential (see
 * {@link resolveAuthHeaders}).
 *
 * When the server rejects the DPoP proof of a header function for something
 * that a new proof fixes, the request is sent once more with new headers.
 */
export async function fetchWithVercelAuth(
  options: VercelAuthOptions | undefined,
  url: string,
  { authHeaders, ...init }: VercelRequestInit
): Promise<Response> {
  const send = (headers: Record<string, string>) =>
    fetch(url, { ...init, headers: { ...init.headers, ...headers } });

  const sent =
    authHeaders ?? (await resolveAuthHeaders(options, init.method, url));
  const response = await send(sent);
  const getAuthHeaders = options?.getAuthHeaders;
  if (getAuthHeaders === undefined) {
    return response;
  }
  // Judged by the proof that this request sent, before `onResponse` takes the
  // server's nonce and time for the next proof.
  const resend = shouldResendDpopRequest(response, headerOf(sent, 'dpop'));
  getAuthHeaders.onResponse?.(url, response.headers);
  if (!resend) {
    return response;
  }
  await response.body?.cancel();
  const retry = await send({ ...(await getAuthHeaders(init.method, url)) });
  getAuthHeaders.onResponse?.(url, retry.headers);
  return retry;
}

/**
 * The part of a cache key that tells one Vercel credential from another.
 *
 * For a header function, it is every header that the function returned
 * except the `dpop` proof, which is new for each request. So 2 requests
 * share a cache entry only when their other auth headers are equal, and a
 * credential that the function replaces gets its own entries. Without a
 * header function, it is the explicit Vercel token, or `null` for the
 * deployment's OIDC token.
 */
export function credentialKey(
  vercelToken: string | undefined,
  authHeaders: Record<string, string> | undefined
): string {
  if (authHeaders === undefined) {
    return JSON.stringify({ vercelToken: vercelToken ?? null });
  }
  return JSON.stringify({
    authHeaders: Object.entries(authHeaders)
      .map(([name, value]) => [name.toLowerCase(), value])
      .filter(([name]) => name !== 'dpop')
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  });
}

function headerOf(
  headers: Record<string, string>,
  name: string
): string | undefined {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name) {
      return value;
    }
  }
  return undefined;
}

/**
 * How far a proof's `iat` can be from the server's time before the proof is
 * taken to have been rejected for a wrong clock, in seconds.
 * @see https://www.rfc-editor.org/rfc/rfc9449.html#section-11.1
 */
const DPOP_CLOCK_SKEW_TOLERANCE_SECONDS = 30;

/**
 * Whether the server rejected the DPoP proof for something that the next
 * proof fixes: a missing or old nonce when the server sent a new one, or an
 * `iat` that the server's `Date` shows was off. The rule is the same as
 * `shouldResendDpopRequest` of `@vercel/client` for API responses.
 *
 * @see https://www.rfc-editor.org/rfc/rfc9449.html#section-9
 */
function shouldResendDpopRequest(
  response: Response,
  proof: string | undefined
): boolean {
  if (!proof || response.status !== 401) {
    return false;
  }
  const challenge = response.headers.get('www-authenticate') ?? '';
  const error = /\berror="([^"]*)"/i.exec(challenge)?.[1];
  if (error === 'use_dpop_nonce') {
    return Boolean(response.headers.get('dpop-nonce'));
  }
  if (error !== 'invalid_dpop_proof') {
    return false;
  }
  const iat = iatOf(proof);
  const date = response.headers.get('date');
  const serverTime = date ? Date.parse(date) / 1000 : Number.NaN;
  return (
    iat !== undefined &&
    !Number.isNaN(serverTime) &&
    Math.abs(serverTime - iat) > DPOP_CLOCK_SKEW_TOLERANCE_SECONDS
  );
}

/** The `iat` claim of a DPoP proof. */
function iatOf(proof: string): number | undefined {
  try {
    const payload = JSON.parse(
      atob((proof.split('.')[1] ?? '').replace(/-/g, '+').replace(/_/g, '/'))
    );
    return typeof payload?.iat === 'number' ? payload.iat : undefined;
  } catch {
    return undefined;
  }
}
