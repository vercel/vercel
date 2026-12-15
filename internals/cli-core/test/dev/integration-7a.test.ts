import fs from 'fs-extra';
import { join } from 'path';
import { fixture, sleep, testFixtureStdio } from './utils';
import nodeFetch from '../../src/util/fetch';

test(
  '[vercel dev] should prioritize index.html over other file named index.*',
  testFixtureStdio('index-html-priority', async (testPath: any) => {
    await testPath(200, '/', 'This is index.html');
    await testPath(200, '/index.css', 'This is index.css');
  })
);

test(
  '[vercel dev] Should support `*.go` API serverless functions',
  testFixtureStdio('go', async (testPath: any) => {
    await testPath(200, `/api`, 'This is the index page');
    await testPath(200, `/api/index`, 'This is the index page');
    await testPath(200, `/api/index.go`, 'This is the index page');
    await testPath(200, `/api/another`, 'This is another page');
    await testPath(200, '/api/another.go', 'This is another page');
    await testPath(200, `/api/foo`, 'Req Path: /api/foo');
    await testPath(200, `/api/bar`, 'Req Path: /api/bar');
  })
);

test(
  '[vercel dev] Should support Go standalone server mode',
  testFixtureStdio('go-standalone', async (testPath: any) => {
    await testPath(200, `/`, 'Standalone Go: /');
    await testPath(
      200,
      `/some/nested/path`,
      'Standalone Go: /some/nested/path'
    );
  })
);

test(
  '[vercel dev] Should persist and reload Node standalone servers without package.json',
  testFixtureStdio('node-standalone', async (_: unknown, port: number) => {
    interface NodeStandaloneResponse {
      instanceId: string;
      marker: string;
      pid: number;
      requestCount: number;
      url: string;
    }

    const requestDev = async (path: string) => {
      const response = await nodeFetch(`http://localhost:${port}${path}`);
      expect(response.status).toBe(200);
      return (await response.json()) as NodeStandaloneResponse;
    };

    const devInstance = await requestDev('/');
    expect(devInstance.url).toBe('/');
    expect(devInstance.marker).toBe('initial');

    const secondResponse = await requestDev('/some/nested/path');
    expect(secondResponse.url).toBe('/some/nested/path');
    expect(secondResponse.marker).toBe('initial');
    expect(secondResponse.instanceId).toBe(devInstance.instanceId);
    expect(secondResponse.pid).toBe(devInstance.pid);
    expect(secondResponse.requestCount).toBe(devInstance.requestCount + 1);

    const serverPath = join(fixture('node-standalone'), 'server.ts');
    const originalSource = await fs.readFile(serverPath, 'utf8');

    try {
      await fs.writeFile(
        serverPath,
        originalSource.replace(
          "const marker = 'initial';",
          "const marker = 'updated';"
        )
      );

      const deadline = Date.now() + 15_000;
      let updatedResponse: NodeStandaloneResponse | undefined;
      while (Date.now() < deadline) {
        try {
          const response = await requestDev('/reloaded');
          if (response.marker === 'updated') {
            updatedResponse = response;
            break;
          }
        } catch {
          // The previous server may be shutting down between polling requests.
        }
        await sleep(100);
      }

      expect(updatedResponse?.url).toBe('/reloaded');
      expect(updatedResponse?.instanceId).not.toBe(devInstance.instanceId);
      expect(updatedResponse?.requestCount).toBe(1);
    } finally {
      await fs.writeFile(serverPath, originalSource);
    }
  })
);
