import type Client from '../client';
import type { Resource } from './types';

export async function getResources(client: Client): Promise<Resource[]> {
  const storesResponse = await client.fetch<{ stores: Resource[] }>(
    `/v1/storage/stores`,
    {
      json: true,
    }
  );

  return storesResponse.stores;
}

/**
 * The resource `reference` names: the one with that ID, else the one with that
 * name. The ID wins, so `store_123` never picks a resource named `store_123`.
 */
export function findResource(
  resources: Resource[],
  reference: string
): Resource | undefined {
  return (
    resources.find(resource => resource.id === reference) ??
    resources.find(resource => resource.name === reference)
  );
}
