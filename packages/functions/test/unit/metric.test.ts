import { execFileSync } from 'node:child_process';
import {
  closeSync,
  constants,
  existsSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { metric } from '../../src/metric';

const RUSTY_RUNTIME_IPC_SYMBOL = Symbol.for('@vercel/rusty-runtime-ipc');
const globalSymbols = globalThis as unknown as Record<symbol, unknown>;

describe('metric', () => {
  let dir: string;
  let fifoPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'metric-'));
    fifoPath = join(dir, 'metrics.fifo');
    process.env.VERCEL_CUSTOM_METRICS_PATH = fifoPath;
  });

  afterEach(() => {
    delete globalSymbols[RUSTY_RUNTIME_IPC_SYMBOL];
    delete process.env.VERCEL_CUSTOM_METRICS_PATH;
    rmSync(dir, { recursive: true, force: true });
  });

  // Opens the FIFO read-write like the daemon controller does, so writers
  // always have a reader.
  function openFifoReader(): number {
    execFileSync('mkfifo', [fifoPath]);
    return openSync(fifoPath, constants.O_RDWR | constants.O_NONBLOCK);
  }

  function readLines(fd: number): string[] {
    const buf = Buffer.alloc(65536);
    const n = readSync(fd, buf);
    return buf.subarray(0, n).toString().split('\n').filter(Boolean);
  }

  test('sends a metric through the rusty runtime IPC hook', () => {
    const sendMetric = vi.fn();
    globalSymbols[RUSTY_RUNTIME_IPC_SYMBOL] = { sendMetric };

    metric('tinybird.query_ms', 100, {
      query: 'getUser',
    });

    expect(sendMetric).toHaveBeenCalledOnce();
    expect(sendMetric).toHaveBeenCalledWith('tinybird.query_ms', 100, {
      query: 'getUser',
    });
  });

  test('supports metrics without tags', () => {
    const sendMetric = vi.fn();
    globalSymbols[RUSTY_RUNTIME_IPC_SYMBOL] = { sendMetric };

    metric('tinybird.query_ms', 100);

    expect(sendMetric).toHaveBeenCalledWith(
      'tinybird.query_ms',
      100,
      undefined
    );
  });

  test('is a no-op when the runtime does not support metrics', () => {
    expect(() => metric('tinybird.query_ms', 100)).not.toThrow();

    globalSymbols[RUSTY_RUNTIME_IPC_SYMBOL] = {};

    expect(() => metric('tinybird.query_ms', 100)).not.toThrow();
  });

  test('writes a JSON line to the daemon FIFO when there is no IPC', () => {
    const reader = openFifoReader();
    try {
      metric('jobs.processed', 1, { queue: 'emails' });
      metric('jobs.failed', 2);

      expect(readLines(reader).map(line => JSON.parse(line))).toEqual([
        { name: 'jobs.processed', value: 1, tags: { queue: 'emails' } },
        { name: 'jobs.failed', value: 2 },
      ]);
    } finally {
      closeSync(reader);
    }
  });

  test('does not write to the FIFO when VERCEL_CUSTOM_METRICS_PATH is not set', () => {
    const reader = openFifoReader();
    try {
      delete process.env.VERCEL_CUSTOM_METRICS_PATH;
      metric('no.env', 1);
      process.env.VERCEL_CUSTOM_METRICS_PATH = fifoPath;
      metric('with.env', 2);

      expect(readLines(reader).map(line => JSON.parse(line).name)).toEqual([
        'with.env',
      ]);
    } finally {
      closeSync(reader);
    }
  });

  test('uses the IPC when both the IPC and the FIFO exist', () => {
    const reader = openFifoReader();
    try {
      const sendMetric = vi.fn();
      globalSymbols[RUSTY_RUNTIME_IPC_SYMBOL] = { sendMetric };

      metric('ipc.metric', 1);
      delete globalSymbols[RUSTY_RUNTIME_IPC_SYMBOL];
      metric('fifo.metric', 2);

      expect(sendMetric).toHaveBeenCalledWith('ipc.metric', 1, undefined);
      expect(readLines(reader).map(line => JSON.parse(line).name)).toEqual([
        'fifo.metric',
      ]);
    } finally {
      closeSync(reader);
    }
  });

  test('writes a metric whose JSON line is exactly 4096 bytes', () => {
    const reader = openFifoReader();
    try {
      const overhead =
        `${JSON.stringify({ name: 'at.limit', value: 1, tags: { tag: '' } })}\n`
          .length;
      const tag = 'x'.repeat(4096 - overhead);
      metric('at.limit', 1, { tag });

      expect(readLines(reader).map(line => JSON.parse(line).name)).toEqual([
        'at.limit',
      ]);
    } finally {
      closeSync(reader);
    }
  });

  test('throws for a metric whose JSON line is larger than 4096 bytes', () => {
    const reader = openFifoReader();
    try {
      expect(() => metric('too.large', 1, { tag: 'x'.repeat(5000) })).toThrow(
        RangeError
      );
      metric('small', 1);

      expect(readLines(reader).map(line => JSON.parse(line).name)).toEqual([
        'small',
      ]);
    } finally {
      closeSync(reader);
    }
  });

  test('does not throw when getBuiltinModule throws, as in the Edge runtime', () => {
    const reader = openFifoReader();
    const getBuiltinModule = process.getBuiltinModule;
    process.getBuiltinModule = () => {
      throw new Error('not supported in the Edge Runtime');
    };
    try {
      expect(() => metric('edge.metric', 1)).not.toThrow();
    } finally {
      process.getBuiltinModule = getBuiltinModule;
      closeSync(reader);
    }
  });

  test('does not create a file when the FIFO does not exist', () => {
    expect(() => metric('jobs.processed', 1)).not.toThrow();
    expect(existsSync(fifoPath)).toBe(false);
  });

  test('does not throw when the FIFO has no reader', () => {
    execFileSync('mkfifo', [fifoPath]);

    expect(() => metric('jobs.processed', 1)).not.toThrow();
  });

  test('does not throw when the FIFO is full', () => {
    const reader = openFifoReader();
    try {
      expect(() => {
        for (let i = 0; i < 1000; i++) {
          metric('jobs.processed', i, { tag: 'x'.repeat(1000) });
        }
      }).not.toThrow();
    } finally {
      closeSync(reader);
    }
  });

  test('throws on an unexpected error', () => {
    process.env.VERCEL_CUSTOM_METRICS_PATH = dir;

    expect(() => metric('jobs.processed', 1)).toThrow(
      expect.objectContaining({ code: 'EISDIR' })
    );
  });
});
