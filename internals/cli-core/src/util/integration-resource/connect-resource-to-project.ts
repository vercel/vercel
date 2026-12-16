import type Client from '../client';
import type { FetchOptions } from '../client';

interface ConnectResourceOptions
  extends Pick<FetchOptions, 'retry' | 'bailOn429' | 'signal'> {
  accountId?: string;
  envVarPrefix?: string;
}

export async function connectResourceToProject(
  client: Client,
  projectId: string,
  storeId: string,
  environments: string[],
  options?: ConnectResourceOptions
) {
  const path = `/v1/storage/stores/${encodeURIComponent(storeId)}/connections`;
  return client.fetch(path, {
    retry: options?.retry,
    bailOn429: options?.bailOn429,
    signal: options?.signal,
    json: true,
    method: 'POST',
    body: {
      envVarEnvironments: environments,
      projectId,
      type: 'integration',
      ...(options?.envVarPrefix !== undefined
        ? { envVarPrefix: options.envVarPrefix }
        : {}),
    },
    accountId: options?.accountId,
  });
}
