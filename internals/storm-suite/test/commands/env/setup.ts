import type { Api } from '../../../src/api.ts';
import { requestLines } from '../../../src/requests.ts';

// Shared setup for the env tests. Env vars have no persisting factory, so
// tests seed them through the API.

export interface EnvVar {
  id: string;
  key: string;
  type: string;
  target: string[];
}

/** Create a readable (`encrypted`) env var through the API. */
export async function seedEnv(
  api: Api,
  projectId: string,
  env: { key: string; value: string; target: string[] }
): Promise<void> {
  await api(`/v10/projects/${projectId}/env`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...env, type: 'encrypted' }),
  });
}

/**
 * List the project's env vars. Values come back encrypted even with
 * `?decrypt=true`, so check values with `pulledEnv` instead.
 */
export async function listEnv(api: Api, projectId: string): Promise<EnvVar[]> {
  const body = await api<{ envs: EnvVar[] }>(`/v10/projects/${projectId}/env`);
  return body.envs;
}

/** Plaintext values for one target, from the endpoint `env pull` uses. */
export async function pulledEnv(
  api: Api,
  projectId: string,
  target: string
): Promise<Record<string, string>> {
  const body = await api<{ env: Record<string, string> }>(
    `/v3/env/pull/${projectId}/${target}`
  );
  return body.env;
}

/**
 * The requests of a run that read or change the variables or the custom
 * environments of a project. A command that stops because `--scope` selects
 * a team that does not own the linked project sends none.
 */
export function envRequests(
  requests: Parameters<typeof requestLines>[0]
): string[] {
  return requestLines(requests).filter(
    line => line.includes('/env') || line.includes('/custom-environments')
  );
}
