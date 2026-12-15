import { API_BASE_URL } from './constants';

/** Matches `/v1/organizations` and every path below it. */
const ORGANIZATIONS_PATH = /^\/v\d+\/organizations(?:\/|$)/;

/** Matches the organization collection, such as `/v1/organizations`. */
const ORGANIZATION_COLLECTION_PATH = /^\/v\d+\/organizations\/?$/;

/** Matches user-scoped endpoints such as `/v2/user`, `/v6/user/tokens`, and `/www/user`. */
const USER_PATH = /^\/(?:v\d+\/|www\/)?user(?:\/|$)/;

/** Matches `/v2/user`, `/v1/user`, `/www/user`, and `/user`. */
const USER_ROOT_PATH = /^\/(?:v\d+\/|www\/)?user\/?$/;

/** Matches `/v3/user/tokens`, `/v5/user/tokens`, `/v6/user/tokens`, and `/user/tokens`. */
const USER_TOKENS_COLLECTION_PATH = /^\/(?:v\d+\/)?user\/tokens\/?$/;

/** Matches `/v6/user/tokens` and newer versions, which reject `teamId` with 400. */
const USER_TOKENS_V6_COLLECTION_PATH = /^\/v(?:[6-9]|\d{2,})\/user\/tokens\/?$/;

/** Matches `/v5/user/tokens/:tokenId` and `/v5/user/tokens/current`. */
const USER_TOKEN_ITEM_PATH = /^\/(?:v\d+\/)?user\/tokens\/[^/]+\/?$/;

/** Matches `/user/*` routes whose API handlers authenticate against a team when one is set. */
const USER_TEAM_SCOPED_PATH =
  /^\/(?:v\d+\/)?user\/(?:permissions|employee-session|authenticate)(?:\/|$)/;

/** Matches the teams collection, such as `GET /v2/teams` and `POST /v1/teams`. */
const TEAMS_COLLECTION_PATH = /^\/(?:v\d+\/)?teams\/?$/;

/** Matches user-only endpoints outside `/user` that reject `teamId` with 400. */
const OTHER_USER_ONLY_PATHS =
  /^\/(?:v\d+\/)?(?:login\/oauth\/userinfo|deployments\/user-access)\/?$/;

export type TeamScopeMode = 'required' | 'optional' | 'rejected';

/**
 * Classifies how `vercel api` handles `teamId` for a request:
 *
 * - `rejected`: the API returns 400 when `teamId` is set (organization paths,
 *   `GET /v6/user/tokens`, `GET /v5/user/tokens/:id`, `DELETE /v3/user/tokens`,
 *   `DELETE /v1/user`, `/login/oauth/userinfo`, `/v1/deployments/user-access`).
 *   Never send `teamId`, even when `--scope` is set.
 * - `optional`: user-level endpoints that work without a team, including those
 *   that filter by team when one is sent (such as `GET /v5/user/tokens`). Drop
 *   the saved/default team and do not require `--scope` in non-interactive
 *   mode, but still send `teamId` when the user passes `--scope` explicitly.
 * - `required`: team-scoped endpoints, including `POST /v3/user/tokens` and
 *   team-scoped `/user/*` routes (`permissions`, `employee-session`,
 *   `authenticate`). Always send the current team or require `--scope`.
 */
export function getTeamScopeMode(url: string, method: string): TeamScopeMode {
  const { pathname, searchParams } = new URL(url, API_BASE_URL);
  const upperMethod = method.toUpperCase();

  if (searchParams.get('orgId')) {
    return 'rejected';
  }

  // If the request creates an organization, send the current team, because
  // the current team becomes the billing team of the new organization.
  const isCreateOrganization =
    upperMethod === 'POST' && ORGANIZATION_COLLECTION_PATH.test(pathname);

  if (ORGANIZATIONS_PATH.test(pathname) && !isCreateOrganization) {
    return 'rejected';
  }

  if (USER_PATH.test(pathname)) {
    if (USER_TEAM_SCOPED_PATH.test(pathname)) {
      return 'required';
    }
    if (USER_TOKENS_COLLECTION_PATH.test(pathname)) {
      if (upperMethod === 'POST') {
        return 'required';
      }
      if (
        upperMethod === 'DELETE' ||
        (upperMethod === 'GET' && USER_TOKENS_V6_COLLECTION_PATH.test(pathname))
      ) {
        return 'rejected';
      }
      return 'optional';
    }
    if (USER_TOKEN_ITEM_PATH.test(pathname) && upperMethod === 'GET') {
      return 'rejected';
    }
    if (USER_ROOT_PATH.test(pathname) && upperMethod === 'DELETE') {
      return 'rejected';
    }
    return 'optional';
  }

  if (
    TEAMS_COLLECTION_PATH.test(pathname) &&
    (upperMethod === 'GET' || upperMethod === 'POST')
  ) {
    return 'optional';
  }

  if (OTHER_USER_ONLY_PATHS.test(pathname)) {
    return 'rejected';
  }

  return 'required';
}

/**
 * Returns whether the API rejects `teamId` for the request.
 */
export function rejectsTeamId(url: string, method: string): boolean {
  return getTeamScopeMode(url, method) === 'rejected';
}

/**
 * Returns whether `vercel api` should pass `useCurrentTeam: true` for a request.
 */
export function shouldUseCurrentTeam(
  url: string,
  method: string,
  hasExplicitScope: boolean
): boolean {
  const mode = getTeamScopeMode(url, method);
  if (mode === 'rejected') {
    return false;
  }
  if (mode === 'optional') {
    return hasExplicitScope;
  }
  return true;
}
