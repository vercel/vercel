import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { FileBlob, Lambda } from '@vercel/build-utils';

const exec = promisify(execFile);
function bounded<T>(promise: Promise<T>, ms = 5_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Runtime operation timed out')),
      ms
    );
    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}
const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const rustPackageRoot = join(packageRoot, '../rust');
const require = createRequire(import.meta.url);
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');

type Frame = {
  type: string;
  payload: {
    httpPort?: number;
    exitCode?: number;
    context?: { invocationId: string; requestId: number };
  };
};

async function until(predicate: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await pause(10);
  }
  throw new Error('Timed out waiting for packaged runtime');
}

function request(
  path: string,
  id?: number,
  body?: string,
  chunked = false,
  te = false
) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request(
      `http://127.0.0.1:3000${path}`,
      {
        method: body === undefined ? 'GET' : 'POST',
        agent: false,
        headers: {
          'X-Forwarded-Host': 'runtime.example',
          // Put TE after forwarded Host to cover ordering in the real binary.
          ...(te ? { Te: 'trailers' } : {}),
          'X-Vercel-Internal-Secret': 'must-not-reach-app',
          ...(id === undefined
            ? {}
            : {
                'X-Vercel-Internal-Invocation-Id': 'packaged',
                'X-Vercel-Internal-Request-Id': String(id),
              }),
          ...(body !== undefined && !chunked
            ? { 'Content-Length': Buffer.byteLength(body) }
            : {}),
        },
      },
      res => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () =>
          resolve({
            status: res.statusCode!,
            body: Buffer.concat(chunks).toString(),
          })
        );
      }
    );
    req.setTimeout(25_000, () =>
      req.destroy(new Error('Runtime request timed out'))
    );
    req.on('error', reject);
    req.end(body);
  });
}

// These are Linux ELF executables. test-e2e's CI matrix runs this file on Ubuntu;
// the general Go test matrix also includes macOS/Windows, which cannot run them.
describe.runIf(process.platform === 'linux' && process.arch === 'x64').each([
  { engine: 'legacy', flag: '' },
  { engine: 'experimental', flag: '1' },
])('packaged Go runtime ($engine)', ({ engine, flag }) => {
  let work: string;
  let layout: string;
  let lambda: Lambda;
  let sequence = 0;
  let active:
    | {
        frames: Frame[];
        errors: string[];
        exited: Promise<{
          code: number | null;
          signal: NodeJS.Signals | null;
        }>;
        stop: () => Promise<void>;
      }
    | undefined;

  beforeAll(async () => {
    // Build the actual package entrypoint and copied binaries. No compiler,
    // Lambda packager, spawn or HTTP module is mocked in this suite.
    await exec(process.execPath, ['build.mjs'], { cwd: packageRoot });
    await exec(process.execPath, ['build.mjs'], { cwd: rustPackageRoot });
    work = await mkdtemp(join(tmpdir(), 'vercel-go-proxy-'));
    const app = join(work, 'app');
    await cp(join(packageRoot, 'test/fixtures/standalone-proxy-runtime'), app, {
      recursive: true,
    });
    const runtime = require(
      join(packageRoot, 'dist/index.js')
    ) as typeof import('../src/index');
    const result = await runtime.build({
      files: {},
      entrypoint: 'main.go',
      workPath: app,
      repoRootPath: app,
      config: { framework: 'go' },
      meta: { skipDownload: true },
    });
    expect(result.resultVersion).toBe(2);
    lambda = (result.result as { output: Record<string, Lambda> }).output.go;
    layout = join(work, 'lambda');
    await mkdir(layout);
    for (const name of ['executable', 'user-server']) {
      const file = lambda.files[name] as FileBlob;
      await writeFile(join(layout, name), file.data, { mode: file.mode });
    }
  }, 120_000);

  afterEach(async () => {
    if (active) {
      await active.stop();
      expect(active.errors).toEqual([]);
      active = undefined;
    }
  });
  afterAll(async () => {
    if (work) await rm(work, { recursive: true, force: true });
  });

  async function start(mode = '', ipc = true) {
    const frames: Frame[] = [];
    const errors: string[] = [];
    const sockets = new Set<net.Socket>();
    const socketPath = join(work, `ipc-${++sequence}.sock`);
    const collector = ipc
      ? net.createServer(socket => {
          sockets.add(socket);
          let buffer = Buffer.alloc(0);
          socket.on('close', () => sockets.delete(socket));
          socket.on('data', chunk => {
            buffer = Buffer.concat([buffer, chunk]);
            let end: number;
            while ((end = buffer.indexOf(0)) >= 0) {
              try {
                frames.push(JSON.parse(buffer.subarray(0, end).toString()));
              } catch (error) {
                errors.push(String(error));
              }
              buffer = buffer.subarray(end + 1);
            }
          });
        })
      : undefined;
    if (collector) {
      await new Promise<void>((resolve, reject) => {
        collector.once('error', reject);
        collector.listen(socketPath, resolve);
      });
    }
    const child = spawn('./executable', [], {
      cwd: layout,
      detached: true,
      env: {
        ...process.env,
        VERCEL_EXPERIMENTAL_IPC_PROXY: flag,
        VERCEL_IPC_PATH: ipc ? socketPath : '',
        GO_PROXY_TEST_EXIT: mode,
        VERCEL_SERVICE_ROUTE_PREFIX_STRIP: 'true',
        VERCEL_SERVICE_ROUTE_PREFIX: '/service',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', chunk => (output += chunk));
    child.stderr.on('data', chunk => (output += chunk));
    const exited = new Promise<{
      code: number | null;
      signal: NodeJS.Signals | null;
    }>(resolve => {
      child.once('exit', (code, signal) => resolve({ code, signal }));
      child.once('error', error => {
        errors.push(`${error}\n${output}`);
        resolve({ code: null, signal: null });
      });
    });
    active = {
      frames,
      errors,
      exited,
      async stop() {
        if (child.pid) {
          try {
            process.kill(-child.pid, 'SIGKILL');
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
          }
        }
        await exited;
        for (const socket of sockets) socket.destroy();
        if (collector)
          await new Promise<void>(resolve => collector.close(() => resolve()));
        await rm(socketPath, { force: true });
      },
    };
    return active;
  }

  async function ready() {
    await until(async () => {
      try {
        return (await request('/_vercel/ping', 999)).body === 'OK';
      } catch {
        return false;
      }
    });
  }
  function ends() {
    return active!.frames.filter(frame => frame.type === 'end');
  }
  async function completions(ids: number[]) {
    await until(() => ends().length >= ids.length);
    expect(
      ends()
        .map(frame => frame.payload.context?.requestId)
        .sort((a, b) => a! - b!)
    ).toEqual(ids);
    expect(
      ends().every(frame => frame.payload.context?.invocationId === 'packaged')
    ).toBe(true);
  }

  it('packages identical shared architecture binaries and licenses for Go and Rust', async () => {
    expect(lambda.runtimeLanguage).toBe('go');
    expect(lambda.supportsResponseStreaming).toBe(true);
    const executable = (lambda.files.executable as FileBlob).data as Buffer;
    expect(hash(executable)).toBe(
      hash(await readFile(join(packageRoot, 'bin/proxy-linux-amd64')))
    );
    const sharedPackageRoot = dirname(
      require.resolve('@vercel-internals/ipc-proxy/package.json')
    );
    const license = await readFile(
      join(sharedPackageRoot, 'bootstrap/LICENSE.nextjs')
    );
    expect(license.toString()).toContain('The MIT License (MIT)');
    for (const runtimeRoot of [packageRoot, rustPackageRoot]) {
      expect((await readdir(join(runtimeRoot, 'bin'))).sort()).toEqual([
        'LICENSE.nextjs',
        'proxy-linux-amd64',
        'proxy-linux-arm64',
      ]);
      expect(await readFile(join(runtimeRoot, 'bin/LICENSE.nextjs'))).toEqual(
        license
      );
    }
    for (const [arch, machine] of [
      ['amd64', 62],
      ['arm64', 183],
    ] as const) {
      const name = `proxy-linux-${arch}`;
      const binary = await readFile(join(sharedPackageRoot, 'bin', name));
      expect(binary.subarray(0, 4).toString('hex')).toBe('7f454c46');
      expect(binary.readUInt16LE(18)).toBe(machine);
      for (const runtimeRoot of [packageRoot, rustPackageRoot]) {
        expect(hash(await readFile(join(runtimeRoot, 'bin', name)))).toBe(
          hash(binary)
        );
      }
    }
  });

  it('runs health, rewritten paths and fixed/chunked uploads with exact IPC IDs', async () => {
    await start();
    await ready();
    await until(() =>
      active!.frames.some(frame => frame.type === 'server-started')
    );
    expect(
      active!.frames.filter(frame => frame.type === 'server-started')
    ).toHaveLength(1);
    expect(active!.frames[0].payload.httpPort).toBe(3000);
    expect(ends()).toHaveLength(0);
    for (const [id, path, body, chunked, te] of [
      [1, '/service/echo', 'fixed payload', false, false],
      [2, '/service/a%2Fb?q=1', 'encoded path', false, false],
      [3, '/service/echo', 'chunked payload', true, false],
      [4, '/service/te', 'forwarded TE', false, true],
    ] as const) {
      const response = await request(path, id, body, chunked, te);
      expect(response.status).toBe(200);
      expect(JSON.parse(response.body)).toEqual({
        Method: 'POST',
        URI: id === 2 ? '/a/b?q=1' : id === 4 ? '/te' : '/echo',
        Host: 'runtime.example',
        Body: body,
        TE: te ? 'trailers' : '',
        Internal: false,
      });
    }
    await completions([1, 2, 3, 4]);
  });

  it('flushes a stream before its application has completed', async () => {
    await start();
    await ready();
    let finished = false;
    const chunks: Buffer[] = [];
    let first!: () => void;
    const firstChunk = new Promise<void>(resolve => (first = resolve));
    const complete = new Promise<void>((resolve, reject) => {
      const req = http.get(
        'http://127.0.0.1:3000/service/stream',
        {
          agent: false,
          headers: {
            'X-Vercel-Internal-Invocation-Id': 'packaged',
            'X-Vercel-Internal-Request-Id': '1',
          },
        },
        response => {
          response.on('data', chunk => {
            chunks.push(chunk);
            first();
          });
          response.on('error', reject);
          response.on('end', () => {
            finished = true;
            resolve();
          });
        }
      );
      req.on('error', reject);
    });
    void complete.catch(() => {});
    await bounded(firstChunk);
    expect(finished).toBe(false);
    expect(ends()).toHaveLength(0);
    await request('/service/release-stream');
    await bounded(complete);
    expect(Buffer.concat(chunks).toString()).toBe('first\nlast\n');
    await completions([1]);
  });

  it('keeps requests active beyond the old 15-second benchmark timeout', async () => {
    await start();
    await ready();
    expect(await request('/service/slow', 1)).toEqual({
      status: 200,
      body: 'completed',
    });
    await completions([1]);
  }, 30_000);

  it('preserves upgrade data and completes IPC before the tunnel closes', async () => {
    await start();
    await ready();
    const socket = net.connect(3000, '127.0.0.1');
    try {
      let wire = '';
      socket.on('data', chunk => (wire += chunk));
      await new Promise<void>(resolve => socket.once('connect', resolve));
      socket.write(
        'GET /service/up HTTP/1.1\r\nHost: runtime.example\r\nConnection: Upgrade\r\nUpgrade: echo\r\nX-Vercel-Internal-Invocation-Id: packaged\r\nX-Vercel-Internal-Request-Id: 1\r\n\r\n' +
          (engine === 'experimental' ? 'early' : '')
      );
      await until(() => wire.includes('\r\n\r\n'));
      expect(wire.startsWith('HTTP/1.1 101')).toBe(true);
      // Go 1.23's legacy upgrade path loses bytes buffered with the handshake.
      // Keep the experimental regression check while exercising both tunnels.
      if (engine === 'legacy') socket.write('early');
      await until(() => wire.endsWith('early'));
      await completions([1]);
      expect(socket.destroyed).toBe(false);
      socket.write('later');
      await until(() => wire.endsWith('earlylater'));
    } finally {
      socket.destroy();
    }
    await pause(25);
    await completions([1]);
  });

  it.each([
    ['before', 0],
    ['before', 7],
    ['after', 0],
    ['after', 7],
  ] as const)('supervises child exit %s startup with code %s', async (timing, code) => {
    const running = await start(timing === 'before' ? `before:${code}` : '');
    if (timing === 'after') {
      await ready();
      expect((await request(`/service/exit?code=${code}`, 1)).body).toBe(
        'exiting'
      );
    }
    expect((await bounded(running.exited)).code).toBe(code === 0 ? 1 : code);
    await until(() =>
      running.frames.some(frame => frame.type === 'unrecoverable-error')
    );
    const errors = running.frames.filter(
      frame => frame.type === 'unrecoverable-error'
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].payload.exitCode).toBe(code);
    if (timing === 'before') {
      expect(
        running.frames.filter(frame => frame.type === 'server-started')
      ).toHaveLength(0);
    } else {
      await completions([1]);
    }
  });

  it('starts and forwards requests without an IPC collector', async () => {
    const running = await start('', false);
    await ready();
    const response = await request('/service/local');
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body).URI).toBe('/local');
    expect(running.frames).toEqual([]);
  });
});
