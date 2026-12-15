import path from 'path';
import fs from 'fs-extra';
import { strict as assert } from 'assert';
import {
  getNodeVersionByMajor,
  getSupportedNodeVersion,
} from '../src/fs/node-version';
import {
  FileBlob,
  getNodeVersion,
  getLatestNodeVersion,
  getDiscontinuedNodeVersions,
  rename,
  scanParentDirs,
  findPackageJson,
  Prerender,
} from '../src';
import type { Files, PrerenderExperimentalBypassFor } from '../src';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 10 * 1000 });

async function expectBuilderError(promise: Promise<any>, pattern: string) {
  let result;
  try {
    result = await promise;
  } catch (error) {
    result = error;
  }
  assert('message' in result, `Expected error message but found ${result}`);
  assert(
    typeof result.message === 'string',
    `Expected error to be a string but found ${typeof result.message}`
  );
  assert(
    result.message.includes(pattern),
    `Expected ${pattern} but found "${result.message}"`
  );
}

let warningMessages: string[];
const originalConsoleWarn = console.warn;
beforeEach(() => {
  warningMessages = [];
  console.warn = m => {
    warningMessages.push(m);
  };
});

afterEach(() => {
  console.warn = originalConsoleWarn;
});

it('should only match supported node versions, otherwise throw an error', async () => {
  expect(await getSupportedNodeVersion('22.x', false)).toHaveProperty(
    'major',
    22
  );

  const autoMessage =
    'Please set Node.js Version to 26.x in your Project Settings to use Node.js 26.';
  await expectBuilderError(
    getSupportedNodeVersion('8.11.x', true),
    autoMessage
  );
  await expectBuilderError(getSupportedNodeVersion('6.x', true), autoMessage);
  await expectBuilderError(getSupportedNodeVersion('999.x', true), autoMessage);
  await expectBuilderError(getSupportedNodeVersion('foo', true), autoMessage);
  await expectBuilderError(getSupportedNodeVersion('=> 10', true), autoMessage);
  await expectBuilderError(
    getSupportedNodeVersion('=> 16.x', true),
    autoMessage
  );

  expect(await getSupportedNodeVersion('22.x', true)).toHaveProperty(
    'major',
    22
  );

  const foundMessage =
    'Please set "engines": { "node": "26.x" } in your `package.json` file to use Node.js 26.';
  await expectBuilderError(
    getSupportedNodeVersion('8.11.x', false),
    foundMessage
  );
  await expectBuilderError(getSupportedNodeVersion('6.x', false), foundMessage);
  await expectBuilderError(
    getSupportedNodeVersion('999.x', false),
    foundMessage
  );
  await expectBuilderError(getSupportedNodeVersion('foo', false), foundMessage);
  await expectBuilderError(
    getSupportedNodeVersion('=> 10', false),
    foundMessage
  );
});

// https://linear.app/vercel/issue/ZERO-3238/unskip-tests-failing-due-to-node-16-removal
// biome-ignore lint/suspicious/noSkippedTests: temporarily disabled
it.skip('should match all semver ranges', async () => {
  // See https://docs.npmjs.com/files/package.json#engines
  expect(await getSupportedNodeVersion('16.0.0')).toHaveProperty('major', 16);
  expect(await getSupportedNodeVersion('16.x')).toHaveProperty('major', 16);
  expect(await getSupportedNodeVersion('>=10')).toHaveProperty('major', 22);
  expect(await getSupportedNodeVersion('>=10.3.0')).toHaveProperty('major', 22);
  expect(await getSupportedNodeVersion('16.5.0 - 16.9.0')).toHaveProperty(
    'major',
    16
  );
  expect(await getSupportedNodeVersion('>=9.5.0 <=16.5.0')).toHaveProperty(
    'major',
    16
  );
  expect(await getSupportedNodeVersion('~16.5.0')).toHaveProperty('major', 16);
  expect(await getSupportedNodeVersion('^16.5.0')).toHaveProperty('major', 16);
  expect(await getSupportedNodeVersion('16.5.0 - 16.20.0')).toHaveProperty(
    'major',
    16
  );
});

it('should allow nodejs22.x', async () => {
  expect(await getSupportedNodeVersion('22.x')).toHaveProperty('major', 22);
  expect(await getSupportedNodeVersion('22')).toHaveProperty('major', 22);
  expect(await getSupportedNodeVersion('22.1.0')).toHaveProperty('major', 22);
});

it('should allow nodejs24.x', async () => {
  expect(await getSupportedNodeVersion('24.x')).toHaveProperty('major', 24);
  expect(await getSupportedNodeVersion('24')).toHaveProperty('major', 24);
  expect(await getSupportedNodeVersion('24.3.0')).toHaveProperty('major', 24);
  expect(await getSupportedNodeVersion('>=24')).toHaveProperty('major', 26);
});

describe('Node.js 26 selection', () => {
  it('includes Node.js 26', () => {
    expect(getNodeVersionByMajor(26)).toHaveProperty('major', 26);
  });

  it.each([
    '>=26',
    '^26',
    '26.x',
  ])('selects Node.js 26 for an explicit %s range', async engineRange => {
    await expect(getSupportedNodeVersion(engineRange)).resolves.toHaveProperty(
      'major',
      26
    );
  });

  it.each([
    '>=22',
    '>=24',
    '*',
  ])('selects Node.js 26 for broad range %s', async engineRange => {
    await expect(getSupportedNodeVersion(engineRange)).resolves.toHaveProperty(
      'major',
      26
    );
  });

  it('selects Node.js 26 when configured without engines', async () => {
    await expect(
      getNodeVersion('/tmp', '26.x', {}, {}, [26, 24])
    ).resolves.toHaveProperty('major', 26);
  });

  it('selects Node.js 26 when configured with broad engines', async () => {
    await expect(
      getNodeVersion(
        path.join(__dirname, 'pkg-engine-node-greaterthan'),
        '26.x',
        {},
        {},
        [26, 24]
      )
    ).resolves.toHaveProperty('major', 26);
  });

  it('uses Node.js 26 as the latest version by default', async () => {
    expect(getLatestNodeVersion()).toHaveProperty('major', 26);
    await expect(getSupportedNodeVersion(undefined)).resolves.toHaveProperty(
      'major',
      26
    );
  });

  it.each([
    undefined,
    '>=22',
    '*',
    '24.x',
    '26.x',
    '^26',
  ])('respects available versions for range %s', async engineRange => {
    await expect(
      getSupportedNodeVersion(engineRange, false, [26, 24])
    ).resolves.toHaveProperty('major', engineRange === '24.x' ? 24 : 26);

    if (engineRange === '26.x' || engineRange === '^26') {
      await expect(
        getSupportedNodeVersion(engineRange, false, [24])
      ).rejects.toThrow('Found invalid or discontinued Node.js Version');
    } else {
      await expect(
        getSupportedNodeVersion(engineRange, false, [24])
      ).resolves.toHaveProperty('major', 24);
    }
  });

  it('uses the latest available version', () => {
    expect(getLatestNodeVersion([24])).toHaveProperty('major', 24);
    expect(getLatestNodeVersion([26, 24])).toHaveProperty('major', 26);
  });
});

it('should not allow nodejs18.x when not available', async () => {
  // Simulates AL2023 build-container
  await expect(getSupportedNodeVersion('18.x', true, [20])).rejects.toThrow(
    'Found invalid or discontinued Node.js Version: "18.x". Please set Node.js Version to 20.x in your Project Settings to use Node.js 20.'
  );
});

it('should ignore node version in vercel dev getNodeVersion()', async () => {
  expect(
    await getNodeVersion(
      '/tmp',
      undefined,
      { nodeVersion: '1' },
      { isDev: true }
    )
  ).toHaveProperty('runtime', 'nodejs');
});

it.each([
  '1',
  '1.x',
  '^1',
  '>=1',
])('should resolve broad Bun range %s to bun1.x', async bunVersion => {
  await expect(
    getNodeVersion('/tmp', undefined, { bunVersion }, { isDev: false })
  ).resolves.toMatchObject({
    range: '1.x',
    runtime: 'bun1.x',
  });
});

it.each([
  '1.4',
  '1.4.x',
  '~1.4',
  '^1.4',
  '>=1.4',
  '1.4.0',
])('should resolve explicit Bun 1.4 range %s', async bunVersion => {
  await expect(
    getNodeVersion('/tmp', undefined, { bunVersion }, { isDev: false })
  ).resolves.toMatchObject({
    major: 1,
    minor: 4,
    range: '1.4.x',
    runtime: 'bun1.4.x',
  });
});

it('should resolve to the provided bunVersion on dev', async () => {
  await expect(
    getNodeVersion('/tmp', undefined, { bunVersion: '1.x' }, { isDev: true })
  ).resolves.toHaveProperty('runtime', 'bun1.x');
});

it('should fail if the provided bun version is not valid', async () => {
  await expect(
    getNodeVersion(
      '/tmp',
      undefined,
      { bunVersion: 'bun1.x' },
      { isDev: false }
    )
  ).rejects.toThrow();
});

it('should resolve to Bun when package.json has engines.bun', async () => {
  const result = await getNodeVersion(
    path.join(__dirname, 'pkg-engines-bun'),
    undefined,
    {},
    {}
  );
  expect(result).toHaveProperty('runtime', 'bun1.x');
  expect(result).toHaveProperty('range', '1.x');
  expect(warningMessages).toStrictEqual([]);
});

it('should default to Node when both engines.node and engines.bun are set, with a warning', async () => {
  const result = await getNodeVersion(
    path.join(__dirname, 'pkg-engines-node-and-bun'),
    undefined,
    {},
    {}
  );
  expect(result).toHaveProperty('runtime', 'nodejs22.x');
  expect(result).toHaveProperty('range', '22.x');
  expect(warningMessages).toEqual(
    expect.arrayContaining([
      expect.stringContaining(
        'Warning detected "engines": { "node": ..., "bun": ... } in `package.json`. Defaulting to "node".'
      ),
    ])
  );
});

it('should resolve to Bun when both engines.node and engines.bun are set and config.bunVersion is provided', async () => {
  const result = await getNodeVersion(
    path.join(__dirname, 'pkg-engines-node-and-bun'),
    undefined,
    { bunVersion: '1.x' },
    {}
  );
  expect(result).toHaveProperty('runtime', 'bun1.x');
  expect(result).toHaveProperty('range', '1.x');
  expect(warningMessages).toEqual(
    expect.arrayContaining([
      expect.stringContaining(
        'Warning detected "engines": { "node": ..., "bun": ... } in `package.json`. Since "bunVersion" is set in `vercel.json`, using "bun".'
      ),
    ])
  );
});

it('should select project setting from config when no package.json is found and fallback undefined', async () => {
  expect(
    await getNodeVersion('/tmp', undefined, { nodeVersion: '22.x' }, {})
  ).toHaveProperty('range', '22.x');
  expect(warningMessages).toStrictEqual([]);
});

it('should select project setting from config when no package.json is found and fallback is null', async () => {
  expect(
    await getNodeVersion('/tmp', null as any, { nodeVersion: '22.x' }, {})
  ).toHaveProperty('range', '22.x');
  expect(warningMessages).toStrictEqual([]);
});

it('should select project setting from fallback when no package.json is found', async () => {
  expect(await getNodeVersion('/tmp', '22.x')).toHaveProperty('range', '22.x');
  expect(warningMessages).toStrictEqual([]);
});

it('should prefer package.json engines over project setting from config and warn', async () => {
  expect(
    await getNodeVersion(
      path.join(__dirname, 'pkg-engine-node'),
      undefined,
      { nodeVersion: '12.x' },
      {}
    )
  ).toHaveProperty('range', '22.x');
  expect(warningMessages).toStrictEqual([
    'Warning: Due to "engines": { "node": "22.x" } in your `package.json` file, the Node.js Version defined in your Project Settings ("12.x") will not apply, Node.js Version "22.x" will be used instead. Learn More: https://vercel.link/node-version',
  ]);
});

it('should warn when package.json engines is exact version', async () => {
  expect(
    await getNodeVersion(
      path.join(__dirname, 'pkg-engine-node-exact'),
      undefined,
      {},
      {}
    )
  ).toHaveProperty('range', '22.x');
  expect(warningMessages).toStrictEqual([
    'Warning: Detected "engines": { "node": "22.11.0" } in your `package.json` with major.minor.patch, but only major Node.js Version can be selected. Learn More: https://vercel.link/node-version',
  ]);
});

it('should warn when package.json engines is greater than', async () => {
  expect(
    await getNodeVersion(
      path.join(__dirname, 'pkg-engine-node-greaterthan'),
      undefined,
      {},
      {}
    )
  ).toHaveProperty('range', '26.x');
  expect(warningMessages).toStrictEqual([
    'Warning: Detected "engines": { "node": ">=16" } in your `package.json` that will automatically upgrade when a new major Node.js Version is released. Learn More: https://vercel.link/node-version',
  ]);
});

it('should warn when project settings gets overrided', async () => {
  expect(
    await getNodeVersion(
      path.join(__dirname, 'pkg-engine-node-greaterthan'),
      undefined,
      { nodeVersion: '16.x' },
      {}
    )
  ).toHaveProperty('range', '26.x');
  expect(warningMessages).toStrictEqual([
    'Warning: Due to "engines": { "node": ">=16" } in your `package.json` file, the Node.js Version defined in your Project Settings ("16.x") will not apply, Node.js Version "26.x" will be used instead. Learn More: https://vercel.link/node-version',
    'Warning: Detected "engines": { "node": ">=16" } in your `package.json` that will automatically upgrade when a new major Node.js Version is released. Learn More: https://vercel.link/node-version',
  ]);
});

it('should not warn when package.json engines matches project setting from config', async () => {
  expect(
    await getNodeVersion(
      path.join(__dirname, 'pkg-engine-node'),
      undefined,
      { nodeVersion: '22' },
      {}
    )
  ).toHaveProperty('range', '22.x');
  expect(warningMessages).toStrictEqual([]);

  expect(
    await getNodeVersion(
      path.join(__dirname, 'pkg-engine-node'),
      undefined,
      { nodeVersion: '22.x' },
      {}
    )
  ).toHaveProperty('range', '22.x');
  expect(warningMessages).toStrictEqual([]);

  expect(
    await getNodeVersion(
      path.join(__dirname, 'pkg-engine-node'),
      undefined,
      { nodeVersion: '<23' },
      {}
    )
  ).toHaveProperty('range', '22.x');
  expect(warningMessages).toStrictEqual([]);
});

it('should get latest node version', async () => {
  expect(getLatestNodeVersion()).toHaveProperty('major', 26);
});

it('should get latest node version with Node 22.x in build-container', async () => {
  // Simulates AL2023 build-container
  expect(getLatestNodeVersion([22])).toHaveProperty('major', 22);
});

it('should throw for discontinued versions', async () => {
  // Mock a future date so that Node 18 becomes discontinued
  const realDateNow = Date.now;
  try {
    global.Date.now = () => new Date('2025-10-01').getTime();

    expect(getSupportedNodeVersion('8.10.x', false)).rejects.toThrow();
    expect(getSupportedNodeVersion('8.10.x', true)).rejects.toThrow();
    expect(getSupportedNodeVersion('10.x', false)).rejects.toThrow();
    expect(getSupportedNodeVersion('10.x', true)).rejects.toThrow();
    expect(getSupportedNodeVersion('12.x', false)).rejects.toThrow();
    expect(getSupportedNodeVersion('12.x', true)).rejects.toThrow();
    expect(getSupportedNodeVersion('14.x', false)).rejects.toThrow();
    expect(getSupportedNodeVersion('14.x', true)).rejects.toThrow();
    expect(getSupportedNodeVersion('16.x', false)).rejects.toThrow();
    expect(getSupportedNodeVersion('16.x', true)).rejects.toThrow();
    expect(getSupportedNodeVersion('18.x', false)).rejects.toThrow();
    expect(getSupportedNodeVersion('18.x', true)).rejects.toThrow();

    const discontinued = getDiscontinuedNodeVersions();
    expect(discontinued.length).toBe(6);
    expect(discontinued[0]).toHaveProperty('range', '18.x');
    expect(discontinued[1]).toHaveProperty('range', '16.x');
    expect(discontinued[2]).toHaveProperty('range', '14.x');
    expect(discontinued[3]).toHaveProperty('range', '12.x');
    expect(discontinued[4]).toHaveProperty('range', '10.x');
    expect(discontinued[5]).toHaveProperty('range', '8.10.x');
  } finally {
    global.Date.now = realDateNow;
  }
});

it('should warn for deprecated versions, soon to be discontinued', async () => {
  const realDateNow = Date.now;
  try {
    global.Date.now = () => new Date('2025-08-31').getTime();

    expect(await getSupportedNodeVersion('18.x', false)).toHaveProperty(
      'major',
      18
    );
    expect(await getSupportedNodeVersion('18.x', true)).toHaveProperty(
      'major',
      18
    );
    expect(warningMessages).toStrictEqual([
      'Error: Node.js version 18.x is deprecated. Deployments created on or after 2025-09-01 will fail to build. Please set "engines": { "node": "26.x" } in your `package.json` file to use Node.js 26.',
      'Error: Node.js version 18.x is deprecated. Deployments created on or after 2025-09-01 will fail to build. Please set Node.js Version to 26.x in your Project Settings to use Node.js 26.',
    ]);
  } finally {
    global.Date.now = realDateNow;
  }
});

it('should discontinue Node.js 20 on October 1, 2026', async () => {
  const realDateNow = Date.now;
  try {
    global.Date.now = () => new Date('2026-09-30').getTime();

    expect(await getSupportedNodeVersion('20.x', false)).toHaveProperty(
      'major',
      20
    );
    expect(warningMessages).toStrictEqual([
      'Error: Node.js version 20.x is deprecated. Deployments created on or after 2026-10-01 will fail to build. Please set "engines": { "node": "26.x" } in your `package.json` file to use Node.js 26.',
    ]);

    global.Date.now = () => new Date('2026-10-01').getTime();

    await expect(getSupportedNodeVersion('20.x', false)).rejects.toThrow(
      'Node.js Version "20.x" is discontinued and must be upgraded.'
    );
  } finally {
    global.Date.now = realDateNow;
  }
});

it('should support initialHeaders and initialStatus correctly', async () => {
  new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    initialHeaders: {
      'content-type': 'application/json',
      'x-initial': 'true',
    },
    initialStatus: 308,
  });
  new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    initialStatus: 308,
  });
  new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    initialHeaders: {
      'content-type': 'application/json',
      'x-initial': 'true',
    },
  });
});

it('should support experimentalBypassFor correctly', async () => {
  new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    experimentalBypassFor: [{ type: 'header', key: 'Next-Action' }],
  });
  new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    experimentalBypassFor: [
      { type: 'header', key: 'Next-Action' },
      {
        type: 'cookie',
        key: '__prerender_bypass',
        value: 'some-long-bypass-token-to-make-it-work',
      },
    ],
  });
  new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    experimentalBypassFor: [{ type: 'query', key: 'bypass', value: '1' }],
  });
  new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    experimentalBypassFor: [{ type: 'host', value: 'vercel.com' }],
  });

  expect(() => {
    new Prerender({
      expiration: 1,
      fallback: null,
      group: 1,
      bypassToken: 'some-long-bypass-token-to-make-it-work',
      // @ts-expect-error: testing invalid args
      experimentalBypassFor: 'foo',
    });
  }).toThrowError(
    'The `experimentalBypassFor` argument for `Prerender` must be Array of objects with fields `type`, `key` and optionally `value`.'
  );

  expect(() => {
    new Prerender({
      expiration: 1,
      fallback: null,
      group: 1,
      bypassToken: 'some-long-bypass-token-to-make-it-work',
      // @ts-expect-error: testing invalid args
      experimentalBypassFor: [{ type: 'header', value: { foo: 'bar' } }],
    });
  }).toThrowError(
    'The `experimentalBypassFor` argument for `Prerender` must be Array of objects with fields `type`, `key` and optionally `value`.'
  );

  new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    experimentalBypassFor: [
      {
        type: 'header',
        key: 'authorization',
        value: {
          eq: 'Bearer token123',
          inc: ['Bearer', 'token'],
          ninc: ['foo', 'bar'],
          pre: 'Bearer',
          suf: 'token123',
        },
      },
    ],
  });

  new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    experimentalBypassFor: [
      {
        type: 'cookie',
        key: 'count',
        value: { eq: 10, gt: 5, gte: 10, lt: 15, lte: 10 },
      },
    ],
  });
  new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    experimentalBypassFor: [
      {
        type: 'query',
        key: 'count',
        value: { eq: 10, gt: 5, gte: 10, lt: 15, lte: 10 },
      },
    ],
  });

  new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    experimentalBypassFor: [
      {
        type: 'host',
        value: { re: '^staging\\..*\\.com$' },
      },
    ],
  });

  new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    experimentalBypassFor: [{ type: 'header', key: 'test', value: undefined }],
  });

  expect(() => {
    new Prerender({
      expiration: 1,
      fallback: null,
      group: 1,
      bypassToken: 'some-long-bypass-token-to-make-it-work',
      // @ts-expect-error: testing invalid args
      experimentalBypassFor: [{ type: 'header', key: 'test', value: null }],
    });
  }).toThrowError(
    'The `experimentalBypassFor` argument for `Prerender` must be Array of objects with fields `type`, `key` and optionally `value`.'
  );

  expect(() => {
    new Prerender({
      expiration: 1,
      fallback: null,
      group: 1,
      bypassToken: 'some-long-bypass-token-to-make-it-work',
      // @ts-expect-error: testing invalid args
      experimentalBypassFor: [{ type: 'host', key: 'test', value: 'invalid' }],
    });
  }).toThrowError(
    'The `experimentalBypassFor` argument for `Prerender` must be Array of objects with fields `type`, `key` and optionally `value`.'
  );

  expect(() => {
    new Prerender({
      expiration: 1,
      fallback: null,
      group: 1,
      bypassToken: 'some-long-bypass-token-to-make-it-work',
      // @ts-expect-error: testing invalid args
      experimentalBypassFor: [{ type: 'invalid' }],
    });
  }).toThrowError(
    'The `experimentalBypassFor` argument for `Prerender` must be Array of objects with fields `type`, `key` and optionally `value`.'
  );
});

it('should support keyless `method` rules in experimentalBypassFor', () => {
  // Server Actions are always POST, so a single method rule replaces the
  // `next-action` / `content-type` header pair Next.js emits today.
  const methodRules: PrerenderExperimentalBypassFor = [
    { type: 'method', value: 'POST' },
  ];
  const prerender = new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    experimentalBypassFor: methodRules,
  });
  expect(prerender.experimentalBypassFor).toEqual(methodRules);

  new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    experimentalBypassFor: [
      { type: 'method', value: { inc: ['POST', 'PUT'] } },
      { type: 'host', value: 'vercel.com' },
      { type: 'header', key: 'next-action' },
    ],
  });

  expect(() => {
    new Prerender({
      expiration: 1,
      fallback: null,
      group: 1,
      bypassToken: 'some-long-bypass-token-to-make-it-work',
      // @ts-expect-error: testing invalid args
      experimentalBypassFor: [{ type: 'method', key: 'x', value: 'POST' }],
    });
  }).toThrowError(
    'The `experimentalBypassFor` argument for `Prerender` must be Array of objects with fields `type`, `key` and optionally `value`.'
  );

  expect(() => {
    new Prerender({
      expiration: 1,
      fallback: null,
      group: 1,
      bypassToken: 'some-long-bypass-token-to-make-it-work',
      // @ts-expect-error: testing invalid args
      experimentalBypassFor: [{ type: 'method', value: ['POST'] }],
    });
  }).toThrowError(
    'The `experimentalBypassFor` argument for `Prerender` must be Array of objects with fields `type`, `key` and optionally `value`.'
  );
});

it.each([
  { type: 'method' as const },
  { type: 'method' as const, value: undefined },
])('should reject method rules without a value (%j)', rule => {
  expect(
    () =>
      new Prerender({
        expiration: 1,
        fallback: null,
        // @ts-expect-error: testing invalid args
        experimentalBypassFor: [rule],
      })
  ).toThrowError(
    'The `value` field is required for `experimentalBypassFor` rules with type `method`.'
  );
});

it('should round-trip initialMetadata', async () => {
  const resuming = new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    initialMetadata: {
      compute: 'resuming',
      htmlSize: 5491,
    },
  });
  expect(resuming.initialMetadata).toEqual({
    compute: 'resuming',
    htmlSize: 5491,
  });

  // `htmlSize` is optional within the group — route handlers and Pages
  // Router entries have no HTML shell to measure.
  const withoutShell = new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    initialMetadata: {
      compute: 'static',
    },
  });
  expect(withoutShell.initialMetadata).toEqual({
    compute: 'static',
  });

  const withoutMetadata = new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
  });
  expect(withoutMetadata.initialMetadata).toBeUndefined();
});

it('should not validate initialMetadata enum values', async () => {
  // Deliberately unvalidated: a compute mode added by a future framework
  // release must not hard-fail a deploy. Untrusted `.prerender-config.json`
  // input is sanitized by the platform instead.
  const future = new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    initialMetadata: {
      // @ts-expect-error - a value no framework has shipped yet
      compute: 'something-new',
    },
  });
  expect(future.initialMetadata?.compute).toBe('something-new');
});

it('should round-trip onMiss', async () => {
  const dynamic = new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    onMiss: 'dynamic',
  });
  expect(dynamic.onMiss).toBe('dynamic');

  const sync = new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    onMiss: 'sync',
  });
  expect(sync.onMiss).toBe('sync');

  // Absence is meaningful — it is the sync/current blocking behavior — so
  // the field must stay absent rather than gain a default.
  const withoutOnMiss = new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
  });
  expect(withoutOnMiss.onMiss).toBeUndefined();
});

it('should not validate onMiss enum values', async () => {
  // Deliberately unvalidated: a miss mode added by a future framework
  // release must not hard-fail a deploy. Untrusted `.prerender-config.json`
  // input is sanitized by the platform instead.
  const future = new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    // @ts-expect-error - a value no framework has shipped yet
    onMiss: 'something-new',
  });
  expect(future.onMiss).toBe('something-new');
});

it('should support passQuery correctly', async () => {
  new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    passQuery: true,
  });
  new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    passQuery: false,
  });
  new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    passQuery: undefined,
  });
  new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
  });

  expect(() => {
    new Prerender({
      expiration: 1,
      fallback: null,
      group: 1,
      bypassToken: 'some-long-bypass-token-to-make-it-work',
      // @ts-expect-error testing invalid field
      passQuery: 'true',
    });
  }).toThrowError(
    `The \`passQuery\` argument for \`Prerender\` must be a boolean.`
  );
});

it('should support exposeErrBody correctly', async () => {
  const prerenderWithTrue = new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    exposeErrBody: true,
  });
  expect(prerenderWithTrue.exposeErrBody).toBe(true);

  const prerenderWithFalse = new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    exposeErrBody: false,
  });
  expect(prerenderWithFalse.exposeErrBody).toBeUndefined();

  const prerenderWithUndefined = new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    exposeErrBody: undefined,
  });
  expect(prerenderWithUndefined.exposeErrBody).toBeUndefined();

  const prerenderWithoutProperty = new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
  });
  expect(prerenderWithoutProperty.exposeErrBody).toBeUndefined();

  expect(() => {
    new Prerender({
      expiration: 1,
      fallback: null,
      group: 1,
      bypassToken: 'some-long-bypass-token-to-make-it-work',
      // @ts-expect-error testing invalid field
      exposeErrBody: 'true',
    });
  }).toThrowError(
    `The \`exposeErrBody\` argument for \`Prerender\` must be a boolean.`
  );

  expect(() => {
    new Prerender({
      expiration: 1,
      fallback: null,
      group: 1,
      bypassToken: 'some-long-bypass-token-to-make-it-work',
      // @ts-expect-error testing invalid field
      exposeErrBody: 1,
    });
  }).toThrowError(
    `The \`exposeErrBody\` argument for \`Prerender\` must be a boolean.`
  );
});

it('should support partialFallback correctly', async () => {
  const prerenderWithTrue = new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    partialFallback: true,
  });
  expect(prerenderWithTrue.partialFallback).toBe(true);

  const prerenderWithFalse = new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    partialFallback: false,
  });
  expect(prerenderWithFalse.partialFallback).toBeUndefined();

  const prerenderWithUndefined = new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    partialFallback: undefined,
  });
  expect(prerenderWithUndefined.partialFallback).toBeUndefined();

  const prerenderWithoutProperty = new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
  });
  expect(prerenderWithoutProperty.partialFallback).toBeUndefined();

  expect(() => {
    new Prerender({
      expiration: 1,
      fallback: null,
      group: 1,
      bypassToken: 'some-long-bypass-token-to-make-it-work',
      // @ts-expect-error testing invalid field
      partialFallback: 'true',
    });
  }).toThrowError(
    `The \`partialFallback\` argument for \`Prerender\` must be a boolean.`
  );

  expect(() => {
    new Prerender({
      expiration: 1,
      fallback: null,
      group: 1,
      bypassToken: 'some-long-bypass-token-to-make-it-work',
      // @ts-expect-error testing invalid field
      partialFallback: 1,
    });
  }).toThrowError(
    `The \`partialFallback\` argument for \`Prerender\` must be a boolean.`
  );
});

it('should support experimentalStreamingLambdaPath correctly', async () => {
  new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    experimentalStreamingLambdaPath: undefined,
  });
  new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    experimentalStreamingLambdaPath: '/some/path/to/lambda',
  });
  new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
  });

  expect(() => {
    new Prerender({
      expiration: 1,
      fallback: null,
      group: 1,
      bypassToken: 'some-long-bypass-token-to-make-it-work',
      // @ts-expect-error testing invalid field
      experimentalStreamingLambdaPath: 1,
    });
  }).toThrowError(
    `The \`experimentalStreamingLambdaPath\` argument for \`Prerender\` must be a string.`
  );
});

it('should support chain correctly', async () => {
  new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    chain: undefined,
  });
  new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    chain: {
      outputPath: '/some/path/to/lambda',
      headers: { 'x-nextjs-data': 'true' },
    },
  });
  new Prerender({
    expiration: 1,
    fallback: null,
    group: 1,
    bypassToken: 'some-long-bypass-token-to-make-it-work',
    chain: {
      outputPath: '/some/path/to/lambda',
      headers: { 'x-nextjs-data': 'true', 'x-nextjs-data-2': 'true' },
    },
  });

  expect(() => {
    new Prerender({
      expiration: 1,
      fallback: null,
      group: 1,
      bypassToken: 'some-long-bypass-token-to-make-it-work',
      // @ts-expect-error testing invalid field
      chain: 'true',
    });
  }).toThrowError('The `chain` argument for `Prerender` must be an object.');
  expect(() => {
    new Prerender({
      expiration: 1,
      fallback: null,
      group: 1,
      bypassToken: 'some-long-bypass-token-to-make-it-work',
      // @ts-expect-error testing invalid field
      chain: { headers: 'true' },
    });
  }).toThrowError(
    'The `chain.headers` argument for `Prerender` must be an object with string key/values'
  );
  expect(() => {
    new Prerender({
      expiration: 1,
      fallback: null,
      group: 1,
      bypassToken: 'some-long-bypass-token-to-make-it-work',
      // @ts-expect-error testing invalid field
      chain: { headers: { 'x-nextjs-data': 1 } },
    });
  }).toThrowError(
    'The `chain.headers` argument for `Prerender` must be an object with string key/values'
  );
  expect(() => {
    new Prerender({
      expiration: 1,
      fallback: null,
      group: 1,
      bypassToken: 'some-long-bypass-token-to-make-it-work',
      // @ts-expect-error testing invalid field
      chain: { headers: {} },
    });
  }).toThrowError(
    'The `chain.outputPath` argument for `Prerender` must be a string.'
  );
});

it('should support require by path for legacy builders', () => {
  const index = require('../');

  const download2 = require('../fs/download.js');
  const getWriteableDirectory2 = require('../fs/get-writable-directory.js');
  const glob2 = require('../fs/glob.js');
  const rename2 = require('../fs/rename.js');
  const {
    runNpmInstall: runNpmInstall2,
  } = require('../fs/run-user-scripts.js');
  const streamToBuffer2 = require('../fs/stream-to-buffer.js');

  const FileBlob2 = require('../file-blob.js');
  const FileFsRef2 = require('../file-fs-ref.js');
  const FileRef2 = require('../file-ref.js');
  const { Lambda: Lambda2 } = require('../lambda.js');

  expect(download2).toBe(index.download);
  expect(getWriteableDirectory2).toBe(index.getWriteableDirectory);
  expect(glob2).toBe(index.glob);
  expect(rename2).toBe(index.rename);
  expect(runNpmInstall2).toBe(index.runNpmInstall);
  expect(streamToBuffer2).toBe(index.streamToBuffer);

  expect(FileBlob2).toBe(index.FileBlob);
  expect(FileFsRef2).toBe(index.FileFsRef);
  expect(FileRef2).toBe(index.FileRef);
  expect(Lambda2).toBe(index.Lambda);
});

it('should return cliType "npm" when no lockfile is present', async () => {
  const originalRepoLockfilePath = path.join(
    __dirname,
    '..',
    '..',
    '..',
    'pnpm-lock.yaml'
  );
  const originalRepoLockfileData = await fs.readFile(originalRepoLockfilePath);
  await fs.remove(originalRepoLockfilePath);
  try {
    const fixture = path.join(__dirname, 'fixtures', '40-no-lockfile');
    const result = await scanParentDirs(fixture);
    expect(result.cliType).toEqual('npm');
    expect(result.lockfileVersion).toEqual(undefined);
    expect(result.lockfilePath).toEqual(undefined);
    expect(result.packageJsonPath).toEqual(path.join(fixture, 'package.json'));
  } finally {
    await fs.writeFile(originalRepoLockfilePath, originalRepoLockfileData);
  }
});

it('should return cliType bun and correct lock file for bun v1 with bun.lockb', async () => {
  const fixture = path.join(__dirname, 'fixtures', '30-bun-v1-lockb');
  const result = await scanParentDirs(fixture);
  expect(result.cliType).toEqual('bun');
  expect(result.lockfileVersion).toEqual(0);
  expect(result.lockfilePath).toEqual(path.join(fixture, 'bun.lockb'));
  expect(result.packageJsonPath).toEqual(path.join(fixture, 'package.json'));
});

it('should return cliType bun and correct lock file for bun v1 with yarn.lock file', async () => {
  const fixture = path.join(__dirname, 'fixtures', '31-bun-v1-with-yarn-lock');
  const result = await scanParentDirs(fixture);
  expect(result.cliType).toEqual('bun');
  expect(result.lockfileVersion).toEqual(0);
  expect(result.lockfilePath).toEqual(path.join(fixture, 'bun.lockb'));
  expect(result.packageJsonPath).toEqual(path.join(fixture, 'package.json'));
});

it('should return cliType bun and correct lock file for bun v1 with bun.lock', async () => {
  const fixture = path.join(__dirname, 'fixtures', '32-bun-v1-lock');
  const result = await scanParentDirs(fixture);
  expect(result.cliType).toEqual('bun');
  expect(result.lockfileVersion).toEqual(1);
  expect(result.lockfilePath).toEqual(path.join(fixture, 'bun.lock'));
  expect(result.packageJsonPath).toEqual(path.join(fixture, 'package.json'));
});

it('should return lockfileVersion 2 for a real bun.lock with lockfileVersion: 2 (Bun >= 1.4)', async () => {
  const fixture = path.join(__dirname, 'fixtures', '33-bun-v1.4-lock');
  const result = await scanParentDirs(fixture);
  expect(result.cliType).toEqual('bun');
  expect(result.lockfileVersion).toEqual(2);
  expect(result.lockfilePath).toEqual(path.join(fixture, 'bun.lock'));
  expect(result.packageJsonPath).toEqual(path.join(fixture, 'package.json'));
});

it('should return lockfileVersion 2 with npm7', async () => {
  const fixture = path.join(__dirname, 'fixtures', '20-npm-7');
  const result = await scanParentDirs(fixture);
  expect(result.cliType).toEqual('npm');
  expect(result.lockfileVersion).toEqual(2);
  expect(result.lockfilePath).toEqual(path.join(fixture, 'package-lock.json'));
  expect(result.packageJsonPath).toEqual(path.join(fixture, 'package.json'));
});

it('should return lockfileVersion with yarn 2', async () => {
  const fixture = path.join(__dirname, 'fixtures', '19-yarn-v2');
  const result = await scanParentDirs(fixture);
  expect(result.cliType).toEqual('yarn');
  expect(result.lockfileVersion).toEqual(4);
  expect(result.lockfilePath).toEqual(path.join(fixture, 'yarn.lock'));
  expect(result.packageJsonPath).toEqual(path.join(fixture, 'package.json'));
});

it('should return lockfileVersion with yarn 4', async () => {
  const fixture = path.join(__dirname, 'fixtures', '44-yarn-v4');
  const result = await scanParentDirs(fixture);
  expect(result.cliType).toEqual('yarn');
  expect(result.lockfileVersion).toEqual(8);
  expect(result.lockfilePath).toEqual(path.join(fixture, 'yarn.lock'));
  expect(result.packageJsonPath).toEqual(path.join(fixture, 'package.json'));
});

it('should return lockfileVersion with yarn 1', async () => {
  const fixture = path.join(__dirname, 'fixtures', '45-yarn-v1');
  const result = await scanParentDirs(fixture);
  expect(result.cliType).toEqual('yarn');
  expect(result.lockfileVersion).toEqual(1);
  expect(result.lockfilePath).toEqual(path.join(fixture, 'yarn.lock'));
  expect(result.packageJsonPath).toEqual(path.join(fixture, 'package.json'));
});

it('should return lockfileVersion 1 with older versions of npm', async () => {
  const fixture = path.join(__dirname, 'fixtures', '08-yarn-npm/with-npm');
  const result = await scanParentDirs(fixture);
  expect(result.cliType).toEqual('npm');
  expect(result.lockfileVersion).toEqual(1);
  expect(result.lockfilePath).toEqual(path.join(fixture, 'package-lock.json'));
  expect(result.packageJsonPath).toEqual(path.join(fixture, 'package.json'));
});

it('should detect npm Workspaces', async () => {
  const fixture = path.join(__dirname, 'fixtures', '21-npm-workspaces/a');
  const result = await scanParentDirs(fixture);
  expect(result.cliType).toEqual('npm');
  expect(result.lockfileVersion).toEqual(2);
  expect(result.lockfilePath).toEqual(
    path.join(fixture, '..', 'package-lock.json')
  );
  expect(result.packageJsonPath).toEqual(path.join(fixture, 'package.json'));
});

it('should detect pnpm without workspace', async () => {
  const fixture = path.join(__dirname, 'fixtures', '22-pnpm');
  const result = await scanParentDirs(fixture);
  expect(result.cliType).toEqual('pnpm');
  expect(result.lockfileVersion).toEqual(9);
  expect(result.lockfilePath).toEqual(path.join(fixture, 'pnpm-lock.yaml'));
  expect(result.packageJsonPath).toEqual(path.join(fixture, 'package.json'));
});

it('should detect pnpm with workspaces', async () => {
  const fixture = path.join(__dirname, 'fixtures', '23-pnpm-workspaces/c');
  const result = await scanParentDirs(fixture);
  expect(result.cliType).toEqual('pnpm');
  expect(result.lockfileVersion).toEqual(9);
  expect(result.lockfilePath).toEqual(
    path.join(fixture, '..', 'pnpm-lock.yaml')
  );
  expect(result.packageJsonPath).toEqual(path.join(fixture, 'package.json'));
});

it('should detect package.json in nested backend', async () => {
  const fixture = path.join(
    __dirname,
    '../../node/test/fixtures/18.1-nested-packagejson/backend'
  );
  const result = await scanParentDirs(fixture);
  expect(result.cliType).toEqual('pnpm');
  // There is no lockfile but this test will pick up vercel/vercel/pnpm-lock.yaml
  expect(result.lockfileVersion).toEqual(9);
  expect(result.packageJsonPath).toEqual(path.join(fixture, 'package.json'));
});

it('should detect package.json in nested frontend', async () => {
  const fixture = path.join(
    __dirname,
    '../../node/test/fixtures/18.1-nested-packagejson/frontend'
  );
  const result = await scanParentDirs(fixture);
  expect(result.cliType).toEqual('pnpm');
  // There is no lockfile but this test will pick up vercel/vercel/pnpm-lock.yaml
  expect(result.lockfileVersion).toEqual(9);
  expect(result.packageJsonPath).toEqual(path.join(fixture, 'package.json'));
});

it('should detect turborepo project supporting corepack', async () => {
  const base = path.join(
    __dirname,
    'fixtures',
    '41-turborepo-supporting-corepack-home'
  );
  const fixture = path.join(base, '/apps/web');
  const result = await scanParentDirs(fixture, true, base);
  expect(result.turboSupportsCorepackHome).toEqual(true);
});

it('should handle turborepo project with comments in turbo.json', async () => {
  const base = path.join(
    __dirname,
    'fixtures',
    '43-turborepo-with-comments-in-turbo-json'
  );
  const fixture = path.join(base, '/apps/web');
  const result = await scanParentDirs(fixture, true, base);
  expect(result.turboSupportsCorepackHome).toEqual(true);
});

it('should handle turborepo project with turbo.jsonc', async () => {
  const base = path.join(
    __dirname,
    'fixtures',
    '44-turborepo-with-turbo-jsonc'
  );
  const fixture = path.join(base, '/apps/web');
  const result = await scanParentDirs(fixture, true, base);
  expect(result.turboSupportsCorepackHome).toEqual(true);
});

it('should detect turborepo project not supporting corepack', async () => {
  const base = path.join(
    __dirname,
    'fixtures',
    '42-turborepo-not-supporting-corepack-home'
  );
  const fixture = path.join(base, '/apps/web');
  const result = await scanParentDirs(fixture, true, base);
  expect(result.turboSupportsCorepackHome).toEqual(false);
});

it('should detect non-turborepo monorepo', async () => {
  const base = path.join(__dirname, 'fixtures', '23-pnpm-workspaces');
  const fixture = path.join(base, '/c');
  const result = await scanParentDirs(fixture, true, base);
  expect(result.turboSupportsCorepackHome).toEqual(undefined);
});

it('should detect `packageManager` in npm monorepo', async () => {
  try {
    process.env.ENABLE_EXPERIMENTAL_COREPACK = '1';

    const base = path.join(__dirname, 'fixtures', '41-npm-workspaces-corepack');
    const fixture = path.join(base, 'a');
    const result = await scanParentDirs(fixture, false, base);
    expect(result.cliType).toEqual('npm');
    expect(result.packageJsonPackageManager).toEqual('npm@10.7.0');
    expect(result.lockfileVersion).toEqual(undefined);
    expect(result.packageJsonPath).toEqual(path.join(fixture, 'package.json'));
  } finally {
    delete process.env.ENABLE_EXPERIMENTAL_COREPACK;
  }
});

it('should detect `packageManager` in pnpm monorepo', async () => {
  try {
    process.env.ENABLE_EXPERIMENTAL_COREPACK = '1';
    const base = path.join(
      __dirname,
      'fixtures',
      '42-pnpm-workspaces-corepack'
    );
    const fixture = path.join(base, 'c');
    const result = await scanParentDirs(fixture, false, base);
    expect(result.cliType).toEqual('pnpm');
    expect(result.packageJsonPackageManager).toEqual('pnpm@8.3.1');
    expect(result.lockfileVersion).toEqual(undefined);
    expect(result.packageJsonPath).toEqual(path.join(fixture, 'package.json'));
  } finally {
    delete process.env.ENABLE_EXPERIMENTAL_COREPACK;
  }
});

describe('`devEngines.packageManager` support', () => {
  it('should detect cliType from a `devEngines.packageManager` object when no lockfile or `packageManager` field is present', async () => {
    const fixture = path.join(
      __dirname,
      'fixtures',
      '50-dev-engines-package-manager-object'
    );
    const result = await scanParentDirs(fixture, true, fixture);
    expect(result.cliType).toEqual('pnpm');
    expect(result.lockfileVersion).toEqual(undefined);
    expect(result.lockfilePath).toEqual(undefined);
    expect(result.packageJsonPackageManager).toEqual(undefined);
  });

  it('should detect cliType from a `devEngines.packageManager` array, using the first recognized entry', async () => {
    const fixture = path.join(
      __dirname,
      'fixtures',
      '51-dev-engines-package-manager-array'
    );
    const result = await scanParentDirs(fixture, true, fixture);
    expect(result.cliType).toEqual('pnpm');
    expect(result.lockfileVersion).toEqual(undefined);
    expect(result.lockfilePath).toEqual(undefined);
  });

  it('should ignore `devEngines.packageManager` when top-level `packageManager` is present', async () => {
    const fixture = path.join(
      __dirname,
      'fixtures',
      '52-dev-engines-package-manager-ignored-with-packagemanager'
    );
    const result = await scanParentDirs(fixture, true, fixture);
    // No lockfile and corepack is not enabled, so this matches the
    // pre-existing fallback behavior for a `packageManager` field: "npm".
    // `devEngines.packageManager` (which specifies "pnpm") must not override it.
    expect(result.cliType).toEqual('npm');
    expect(result.packageJsonPackageManager).toEqual('npm@10.7.0');
  });

  it('should fall back to the existing detection when `devEngines.packageManager.name` is unrecognized', async () => {
    const fixture = path.join(
      __dirname,
      'fixtures',
      '53-dev-engines-package-manager-unknown-name'
    );
    const result = await scanParentDirs(fixture, true, fixture);
    expect(result.cliType).toEqual('npm');
    expect(result.lockfileVersion).toEqual(undefined);
    expect(result.lockfilePath).toEqual(undefined);
  });
});

describe('findPackageJson', () => {
  it('should find package.json and return path without reading contents', async () => {
    const fixture = path.join(__dirname, 'fixtures', '20-npm-7');
    const result = await findPackageJson(fixture, false);
    expect(result.packageJsonPath).toEqual(path.join(fixture, 'package.json'));
    expect(result.packageJson).toBeUndefined();
  });

  it('should find package.json and read contents when readPackageJson is true', async () => {
    const fixture = path.join(__dirname, 'fixtures', '20-npm-7');
    const result = await findPackageJson(fixture, true);
    expect(result.packageJsonPath).toEqual(path.join(fixture, 'package.json'));
    expect(result.packageJson).toBeDefined();
    expect(result.packageJson?.name).toBeDefined();
  });

  it('should traverse up directories to find package.json', async () => {
    const base = path.join(__dirname, 'fixtures', '21-npm-workspaces');
    const fixture = path.join(base, 'a');
    const result = await findPackageJson(fixture, true);
    expect(result.packageJsonPath).toEqual(path.join(fixture, 'package.json'));
    expect(result.packageJson).toBeDefined();
  });

  it('should respect the base parameter boundary', async () => {
    const base = path.join(__dirname, 'fixtures', '23-pnpm-workspaces');
    const fixture = path.join(base, 'c');
    const result = await findPackageJson(fixture, true, base);
    expect(result.packageJsonPath).toEqual(path.join(fixture, 'package.json'));
    expect(result.packageJson).toBeDefined();
  });

  it('should return undefined when no package.json is found', async () => {
    // Use a directory that definitely has no package.json
    const result = await findPackageJson('/tmp', false, '/tmp');
    expect(result.packageJsonPath).toBeUndefined();
    expect(result.packageJson).toBeUndefined();
  });
});

describe('rename', () => {
  it('should rename keys of files map', () => {
    const before: Files = {};
    const toUpper = (s: string) => s.toUpperCase();

    for (let i = 97; i <= 122; i++) {
      const key = String.fromCharCode(i);
      before[key] = new FileBlob({ contentType: 'text/plain', data: key });
    }

    const after = rename(before, toUpper);
    expect(Object.keys(after)).toEqual('ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''));
  });
});
