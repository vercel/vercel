import assert from 'assert';
import { exec, fixture, testFixture, testFixtureStdio } from './utils';

test('[vercel dev] validate redirects', async () => {
  const directory = fixture('invalid-redirects');
  const output = await exec(directory);

  expect(output.exitCode).toBe(1);
  expect(output.stderr).toMatch(
    /Invalid vercel\.json - `redirects\[0\].statusCode` should be integer/m
  );
});

test('[vercel dev] validate headers', async () => {
  const directory = fixture('invalid-headers');
  const output = await exec(directory);

  expect(output.exitCode).toBe(1);
  expect(output.stderr).toMatch(
    /Invalid vercel\.json - `headers\[0\].headers\[0\].value` should be string/m
  );
});

test('[vercel dev] validate env var names', async () => {
  const directory = fixture('invalid-env-var-name');
  const { dev } = await testFixture(directory);

  try {
    let stderr = '';

    await new Promise<void>((resolve, reject) => {
      assert(dev.stderr);
      dev.stderr.on('data', (b: string) => {
        stderr += b;
        if (
          stderr.includes('Ignoring env var "1" because name is invalid') &&
          stderr.includes(
            'The name contains invalid characters. Only letters, digits, and underscores are allowed. Furthermore, the name should not start with a digit'
          )
        ) {
          resolve();
        }
      });

      dev.on('error', reject);
      dev.on('close', resolve);
    });
  } finally {
    await dev.kill();
  }
});

test(
  '[vercel dev] test rewrites with segments serve correct content',
  testFixtureStdio('test-rewrites-with-segments', async (testPath: any) => {
    await testPath(200, '/api/users/first', 'first');
    await testPath(200, '/api/fourty-two', '42');
    await testPath(200, '/rand', '42');
    await testPath(200, '/api/dynamic', 'dynamic');
    await testPath(404, '/api');
  })
);

test(
  '[vercel dev] test rewrites serve correct content',
  testFixtureStdio('test-rewrites', async (testPath: any) => {
    await testPath(200, '/hello', 'Hello World');
    await testPath(425, '/status-rewrite-425', 'Hello World');
  })
);

test(
  '[vercel dev] test rewrites and redirects serve correct external content',
  testFixtureStdio(
    'test-external-rewrites-and-redirects',
    async (testPath: any) => {
      const vcRobots = `https://vercel.com/robots.txt`;
      await testPath(200, '/rewrite', /User-Agent: \*/m);
      await testPath(308, '/redirect', `Redirecting...`, {
        Location: vcRobots,
      });
      await testPath(307, '/tempRedirect', `Redirecting...`, {
        Location: vcRobots,
      });
    }
  )
);

test(
  '[vercel dev] bulkRedirectsPath applies before other routing',
  testFixtureStdio(
    'test-bulk-redirects',
    async (testPath: any) => {
      await testPath(200, '/', 'Hello World');
      await testPath(308, '/old-blog', 'Redirecting...', {
        Location: '/blog',
      });
      await testPath(308, '/OLD-BLOG', 'Redirecting...', {
        Location: '/blog',
      });
      await testPath(307, '/old-about', 'Redirecting...', {
        Location: '/about',
      });
      await testPath(301, '/old-contact', 'Redirecting...', {
        Location: '/contact',
      });
      await testPath(307, '/drop-query?foo=1', 'Redirecting...', {
        Location: '/dropped',
      });
      await testPath(307, '/keep-query?foo=1', 'Redirecting...', {
        Location: '/kept?foo=1',
      });
      await testPath(307, '/conflict', 'Redirecting...', {
        Location: '/from-bulk',
      });
      await testPath(308, '/only-json', 'Redirecting...', {
        Location: '/from-vercel-json-only',
      });
    },
    // New fixture projects get Deployment Protection, so the helper's
    // production fetch 302s to vercel.com/sso-api before local assertions.
    { skipDeploy: true }
  )
);
