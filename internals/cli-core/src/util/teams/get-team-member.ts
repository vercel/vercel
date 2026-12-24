import type Client from '../client';
import { PaginationError } from '../pagination';

export interface TeamMember {
  uid: string;
  email?: string;
  username?: string;
  name?: string;
  role?: string;
}

interface TeamMembersResponse {
  members: TeamMember[];
  pagination?: { next?: number | null };
}

const UIDS_PER_REQUEST = 20;
/** Pages of 100 search results to read before giving up on an exact match. */
const MAX_SEARCH_PAGES = 100;

export function teamMemberLabel(member: TeamMember): string {
  return member.username || member.email || member.uid;
}

function fetchMembersPage(
  client: Client,
  teamId: string,
  opts: { search?: string; userIds?: string[]; until?: number }
): Promise<TeamMembersResponse> {
  const query = new URLSearchParams({ limit: '100' });
  if (opts.search) {
    query.set('search', opts.search);
  }
  for (const id of opts.userIds ?? []) {
    query.append('filterByUserIds', id);
  }
  if (opts.until) {
    query.set('until', String(opts.until));
  }
  return client.fetch<TeamMembersResponse>(
    `/v2/teams/${encodeURIComponent(teamId)}/members?${query}`
  );
}

function fetchMembers(
  client: Client,
  teamId: string,
  opts: { search?: string; userIds?: string[] }
): Promise<TeamMember[]> {
  return fetchMembersPage(client, teamId, opts).then(res => res.members ?? []);
}

/**
 * Resolve a member by email, username, or uid without crawling the roster.
 * The search matches loosely, so the exact match can be past its first page:
 * this reads the search's pages until one has it or they run out.
 */
export async function getTeamMemberByIdentifier(
  client: Client,
  teamId: string,
  identifier: string
): Promise<TeamMember | null> {
  const needle = identifier.toLowerCase();
  const seen = new Set<number>();
  let until: number | undefined;
  for (let pages = 0; ; pages++) {
    if (pages === MAX_SEARCH_PAGES) {
      throw new PaginationError(
        `Stopped after ${MAX_SEARCH_PAGES} pages of team members. The search is incomplete.`
      );
    }
    const page = await fetchMembersPage(client, teamId, {
      search: identifier,
      until,
    });
    const match = (page.members ?? []).find(
      member =>
        member.uid === identifier ||
        member.email?.toLowerCase() === needle ||
        member.username?.toLowerCase() === needle
    );
    if (match) {
      return match;
    }
    const next = page.pagination?.next;
    if (!next) {
      break;
    }
    if (seen.has(next)) {
      throw new PaginationError(
        'The team members search returned a cursor it already returned. The search is incomplete.'
      );
    }
    seen.add(next);
    until = next;
  }
  const byId = await fetchMembers(client, teamId, { userIds: [identifier] });
  return byId.find(member => member.uid === identifier) ?? null;
}

export async function getTeamMembersByIds(
  client: Client,
  teamId: string,
  uids: string[]
): Promise<Map<string, TeamMember>> {
  const chunks: string[][] = [];
  for (let i = 0; i < uids.length; i += UIDS_PER_REQUEST) {
    chunks.push(uids.slice(i, i + UIDS_PER_REQUEST));
  }
  const pages = await Promise.all(
    chunks.map(userIds => fetchMembers(client, teamId, { userIds }))
  );
  return new Map(pages.flat().map(member => [member.uid, member]));
}
