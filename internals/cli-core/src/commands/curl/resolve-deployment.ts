import type { Deployment } from '@vercel-internals/types';
import type Client from '../../util/client';
import output from '../../output-manager';
import { InvalidToken, isAPIError } from '../../util/errors-ts';
import { detectExplicitScope } from '../../util/get-scope';
import getTeams from '../../util/teams/get-teams';
import { resolveAppFromToken } from '../../util/app';
import { introspectToken } from '../../util/introspect-token';

export function getDeploymentSelectorUrl(selector: string): URL | null {
  try {
    return new URL(
      selector.startsWith('http://') || selector.startsWith('https://')
        ? selector
        : `https://${selector}`
    );
  } catch {
    return null;
  }
}

function getDeploymentLookupHost(selector: string): string {
  if (!selector.includes('.')) return selector;

  return getDeploymentSelectorUrl(selector)?.hostname ?? selector;
}

/** Discover candidate accounts without changing the user's selected team. */
export async function getDeploymentAccounts(client: Client): Promise<string[]> {
  if (detectExplicitScope(client)) {
    return client.config.currentTeam ? [client.config.currentTeam] : [];
  }

  const currentTeam = client.config.currentTeam;
  try {
    const teams = (await getTeams(client)).filter(team => !team.limited);
    return teams
      .map(team => team.id)
      .sort((a, b) => Number(b === currentTeam) - Number(a === currentTeam));
  } catch (err) {
    if (!(err instanceof InvalidToken)) throw err;
    // App tokens cannot list teams. Their introspected team is authoritative.
    const token = await introspectToken(client).catch(() => null);
    if (token && resolveAppFromToken(token)) {
      return token.team ? [token.team.id] : [];
    }
    // Some scoped credentials can read deployments but cannot enumerate teams.
    if (currentTeam) return [currentTeam];
    throw err;
  }
}

/** Resolve explicit targets across the accounts the caller can access. */
export async function resolveDeployment(
  client: Client,
  selector: string,
  accountId?: string
): Promise<Deployment | null> {
  const hostOrId = getDeploymentLookupHost(selector);
  const endpoint = `/v13/deployments/${encodeURIComponent(hostOrId)}`;

  const lookup = async (accountId?: string): Promise<Deployment | null> => {
    try {
      const deployment = await client.fetch<Deployment>(endpoint, {
        useCurrentTeam: false,
        ...(accountId ? { accountId } : {}),
        bailOn429: true,
      });
      if (!deployment) return null;
      return {
        ...deployment,
        ownerId: deployment.ownerId ?? deployment.team?.id,
      };
    } catch (err) {
      if (!isAPIError(err) || (err.status !== 403 && err.status !== 404)) {
        throw err;
      }
      output.debug(`Deployment lookup failed for ${hostOrId}: ${err}`);
      return null;
    }
  };

  // An explicitly supplied scope remains an override, not a search hint.
  if (accountId || detectExplicitScope(client)) {
    return lookup(accountId ?? client.config.currentTeam);
  }

  let deployment = await lookup();
  if (deployment?.projectId && deployment.ownerId) return deployment;

  let accounts: string[];
  try {
    accounts = await getDeploymentAccounts(client);
  } catch (err) {
    if (deployment?.url) return deployment;
    throw err;
  }

  for (const account of accounts) {
    const scoped = await lookup(account);
    if (scoped?.projectId && scoped.ownerId) return scoped;
    // Keep a public response's URL usable even if ownership is unavailable.
    deployment ??= scoped;
  }
  return deployment;
}
