import type { Api } from '../../../src/api.ts';
import { jsonBody } from '../../../src/requests.ts';
import type { ProxyRequestRecord } from '../../../src/test.ts';

// Setup for the `vercel project` tests. The project factory sets only a
// project's name, framework, build command, root directory and Git link, so
// tests set the other fields through the API.

/** A project as `GET /v9/projects/:idOrName` returns it, in the fields the tests read. */
export interface ApiProject {
  id: string;
  name: string;
  accountId: string;
  createdAt: number;
  updatedAt: number;
  nodeVersion?: string;
  rootDirectory?: string | null;
  framework?: string | null;
  buildCommand?: string | null;
  outputDirectory?: string | null;
  installCommand?: string | null;
  sandbox?: { region?: string; failoverRegions?: string[] } | null;
  link?: {
    type: string;
    org?: string;
    repo?: string;
    productionBranch?: string | null;
  };
}

/** Update a project's fields through the API, as `vercel project update` does. */
export async function patchProject(
  api: Api,
  idOrName: string,
  body: Record<string, unknown>
): Promise<ApiProject> {
  return api<ApiProject>(`/v9/projects/${encodeURIComponent(idOrName)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** One page of `GET /v9/projects`, as the CLI received it. */
export interface ProjectsPage {
  projects: ApiProject[];
  pagination: { count: number; next: number | null };
}

/** The `GET /v9/projects` requests of a run, in order. */
export function projectListRequests(r: {
  requests: readonly ProxyRequestRecord[];
}): ProxyRequestRecord[] {
  return r.requests.filter(
    req => req.method === 'GET' && req.path === '/v9/projects'
  );
}

/** The pages the run's `GET /v9/projects` requests returned, in order. */
export function projectListPages(r: {
  requests: readonly ProxyRequestRecord[];
}): ProjectsPage[] {
  return projectListRequests(r).map(
    req => jsonBody(req.responseBody) as ProjectsPage
  );
}

/** The status of `GET /v9/projects/:idOrName`: 404 once the project is gone. */
export async function projectStatus(
  api: Api,
  idOrName: string
): Promise<number> {
  return (await api.raw(`/v9/projects/${encodeURIComponent(idOrName)}`)).status;
}
