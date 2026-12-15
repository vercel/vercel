import type Client from '../../util/client';
import output from '../../output-manager';
import getProjectByDeployment from '../../util/projects/get-project-by-deployment';
import { trackCreatedId } from '../../util/telemetry/created-id';

interface DeploymentCreateResponsePartial {
  inspectorUrl: string;
  id: string;
}

/**
 * Requests a rolling release document.
 * @param {Client} client - The Vercel client instance
 * @param {string} projectId - The projectId to request the rolling release for
 * @param {string} teamId - The team to request the rolling release for
 * @returns {Promise<number>} Resolves an exit code; 0 on success
 */
export default async function startRollingRelease({
  client,
  dpl,
  projectId,
  teamId,
  yes,
}: {
  client: Client;
  dpl: string;
  projectId: string;
  teamId: string;
  yes: boolean;
}): Promise<number> {
  const { deployment } = await getProjectByDeployment({
    client,
    deployId: dpl,
  });

  let promoteByCreation = false;
  if (deployment.target !== 'production') {
    if (yes) {
      promoteByCreation = true;
    } else if (client.nonInteractive) {
      output.error(
        'This deployment is not a production deployment. In non-interactive mode use --yes to create a new production deployment and start the rolling release.'
      );
      return 1;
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
          name: projectId,
          target: 'production',
          meta: {
            action: 'promote',
          },
        },
        accountId: deployment.ownerId,
        method: 'POST',
      }
    )) as DeploymentCreateResponsePartial;
    trackCreatedId(client, 'deployment', newDeployment.id);

    output.log(
      `Created production deployment ${newDeployment.id}: ${newDeployment.inspectorUrl}`
    );
    return 0;
  }
  // request the rolling release start
  await client.fetch(
    `/v1/projects/${projectId}/rolling-release/start?teamId=${teamId}`,
    {
      body: { canaryDeploymentId: deployment.id }, // required
      json: true,
      method: 'POST',
    }
  );
  output.log(`Requested rolling release start for ${deployment.id}`);
  return 0;
}
