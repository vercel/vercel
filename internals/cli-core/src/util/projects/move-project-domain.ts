import chalk from 'chalk';
import type Client from '../client';
import { isAPIError } from '../errors-ts';
import output from '../../output-manager';
import type { ProjectDomain } from './get-project-domain';

/**
 * Moves a domain from one project to another in one request. The API checks
 * everything before it writes, so a refusal changes nothing, and the domain
 * keeps serving until it serves from the new project. Domains on the old
 * project that redirect to it move with it. Its git branch, custom
 * environment, and redirect status code are cleared, so it serves the new
 * project's production deployment. Returns the API error for a 4xx; throws
 * otherwise.
 */
export async function moveProjectDomain(
  client: Client,
  fromProjectNameOrId: string,
  domain: string,
  toProjectId: string
) {
  output.spinner(`Moving domain ${chalk.bold(domain)}`);
  try {
    return await client.fetch<ProjectDomain>(
      `/v1/projects/${encodeURIComponent(fromProjectNameOrId)}/domains/${encodeURIComponent(domain)}/move`,
      {
        method: 'POST',
        body: { projectId: toProjectId },
        // A retry of a move that already landed is refused, which would say
        // nothing changed. Without one, a lost answer is an unknown outcome.
        retry: { retries: 0 },
      }
    );
  } catch (err: unknown) {
    if (isAPIError(err) && err.status < 500) {
      return err;
    }
    throw err;
  } finally {
    output.stopSpinner();
  }
}
