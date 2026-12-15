import { Deployment, DeploymentBuild } from '../types';

export const isReady = ({
  readyState,
  state,
}: Deployment | DeploymentBuild): boolean =>
  readyState === 'READY' || state === 'READY';

export const isFailed = ({
  readyState,
  state,
}: Deployment | DeploymentBuild): boolean => {
  if (readyState) {
    return readyState.endsWith('_ERROR') || readyState === 'ERROR';
  }
  if (!state) {
    return false;
  }

  // TS is convinced `state` is `never`, but it's definitely a `string | undefined` entering this function
  return (state as string).endsWith('_ERROR') || state === 'ERROR';
};

/**
 * A `BLOCKED` deployment never builds (for example, the commit author lacks
 * team access). It is final, but it is not a build failure.
 */
export const isBlocked = ({
  readyState,
  state,
}: Deployment | DeploymentBuild): boolean =>
  (readyState as string) === 'BLOCKED' || (state as string) === 'BLOCKED';

export const isDone = (
  buildOrDeployment: Deployment | DeploymentBuild
): boolean =>
  isReady(buildOrDeployment) ||
  isFailed(buildOrDeployment) ||
  isBlocked(buildOrDeployment);

export const isAliasAssigned = (deployment: Deployment): boolean =>
  Boolean(deployment.aliasAssigned);

export const isAliasError = (deployment: Deployment): boolean =>
  Boolean(deployment.aliasError);
