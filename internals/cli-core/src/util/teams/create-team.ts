import type { Team } from '@vercel-internals/types';
import type Client from '../client';
import type { FetchOptions } from '../client';
import { trackCreatedId } from '../telemetry/created-id';

export default async function createTeam(
  client: Client,
  { slug }: Pick<Team, 'slug'>,
  opts?: { signal?: AbortSignal; bailOn429?: boolean }
) {
  const fetchOpts: FetchOptions = {
    method: 'POST',
    body: { slug },
    useCurrentTeam: false,
    bailOn429: true,
  };
  if (opts?.signal) {
    fetchOpts.signal = opts.signal;
  }
  const body = await client.fetch<Team>(`/teams`, fetchOpts);
  trackCreatedId(client, 'team', body.id);
  return body;
}
