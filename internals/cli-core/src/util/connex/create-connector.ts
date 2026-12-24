import type { JSONObject } from '@vercel-internals/types';
import type Client from '../client';
import type { FetchOptions } from '../client';
import type { ConnexClient } from '../../commands/connex/types';
import { generateRequestCode } from './request-code';

export async function createConnector(
  client: Client,
  body: JSONObject,
  requestOptions: Pick<FetchOptions, 'retry' | 'bailOn429' | 'signal'> = {}
): Promise<ConnexClient> {
  return client.fetch<ConnexClient>('/v1/connect/connectors', {
    ...requestOptions,
    method: 'POST',
    body,
  });
}

export type ManagedConnectorResult =
  | { connector: ConnexClient; verifier: string; browserUrl?: never }
  | { browserUrl: string; verifier: string; connector?: never };

/**
 * Start the registry-managed setup used by both Connect and templates.
 * Callers that must record the verifier before any remote effect can pass
 * their own request code.
 */
export async function beginManagedConnector(
  client: Client,
  body: JSONObject,
  requestOptions: Pick<FetchOptions, 'retry' | 'bailOn429' | 'signal'> = {},
  { verifier, requestCode } = generateRequestCode()
): Promise<ManagedConnectorResult> {
  try {
    const connector = await client.fetch<ConnexClient>(
      '/v1/connect/connectors/managed?autoinstall=true',
      {
        ...requestOptions,
        method: 'POST',
        body: { ...body, request_code: requestCode },
      }
    );
    return { connector, verifier };
  } catch (error) {
    const response = error as { status?: number; registerUrl?: string };
    if (response.status === 422 && response.registerUrl)
      return {
        verifier,
        browserUrl: response.registerUrl,
      };
    throw error;
  }
}
