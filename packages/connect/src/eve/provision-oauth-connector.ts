import { withRequestScope } from '../internal/request-scope.js';
import {
  credentialKey,
  explicitAuthHeaders,
  fetchWithVercelAuth,
} from '../internal/auth-headers.js';
import type { ConnectErrorOptions, ConnectOptions } from '../token.js';
import { ConnectError, createConnectErrorFromResponse } from '../token.js';
import type { EveConnectionAuthorizationContext } from './connection-authorization.js';
import { resolveBaseUrl } from '../internal/base-url.js';

const MANAGED_OAUTH_CONNECTOR_PATH = '/v1/connect/connectors/managed/oauth';

const RESERVED_UID_PATTERN = /^(vc\/|[^/]*\.vercel\.com\/)/;
const ALLOWED_RESERVED_UID_PREFIXES = ['mcp.vercel.com/'];
const RESERVED_ID_PREFIXES = ['scl_', 'sca_', 'store_', 'ir_'];
const INVALID_UID_CHARS = /[\s%#]/;

/**
 * Vercel Connect could not resolve the connection's project UID to a
 * connector without user-authorized setup, such as enabling the connector
 * for this environment or choosing between ambiguous connectors. Retrying
 * the request does not help until the setup is done.
 */
export class ConnectorSetupRequiredError extends ConnectError {
  /** Machine-readable cause reported by Vercel Connect. */
  readonly reason?: string;
  /**
   * Connector the setup applies to, when Vercel Connect identifies one,
   * such as a connector that was removed from the project and can be
   * reconnected.
   */
  readonly connectorId?: string;

  constructor(
    message: string,
    options: ConnectErrorOptions & {
      readonly reason?: string;
      readonly connectorId?: string;
    } = {}
  ) {
    super(message, options);
    this.name = 'ConnectorSetupRequiredError';
    this.reason = options.reason;
    this.connectorId = options.connectorId;
  }
}

/** Another request is provisioning the same connector; retry shortly. */
export class ConnectorProvisioningInProgressError extends ConnectError {
  constructor(message: string, options?: ConnectErrorOptions) {
    super(message, options);
    this.name = 'ConnectorProvisioningInProgressError';
  }
}

/**
 * How long a provisioned connector id is preferred over its UID. Vercel
 * Connect resolves UIDs through eventually consistent indexes, so a connector
 * created moments ago may not resolve by UID yet; the opaque id does. Once
 * the indexes have caught up the UID resolves to the same connector, so
 * dropping back to it picks up later changes such as a user remapping the
 * UID to another connector.
 */
const PROVISIONED_CONNECTOR_TTL_MS = 5 * 60 * 1000;
const MAX_PROVISIONED_CONNECTORS = 100;

interface ProvisionedConnector {
  readonly connector: string;
  readonly endpoint: string;
  readonly tokenKey: string;
  readonly id: string;
  readonly expiresAt: number;
}

/** Provisioned connector ids by {@link ProvisionScope.key}. */
const provisionedConnectors = new Map<string, ProvisionedConnector>();

/**
 * In-flight provisioning requests by {@link ProvisionScope.key}. Concurrent
 * callers share one request; entries are dropped as soon as the request
 * settles.
 */
const inFlightProvisioning = new Map<string, Promise<string | undefined>>();

/**
 * Identifies one provisionable connector reference: the authored UID, the
 * connection's server URL, the Vercel API it is provisioned against, and an
 * explicitly configured Vercel credential (see {@link credentialKey}): a
 * Vercel token, or the headers that a header function returns. The ambient
 * deployment OIDC token is not part of the scope: it always belongs to the
 * same project, and leaving it out means that cached token reads need no
 * OIDC token.
 */
export interface ProvisionScope {
  readonly key: string;
  readonly connector: string;
  readonly serverUrl: string;
  readonly endpoint: string;
  readonly tokenKey: string;
  /**
   * Headers from {@link ConnectOptions.getAuthHeaders} built for the
   * provisioning POST so the initial POST reuses them instead of building a
   * second proof or credential.
   */
  readonly authHeaders?: Record<string, string>;
}

/**
 * Returns the provisioning scope for a connector reference, or `undefined`
 * when it cannot be provisioned (opaque ids, reserved UIDs, connections
 * without a URL). Calls a header function, to know its credential.
 */
export async function resolveProvisionScope(
  connector: string,
  connection: EveConnectionAuthorizationContext | undefined,
  connectOptions: ConnectOptions | undefined
): Promise<ProvisionScope | undefined> {
  const serverUrl =
    connection === undefined ? undefined : resolveServerUrl(connection);
  if (serverUrl === undefined || !isProvisionableConnectorUid(connector)) {
    return undefined;
  }
  const endpoint = withRequestScope(
    `${resolveBaseUrl(connectOptions)}${MANAGED_OAUTH_CONNECTOR_PATH}`,
    connectOptions
  );
  const authHeaders = await explicitAuthHeaders(
    connectOptions,
    'POST',
    endpoint
  );
  const tokenKey = credentialKey(connectOptions?.vercelToken, authHeaders);
  const key = JSON.stringify({ connector, serverUrl, endpoint, tokenKey });
  return {
    key,
    connector,
    serverUrl,
    endpoint,
    tokenKey,
    ...(authHeaders !== undefined ? { authHeaders } : {}),
  };
}

/** The explicitly configured Vercel credential, as a part of a cache key. */
async function provisioningCredential(
  connectOptions: ConnectOptions | undefined,
  endpoint: string
): Promise<string> {
  return credentialKey(
    connectOptions?.vercelToken,
    await explicitAuthHeaders(connectOptions, 'POST', endpoint)
  );
}

/**
 * Returns the connector id provisioning recently resolved for `scope`, if
 * any. Synchronous and free of network or OIDC lookups.
 */
export function getProvisionedConnector(
  scope: ProvisionScope
): string | undefined {
  const entry = provisionedConnectors.get(scope.key);
  if (entry === undefined) {
    return undefined;
  }
  if (entry.expiresAt <= Date.now()) {
    provisionedConnectors.delete(scope.key);
    return undefined;
  }
  return entry.id;
}

/**
 * Returns the connector id recently provisioned for `connector` against the
 * same Vercel API and explicitly configured Vercel credential, when exactly
 * one server URL has one. Used to target revocation when the caller did not
 * pass the connection; ambiguous matches return `undefined` so the caller
 * falls back to the UID rather than guessing.
 */
export async function findProvisionedConnector(
  connector: string,
  connectOptions: ConnectOptions | undefined
): Promise<string | undefined> {
  const endpoint = withRequestScope(
    `${resolveBaseUrl(connectOptions)}${MANAGED_OAUTH_CONNECTOR_PATH}`,
    connectOptions
  );
  const tokenKey = await provisioningCredential(connectOptions, endpoint);
  const now = Date.now();
  const ids = new Set<string>();
  for (const entry of provisionedConnectors.values()) {
    if (
      entry.connector === connector &&
      entry.endpoint === endpoint &&
      entry.tokenKey === tokenKey &&
      entry.expiresAt > now
    ) {
      ids.add(entry.id);
    }
  }
  return ids.size === 1 ? ids.values().next().value : undefined;
}

/**
 * Returns every live connector id provisioned for the authored `connector`
 * across scopes, so eviction can drop token cache entries stored under them
 * without knowing the connection.
 */
export function getProvisionedConnectorIds(connector: string): string[] {
  const now = Date.now();
  const ids = new Set<string>();
  for (const entry of provisionedConnectors.values()) {
    if (entry.connector === connector && entry.expiresAt > now) {
      ids.add(entry.id);
    }
  }
  return [...ids];
}

/**
 * Drops `id` for `scope` after Vercel Connect rejected it. Leaves the entry
 * alone when another caller has already replaced it.
 */
export function forgetProvisionedConnector(
  scope: ProvisionScope,
  id: string
): void {
  if (provisionedConnectors.get(scope.key)?.id === id) {
    provisionedConnectors.delete(scope.key);
  }
}

/**
 * Resolves or provisions the managed OAuth connector `scope` refers to and
 * returns its connector id. The authored connector is sent as the
 * project-local UID (`projectUid`), so Vercel Connect resolves it within the
 * deployment's project and environment rather than across the team. Teams
 * without project UIDs fall back to provisioning by team-global UID.
 *
 * The returned id is remembered for {@link getProvisionedConnector}.
 * Returns `undefined` for non-OAuth connectors or when Vercel Connect does
 * not report an id.
 */
export function provisionEveOAuthConnector(
  scope: ProvisionScope,
  connectOptions: ConnectOptions | undefined
): Promise<string | undefined> {
  const existing = inFlightProvisioning.get(scope.key);
  if (existing !== undefined) {
    return existing;
  }
  const promise = (async () => {
    const id = await provisionManagedOAuthConnector(scope, connectOptions);
    if (id !== undefined) {
      rememberProvisionedConnector(scope, id);
    }
    return id;
  })().finally(() => {
    if (inFlightProvisioning.get(scope.key) === promise) {
      inFlightProvisioning.delete(scope.key);
    }
  });
  inFlightProvisioning.set(scope.key, promise);
  return promise;
}

function rememberProvisionedConnector(scope: ProvisionScope, id: string) {
  provisionedConnectors.delete(scope.key);
  provisionedConnectors.set(scope.key, {
    connector: scope.connector,
    endpoint: scope.endpoint,
    tokenKey: scope.tokenKey,
    id,
    expiresAt: Date.now() + PROVISIONED_CONNECTOR_TTL_MS,
  });
  while (provisionedConnectors.size > MAX_PROVISIONED_CONNECTORS) {
    const oldest = provisionedConnectors.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    provisionedConnectors.delete(oldest);
  }
}

function resolveServerUrl(
  connection: EveConnectionAuthorizationContext
): string | undefined {
  const url = connection.url;
  if (typeof url !== 'string') {
    return undefined;
  }
  const trimmed = url.trim();
  return trimmed === '' ? undefined : trimmed;
}

function isProvisionableConnectorUid(connector: string): boolean {
  if (connector === '' || INVALID_UID_CHARS.test(connector)) {
    return false;
  }

  for (let index = 0; index < connector.length; index++) {
    const code = connector.charCodeAt(index);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      return false;
    }
  }

  const normalized = connector.toLowerCase();
  if (RESERVED_ID_PREFIXES.some(prefix => normalized.startsWith(prefix))) {
    return false;
  }
  if (
    RESERVED_UID_PATTERN.test(normalized) &&
    !ALLOWED_RESERVED_UID_PREFIXES.some(prefix => normalized.startsWith(prefix))
  ) {
    return false;
  }
  return true;
}

async function provisionManagedOAuthConnector(
  scope: ProvisionScope,
  connectOptions: ConnectOptions | undefined
): Promise<string | undefined> {
  const response = await postManagedOAuthConnector(
    scope,
    connectOptions,
    {
      serverUrl: scope.serverUrl,
      projectUid: scope.connector,
    },
    scope.authHeaders
  );
  if (response.ok) {
    return connectorIdFromResponse(response);
  }

  const setup = await setupDetailsFromResponse(response.clone());
  const error = await createConnectErrorFromResponse(
    response,
    'Failed to provision connector'
  );
  if (isProjectUidUnsupported(error)) {
    return provisionByTeamUid(scope, connectOptions);
  }
  throw toProvisioningError(error, setup);
}

/**
 * Teams without project-local connector UIDs reject `projectUid` with
 * `404 project_uid_unavailable`; Connect versions that predate OIDC
 * project UIDs reject it with `403`. Explicit user or team API tokens carry
 * no deployment project, so Connect rejects `projectUid` with `400` for
 * them. Provision by team-global UID as before in all of these cases.
 */
function isProjectUidUnsupported(error: ConnectError): boolean {
  return (
    (error.status === 404 && error.code === 'project_uid_unavailable') ||
    (error.status === 400 &&
      error.code === 'bad_request' &&
      /"projectUid" requires "projectId"/.test(error.message)) ||
    (error.status === 403 &&
      error.code === 'forbidden' &&
      /"projectUid" is not allowed/.test(error.message))
  );
}

async function provisionByTeamUid(
  scope: ProvisionScope,
  connectOptions: ConnectOptions | undefined
): Promise<string | undefined> {
  const response = await postManagedOAuthConnector(scope, connectOptions, {
    serverUrl: scope.serverUrl,
    uid: scope.connector,
  });
  if (response.ok) {
    return connectorIdFromResponse(response);
  }
  const error = await createConnectErrorFromResponse(
    response,
    'Failed to provision connector'
  );
  if (error.status === 409 && /not an OAuth connector/i.test(error.message)) {
    return undefined;
  }
  throw error;
}

function postManagedOAuthConnector(
  scope: ProvisionScope,
  connectOptions: ConnectOptions | undefined,
  body: Record<string, string>,
  authHeaders?: Record<string, string>
): Promise<Response> {
  return fetchWithVercelAuth(connectOptions, scope.endpoint, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    authHeaders,
  });
}

async function connectorIdFromResponse(
  response: Response
): Promise<string | undefined> {
  try {
    const body: unknown = await response.json();
    return isRecord(body) && typeof body.id === 'string' && body.id !== ''
      ? body.id
      : undefined;
  } catch {
    return undefined;
  }
}

function toProvisioningError(
  error: ConnectError,
  setup: SetupDetails
): ConnectError {
  const options: ConnectErrorOptions = {
    code: error.code,
    status: error.status,
    statusText: error.statusText,
    vendor: error.vendor,
  };
  if (error.code === 'connector_setup_required') {
    return new ConnectorSetupRequiredError(error.message, {
      ...options,
      ...setup,
    });
  }
  if (error.code === 'connector_provisioning_in_progress') {
    return new ConnectorProvisioningInProgressError(error.message, options);
  }
  return error;
}

interface SetupDetails {
  readonly reason?: string;
  readonly connectorId?: string;
}

async function setupDetailsFromResponse(
  response: Response
): Promise<SetupDetails> {
  try {
    const body: unknown = await response.json();
    if (!isRecord(body) || !isRecord(body.error)) {
      return {};
    }
    const { reason, connectorId } = body.error;
    return {
      ...(typeof reason === 'string' ? { reason } : {}),
      ...(typeof connectorId === 'string' ? { connectorId } : {}),
    };
  } catch {
    return {};
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
