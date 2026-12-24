import chalk from 'chalk';
import getDeployment from '../get-deployment';
import { isValidName } from '../is-valid-name';
import type Client from '../client';
import type { Deployment } from '@vercel-internals/types';
import output from '../../output-manager';

/**
 * Renders feedback while retrieving a deployment, then validates the
 * deployment belongs to the current team.
 *
 * @param client - The CLI client instance.
 * @param contextName - The context/team name.
 * @param deployIdOrUrl - The deployment id or URL.
 * @returns The deployment info.
 */
export async function getDeploymentByIdOrURL({
  client,
  contextName,
  deployIdOrUrl,
}: {
  client: Client;
  contextName: string;
  deployIdOrUrl: string;
}): Promise<Deployment> {
  const { config } = client;

  if (!isValidName(deployIdOrUrl)) {
    throw new Error(
      `The provided argument "${deployIdOrUrl}" is not a valid deployment ID or URL`
    );
  }

  let deployment: Deployment;

  try {
    output.spinner(
      `Fetching deployment "${deployIdOrUrl}" in ${chalk.bold(contextName)}…`
    );

    try {
      deployment = await getDeployment(client, contextName, deployIdOrUrl);
    } catch (err: unknown) {
      throw new Error(err instanceof Error ? err.message : String(err));
    }

    // re-render the spinner text because it goes so fast
    output.log(
      `Fetching deployment "${deployIdOrUrl}" in ${chalk.bold(contextName)}…`
    );
  } finally {
    output.stopSpinner();
  }

  const teamId = config.currentTeam;
  if (deployment.team?.id) {
    if (!teamId || deployment.team.id !== teamId) {
      const err: NodeJS.ErrnoException = new Error(
        teamId
          ? `Deployment doesn't belong to current team ${chalk.bold(
              contextName
            )}`
          : `Deployment belongs to a different team`
      );
      err.code = 'ERR_INVALID_TEAM';
      throw err;
    }
  } else if (teamId) {
    const err: NodeJS.ErrnoException = new Error(
      `Deployment doesn't belong to current team ${chalk.bold(contextName)}`
    );
    err.code = 'ERR_INVALID_TEAM';
    throw err;
  }

  return deployment;
}
