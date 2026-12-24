import { verifyVercelOidcToken } from '@vercel/oidc-verify';

const BEARER_TOKEN_PATTERN = /^Bearer\s+(.+)$/i;

/**
 * Webhook verifier signature used by Chat SDK adapters. Returning a
 * truthy value marks the request as verified; throwing (or returning a
 * falsy value) makes the adapter respond `401`.
 *
 * Mirrors the `webhookVerifier` option accepted by the Slack, Discord,
 * GitHub, and Linear adapters from the `chat` package, so the helpers in this
 * subpath stay decoupled from `@chat-adapter/*` while remaining
 * structurally compatible.
 */
export type ConnectWebhookVerifier = (
  request: Request,
  body: string | Uint8Array
) => Promise<unknown> | unknown;

/**
 * Options forwarded to {@link verifyVercelOidcToken}, plus the Connect
 * connector this verifier is bound to. Everything except `connector` is
 * passed through untouched.
 */
export type ConnectWebhookVerifierOptions = NonNullable<
  Parameters<typeof verifyVercelOidcToken>[1]
> & {
  /**
   * Connector the adapter was configured with — either the human-readable
   * UID (`slack/acme-slack`), a project-scoped connector UID alias
   * (`slack/bot`), or the opaque service-connector key (`scl_...`).
   * Deliveries signed for a different connector are rejected.
   */
  connector?: string;
};

interface ConnectTriggerClaim {
  id: string;
  uid: string;
  projectUid?: string;
}

/**
 * Build a webhook verifier for Vercel Connect trigger-forwarded
 * webhooks.
 *
 * When Vercel Connect forwards a verified provider webhook to your
 * project, it attaches a Vercel OIDC token as a `Bearer` credential in
 * the `Authorization` header. This verifier extracts that token and
 * validates it against Vercel's JWKS via
 * {@link verifyVercelOidcToken}, replacing the provider's native
 * signature check (Slack signing secret, Discord public key, GitHub webhook
 * secret, Linear webhook secret, Resend Svix signing secret).
 *
 * Trust boundary: the token must be issued by `https://oidc.vercel.com`
 * (issuer is hard-pinned), match the current deployment's project and
 * environment (`projectId` defaults to `VERCEL_PROJECT_ID`, `environment`
 * to `VERCEL_TARGET_ENV` then `VERCEL_ENV`), and carry the `trigger`
 * claim Connect signs with the connector it forwarded for; a token
 * without that claim is rejected. Verification fails closed — if the
 * project/environment values are absent and not supplied via `options`,
 * every request is rejected. Tokens re-minted by Vercel's audience
 * exchange (which carry an `act` claim) are always rejected, even when
 * `options.audience` is supplied: the exchange signs a caller-selected
 * audience while keeping the caller's project and owner claims, so an
 * audience alone cannot tell Connect apart from another tenant. Apart from
 * `connector`, `options` are forwarded to {@link verifyVercelOidcToken}.
 *
 * Passing `connector` additionally pins delivery to that connector: the
 * signed trigger id (canonical `scl_...` key), uid, or project-scoped
 * `projectUid` must equal it, so a token minted for another connector of
 * the same project is rejected.
 * The token is not bound to the request body, so treat it as a bearer
 * credential for that connector.
 *
 * A receiver that accepts several projects must name them with an explicit
 * `projectId` allowlist, or pair `projectId: '*'` with a trusted `ownerId`.
 * `projectId: '*'` without `ownerId`, or with `ownerId: '*'`, throws, even
 * when `audience` is set, because the audience would otherwise be the only
 * tenant restriction.
 *
 * Pass it as the `webhookVerifier` option to a Chat SDK adapter:
 *
 * ```ts
 * createSlackAdapter({
 *   webhookVerifier: createConnectWebhookVerifier({
 *     connector: 'slack/acme-slack',
 *   }),
 * });
 * ```
 */
export function createConnectWebhookVerifier(
  options?: ConnectWebhookVerifierOptions
): ConnectWebhookVerifier {
  if (
    options?.projectId === '*' &&
    (!options.ownerId || options.ownerId === '*')
  ) {
    throw new TypeError(
      "createConnectWebhookVerifier: projectId '*' requires ownerId. Pass a trusted ownerId or an explicit projectId allowlist."
    );
  }
  const { connector, ...oidcOptions } = options ?? {};
  const verifyOptions =
    Object.keys(oidcOptions).length > 0 ? oidcOptions : undefined;

  return async (
    request: Request,
    _body: string | Uint8Array
  ): Promise<true> => {
    const token = request.headers
      .get('authorization')
      ?.match(BEARER_TOKEN_PATTERN)?.[1]
      ?.trim();
    if (!token) {
      throw new Error('Missing Authorization bearer token');
    }
    const { payload } = await verifyVercelOidcToken(token, verifyOptions);
    if (payload.act !== undefined) {
      throw new Error('Exchanged OIDC tokens are not accepted');
    }
    const trigger = readTriggerClaim(payload.trigger);
    if (!trigger) {
      throw new Error('Missing Connect trigger claim');
    }
    if (
      connector !== undefined &&
      trigger.id !== connector &&
      trigger.uid !== connector &&
      trigger.projectUid !== connector
    ) {
      throw new Error('Connect trigger does not match the connector');
    }
    return true;
  };
}

function readTriggerClaim(value: unknown): ConnectTriggerClaim | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { id, uid, projectUid } = value as Record<string, unknown>;
  if (typeof id !== 'string' || id.length === 0) return undefined;
  if (typeof uid !== 'string' || uid.length === 0) return undefined;
  if (
    projectUid !== undefined &&
    (typeof projectUid !== 'string' || projectUid.length === 0)
  ) {
    return undefined;
  }
  return projectUid !== undefined ? { id, uid, projectUid } : { id, uid };
}
