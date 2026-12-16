import { getVercelOidcToken } from '@vercel/oidc';
import { IntegrationTokenError } from './errors';
import { API_BASE_URL, postJson } from './request';

/**
 * Options for {@link getIntegrationToken}.
 */
export interface GetIntegrationTokenOptions {
  /**
   * One of the roles the resource defines. Defaults to the resource's default
   * role. Requesting a role the resource doesn't define fails with
   * `invalid_role`.
   */
  role?: string;
  /**
   * The Vercel team that owns the resource. Pass it with a team member's
   * `vercelToken`.
   */
  teamId?: string;
  /**
   * A Vercel token to authenticate with. When omitted, the deployment's OIDC
   * token is fetched automatically via `@vercel/oidc`. Pass a project's OIDC
   * token to mint as that project, or a team member's Vercel access token to
   * mint as that member, for a resource that doesn't need to be connected to a
   * project.
   */
  vercelToken?: string;
}

interface IntegrationResourceTokenResponse {
  token: string;
  tokenType: 'bearer';
  /** Seconds until the token expires. */
  expiresIn: number;
  /** Epoch milliseconds at which the token expires. */
  expiresAt: number;
}

interface CacheEntry {
  promise: Promise<IntegrationResourceTokenResponse>;
  /** Local epoch milliseconds at which the token expires. Unset while in flight. */
  expiresAt?: number;
  refreshing?: boolean;
}

const REFRESH_BEFORE_EXPIRY_MS = 60_000;
const BACKGROUND_REFRESH_BEFORE_EXPIRY_MS = 2 * REFRESH_BEFORE_EXPIRY_MS;

const cache = new Map<string, CacheEntry>();

/**
 * Returns a short-lived token for a Vercel Marketplace integration resource.
 * Pass it to the provider wherever it would otherwise expect a long-lived
 * secret, e.g. as a database password.
 *
 * By default the token is for the calling deployment's project and
 * environment, and `resource` names a resource connected to it, as either
 * `<product-alias>[/<env-var-prefix>]` or the Vercel resource ID (`store_…` or
 * `ir_…`). The prefix is the one set when the resource was connected to the
 * project, which its environment variable names start with:
 * `acme-corp/CACHE` is the `acme-corp` resource whose variables start with
 * `CACHE_`. A bare alias, like `acme-corp`, is the connection without a
 * prefix.
 *
 * With a team member's Vercel token as `vercelToken`, the token is for that
 * member instead, and `resource` is the resource's name or ID. No project is
 * involved.
 *
 * Tokens are cached in memory and reused until shortly before they expire.
 * Concurrent calls for the same resource and role share one request.
 *
 * @example
 * ```ts
 * const token = await getIntegrationToken('acme-corp');
 * const cache = await getIntegrationToken('acme-corp/CACHE', { role: 'readonly' });
 * const store = await getIntegrationToken('store_abc123');
 * const memberToken = await getIntegrationToken('my-database', {
 *   vercelToken: process.env.VERCEL_TOKEN,
 *   teamId: 'team_abc123',
 * });
 * ```
 *
 * @throws {import('./errors').IntegrationTokenError} If the token can't be minted.
 */
export async function getIntegrationToken(
  resource: string,
  options: GetIntegrationTokenOptions = {}
): Promise<string> {
  const { role, teamId, vercelToken } = options;
  if (!resource) {
    throw new IntegrationTokenError({
      code: 'invalid_resource',
      message: '`resource` is required.',
    });
  }

  const url = new URL(
    `${API_BASE_URL}/integrations/resources/${encodeURIComponent(resource)}/token`
  );
  if (role) {
    url.searchParams.set('role', role);
  }
  if (teamId) {
    url.searchParams.set('teamId', teamId);
  }

  const key = vercelToken ? `${url} ${vercelToken}` : url.toString();
  const minted = await mintCached(key, async () =>
    postJson<IntegrationResourceTokenResponse>({
      url,
      token: vercelToken ?? (await getVercelOidcToken()),
    })
  );
  return minted.token;
}

function mintCached(
  key: string,
  mint: () => Promise<IntegrationResourceTokenResponse>
): Promise<IntegrationResourceTokenResponse> {
  const cached = cache.get(key);
  if (cached) {
    if (cached.expiresAt === undefined) {
      return cached.promise;
    }
    const remaining = cached.expiresAt - Date.now();
    if (remaining > BACKGROUND_REFRESH_BEFORE_EXPIRY_MS) {
      return cached.promise;
    }
    if (remaining > REFRESH_BEFORE_EXPIRY_MS) {
      if (!cached.refreshing) {
        cached.refreshing = true;
        startMint(key, mint, cached);
      }
      return cached.promise;
    }
  }
  return startMint(key, mint);
}

/**
 * Starts a mint for `key`. Without `previous` the new request is cached right
 * away so concurrent callers share it. With `previous` it is a background
 * refresh: `previous` keeps serving until the new token arrives, and stays if
 * the refresh fails.
 */
function startMint(
  key: string,
  mint: () => Promise<IntegrationResourceTokenResponse>,
  previous?: CacheEntry
): Promise<IntegrationResourceTokenResponse> {
  const requestedAt = Date.now();
  const entry: CacheEntry = { promise: mint() };
  if (!previous) {
    cache.set(key, entry);
  }
  entry.promise.then(
    minted => {
      entry.expiresAt = requestedAt + minted.expiresIn * 1000;
      if (previous && cache.get(key) === previous) {
        cache.set(key, entry);
      }
    },
    () => {
      if (previous) {
        previous.refreshing = false;
      } else if (cache.get(key) === entry) {
        cache.delete(key);
      }
    }
  );
  return entry.promise;
}
