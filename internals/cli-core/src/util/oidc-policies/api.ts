import type Client from '../client';
import { trackCreatedId } from '../telemetry/created-id';

const POLICIES_PATH = '/v1/oidc-policies';

/** The page size the API allows, which is also a team's policy limit. */
const PAGE_SIZE = 100;

export interface OidcPolicyApp {
  /** The `--app` value. */
  slug: string;
  name: string;
  /** The client ID the API calls `appId`. */
  appId: string;
}

export const OIDC_POLICY_APPS = [
  {
    slug: 'vercel-cli',
    name: 'Vercel CLI',
    appId: 'cl_HYyOPBNtFMfHhaUn9L4QPfTZz6TP47bp',
  },
  {
    slug: 'turborepo-cli',
    name: 'Turborepo CLI',
    appId: 'cl_kyUx2zVvA4MGptBohkmtYHJly2XltXzD',
  },
  {
    slug: 'vercel-container-registry',
    name: 'Vercel Container Registry',
    appId: 'cl_inrfNy8noLlhRrGbPEm0z47woXNcJVZ0',
  },
] as const satisfies readonly OidcPolicyApp[];

export type OidcPolicyAppSlug = (typeof OIDC_POLICY_APPS)[number]['slug'];

export const OIDC_POLICY_APP_SLUGS: readonly string[] = OIDC_POLICY_APPS.map(
  app => app.slug
);

/** Access levels for Vercel Container Registry, and the permission each grants. */
export const VCR_ACCESS_PERMISSIONS = {
  read: 'read:vcr',
  'read-write': 'read-write:vcr',
} as const;

export type VcrAccess = keyof typeof VCR_ACCESS_PERMISSIONS;

export const VCR_ACCESS_LEVELS: readonly string[] = Object.keys(
  VCR_ACCESS_PERMISSIONS
);

export function findAppBySlug(slug: string): OidcPolicyApp | undefined {
  return OIDC_POLICY_APPS.find(app => app.slug === slug);
}

export function findAppById(appId: string): OidcPolicyApp | undefined {
  return OIDC_POLICY_APPS.find(app => app.appId === appId);
}

export type OidcPolicyClaim = {
  name: string;
  values: Array<{ value: string; wildcards: boolean }>;
};

export interface OidcPolicy {
  policyId: string;
  appId: string;
  clientId: string;
  issuerUrl: string;
  teamId: string;
  name: string | null;
  claims: OidcPolicyClaim[];
  permissions: string[];
  commands: string[] | null;
  resources: { projectIds: string[] } | null;
  createdAt: number;
  updatedAt: number;
}

interface ListOidcPoliciesResponse {
  policies: OidcPolicy[];
  pagination: { nextPageCursor?: string };
}

function policyPath(policyId: string): string {
  return `${POLICIES_PATH}/${encodeURIComponent(policyId)}`;
}

/** Every OIDC policy on the current team, optionally for one app. */
export async function listOidcPolicies(
  client: Client,
  { appId }: { appId?: string } = {}
): Promise<OidcPolicy[]> {
  const policies: OidcPolicy[] = [];
  let cursor: string | undefined;
  do {
    const query = new URLSearchParams({ limit: String(PAGE_SIZE) });
    if (appId) query.set('appId', appId);
    if (cursor) query.set('nextPageCursor', cursor);
    const page = await client.fetch<ListOidcPoliciesResponse>(
      `${POLICIES_PATH}?${query}`
    );
    policies.push(...page.policies);
    cursor = page.pagination?.nextPageCursor;
  } while (cursor);
  return policies;
}

export async function getOidcPolicy(
  client: Client,
  policyId: string
): Promise<OidcPolicy> {
  return client.fetch<OidcPolicy>(policyPath(policyId));
}

export type CreateOidcPolicyBody = {
  appId: string;
  name?: string;
  issuerUrl: string;
  claims: OidcPolicyClaim[];
  permissions?: string[];
  commands?: string[];
  resources?: { projectIds: string[] };
};

/**
 * Creates a policy without retrying: a retry after a lost response would send
 * the create again.
 */
export async function createOidcPolicy(
  client: Client,
  body: CreateOidcPolicyBody
): Promise<OidcPolicy> {
  const policy = await client.fetch<OidcPolicy>(POLICIES_PATH, {
    method: 'POST',
    body,
    retry: { retries: 0 },
  });
  trackCreatedId(client, 'oidc-policy', policy.policyId);
  return policy;
}

export type UpdateOidcPolicyBody = {
  name?: string;
  claims?: OidcPolicyClaim[];
  permissions?: string[];
  commands?: string[];
  resources?: { projectIds: string[] };
};

export async function updateOidcPolicy(
  client: Client,
  policyId: string,
  body: UpdateOidcPolicyBody
): Promise<OidcPolicy> {
  return client.fetch<OidcPolicy>(policyPath(policyId), {
    method: 'PATCH',
    body,
  });
}

export async function deleteOidcPolicy(
  client: Client,
  policyId: string
): Promise<void> {
  await client.fetch(policyPath(policyId), { method: 'DELETE' });
}
