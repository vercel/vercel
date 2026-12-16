import type Client from '../../util/client';
import type { FetchOptions } from '../../util/client';
import { remoteText } from '../../util/output/remote-text';
import { isAPIError } from '../../util/errors-ts';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { nextCommand } from './next-steps';
import { PrivateLinkError, reasonForHttpStatus } from './shared';
import type { Target } from './target';

/** The statuses the PrivateLink API documents for an endpoint. */
export type EndpointStatus =
  | 'creating'
  | 'provisioning'
  | 'pending-acceptance'
  | 'available'
  | 'rejected'
  | 'failed'
  | 'deleting';

export interface Endpoint {
  endpointId: string;
  kind?: string;
  name: string;
  teamId: string;
  projectId?: string;
  networkId?: string;
  /** Returned instead of `networkId` by API versions before it was renamed. */
  configurationId?: string;
  vercelRegion: string;
  status: EndpointStatus;
  createdAt: number;
  updatedAt: number;
  awsServiceName?: string;
  privateDnsNames?: string[];
  awsDnsEntries?: string[];
  vpcEndpointId?: string;
  statusMessage?: string;
  [field: string]: unknown;
}

export function endpointPath(target: Target, endpointId?: string): string {
  let path =
    target.scope === 'project'
      ? '/v1/networking/privatelink/endpoints'
      : `/v1/networking/networks/${encodeURIComponent(target.id)}/privatelink/endpoints`;

  if (endpointId !== undefined) {
    path += `/${encodeURIComponent(endpointId)}`;
  }

  if (target.scope === 'project') {
    path += `?${new URLSearchParams({ projectId: target.id })}`;
  }

  return path;
}

export function isInterfaceEndpoint(endpoint: Endpoint): boolean {
  // The current API omits kind for interface endpoints.
  return (endpoint.kind ?? 'interface') === 'interface';
}

export function awaitsAcceptance(endpoint: Endpoint): boolean {
  return (
    isInterfaceEndpoint(endpoint) && endpoint.status === 'pending-acceptance'
  );
}

export function wasRejected(endpoint: Endpoint): boolean {
  return isInterfaceEndpoint(endpoint) && endpoint.status === 'rejected';
}

/**
 * The endpoint as error output identifies it. Errors reach CI logs that people
 * without PrivateLink access can read, so they leave out DNS names and AWS IDs.
 */
export function endpointEvidence(
  endpoint: Pick<Endpoint, 'endpointId'> & Partial<Pick<Endpoint, 'status'>>
): Pick<Endpoint, 'endpointId'> & Partial<Pick<Endpoint, 'status'>> {
  return {
    endpointId: endpoint.endpointId,
    ...(endpoint.status ? { status: endpoint.status } : {}),
  };
}

/**
 * Sends a PrivateLink request with its URL redacted from `--debug` output:
 * the paths and queries name the team, project, network, and endpoint.
 */
export function privateLinkFetch<T>(
  client: Client,
  path: string,
  options: FetchOptions = {}
): Promise<T> {
  return client.fetch<T>(path, { ...options, redactUrl: true });
}

export async function readEndpoint(
  client: Client,
  target: Target,
  endpointId: string,
  signal?: AbortSignal
): Promise<Endpoint> {
  return privateLinkFetch<Endpoint>(
    client,
    endpointPath(target, endpointId),
    signal ? { signal, retry: { retries: 0 }, bailOn429: true } : {}
  );
}

export async function mutate(
  client: Client,
  target: Target,
  method: 'POST' | 'PATCH' | 'DELETE',
  body: Record<string, string | boolean> | undefined,
  endpoint?: Endpoint
): Promise<Endpoint | undefined> {
  try {
    return await privateLinkFetch<Endpoint | undefined>(
      client,
      endpointPath(
        target,
        method === 'POST' ? undefined : endpoint?.endpointId
      ),
      {
        method,
        ...(body ? { body } : {}),
        retry: { retries: 0 },
        signal: AbortSignal.timeout(30_000),
      }
    );
  } catch (error) {
    // The API takes the endpoint lock before changing anything and documents
    // `503 service_unavailable` as "busy, nothing applied, retry".
    const notApplied =
      isAPIError(error) &&
      error.status === 503 &&
      error.code === 'service_unavailable';
    const outcomeIsUnknown =
      !notApplied &&
      (!isAPIError(error) ||
        error.status >= 500 ||
        error.code === 'uncertain_outcome');

    if (outcomeIsUnknown) {
      throw new PrivateLinkError(
        "Couldn't confirm the mutation outcome. Remote work may continue; inspect or list before considering another mutation.",
        {
          reason: AGENT_REASON.UNKNOWN_OUTCOME,
          data: {
            remote: 'unknown',
            ...(endpoint ? { endpoint: endpointEvidence(endpoint) } : {}),
            ...(isAPIError(error)
              ? { httpStatus: error.status, retryAfterMs: error.retryAfterMs }
              : {}),
          },
          next: [
            nextCommand(
              target,
              endpoint ? 'inspect' : 'list',
              endpoint ? [endpoint.endpointId] : []
            ),
          ],
          origin: error,
        }
      );
    }

    if (endpoint && isAPIError(error)) {
      const reason = reasonForHttpStatus(error.status);

      throw new PrivateLinkError('The API rejected the endpoint change.', {
        reason,
        data: {
          endpoint: endpointEvidence(endpoint),
          httpStatus: error.status,
          remoteMessage: remoteText(error.serverMessage),
          retryAfterMs: error.retryAfterMs,
        },
        next: [nextCommand(target, 'inspect', [endpoint.endpointId])],
        origin: error,
      });
    }

    throw error;
  }
}
