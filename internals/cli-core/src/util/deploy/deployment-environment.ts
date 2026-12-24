import type { Deployment } from '@vercel-internals/types';

type DeploymentEnvironmentFields = Pick<Deployment, 'target'> &
  Partial<Pick<Deployment, 'customEnvironment'>>;

/**
 * The environment of a deployment: a custom environment's slug, `production`,
 * or `preview`. The API reports `target: null` for both Preview and custom
 * environments. Only `customEnvironment` tells them apart.
 */
export function getDeploymentEnvironment(
  deployment: DeploymentEnvironmentFields
): string {
  if (deployment.customEnvironment?.slug) {
    return deployment.customEnvironment.slug;
  }
  return deployment.target === 'production' ? 'production' : 'preview';
}

/**
 * The label of the deployment URL row: `Production`, `Preview`, or the custom
 * environment's slug as the user typed it with `--environment`.
 */
export function getDeploymentEnvironmentLabel(
  deployment: DeploymentEnvironmentFields
): string {
  const environment = getDeploymentEnvironment(deployment);
  if (environment === 'production') return 'Production';
  if (environment === 'preview') return 'Preview';
  return environment;
}
