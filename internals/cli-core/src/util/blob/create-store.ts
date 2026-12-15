import type Client from '../client';
import type { FetchOptions } from '../client';

export async function createBlobStore(
  client: Client,
  input: { name: string; region: string; access: 'public' | 'private' },
  accountId?: string,
  requestOptions?: Pick<FetchOptions, 'retry' | 'bailOn429' | 'signal'>
): Promise<{ id: string; region?: string }> {
  const result = await client.fetch<{ store: { id: string; region?: string } }>(
    '/v1/storage/stores/blob',
    {
      ...requestOptions,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      accountId,
    }
  );
  if (!result.store?.id) throw new Error('Blob creation returned no store ID.');
  return { id: result.store.id, region: result.store.region };
}
