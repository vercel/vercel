import type Client from '../client';
import type { FirewallScope } from './scope';
import type { ManagedRuleAction } from './types';

export interface ManagedRuleGroupOption {
  active?: boolean;
  defaultAction?: ManagedRuleAction;
  name?: string;
  description?: string;
}

export interface ManagedRulesetOption {
  active?: boolean;
  name?: string;
  description?: string;
  actions?: ManagedRuleAction[];
  defaultAction?: ManagedRuleAction;
  ruleGroups?: Record<string, ManagedRuleGroupOption>;
}

/**
 * Keyed by the API's response name (`bot_protection`, `ai_bots`, `owasp`,
 * `traffic_sources`, `vercel_ruleset`). A ruleset behind a team flag is
 * absent for teams without it.
 */
export type ManagedRulesetCatalog = Record<
  string,
  ManagedRulesetOption | undefined
>;

/**
 * The managed rulesets available to the project. The API lists the AI Bots
 * categories only for teams that have them enabled.
 */
export default async function getManagedRulesets(
  client: Client,
  scope: FirewallScope
): Promise<ManagedRulesetCatalog> {
  const query = new URLSearchParams({ aiBotsCategories: 'true' });
  if (scope.type === 'project') query.set('projectId', scope.projectId);
  if (scope.teamId) query.set('teamId', scope.teamId);
  return client.fetch(`/v1/security/firewall/managed-rules?${query}`);
}
