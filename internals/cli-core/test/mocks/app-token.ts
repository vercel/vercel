import type { TokenIntrospectionResponse } from '../../src/util/introspect-token';
import { client } from './client';

/**
 * Authenticates as an app token bound to `teamId`: `/v2/user` is refused,
 * and introspection reports the app and its team. The team has no slug unless
 * `slug` is given, as for a token without `read:team` before introspection
 * reported the slug of every active token's team.
 */
export function useAppToken(
  teamId: string,
  { slug }: { slug?: string } = {}
): TokenIntrospectionResponse {
  client.scenario.get('/v2/user', (_req, res) => {
    res
      .status(403)
      .json({ error: { code: 'forbidden', message: 'forbidden' } });
  });
  return {
    active: true,
    client_id: 'cl_app',
    client_name: 'App',
    team: slug ? { id: teamId, slug } : { id: teamId },
  };
}
