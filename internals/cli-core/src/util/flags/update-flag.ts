import type { JSONObject } from '@vercel-internals/types';
import type Client from '../client';
import type { Flag, UpdateFlagRequest } from './types';
import output from '../../output-manager';
import { isAPIError } from '../errors-ts';

export interface FetchFlagForUpdateResult {
  flag: Flag;
  etag: string;
}

export function flagUrl(projectId: string, flagIdOrSlug: string): string {
  return `/v1/projects/${encodeURIComponent(projectId)}/feature-flags/flags/${encodeURIComponent(flagIdOrSlug)}`;
}

export async function fetchFlagForUpdate(
  client: Client,
  projectId: string,
  flagIdOrSlug: string
): Promise<FetchFlagForUpdateResult> {
  output.debug(
    `Fetching feature flag ${flagIdOrSlug} for project ${projectId} with ETag`
  );

  const response = await client.fetch(flagUrl(projectId, flagIdOrSlug), {
    json: false,
  });
  const etag = response.headers.get('etag');

  if (!etag) {
    throw new Error(
      'Unable to update flag safely because the flag ETag is missing.'
    );
  }

  return {
    flag: (await response.json()) as Flag,
    etag,
  };
}

/** What the command tried to do, for the error copy when an experiment uses the flag. */
export interface FlagUpdateContext {
  flag: Pick<Flag, 'slug' | 'experiment'>;
  /** The verb and its object, such as `archive`. Defaults to `update`. */
  action?: string;
}

export async function updateFlag(
  client: Client,
  projectId: string,
  flagIdOrSlug: string,
  request: UpdateFlagRequest,
  options?: {
    ifMatch?: string;
    context?: FlagUpdateContext;
  }
): Promise<Flag> {
  output.debug(
    `Updating feature flag ${flagIdOrSlug} for project ${projectId}`
  );

  const url = flagUrl(projectId, flagIdOrSlug);
  try {
    return await client.fetch<Flag>(url, {
      method: 'PATCH',
      headers: options?.ifMatch ? { 'If-Match': options.ifMatch } : undefined,
      body: request as unknown as JSONObject,
    });
  } catch (err) {
    const context = options?.context;
    if (context && isAPIError(err) && err.code === 'experiment_owned_flag') {
      // `printError` writes the conflict copy from these fields.
      err.failedAction = `${context.action ?? 'update'} flag ${context.flag.slug}`;
      err.experimentId = context.flag.experiment?.id;
    }
    throw err;
  }
}
