import { isIP } from 'net';
import { testFixtureStdio } from './utils';

test(
  '[vercel dev] Should support `*.go` API serverless functions with external modules',
  testFixtureStdio('go-external-module', async (testPath: any) => {
    await testPath(200, `/api`, 'hello from go!');
    await testPath(200, `/api/index`, 'hello from go!');
    await testPath(200, `/api/index.go`, 'hello from go!');
  })
);

test(
  '[vercel dev] Should support `*.go` API serverless functions with `go.work` and lib',
  testFixtureStdio('go-work-with-shared', async (testPath: any) => {
    // `vercel dev` builds with the newest supported toolchain, not the `go`
    // directive, so assert the shared lib is linked without pinning a version.
    await testPath(200, `/api`, /^hello:go1\.\d+(\.\d+)?\s*$/);
  })
);

// Skipping because it doesn't run yet on Node 22
test.skip(
  '[vercel dev] Should set the `ts-node` "target" to match Node.js version',
  testFixtureStdio('node-ts-node-target', async (testPath: any) => {
    await testPath(200, `/api/subclass`, '{"ok":true}');
    await testPath(
      200,
      `/api/array`,
      '{"months":[1,2,3,4,5,6,7,8,9,10,11,12]}'
    );

    await testPath(200, `/api/dump`, (body: any, res: any, isDev: any) => {
      const { host } = new URL(res.url);
      const { env, headers } = JSON.parse(body);

      // Test that the API endpoint receives the Vercel proxy request headers
      expect(headers['x-forwarded-host']).toBe(host);
      expect(headers['x-vercel-deployment-url']).toBe(host);
      expect(isIP(headers['x-real-ip'])).toBeTruthy();
      expect(isIP(headers['x-forwarded-for'])).toBeTruthy();
      expect(isIP(headers['x-vercel-forwarded-for'])).toBeTruthy();

      // Test that the API endpoint has the Vercel platform env vars defined.
      expect(env.NOW_REGION).toMatch(/^[a-z]{3}\d$/);
      if (isDev) {
        // Only dev is tested because in production these are opt-in.
        expect(env.VERCEL_URL).toBe(host);
        expect(env.VERCEL_REGION).toBe('dev1');
      }
    });
  })
);

test(
  '[vercel dev] Do not fail if `src` is missing',
  testFixtureStdio('missing-src-property', async (testPath: any) => {
    await testPath(200, '/', /hello:index.txt/m);
    await testPath(404, '/i-do-not-exist');
  })
);
