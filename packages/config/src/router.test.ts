import { describe, it, expect, beforeEach } from 'vitest';
import {
  createRoutes,
  Router,
  deploymentEnv,
  matchers,
  type Route,
} from './router';

const { header, cookie, query, host } = matchers;
import { cacheHeader } from 'pretty-cache-header';

describe('Router', () => {
  let router: Router;

  beforeEach(() => {
    router = createRoutes();
  });

  describe('rewrite', () => {
    it('should add a rewrite rule', () => {
      const rewrite = router.rewrite('/api/(.*)', '/legacy-api/$1');
      expect(rewrite).toEqual({
        source: '/api/(.*)',
        destination: '/legacy-api/$1',
      });
    });

    it('should return rewrite without transforms', () => {
      const rewrite = router.rewrite('/api/(.*)', '/legacy-api/$1');
      expect(rewrite).toHaveProperty('source');
      expect(rewrite).toHaveProperty('destination');
      expect(rewrite).not.toHaveProperty('transforms');
    });

    it('should add a rewrite rule with conditions', () => {
      const rewrite = router.rewrite('/api/(.*)', '/legacy-api/$1', {
        has: [{ type: 'header', key: 'X-Custom' }],
        missing: [{ type: 'cookie', key: 'auth' }],
      });
      expect(rewrite).toEqual({
        source: '/api/(.*)',
        destination: '/legacy-api/$1',
        has: [{ type: 'header', key: 'X-Custom' }],
        missing: [{ type: 'cookie', key: 'auth' }],
      });
    });

    it('should add a rewrite rule with respectOriginCacheControl: false', () => {
      const rewrite = router.rewrite(
        '/external/(.*)',
        'https://external-api.example.com/$1',
        {
          respectOriginCacheControl: false,
        }
      );
      expect(rewrite).toEqual({
        source: '/external/(.*)',
        destination: 'https://external-api.example.com/$1',
        respectOriginCacheControl: false,
      });
    });

    it('should add a rewrite rule with respectOriginCacheControl: true', () => {
      const rewrite = router.rewrite(
        '/external/(.*)',
        'https://external-api.example.com/$1',
        {
          respectOriginCacheControl: true,
        }
      );
      expect(rewrite).toEqual({
        source: '/external/(.*)',
        destination: 'https://external-api.example.com/$1',
        respectOriginCacheControl: true,
      });
    });

    it('should not include respectOriginCacheControl when not specified', () => {
      const rewrite = router.rewrite('/api/(.*)', '/legacy-api/$1');
      expect(rewrite).not.toHaveProperty('respectOriginCacheControl');
    });

    it('should return Rewrite type for simple rewrites', () => {
      const rewrite = router.rewrite('/api/(.*)', '/legacy-api/$1');
      expect(rewrite).toHaveProperty('source');
      expect(rewrite).toHaveProperty('destination');
    });

    it('should return Rewrite type when destination has env vars', () => {
      const rewrite = router.rewrite(
        '/api/:path*',
        `https://${deploymentEnv('API_HOST')}/:path*`
      );
      expect(rewrite).toEqual({
        source: '/api/:path*',
        destination: 'https://$API_HOST/:path*',
        env: ['API_HOST'],
      });
    });

    it('should not treat a named condition capture as an env var', () => {
      const rewrite = router.rewrite('/api/(.*)', '/x?token=$USER_TOKEN', {
        has: [header('x-token', '^(?<USER_TOKEN>.+)$')],
      });
      expect(rewrite).toEqual({
        source: '/api/(.*)',
        destination: '/x?token=$USER_TOKEN',
        has: [header('x-token', '^(?<USER_TOKEN>.+)$')],
      });
    });

    it('should not treat an inline named group in source as an env var', () => {
      const simple = router.rewrite(
        '/r/((?<SESSION>[^/]+))',
        'https://x.example/?s=$SESSION'
      );
      expect(simple).not.toHaveProperty('env');

      const withTransforms = router.rewrite(
        '/r/:id((?<SESSION>[^/]+))',
        `https://${deploymentEnv('API_HOST')}/?s=$SESSION`,
        {
          responseHeaders: {
            'x-session': '$SESSION',
            'x-combined': ['$SESSION', deploymentEnv('API_KEY')],
          },
        }
      ) as Route;
      expect(withTransforms.env).toEqual(['API_HOST']);
      expect(withTransforms.transforms?.[0].env).toBeUndefined();
      expect(withTransforms.transforms?.[1].env).toEqual(['API_KEY']);
    });

    it('should exclude has captures from both route.env and transform.env in callback form', () => {
      let receivedKeys: string[] = [];
      const route = router.rewrite(
        '/r/:id((?<SESSION>[^/]+))',
        `https://${deploymentEnv('API_HOST')}/?s=$SESSION&t=$TOKEN`,
        params => {
          receivedKeys = Object.keys(params);
          return {
            has: [header('x-token', '^(?<TOKEN>.+)$')],
            requestHeaders: {
              'x-token': '$TOKEN',
              authorization: `Bearer ${deploymentEnv('API_KEY')}`,
            },
          };
        }
      ) as Route;
      expect(receivedKeys).toEqual(['id']);
      expect(route.env).toEqual(['API_HOST']);
      expect(route.transforms?.[0].env).toBeUndefined();
      expect(route.transforms?.[1].env).toEqual(['API_KEY']);
    });
  });

  describe('redirect', () => {
    it('should return a redirect rule', () => {
      const redirect = router.redirect('/old-path', '/new-path');
      expect(redirect).toEqual({
        source: '/old-path',
        destination: '/new-path',
      });
    });

    it('should return a permanent redirect', () => {
      const redirect = router.redirect('/old-path', '/new-path', {
        permanent: true,
      });
      expect(redirect).toEqual({
        source: '/old-path',
        destination: '/new-path',
        permanent: true,
      });
    });

    it('should return a redirect with custom status code', () => {
      const redirect = router.redirect('/old-path', '/new-path', {
        statusCode: 301,
      });
      expect(redirect).toEqual({
        source: '/old-path',
        destination: '/new-path',
        statusCode: 301,
      });
    });

    it('should return Redirect type when destination has env vars', () => {
      const redirect = router.redirect(
        '/old/:path*',
        `https://${deploymentEnv('NEW_HOST')}/:path*`
      );
      expect(redirect).toEqual({
        source: '/old/:path*',
        destination: 'https://$NEW_HOST/:path*',
        env: ['NEW_HOST'],
      });
    });

    it('should echo a condition capture, not a same-named env var', () => {
      const redirect = router.redirect('/login/:id', '/app?session=$SESSION', {
        has: [header('x-session', '^(?<SESSION>.+)$')],
      });
      expect(redirect).toEqual({
        source: '/login/:id',
        destination: '/app?session=$SESSION',
        has: [header('x-session', '^(?<SESSION>.+)$')],
      });
    });

    it('should exclude a capture named by both path and has condition without throwing', () => {
      const redirect = router.redirect(
        '/login/:SESSION',
        `https://${deploymentEnv('APP_HOST')}/app?session=$SESSION`,
        {
          has: [header('x-session', '^(?<SESSION>.+)$')],
        }
      );
      expect(redirect).toEqual({
        source: '/login/:SESSION',
        destination: 'https://$APP_HOST/app?session=$SESSION',
        has: [header('x-session', '^(?<SESSION>.+)$')],
        env: ['APP_HOST'],
      });
    });

    it('should not treat an object-form condition capture as an env var', () => {
      const redirect = router.redirect('/login', '/app?session=$SESSION', {
        has: [header('x-session', { re: '^(?<SESSION>.+)$' })],
      });
      expect(redirect).not.toHaveProperty('env');
    });

    it('should not treat a value-less condition key as an env var', () => {
      const withQuery = router.redirect('/login', '/app?s=$SESSION', {
        has: [query('SESSION')],
      });
      expect(withQuery).not.toHaveProperty('env');

      const withCookie = router.redirect('/login', '/app?s=$SESSION', {
        has: [cookie('SESSION')],
      });
      expect(withCookie).not.toHaveProperty('env');
    });

    it('should not treat PCRE named-group syntaxes or host captures in has as env vars', () => {
      const pythonStyle = router.redirect('/login', '/app?s=$SESSION', {
        has: [header('x-session', '^(?P<SESSION>.+)$')],
      });
      expect(pythonStyle).not.toHaveProperty('env');

      const quoteStyle = router.redirect('/login', '/app?s=$SESSION', {
        has: [header('x-session', { re: "^(?'SESSION'.+)$" })],
      });
      expect(quoteStyle).not.toHaveProperty('env');

      const hostCapture = router.redirect('/login', '/app?sub=$SUBDOMAIN', {
        has: [host('^(?<SUBDOMAIN>[^.]+)\\.example\\.com$')],
      });
      expect(hostCapture).not.toHaveProperty('env');
    });

    it('should not treat an inline named group in source as an env var', () => {
      const simple = router.redirect(
        '/r/:p((?<SESSION>[^/]+))',
        '/app?s=$SESSION'
      );
      expect(simple).not.toHaveProperty('env');

      const withHeaders = router.redirect(
        '/r/:p((?<SESSION>[^/]+))',
        `https://${deploymentEnv('APP_HOST')}/app?s=$SESSION&t=$TOKEN`,
        {
          has: [header('x-token', '^(?<TOKEN>.+)$')],
          requestHeaders: {
            'x-session': '$SESSION',
            'x-token': '$TOKEN',
            authorization: `Bearer ${deploymentEnv('API_KEY')}`,
          },
        }
      ) as Route;
      expect(withHeaders.env).toEqual(['APP_HOST']);
      expect(withHeaders.transforms?.[0].env).toBeUndefined();
      expect(withHeaders.transforms?.[1].env).toBeUndefined();
      expect(withHeaders.transforms?.[2].env).toEqual(['API_KEY']);
    });

    it('should still extract env var when a missing condition has a matching key or named group', () => {
      const withMissingKey = router.redirect(
        '/login',
        `https://${deploymentEnv('API_HOST')}/auth`,
        {
          missing: [query('API_HOST')],
        }
      );
      expect(withMissingKey.env).toEqual(['API_HOST']);

      const withMissingRegex = router.redirect(
        '/login',
        `https://${deploymentEnv('API_HOST')}/auth`,
        {
          missing: [header('x-host', '^(?<API_HOST>.+)$')],
        }
      );
      expect(withMissingRegex.env).toEqual(['API_HOST']);
    });

    it('should still extract env var when a has condition has an empty string value', () => {
      const redirect = router.redirect(
        '/login',
        `https://${deploymentEnv('SESSION')}/auth`,
        {
          has: [query('SESSION', '')],
        }
      );
      expect(redirect.env).toEqual(['SESSION']);
    });

    it('should allow a shared capture name that is never referenced', () => {
      const redirect = router.redirect('/users/:id', 'https://$API_HOST/u', {
        has: [header('x', '(?<id>.+)')],
      });
      expect(redirect).toMatchObject({ env: ['API_HOST'] });
    });
  });

  describe('header', () => {
    it('should return a header rule', () => {
      const headerRule = router.header('/api/(.*)', [
        { key: 'X-Custom', value: 'test' },
      ]);
      expect(headerRule).toEqual({
        source: '/api/(.*)',
        headers: [{ key: 'X-Custom', value: 'test' }],
      });
    });

    it('should return multiple headers', () => {
      const headerRule = router.header('/api/(.*)', [
        { key: 'X-Custom1', value: 'test1' },
        { key: 'X-Custom2', value: 'test2' },
      ]);
      expect(headerRule.headers).toHaveLength(2);
    });
  });

  describe('cacheControl', () => {
    it('should return a cache control header', () => {
      const headerRule = router.cacheControl('/static/(.*)', {
        public: true,
        maxAge: '1 week',
        staleWhileRevalidate: '1year',
      });
      expect(headerRule.headers[0].key).toBe('Cache-Control');
      expect(headerRule.headers[0].value).toBe(
        cacheHeader({
          public: true,
          maxAge: '1 week',
          staleWhileRevalidate: '1year',
        })
      );
    });
  });

  describe('input validation', () => {
    it('should throw error for invalid source pattern', () => {
      expect(() => router.rewrite('[invalid-regex', '/dest')).toThrow();
    });

    it('should throw error for invalid cron schedule', () => {
      expect(() => router.cron('/path', 'invalid-cron')).toThrow();
    });

    it('should throw error for negative lookahead without group', () => {
      expect(() =>
        router.rewrite('/feedback/(?!general)', '/api/feedback/general')
      ).toThrow(
        'Invalid path-to-regexp pattern: Negative lookaheads must be wrapped in a group'
      );
    });

    it('should throw error for wildcard pattern', () => {
      expect(() =>
        router.header('/*', [{ key: 'X-Custom', value: 'test' }])
      ).toThrow(
        "Invalid path-to-regexp pattern: Use '(.*)' instead of '*' for wildcards"
      );
    });

    it('should accept negative lookahead with group', () => {
      expect(() =>
        router.rewrite('/feedback/((?!general).*)', '/api/feedback/general')
      ).not.toThrow();
    });
  });

  describe('helper functions', () => {
    it('deploymentEnv() should return $ prefixed string', () => {
      expect(deploymentEnv('BEARER_TOKEN')).toBe('$BEARER_TOKEN');
      expect(deploymentEnv('API_KEY')).toBe('$API_KEY');
    });
  });

  describe('condition helpers', () => {
    describe('header()', () => {
      it('should create a presence-only condition', () => {
        expect(header('x-admin-token')).toEqual({
          type: 'header',
          key: 'x-admin-token',
        });
      });

      it('should create a regex value condition', () => {
        expect(header('accept', '(.*)text/markdown(.*)')).toEqual({
          type: 'header',
          key: 'accept',
          value: '(.*)text/markdown(.*)',
        });
      });

      it('should create an operator-based condition', () => {
        expect(header('x-user-role', { inc: ['admin', 'moderator'] })).toEqual({
          type: 'header',
          key: 'x-user-role',
          value: { inc: ['admin', 'moderator'] },
        });
      });

      it('should support all operator types', () => {
        expect(header('x-version', { eq: 2 })).toEqual({
          type: 'header',
          key: 'x-version',
          value: { eq: 2 },
        });
        expect(header('x-version', { neq: 'beta' })).toEqual({
          type: 'header',
          key: 'x-version',
          value: { neq: 'beta' },
        });
        expect(header('x-version', { gte: 2 })).toEqual({
          type: 'header',
          key: 'x-version',
          value: { gte: 2 },
        });
        expect(header('x-version', { gt: 1 })).toEqual({
          type: 'header',
          key: 'x-version',
          value: { gt: 1 },
        });
        expect(header('x-version', { lt: 5 })).toEqual({
          type: 'header',
          key: 'x-version',
          value: { lt: 5 },
        });
        expect(header('x-version', { lte: 5 })).toEqual({
          type: 'header',
          key: 'x-version',
          value: { lte: 5 },
        });
        expect(header('x-auth', { pre: 'Bearer ' })).toEqual({
          type: 'header',
          key: 'x-auth',
          value: { pre: 'Bearer ' },
        });
        expect(header('x-auth', { suf: '-token' })).toEqual({
          type: 'header',
          key: 'x-auth',
          value: { suf: '-token' },
        });
        expect(header('x-role', { ninc: ['guest'] })).toEqual({
          type: 'header',
          key: 'x-role',
          value: { ninc: ['guest'] },
        });
      });
    });

    describe('cookie()', () => {
      it('should create a presence-only condition', () => {
        expect(cookie('session')).toEqual({
          type: 'cookie',
          key: 'session',
        });
      });

      it('should create a regex value condition', () => {
        expect(cookie('theme', 'dark|light')).toEqual({
          type: 'cookie',
          key: 'theme',
          value: 'dark|light',
        });
      });

      it('should create an operator-based condition', () => {
        expect(cookie('session', { pre: 'secure-' })).toEqual({
          type: 'cookie',
          key: 'session',
          value: { pre: 'secure-' },
        });
      });
    });

    describe('query()', () => {
      it('should create a presence-only condition', () => {
        expect(query('debug')).toEqual({
          type: 'query',
          key: 'debug',
        });
      });

      it('should create a regex value condition', () => {
        expect(query('format', 'markdown')).toEqual({
          type: 'query',
          key: 'format',
          value: 'markdown',
        });
      });

      it('should create an operator-based condition', () => {
        expect(query('page', { gte: 1 })).toEqual({
          type: 'query',
          key: 'page',
          value: { gte: 1 },
        });
      });
    });

    describe('host()', () => {
      it('should create a host value condition', () => {
        expect(host('example.com')).toEqual({
          type: 'host',
          value: 'example.com',
        });
      });

      it('should create a host operator condition', () => {
        expect(host({ suf: '.example.com' })).toEqual({
          type: 'host',
          value: { suf: '.example.com' },
        });
      });
    });

    describe('end-to-end with router', () => {
      it('should work in rewrite has/missing arrays', () => {
        const rewrite = router.rewrite(
          '/admin/(.*)',
          'https://admin.backend.com/$1',
          {
            has: [
              header('x-user-role', { inc: ['admin', 'moderator'] }),
              cookie('session', { pre: 'secure-' }),
            ],
            missing: [header('x-legacy-auth')],
          }
        );
        expect(rewrite).toEqual({
          source: '/admin/(.*)',
          destination: 'https://admin.backend.com/$1',
          has: [
            {
              type: 'header',
              key: 'x-user-role',
              value: { inc: ['admin', 'moderator'] },
            },
            { type: 'cookie', key: 'session', value: { pre: 'secure-' } },
          ],
          missing: [{ type: 'header', key: 'x-legacy-auth' }],
        });
      });

      it('should mix helpers with raw Condition objects', () => {
        const rewrite = router.rewrite('/api/(.*)', 'https://backend.com/$1', {
          has: [
            header('authorization', { pre: 'Bearer ' }),
            { type: 'header', key: 'x-api-version', value: { gte: 2 } },
          ],
        });
        expect(rewrite).toEqual({
          source: '/api/(.*)',
          destination: 'https://backend.com/$1',
          has: [
            { type: 'header', key: 'authorization', value: { pre: 'Bearer ' } },
            { type: 'header', key: 'x-api-version', value: { gte: 2 } },
          ],
        });
      });
    });
  });

  describe('rewrite with transforms', () => {
    it('should return Route with transforms and extract env vars', () => {
      const route = router.rewrite(
        '/users/:userId',
        'https://api.example.com/users/$1',
        ({ userId }) => ({
          requestHeaders: {
            'x-user-id': userId,
            authorization: `Bearer ${deploymentEnv('API_TOKEN')}`,
          },
        })
      );

      expect(route).toMatchObject({
        src: '^\\/users(?:\\/([^\\/]+?))$',
        dest: 'https://api.example.com/users/$1',
        transforms: [
          {
            type: 'request.headers',
            op: 'set',
            target: { key: 'x-user-id' },
            args: '$userId',
          },
          {
            type: 'request.headers',
            op: 'set',
            target: { key: 'authorization' },
            args: 'Bearer $API_TOKEN',
            env: ['API_TOKEN'],
          },
        ],
      });
    });

    it('should accept object syntax for transforms without path params', () => {
      const route = router.rewrite(
        '/api/(.*)',
        'https://backend.example.com/$1',
        {
          requestHeaders: {
            authorization: deploymentEnv('API_KEY'),
            'x-region': deploymentEnv('REGION'),
          },
        }
      );

      expect(route.transforms[0].env).toEqual(['API_KEY']);
      expect(route.transforms[1].env).toEqual(['REGION']);
    });

    it('should include respectOriginCacheControl in route with transforms', () => {
      const route = router.rewrite(
        '/api/(.*)',
        'https://backend.example.com/$1',
        {
          requestHeaders: {
            authorization: deploymentEnv('API_KEY'),
          },
          respectOriginCacheControl: false,
        }
      );

      expect(route).toMatchObject({
        src: '^\\/api(?:\\/(.*))$',
        dest: 'https://backend.example.com/$1',
        respectOriginCacheControl: false,
      });
    });

    it('should compile request path parameters', () => {
      const route = router.rewrite('/api/:path*', '/internal/:path*', {
        requestPath: '/:path*',
      });

      expect(route).toMatchObject({
        src: expect.stringMatching(/^\^/),
        dest: '/internal/$1',
        transforms: [
          {
            type: 'request.path',
            op: 'set',
            args: '/$1',
          },
        ],
      });
    });

    it('should preserve env references while compiling request path params', () => {
      const route = router.rewrite('/api/:path*', '/internal/:path*', {
        requestPath: '/$LOCALE/:path*',
      });

      expect(route).toMatchObject({
        transforms: [
          {
            type: 'request.path',
            op: 'set',
            args: '/$LOCALE/$1',
            env: ['LOCALE'],
          },
        ],
      });
    });

    it('should reject low-level named captures in a high-level request path', () => {
      expect(() =>
        router.rewrite('/api/:path*', '/internal/:path*', {
          requestPath: '/$path',
        })
      ).toThrow(/Use `:path` path-to-regexp syntax/);
    });

    it('should not extract path params as env vars', () => {
      const route = router.rewrite(
        '/users/:userId',
        'https://api.example.com/users/$1',
        ({ userId }) => ({
          requestHeaders: {
            'x-user-id': userId,
            authorization: `Bearer ${deploymentEnv('TOKEN')}`,
          },
        })
      );

      // userId is a path param, not an env var
      expect(route.transforms[0].env).toBeUndefined();
      // TOKEN is an env var
      expect(route.transforms[1].env).toEqual(['TOKEN']);
    });

    it('should emit request and response header deletions on their own', () => {
      const route = router.rewrite(
        '/api/(.*)',
        'https://backend.example.com/$1',
        {
          deleteRequestHeaders: ['authorization', 'cookie'],
          deleteResponseHeaders: ['x-powered-by'],
        }
      );

      expect(route).toMatchObject({
        transforms: [
          {
            type: 'request.headers',
            op: 'delete',
            target: { key: 'authorization' },
          },
          { type: 'request.headers', op: 'delete', target: { key: 'cookie' } },
          {
            type: 'response.headers',
            op: 'delete',
            target: { key: 'x-powered-by' },
          },
        ],
      });
    });

    it('should emit deletions before set and append operations', () => {
      const route = router.rewrite(
        '/api/(.*)',
        'https://backend.example.com/$1',
        {
          requestHeaders: { authorization: `Bearer ${deploymentEnv('TOKEN')}` },
          appendRequestHeaders: { 'x-forwarded-for': 'trusted' },
          deleteRequestHeaders: ['authorization', 'x-forwarded-for'],
          deleteRequestQuery: ['debug'],
        }
      );

      expect(route).toMatchObject({
        transforms: [
          {
            type: 'request.headers',
            op: 'delete',
            target: { key: 'authorization' },
          },
          {
            type: 'request.headers',
            op: 'delete',
            target: { key: 'x-forwarded-for' },
          },
          { type: 'request.query', op: 'delete', target: { key: 'debug' } },
          {
            type: 'request.headers',
            op: 'set',
            target: { key: 'authorization' },
            args: 'Bearer $TOKEN',
            env: ['TOKEN'],
          },
          {
            type: 'request.headers',
            op: 'append',
            target: { key: 'x-forwarded-for' },
            args: 'trusted',
          },
        ],
      });
    });

    it('should emit append transforms for headers and query parameters', () => {
      const route = router.rewrite(
        '/api/(.*)',
        'https://backend.example.com/$1',
        {
          appendRequestHeaders: { 'x-trace': deploymentEnv('TRACE_ID') },
          appendRequestQuery: { tag: 'internal' },
        }
      );

      expect(route).toMatchObject({
        transforms: [
          {
            type: 'request.headers',
            op: 'append',
            target: { key: 'x-trace' },
            args: '$TRACE_ID',
            env: ['TRACE_ID'],
          },
          {
            type: 'request.query',
            op: 'append',
            target: { key: 'tag' },
            args: 'internal',
          },
        ],
      });
    });

    it('should not treat a named has capture as an env var in append transforms', () => {
      const route = router.rewrite(
        '/api/(.*)',
        'https://backend.example.com/$1',
        {
          has: [header('x-token', '^(?<TOKEN>.+)$')],
          appendResponseHeaders: {
            'x-echo': '$TOKEN',
            'x-combined': ['$TOKEN', deploymentEnv('API_KEY')],
          },
        }
      ) as Route;

      expect(route.transforms?.[0].env).toBeUndefined();
      expect(route.transforms?.[1].env).toEqual(['API_KEY']);
    });

    it('should return a plain Rewrite when transform options are empty', () => {
      const rewrite = router.rewrite(
        '/api/(.*)',
        'https://backend.example.com/$1',
        {
          requestHeaders: {},
          appendRequestHeaders: {},
          deleteRequestHeaders: [],
        }
      );

      expect(rewrite).toEqual({
        source: '/api/(.*)',
        destination: 'https://backend.example.com/$1',
      });
    });
  });

  describe('redirect with transforms', () => {
    it('should return Route with redirect flag and extract env vars', () => {
      const route = router.redirect('/old', '/new', () => ({
        permanent: true,
        requestHeaders: {
          'x-migration-token': deploymentEnv('MIGRATION_TOKEN'),
        },
      }));

      expect(route).toMatchObject({
        src: '^\\/old$',
        dest: '/new',
        status: 308,
        transforms: [
          {
            type: 'request.headers',
            op: 'set',
            target: { key: 'x-migration-token' },
            args: '$MIGRATION_TOKEN',
            env: ['MIGRATION_TOKEN'],
          },
        ],
      });
    });

    it('should return simple Redirect without transforms', () => {
      const redirect = router.redirect('/old', '/new', { permanent: true });

      expect(redirect).toEqual({
        source: '/old',
        destination: '/new',
        permanent: true,
      });
      expect(redirect).not.toHaveProperty('transforms');
    });
  });

  describe('route', () => {
    it('should auto-extract env vars from transforms', () => {
      const route = {
        src: '/users/:userId',
        transforms: [
          {
            type: 'request.headers' as const,
            op: 'set' as const,
            target: { key: 'x-user-id' },
            args: '$userId',
          },
          {
            type: 'request.headers' as const,
            op: 'set' as const,
            target: { key: 'authorization' },
            args: 'Bearer $BEARER_TOKEN',
          },
        ],
      };

      router.route(route);

      // Env should be auto-extracted
      expect(route.transforms[0].env).toBeUndefined(); // userId is path param
      expect(route.transforms[1].env).toEqual(['BEARER_TOKEN']);
    });

    it('should extract env vars from array args', () => {
      const route = {
        src: '/home',
        transforms: [
          {
            type: 'request.headers' as const,
            op: 'append' as const,
            target: { key: 'session-temp' },
            args: ['$REGION', '$DATACENTER'],
          },
        ],
      };

      router.route(route);

      expect(route.transforms[0].env).toEqual(['REGION', 'DATACENTER']);
    });

    it('should support request.path transforms', () => {
      router.route({
        src: '^/api/(.*)$',
        dest: '/internal/$1',
        transforms: [{ type: 'request.path', op: 'set', args: '/$1' }],
      });

      const config = router.getConfig();
      expect(config.routes).toContainEqual({
        src: '^/api/(.*)$',
        dest: '/internal/$1',
        transforms: [{ type: 'request.path', op: 'set', args: '/$1' }],
      });
    });

    it('should auto-extract env vars from request.path transform args', () => {
      const route = {
        src: '^/api/(.*)$',
        transforms: [
          {
            type: 'request.path' as const,
            op: 'set' as const,
            args: '/$LOCALE/$1',
          },
        ],
      };

      router.route(route);

      expect(route.transforms[0].env).toEqual(['LOCALE']);
    });

    it('should not treat a named group in a regex src as an env var', () => {
      const route = {
        src: '^/login/(?<SESSION>[^/]+)$',
        transforms: [
          {
            type: 'request.headers' as const,
            op: 'set' as const,
            target: { key: 'x-session' },
            args: '$SESSION',
          },
        ],
      };

      router.route(route);

      expect(route.transforms[0].env).toBeUndefined();
    });

    it('should exclude has captures but keep env vars matching missing conditions in transforms', () => {
      const route = {
        src: '^/api/(.*)$',
        has: [header('x-session', '^(?<SESSION>.+)$')],
        missing: [query('API_KEY')],
        transforms: [
          {
            type: 'request.headers' as const,
            op: 'set' as const,
            target: { key: 'x-session' },
            args: '$SESSION',
          },
          {
            type: 'request.headers' as const,
            op: 'set' as const,
            target: { key: 'authorization' },
            args: `Bearer ${deploymentEnv('API_KEY')}`,
          },
        ],
      };

      router.route(route);

      expect(route.transforms[0].env).toBeUndefined();
      expect(route.transforms[1].env).toEqual(['API_KEY']);
    });
  });

  describe('route alias validation', () => {
    it('should throw if both src and source are defined', () => {
      expect(() => {
        router.route({ src: '/foo', source: '/bar' });
      }).toThrow('Route cannot define both `src` and `source`.');
    });

    it('should throw if both dest and destination are defined', () => {
      expect(() => {
        router.route({ src: '/foo', dest: '/bar', destination: '/baz' });
      }).toThrow('Route cannot define both `dest` and `destination`.');
    });

    it('should throw if both status and statusCode are defined', () => {
      expect(() => {
        router.route({ src: '/foo', status: 301, statusCode: 302 });
      }).toThrow('Route cannot define both `status` and `statusCode`.');
    });

    it('should accept source as an alias for src', () => {
      router.route({ source: '/foo', dest: '/bar' });
      const config = router.getConfig();
      const route = config.routes?.find(
        r => 'src' in r && r.src === '/foo'
      ) as Route;
      expect(route).toBeDefined();
      expect(route.src).toBe('/foo');
      expect(route.source).toBeUndefined();
    });

    it('should accept destination as an alias for dest', () => {
      router.route({ src: '/foo', destination: '/bar' });
      const config = router.getConfig();
      const route = config.routes?.find(
        r => 'src' in r && r.src === '/foo'
      ) as Route;
      expect(route).toBeDefined();
      expect(route.dest).toBe('/bar');
      expect(route.destination).toBeUndefined();
    });

    it('should accept statusCode as an alias for status', () => {
      router.route({ src: '/foo', statusCode: 301 });
      const config = router.getConfig();
      const route = config.routes?.find(
        r => 'src' in r && r.src === '/foo'
      ) as Route;
      expect(route).toBeDefined();
      expect(route.status).toBe(301);
      expect(route.statusCode).toBeUndefined();
    });
  });
});
