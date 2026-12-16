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

const KB_API_URL = 'https://vercel.com/api/kb';
const KB_GUIDE_URL = 'https://vercel.com/kb/guide/';

/** A Knowledge Base guide as `/api/kb` and `/api/kb/search` return it. */
export type KbGuide = {
  authors: string[];
  content?: string;
  publishedAt: string;
  slug: string;
  summary: string | null;
  title: string;
  url: string;
};

const MESSAGES: VercelContentMessages = {
  rateLimited: 'Too many requests to the Vercel Knowledge Base.',
  unexpected:
    'Failed to load Knowledge Base guides. vercel.com returned an unexpected response.',
};

const GUIDE_SLUG = /^[a-z0-9][a-z0-9.-]*$/i;
const MAX_SLUG_LENGTH = 200;

function isGuideSlug(value: string): boolean {
  return value.length <= MAX_SLUG_LENGTH && GUIDE_SLUG.test(value);
}

/**
 * Returns the guide slug for a slug (`ai-sdk-and-evlog`) or a guide URL
 * (`https://vercel.com/kb/guide/ai-sdk-and-evlog`), or `null` for anything
 * else.
 */
export function parseGuideSelector(value: string): string | null {
  const trimmed = value.trim();
  if (isGuideSlug(trimmed)) return trimmed;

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
  const slug = /^\/kb\/guide\/([^/]+?)(?:\.md)?\/?$/.exec(url.pathname)?.[1];
  return slug && isGuideSlug(slug) ? slug : null;
}

function isKbGuide(value: unknown): value is KbGuide {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return (
    Array.isArray(item.authors) &&
    item.authors.every(author => typeof author === 'string') &&
    (item.content === undefined || typeof item.content === 'string') &&
    typeof item.publishedAt === 'string' &&
    typeof item.slug === 'string' &&
    (typeof item.summary === 'string' || item.summary === null) &&
    typeof item.title === 'string' &&
    typeof item.url === 'string'
  );
}

/** A cursor the CLI can pass back with `--next`, or that it accepts from one. */
const CURSOR = /^[A-Za-z0-9._~-]{1,200}$/;

export function isGuideCursor(value: string): boolean {
  return CURSOR.test(value);
}

/**
 * `next` is the cursor for the following page, `null` on the last page, or
 * `undefined` when the response has no pagination (search, or an older API).
 */
async function fetchGuides(
  url: URL
): Promise<{ guides: KbGuide[]; next: string | null | undefined }> {
  const response = await requestVercelContent(url, 'application/json');
  if (response.status === 400 && url.searchParams.has('cursor')) {
    throw new VercelContentError(
      AGENT_REASON.INVALID_ARGUMENTS,
      "Can't load guides from that --next cursor. Use the cursor from the previous output."
    );
  }
  if (!response.ok) throw responseError(response, MESSAGES);

  const body = await readJson(response, MESSAGES);
  const record =
    body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const { items, pagination } = record;
  if (!Array.isArray(items) || !items.every(isKbGuide)) {
    throw unexpectedResponse(MESSAGES);
  }
  if (!pagination || typeof pagination !== 'object') {
    return { guides: items, next: undefined };
  }
  const { nextCursor } = pagination as Record<string, unknown>;
  return {
    guides: items,
    next:
      typeof nextCursor === 'string' && isGuideCursor(nextCursor)
        ? nextCursor
        : null,
  };
}

/** The newest published guides, newest first, from the start or from `cursor`. */
export function listGuides(
  limit: number,
  cursor?: string
): Promise<{ guides: KbGuide[]; next: string | null | undefined }> {
  const url = new URL(KB_API_URL);
  url.searchParams.set('limit', String(limit));
  if (cursor) url.searchParams.set('cursor', cursor);
  return fetchGuides(url);
}

/** Guides matching `query`, best match first, each with its Markdown. */
export async function searchGuides(
  query: string,
  limit: number
): Promise<KbGuide[]> {
  const url = new URL(`${KB_API_URL}/search`);
  url.searchParams.set('q', query);
  url.searchParams.set('limit', String(limit));
  return (await fetchGuides(url)).guides;
}

/** A guide's public page URL. */
export function guideUrl(slug: string): string {
  return `${KB_GUIDE_URL}${encodeURIComponent(slug)}`;
}

/** One guide as Markdown, from its public `.md` page. */
export function getGuideMarkdown(slug: string): Promise<string> {
  return fetchMarkdown(
    new URL(`${guideUrl(slug)}.md`),
    MESSAGES,
    () =>
      new VercelContentError(
        AGENT_REASON.NOT_FOUND,
        `Couldn't find guide ${slug}.`,
        { data: { slug } }
      )
  );
}
