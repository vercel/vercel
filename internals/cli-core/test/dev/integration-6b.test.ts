import { testFixtureStdio } from './utils';

test(
  '[vercel dev] Middleware that rewrites to 404s',
  testFixtureStdio('middleware-rewrite-404', async (testPath: any) => {
    await testPath(404, '/api/edge', /NOT_FOUND/);
    await testPath(404, '/index.html', /NOT_FOUND/);
  })
);

test(
  '[vercel dev] Middleware that redirects',
  testFixtureStdio('middleware-redirect', async (testPath: any) => {
    await testPath(302, '/', null, {
      location: 'https://vercel.com/',
    });
    await testPath(302, '/home', null, {
      location: 'https://vercel.com/home',
    });
    await testPath(302, '/?foo=bar', null, {
      location: 'https://vercel.com/?foo=bar',
    });
  })
);

test(
  '[vercel dev] Middleware with error in function handler',
  testFixtureStdio('middleware-error-in-handler', async (testPath: any) => {
    await testPath(500, '/', /MIDDLEWARE_INVOCATION_FAILED/g);
  })
);
