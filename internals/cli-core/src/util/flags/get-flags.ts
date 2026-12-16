import type { JSONObject } from '@vercel-internals/types';
import type Client from '../client';
import type {
  Flag,
  FlagsListResponse,
  FlagSettings,
  FlagVersion,
  FlagVersionsResponse,
  UpdateFlagSettingsRequest,
} from './types';
import { flagUrl } from './update-flag';
import output from '../../output-manager';
import { isAPIError } from '../errors-ts';

export interface GetFlagsOptions {
  state?: 'active' | 'archived';
  search?: string;
  tags?: string[];
  createdBy?: string;
  maintainerIds?: string[];
  /**
   * Page size. When set (or when `cursor` is provided), a single page is
   * returned and `next` exposes the cursor to resume from. When omitted, all
   * flags are fetched by following pagination cursors.
   */
  limit?: number;
  /**
   * Resume from a `next` cursor returned by a previous call. Unlike the repo's
   * usual timestamp-based `--next`, the v2 endpoint is cursor-based, so we
   * follow `pagination.next` cursors here instead of using `fetchPaginated`.
   */
  cursor?: string;
}

export interface GetFlagsResult {
  flags: Flag[];
  next: string | null;
}

export interface GetFlagVersionsOptions {
  environment?: string;
  limit?: number;
  cursor?: string;
}

export interface GetFlagVersionsResult {
  versions: FlagVersion[];
  next: string | null;
}

// The v2 endpoint caps the page size at 100, so request that much when
// fetching the full list to minimize round-trips.
export const MAX_FLAGS_PAGE_LIMIT = 100;
export const MAX_FLAGS_SEARCH_LENGTH = 256;
export const MAX_FLAG_VERSIONS_PAGE_LIMIT = 100;

export async function getFlags(
  client: Client,
  projectId: string,
  options: GetFlagsOptions = {}
): Promise<GetFlagsResult> {
  const {
    state = 'active',
    search,
    tags,
    createdBy,
    maintainerIds,
    limit,
    cursor,
  } = options;
  output.debug(`Fetching feature flags for project ${projectId}`);

  const basePath = `/v2/projects/${encodeURIComponent(projectId)}/feature-flags/flags`;

  const buildQuery = (pageLimit: number, pageCursor?: string) => {
    const query = new URLSearchParams();
    query.set('state', state);
    query.set('limit', String(pageLimit));
    if (pageCursor) {
      query.set('cursor', pageCursor);
    }
    if (search) {
      query.set('search', search);
    }
    if (createdBy) {
      query.set('createdBy', createdBy);
    }
    for (const tag of tags ?? []) {
      query.append('tags', tag);
    }
    for (const maintainerId of maintainerIds ?? []) {
      query.append('maintainerIds', maintainerId);
    }
    return query.toString();
  };

  // Paging mode: return a single page and surface the cursor to resume from.
  if (limit !== undefined || cursor !== undefined) {
    const pageLimit = Math.min(
      limit ?? MAX_FLAGS_PAGE_LIMIT,
      MAX_FLAGS_PAGE_LIMIT
    );
    const response = await client.fetch<FlagsListResponse>(
      `${basePath}?${buildQuery(pageLimit, cursor)}`
    );
    return { flags: response.data, next: response.pagination?.next ?? null };
  }

  // Otherwise follow `pagination.next` cursors to gather the full list.
  const flags: Flag[] = [];
  let pageCursor: string | undefined;
  do {
    const response = await client.fetch<FlagsListResponse>(
      `${basePath}?${buildQuery(MAX_FLAGS_PAGE_LIMIT, pageCursor)}`
    );
    flags.push(...response.data);
    pageCursor = response.pagination?.next ?? undefined;
  } while (pageCursor);

  return { flags, next: null };
}

export async function getFlag(
  client: Client,
  projectId: string,
  flagIdOrSlug: string
): Promise<Flag> {
  output.debug(
    `Fetching feature flag ${flagIdOrSlug} for project ${projectId}`
  );

  const url = flagUrl(projectId, flagIdOrSlug);
  const response = await client.fetch<Flag>(url);

  return response;
}

export async function getFlagSettings(
  client: Client,
  projectId: string
): Promise<FlagSettings> {
  output.debug(`Fetching feature flag settings for project ${projectId}`);

  const response = await client.fetch<FlagSettings>(flagSettingsUrl(projectId));

  return response;
}

/** Returns `undefined` when Flags is not set up for the project yet. */
export async function getFlagSettingsIfSetUp(
  client: Client,
  projectId: string
): Promise<FlagSettings | undefined> {
  try {
    return await getFlagSettings(client, projectId);
  } catch (err) {
    if (
      isAPIError(err) &&
      err.status === 404 &&
      err.code === 'settings_not_found'
    ) {
      return undefined;
    }
    throw err;
  }
}

export async function updateFlagSettings(
  client: Client,
  projectId: string,
  request: UpdateFlagSettingsRequest
): Promise<FlagSettings> {
  output.debug(`Updating feature flag settings for project ${projectId}`);

  return client.fetch<FlagSettings>(flagSettingsUrl(projectId), {
    method: 'PATCH',
    body: request as unknown as JSONObject,
  });
}

function flagSettingsUrl(projectId: string): string {
  return `/v1/projects/${encodeURIComponent(projectId)}/feature-flags/settings`;
}

export async function getFlagVersions(
  client: Client,
  projectId: string,
  flagIdOrSlug: string,
  options: GetFlagVersionsOptions = {}
): Promise<GetFlagVersionsResult> {
  output.debug(
    `Fetching feature flag versions for ${flagIdOrSlug} in project ${projectId}`
  );

  const query = new URLSearchParams();
  query.set('withMetadata', 'true');
  if (options.environment) {
    query.set('environment', options.environment);
  }
  if (options.limit !== undefined) {
    query.set('limit', String(options.limit));
  }
  if (options.cursor) {
    query.set('cursor', options.cursor);
  }

  const url = `/v1/projects/${encodeURIComponent(projectId)}/feature-flags/flags/${encodeURIComponent(flagIdOrSlug)}/versions?${query.toString()}`;
  const response = await client.fetch<FlagVersionsResponse>(url);
  const next =
    response.pagination?.next ??
    (response.pagination?.hasNext ? response.pagination.cursor : null) ??
    null;

  return {
    versions: response.versions,
    next,
  };
}
