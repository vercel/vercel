import type { RouteWithSrc } from '@vercel/routing-utils';
import { localizeDynamicRoutes } from '../../src/utils';

type LocalizeArgs = Parameters<typeof localizeDynamicRoutes>;

describe('localizeDynamicRoutes() with pages i18n and the app router', () => {
  // https://github.com/vercel/vercel/issues/9827
  it('does not locale-prefix app router destinations so they are not served the locale 404', () => {
    const routesManifest = {
      version: 3,
      pages404: true,
      basePath: '',
      redirects: [],
      headers: [],
      dynamicRoutes: [],
      dataRoutes: [],
      i18n: {
        locales: ['en', 'fr'],
        defaultLocale: 'en',
      },
    } as unknown as NonNullable<LocalizeArgs[5]>;

    const prerenderManifest = {
      bypassToken: null,
      staticRoutes: {},
      blockingFallbackRoutes: {},
      fallbackRoutes: {},
      omittedRoutes: {},
      notFoundRoutes: [],
      isLocalePrefixed: true,
    } as unknown as LocalizeArgs[4];

    const dynamicRoutes: RouteWithSrc[] = [
      // app/dynamic/[slug]/page.js
      {
        src: '^/dynamic/([^/]+?)(?:/)?$',
        dest: '/dynamic/[slug]?nxtPslug=$1',
        check: true,
      },
      // pages/blog/[slug].js
      {
        src: '^/blog/([^/]+?)(?:/)?$',
        dest: '/blog/[slug]?nxtPslug=$1',
        check: true,
      },
    ];

    // Maps app router pathnames to their app path (see server-build.ts).
    const inversedAppPathManifest = {
      '/dynamic/[slug]': '/dynamic/[slug]/page',
    };

    const [appRoute, pagesRoute] = localizeDynamicRoutes(
      dynamicRoutes,
      '',
      '',
      {},
      prerenderManifest,
      routesManifest,
      true,
      true,
      inversedAppPathManifest
    );

    // Both routes accept an optional locale prefix in the request path.
    expect(appRoute.src).toBe(
      '^[/]?(?<nextLocale>en|fr)?/dynamic/([^/]+?)(?:/)?$'
    );
    expect(pagesRoute.src).toBe(
      '^[/]?(?<nextLocale>en|fr)?/blog/([^/]+?)(?:/)?$'
    );

    // App router output is not locale-prefixed, so its destination must not
    // be rewritten to `/$nextLocale/...` (which would only match the 404).
    expect(appRoute.dest).toBe('/dynamic/[slug]?nxtPslug=$1');
    expect(appRoute.dest).not.toContain('$nextLocale');

    // Pages router output still gets the locale prefix.
    expect(pagesRoute.dest).toBe('/$nextLocale/blog/[slug]?nxtPslug=$1');
  });
});
