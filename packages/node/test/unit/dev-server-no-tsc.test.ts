import { afterEach, describe, expect, test, vi } from 'vitest';
import { join } from 'path';
import { existsSync } from 'fs';
import type { ChildProcess } from 'child_process';

vi.mock('child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('child_process')>();
  return {
    ...actual,
    spawn: vi.fn(),
    fork: vi.fn(),
    execFile: vi.fn(),
  };
});

const fsState = vi.hoisted(() => ({ intercept: false }));

vi.mock('fs', async importOriginal => {
  const actual = await importOriginal<typeof import('fs')>();
  // While `intercept` is on, directory/file writes resolve as plain
  // microtasks so that any fire-and-forget work started by
  // `startDevServer()` reaches its `spawn()` call before the test's
  // macrotask flush below.
  const promises = {
    ...actual.promises,
    mkdir: vi.fn((...args: Parameters<typeof actual.promises.mkdir>) =>
      fsState.intercept
        ? Promise.resolve(undefined)
        : actual.promises.mkdir(...args)
    ),
    writeFile: vi.fn((...args: Parameters<typeof actual.promises.writeFile>) =>
      fsState.intercept ? Promise.resolve() : actual.promises.writeFile(...args)
    ),
  };
  return { ...actual, default: { ...actual, promises }, promises };
});

vi.mock('../../src/fork-dev-server', () => ({
  forkDevServer: vi.fn(),
  readMessage: vi.fn(),
}));

import { spawn, fork, execFile } from 'child_process';
import { promises as fsp } from 'fs';
import { forkDevServer, readMessage } from '../../src/fork-dev-server';
import { startDevServer } from '../../src/start-dev-server';
import { prepareFilesystem } from './test-utils';

afterEach(() => {
  fsState.intercept = false;
  vi.clearAllMocks();
});

describe('startDevServer type checking', () => {
  // https://github.com/vercel/vercel/issues/13145
  test('does not spawn a background `tsc` type check for TypeScript entrypoints', async () => {
    const filesystem = await prepareFilesystem(
      {
        'package.json': JSON.stringify({ name: 'dev-server-no-tsc' }),
        'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true } }),
        'api/index.ts': `
          import type { IncomingMessage, ServerResponse } from 'http';
          export default (_req: IncomingMessage, res: ServerResponse) => {
            res.end('ok');
          };
        `,
      },
      'vercel-node-dev-server-no-tsc'
    );

    vi.mocked(fsp.mkdir).mockClear();
    vi.mocked(fsp.writeFile).mockClear();
    fsState.intercept = true;

    const child = { pid: 4242, send: vi.fn() };
    vi.mocked(forkDevServer).mockResolvedValue(
      child as unknown as ChildProcess & { pid: number }
    );
    vi.mocked(readMessage).mockResolvedValue({
      state: 'message',
      value: { port: 3123 },
    } as Awaited<ReturnType<typeof readMessage>>);

    const result = await startDevServer({
      ...filesystem,
      entrypoint: 'api/index.ts',
      config: {},
      meta: {},
    });

    expect(result).toMatchObject({ port: 3123, pid: 4242 });
    expect(forkDevServer).toHaveBeenCalledWith(
      expect.objectContaining({
        entrypoint: 'api/index.ts',
        isTypeScript: true,
      })
    );

    // Let any fire-and-forget work scheduled by startDevServer() settle.
    await new Promise(resolve => setImmediate(resolve));

    const childProcessCalls = [
      ...vi.mocked(spawn).mock.calls,
      ...vi.mocked(fork).mock.calls,
      ...vi.mocked(execFile).mock.calls,
    ];
    expect(childProcessCalls).toEqual([]);
    for (const call of childProcessCalls) {
      expect(JSON.stringify(call)).not.toMatch(/tsc/);
    }

    // The removed type check wrote a per-entrypoint tsconfig into the dev cache.
    expect(fsp.writeFile).not.toHaveBeenCalled();
    expect(fsp.mkdir).not.toHaveBeenCalled();
    expect(
      existsSync(join(filesystem.workPath, '.vercel', 'cache', 'node'))
    ).toBe(false);
  });
});
