import fs from 'fs-extra';
import { join } from 'path';
import { fixture, testFixtureStdio, validateResponseHeaders } from './utils';
import nodeFetch, { type Response } from '../../src/util/fetch';

test(
  '[vercel dev] Middleware with error at init',
  testFixtureStdio('middleware-error-at-init', async (testPath: any) => {
    /*
      These assertions check two possible options because a deployed test
      of this scenario produces one result that the dev server can't currently
      replicate.
    */
    const devCode = 'MIDDLEWARE_INVOCATION_FAILED';
    const deploymentCode = 'INTERNAL_SERVER_ERROR';

    await testPath(500, '/', new RegExp(`${devCode}|${deploymentCode}`, 'g'));
  })
);

test(
  '[vercel dev] Middleware with an explicit 500 response',
  testFixtureStdio('middleware-500-response', async (testPath: any) => {
    await testPath(500, '/', 'Example Error');
  })
);

test(
  '[vercel dev] Middleware with `matchers` config',
  testFixtureStdio('middleware-matchers', async (testPath: any) => {
    await testPath(404, '/');
    await testPath(404, '/another');
    await testPath(
      200,
      '/about/page',
      '{"pathname":"/about/page","search":"","fromMiddleware":true}'
    );
    await testPath(
      200,
      '/dashboard/home',
      '{"pathname":"/dashboard/home","search":"","fromMiddleware":true}'
    );
    await testPath(
      200,
      '/dashboard/home?a=b',
      '{"pathname":"/dashboard/home","search":"?a=b","fromMiddleware":true}'
    );
  })
);

test(
  '[vercel dev] restarts dev process when `devCommand` setting is modified',
  testFixtureStdio(
    'project-settings-override',
    async (_testPath: any, port: any) => {
      const directory = fixture('project-settings-override');
      const vercelJsonPath = join(directory, 'vercel.json');
      const originalVercelJson = await fs.readJSON(vercelJsonPath);

      try {
        const originalResponse = await nodeFetch(
          `http://localhost:${port}/index.txt`
        );
        validateResponseHeaders(originalResponse);
        const body = await originalResponse.text();
        expect(body.trim()).toEqual('This is the original');
        expect(originalResponse.status).toBe(200);

        await fs.writeJSON(vercelJsonPath, {
          devCommand: 'serve -p $PORT overridden',
        });

        const overriddenResponse = await nodeFetch(
          `http://localhost:${port}/index.txt`
        );
        validateResponseHeaders(overriddenResponse);
        const body2 = await overriddenResponse.text();
        expect(body2.trim()).toEqual('This is the overridden!');
        expect(overriddenResponse.status).toBe(200);
      } finally {
        await fs.writeJSON(vercelJsonPath, originalVercelJson);
      }
    },
    { skipDeploy: true }
  )
);

test(
  '[vercel dev] sends the platform proxy request headers to the frontend dev server',
  testFixtureStdio(
    'dev-proxy-headers-and-env',
    async (testPath: any, port: number) => {
      await testPath(200, '/', (body: string) => {
        const { headers, env } = JSON.parse(body);
        expect(headers['x-vercel-deployment-url']).toBe(`localhost:${port}`);
        expect(env.NOW_REGION).toBe('dev1');
      });
    },
    { skipDeploy: true }
  )
);

test(
  '[vercel dev] Middleware can override request headers',
  testFixtureStdio(
    'middleware-request-headers-override',
    async (testPath: any) => {
      await testPath(
        200,
        '/api/dump-headers',
        (actual: string, res: Response) => {
          // Headers sent to the API route.
          const headers = JSON.parse(actual);

          // Preserved headers.
          expect(headers).toHaveProperty(
            'x-from-client-a',
            'hello from client'
          );

          // Headers added/modified by the middleware.
          expect(headers).toHaveProperty(
            'x-from-client-b',
            'hello from middleware'
          );
          expect(headers).toHaveProperty('x-from-middleware-a', 'hello a!');
          expect(headers).toHaveProperty('x-from-middleware-b', 'hello b!');

          // Headers deleted by the middleware.
          expect(headers).not.toHaveProperty('x-from-client-c');

          // Internal headers should not be visible from API routes.
          expect(headers).not.toHaveProperty('x-middleware-override-headers');
          expect(headers).not.toHaveProperty(
            'x-middleware-request-from-middleware-a'
          );
          expect(headers).not.toHaveProperty(
            'x-middleware-request-from-middleware-b'
          );

          // Request headers should not be visible from clients.
          const respHeaders = Object.fromEntries(res.headers.entries());
          expect(respHeaders).not.toHaveProperty(
            'x-middleware-override-headers'
          );
          expect(respHeaders).not.toHaveProperty(
            'x-middleware-request-from-middleware-a'
          );
          expect(respHeaders).not.toHaveProperty(
            'x-middleware-request-from-middleware-b'
          );
          expect(respHeaders).not.toHaveProperty('from-middleware-a');
          expect(respHeaders).not.toHaveProperty('from-middleware-b');
          expect(respHeaders).not.toHaveProperty('x-from-client-a');
          expect(respHeaders).not.toHaveProperty('x-from-client-b');
          expect(respHeaders).not.toHaveProperty('x-from-client-c');
        },
        /*expectedHeaders=*/ {},
        {
          headers: {
            'x-from-client-a': 'hello from client',
            'x-from-client-b': 'hello from client',
            'x-from-client-c': 'hello from client',
          },
        }
      );
    },
    { skipDeploy: true }
  )
);
