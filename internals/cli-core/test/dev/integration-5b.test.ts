import assert from 'assert';
import ms from 'ms';
import fs from 'fs-extra';
import { join } from 'path';
import {
  fixture,
  sleep,
  testFixture,
  testFixtureStdio,
  validateResponseHeaders,
} from './utils';
import nodeFetch from '../../src/util/fetch';

test('[vercel dev] render warning for empty cwd dir', async () => {
  const directory = fixture('empty');
  const { dev, port } = await testFixture(directory, {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    dev.unref();

    // Monitor `stderr` for the warning
    assert(dev.stderr);
    dev.stderr.setEncoding('utf8');
    const msg = 'There are no files inside your deployment.';
    await new Promise<void>(resolve => {
      assert(dev.stderr);
      dev.stderr.on('data', (str: string) => {
        if (str.includes(msg)) {
          resolve();
        }
      });
    });

    // Issue a request to ensure a 404 response
    await sleep(ms('3s'));
    const response = await nodeFetch(`http://localhost:${port}`);
    validateResponseHeaders(response);
    expect(response.status).toBe(404);
  } finally {
    await dev.kill();
  }
});

test('[vercel dev] do not rebuild for changes in the output directory', async () => {
  const directory = fixture('output-is-source');

  const { dev, port } = await testFixture(directory, {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    dev.unref();

    const stderr: any = [];
    const start = Date.now();

    assert(dev.stderr);
    dev.stderr.on('data', (str: any) => stderr.push(str));

    while (stderr.join('').includes('Ready') === false) {
      await sleep(ms('3s'));

      if (Date.now() - start > ms('30s')) {
        console.log('stderr:', stderr.join(''));
        break;
      }
    }

    const resp1 = await nodeFetch(`http://localhost:${port}`);
    const text1 = await resp1.text();
    expect(text1.trim()).toBe('hello first');

    await fs.writeFile(join(directory, 'public', 'index.html'), 'hello second');

    await sleep(ms('3s'));

    const resp2 = await nodeFetch(`http://localhost:${port}`);
    const text2 = await resp2.text();
    expect(text2.trim()).toBe('hello second');
  } finally {
    await dev.kill();
  }
});

test(
  '[vercel dev] test cleanUrls serve correct content',
  testFixtureStdio('test-clean-urls', async (testPath: any) => {
    await testPath(200, '/', 'Index Page');
    await testPath(200, '/about', 'About Page');
    await testPath(200, '/sub', 'Sub Index Page');
    await testPath(200, '/sub/another', 'Sub Another Page');
    await testPath(200, '/style.css', 'body { color: green }');
    await testPath(308, '/index.html', 'Redirecting...', {
      Location: '/',
    });
    await testPath(308, '/about.html', 'Redirecting...', {
      Location: '/about',
    });
    await testPath(308, '/sub/index.html', 'Redirecting...', {
      Location: '/sub',
    });
    await testPath(308, '/sub/another.html', 'Redirecting...', {
      Location: '/sub/another',
    });
  })
);

test(
  '[vercel dev] test cleanUrls serve correct content when using `outputDirectory`',
  testFixtureStdio(
    'test-clean-urls-with-output-directory',
    async (testPath: any) => {
      await testPath(200, '/', 'Index Page');
      await testPath(200, '/about', 'About Page');
      await testPath(200, '/sub', 'Sub Index Page');
      await testPath(200, '/sub/another', 'Sub Another Page');
      await testPath(200, '/style.css', 'body { color: green }');
      await testPath(308, '/index.html', 'Redirecting...', {
        Location: '/',
      });
      await testPath(308, '/about.html', 'Redirecting...', {
        Location: '/about',
      });
      await testPath(308, '/sub/index.html', 'Redirecting...', {
        Location: '/sub',
      });
      await testPath(308, '/sub/another.html', 'Redirecting...', {
        Location: '/sub/another',
      });
    }
  )
);
