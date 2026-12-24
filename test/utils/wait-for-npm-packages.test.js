import { describe, expect, it } from 'vitest';
import {
  isInInstallMetadata,
  waitForPackages,
} from '../../utils/wait-for-npm-packages.mjs';

describe('waitForPackages', () => {
  it('polls only pending packages until all are served', async () => {
    const seen = [];
    let round = 0;
    await waitForPackages(['a@1.0.0', 'b@1.0.0'], {
      isPublished: async spec => {
        seen.push(`${round}:${spec}`);
        return spec === 'a@1.0.0' || round > 0;
      },
      sleep: async () => {
        round += 1;
      },
      log: () => {},
    });
    expect(seen).toEqual(['0:a@1.0.0', '0:b@1.0.0', '1:b@1.0.0']);
  });

  it('times out naming the missing packages', async () => {
    let now = 0;
    await expect(
      waitForPackages(['a@1.0.0'], {
        isPublished: async () => false,
        timeoutMs: 30,
        intervalMs: 10,
        now: () => now,
        sleep: async ms => {
          now += ms;
        },
        log: () => {},
      })
    ).rejects.toThrow('Timed out waiting for npm to serve: a@1.0.0');
  });

  it('rejects an empty package list', async () => {
    await expect(waitForPackages([], { log: () => {} })).rejects.toThrow(
      'No packages to wait for.'
    );
  });
});

describe('isInInstallMetadata', () => {
  const respond =
    (body, ok = true) =>
    async (url, init) => {
      calls.push([url, init.headers.accept]);
      return { ok, json: async () => body };
    };
  let calls = [];

  it('reads the abbreviated packument npm install uses', async () => {
    calls = [];
    const listed = await isInInstallMetadata(
      '@vercel/vc-native-linux-x64@1.2.3',
      {
        fetchImpl: respond({ versions: { '1.2.3': {} } }),
        registry: 'https://registry.example/',
      }
    );
    expect(listed).toBe(true);
    expect(calls).toEqual([
      [
        'https://registry.example/@vercel%2fvc-native-linux-x64',
        'application/vnd.npm.install-v1+json',
      ],
    ]);
  });

  it('is false while the abbreviated packument is stale or missing', async () => {
    for (const [body, ok] of [
      [{ versions: { '1.2.2': {} } }, true],
      [{}, true],
      [null, false],
    ]) {
      expect(
        await isInInstallMetadata('vercel@1.2.3', {
          fetchImpl: respond(body, ok),
          registry: 'https://registry.example',
        })
      ).toBe(false);
    }
  });
});
