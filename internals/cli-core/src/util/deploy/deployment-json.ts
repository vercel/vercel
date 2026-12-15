import type { Deployment } from '@vercel-internals/types';

type DeploymentFields = Pick<Deployment, 'id'> &
  Partial<
    Pick<
      Deployment,
      'url' | 'name' | 'target' | 'readyState' | 'inspectorUrl' | 'projectId'
    >
  >;

/**
 * The `deployment` of a `--json` result (`promote`, `rollback`, `redeploy`).
 * Fields mirror the API, and one the API didn't return is `null`.
 */
export function deploymentJson(deployment: DeploymentFields) {
  return {
    id: deployment.id,
    url: deployment.url ?? null,
    name: deployment.name ?? null,
    projectId: deployment.projectId ?? null,
    target: deployment.target ?? null,
    readyState: deployment.readyState ?? null,
    inspectorUrl: deployment.inspectorUrl ?? null,
  };
}
