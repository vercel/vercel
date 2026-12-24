import type Client from '../client';
import type { FlagCleanup, FlagCleanupRun } from './types';

function flagCleanupPath(projectId: string, flagId: string): string {
  return `/v1/projects/${encodeURIComponent(projectId)}/feature-flags/flags/${encodeURIComponent(flagId)}/cleanup`;
}

/**
 * Checks whether a flag is ready to be removed from code, with recommended
 * next steps and the flag's latest Vercel Agent cleanup run. The endpoint
 * responds 404 while flag cleanup isn't enabled for the team.
 */
export async function getFlagCleanup(
  client: Client,
  projectId: string,
  flagId: string
): Promise<FlagCleanup> {
  return client.fetch<FlagCleanup>(flagCleanupPath(projectId, flagId));
}

/** The flag's latest Vercel Agent cleanup run, without the checklist. */
export async function getFlagCleanupRun(
  client: Client,
  projectId: string,
  flagId: string
): Promise<FlagCleanupRun | null> {
  const { run } = await client.fetch<{ run: FlagCleanupRun | null }>(
    `${flagCleanupPath(projectId, flagId)}/run`
  );
  return run;
}

/**
 * Starts the Vercel Agent cleanup automation for a flag. The automation
 * removes the flag from the project's connected repository and opens a draft
 * pull request. Without `force`, the API returns the latest run instead of
 * starting one when that run is running or completed. Starting a run isn't
 * idempotent, so the request is never retried.
 */
export async function startFlagCleanup(
  client: Client,
  projectId: string,
  flagId: string,
  { force = false }: { force?: boolean } = {}
): Promise<FlagCleanupRun> {
  const { run } = await client.fetch<{ run: FlagCleanupRun }>(
    `${flagCleanupPath(projectId, flagId)}${force ? '?force=true' : ''}`,
    { method: 'POST', body: {}, retry: { retries: 0 } }
  );
  return run;
}
