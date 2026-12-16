import { z } from 'zod';
import type Client from '../../util/client';
import type { FetchOptions } from '../../util/client';
import fetch from '../../util/fetch';
import { TemplateError } from './errors';
import type { TemplateManifest } from './catalog-schema';

export const repoSchema = z.object({
  id: z.union([z.string(), z.number()]),
  url: z.string(),
  name: z.string(),
  namespace: z.string(),
  defaultBranch: z.string(),
  sha: z.string().optional(),
  private: z.boolean(),
});
export const projectSchema = z.object({
  id: z.string(),
  name: z.string(),
  accountId: z.string(),
  rootDirectory: z.string().nullish(),
  link: z
    .object({
      type: z.string(),
      repoId: z.union([z.string(), z.number()]).optional(),
    })
    .nullish(),
});
export const deploymentSchema = z.object({
  id: z.string(),
  url: z.string().optional(),
  readyState: z.string().optional(),
  status: z.string().optional(),
  projectId: z.string().optional(),
  target: z.string().nullish(),
  customEnvironmentId: z.string().nullish(),
});

/** Journaled writes must be reconciled after an uncertain response, never retried. */
export function templateMutationOptions(): Pick<
  FetchOptions,
  'retry' | 'bailOn429' | 'signal'
> {
  return {
    retry: { retries: 0 },
    bailOn429: true,
    signal: AbortSignal.timeout(120_000),
  };
}

export async function getRepo(client: Client, repo: string, ref?: string) {
  const [owner, name] = repo.split('/');
  return repoSchema.parse(
    await client.fetch(
      `/v1/integrations/get-repo?${new URLSearchParams({ provider: 'github', owner, name, ...(ref ? { ref } : {}) })}`
    )
  );
}

export async function assertMissing(get: () => Promise<unknown>, kind: string) {
  try {
    await get();
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'status' in error &&
      error.status === 404
    )
      return;
    throw error;
  }
  throw new TemplateError(
    'conflict',
    `The destination ${kind} already exists. Choose a new name.`,
    true
  );
}

export async function resolveSource(
  client: Client,
  source: NonNullable<TemplateManifest['source']>
) {
  const url = new URL(source.url);
  if (
    url.protocol !== 'https:' ||
    url.hostname !== 'github.com' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new TemplateError(
      'invalid_source',
      'A public GitHub source URL is required.'
    );
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (parts.length < 2 || (parts.length > 2 && parts[2] !== 'tree'))
    throw new TemplateError('invalid_source', 'Invalid source repository URL.');
  const repo = `${parts[0]}/${parts[1].replace(/\.git$/, '')}`;
  let ref = source.ref;
  let directory = '';
  if (parts[2] === 'tree') {
    const tail = parts.slice(3);
    if (ref && tail.join('/').startsWith(`${ref}/`))
      directory = tail.join('/').slice(ref.length + 1);
    else if (ref && tail.join('/') === ref) directory = '';
    else {
      ref = undefined;
      // Resolve branch names containing slashes before treating the suffix as a directory.
      for (let length = Math.min(tail.length, 12); length > 0; length--) {
        const candidate = tail.slice(0, length).join('/');
        try {
          const resolved = await getRepo(client, repo, candidate);
          if (resolved.sha) {
            ref = candidate;
            directory = tail.slice(length).join('/');
            break;
          }
        } catch (error) {
          if (
            !(
              typeof error === 'object' &&
              error &&
              'status' in error &&
              error.status === 404
            )
          )
            throw error;
        }
      }
      if (!ref)
        throw new TemplateError(
          'invalid_source',
          'Failed to resolve the template source branch.'
        );
    }
  }
  if (
    directory.split('/').some(part => part === '..' || part === '.') ||
    directory.includes('\\')
  )
    throw new TemplateError('invalid_source', 'Invalid source directory.');
  const details = await getRepo(client, repo, ref);
  if (details.private)
    throw new TemplateError(
      'invalid_source',
      'Template source repositories must be public.'
    );
  const resolved = details.sha
    ? details
    : await getRepo(client, repo, ref ?? details.defaultBranch);
  if (!resolved.sha || !/^[a-f0-9]{40}$/.test(resolved.sha))
    throw new TemplateError(
      'invalid_source',
      'Failed to resolve the template source commit.'
    );
  return {
    repo,
    sha: resolved.sha,
    directory,
    url: `https://github.com/${repo}/tree/${resolved.sha}${directory ? `/${directory}` : ''}`,
  };
}

export async function readSourceFile(
  repo: string,
  sha: string,
  path: string
): Promise<string | null> {
  const url = `https://raw.githubusercontent.com/${repo}/${sha}/${path.split('/').map(encodeURIComponent).join('/')}`;
  const response = await fetch(url, {
    signal: AbortSignal.timeout(30_000),
    redirect: 'error',
  });
  if (response.status === 404) return null;
  if (!response.ok)
    throw new TemplateError(
      'source_unavailable',
      'Failed to read template source configuration.'
    );
  const body = await response.text();
  if (body.length > 1_000_000)
    throw new TemplateError(
      'invalid_source',
      'Source configuration is too large.'
    );
  return body;
}

// The dashboard uses this legacy endpoint; isolate it from command orchestration.
export async function createGithubRepository(
  client: Client,
  repo: string,
  isPublic: boolean
) {
  const result = z
    .object({
      id: z.union([z.string(), z.number()]),
      full_name: z.string(),
      private: z.boolean(),
    })
    .parse(
      await client.fetch('/v1/integrations/github-create-repo', {
        method: 'POST',
        body: { name: repo, private: !isPublic },
        ...templateMutationOptions(),
      })
    );
  if (
    result.full_name.toLowerCase() !== repo.toLowerCase() ||
    result.private === isPublic
  )
    throw new TemplateError(
      'repository_mismatch',
      'The created repository does not match the requested destination.'
    );
  return { id: String(result.id), repo: result.full_name };
}
