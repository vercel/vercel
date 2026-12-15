import chalk from 'chalk';
import type Client from '../../util/client';
import { getCommandName } from '../../util/pkg-name';
import getProjectByDeployment from '../../util/projects/get-project-by-deployment';
import ms from 'ms';
import type { Deployment } from '@vercel-internals/types';
import promoteStatus, { writePromoteAccepted } from './status';
import output from '../../output-manager';
import {
  buildCommandWithYes,
  writeActionRequired,
} from '../../util/agent-output';
import {
  AGENT_REASON,
  AGENT_STATUS,
  getExitCodeForReason,
} from '../../util/agent-output-constants';
import { deploymentJson } from '../../util/deploy/deployment-json';
import { jsonNextStep, writeJsonResult } from '../../util/json-output';
import { trackCreatedId } from '../../util/telemetry/created-id';

/**
 * Requests a promotion and waits for it complete.
 * @param {Client} client - The Vercel client instance
 * @param {string} deployId - The deployment name or id to promote
 * @param {string} [timeout] - Time to poll for succeeded/failed state
 * @param {boolean} [json] - Write the result as a `--json` document
 * @returns {Promise<number>} Resolves an exit code; 0 on success
 */
export default async function requestPromote({
  client,
  deployId,
  timeout,
  yes,
  json = false,
}: {
  client: Client;
  deployId: string;
  timeout?: string;
  yes: boolean;
  json?: boolean;
}): Promise<number> {
  const { contextName, deployment, project } = await getProjectByDeployment({
    client,
    deployId,
  });

  let promoteByCreation = false;
  if (deployment.target !== 'production') {
    if (yes) {
      promoteByCreation = true;
    } else if (json) {
      // `--json` turns off the prompt, and only `--yes` confirms the build.
      writeActionRequired(client, {
        status: AGENT_STATUS.ACTION_REQUIRED,
        reason: AGENT_REASON.CONFIRMATION_REQUIRED,
        message: `Can't promote ${deployment.id} without --yes in non-interactive mode. It's not a Production deployment, so promoting it builds a new deployment with your Production Environment Variables.`,
        next: [{ command: buildCommandWithYes(client.argv) }],
      });
      return getExitCodeForReason(AGENT_REASON.CONFIRMATION_REQUIRED);
    } else {
      const question =
        'This deployment is not a production deployment and cannot be directly promoted. A new deployment will be built using your production environment. Are you sure you want to continue?';
      promoteByCreation = await client.input.confirm(question, false);
      if (!promoteByCreation) {
        output.error('Canceled');
        return 0;
      }
    }
  }

  if (promoteByCreation) {
    const newDeployment = (await client.fetch(
      `/v13/deployments?teamId=${deployment.ownerId}`,
      {
        body: {
          deploymentId: deployment.id,
          name: project.name,
          target: 'production',
          meta: {
            action: 'promote',
          },
        },
        accountId: deployment.ownerId,
        method: 'POST',
      }
    )) as Deployment;
    trackCreatedId(client, 'deployment', newDeployment.id);

    output.log(
      `Successfully created new deployment of ${chalk.bold(project.name)} at ${newDeployment.inspectorUrl}`
    );
    if (json) {
      return writeJsonResult(client, {
        deployment: deploymentJson(newDeployment),
        outcome: 'accepted',
        next: [
          jsonNextStep(
            client,
            ['inspect', newDeployment.id, '--wait'],
            'Wait for the new Production deployment'
          ),
        ],
      });
    }
    return 0;
  }
  const res = await client.fetch(
    `/v10/projects/${project.id}/promote/${deployment.id}`,
    {
      body: {}, // required
      json: false,
      method: 'POST',
    }
  );
  if (res.status === 202) {
    output.log(
      'Promotion has been queued and will begin when the active rolling release completes successfully.'
    );
    if (json) {
      return writePromoteAccepted(client, deployment, project);
    }
    return 0;
  }

  if (timeout !== undefined && ms(timeout) === 0) {
    output.log(
      `Successfully requested promote of ${chalk.bold(project.name)} to ${
        deployment.url
      } (${deployment.id})`
    );
    output.log(`To check promote status, run ${getCommandName('promote')}.`);
    if (json) {
      return writePromoteAccepted(client, deployment, project);
    }
    return 0;
  }

  // check the status
  return await promoteStatus({
    client,
    contextName,
    deployment,
    project,
    timeout,
    json,
  });
}
