import {
  fixture,
  testFixture,
  testFixtureStdio,
  validateResponseHeaders,
} from './utils';
import nodeFetch from '../../src/util/fetch';

test(
  '[vercel dev] Middleware that has no response',
  testFixtureStdio('middleware-no-response', async (testPath: any) => {
    await testPath(200, '/api/hello', 'hello from a serverless function');
  })
);

test(
  '[vercel dev] Middleware that does basic rewrite',
  testFixtureStdio(
    'middleware-rewrite',
    async (testPath: any) => {
      await testPath(200, '/', '<h1>Index</h1>');
      await testPath(200, '/index', '<h1>Another</h1>');
      await testPath(200, '/another', '<h1>Another</h1>');
      await testPath(200, '/another.html', '<h1>Another</h1>');
      await testPath(200, '/foo', '<h1>Another</h1>');
      // different origin
      await testPath(200, '?to=http://example.com', /Example Domain/);
    },
    { skipDeploy: true }
  )
);

test('[vercel dev] Middleware rewrites with same origin', async () => {
  const directory = fixture('middleware-rewrite');
  const { dev, port, readyResolver } = await testFixture(directory);

  try {
    dev.unref();
    await readyResolver;

    let response = await nodeFetch(
      `http://localhost:${port}?to=http://localhost:${port}`
    );
    validateResponseHeaders(response);
    expect(response.status).toBe(200);
    expect(await response.text()).toMatch(/<h1>Index<\/h1>/);

    response = await nodeFetch(
      `http://localhost:${port}?to=http://127.0.0.1:${port}`
    );
    validateResponseHeaders(response);
    expect(response.status).toBe(200);
    expect(await response.text()).toMatch(/<h1>Index<\/h1>/);

    response = await nodeFetch(
      `http://localhost:${port}?to=http://[::1]:${port}`
    );
    validateResponseHeaders(response);
    expect(response.status).toBe(200);
    expect(await response.text()).toMatch(/<h1>Index<\/h1>/);
  } finally {
    await await dev.kill();
  }
});

test(
  '[vercel dev] Middleware that rewrites with custom query params',
  testFixtureStdio('middleware-rewrite-query', async (testPath: any) => {
    await testPath(200, '/?foo=bar', '{"url":"/?from-middleware=true"}');
    await testPath(
      200,
      '/another?foo=bar',
      '{"url":"/another?from-middleware=true"}'
    );
    await testPath(
      200,
      '/api/fn?foo=bar',
      '{"url":"/api/fn?from-middleware=true"}'
    );
  })
);
