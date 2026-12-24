import { join, resolve } from 'path';
import stripAnsi from 'strip-ansi';
import getPort from 'get-port';
import _execa from 'execa';
import { nukeProcessTree, testFixtureStdio, webSocketEcho } from './utils';

const binaryPath = resolve(__dirname, '../../scripts/start.js');

test(
  '[vercel dev] 25-nextjs-src-dir',
  testFixtureStdio('25-nextjs-src-dir', async (testPath: any) => {
    await testPath(200, '/', /Next.js \+ Node.js API/m);
  })
);

test(
  '[vercel dev] Next.js upgradeWebSocket',
  withLocalDev('nextjs-websocket', async port => {
    await expect(webSocketEcho(port, '/api/ws', 'hello')).resolves.toBe(
      'echo:hello'
    );
  })
);

test(
  '[vercel dev] 27-zero-config-env',
  testFixtureStdio(
    '27-zero-config-env',
    async (testPath: any) => {
      await testPath(200, '/api/print', /build-and-runtime/m);
      await testPath(200, '/', /build-and-runtime/m);
    },
    { skipDeploy: true }
  )
);

test(
  '[vercel dev] 28-vercel-json-and-ignore',
  testFixtureStdio('28-vercel-json-and-ignore', async (testPath: any) => {
    await testPath(200, '/api/one', 'One');
    await testPath(404, '/api/two');
    await testPath(200, '/api/three', 'One');
  })
);

test(
  '[vercel dev] 30-next-image-optimization',
  testFixtureStdio('30-next-image-optimization', async (testPath: any) => {
    const toUrl = (url: any, w: any, q: any) => {
      // @ts-ignore
      const query = new URLSearchParams();
      query.append('url', url);
      query.append('w', w);
      query.append('q', q);
      return `/_next/image?${query}`;
    };

    const expectHeader = (accept: any) => ({
      'content-type': accept,
      'cache-control': 'public, max-age=0, must-revalidate',
    });
    const fetchOpts = (accept: any) => ({ method: 'GET', headers: { accept } });
    await testPath(200, '/', /Home Page/m);
    await testPath(
      200,
      toUrl('/test.jpg', 64, 100),
      null,
      expectHeader('image/webp'),
      fetchOpts('image/webp')
    );
    await testPath(
      200,
      toUrl('/test.png', 64, 90),
      null,
      expectHeader('image/webp'),
      fetchOpts('image/webp')
    );
    /*
     * Disabled gif in https://github.com/vercel/next.js/pull/22253
     * Eventually we should enable again when `next dev` supports it
    await testPath(
      200,
      toUrl('/test.gif', 64, 80),
      null,
      expectHeader('image/webp'),
      fetchOpts('image/webp')
    );
    */
    /*
     * Disabled svg in https://github.com/vercel/next.js/pull/34431
     * We can test for 400 status since config option is not enabled.
     */
    await testPath(400, toUrl('/test.svg', 64, 70));
    /* Disabled bmp because `next dev` bypasses
     * and production will convert. Eventually
     * we can enable once `next dev` supports it.
    await testPath(
      200,
      toUrl('/test.bmp', 64, 50),
      null,
      expectHeader('image/bmp'),
      fetchOpts('image/webp')
    );
    */
    // animated gif should bypass: serve as-is
    await testPath(
      200,
      toUrl('/animated.gif', 64, 60),
      null,
      expectHeader('image/gif'),
      fetchOpts('image/webp')
    );
  })
);

function withLocalDev(
  fixtureName: string,
  fn: (port: number) => Promise<void>
) {
  return async () => {
    const cwd = join(__dirname, 'fixtures', fixtureName);
    const port = await getPort();
    let stdout = '';
    let stderr = '';

    await _execa('npm', ['install'], {
      cwd,
      shell: true,
      stdio: 'inherit',
    });

    const dev = _execa(
      binaryPath,
      ['dev', '--local', '--yes', '--listen', String(port)],
      {
        cwd,
        env: { ...process.env, __VERCEL_SKIP_DEV_CMD: '1' },
        reject: false,
        shell: true,
        stdio: 'pipe',
      }
    );

    dev.stdout?.setEncoding('utf8');
    dev.stderr?.setEncoding('utf8');
    dev.stdout?.on('data', chunk => {
      stdout += chunk;
    });
    dev.stderr?.on('data', chunk => {
      stderr += chunk;
    });

    try {
      await waitForReady(() => `${stdout}\n${stderr}`);
      await fn(port);
    } finally {
      if (dev.pid) {
        await nukeProcessTree(dev.pid);
      } else {
        dev.kill('SIGTERM', { forceKillAfterTimeout: 5000 });
      }
      await dev.catch(() => null);
    }

    if (dev.exitCode && dev.exitCode !== 0 && dev.exitCode !== 143) {
      throw new Error(
        `vc dev exited with ${dev.exitCode}:\n${stdout}\n${stderr}`
      );
    }
  };
}

async function waitForReady(readOutput: () => string) {
  const start = Date.now();
  while (Date.now() - start < 60_000) {
    const output = stripAnsi(readOutput());
    if (output.includes('Ready! Available at')) return;
    if (output.includes('Command failed') || output.includes('Error:')) {
      throw new Error(output);
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }

  throw new Error(`Timed out waiting for vc dev:\n${readOutput()}`);
}
