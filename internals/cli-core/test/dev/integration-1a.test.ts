import url from 'url';
import { listen } from 'async-listen';
import { createServer } from 'http';
import {
  fixture,
  testFixture,
  testFixtureStdio,
  validateResponseHeaders,
} from './utils';
import nodeFetch from '../../src/util/fetch';

test('[verdel dev] should support serverless functions', async () => {
  const dir = fixture('serverless-function');
  const { dev, port, readyResolver } = await testFixture(dir, {});

  try {
    await readyResolver;
    const res = await nodeFetch(`http://localhost:${port}/api?foo=bar`);
    validateResponseHeaders(res);
    const payload = await res.json();
    expect(payload).toMatchObject({ url: '/api?foo=bar', method: 'GET' });
    expect(payload.headers.host).toBe(payload.headers['x-forwarded-host']);
  } finally {
    await dev.kill();
  }
});

test('[vercel dev] should support edge functions', async () => {
  const dir = fixture('edge-function');
  const { dev, port, readyResolver } = await testFixture(dir, {
    env: {
      ENV_VAR_IN_EDGE: '1',
    },
  });

  try {
    await readyResolver;

    const body = { hello: 'world' };

    const res = await nodeFetch(`http://localhost:${port}/api/edge-success`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    validateResponseHeaders(res);

    // support for edge functions has to manually ensure that these properties
    // are set up; so, we test that they are all passed through properly
    const payload = await res.json();
    expect(payload).toMatchObject({
      headers: { 'content-type': 'application/json' },
      url: `http://localhost:${port}/api/edge-success`,
      method: 'POST',
      body: '{"hello":"world"}',
      snakeCase: 'some_camel_case_thing',
      upperCase: 'SOMETHING',
      optionalChaining: 'fallback',
      ENV_VAR_IN_EDGE: '1',
    });
    expect(payload.headers.host).toBe(payload.headers['x-forwarded-host']);
  } finally {
    await dev.kill();
  }
});

test('[vercel dev] edge functions support WebAssembly files', async () => {
  const dir = fixture('edge-function');
  const { dev, port, readyResolver } = await testFixture(dir, {
    env: {
      ENV_VAR_IN_EDGE: '1',
    },
  });

  try {
    await readyResolver;

    for (const { number, result } of [
      { number: 1, result: 2 },
      { number: 2, result: 3 },
      { number: 12, result: 13 },
    ]) {
      const res = await nodeFetch(
        `http://localhost:${port}/api/webassembly?number=${number}`
      );
      validateResponseHeaders(res);
      await expect(res.text()).resolves.toEqual(`${number} + 1 = ${result}`);
    }
  } finally {
    await dev.kill();
  }
});

test(
  '[vercel dev] edge functions respond properly the same as production',
  testFixtureStdio('edge-function', async (testPath: any) => {
    await testPath(500, '/api/edge-500-response');
    await testPath(200, '/api/edge-success');
    await testPath(200, '/api/edge-import-browser');
  })
);

test('[vercel dev] throws an error when an edge function has no response', async () => {
  const dir = fixture('edge-function-error');
  const { dev, port, readyResolver } = await testFixture(dir);

  try {
    await readyResolver;

    const res = await nodeFetch(
      `http://localhost:${port}/api/edge-no-response`
    );
    validateResponseHeaders(res);

    const { stdout } = await dev.kill();

    expect(await res.status).toBe(500);
    expect(await res.text()).toMatch('FUNCTION_INVOCATION_FAILED');
    expect(stdout).toMatch(
      /Error from API Route \/api\/edge-no-response: Edge Function did not return a response./g
    );
  } finally {
    await dev.kill();
  }
});

test('[vercel dev] should support edge functions returning intentional 500 responses', async () => {
  const dir = fixture('edge-function');
  const { dev, port, readyResolver } = await testFixture(dir);

  try {
    await readyResolver;

    const body = { hello: 'world' };

    const res = await nodeFetch(
      `http://localhost:${port}/api/edge-500-response`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      }
    );
    validateResponseHeaders(res);

    expect(await res.status).toBe(500);
    expect(await res.text()).toBe(
      'responding with intentional 500 from user code'
    );
  } finally {
    await dev.kill();
  }
});

test('[vercel dev] should handle runtime errors thrown in edge functions', async () => {
  const dir = fixture('edge-function-error');
  const { dev, port, readyResolver } = await testFixture(dir);

  try {
    await readyResolver;

    const res = await nodeFetch(
      `http://localhost:${port}/api/edge-error-runtime`,
      {
        method: 'GET',
        headers: {
          Accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
      }
    );
    validateResponseHeaders(res);

    const { stdout } = await dev.kill();

    expect(await res.text()).toMatch(
      /<strong>500<\/strong>: INTERNAL_SERVER_ERROR/g
    );
    expect(stdout).toMatch(
      /Error from API Route \/api\/edge-error-runtime: intentional runtime error/g
    );
  } finally {
    await dev.kill();
  }
});

test('[vercel dev] should handle config errors thrown in edge functions', async () => {
  const dir = fixture('edge-function-error');
  const { dev, port, readyResolver } = await testFixture(dir);

  try {
    await readyResolver;

    const res = await nodeFetch(
      `http://localhost:${port}/api/edge-error-config`,
      {
        method: 'GET',
        headers: {
          Accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
      }
    );
    validateResponseHeaders(res);

    const { stderr } = await dev.kill();

    expect(await res.text()).toMatch(
      /<strong>500<\/strong>: INTERNAL_SERVER_ERROR/g
    );
    expect(stderr).toContain(
      'api/edge-error-config.js: unsupported "runtime" value in `config`: "invalid-runtime-value" (must be one of: ["edge","experimental-edge","nodejs"]). Learn more: https://vercel.link/creating-edge-functions'
    );
  } finally {
    await dev.kill();
  }
});

test('[vercel dev] should handle startup errors thrown in edge functions', async () => {
  const dir = fixture('edge-function-error');
  const { dev, port, readyResolver } = await testFixture(dir);

  try {
    await readyResolver;

    const res = await nodeFetch(
      `http://localhost:${port}/api/edge-error-startup`,
      {
        method: 'GET',
        headers: {
          Accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
      }
    );
    validateResponseHeaders(res);

    const { stderr } = await dev.kill();

    expect(await res.text()).toMatch(
      /<strong>500<\/strong>: INTERNAL_SERVER_ERROR/g
    );
    expect(stderr).toMatch(/Failed to instantiate edge runtime./g);
    expect(stderr).toMatch(/intentional startup error/g);
  } finally {
    await dev.kill();
  }
});

test('[vercel dev] should handle syntax errors thrown in edge functions', async () => {
  const dir = fixture('edge-function-error');
  const { dev, port, readyResolver } = await testFixture(dir);

  try {
    await readyResolver;

    const res = await nodeFetch(
      `http://localhost:${port}/api/edge-error-syntax`,
      {
        method: 'GET',
        headers: {
          Accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
      }
    );
    validateResponseHeaders(res);

    const { stderr } = await dev.kill();

    expect(await res.text()).toMatch(
      /<strong>500<\/strong>: INTERNAL_SERVER_ERROR/g
    );
    expect(stderr).toMatch(/Failed to compile user code for edge runtime./g);
    expect(stderr).toMatch(/Unexpected end of file/g);
  } finally {
    await dev.kill();
  }
});

test('[vercel dev] should handle import errors thrown in edge functions', async () => {
  const dir = fixture('edge-function-error');
  const { dev, port, readyResolver } = await testFixture(dir);

  try {
    await readyResolver;

    const res = await nodeFetch(
      `http://localhost:${port}/api/edge-error-unknown-import`,
      {
        method: 'GET',
        headers: {
          Accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
      }
    );
    validateResponseHeaders(res);

    const { stderr } = await dev.kill();

    expect(await res.text()).toMatch(
      /<strong>500<\/strong>: INTERNAL_SERVER_ERROR/g
    );
    expect(stderr).toMatch(
      /Could not resolve "unknown-module-893427589372458934795843"/g
    );
  } finally {
    await dev.kill();
  }
});

test('[vercel dev] should handle missing handler errors thrown in edge functions', async () => {
  const dir = fixture('edge-function-error');
  const { dev, port, readyResolver } = await testFixture(dir);

  try {
    await readyResolver;

    const res = await nodeFetch(
      `http://localhost:${port}/api/edge-error-no-handler`,
      {
        method: 'GET',
        headers: {
          Accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
      }
    );
    validateResponseHeaders(res);

    const { stdout } = await dev.kill();

    expect(await res.text()).toMatch(
      /<strong>500<\/strong>: INTERNAL_SERVER_ERROR/g
    );
    const url = `http://localhost:${port}/api/edge-error-no-handler`;
    expect(stdout).toMatchInlineSnapshot(`
      "Error from API Route /api/edge-error-no-handler: No default or HTTP-named export was found at ${url}. Add one to handle requests. Learn more: https://vercel.link/creating-edge-middleware
          at (api/edge-error-no-handler.js)
      "
    `);
  } finally {
    await dev.kill();
  }
});

test('[vercel dev] should handle invalid middleware config', async () => {
  const dir = fixture('middleware-matchers-invalid');
  const { dev, port, readyResolver } = await testFixture(dir);

  try {
    await readyResolver;

    const res = await nodeFetch(`http://localhost:${port}/api/whatever`, {
      method: 'GET',
      headers: {
        Accept:
          'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });
    validateResponseHeaders(res);

    const { stderr } = await dev.kill();

    expect(await res.text()).toMatch(
      /<strong>500<\/strong>: INTERNAL_SERVER_ERROR/g
    );
    expect(stderr).toMatch(
      /Middleware's `config.matcher` .+ Received: not-a-valid-matcher/g
    );
  } finally {
    await dev.kill();
  }
});

test('[vercel dev] should support request body', async () => {
  const dir = fixture('node-request-body');
  const { dev, port, readyResolver } = await testFixture(dir);

  try {
    await readyResolver;

    const body = { hello: 'world' };

    // Test that `req.body` works in dev
    const res = await nodeFetch(`http://localhost:${port}/api/req-body`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    validateResponseHeaders(res);
    expect(await res.json()).toMatchObject({ body, readBody: body });

    // Test that `req` "data" events work in dev
    const dataEventsRes = await nodeFetch(
      `http://localhost:${port}/api/data-events`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      }
    );
    validateResponseHeaders(dataEventsRes);
    expect(await dataEventsRes.json()).toMatchObject(body);
  } finally {
    await dev.kill();
  }
});

test('[vercel dev] should maintain query when invoking serverless function', async () => {
  const dir = fixture('node-query-invoke');
  const { dev, port, readyResolver } = await testFixture(dir);

  try {
    await readyResolver;

    const res = await nodeFetch(
      `http://localhost:${port}/something?url-param=a`
    );
    validateResponseHeaders(res);

    const text = await res.text();
    const parsed = url.parse(text, true);
    expect(parsed.pathname).toEqual('/something');
    expect(parsed.query['url-param']).toEqual('a');
    expect(parsed.query['route-param']).toEqual('b');
  } finally {
    await dev.kill();
  }
});

test('[vercel dev] should maintain query when proxy passing', async () => {
  const dir = fixture('query-proxy');
  const { dev, port, readyResolver } = await testFixture(dir);
  const dest = createServer((req, res) => {
    res.end(req.url);
  });

  try {
    await Promise.all([readyResolver, listen(dest, 0)]);

    const destAddr = dest.address();
    if (!destAddr || typeof destAddr === 'string') {
      throw new Error('Unexpected HTTP address');
    }

    const res = await nodeFetch(
      `http://localhost:${port}/${destAddr.port}?url-param=a`
    );
    validateResponseHeaders(res);

    const text = await res.text();
    const parsed = url.parse(text, true);
    expect(parsed.pathname).toEqual('/something');
    expect(parsed.query['url-param']).toEqual('a');
    expect(parsed.query['route-param']).toEqual('b');
  } finally {
    dest.close();
    await dev.kill();
  }
});

test('[vercel dev] should maintain query when dev server defines routes', async () => {
  const dir = fixture('dev-server-query');
  const { dev, port, readyResolver } = await testFixture(dir);

  try {
    await readyResolver;

    const res = await nodeFetch(`http://localhost:${port}/test?url-param=a`);
    validateResponseHeaders(res);

    const text = await res.text();

    // Hacky way of getting the page payload from the response
    // HTML since we don't have a HTML parser handy.
    const json = text
      .match(/<pre>(.*)<\/pre>/)![1]
      .replace('</pre>', '')
      .replace('<!-- -->', '')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"');
    const parsed = JSON.parse(json);
    const query = url.parse(parsed.url, true).query;

    expect(query['url-param']).toEqual('a');
    expect(query['route-param']).toEqual('b');
  } finally {
    await dev.kill();
  }
});
