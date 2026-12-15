import type Client from '../client';
import type { FetchOptions } from '../client';

export async function attachConnectorProject(
  client: Client,
  connectorId: string,
  projectId: string,
  environments: string[],
  requestOptions: Pick<FetchOptions, 'retry' | 'bailOn429' | 'signal'> = {}
) {
  await client.fetch(
    `/v1/connect/connectors/${encodeURIComponent(connectorId)}/projects/${encodeURIComponent(projectId)}`,
    {
      ...requestOptions,
      method: 'POST',
      body: { environments },
    }
  );
}
