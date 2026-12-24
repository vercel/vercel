import { client } from './client';

/**
 * How the API refuses `/v2/user` to a project-only token: 404 `not_found`
 * today, or 403 if the API makes it consistent with how it refuses teams.
 */
export const userRefusals = [
  { status: 404, code: 'not_found', message: 'User not found.' },
  { status: 403, code: 'forbidden', message: 'Not authorized' },
] as const;

export type UserRefusal = (typeof userRefusals)[number];

/**
 * Authenticates as a project-only token (`vcp_…` with `projectScope:
 * 'project-only'`): the API refuses the user with `refusal`, and refuses
 * every team, its team list included, with 403 `team_unauthorized`. Token
 * introspection doesn't know these tokens, which the mock API's custom origin
 * already gives. Returns the paths of the GET requests it sent.
 */
export function useProjectOnlyToken(
  refusal: UserRefusal = userRefusals[0]
): string[] {
  client.authConfig.token = 'vcp_test_token';
  const requests: string[] = [];
  client.scenario.get('*', (req, _res, next) => {
    requests.push(req.path);
    next?.();
  });
  client.scenario.get('/v2/user', (_req, res) => {
    res.status(refusal.status).json({
      error: { code: refusal.code, message: refusal.message },
    });
  });
  for (const path of ['/teams/:id', '/v1/teams', '/v2/teams']) {
    client.scenario.get(path, (_req, res) => {
      res.status(403).json({
        error: { code: 'team_unauthorized', message: 'You are not authorized' },
      });
    });
  }
  return requests;
}
