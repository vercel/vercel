import { z } from 'zod';
import type Client from '../../util/client';
import type { TemplateManifest } from './catalog-schema';
import type { DeploymentConfig } from './config';
import { TemplateError } from './errors';

export interface PreparedBlob {
  key: string;
  name: string;
  access: 'public' | 'private';
  region: string;
  existingId?: string;
  envVarPrefix?: string;
  projects: string[];
}

/** Checks an existing Blob store and returns its real name, if the API has one. */
export async function verifyBlob(
  client: Client,
  id: string,
  access: string
): Promise<{ name?: string }> {
  const { store } = z
    .object({
      store: z.object({
        id: z.string(),
        name: z.string().optional(),
        type: z.literal('blob'),
        access: z.enum(['public', 'private']),
        billingState: z.string().optional(),
      }),
    })
    .parse(await client.fetch(`/v1/storage/stores/${encodeURIComponent(id)}`));
  if (
    store.id !== id ||
    store.access !== access ||
    (store.billingState && store.billingState !== 'active')
  )
    throw new TemplateError(
      'blob_setup_required',
      'Select an active Blob store with the access required by this template.',
      true
    );
  return { name: store.name };
}

export async function prepareBlobs(
  client: Client,
  manifest: TemplateManifest,
  config: DeploymentConfig,
  repo: string,
  recordedIds: Record<string, string>
): Promise<PreparedBlob[]> {
  const result: PreparedBlob[] = [];
  const names = new Set<string>();
  for (const requirement of manifest.blobs ?? []) {
    const input = config.blobs[requirement.key] ?? {};
    // An optional store is skipped when disabled, whatever existingId says,
    // and when nothing selects it.
    if (
      requirement.optional &&
      (input.enabled === false || (!input.enabled && !input.existingId))
    )
      continue;
    if (input.enabled === false)
      throw new TemplateError(
        'required_resource',
        'A required Blob store cannot be disabled.',
        true,
        { key: requirement.key }
      );
    const existingId = recordedIds[requirement.key] ?? input.existingId;
    const derivedName =
      input.name ?? `${repo.split('/')[1]}-${requirement.key}`.slice(0, 70);
    const normalizedName = derivedName.trim().toLowerCase();
    if (!existingId) {
      if (normalizedName.length < 5 || names.has(normalizedName))
        throw new TemplateError(
          'invalid_config',
          'Choose unique Blob store names of 5–70 characters.'
        );
      names.add(normalizedName);
    }
    const projects =
      input.projects ?? manifest.projects.map(project => project.name);
    if (
      !projects.length ||
      projects.some(
        name => !manifest.projects.some(project => project.name === name)
      )
    )
      throw new TemplateError(
        'invalid_config',
        'Blob connections must name projects in this template.'
      );
    let name = derivedName;
    if (existingId) {
      const store = await verifyBlob(client, existingId, requirement.access);
      name = store.name || derivedName;
    } else {
      let cursor: string | null = null;
      const visited = new Set<string>();
      do {
        const query = new URLSearchParams({
          storeType: 'blob',
          limit: '100',
          search: derivedName,
        });
        if (cursor) query.set('cursor', cursor);
        const page = z
          .object({
            stores: z.array(z.object({ name: z.string().optional() })),
            pagination: z
              .object({
                cursor: z.string().nullable(),
                hasMore: z.boolean(),
              })
              .optional(),
          })
          .parse(await client.fetch(`/v1/storage/stores?${query}`));
        if (
          page.stores.some(
            store => store.name?.trim().toLowerCase() === normalizedName
          )
        )
          throw new TemplateError(
            'conflict',
            'A Blob store with this name already exists. Select its existingId or choose another name in the config.',
            true,
            { key: requirement.key }
          );
        cursor = page.pagination?.hasMore ? page.pagination.cursor : null;
        if (page.pagination?.hasMore && (!cursor || visited.has(cursor)))
          throw new TemplateError(
            'blob_preflight_failed',
            'Could not finish checking existing Blob store names. Retry before creating resources.'
          );
        if (cursor) visited.add(cursor);
      } while (cursor);
    }
    result.push({
      ...requirement,
      name,
      region: input.region ?? 'iad1',
      existingId,
      projects,
    });
  }
  return result;
}
