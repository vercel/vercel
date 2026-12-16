import type { Project } from '@vercel-internals/types';
import { hasProjectTier, type ProjectTier } from '../projects/project-tier';

/**
 * The firewall config a command operates on: a project's config, or the
 * team-level config that applies to every project in the team (`--team-level`).
 */
export type FirewallScope =
  | {
      type: 'project';
      projectId: string;
      teamId?: string;
      /** Team slug, when the project belongs to a team. Pins `--scope` on the Priority upsell. */
      teamSlug?: string;
      displayName: string;
      /** The project's tier. Absent when the project is on no tier. */
      tier?: ProjectTier;
    }
  | { type: 'team'; teamId: string; displayName: string };

export function projectScope(
  project: Pick<Project, 'id' | 'name' | 'tier'>,
  teamId: string | undefined,
  teamSlug?: string
): FirewallScope {
  return {
    type: 'project',
    projectId: project.id,
    teamId,
    ...(teamSlug ? { teamSlug } : {}),
    displayName: project.name,
    ...(project.tier ? { tier: project.tier } : {}),
  };
}

/**
 * Whether rules in this scope can use features that need a Priority project.
 * A team-level rule has no project. The API accepts those and each project
 * skips the rule at request time unless it is Priority, so they count as able.
 */
export function isPriorityScope(scope: FirewallScope): boolean {
  return scope.type === 'team' || hasProjectTier(scope, 'priority');
}

/**
 * Builds the firewall config endpoint URL for the scope. `path` is appended to
 * the config base, e.g. `/draft` or `/draft/activate`.
 */
export function firewallConfigUrl(scope: FirewallScope, path = ''): string {
  const query = new URLSearchParams();
  if (scope.type === 'project') {
    query.set('projectId', scope.projectId);
    if (scope.teamId) query.set('teamId', scope.teamId);
    return `/v1/security/firewall/config${path}?${query.toString()}`;
  }
  query.set('teamId', scope.teamId);
  return `/v1/security/firewall/team-config${path}?${query.toString()}`;
}
