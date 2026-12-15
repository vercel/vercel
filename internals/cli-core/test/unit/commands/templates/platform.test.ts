import { describe, expect, it, vi } from 'vitest';
import type Client from '../../../../src/util/client';
import {
  assertMissing,
  createGithubRepository,
  resolveSource,
} from '../../../../src/commands/templates/platform';

describe('template platform operations', () => {
  it('creates private GitHub repositories through the existing authenticated adapter', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue({ id: 42, full_name: 'acme/site', private: true });
    expect(
      await createGithubRepository(
        { fetch } as unknown as Client,
        'acme/site',
        false
      )
    ).toEqual({ id: '42', repo: 'acme/site' });
    expect(fetch).toHaveBeenCalledWith(
      '/v1/integrations/github-create-repo',
      expect.objectContaining({
        method: 'POST',
        body: { name: 'acme/site', private: true },
      })
    );
  });
  it('does not treat permissions or outages as missing destinations', async () => {
    await expect(
      assertMissing(async () => {
        throw { status: 403 };
      }, 'project')
    ).rejects.toEqual({ status: 403 });
    await expect(
      assertMissing(async () => ({}), 'project')
    ).rejects.toMatchObject({ reason: 'conflict' });
    await expect(
      assertMissing(async () => {
        throw { status: 404 };
      }, 'project')
    ).resolves.toBeUndefined();
  });
  it('pins a branch and subdirectory to an immutable source commit', async () => {
    const sha = 'a'.repeat(40);
    const fetch = vi.fn().mockResolvedValue({
      id: 1,
      url: 'https://github.com/acme/source',
      name: 'source',
      namespace: 'acme',
      defaultBranch: 'main',
      sha,
      private: false,
    });
    const source = await resolveSource({ fetch } as unknown as Client, {
      url: 'https://github.com/acme/source/tree/release/v1/examples/site',
      ref: 'release/v1',
    });
    expect(source.url).toBe(
      `https://github.com/acme/source/tree/${sha}/examples/site`
    );
    expect(source.directory).toBe('examples/site');
  });
});
