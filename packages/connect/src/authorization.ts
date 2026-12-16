import {
  withRequestScope,
  type ConnectRequestScope,
} from './internal/request-scope.js';
import {
  fetchWithVercelAuth,
  type GetAuthHeaders,
} from './internal/auth-headers.js';
import {
  isDetachedInteractiveAuth,
  validateCallbackUrl,
  validateWebhookUrl,
} from './internal/url-validation.js';
import { normalizeTokenParams } from './internal/normalize-token-params.js';
import { resolveBaseUrl } from './internal/base-url.js';
import {
  createConnectErrorFromResponse,
  deleteCachedTokenError,
  type ConnectTokenParams,
} from './token.js';

export interface ConnectAuthorizationOptions extends ConnectRequestScope {
  vercelToken?: string;
  /**
   * Builds the auth headers for the request to Vercel Connect, and takes the
   * place of `vercelToken`. See {@link ConnectOptions.getAuthHeaders}.
   */
  getAuthHeaders?: GetAuthHeaders;
  callbackUrl?: string;
  webhook?: string;
  deviceCode?: boolean;
  expiresInMs?: number;
  /** OAuth prompt value to pass to the connector's authorization server. */
  prompt?: string;
  /**
   * Region to send the request to, e.g. `sfo1`. Defaults to the
   * `VERCEL_REGION` environment variable; override it to target a
   * different region.
   */
  region?: string;
}

export interface ConnectAuthorizationResponse {
  request: string;
  verifier: string;
  url: string;
  deviceCode?: string;
  expiresAt?: number;
  /**
   * Connector (client) being authorized, matching the `connector`
   * object on the Vercel Connect token response. Present once the
   * Vercel API supports returning it.
   */
  connector?: {
    /** Client id. */
    id: string;
    /** Client uid. */
    uid: string;
    /** Client type, eg. `oauth`, `salesforce`. */
    type: string;
    /** Resolved service id when known, eg. `salesforce`. */
    service?: string;
    /**
     * Curated display name of the resolved service, eg. `Salesforce`,
     * present when the service is known to Vercel Connect. Suited for
     * end-user surfaces like "Sign in with {serviceName}".
     */
    serviceName?: string;
    /** The connector's own (operator-given) name. */
    name: string;
  };
}

export async function startAuthorization(
  connector: string,
  params: ConnectTokenParams,
  options?: ConnectAuthorizationOptions
): Promise<ConnectAuthorizationResponse> {
  if (!connector) {
    throw new Error('connector is required');
  }
  const detachedInteractiveAuth = isDetachedInteractiveAuth();
  if (!detachedInteractiveAuth && options?.callbackUrl !== undefined) {
    validateCallbackUrl(options.callbackUrl);
  }
  if (options?.webhook !== undefined) {
    validateWebhookUrl(options.webhook);
  }

  const baseUrl = resolveBaseUrl(options);
  const endpoint = `${baseUrl}/v1/connect/authorize/${encodeURIComponent(connector)}`;
  const deviceCode =
    options?.deviceCode ?? (detachedInteractiveAuth ? true : undefined);
  const returnUrl =
    !detachedInteractiveAuth && options?.callbackUrl !== undefined
      ? { returnUrl: options.callbackUrl }
      : {};

  const body = {
    ...normalizeTokenParams(params),
    ...returnUrl,
    ...(options?.webhook !== undefined && { webhook: options.webhook }),
    ...(deviceCode !== undefined && {
      deviceCode,
    }),
    ...(options?.expiresInMs !== undefined && {
      expiresInMs: options.expiresInMs,
    }),
    ...(options?.prompt !== undefined && { prompt: options.prompt }),
  };

  const url = withRequestScope(endpoint, options);
  const response = await fetchWithVercelAuth(options, url, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    throw await createConnectErrorFromResponse(
      response,
      'Failed to start authorization'
    );
  }

  const data: ConnectAuthorizationResponse = await response.json();
  // The user can now give consent, so a cached token error for these
  // arguments is out of date.
  deleteCachedTokenError(connector, params, options);
  return data;
}
