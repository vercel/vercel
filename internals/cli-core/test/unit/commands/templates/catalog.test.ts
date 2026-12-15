import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  getTemplate,
  searchCatalog,
} from '../../../../src/commands/templates/catalog';
import { template } from './fixture';

const fetch = vi.hoisted(() => vi.fn());
vi.mock('../../../../src/util/fetch', () => ({ default: fetch }));
beforeEach(() => {
  fetch.mockReset();
  vi.stubEnv('VERCEL_TEMPLATES_API_URL', undefined);
});
afterEach(() => vi.unstubAllEnvs());

it('fetches the exact template anonymously and strips unexpected response fields', async () => {
  fetch.mockResolvedValue({
    ok: true,
    json: async () => ({ template: { ...template, privateField: 'private' } }),
  });
  const result = await getTemplate('contentful-id');
  expect(fetch).toHaveBeenCalledWith(
    'https://vercel.com/api/templates/v1/templates/contentful-id',
    expect.objectContaining({ redirect: 'error' })
  );
  expect(fetch.mock.calls[0][1]).not.toHaveProperty('headers');
  expect(result).not.toHaveProperty('privateField');
});

it('rejects invalid pagination without making a request', async () => {
  await expect(searchCatalog('next', { '--limit': '0' })).rejects.toMatchObject(
    { reason: 'invalid_arguments' }
  );
  await expect(
    searchCatalog('next', { '--next': '1e1' })
  ).rejects.toMatchObject({ reason: 'invalid_arguments' });
  expect(fetch).not.toHaveBeenCalled();
});

it('returns invalid usage for unsupported filters without exposing provider errors', async () => {
  fetch.mockResolvedValue({
    ok: false,
    status: 400,
    json: async () => ({ error: { message: 'secret' } }),
  });
  await expect(
    searchCatalog('next', { '--framework': 'unknown' })
  ).rejects.toMatchObject({ reason: 'invalid_arguments' });
});

it('maps continuation cursors to catalog pages', async () => {
  fetch.mockResolvedValue({
    ok: true,
    json: async () => ({ templates: [], page: 2, limit: 20, hasMore: true }),
  });
  await expect(searchCatalog('next', { '--next': '2' })).resolves.toMatchObject(
    { page: 2, next: '3' }
  );
  expect(fetch.mock.calls[0][0]).toContain('page=2');
  expect(fetch).toHaveBeenCalledOnce();
});

it('keeps unknown kinds discoverable and marks them ineligible', async () => {
  const future = { ...template, kind: 'future-kind' };
  fetch.mockResolvedValue({
    ok: true,
    json: async () => ({
      templates: [template, future],
      page: 0,
      limit: 20,
      hasMore: false,
    }),
  });
  expect((await searchCatalog('', {})).templates).toMatchObject([
    { kind: 'application', deployment: { eligible: true } },
    {
      kind: 'future-kind',
      deployment: {
        eligible: false,
        reasons: [expect.stringContaining('not supported')],
      },
    },
  ]);
  fetch.mockResolvedValue({
    ok: true,
    json: async () => ({ template: future }),
  });
  expect(await getTemplate('starter')).toMatchObject({
    kind: 'future-kind',
    deployment: { eligible: false },
  });
});
it.each([
  'firewall',
  'routing',
  'sales',
])('marks the %s kind ineligible because templates deploy only creates applications', async kind => {
  const entry = { ...template, kind };
  fetch.mockResolvedValue({
    ok: true,
    json: async () => ({
      templates: [entry],
      page: 0,
      limit: 20,
      hasMore: false,
    }),
  });
  expect((await searchCatalog('', {})).templates[0].deployment).toEqual({
    eligible: false,
    reasons: ['This template kind is not supported by this CLI version.'],
  });
  fetch.mockResolvedValue({
    ok: true,
    json: async () => ({ template: entry }),
  });
  expect((await getTemplate('starter')).deployment).toEqual({
    eligible: false,
    reasons: ['This template kind is not supported by this CLI version.'],
  });
});

it('explains an ineligible template when the catalog gives no reasons', async () => {
  const entry = {
    ...template,
    deployment: { eligible: false, reasons: [] },
  };
  const reasons = ['This template cannot be deployed through the CLI.'];
  fetch.mockResolvedValue({
    ok: true,
    json: async () => ({
      templates: [entry],
      page: 0,
      limit: 20,
      hasMore: false,
    }),
  });
  expect((await searchCatalog('', {})).templates[0].deployment).toEqual({
    eligible: false,
    reasons,
  });
  fetch.mockResolvedValue({
    ok: true,
    json: async () => ({ template: entry }),
  });
  expect((await getTemplate('starter')).deployment).toEqual({
    eligible: false,
    reasons,
  });
  const explained = {
    ...template,
    deployment: { eligible: false, reasons: ['Requires a paid plan.'] },
  };
  fetch.mockResolvedValue({
    ok: true,
    json: async () => ({ template: explained }),
  });
  expect((await getTemplate('starter')).deployment.reasons).toEqual([
    'Requires a paid plan.',
  ]);
});

it('rejects unsupported manifest versions instead of guessing deployment instructions', async () => {
  fetch.mockResolvedValue({
    ok: true,
    json: async () => ({
      template: { ...template, manifest: { ...template.manifest, version: 2 } },
    }),
  });
  await expect(getTemplate('starter')).rejects.toThrow();
});

it('clamps a large result limit and returns a structured warning', async () => {
  fetch.mockResolvedValue({
    ok: true,
    json: async () => ({ templates: [], page: 0, limit: 100, hasMore: false }),
  });
  const result = await searchCatalog('next', { '--limit': '101' });
  expect(new URL(fetch.mock.calls[0][0]).searchParams.get('limit')).toBe('100');
  expect(result.warnings).toEqual([
    {
      reason: 'limit_clamped',
      message: '--limit 101 is above the maximum of 100. Using 100.',
    },
  ]);
});

it('distinguishes an unavailable search endpoint from an unknown exact template', async () => {
  fetch.mockResolvedValue({ ok: false, status: 404 });
  await expect(searchCatalog('next', {})).rejects.toMatchObject({
    reason: 'service_unavailable',
    message: expect.stringContaining('catalog is not available'),
  });
  await expect(getTemplate('missing')).rejects.toMatchObject({
    reason: 'not_found',
    message: 'Template not found.',
  });
});

it.each([
  'https://templates-staging.example.com/api/templates/v1',
  'http://localhost:3000/api/templates/v1/',
])('uses the explicitly configured catalog endpoint anonymously: %s', async base => {
  vi.stubEnv('VERCEL_TEMPLATES_API_URL', base);
  fetch.mockResolvedValue({
    ok: true,
    json: async () => ({ template }),
  });
  await getTemplate('starter');
  expect(fetch.mock.calls[0][0]).toBe(
    `${base.replace(/\/$/, '')}/templates/starter`
  );
  expect(fetch.mock.calls[0][1]).not.toHaveProperty('headers');
});

it.each([
  'file:///tmp/catalog',
  'https://user:secret@example.com/catalog',
  'https://example.com/catalog?token=secret',
  'https://example.com/catalog#secret',
  'not-a-url',
])('rejects an invalid catalog base URL without a request: %s', async base => {
  vi.stubEnv('VERCEL_TEMPLATES_API_URL', base);
  await expect(getTemplate('starter')).rejects.toMatchObject({
    reason: 'invalid_config',
    message: expect.not.stringContaining('secret'),
  });
  expect(fetch).not.toHaveBeenCalled();
});

const resource = {
  key: 'storage',
  optional: false,
  allowExisting: true,
};
const blob = { key: 'storage', access: 'private', optional: false };
const connector = { key: 'chat', type: 'slack', env: 'CHAT_CONNECTOR' };
it.each([
  { resources: [resource], blobs: [blob] },
  { resources: [resource, resource] },
  { blobs: [blob, blob] },
  { connectors: [connector, connector] },
  { projects: [template.manifest.projects[0], template.manifest.projects[0]] },
])('rejects catalog entries with colliding deployment receipt keys: %j', async layout => {
  fetch.mockResolvedValue({
    ok: true,
    json: async () => ({
      template: {
        ...template,
        manifest: { ...template.manifest, ...layout },
      },
    }),
  });
  await expect(getTemplate('starter')).rejects.toThrow(/must be unique/);
});

it('accepts distinct keys across resource types and independent connector keys', async () => {
  const manifest = {
    ...template.manifest,
    resources: [resource],
    blobs: [{ ...blob, key: 'files' }],
    connectors: [{ ...connector, key: 'storage' }],
  };
  fetch.mockResolvedValue({
    ok: true,
    json: async () => ({ template: { ...template, manifest } }),
  });
  expect((await getTemplate('starter')).manifest).toEqual(manifest);
});
