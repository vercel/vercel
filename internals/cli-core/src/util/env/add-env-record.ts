import type Client from '../client';
import type {
  ProjectEnvTarget,
  ProjectEnvVariable,
  ProjectEnvType,
} from '@vercel-internals/types';
import { PROJECT_ENV_TARGET } from '@vercel-internals/constants';
import output from '../../output-manager';
import { trackCreatedId } from '../telemetry/created-id';

export default async function addEnvRecord(
  client: Client,
  projectId: string,
  upsert: string,
  type: ProjectEnvType,
  key: string,
  value: string,
  targets: string[],
  gitBranch: string | undefined,
  visibility?: ProjectEnvVariable['visibility']
): Promise<void> {
  const actionWord = upsert ? 'Overriding' : 'Adding';
  output.debug(
    `${actionWord} ${type} Environment Variable ${key} to ${targets.length} targets`
  );
  const target: ProjectEnvTarget[] = [];
  const customEnvironmentIds: string[] = [];
  for (const t of targets) {
    const arr = PROJECT_ENV_TARGET.includes(t as ProjectEnvTarget)
      ? target
      : customEnvironmentIds;
    arr.push(t);
  }
  const body: Omit<ProjectEnvVariable, 'id'> = {
    type,
    key,
    value,
    target,
    customEnvironmentIds:
      customEnvironmentIds.length > 0 ? customEnvironmentIds : undefined,
    gitBranch: gitBranch || undefined,
    ...(visibility !== undefined ? { visibility } : {}),
  };
  const args = upsert ? `?upsert=${upsert}` : '';
  const url = `/v10/projects/${projectId}/env${args}`;
  // One body in, one `created` record out. Only its ID is recorded; the
  // response can also carry the value.
  const result = await client.fetch<{ created?: { id?: string } }>(url, {
    method: 'POST',
    body,
  });
  trackCreatedId(client, 'env-var', result?.created?.id);
}
