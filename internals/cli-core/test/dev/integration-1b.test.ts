import os from 'os';
import fs from 'fs-extra';
import { join } from 'path';
import stripAnsi from 'strip-ansi';
import {
  exec,
  fixture,
  testFixture,
  testFixtureStdio,
  validateResponseHeaders,
} from './utils';
import nodeFetch from '../../src/util/fetch';

test('[vercel dev] should allow `cache-control` to be overwritten', async () => {
  const dir = fixture('headers');
  const { dev, port, readyResolver } = await testFixture(dir);

  try {
    await readyResolver;

    const res = await nodeFetch(
      `http://localhost:${port}/?name=cache-control&value=immutable`
    );
    expect(res.headers.get('cache-control')).toEqual('immutable');
  } finally {
    await dev.kill();
  }
});

test('[vercel dev] should send `etag` header for static files', async () => {
  const dir = fixture('headers');
  const { dev, port, readyResolver } = await testFixture(dir);

  try {
    await readyResolver;

    const res = await nodeFetch(`http://localhost:${port}/foo.txt`);
    const expected = 'd263af8ab880c0b97eb6c5c125b5d44f9e5addd9';
    expect(res.headers.get('etag')).toEqual(`"${expected}"`);
    const body = await res.text();
    expect(body.trim()).toEqual('hi');
  } finally {
    await dev.kill();
  }
});

// https://linear.app/vercel/issue/ZERO-3240/unskip-random-test-failures
// biome-ignore lint/suspicious/noSkippedTests: temporarily disabled
test.skip('[vercel dev] should frontend dev server and routes', async () => {
  const dir = fixture('dev-server-and-routes');
  const { dev, port, readyResolver } = await testFixture(dir);

  try {
    await readyResolver;

    let res = await nodeFetch(`http://localhost:${port}/`);
    validateResponseHeaders(res);
    const podId = res.headers.get('x-vercel-id')!.match(/:(\w+)-/)![1];
    let body = await res.text();
    expect(body).toContain('hello, this is the frontend');

    res = await nodeFetch(`http://localhost:${port}/api/users`);
    validateResponseHeaders(res, podId);
    body = await res.text();
    expect(body).toEqual('users');

    res = await nodeFetch(`http://localhost:${port}/api/users/1`);
    validateResponseHeaders(res, podId);
    body = await res.text();
    expect(body).toEqual('users/1');

    res = await nodeFetch(`http://localhost:${port}/api/welcome`);
    validateResponseHeaders(res, podId);
    body = await res.text();
    expect(body).toEqual('hello and welcome');
  } finally {
    await dev.kill();
  }
});

test('[vercel dev] should support `@vercel/static` routing', async () => {
  const dir = fixture('static-routes');
  const { dev, port, readyResolver } = await testFixture(dir);

  try {
    await readyResolver;

    const res = await nodeFetch(`http://localhost:${port}/`);
    expect(res.status).toEqual(200);
    const body = await res.text();
    expect(body.trim()).toEqual('<body>Hello!</body>');
  } finally {
    await dev.kill();
  }
});

test('[vercel dev] should support `@vercel/static-build` routing', async () => {
  const dir = fixture('static-build-routing');
  const { dev, port, readyResolver } = await testFixture(dir);

  try {
    await readyResolver;

    const res = await nodeFetch(`http://localhost:${port}/api/date`);
    expect(res.status).toEqual(200);
    const body = await res.text();
    expect(body).toMatch(/^The current date/);
  } finally {
    await dev.kill();
  }
});

test('[vercel dev] should support directory listing', async () => {
  const dir = fixture('directory-listing');
  const { dev, port, readyResolver } = await testFixture(dir);

  try {
    await readyResolver;

    // Get directory listing
    let res = await nodeFetch(`http://localhost:${port}/`);
    let body = await res.text();
    expect(res.status).toEqual(200);
    expect(body).toContain('Index of');

    // Get a file
    res = await nodeFetch(`http://localhost:${port}/file.txt`);
    body = await res.text();
    expect(res.status).toEqual(200);
    expect(body.trim()).toEqual('Hello from file!');

    // Invoke a lambda
    res = await nodeFetch(`http://localhost:${port}/lambda.js`);
    body = await res.text();
    expect(res.status).toEqual(200);
    expect(body).toEqual('Hello from Lambda!');

    // Trigger a 404
    res = await nodeFetch(`http://localhost:${port}/does-not-exist`);
    expect(res.status).toEqual(404);
  } finally {
    await dev.kill();
  }
});

test('[vercel dev] should respond with 404 listing with Accept header support', async () => {
  const dir = fixture('directory-listing');
  const { dev, port, readyResolver } = await testFixture(dir);

  try {
    await readyResolver;

    // HTML response
    let res = await nodeFetch(`http://localhost:${port}/does-not-exist`, {
      headers: {
        Accept: 'text/html',
      },
    });
    expect(res.status).toEqual(404);
    expect(res.headers.get('content-type')).toEqual('text/html; charset=utf-8');
    let body = await res.text();
    expect(body).toMatch(/^<!DOCTYPE html>/);

    // JSON response
    res = await nodeFetch(`http://localhost:${port}/does-not-exist`, {
      headers: {
        Accept: 'application/json',
      },
    });
    expect(res.status).toEqual(404);
    expect(res.headers.get('content-type')).toEqual('application/json');
    body = await res.text();
    expect(body).toEqual(
      '{"error":{"code":404,"message":"The page could not be found."}}\n'
    );

    // Plain text response
    res = await nodeFetch(`http://localhost:${port}/does-not-exist`);
    expect(res.status).toEqual(404);
    body = await res.text();
    expect(res.headers.get('content-type')).toEqual(
      'text/plain; charset=utf-8'
    );
    expect(body).toEqual('The page could not be found.\n\nNOT_FOUND\n');
  } finally {
    await dev.kill();
  }
});

test('[vercel dev] should support `public` directory with zero config', async () => {
  const dir = fixture('api-with-public');
  const { dev, port, readyResolver } = await testFixture(dir);

  try {
    await readyResolver;

    let res = await nodeFetch(`http://localhost:${port}/api/user`);
    let body = await res.text();
    expect(body).toEqual('hello:user');

    res = await nodeFetch(`http://localhost:${port}/`);
    body = await res.text();
    expect(body).toMatch(/^<h1>hello world<\/h1>/);
  } finally {
    await dev.kill();
  }
});

test('[vercel dev] should support static files with zero config', async () => {
  const dir = fixture('api-with-static');
  const { dev, port, readyResolver } = await testFixture(dir);

  try {
    await readyResolver;

    let res = await nodeFetch(`http://localhost:${port}/api/user`);
    let body = await res.text();
    expect(body).toEqual('bye:user');

    res = await nodeFetch(`http://localhost:${port}/`);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    body = await res.text();
    expect(body).toMatch(/^<h1>goodbye world<\/h1>/);
  } finally {
    await dev.kill();
  }
});

test('[vercel dev] should support custom 404 routes', async () => {
  const dir = fixture('custom-404');
  const { dev, port, readyResolver } = await testFixture(dir);

  try {
    await readyResolver;

    // Test custom 404 with static dest
    let res = await nodeFetch(`http://localhost:${port}/error.html`);
    expect(res.status).toEqual(404);
    let body = await res.text();
    expect(body.trim()).toEqual('<div>Custom 404 page</div>');

    // Test custom 404 with lambda dest
    res = await nodeFetch(`http://localhost:${port}/error.js`);
    expect(res.status).toEqual(404);
    body = await res.text();
    expect(body).toEqual('Custom 404 Lambda\n');

    // Test regular 404 still works
    res = await nodeFetch(`http://localhost:${port}/does-not-exist`);
    expect(res.status).toEqual(404);
    body = await res.text();
    expect(body).toEqual('The page could not be found.\n\nNOT_FOUND\n');
  } finally {
    await dev.kill();
  }
});

test('[vercel dev] prints `npm install` errors', async () => {
  const dir = fixture('runtime-not-installed');
  const result = await exec(dir);
  expect(stripAnsi(result.stderr.toString())).toContain(
    'Error: The package `@vercel/does-not-exist` is not published on the npm registry'
  );
  expect(result.stderr).toContain(
    'https://vercel.link/builder-dependencies-install-failed'
  );
});

test('[vercel dev] `vercel.json` should be invalidated if deleted', async () => {
  const dir = fixture('invalidate-vercel-config');
  const configPath = join(dir, 'vercel.json');
  const originalConfig = await fs.readJSON(configPath);
  const { dev, port, readyResolver } = await testFixture(dir);

  try {
    await readyResolver;

    {
      // Env var should be set from `vercel.json`
      const res = await nodeFetch(`http://localhost:${port}/api`);
      const body = await res.json();
      expect(body.FOO).toBe('bar');
    }

    {
      // Env var should not be set after `vercel.json` is deleted
      await fs.remove(configPath);

      const res = await nodeFetch(`http://localhost:${port}/api`);
      const body = await res.json();
      expect(body.FOO).toBe(undefined);
    }
  } finally {
    await dev.kill();
    await fs.writeJSON(configPath, originalConfig);
  }
});

test('[vercel dev] reflects changes to config and env without restart', async () => {
  const dir = fixture('node-helpers');
  const configPath = join(dir, 'vercel.json');
  const originalConfig = await fs.readJSON(configPath);
  const { dev, port, readyResolver } = await testFixture(dir);

  try {
    await readyResolver;

    {
      // Node.js helpers should be available by default
      const res = await nodeFetch(`http://localhost:${port}/?foo=bar`);
      const body = await res.json();
      expect(body.hasHelpers).toBe(true);
      expect(body.query.foo).toBe('bar');
    }

    {
      // Disable the helpers via `config.helpers = false`
      const config = {
        ...originalConfig,
        builds: [
          {
            ...originalConfig.builds[0],
            config: {
              helpers: false,
            },
          },
        ],
      };
      await fs.writeJSON(configPath, config);

      const res = await nodeFetch(`http://localhost:${port}/?foo=bar`);
      const body = await res.json();
      expect(body.hasHelpers).toBe(false);
      expect(body.query).toBe(undefined);
    }

    {
      // Enable the helpers via `config.helpers = true`
      const config = {
        ...originalConfig,
        builds: [
          {
            ...originalConfig.builds[0],
            config: {
              helpers: true,
            },
          },
        ],
      };
      await fs.writeJSON(configPath, config);

      const res = await nodeFetch(`http://localhost:${port}/?foo=baz`);
      const body = await res.json();
      expect(body.hasHelpers).toBe(true);
      expect(body.query.foo).toBe('baz');
    }

    {
      // Disable the helpers via `NODEJS_HELPERS = '0'`
      const config = {
        ...originalConfig,
        build: {
          env: {
            NODEJS_HELPERS: '0',
          },
        },
      };
      await fs.writeJSON(configPath, config);

      const res = await nodeFetch(`http://localhost:${port}/?foo=baz`);
      const body = await res.json();
      expect(body.hasHelpers).toBe(false);
      expect(body.query).toBe(undefined);
    }

    {
      // Enable the helpers via `NODEJS_HELPERS = '1'`
      const config = {
        ...originalConfig,
        build: {
          env: {
            NODEJS_HELPERS: '1',
          },
        },
      };
      await fs.writeJSON(configPath, config);

      const res = await nodeFetch(`http://localhost:${port}/?foo=boo`);
      const body = await res.json();
      expect(body.hasHelpers).toBe(true);
      expect(body.query.foo).toBe('boo');
    }
  } finally {
    await dev.kill();
    await fs.writeJSON(configPath, originalConfig);
  }
});

test('[vercel dev] `@vercel/node` TypeScript should be resolved by default', async () => {
  // The purpose of this test is to test that `@vercel/node` can properly
  // resolve the default "typescript" module when the project doesn't include
  // its own version. To properly test for this, a fixture needs to be created
  // *outside* of the `vercel` repo, since otherwise the root-level
  // "node_modules/typescript" is resolved as relative to the project, and
  // not relative to `@vercel/node` which is what we are testing for here.
  const dir = await fs.mkdtemp(
    join(os.tmpdir(), 'vercel-node-typescript-resolve-test-')
  );
  const apiDir = join(dir, 'api');
  await fs.mkdirp(apiDir);
  await fs.writeFile(
    join(apiDir, 'hello.js'),
    'export default (req, res) => { res.end("world"); }'
  );

  const { dev, port, readyResolver } = await testFixture(dir);

  try {
    await readyResolver;

    const res = await nodeFetch(`http://localhost:${port}/api/hello`);
    const body = await res.text();
    expect(body).toBe('world');
  } finally {
    await dev.kill();
    await fs.remove(dir);
  }
});

test(
  '[vercel dev] validate routes that use `check: true`',
  testFixtureStdio(
    'routes-check-true',
    async (testPath: any) => {
      await testPath(200, '/blog/post', 'Blog Home');
    },
    { skipDeploy: true }
  )
);

test(
  '[vercel dev] validate routes that use `check: true` and `status` code',
  testFixtureStdio('routes-check-true-status', async (testPath: any) => {
    await testPath(403, '/secret');
    await testPath(200, '/post', 'This is a post.');
    await testPath(200, '/post.html', 'This is a post.');
  })
);

// This looks like a cdn or proxy issue we're experiencing right now
test.skip(
  '[vercel dev] validate routes that use custom 404 page',
  testFixtureStdio('routes-custom-404', async (testPath: any) => {
    await testPath(200, '/', 'Home Page');
    await testPath(404, '/nothing', 'Custom User 404');
    await testPath(404, '/exact', 'Exact Custom 404');
    await testPath(200, '/api/hello', 'Hello');
    await testPath(404, '/api/nothing', 'Custom User 404');
  })
);

test(
  '[vercel dev] handles miss after route',
  testFixtureStdio(
    'handle-miss-after-route',
    async (testPath: any) => {
      await testPath(200, '/post', 'Blog Post Page', {
        test: '1',
        override: 'one',
      });
    },
    { skipDeploy: true }
  )
);

test(
  '[vercel dev] handles miss after rewrite',
  testFixtureStdio(
    'handle-miss-after-rewrite',
    async (testPath: any) => {
      await testPath(200, '/post', 'Blog Post Page', {
        test: '1',
        override: 'one',
      });
      await testPath(200, '/blog/post', 'Blog Post Page', {
        test: '1',
        override: 'two',
      });
      await testPath(404, '/blog/about.html', undefined, {
        test: '1',
        override: 'two',
      });
    },
    { skipDeploy: true }
  )
);

test(
  '[vercel dev] does not display directory listing after 404',
  testFixtureStdio(
    'handle-miss-hide-dir-list',
    async (testPath: any) => {
      await testPath(404, '/post');
      await testPath(200, '/post/one.html', 'First Post');
    },
    { skipDeploy: true }
  )
);
