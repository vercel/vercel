import type { Org } from '@vercel-internals/types';
import type Client from '../../client';
import { isAPIError } from '../../errors-ts';

/**
 * The alias under the suffix of a deployment's own URL: the team's or
 * project's Preview Deployment Suffix, or `vercel.app` without one. Only the
 * team can create names under its own suffix.
 */
export function aliasUnder(label: string, deploymentUrl: string): string {
  const { hostname } = new URL(deploymentUrl);
  return `${label}.${hostname.slice(hostname.indexOf('.') + 1)}`;
}

/**
 * Point the alias at a proxy deployment. One of the team's other deployments
 * gives it up, which is how it follows each new proxy.
 */
export async function assignAlias(
  client: Client,
  org: Org,
  deploymentId: string,
  alias: string
): Promise<void> {
  try {
    await client.fetch(
      `/v2/deployments/${encodeURIComponent(deploymentId)}/aliases`,
      { method: 'POST', accountId: org.id, body: { alias } }
    );
  } catch (err) {
    // A 409 is either "already assigned to this deployment" or "the domain
    // can't be used", so only a lookup that finds it here makes it the first.
    if (
      isAPIError(err) &&
      err.status === 409 &&
      (await aliasDeployment(client, org, alias)) === deploymentId
    ) {
      return;
    }
    throw err;
  }
}

/**
 * The deployment the alias points at, as the team sees it: null for one that
 * points at none (a redirect), undefined for one the team has no alias by,
 * which includes one another account holds.
 */
export async function aliasDeployment(
  client: Client,
  org: Org,
  alias: string
): Promise<string | null | undefined> {
  return (await lookupAlias(client, org, alias))?.deploymentId;
}

/**
 * The alias as the team sees it, undefined for one it has no alias by: the
 * deployment it points at, as aliasDeployment(), and whether it has a
 * Deployment Protection Exception, which serves it without the project's
 * protection.
 */
export async function lookupAlias(
  client: Client,
  org: Org,
  alias: string
): Promise<{ deploymentId: string | null; isPublic: boolean } | undefined> {
  try {
    const { deploymentId, protectionBypass } = await client.fetch<{
      deploymentId?: string | null;
      protectionBypass?: Record<string, unknown> | null;
    }>(`/v4/aliases/${encodeURIComponent(alias)}`, { accountId: org.id });
    return {
      deploymentId: deploymentId ?? null,
      isPublic: protectionBypass?.['*'] !== undefined,
    };
  } catch (err) {
    if (isAPIError(err) && err.status === 404) return undefined;
    throw err;
  }
}

/** Marks a tunnel proxy among a project's deployments. */
export const PROXY_META = { vcDevTunnel: 'proxy' } as const;

/**
 * Whether assigning the alias would take it from something else: a teammate's
 * tunnel, a branch's preview, any deployment but this developer's own tunnel
 * proxies. Assigning moves an alias, so that URL would then reach this
 * machine's dev server. One pointing at a deleted deployment is free; one
 * pointing at no deployment, a redirect, is not.
 *
 * With `leased`, api-dev-tunnel's lease on the name is this tunnel's, so a
 * teammate's tunnel proxy gives it up too: their lease was released or lapsed.
 * `deploymentId` is where the alias points, as aliasDeployment() says.
 */
export async function aliasHeldElsewhere(
  client: Client,
  org: Org,
  deploymentId: string | null | undefined,
  {
    userId,
    ours,
    leased = false,
  }: { userId: string; ours: ReadonlySet<string>; leased?: boolean }
): Promise<boolean> {
  // One another account holds looks free here too: assignAlias() refuses it.
  if (deploymentId === undefined) return false;
  if (deploymentId === null) return true;
  if (ours.has(deploymentId)) return false;
  let deployment: { creator?: { uid?: string }; meta?: Record<string, string> };
  try {
    deployment = await client.fetch(
      `/v13/deployments/${encodeURIComponent(deploymentId)}`,
      { accountId: org.id }
    );
  } catch (err) {
    if (isAPIError(err) && err.status === 404) return false;
    throw err;
  }
  return !(
    deployment.meta?.vcDevTunnel === PROXY_META.vcDevTunnel &&
    (leased || deployment.creator?.uid === userId)
  );
}
