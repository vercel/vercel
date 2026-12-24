import { beforeEach, expect, it, vi } from 'vitest';
import type Client from '../../../../src/util/client';
import { preflightMicrofrontends } from '../../../../src/commands/templates/microfrontends';
import { deploymentConfigSchema } from '../../../../src/commands/templates/config';
import { template } from './fixture';

const mocks = vi.hoisted(() => ({ read: vi.fn(), groups: vi.fn() }));
vi.mock('../../../../src/commands/templates/platform', () => ({
  readSourceFile: mocks.read,
}));
vi.mock('../../../../src/commands/microfrontends/utils', () => ({
  fetchMicrofrontendsGroups: mocks.groups,
  validateRoutingPath: (path: string) =>
    path.startsWith('/') ? true : 'Invalid path',
}));
const manifest = {
  ...template.manifest,
  microfrontends: true,
  projects: [
    { name: 'web', rootDirectory: 'apps/web' },
    { name: 'docs', rootDirectory: 'apps/docs' },
  ],
};
const source = {
  repo: 'acme/source',
  sha: 'a'.repeat(40),
  directory: 'examples/site',
};
beforeEach(() => {
  mocks.read.mockImplementation(async (_repo, _sha, path) =>
    path === 'examples/site/apps/web/microfrontends.json'
      ? JSON.stringify({
          applications: {
            web: {},
            docs: { routing: [{ paths: ['/docs/:path*'] }] },
          },
        })
      : null
  );
  mocks.groups.mockResolvedValue({
    groups: [],
    maxMicrofrontendsGroupsPerTeam: 5,
    maxMicrofrontendsPerGroup: 10,
  });
});
it('derives the default application and routes from source configuration', async () => {
  expect(
    await preflightMicrofrontends(
      {} as Client,
      'team',
      manifest,
      source,
      deploymentConfigSchema.parse({})
    )
  ).toMatchObject({
    defaultProject: 'web',
    routes: { web: '/', docs: '/docs' },
  });
});
it('rejects project overrides that would break source routing', async () => {
  await expect(
    preflightMicrofrontends(
      {} as Client,
      'team',
      manifest,
      source,
      deploymentConfigSchema.parse({ projects: { docs: { name: 'other' } } })
    )
  ).rejects.toMatchObject({ reason: 'invalid_microfrontends' });
});
it('rejects missing source configuration before creating a group', async () => {
  mocks.read.mockResolvedValue(null);
  await expect(
    preflightMicrofrontends(
      {} as Client,
      'team',
      manifest,
      source,
      deploymentConfigSchema.parse({})
    )
  ).rejects.toMatchObject({ reason: 'invalid_microfrontends' });
});
const config = JSON.stringify({
  applications: {
    web: {},
    docs: { routing: [{ paths: ['/docs/:path*'] }] },
  },
});
function preflight() {
  return preflightMicrofrontends(
    {} as Client,
    'team',
    manifest,
    source,
    deploymentConfigSchema.parse({})
  );
}
it('starts every source read before any completes', async () => {
  const pending: Array<{ path: string; resolve: (v: string | null) => void }> =
    [];
  mocks.read.mockImplementation(
    (_repo, _sha, path: string) =>
      new Promise(resolve => pending.push({ path, resolve }))
  );
  const result = preflight();
  await vi.waitFor(() => expect(pending).toHaveLength(4));
  expect(pending.map(read => read.path)).toEqual([
    'examples/site/apps/web/microfrontends.json',
    'examples/site/apps/web/microfrontends.jsonc',
    'examples/site/apps/docs/microfrontends.json',
    'examples/site/apps/docs/microfrontends.jsonc',
  ]);
  for (const read of pending)
    read.resolve(
      read.path === 'examples/site/apps/web/microfrontends.json' ? config : null
    );
  await expect(result).resolves.toMatchObject({ defaultProject: 'web' });
});
it('accepts a microfrontends.jsonc file when microfrontends.json is absent', async () => {
  mocks.read.mockImplementation(async (_repo, _sha, path) =>
    path === 'examples/site/apps/web/microfrontends.jsonc'
      ? `// comment\n${config}`
      : null
  );
  await expect(preflight()).resolves.toMatchObject({
    defaultProject: 'web',
    routes: { web: '/', docs: '/docs' },
  });
});
it('rejects a project root with both microfrontends.json and microfrontends.jsonc', async () => {
  mocks.read.mockImplementation(async (_repo, _sha, path) =>
    path.startsWith('examples/site/apps/web/') ? config : null
  );
  await expect(preflight()).rejects.toMatchObject({
    reason: 'invalid_microfrontends',
    message:
      'Expected exactly one microfrontends configuration in the template project roots.',
  });
});
it('reports failures in read order, not completion order', async () => {
  const unavailable = Object.assign(new Error('unavailable'), {
    reason: 'source_unavailable',
  });
  // The later docs read fails first; the earlier invalid web file still wins.
  mocks.read.mockImplementation(async (_repo, _sha, path) => {
    if (path === 'examples/site/apps/docs/microfrontends.json')
      throw unavailable;
    await new Promise(resolve => setTimeout(resolve, 5));
    return path === 'examples/site/apps/web/microfrontends.json'
      ? '{ invalid'
      : null;
  });
  await expect(preflight()).rejects.toMatchObject({
    reason: 'invalid_microfrontends',
  });
  // A failed earlier read wins over a later invalid file.
  mocks.read.mockImplementation(async (_repo, _sha, path) => {
    if (path === 'examples/site/apps/web/microfrontends.jsonc') {
      await new Promise(resolve => setTimeout(resolve, 5));
      throw unavailable;
    }
    return path === 'examples/site/apps/docs/microfrontends.json'
      ? '{ invalid'
      : null;
  });
  await expect(preflight()).rejects.toBe(unavailable);
});
