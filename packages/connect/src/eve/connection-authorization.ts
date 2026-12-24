/**
 * Eve adapter helper for `@vercel/connect`.
 *
 * {@link connect} turns a Vercel Connect OAuth connector id plus a
 * principal type into a ready-made Eve
 * {@link AuthorizationDefinition} that the connection runtime
 * consumes directly. The helper collapses the ~100 lines of
 * `getToken` / `startAuthorization` / `completeAuthorization`
 * boilerplate each Connect-backed connection normally writes down
 * to a single call:
 *
 * ```ts
 * import { defineMcpClientConnection } from "eve/connections";
 * import { connect } from "@vercel/connect/eve";
 *
 * export default defineMcpClientConnection({
 *   url: "https://mcp.linear.app/sse",
 *   description: "Linear workspace — issues, projects, cycles, and comments.",
 *   auth: connect("linear"),
 * });
 * ```
 *
 * # Module layout
 *
 * This entrypoint is exposed at the `@vercel/connect/eve` subpath so
 * consumers that don't use Eve never load it. `eve` is
 * declared as an optional peer dependency: importing
 * `@vercel/connect/eve` requires Eve to be installed in the consumer
 * project, but the rest of `@vercel/connect` works without it.
 */
import {
  ConnectionAuthorizationFailedError,
  ConnectionAuthorizationRequiredError,
  type ConnectionAuthorizationChallenge,
  type ConnectionPrincipal,
  type InteractiveAuthorizationDefinition,
  type NonInteractiveAuthorizationDefinition,
  type TokenResult,
} from 'eve/connections';

import { startAuthorization } from '../authorization.js';
import {
  experimental_connectEventsAdapter,
  type Experimental_ConnectEventOperations,
} from '../ai-sdk/connect-events-adapter.js';
import { verifyMcpEvent, type McpEventDelivery } from '../mcp/verify-event.js';
import type {
  ConnectOptions,
  ConnectTokenParams,
  ConnectTokenSubject,
} from '../token.js';
import {
  ConnectError,
  ConnectorInstallationRequiredError,
  deleteTokenCacheEntry,
  getTokenResponse,
  NoValidTokenError,
  revokeToken,
  UserAuthorizationRequiredError,
} from '../token.js';
import {
  ConnectorProvisioningInProgressError,
  ConnectorSetupRequiredError,
  findProvisionedConnector,
  forgetProvisionedConnector,
  getProvisionedConnector,
  getProvisionedConnectorIds,
  provisionEveOAuthConnector,
  resolveProvisionScope,
} from './provision-oauth-connector.js';

/**
 * Authorization phase passed to {@link EveAuthorizationOptions.onError}
 * so consumers can branch their error translation per callback.
 */
export type ConnectAuthorizationPhase =
  | 'getToken'
  | 'startAuthorization'
  | 'completeAuthorization';

/**
 * Eve's per-connection authorization context — the `connection` argument
 * Eve's runtime hands to every `getToken` / `startAuthorization` /
 * `completeAuthorization` callback alongside the resolved principal.
 * Currently carries the connection's declared server `url`; Eve documents
 * the shape as strictly additive, so destructuring only the fields you
 * need stays forward-compatible.
 *
 * eve 0.6.0-beta.1 declares this type as
 * `ConnectionAuthorizationContext` but does not re-export it from
 * `eve/connections` (or any other public subpath), so it is derived
 * structurally here from the exported authorization definition — this is
 * exactly the type Eve passes at runtime. Once eve exports the type
 * directly, this alias can switch to a plain re-export without a
 * breaking change.
 */
export type EveConnectionAuthorizationContext = Parameters<
  NonInteractiveAuthorizationDefinition['getToken']
>[0]['connection'];

interface GetTokenOptions {
  readonly principal: ConnectionPrincipal;
  readonly connection: EveConnectionAuthorizationContext;
}

interface StartAuthorizationOptions {
  readonly principal: ConnectionPrincipal;
  readonly connection: EveConnectionAuthorizationContext;
  readonly callbackUrl?: string;
  readonly webhook?: string;
}

interface CompleteAuthorizationOptions {
  readonly principal: ConnectionPrincipal;
  readonly connection: EveConnectionAuthorizationContext;
}

/**
 * `displayName` is being added to Eve's
 * `ConnectionAuthorizationChallenge` (in-flight upstream PR); this
 * intersection can be dropped in favour of the plain challenge type
 * once the `eve` dependency picks it up.
 */
type ConnectionAuthorizationChallengeWithDisplayName =
  ConnectionAuthorizationChallenge & {
    readonly displayName?: string;
  };

/** Options accepted by {@link connect}. */
export interface EveAuthorizationOptions {
  /**
   * Vercel Connect OAuth connector identifier. Accepts either the
   * opaque service connector key (`scl_...`) or a human-readable UID.
   * When the team has project-local UIDs enabled, a UID is resolved first
   * as the project-local UID of a connector linked to the deploying
   * project, then as the connector's team UID.
   */
  readonly connector: string;

  /**
   * Whether this connection authenticates as the agent itself
   * (`"app"`) or on behalf of the end-user (`"user"`). Defaults to
   * `"user"` when omitted, and the returned definition shape depends
   * on this choice:
   *
   * - `"user"` → full interactive OAuth definition with `getToken`,
   *   `startAuthorization`, and `completeAuthorization`. Eve will
   *   drive a consent flow through its framework-owned webhook.
   * - `"app"` → non-interactive definition with `getToken` only. Eve
   *   never runs a consent flow for app-scoped connectors; a failure
   *   to fetch the token surfaces as a terminal authorization
   *   failure so the channel can prompt an operator to install the
   *   Vercel Connect app.
   */
  readonly principalType?: 'app' | 'user';

  /**
   * Stable service identifier included in eve's external-resource snapshot.
   * Set this when the connection should participate in Connect manifest
   * generation; connector-only runtime usage may leave it unset.
   */
  readonly service?: string;

  /**
   * Extra parameters forwarded to every `getTokenResponse` /
   * `startAuthorization` call, minus `subject` — the helper derives
   * `subject` from the framework-resolved principal.
   *
   * Use this to pin `scopes`, `audience`, `resources`, or
   * `authorizationDetails`. Passed through verbatim.
   */
  readonly tokenParams?: Omit<ConnectTokenParams, 'subject'>;

  /**
   * Builds the Vercel Connect token subject from the framework-resolved
   * principal plus the connection's authorization context (Eve's
   * per-connection metadata — currently the declared server `url`).
   *
   * Needed by jwt-bearer-style connectors whose subject/assertion
   * depends on more than the principal: custom claims, the connection
   * URL, or an audience derived from it. Takes precedence over the
   * deprecated {@link principalToSubject}. When neither is set, the
   * default mapping applies — app principals map to `{ type: "app" }`
   * and user principals map to `{ type: "user", id, issuer }`.
   */
  readonly createSubject?: (
    principal: ConnectionPrincipal,
    ctx: EveConnectionAuthorizationContext
  ) => ConnectTokenSubject | Promise<ConnectTokenSubject>;

  /**
   * Override how Eve's framework-resolved principal is mapped to a
   * Vercel Connect token subject. When omitted, app principals map to
   * `{ type: "app" }` and user principals map to
   * `{ type: "user", id, issuer }`.
   *
   * @deprecated Use {@link createSubject}, which also receives the
   * connection authorization context.
   */
  readonly principalToSubject?: (
    principal: ConnectionPrincipal
  ) => ConnectTokenSubject | Promise<ConnectTokenSubject>;

  /**
   * Low-level Vercel Connect SDK options (currently `vercelToken`
   * or `getAuthHeaders` for overriding the OIDC bearer). Most callers
   * leave this unset and rely on `@vercel/oidc` auto-discovery.
   */
  readonly connectOptions?: ConnectOptions;

  /**
   * Create or link the declared connector against the deploying Vercel
   * project when a token / authorization call reports that the connector
   * is missing or not linked. Defaults to `false`; set this to `true` to
   * opt in to runtime provisioning.
   *
   * The provision request is authenticated with the deployment OIDC token
   * and carries the eve connection's `url` plus this connector UID as the
   * project-local UID (`projectUid`). Connect returns the connector already
   * mapped to that UID in the deploying project, reuses a compatible
   * connector already linked to the project and environment, or creates a
   * new connector linked to the project under that UID. Existing links are
   * never widened; cases that need user-authorized setup fail with a
   * non-retryable `connector_setup_required` authorization error. Teams
   * without project-local UIDs fall back to provisioning the connector by
   * team UID.
   *
   * For a few minutes after provisioning, token, authorization, revocation,
   * and eviction calls address the connector by the id Connect returned,
   * because a newly created connector may not resolve by UID until Connect's
   * indexes catch up; afterwards they use the UID again. Existing linked
   * connectors are used directly without a provisioning request. Opaque
   * connector ids (`scl_...`) and connections without a URL are skipped
   * automatically.
   */
  readonly autoProvision?: boolean;

  /**
   * Re-validate the grant against Vercel Connect on every `getToken`
   * instead of trusting the in-process token cache.
   *
   * By default `getToken` returns a cached token as long as it has not
   * expired, so a grant the user revoked server-side keeps reaching the
   * tool until the bearer's natural expiry. With `validate: true` each
   * `getToken` bypasses the local cache and re-checks Connect; a revoked
   * grant comes back as `no_token` / `user_authorization_required`, which
   * the adapter maps to {@link ConnectionAuthorizationRequiredError} so
   * Eve re-runs the consent flow rather than calling the tool with a dead
   * token.
   *
   * This trades a Connect round trip per call for freshness — leave it
   * off for high-frequency tools where a short revocation window is
   * acceptable, and turn it on for sensitive actions (payments, deletes,
   * privileged writes) that must never run on a revoked grant.
   *
   * Each call also removes a cached token error and the wait after an HTTP
   * 429 response, for every caller with the same arguments. Thus it sends
   * a request even while Connect rate-limits it.
   */
  readonly validate?: boolean;

  /**
   * Custom call-to-action rendered on the
   * `connection.authorization_required` event. When omitted, Eve
   * fills in `Authorize <ConnectionName> in your browser to continue.`
   * from the connection's filename.
   */
  readonly instructions?: string;

  /**
   * Manual override for the human-readable provider name channels
   * render on the authorization affordance (eg. a
   * `Sign in with Salesforce` button). When omitted, the connector's
   * service display name reported by Vercel Connect is used, falling
   * back to the connector's own name for unknown services.
   */
  readonly displayName?: string;

  /**
   * Escape hatch for turning an unexpected Vercel Connect / network
   * error into an Eve-recognizable error. Called once per failure
   * with the raw error and the phase that produced it.
   *
   * Return a new `Error` to replace the helper's default translation,
   * or `undefined` to let the helper use its own mapping. Useful
   * when a deployment has stricter error reporting requirements
   * (custom `reason` codes, structured logging, etc.).
   */
  readonly onError?: (
    error: unknown,
    phase: ConnectAuthorizationPhase
  ) => Error | undefined;
}

/** Input accepted by {@link connect}. */
export type EveAuthorizationInput = string | EveAuthorizationOptions;

/** Runtime bridge consumed only by event-enabled eve connections. */
export interface Experimental_EveEventsBackend {
  createAdapter(input: {
    principal: ConnectionPrincipal;
    connection: EveConnectionAuthorizationContext;
    destination: { path: string };
  }): Promise<Experimental_ConnectEventOperations>;
  verify(
    request: Request,
    options: { path: string }
  ): Promise<McpEventDelivery>;
}

/**
 * Structurally-readable marker exposed on every {@link connect} return
 * value so downstream tooling can detect Vercel Connect-backed
 * connections at compile time and surface deep links to the matching
 * connector settings page.
 *
 * The `connector` field carries the raw value the author passed to
 * {@link connect} — either the human-readable UID
 * (`"oauth/mcp-linear-app"`) or the opaque service-connector key
 * (`"scl_..."`). Consumers that need the canonical `scl_...` form
 * (eg. the Vercel dashboard, when building a `/connect/<clientId>`
 * URL) can resolve UID → `scl_...` against the Vercel Connect API;
 * both forms address the same connector.
 *
 * Newer helpers may include a complete external-resource requirement for
 * Eve's build tooling. It remains optional so existing connector-only metadata
 * assignments stay source-compatible.
 *
 * The connector and requirement are serializable metadata. The optional
 * events bridge is a live runtime capability and must not be serialized.
 * Token-fetching identity continues to be driven by the
 * `getToken` / `startAuthorization` / `completeAuthorization`
 * callbacks. When auto-provisioning is enabled, the same connector value is
 * also sent as the managed OAuth project-local UID.
 */
export interface VercelConnectMetadata {
  /** Live capability; compilers must omit this from serializable metadata. */
  readonly experimental_events?: Experimental_EveEventsBackend;
  /** Raw connector UID or service-connector key passed to the helper. */
  readonly connector: string;
  /** Complete credential requirement consumed by eve build tooling. */
  readonly requirement?: {
    readonly method?: string;
    readonly reference: string;
    readonly service: string;
    readonly subjectTypes: readonly ('app' | 'user')[];
  };
}

/**
 * Augments the standard Eve authorization shape with the
 * {@link VercelConnectMetadata} marker, narrowed to whichever flavour
 * `connect()` produces.
 */
export type EveConnectAuthorizationDefinition<
  TAuthorization extends
    | InteractiveAuthorizationDefinition
    | NonInteractiveAuthorizationDefinition,
> = TAuthorization & {
  readonly vercelConnect: VercelConnectMetadata;

  /**
   * Drops the in-process Vercel Connect token cache entry for
   * `principal` so the next `getToken` re-fetches instead of re-serving a
   * rejected bearer. Eve's runtime calls this from its shared eviction
   * path when a resolved token is rejected (a downstream `401` mapped to
   * `requireAuth()`, or an MCP server rejecting the bearer), cascading
   * invalidation from Eve's per-step cache down into this adapter's cache.
   *
   * By default this is a local-cache-only operation: it preserves the
   * underlying Connect grant (and its refresh token), so the next
   * `getToken` can refresh a merely-expired access token without forcing
   * a new consent flow. That is the right default for the automatic
   * `401` cascade, where the rejected bearer is usually just stale.
   *
   * Pass `revoke: true` only when the grant itself is known to be dead
   * and you want it torn down at Vercel Connect (refresh token included)
   * so the next `getToken` surfaces `user_authorization_required` and
   * re-runs consent — e.g. a user-initiated "disconnect this
   * integration" action. Revocation is destructive and best-effort: a
   * failed or duplicate revoke is swallowed so it never masks the error
   * that triggered eviction, and the local cache entry is dropped either
   * way.
   *
   * Pass `connection` (Eve's per-connection authorization context) when
   * the connection uses {@link EveAuthorizationOptions.createSubject}:
   * the cache entry is keyed by the resolved subject, and a
   * context-dependent subject can only be reproduced with the context in
   * hand. Without it, eviction falls back to the legacy
   * principal-only mapping and may miss the entry.
   */
  readonly evict: (opts: {
    readonly principal: ConnectionPrincipal;
    readonly connection?: EveConnectionAuthorizationContext;
    readonly revoke?: boolean;
  }) => Promise<void>;
};

/**
 * Builds an Eve {@link AuthorizationDefinition} backed by Vercel
 * Connect. The return type narrows based on
 * {@link EveAuthorizationOptions.principalType}:
 *
 * - omitted or `principalType: "user"` returns an
 *   {@link InteractiveAuthorizationDefinition}; Eve drives a consent
 *   flow through its framework-owned webhook.
 * - `principalType: "app"` returns a
 *   {@link NonInteractiveAuthorizationDefinition}; Eve never runs a
 *   consent flow for app-scoped connectors.
 *
 * Every returned definition also carries a {@link VercelConnectMetadata}
 * marker on its `vercelConnect` field so downstream tooling (Eve
 * compiler, dashboards) can detect Vercel Connect-backed connections
 * without inspecting closure state.
 */
export function connect(
  connector: string
): EveConnectAuthorizationDefinition<InteractiveAuthorizationDefinition>;
export function connect(
  options: EveAuthorizationOptions & { readonly principalType?: 'user' }
): EveConnectAuthorizationDefinition<InteractiveAuthorizationDefinition>;
export function connect(
  options: EveAuthorizationOptions & { readonly principalType: 'app' }
): EveConnectAuthorizationDefinition<NonInteractiveAuthorizationDefinition>;
export function connect(
  options: EveAuthorizationInput
): EveConnectAuthorizationDefinition<
  InteractiveAuthorizationDefinition | NonInteractiveAuthorizationDefinition
>;
export function connect(
  input: EveAuthorizationInput
): EveConnectAuthorizationDefinition<
  InteractiveAuthorizationDefinition | NonInteractiveAuthorizationDefinition
> {
  const options = normalizeAuthorizationOptions(input);
  const requirement =
    options.service === undefined
      ? undefined
      : {
          reference: `connector:${options.connector}`,
          service: options.service,
          subjectTypes: [options.principalType ?? 'user'] as const,
        };
  const vercelConnect: VercelConnectMetadata =
    requirement === undefined
      ? { connector: options.connector }
      : { connector: options.connector, requirement };
  const eventMetadata = {
    ...vercelConnect,
    experimental_events: buildEventsBackend(options),
  };
  const evict = makeEvict(options);
  if (options.principalType === 'app') {
    return {
      ...buildNonInteractiveDefinition(options),
      vercelConnect: eventMetadata,
      evict,
    };
  }
  return {
    ...buildInteractiveDefinition(options),
    vercelConnect: eventMetadata,
    evict,
  };
}

/**
 * Builds the {@link EveConnectAuthorizationDefinition.evict} callback for
 * a connector. Resolves the same token params {@link getToken} uses for
 * `principal`, then drops exactly that cache entry — leaving every other
 * principal's cached token intact.
 *
 * When called with `revoke: true` it instead tears the grant down at
 * Vercel Connect via {@link revokeToken} (best-effort, falling back to a
 * local cache drop if the revoke request fails).
 */
function makeEvict(
  options: EveAuthorizationOptions
): (opts: {
  readonly principal: ConnectionPrincipal;
  readonly connection?: EveConnectionAuthorizationContext;
  readonly revoke?: boolean;
}) => Promise<void> {
  return async ({ principal, connection, revoke }) => {
    const params = await buildTokenParams(options, principal, connection);
    if (revoke) {
      try {
        // Destructive: tears down the grant at Vercel Connect (refresh
        // token included) and clears the in-process cache. Best-effort —
        // a failed or duplicate revoke must not mask the auth error that
        // triggered eviction.
        await revokeToken(
          await resolveRevocationConnector(options, connection),
          {
            subject: params.subject,
            installationId: params.installationId,
          },
          options.connectOptions
        );
        return;
      } catch {
        // Fall through to the local cache drop so the rejected bearer is
        // gone even when the server-side revoke failed.
      }
    }
    // Tokens fetched shortly after provisioning are cached under the
    // provisioned connector id, possibly by another `connect()` definition
    // for the same connector, so drop those entries too.
    deleteTokenCacheEntry(options.connector, params, options.connectOptions);
    for (const id of getProvisionedConnectorIds(options.connector)) {
      deleteTokenCacheEntry(id, params, options.connectOptions);
    }
  };
}

/**
 * Picks the connector reference revocation should address, using the same
 * policy as token retrieval: only `autoProvision` definitions address a
 * recently provisioned id, so an opted-out definition never revokes a grant
 * on a connector another definition provisioned. Without a connection, the
 * id is looked up across server URLs and used only when unambiguous.
 */
async function resolveRevocationConnector(
  options: EveAuthorizationOptions,
  connection: EveConnectionAuthorizationContext | undefined
): Promise<string> {
  if (options.autoProvision !== true) {
    return options.connector;
  }
  if (connection === undefined) {
    return (
      (await findProvisionedConnector(
        options.connector,
        options.connectOptions
      )) ?? options.connector
    );
  }
  const scope = await resolveProvisionScope(
    options.connector,
    connection,
    options.connectOptions
  );
  return (scope && getProvisionedConnector(scope)) ?? options.connector;
}

function buildEventsBackend(
  options: EveAuthorizationOptions
): Experimental_EveEventsBackend {
  return {
    verify: verifyMcpEvent,
    async createAdapter({ principal, connection, destination }) {
      // Apply the same error translation to subject resolution and requests.
      async function call<T>(operation: () => Promise<T>): Promise<T> {
        try {
          return await operation();
        } catch (error) {
          throw translate(error, 'getToken', options);
        }
      }
      const adapter = await call(async () =>
        experimental_connectEventsAdapter({
          connector: options.connector,
          tokenParams: await buildTokenParams(options, principal, connection),
          destination,
        }).createAdapter({
          transport: { type: 'http', url: connection.url },
        })
      );
      return {
        subscribe: input => call(() => adapter.subscribe(input)),
        getSubscription: input => call(() => adapter.getSubscription(input)),
        listSubscriptions: input =>
          call(() => adapter.listSubscriptions(input)),
        unsubscribe: input => call(() => adapter.unsubscribe(input)),
      };
    },
  };
}

function normalizeAuthorizationOptions(
  input: EveAuthorizationInput
): EveAuthorizationOptions {
  if (typeof input === 'string') {
    return { connector: input };
  }
  return input;
}

function buildInteractiveDefinition(
  options: EveAuthorizationOptions
): InteractiveAuthorizationDefinition {
  return {
    principalType: 'user',

    async getToken({
      principal,
      connection,
    }: GetTokenOptions): Promise<TokenResult> {
      try {
        const params = await buildTokenParams(options, principal, connection);
        const response = await withConnectorProvisioningFallback(
          options,
          connection,
          connector =>
            getTokenResponse(connector, params, getTokenConnectOptions(options))
        );
        return { token: response.token, expiresAt: response.expiresAt };
      } catch (error) {
        throw translate(error, 'getToken', options);
      }
    },

    async startAuthorization({
      principal,
      connection,
      callbackUrl,
      webhook,
    }: StartAuthorizationOptions): Promise<{
      challenge: ConnectionAuthorizationChallengeWithDisplayName;
    }> {
      try {
        // eve's `webhook` parameter is also the browser-redirect
        // target when `callbackUrl` is absent — the orchestrator mints
        // it via `createWebhook({ respondWith:
        // buildAuthorizationCompletePage() })` so the user lands on a
        // friendly "you can close this tab" page after consent. That
        // maps to Vercel Connect's `callbackUrl:` semantics, which
        // accepts both `https://` (prod) and `http://localhost`
        // (vercel dev).
        //
        // When the eve webhook is HTTPS, also pass it as Vercel
        // Connect's server-side completion webhook. That lets Connect
        // resume the eve session even when the OAuth callback fails
        // before the browser can be redirected back, such as a token
        // exchange error after provider consent.
        //
        // Vercel Connect authenticates the calling Vercel project via
        // OIDC, which is what lets per-workflow dynamic webhook URLs
        // work without an OAuth-style redirect-URI allowlist.
        const completionWebhook = connectCompletionWebhook(webhook);
        const params = await buildTokenParams(options, principal, connection);
        const response = await withConnectorProvisioningFallback(
          options,
          connection,
          connector =>
            startAuthorization(connector, params, {
              ...options.connectOptions,
              callbackUrl: callbackUrl ?? webhook,
              ...(completionWebhook ? { webhook: completionWebhook } : null),
              deviceCode: true,
            })
        );
        // Sign-in buttons name the destination service ("Sign in with
        // Salesforce"), matching the OAuth idiom — the consent screen
        // names the specific requesting app. The connector's own name is
        // the fallback for custom connectors on unknown services, and an
        // author-provided override wins over both.
        const displayName =
          options.displayName ??
          response.connector?.serviceName ??
          response.connector?.name;
        return {
          challenge: {
            url: response.url,
            ...(response.deviceCode ? { userCode: response.deviceCode } : null),
            ...(response.expiresAt
              ? { expiresAt: new Date(response.expiresAt).toISOString() }
              : null),
            ...(options.instructions
              ? { instructions: options.instructions }
              : null),
            ...(displayName ? { displayName } : null),
          } satisfies ConnectionAuthorizationChallengeWithDisplayName,
        };
      } catch (error) {
        throw translate(error, 'startAuthorization', options);
      }
    },

    async completeAuthorization({
      principal,
      connection,
    }: CompleteAuthorizationOptions): Promise<TokenResult> {
      try {
        const params = await buildTokenParams(options, principal, connection);
        // The consent just finished. Ask Vercel Connect again, so that an
        // error cached before the consent does not hide the new grant.
        const response = await withConnectorProvisioningFallback(
          options,
          connection,
          connector =>
            getTokenResponse(connector, params, {
              ...options.connectOptions,
              forceRefresh: true,
            })
        );
        return { token: response.token, expiresAt: response.expiresAt };
      } catch (error) {
        throw translate(error, 'completeAuthorization', options);
      }
    },
  };
}

function connectCompletionWebhook(webhook: string | undefined): string | null {
  if (!webhook) {
    return null;
  }
  try {
    return new URL(webhook).protocol === 'https:' ? webhook : null;
  } catch {
    return null;
  }
}

function buildNonInteractiveDefinition(
  options: EveAuthorizationOptions
): NonInteractiveAuthorizationDefinition {
  return {
    principalType: 'app',
    async getToken({
      principal,
      connection,
    }: GetTokenOptions): Promise<TokenResult> {
      try {
        const params = await buildTokenParams(options, principal, connection);
        const response = await withConnectorProvisioningFallback(
          options,
          connection,
          connector =>
            getTokenResponse(connector, params, getTokenConnectOptions(options))
        );
        return { token: response.token, expiresAt: response.expiresAt };
      } catch (error) {
        throw translate(error, 'getToken', options);
      }
    },
  };
}

async function withConnectorProvisioningFallback<T>(
  options: EveAuthorizationOptions,
  connection: EveConnectionAuthorizationContext,
  operation: (connector: string) => Promise<T>
): Promise<T> {
  const scope =
    options.autoProvision === true
      ? await resolveProvisionScope(
          options.connector,
          connection,
          options.connectOptions
        )
      : undefined;
  if (scope === undefined) {
    return operation(options.connector);
  }

  const attempted = getProvisionedConnector(scope) ?? options.connector;
  try {
    return await operation(attempted);
  } catch (error) {
    if (!isMissingConnectorOrProjectLink(error)) {
      throw error;
    }
  }

  forgetProvisionedConnector(scope, attempted);
  // A concurrent caller may already have provisioned a replacement.
  const current = getProvisionedConnector(scope);
  if (current !== undefined && current !== attempted) {
    return operation(current);
  }
  const provisioned = await provisionEveOAuthConnector(
    scope,
    options.connectOptions
  );
  return operation(provisioned ?? options.connector);
}

function isMissingConnectorOrProjectLink(error: unknown): boolean {
  if (!(error instanceof ConnectError)) {
    return false;
  }

  if (error.status === 404 && error.code === 'not_found') {
    return true;
  }

  return (
    error.status === 403 &&
    error.code === 'forbidden' &&
    /connector is not linked to this project/i.test(error.message)
  );
}

/**
 * Connect SDK options for `getToken` calls. When {@link
 * EveAuthorizationOptions.validate} is set, forces a cache-bypassing
 * re-fetch so a revoked-but-unexpired grant is caught instead of served
 * from the in-process token cache.
 */
function getTokenConnectOptions(
  options: EveAuthorizationOptions
): ConnectOptions | undefined {
  if (!options.validate) {
    return options.connectOptions;
  }
  return { ...options.connectOptions, forceRefresh: true };
}

async function buildTokenParams(
  options: EveAuthorizationOptions,
  principal: ConnectionPrincipal,
  connection: EveConnectionAuthorizationContext | undefined
): Promise<ConnectTokenParams> {
  return {
    ...options.tokenParams,
    subject: await resolveSubject(options, principal, connection),
  };
}

/**
 * Resolves the Vercel Connect token subject for `principal`, applying
 * the documented precedence: {@link EveAuthorizationOptions.createSubject}
 * (when the connection context is in hand), then the deprecated
 * {@link EveAuthorizationOptions.principalToSubject}, then the default
 * principal mapping.
 *
 * Eve's runtime passes `connection` to every authorization callback, so
 * on the `getToken` / `startAuthorization` / `completeAuthorization`
 * paths `createSubject` always receives it. Only the adapter's own
 * `evict` entry point may run without a context (its callers predate the
 * context plumbing); in that case the resolution falls back past
 * `createSubject` so eviction stays best-effort instead of throwing.
 */
function resolveSubject(
  options: EveAuthorizationOptions,
  principal: ConnectionPrincipal,
  connection: EveConnectionAuthorizationContext | undefined
): ConnectTokenSubject | Promise<ConnectTokenSubject> {
  if (options.createSubject !== undefined && connection !== undefined) {
    return options.createSubject(principal, connection);
  }
  if (options.principalToSubject !== undefined) {
    return options.principalToSubject(principal);
  }
  return principalToSubject(principal);
}

function principalToSubject(
  principal: ConnectionPrincipal
): ConnectTokenSubject {
  if (principal.type === 'app') {
    return { type: 'app' };
  }
  return { type: 'user', id: principal.id, issuer: principal.issuer };
}

/**
 * Translates raw Vercel Connect errors into Eve's public
 * {@link ConnectionAuthorizationRequiredError} /
 * {@link ConnectionAuthorizationFailedError} classes. Eve discriminates
 * on `err.name` (not `instanceof`), so even if the consumer's bundle
 * loads a different copy of `eve` than this helper, the
 * runtime still recognizes the throw.
 */
function translate(
  error: unknown,
  phase: ConnectAuthorizationPhase,
  options: EveAuthorizationOptions
): Error {
  const override = options.onError?.(error, phase);
  if (override !== undefined) return override;

  // `UserAuthorizationRequiredError` and `NoValidTokenError` both
  // mean "Vercel Connect has no valid credential for this principal
  // yet". For interactive (user) connectors that's recoverable via
  // a consent flow; Eve will see the `Required` throw and drive
  // `startAuthorization`. For app connectors it's terminal — there
  // is nobody to consent — so we surface `Failed` with
  // `retryable: false`.
  if (
    error instanceof UserAuthorizationRequiredError ||
    error instanceof NoValidTokenError
  ) {
    if (options.principalType === 'app') {
      return new ConnectionAuthorizationFailedError('connect', {
        message: error.message,
        reason: 'app_not_installed',
        retryable: false,
      });
    }
    if (phase === 'completeAuthorization') {
      // The consent leg reported success (Eve would not call us
      // otherwise) but Vercel Connect still says the user is
      // unauthorized. Default to retryable so the model can
      // re-prompt; most cases (network blip, replay) resolve on
      // retry.
      return new ConnectionAuthorizationFailedError('connect', {
        message:
          'Authorization did not complete. Vercel Connect still reports the user as unauthorized.',
      });
    }
    return new ConnectionAuthorizationRequiredError('connect', {
      message: error.message,
    });
  }

  if (error instanceof ConnectorSetupRequiredError) {
    return new ConnectionAuthorizationFailedError('connect', {
      message: error.message,
      reason: 'connector_setup_required',
      retryable: false,
    });
  }

  if (error instanceof ConnectorProvisioningInProgressError) {
    return new ConnectionAuthorizationFailedError('connect', {
      message: error.message,
      reason: 'connector_provisioning_in_progress',
      retryable: true,
    });
  }

  // `ConnectorInstallationRequiredError` is terminal in both modes:
  // the operator has not installed the Vercel Connect connector for
  // this team.
  if (error instanceof ConnectorInstallationRequiredError) {
    return new ConnectionAuthorizationFailedError('connect', {
      message: error.message,
      reason: 'connector_installation_required',
      retryable: false,
    });
  }

  // Every other error is re-thrown verbatim. Eve treats an unknown
  // throw from `completeAuthorization` as a retryable failure, so the
  // default behavior stays intuitive.
  return error instanceof Error ? error : new Error(String(error));
}
