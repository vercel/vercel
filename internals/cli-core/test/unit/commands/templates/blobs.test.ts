import { beforeEach, expect, it, vi } from 'vitest';
import type Client from '../../../../src/util/client';
import {
  prepareBlobs,
  verifyBlob,
} from '../../../../src/commands/templates/blobs';
import { deploymentConfigSchema } from '../../../../src/commands/templates/config';
import { template } from './fixture';

const fetch = vi.fn();
const client = { fetch } as unknown as Client;
const required = { key: 'files', access: 'private' as const, optional: false };
const optional = { ...required, optional: true };
const manifest = (blob: typeof required) => ({
  ...template.manifest,
  blobs: [blob],
});
const config = (blobs: Record<string, unknown> = {}) =>
  deploymentConfigSchema.parse({ blobs });
const store = (fields: Record<string, unknown> = {}) => ({
  store: {
    id: 'store_blob',
    type: 'blob',
    access: 'private',
    billingState: 'active',
    ...fields,
  },
});

beforeEach(() => {
  fetch.mockReset();
  fetch.mockImplementation(async (path: string) => {
    if (path.startsWith('/v1/storage/stores?'))
      return { stores: [], pagination: { cursor: null, hasMore: false } };
    return store({ name: 'production-files' });
  });
});

it('skips a disabled optional Blob store even when it names an existing store', async () => {
  expect(
    await prepareBlobs(
      client,
      manifest(optional),
      config({ files: { enabled: false, existingId: 'store_blob' } }),
      'acme/site',
      {}
    )
  ).toEqual([]);
  expect(fetch).not.toHaveBeenCalled();
});

it('skips an optional Blob store that nothing selects', async () => {
  expect(
    await prepareBlobs(client, manifest(optional), config(), 'acme/site', {})
  ).toEqual([]);
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  { enabled: false },
  { enabled: false, existingId: 'store_blob' },
])('rejects disabling a required Blob store: %j', async input => {
  await expect(
    prepareBlobs(
      client,
      manifest(required),
      config({ files: input }),
      'acme/site',
      {}
    )
  ).rejects.toMatchObject({
    reason: 'required_resource',
    data: { key: 'files' },
  });
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  ['an existingId', { files: { existingId: 'store_blob' } }, {}],
  ['a recorded ID', {}, { files: 'store_blob' }],
])('shows the real name of a store selected by %s', async (_, blobs, recorded) => {
  const [blob] = await prepareBlobs(
    client,
    manifest(required),
    config(blobs),
    'acme/site',
    recorded
  );
  expect(blob).toMatchObject({
    key: 'files',
    name: 'production-files',
    existingId: 'store_blob',
  });
  expect(fetch).toHaveBeenCalledWith('/v1/storage/stores/store_blob');
  expect(fetch).not.toHaveBeenCalledWith(
    expect.stringContaining('/v1/storage/stores?')
  );
});

it('falls back to the derived name when the existing store has none', async () => {
  fetch.mockResolvedValue(store());
  const [blob] = await prepareBlobs(
    client,
    manifest(optional),
    config({ files: { existingId: 'store_blob' } }),
    'acme/site',
    {}
  );
  expect(blob.name).toBe('site-files');
});

it('checks the derived name length only when creating a store', async () => {
  const shortKey = { ...required, key: 'x' };
  const layout = { ...template.manifest, blobs: [shortKey] };
  await expect(
    prepareBlobs(client, layout, config(), 'acme/ab', {})
  ).rejects.toMatchObject({ reason: 'invalid_config' });
  expect(fetch).not.toHaveBeenCalled();
  const [blob] = await prepareBlobs(
    client,
    layout,
    config({ x: { existingId: 'store_blob' } }),
    'acme/ab',
    {}
  );
  expect(blob).toMatchObject({ name: 'production-files' });
});

it('checks name uniqueness among stores it creates, not stores it reuses', async () => {
  const layout = {
    ...template.manifest,
    blobs: [required, { ...required, key: 'media' }],
  };
  await expect(
    prepareBlobs(
      client,
      layout,
      config({
        files: { name: 'shared-store' },
        media: { name: 'shared-store' },
      }),
      'acme/site',
      {}
    )
  ).rejects.toMatchObject({ reason: 'invalid_config' });
  const prepared = await prepareBlobs(
    client,
    layout,
    config({
      files: { name: 'shared-store', existingId: 'store_blob' },
      media: { name: 'shared-store' },
    }),
    'acme/site',
    {}
  );
  expect(prepared.map(blob => blob.name)).toEqual([
    'production-files',
    'shared-store',
  ]);
});

it('returns the verified store name and keeps rejecting mismatched access', async () => {
  await expect(verifyBlob(client, 'store_blob', 'private')).resolves.toEqual({
    name: 'production-files',
  });
  fetch.mockResolvedValue(store());
  await expect(verifyBlob(client, 'store_blob', 'private')).resolves.toEqual({
    name: undefined,
  });
  await expect(
    verifyBlob(client, 'store_blob', 'public')
  ).rejects.toMatchObject({ reason: 'blob_setup_required' });
});
