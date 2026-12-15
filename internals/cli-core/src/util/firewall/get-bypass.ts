import type Client from '../client';
import type { BypassListResponse } from './types';

interface GetBypassOptions {
  teamId?: string;
  /** Only the rules for this address. */
  sourceIp?: string;
  /** Only the rules for this domain. */
  domain?: string;
  /** Only the rules for all of the project's domains. */
  projectScope?: boolean;
}

export default async function getBypass(
  client: Client,
  projectId: string,
  options: GetBypassOptions = {}
): Promise<BypassListResponse> {
  const { teamId, sourceIp, domain, projectScope } = options;

  const query = new URLSearchParams();
  query.set('projectId', projectId);
  if (teamId) query.set('teamId', teamId);
  if (sourceIp) query.set('sourceIp', sourceIp);
  if (domain) query.set('domain', domain);
  if (projectScope) query.set('projectScope', 'true');

  const url = `/v1/security/firewall/bypass?${query.toString()}`;
  return client.fetch<BypassListResponse>(url);
}
