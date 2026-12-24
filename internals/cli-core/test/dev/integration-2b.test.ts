import { testFixtureStdio } from './utils';

test(
  '[vercel dev] test rewrites and redirects is case sensitive',
  testFixtureStdio('test-routing-case-sensitive', async (testPath: any) => {
    await testPath(200, '/Path', 'UPPERCASE');
    await testPath(200, '/path', 'lowercase');
    await testPath(308, '/GoTo', 'Redirecting...', {
      Location: '/upper.html',
    });
    await testPath(308, '/goto', 'Redirecting...', {
      Location: '/lower.html',
    });
  })
);

test(
  '[vercel dev] Use `@vercel/python` with Flask requirements.txt',
  testFixtureStdio('python-flask', async (testPath: any) => {
    const name = 'Alice';
    await testPath(200, `/api/hello/${name}`, new RegExp(`Hello, ${name}!`));
    await testPath(200, `/query?param=xyz`, /"received_param":"xyz"/);
    await testPath(200, `/headers`, (body: any, res: any) => {
      const { host } = new URL(res.url);
      expect(body).toBe(host);
    });
    await testPath(200, `/logo.svg`, (body: any, res: any) => {
      expect(res.headers.get('content-type')).toMatch(/image\/svg\+xml/);
      expect(body).toMatch(/<svg[\s\S]*<circle[\s\S]*\/>[\s\S]*<\/svg>/m);
    });
    await testPath(200, `/api/users`, /"users":\[/);
  })
);

test(
  '[vercel dev] Use `@vercel/python` with FastAPI requirements.txt',
  testFixtureStdio('python-fastapi', async (testPath: any) => {
    const name = 'Alice';
    await testPath(200, `/api/hello/${name}`, new RegExp(`Hello, ${name}!`));
    await testPath(200, `/query?param=xyz`, /"received_param":"xyz"/);
    await testPath(200, `/headers`, (body: any, res: any) => {
      const { host } = new URL(res.url);
      expect(body).toBe(host);
    });
    await testPath(200, `/logo.svg`, (body: any, res: any) => {
      expect(res.headers.get('content-type')).toMatch(/image\/svg\+xml/);
      expect(body).toMatch(/<svg[\s\S]*<circle[\s\S]*\/>[\s\S]*<\/svg>/m);
    });
    await testPath(200, `/api/users`, /"users":\[/);
  })
);

test(
  '[vercel dev] Should work with nested `tsconfig.json` files',
  testFixtureStdio('nested-tsconfig', async (testPath: any) => {
    await testPath(200, `/`, /Nested tsconfig.json test page/);
    await testPath(200, `/api`, 'Nested `tsconfig.json` API endpoint');
  })
);

test(
  '[vercel dev] Should force `tsc` option "module: commonjs" for `startDevServer()`',
  testFixtureStdio('force-module-commonjs', async (testPath: any) => {
    await testPath(200, `/`, /Force &quot;module: commonjs&quot; test page/);
    await testPath(
      200,
      `/api`,
      'Force "module: commonjs" JavaScript with ES Modules API endpoint'
    );
    await testPath(
      200,
      `/api/ts`,
      'Force "module: commonjs" TypeScript API endpoint'
    );
  })
);
