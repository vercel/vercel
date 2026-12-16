import path from 'path';
import chalk from 'chalk';
import type Client from '../client';
import type { VercelConfig } from '../dev/types';
import getDeploymentsByAppName from '../deploy/get-deployments-by-appname';
import getDeployment from '../get-deployment';
import output from '../../output-manager';

async function getAppLastDeployment(
  client: Client,
  appName: string,
  creatorId: string | undefined,
  contextName: string
) {
  output.debug(`Looking for deployments matching app ${appName}`);
  const deployments = await getDeploymentsByAppName(client, appName);
  const deploymentItem = deployments
    .sort((a, b) => b.created - a.created)
    .filter(
      dep =>
        dep.state === 'READY' && (!creatorId || dep.creator.uid === creatorId)
    )[0];

  // Try to fetch deployment details
  if (deploymentItem) {
    return await getDeployment(client, contextName, deploymentItem.uid);
  }

  return null;
}

export async function getDeploymentForAlias(
  client: Client,
  localConfigPath: string | undefined,
  creatorId: string | undefined,
  contextName: string,
  localConfig?: VercelConfig
) {
  output.spinner(`Fetching deployment to alias in ${chalk.bold(contextName)}`);

  const appName =
    localConfig?.name ||
    path.basename(path.resolve(process.cwd(), localConfigPath || ''));

  if (!appName) {
    return null;
  }

  try {
    return await getAppLastDeployment(client, appName, creatorId, contextName);
  } finally {
    output.stopSpinner();
  }
}
