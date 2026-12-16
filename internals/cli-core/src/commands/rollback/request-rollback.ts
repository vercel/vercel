import chalk from 'chalk';
import type Client from '../../util/client';
import { getCommandName } from '../../util/pkg-name';
import getProjectByDeployment from '../../util/projects/get-project-by-deployment';
import ms from 'ms';
import rollbackStatus, { writeRollbackAccepted } from './status';
import output from '../../output-manager';

/**
 * Requests a rollback and waits for it complete.
 * @param {Client} client - The Vercel client instance
 * @param {string} deployIdOrUrl - The deployment name or id to rollback
 * @param {string} [timeout] - Time to poll for succeeded/failed state
 * @param {boolean} [json] - Write the result as a `--json` document
 * @returns {Promise<number>} Resolves an exit code; 0 on success
 */
export default async function requestRollback({
  client,
  deployId,
  timeout,
  json = false,
}: {
  client: Client;
  deployId: string;
  timeout?: string;
  json?: boolean;
}): Promise<number> {
  const { contextName, deployment, project } = await getProjectByDeployment({
    client,
    deployId,
  });

  // create the rollback
  await client.fetch(`/v9/projects/${project.id}/rollback/${deployment.id}`, {
    body: {}, // required
    method: 'POST',
  });

  if (timeout !== undefined && ms(timeout) === 0) {
    output.log(
      `Successfully requested rollback of ${chalk.bold(project.name)} to ${
        deployment.url
      } (${deployment.id})`
    );
    output.log(`To check rollback status, run ${getCommandName('rollback')}.`);
    if (json) {
      return writeRollbackAccepted(client, deployment, project);
    }
    return 0;
  }

  // check the status
  return await rollbackStatus({
    client,
    contextName,
    deployment,
    project,
    timeout,
    json,
  });
}
