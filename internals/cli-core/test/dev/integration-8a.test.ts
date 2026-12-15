import ms from 'ms';
import fs, { mkdirp } from 'fs-extra';
import { join } from 'path';
import {
  fixture,
  sleep,
  testFixtureStdio,
  validateResponseHeaders,
} from './utils';
import nodeFetch from '../../src/util/fetch';

test(
  '[vercel dev] should serve custom 404 when `trailingSlash: true`',
  testFixtureStdio('test-trailing-slash-custom-404', async (testPath: any) => {
    await testPath(200, '/', 'This is the home page');
    await testPath(200, '/about.html', 'The about page');
    await testPath(200, '/contact/', 'Contact Subdirectory');
    await testPath(404, '/nothing/', 'Custom 404 Page');
  })
);

test(
  '[vercel dev] test trailingSlash false serve correct content',
  testFixtureStdio('test-trailing-slash-false', async (testPath: any) => {
    await testPath(200, '/', 'Index Page');
    await testPath(200, '/index.html', 'Index Page');
    await testPath(200, '/about.html', 'About Page');
    await testPath(200, '/sub', 'Sub Index Page');
    await testPath(200, '/sub/index.html', 'Sub Index Page');
    await testPath(200, '/sub/another.html', 'Sub Another Page');
    await testPath(200, '/style.css', 'body { color: green }');
    await testPath(308, '/about.html/', 'Redirecting...', {
      Location: '/about.html',
    });
    await testPath(308, '/sub/', 'Redirecting...', {
      Location: '/sub',
    });
    await testPath(308, '/sub/another.html/', 'Redirecting...', {
      Location: '/sub/another.html',
    });
  })
);

test(
  '[vercel dev] throw when invalid builder routes detected',
  testFixtureStdio(
    'invalid-builder-routes',
    async (testPath: any) => {
      await testPath(
        500,
        '/',
        /Route at index 0 has invalid `src`\/`source` regular expression/m
      );
    },
    { skipDeploy: true }
  )
);

// n.b. this test requires the project 00-list-directory to have directory listing
// enabled at 00-list-directory/settings/advanced
test(
  '[vercel dev] 00-list-directory',
  testFixtureStdio('00-list-directory', async (testPath: any) => {
    await testPath(200, '/', /Files within/m);
    await testPath(200, '/', /test[0-3]\.txt/m);
    await testPath(200, '/', /\.well-known/m);
    await testPath(200, '/.well-known/keybase.txt', 'proof goes here');
  })
);

test(
  '[vercel dev] 01-node',
  testFixtureStdio('01-node', async (testPath: any) => {
    await testPath(200, '/', /A simple deployment with the Vercel API!/m);
  })
);

test(
  '[vercel dev] add a `api/fn.ts` when `api` does not exist at startup`',
  testFixtureStdio('no-api', async (_testPath: any, port: any) => {
    const directory = fixture('no-api');
    const apiDir = join(directory, 'api');

    try {
      {
        const response = await nodeFetch(
          `http://localhost:${port}/api/new-file`
        );
        validateResponseHeaders(response);
        expect(response.status).toBe(404);
      }

      const fileContents = `
          export const config = {
            runtime: 'edge'
          }

          export default async function edge(request, event) {
            return new Response('from new file');
          }
        `;

      await mkdirp(apiDir);
      await fs.writeFile(join(apiDir, 'new-file.js'), fileContents);

      // Wait until file events have been processed
      await sleep(ms('1s'));

      {
        const response = await nodeFetch(
          `http://localhost:${port}/api/new-file`
        );
        validateResponseHeaders(response);
        const body = await response.text();
        expect(body.trim()).toBe('from new file');
      }
    } finally {
      await fs.remove(apiDir);
    }
  })
);

describe('[vercel dev] Express', () => {
  test(
    '[vercel dev] Express no export',
    testFixtureStdio(
      'express-no-export',
      async (_testPath: any, port: any) => {
        const res = await nodeFetch(`http://localhost:${port}`);
        validateResponseHeaders(res);
        const json = await res.json();
        expect(json).toHaveProperty('message', 'Hello Express!');

        const res2 = await nodeFetch(`http://localhost:${port}/test.json`);
        validateResponseHeaders(res2);
        const json2 = await res2.json();
        expect(json2).toHaveProperty('message', 'Hello Express!');
      },
      { skipDeploy: true }
    )
  );
});

describe('[vercel dev] ESM edge functions', () => {
  test(
    '[vercel dev] ESM .js type=module',
    testFixtureStdio(
      'esm-js-edge-module',
      async (_testPath: any, port: any) => {
        const res = await nodeFetch(`http://localhost:${port}/api/data`);
        validateResponseHeaders(res);
        const json = await res.json();
        expect(json).toHaveProperty('isLeapYear');
      },
      { skipDeploy: true }
    )
  );

  test(
    '[vercel dev] ESM .ts type=module',
    testFixtureStdio(
      'esm-ts-edge-module',
      async (_testPath: any, port: any) => {
        const res = await nodeFetch(`http://localhost:${port}/api/data`);
        validateResponseHeaders(res);
        const json = await res.json();
        expect(json).toHaveProperty('isLeapYear');
      },
      { skipDeploy: true }
    )
  );

  test(
    '[vercel dev] ESM .js type=commonjs',
    testFixtureStdio(
      'esm-js-edge-no-module',
      async (_testPath: any, port: any) => {
        const res = await nodeFetch(`http://localhost:${port}/api/data`);
        validateResponseHeaders(res);
        const json = await res.json();
        expect(json).toHaveProperty('isLeapYear');
      },
      { skipDeploy: true }
    )
  );

  test(
    '[vercel dev] ESM .ts type=commonjs',
    testFixtureStdio(
      'esm-ts-edge-no-module',
      async (_testPath: any, port: any) => {
        const res = await nodeFetch(`http://localhost:${port}/api/data`);
        validateResponseHeaders(res);
        const json = await res.json();
        expect(json).toHaveProperty('isLeapYear');
      },
      { skipDeploy: true }
    )
  );
});

describe('[vercel dev] ESM serverless functions', () => {
  test(
    '[vercel dev] ESM .js type=module',
    testFixtureStdio(
      'esm-js-nodejs-module',
      async (_testPath: any, port: any) => {
        const res = await nodeFetch(`http://localhost:${port}/api/data`);
        validateResponseHeaders(res);
        const json = await res.json();
        expect(json).toHaveProperty('isLeapYear');
      },
      { skipDeploy: true }
    )
  );

  test(
    '[vercel dev] ESM .ts type=module',
    testFixtureStdio(
      'esm-ts-nodejs-module',
      async (_testPath: any, port: any) => {
        const res = await nodeFetch(`http://localhost:${port}/api/data`);
        validateResponseHeaders(res);
        const json = await res.json();
        expect(json).toHaveProperty('isLeapYear');
      },
      { skipDeploy: true }
    )
  );

  test(
    '[vercel dev] ESM .js type=commonjs',
    testFixtureStdio(
      'esm-js-nodejs-no-module',
      async (_testPath: any, port: any) => {
        const res = await nodeFetch(`http://localhost:${port}/api/data`);
        validateResponseHeaders(res);
        const json = await res.json();
        expect(json).toHaveProperty('isLeapYear');
      },
      { skipDeploy: true }
    )
  );

  test(
    '[vercel dev] ESM .ts type=commonjs',
    testFixtureStdio(
      'esm-ts-nodejs-no-module',
      async (_testPath: any, port: any) => {
        const res = await nodeFetch(`http://localhost:${port}/api/data`);
        validateResponseHeaders(res);
        const json = await res.json();
        expect(json).toHaveProperty('isLeapYear');
      },
      { skipDeploy: true }
    )
  );

  test(
    '[vercel dev] TypeScript importing another TS file, type=commonjs',
    testFixtureStdio(
      'vercel-ts-test',
      async (_testPath: any, port: number) => {
        const res = await nodeFetch(`http://localhost:${port}/api/test`);
        validateResponseHeaders(res);
        const text = await res.text();
        expect(text).toEqual('Hello, Batman!');
      },
      { skipDeploy: true }
    )
  );
});

describe('[vercel dev] Hono', () => {
  test(
    '[vercel dev] Hono with public folder',
    testFixtureStdio(
      'hono-no-export',
      async (_testPath: any, port: number) => {
        const res = await nodeFetch(`http://localhost:${port}/test.json`);
        validateResponseHeaders(res);
        const json2 = await res.json();
        expect(json2).toHaveProperty('message', 'Hello Hono!');
      },
      { skipDeploy: true }
    )
  );
});
