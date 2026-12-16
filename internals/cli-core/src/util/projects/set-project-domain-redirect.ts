import type Client from '../client';
import { isAPIError } from '../errors-ts';
import type { ProjectDomain } from './get-project-domain';

export const REDIRECT_STATUS_CODES = [301, 302, 307, 308] as const;
export type RedirectStatusCode = (typeof REDIRECT_STATUS_CODES)[number];
export const DEFAULT_REDIRECT_STATUS_CODE: RedirectStatusCode = 307;

export function isRedirectStatusCode(code: number): code is RedirectStatusCode {
  return (REDIRECT_STATUS_CODES as readonly number[]).includes(code);
}

/**
 * Sets where a project domain redirects. The API replaces the domain's git
 * branch and custom environment with what the request sends (`null` when
 * left out), so this sends the current ones from `current`: a redirect never
 * moves the domain to another branch or environment. The API takes only a
 * string for `customEnvironmentId` and rejects `null`, so it is sent only when
 * the domain has one; leaving it out clears it, as we want. Setting the same
 * redirect again is a no-op on the API, so this is safe to repeat. Returns
 * the API error for a 4xx (such as a target that isn't on the project);
 * throws otherwise.
 */
export async function setProjectDomainRedirect(
  client: Client,
  projectNameOrId: string,
  current: ProjectDomain,
  redirect: string,
  redirectStatusCode: RedirectStatusCode
) {
  try {
    return await client.fetch<ProjectDomain>(
      `/v9/projects/${encodeURIComponent(projectNameOrId)}/domains/${encodeURIComponent(current.name)}`,
      {
        method: 'PATCH',
        body: {
          redirect,
          redirectStatusCode,
          gitBranch: current.gitBranch ?? null,
          ...(current.customEnvironmentId
            ? { customEnvironmentId: current.customEnvironmentId }
            : {}),
        },
      }
    );
  } catch (err: unknown) {
    if (isAPIError(err) && err.status < 500) {
      return err;
    }
    throw err;
  }
}
