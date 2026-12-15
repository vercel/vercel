import type { Project } from '@vercel-internals/types';

/**
 * Project tiers, lowest first. A project is on at most one tier, and an absent
 * `tier` means the project is on no tier at all. A project on a tier has every
 * capability of the tiers below it.
 */
export type ProjectTier = NonNullable<Project['tier']>;

const PROJECT_TIER_RANK: Record<ProjectTier, number> = {
  priority: 1,
  critical: 2,
};

/**
 * Whether a project is on the given tier or a higher one. A `tier` value this
 * build does not know answers false. Same meaning as `hasProjectTier` in the
 * API, so the CLI and the API agree on what a tier unlocks.
 */
export function hasProjectTier(
  project: Pick<Project, 'tier'> | undefined,
  tier: ProjectTier
): boolean {
  const rank =
    project?.tier === undefined ? undefined : PROJECT_TIER_RANK[project.tier];
  return rank !== undefined && rank >= PROJECT_TIER_RANK[tier];
}
