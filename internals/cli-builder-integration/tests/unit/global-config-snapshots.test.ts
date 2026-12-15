import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareGlobalConfigSnapshots } from '../../src/global-config-snapshots';

const isWindows = process.platform === 'win32';

const config = {
  digest: 'digest_1',
  updatedAt: 1_700_000_000_000,
  items: { greeting: 'hello', nested: { enabled: true } },
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

function okFetch() {
  return vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(async () => jsonResponse(config));
}

describe('prepareGlobalConfigSnapshots', () => {
  let root: string;
  let snapshotsDir: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'global-config-snapshots-'));
    snapshotsDir = join(root, 'snapshots', 'global-config');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function readSnapshot(id: string): Promise<unknown> {
    return JSON.parse(await readFile(join(snapshotsDir, `${id}.json`), 'utf8'));
  }

  it('reads every connected Global Config with its own token', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(jsonResponse(config))
      .mockResolvedValueOnce(jsonResponse({ ...config, purpose: 'flags' }));

    const results = await prepareGlobalConfigSnapshots({
      env: {
        EDGE_CONFIG: 'https://edge-config.vercel.com/ecfg_a?token=tok_a',
        DUPLICATE: 'https://global-config.vercel.com/ecfg_a?token=tok_a',
        FLAGS: 'flags:edgeConfigId=ecfg_b&edgeConfigToken=tok_b',
        UNRELATED: 'https://example.com/ecfg_c?token=tok_c',
      },
      snapshotsDir,
      root,
      userAgent: 'vercel-cli/1.0.0',
      fetch,
    });

    expect(results).toEqual([
      { id: 'ecfg_a', outcome: 'written' },
      { id: 'ecfg_b', outcome: 'written' },
    ]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0]?.[0]).toBe(
      'https://global-config.vercel.com/ecfg_a'
    );
    expect(fetch.mock.calls[0]?.[1]?.headers).toEqual({
      authorization: 'Bearer tok_a',
      'user-agent': 'vercel-cli/1.0.0',
    });
    expect(fetch.mock.calls[1]?.[1]?.headers).toMatchObject({
      authorization: 'Bearer tok_b',
    });

    await expect(readSnapshot('ecfg_a')).resolves.toEqual({
      version: 1,
      ...config,
    });
    await expect(readSnapshot('ecfg_b')).resolves.toEqual({
      purpose: 'flags',
      version: 1,
      ...config,
    });
  });

  it('skips Global Configs that cannot be read', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(jsonResponse({ error: {} }, 401))
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce(jsonResponse({ unexpected: true }))
      .mockResolvedValueOnce(jsonResponse(config));

    const results = await prepareGlobalConfigSnapshots({
      env: {
        REVOKED: 'edge-config:id=ecfg_revoked&token=tok_1',
        OFFLINE: 'edge-config:id=ecfg_offline&token=tok_2',
        INVALID: 'edge-config:id=ecfg_invalid&token=tok_3',
        VALID: 'edge-config:id=ecfg_valid&token=tok_4',
      },
      snapshotsDir,
      root,
      fetch,
    });

    expect(results).toEqual([
      { id: 'ecfg_revoked', outcome: 'skipped' },
      { id: 'ecfg_offline', outcome: 'skipped' },
      { id: 'ecfg_invalid', outcome: 'skipped' },
      { id: 'ecfg_valid', outcome: 'written' },
    ]);
    await expect(readdir(snapshotsDir)).resolves.toEqual(['ecfg_valid.json']);
  });

  it('tries the next token for a Global Config when one cannot read it', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(jsonResponse({ error: {} }, 401))
      .mockResolvedValueOnce(jsonResponse(config));

    const results = await prepareGlobalConfigSnapshots({
      env: {
        REVOKED: 'edge-config:id=ecfg_a&token=tok_revoked',
        DUPLICATE: 'edge-config:id=ecfg_a&token=tok_revoked',
        VALID: 'https://edge-config.vercel.com/ecfg_a?token=tok_valid',
      },
      snapshotsDir,
      root,
      fetch,
    });

    expect(results).toEqual([{ id: 'ecfg_a', outcome: 'written' }]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1]?.[1]?.headers).toMatchObject({
      authorization: 'Bearer tok_valid',
    });
    await expect(readSnapshot('ecfg_a')).resolves.toEqual({
      version: 1,
      ...config,
    });
  });

  it('removes snapshots of Global Configs that are no longer readable or connected', async () => {
    await prepareGlobalConfigSnapshots({
      env: {
        KEPT: 'edge-config:id=ecfg_kept&token=tok_1',
        REVOKED: 'edge-config:id=ecfg_revoked&token=tok_2',
        REMOVED: 'edge-config:id=ecfg_removed&token=tok_3',
      },
      snapshotsDir,
      root,
      fetch: okFetch(),
    });
    await writeFile(join(snapshotsDir, 'notes.txt'), 'keep me');
    await writeFile(join(snapshotsDir, 'package.json'), '{}');

    const results = await prepareGlobalConfigSnapshots({
      env: {
        KEPT: 'edge-config:id=ecfg_kept&token=tok_1',
        REVOKED: 'edge-config:id=ecfg_revoked&token=tok_2',
      },
      snapshotsDir,
      root,
      fetch: vi
        .fn<typeof globalThis.fetch>()
        .mockImplementation(async url =>
          String(url).endsWith('ecfg_kept')
            ? jsonResponse(config)
            : jsonResponse({}, 401)
        ),
    });

    expect(results).toEqual([
      { id: 'ecfg_kept', outcome: 'written' },
      { id: 'ecfg_revoked', outcome: 'skipped' },
    ]);
    expect((await readdir(snapshotsDir)).sort()).toEqual([
      'ecfg_kept.json',
      'notes.txt',
      'package.json',
    ]);

    await prepareGlobalConfigSnapshots({
      env: {},
      snapshotsDir,
      root,
      fetch: okFetch(),
    });
    expect((await readdir(snapshotsDir)).sort()).toEqual([
      'notes.txt',
      'package.json',
    ]);
  });

  it('ignores connection strings with ids or tokens it does not expect', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();

    const results = await prepareGlobalConfigSnapshots({
      env: {
        TRAVERSAL: 'edge-config:id=../../etc&token=tok_1',
        NOT_ECFG: 'https://edge-config.vercel.com/other_1?token=tok_2',
        NO_TOKEN: 'https://edge-config.vercel.com/ecfg_a',
        BAD_TOKEN: 'edge-config:id=ecfg_b&token=tok%0Ainjected',
      },
      snapshotsDir,
      root,
      fetch,
    });

    expect(results).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
    await expect(readdir(snapshotsDir)).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('does not log error messages, which can contain the token', async () => {
    const debug = vi.fn();
    await prepareGlobalConfigSnapshots({
      env: { EDGE_CONFIG: 'edge-config:id=ecfg_a&token=secret_token' },
      snapshotsDir,
      root,
      fetch: vi
        .fn<typeof globalThis.fetch>()
        .mockRejectedValue(new TypeError('invalid header Bearer secret_token')),
      output: { debug },
    });

    expect(debug).toHaveBeenCalled();
    expect(debug.mock.calls.flat().join('\n')).not.toContain('secret_token');
  });

  it('writes nothing outside root', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'global-config-outside-'));
    try {
      const results = await prepareGlobalConfigSnapshots({
        env: { EDGE_CONFIG: 'edge-config:id=ecfg_a&token=tok_a' },
        snapshotsDir: join(outside, 'global-config'),
        root,
        fetch: okFetch(),
      });

      expect(results).toEqual([{ id: 'ecfg_a', outcome: 'skipped' }]);
      await expect(readdir(outside)).resolves.toEqual([]);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it.skipIf(isWindows)(
    'writes owner-only files and replaces a symlink instead of following it',
    async () => {
      const outside = join(root, 'outside.txt');
      await writeFile(outside, 'original');
      await mkdir(snapshotsDir, { recursive: true });
      await symlink(outside, join(snapshotsDir, 'ecfg_a.json'));

      await prepareGlobalConfigSnapshots({
        env: { EDGE_CONFIG: 'edge-config:id=ecfg_a&token=tok_a' },
        snapshotsDir,
        root,
        fetch: okFetch(),
      });

      const snapshotPath = join(snapshotsDir, 'ecfg_a.json');
      await expect(readFile(outside, 'utf8')).resolves.toBe('original');
      expect((await lstat(snapshotPath)).isSymbolicLink()).toBe(false);
      expect((await stat(snapshotPath)).mode & 0o777).toBe(0o600);
      await expect(readdir(snapshotsDir)).resolves.toEqual(['ecfg_a.json']);
    }
  );

  it.skipIf(isWindows)(
    'does not write through a symlinked snapshots directory or parent',
    async () => {
      const outsideDir = join(root, 'outside');
      await mkdir(outsideDir);
      await symlink(outsideDir, join(root, 'snapshots'));

      const results = await prepareGlobalConfigSnapshots({
        env: { EDGE_CONFIG: 'edge-config:id=ecfg_a&token=tok_a' },
        snapshotsDir,
        root,
        fetch: okFetch(),
      });

      expect(results).toEqual([{ id: 'ecfg_a', outcome: 'skipped' }]);
      await expect(readdir(outsideDir)).resolves.toEqual([]);
    }
  );
});
