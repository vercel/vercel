import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { FileBlob, Lambda, Prerender } from '@vercel/build-utils';
import { onPrerenderRoute, RenderingMode } from '../../src/utils';

type OnPrerenderRouteArgs = Parameters<typeof onPrerenderRoute>[0];

describe('onPrerenderRoute() with PPR chain headers', () => {
  let appDir: string;

  beforeEach(async () => {
    appDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'next-ppr-chain-lambda-lookup-')
    );
    // Build output for a `'use cache'` page under `cacheComponents`.
    await fs.writeFile(path.join(appDir, 'foo.html'), '<html>foo</html>');
    await fs.writeFile(
      path.join(appDir, 'foo.meta'),
      JSON.stringify({ headers: {}, postponed: '' })
    );
    await fs.writeFile(path.join(appDir, 'foo.rsc'), 'rsc');
    await fs.writeFile(path.join(appDir, 'foo.prefetch.rsc'), 'prefetch');
  });

  afterEach(async () => {
    await fs.remove(appDir);
  });

  // https://github.com/vercel/vercel/issues/16364
  it('finds the lambda for a PARTIALLY_STATIC route when routes-manifest has ppr.chain.headers', async () => {
    const lambda = new Lambda({
      files: { 'index.js': new FileBlob({ data: '' }) },
      handler: 'index.js',
      runtime: 'nodejs22.x',
    });

    const prerenderManifest = {
      version: 4,
      bypassToken: 'a'.repeat(32),
      omittedRoutes: {},
      fallbackRoutes: {},
      blockingFallbackRoutes: {},
      notFoundRoutes: [],
      isLocalePrefixed: false,
      staticRoutes: {
        '/foo': {
          initialRevalidate: 900,
          initialExpire: undefined,
          srcRoute: '/foo',
          dataRoute: '/foo.rsc',
          prefetchDataRoute: '/foo.prefetch.rsc',
          renderingMode: RenderingMode.PARTIALLY_STATIC,
          allowHeader: [],
          experimentalBypassFor: undefined,
          initialHeaders: undefined,
          initialStatus: undefined,
        },
      },
    } as unknown as OnPrerenderRouteArgs['prerenderManifest'];

    const routesManifest = {
      version: 3,
      pages404: true,
      basePath: '',
      redirects: [],
      headers: [],
      rewrites: [],
      dynamicRoutes: [],
      dataRoutes: [],
      ppr: { chain: { headers: { 'next-resume': '1' } } },
      rsc: {
        header: 'RSC',
        varyHeader: 'RSC, Next-Router-State-Tree, Next-Router-Prefetch',
        prefetchHeader: 'Next-Router-Prefetch',
        didPostponeHeader: 'x-nextjs-postponed',
        contentTypeHeader: 'text/x-component',
        suffix: '.rsc',
        prefetchSuffix: '.prefetch.rsc',
      },
    } as unknown as NonNullable<OnPrerenderRouteArgs['routesManifest']>;

    const prerenders: OnPrerenderRouteArgs['prerenders'] = {};

    await onPrerenderRoute({
      appDir,
      pagesDir: path.join(appDir, 'pages'),
      hasPages404: true,
      // `path.dirname('package.json')` for a project at the repo root.
      entryDirectory: '.',
      prerenderManifest,
      isSharedLambdas: false,
      isServerMode: true,
      canUsePreviewMode: true,
      nextVersion: '16.3.3',
      // server-build.ts registers the PPR page lambda under its output name.
      lambdas: { foo: lambda },
      // With `ppr.chain.headers`, server-build.ts does not create any
      // postpone-resume streaming lambda paths.
      experimentalStreamingLambdaPaths: new Map(),
      prerenders,
      pageLambdaMap: {},
      routesManifest,
      isCorrectNotFoundRoutes: true,
      isEmptyAllowQueryForPrendered: true,
      isAppPPREnabled: true,
      isAppClientSegmentCacheEnabled: false,
      isAppClientParamParsingEnabled: false,
      appPathnameFilesMap: new Map(),
    })('/foo', {});

    const page = prerenders['foo'];
    expect(page).toBeInstanceOf(Prerender);
    expect((page as Prerender).lambda).toBe(lambda);
    expect((page as Prerender).chain).toEqual({
      outputPath: 'foo',
      headers: { 'next-resume': '1' },
    });
    expect((page as Prerender).experimentalStreamingLambdaPath).toBeUndefined();

    const prefetch = prerenders['foo.prefetch.rsc'];
    expect(prefetch).toBeInstanceOf(Prerender);
    expect((prefetch as Prerender).lambda).toBe(lambda);
  });
});
