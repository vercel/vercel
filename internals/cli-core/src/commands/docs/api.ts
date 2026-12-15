import { AGENT_REASON } from '../../util/agent-output-constants';
import {
  VercelContentError,
  fetchMarkdown,
  readJson,
  requestVercelContent,
  responseError,
  unexpectedResponse,
  type VercelContentMessages,
} from '../../util/vercel-content';

const DOCS_SEARCH_URL = 'https://vercel.com/api/docs/search';
const DOCS_HOME_URL = 'https://vercel.com/docs';

/** A docs page as `/api/docs/search` returns it. */
export type DocsPage = {
  title: string;
  url: string;
  path: string;
  description: string | null;
  /** The heading the match is in, when it's below the top of the page. */
  section: { title: string; url: string } | null;
};

const MESSAGES: VercelContentMessages = {
  rateLimited: 'Too many requests to the Vercel docs.',
  unexpected:
    'Failed to load the Vercel docs. vercel.com returned an unexpected response.',
};

const PATH_SEGMENT = /^[a-z0-9][a-z0-9._-]*$/i;
const MAX_PATH_LENGTH = 300;

function isDocsPath(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= MAX_PATH_LENGTH &&
    value.split('/').every(segment => PATH_SEGMENT.test(segment))
  );
}

/** The path without a `#section`, `?query`, `.md` suffix or trailing slash. */
function trimPath(value: string): string {
  return value
    .replace(/[#?].*$/, '')
    .replace(/\/+$/, '')
    .replace(/\.md$/, '');
}

/**
 * Returns the docs page path (`routing/rewrites`, relative to `/docs`) for a
 * path (`routing/rewrites`, `/docs/routing/rewrites`) or a docs URL
 * (`https://vercel.com/docs/routing/rewrites#section`), or `null` for
 * anything else. The docs home (`/docs`, `https://vercel.com/docs`) is `''`,
 * as search returns it.
 */
export function parseDocsSelector(value: string): string | null {
  const trimmed = value.trim();

  if (!/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    if (/^\/?docs$/.test(trimPath(trimmed))) return '';
    const path = trimPath(trimmed.replace(/^\/?(?:docs\/)?/, ''));
    return isDocsPath(path) ? path : null;
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (
    url.protocol !== 'https:' ||
    (url.hostname !== 'vercel.com' && url.hostname !== 'www.vercel.com')
  ) {
    return null;
  }
  if (trimPath(url.pathname) === '/docs') return '';
  const match = /^\/docs\/(.+)$/.exec(url.pathname);
  if (!match) return null;
  const path = trimPath(match[1]);
  return isDocsPath(path) ? path : null;
}

function isDocsPage(value: unknown): value is DocsPage {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  const section = item.section as Record<string, unknown> | null | undefined;
  return (
    typeof item.title === 'string' &&
    typeof item.url === 'string' &&
    typeof item.path === 'string' &&
    (typeof item.description === 'string' || item.description === null) &&
    (section === null ||
      (typeof section === 'object' &&
        typeof section.title === 'string' &&
        typeof section.url === 'string'))
  );
}

/** Docs pages matching `query`, best match first, one result per page. */
export async function searchDocs(
  query: string,
  limit: number
): Promise<DocsPage[]> {
  const url = new URL(DOCS_SEARCH_URL);
  url.searchParams.set('q', query);
  url.searchParams.set('limit', String(limit));

  const response = await requestVercelContent(url, 'application/json');
  if (!response.ok) throw responseError(response, MESSAGES);

  const body = await readJson(response, MESSAGES);
  const items =
    body && typeof body === 'object'
      ? (body as Record<string, unknown>).items
      : undefined;
  if (!Array.isArray(items) || !items.every(isDocsPage)) {
    throw unexpectedResponse(MESSAGES);
  }
  return items;
}

/** A docs page's public URL, or the docs home for `''`. */
export function docsPageUrl(path: string): string {
  return path ? `${DOCS_HOME_URL}/${path}` : DOCS_HOME_URL;
}

/** One docs page as Markdown, from its public `.md` page. */
export function getDocsMarkdown(path: string): Promise<string> {
  return fetchMarkdown(
    new URL(`${docsPageUrl(path)}.md`),
    MESSAGES,
    () =>
      new VercelContentError(
        AGENT_REASON.NOT_FOUND,
        `Couldn't find docs page ${path}.`,
        { data: { path } }
      )
  );
}
