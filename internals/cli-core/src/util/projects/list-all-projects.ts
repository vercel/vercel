import type { Project } from '@vercel-internals/types';
import { fetchAllPages, PaginationError } from '../pagination';

/** The largest page that the projects API and `--limit` accept. */
export const PROJECTS_PAGE_LIMIT = 100;

/** The most pages that one pass over the projects reads. */
export const PROJECTS_MAX_PAGES = 1000;

/**
 * The most projects that a search of the projects API returns: `size: 300`
 * in `services/api-projects/src/endpoints/_get-projects.ts` of `vercel/api`.
 */
export const PROJECTS_SEARCH_LIMIT = 300;

/** One page of `GET /v9/projects`. */
export interface ProjectsPage {
  projects: Project[];
  pagination?: { next: number | null };
}

/**
 * Why a list of every project stopped:
 * - `request`: a request after the first one failed. `failure` is its error.
 * - `same-update-time`: a full page of projects has one `updatedAt`. The API
 *   pages by that time, so it can't list the projects after that page.
 * - `no-update-time`: a project on a full page has no usable `updatedAt`, so
 *   there is no time to read the next page from.
 * - `no-next-page`: the answer to a request for older projects was not older
 *   than the page before.
 * - `page-cap`: the list has more than `PROJECTS_MAX_PAGES` pages.
 */
export type IncompleteProjectListCause =
  | 'request'
  | 'same-update-time'
  | 'no-update-time'
  | 'no-next-page'
  | 'page-cap';

/** A list of every project that stopped after it read `rowsFetched` projects. */
export class IncompleteProjectListError extends Error {
  constructor(
    readonly kind: IncompleteProjectListCause,
    readonly rowsFetched: number,
    readonly failure?: unknown
  ) {
    super('The list of projects is incomplete.');
    this.name = 'IncompleteProjectListError';
  }
}

/** A page that the list can't continue from. */
class PagingError extends Error {
  constructor(
    readonly kind: 'same-update-time' | 'no-update-time' | 'no-next-page'
  ) {
    super(kind);
  }
}

function isUpdateTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * Reads every page of the projects API and returns each project one time,
 * newest update first. `fetchPage` requests one page that ends before
 * `until`. A failure of the first request is thrown as it is. A later failure
 * throws `IncompleteProjectListError`, so the caller never gets a partial
 * list.
 */
export async function listAllProjects(
  fetchPage: (until: number | undefined) => Promise<ProjectsPage>
): Promise<Project[]> {
  const seen = new Set<string>();
  let requests = 0;
  let pagesInPass = 0;
  // The newest `updatedAt` of the first page: the start time of the list.
  let startTime = Number.NEGATIVE_INFINITY;

  // One pass from the newest project to the last page, or to the first page
  // for which `isLastPage` is true. Returns the projects not read before.
  const readPages = (isLastPage?: (oldest: number) => boolean) => {
    pagesInPass = 0;
    return fetchAllPages<Project>(
      async cursor => {
        const until = cursor ? Number(cursor) : undefined;
        const page = await fetchPage(until);
        requests++;
        pagesInPass++;
        const items = page.projects.filter(project => {
          if (seen.has(project.id)) {
            return false;
          }
          seen.add(project.id);
          return true;
        });
        if (!page.pagination?.next) {
          return { items, next: null };
        }
        // `until` is exclusive, so the API's cursor skips the projects that
        // share the last `updatedAt` of a page. Read from that time again and
        // drop the projects already read. A search page is not in `updatedAt`
        // order, so the time comes from the oldest project on the page.
        const times = page.projects.map(project => project.updatedAt);
        if (!times.every(isUpdateTime)) {
          throw new PagingError('no-update-time');
        }
        const oldest = Math.min(...times);
        const newest = Math.max(...times);
        if (requests === 1) {
          startTime = newest;
        }
        if (isLastPage?.(oldest)) {
          return { items, next: null };
        }
        // Each page must end before the page before it. A page that does not
        // can't give a new time to read from.
        if (until !== undefined && oldest + 1 >= until) {
          throw new PagingError(
            newest === oldest ? 'same-update-time' : 'no-next-page'
          );
        }
        return { items, next: String(oldest + 1) };
      },
      { maxPages: PROJECTS_MAX_PAGES }
    );
  };

  try {
    const projects = await readPages();
    if (requests === 1) {
      return projects;
    }
    // An update moves a project to the start of the list. A project that
    // changed after the first request can be in no page of that pass, so read
    // from the start again, down to the start time of the list.
    const changed = await readPages(oldest => oldest <= startTime);
    return [...changed, ...projects];
  } catch (error) {
    if (error instanceof PagingError) {
      throw new IncompleteProjectListError(error.kind, seen.size);
    }
    if (error instanceof PaginationError) {
      // The times of the pages go down, so no cursor repeats: the helper
      // stopped at its page cap.
      throw new IncompleteProjectListError(
        pagesInPass >= PROJECTS_MAX_PAGES ? 'page-cap' : 'no-next-page',
        seen.size
      );
    }
    if (seen.size === 0) {
      throw error;
    }
    throw new IncompleteProjectListError('request', seen.size, error);
  }
}
