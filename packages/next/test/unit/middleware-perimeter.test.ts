import { describe, expect, it } from 'vitest';
import { getMiddlewareBundle } from '../../src/utils';
import { genDir } from '../utils';

const perimeter = 'pmtr_0123456789abcdefghijklmnopqr';

function edgeFunction(name: string, page: string) {
  return {
    env: [],
    files: [],
    name,
    page,
    matchers: [{ regexp: `^${page}$` }],
  };
}

async function bundle({
  files,
  functions,
  manifest,
}: {
  files: Record<string, string>;
  functions: Record<string, { perimeter?: string; maxDuration?: number }>;
  manifest: {
    middleware?: Record<string, ReturnType<typeof edgeFunction>>;
    functions?: Record<string, ReturnType<typeof edgeFunction>>;
  };
}) {
  const dir = await genDir({
    ...files,
    '.next/server/middleware-manifest.json': JSON.stringify({
      version: 3,
      sortedMiddleware: Object.keys(manifest.middleware ?? {}),
      middleware: manifest.middleware ?? {},
      functions: manifest.functions ?? {},
    }),
  });
  return getMiddlewareBundle({
    config: { functions },
    entryPath: dir,
    outputDirectory: '.next',
    routesManifest: {
      version: 4,
      dynamicRoutes: [],
      pages404: false,
      redirects: [],
      rewrites: [],
      staticRoutes: [],
    },
    isCorrectMiddlewareOrder: true,
    prerenderBypassToken: '',
    nextVersion: '15.0.0',
    appPathRoutesManifest: {},
  });
}

describe('getMiddlewareBundle perimeter', () => {
  it('keeps the perimeter on a Pages Router Edge route', async () => {
    const result = await bundle({
      files: { 'pages/api/edge.ts': '' },
      functions: { 'pages/api/edge.ts': { perimeter } },
      manifest: {
        functions: {
          '/api/edge': edgeFunction('pages/api/edge', '/api/edge'),
        },
      },
    });

    expect(result.edgeFunctions['api/edge'].perimeter).toBe(perimeter);
  });

  it('keeps the perimeter on an App Router Edge route in a route group', async () => {
    const result = await bundle({
      files: { 'app/(private)/edge/page.tsx': '' },
      functions: { 'app/(private)/**/*.tsx': { perimeter } },
      manifest: {
        functions: {
          '/(private)/edge/page': edgeFunction(
            'app/(private)/edge/page',
            '/(private)/edge/page'
          ),
        },
      },
    });

    expect(Object.values(result.edgeFunctions)[0].perimeter).toBe(perimeter);
  });

  it('keeps the perimeter on Edge middleware', async () => {
    const result = await bundle({
      files: { 'middleware.ts': '' },
      functions: { 'middleware.ts': { perimeter } },
      manifest: {
        middleware: { '/': edgeFunction('middleware', '/') },
      },
    });

    expect(result.edgeFunctions.middleware.perimeter).toBe(perimeter);
  });

  it('uses the first matching functions entry', async () => {
    const result = await bundle({
      files: { 'pages/api/edge.ts': '' },
      functions: {
        'pages/api/edge.ts': { maxDuration: 30 },
        'pages/api/*.ts': { perimeter },
      },
      manifest: {
        functions: {
          '/api/edge': edgeFunction('pages/api/edge', '/api/edge'),
        },
      },
    });

    expect(result.edgeFunctions['api/edge'].perimeter).toBeUndefined();
  });

  describe('with Pages and App Router sources that share a path', () => {
    const otherPerimeter = 'pmtr_abcdefghijklmnopqr0123456789';

    async function bundleBothRouters(
      functions: Record<string, { perimeter?: string }>
    ) {
      const result = await bundle({
        files: { 'pages/shop/page.tsx': '', 'app/shop/page.tsx': '' },
        functions,
        manifest: {
          functions: {
            '/shop/page': edgeFunction('pages/shop/page', '/shop/page'),
            '/shop': edgeFunction('app/shop/page', '/shop'),
          },
        },
      });
      return {
        app: result.edgeFunctions['app/shop'].perimeter,
        pages: result.edgeFunctions['shop/page'].perimeter,
      };
    }

    it('keeps the perimeter set only on the App Router source', async () => {
      await expect(
        bundleBothRouters({ 'app/shop/page.tsx': { perimeter } })
      ).resolves.toEqual({ app: perimeter, pages: undefined });
    });

    it('keeps the perimeter set only on the Pages Router source', async () => {
      await expect(
        bundleBothRouters({ 'pages/shop/page.tsx': { perimeter } })
      ).resolves.toEqual({ app: undefined, pages: perimeter });
    });

    it('keeps a separate perimeter for each router', async () => {
      await expect(
        bundleBothRouters({
          'app/shop/page.tsx': { perimeter },
          'pages/shop/page.tsx': { perimeter: otherPerimeter },
        })
      ).resolves.toEqual({ app: perimeter, pages: otherPerimeter });
    });
  });

  it('does not set a perimeter when only other functions set one', async () => {
    const result = await bundle({
      files: { 'pages/api/edge.ts': '', 'pages/api/private.ts': '' },
      functions: { 'pages/api/private.ts': { perimeter } },
      manifest: {
        functions: {
          '/api/edge': edgeFunction('pages/api/edge', '/api/edge'),
        },
      },
    });

    expect(result.edgeFunctions['api/edge'].perimeter).toBeUndefined();
  });
});
