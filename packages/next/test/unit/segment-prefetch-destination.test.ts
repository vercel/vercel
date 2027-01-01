import { getDynamicRoutes } from '../../src/utils';

type GetDynamicRoutesArgs = Parameters<typeof getDynamicRoutes>[0];

function makeRoutesManifest(prefetchSegmentDataRoute: {
  source: string;
  destination: string;
  routeKeys?: Record<string, string>;
}) {
  return {
    version: 3,
    pages404: true,
    basePath: '',
    redirects: [],
    headers: [],
    dynamicRoutes: [
      {
        page: '/a/[host]',
        regex: '^/a/([^/]+?)(?:/)?$',
        namedRegex: '^/a/(?<nxtPhost>[^/]+?)(?:/)?$',
        routeKeys: { nxtPhost: 'nxtPhost' },
        prefetchSegmentDataRoutes: [prefetchSegmentDataRoute],
      },
    ],
    dataRoutes: [],
  } as unknown as NonNullable<GetDynamicRoutesArgs['routesManifest']>;
}

const emptyPrerenderManifest = {
  bypassToken: null,
  staticRoutes: {},
  blockingFallbackRoutes: {},
  fallbackRoutes: {},
  omittedRoutes: {},
  notFoundRoutes: [],
} as unknown as GetDynamicRoutesArgs['prerenderManifest'];

async function getSegmentRoutes({
  destination,
  isDev = false,
  entryDirectory = '',
}: {
  destination: string;
  isDev?: boolean;
  entryDirectory?: string;
}) {
  const routesManifest = makeRoutesManifest({
    source:
      '^/a/(?<nxtPhost>[^/]+?)\\.segments/a/\\$d\\$host(?<segment>/__PAGE__\\.segment\\.rsc|\\.segment\\.rsc)(?:/)?$',
    destination,
    routeKeys: { nxtPhost: 'nxtPhost' },
  });

  return getDynamicRoutes({
    entryPath: '',
    entryDirectory,
    dynamicPages: [],
    isDev,
    routesManifest,
    isAppPPREnabled: false,
    isAppClientSegmentCacheEnabled: true,
    isAppClientParamParsingEnabled: false,
    prerenderManifest: emptyPrerenderManifest,
  });
}

describe('getDynamicRoutes segment prefetch destinations', () => {
  it('encodes the dynamic segment marker for [host] so $host is not expanded', async () => {
    const routes = await getSegmentRoutes({
      destination: '/a/[host].segments/a/$d$host$segment',
    });
    const segmentRoute = routes.find(route =>
      route.dest?.startsWith('/a/[host].segments/a/')
    );

    expect(segmentRoute?.dest).toBe(
      '/a/[host].segments/a/%24d%24host$segment?nxtPhost=$nxtPhost'
    );
  });

  it('encodes the dynamic segment marker for [wildcard] so $wildcard is not expanded', async () => {
    const routes = await getSegmentRoutes({
      destination: '/c/[wildcard].segments/c/$d$wildcard$segment',
    });
    const segmentRoute = routes.find(route =>
      route.dest?.startsWith('/c/[wildcard].segments/c/')
    );

    expect(segmentRoute?.dest).toBe(
      '/c/[wildcard].segments/c/%24d%24wildcard$segment?nxtPhost=$nxtPhost'
    );
  });

  it('encodes markers for other dynamic segment names and param types', async () => {
    const routes = await getSegmentRoutes({
      destination: '/b/[address].segments/b/$d$address$segment',
    });
    const segmentRoute = routes.find(route =>
      route.dest?.startsWith('/b/[address].segments/b/')
    );

    expect(segmentRoute?.dest).toBe(
      '/b/[address].segments/b/%24d%24address$segment?nxtPhost=$nxtPhost'
    );

    const catchAllRoutes = await getSegmentRoutes({
      destination: '/a/[...host].segments/a/$c$host$segment',
    });
    const catchAllRoute = catchAllRoutes.find(route =>
      route.dest?.startsWith('/a/[...host].segments/a/')
    );

    expect(catchAllRoute?.dest).toBe(
      '/a/[...host].segments/a/%24c%24host$segment?nxtPhost=$nxtPhost'
    );
  });

  it('applies the entry directory prefix and keeps raw destinations in dev mode', async () => {
    const prodRoutes = await getSegmentRoutes({
      destination: '/a/[host].segments/a/$d$host$segment',
      entryDirectory: 'root',
    });
    const prodSegmentRoute = prodRoutes.find(route =>
      route.dest?.startsWith('/root/a/[host].segments/a/')
    );

    expect(prodSegmentRoute?.dest).toBe(
      '/root/a/[host].segments/a/%24d%24host$segment?nxtPhost=$nxtPhost'
    );

    const devRoutes = await getSegmentRoutes({
      destination: '/a/[host].segments/a/$d$host$segment',
      isDev: true,
    });
    const devSegmentRoute = devRoutes.find(route =>
      route.dest?.startsWith('/a/[host].segments/a/')
    );

    expect(devSegmentRoute?.dest).toBe(
      '/a/[host].segments/a/%24d%24host$segment?nxtPhost=$nxtPhost'
    );
  });
});
