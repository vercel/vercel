import type { ProjectLinkData } from '@vercel-internals/types';

/**
 * Fields a project link can have besides `ProjectLinkData`'s: GitLab links
 * name the repository with `projectUrl`, and Bitbucket links with `owner` and
 * `slug`.
 */
export type AnyProjectLink = Partial<ProjectLinkData> & {
  type: string;
  projectUrl?: string;
  owner?: string;
  slug?: string;
};

/** The Git repository connected to the project, or null when none is. */
export function formatRepository(link: AnyProjectLink | undefined) {
  if (!link) {
    return null;
  }
  return {
    provider: link.type,
    name: getRepositoryName(link),
    productionBranch: link.productionBranch ?? null,
  };
}

/** The repository's `owner/name` path, or null for an unknown link shape. */
export function getRepositoryName(link: AnyProjectLink): string | null {
  if (link.type === 'gitlab' && link.projectUrl) {
    try {
      return new URL(link.projectUrl).pathname.replace(/^\/|\/$/g, '') || null;
    } catch {
      return null;
    }
  }
  if (link.type === 'bitbucket' && link.owner && link.slug) {
    return `${link.owner}/${link.slug}`;
  }
  if (link.org && link.repo) {
    return `${link.org}/${link.repo}`;
  }
  return link.repo ?? null;
}
