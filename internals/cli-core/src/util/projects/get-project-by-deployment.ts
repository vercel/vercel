import chalk from 'chalk';
import type Client from '../client';
import type { Deployment, Project } from '@vercel-internals/types';
import getDeployment from '../get-deployment';
import getProjectByNameOrId from './get-project-by-id-or-name';
import { getContextName } from '../get-scope';
import { isValidName } from '../is-valid-name';
import { ProjectNotFound } from '../errors-ts';
import output from '../../output-manager';

export default async function getProjectByDeployment({
  client,
  deployId,
}: {
  client: Client;
  deployId: string;
}): Promise<{
  contextName: string;
  deployment: Deployment;
  project: Project;
}> {
  const contextName = await getContextName(client, {
    allowOwnerLookupFallback: true,
  });
  // Team IDs are immutable, so the ownership check needs no team lookup.
  const teamId = client.config.currentTeam;

  if (!isValidName(deployId)) {
    throw new Error(
      `The provided argument "${deployId}" is not a valid deployment ID or URL`
    );
  }

  let deployment: Deployment;

  try {
    output?.spinner(
      `Fetching deployment "${deployId}" in ${chalk.bold(contextName)}…`
    );

    try {
      deployment = await getDeployment(client, contextName, deployId);
    } catch (err: unknown) {
      throw new Error(String(err));
    }

    // re-render the spinner text
    output?.log(
      `Fetching deployment "${deployId}" in ${chalk.bold(contextName)}…`
    );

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

    if (!deployment.projectId) {
      throw new Error('Deployment is not associated to a project');
    }

    const project = await getProjectByNameOrId(client, deployment.projectId);
    if (project instanceof ProjectNotFound) {
      throw project;
    }

    return {
      contextName,
      deployment,
      project,
    };
  } finally {
    output?.stopSpinner();
  }
}
