import type * as NodeFs from 'node:fs';

interface RustyRuntimeIpc {
  sendMetric?: (
    name: string,
    value: number,
    tags?: Record<string, string>
  ) => void;
}

const RUSTY_RUNTIME_IPC_SYMBOL = Symbol.for('@vercel/rusty-runtime-ipc');

/**
 * A pipe write of this size or less is atomic. The daemon controller drops
 * longer lines, so `metric()` throws for them.
 */
const PIPE_BUF = 4096;

/** Errors that drop the metric. Other errors throw. */
const DROP_METRIC_ERRORS = new Set([
  // The FIFO does not exist.
  'ENOENT',
  // The FIFO has no reader.
  'ENXIO',
  'EPIPE',
  // The pipe is full.
  'EAGAIN',
]);

/**
 * Reports a custom metric for the current Vercel Function invocation or daemon.
 *
 * @param name The name of the metric.
 * @param value The numeric value of the metric.
 * @param tags Optional tags to attach to the metric.
 * @throws {RangeError} In a daemon, when the metric is larger than 4096 bytes
 * as a JSON line.
 *
 * @example
 *
 * ```js
 * import { metric } from '@vercel/functions';
 *
 * metric('tinybird.query_ms', 100, {
 *   query: 'getUser',
 * });
 * ```
 */
export function metric(
  name: string,
  value: number,
  tags?: Record<string, string>
): void {
  const ipc = (
    globalThis as unknown as Record<symbol, RustyRuntimeIpc | undefined>
  )[RUSTY_RUNTIME_IPC_SYMBOL];

  if (ipc?.sendMetric) {
    ipc.sendMetric(name, value, tags);
    return;
  }

  writeToFifo(name, value, tags);
}

function writeToFifo(
  name: string,
  value: number,
  tags: Record<string, string> | undefined
): void {
  // A daemon has no runtime IPC. Its controller sets this variable only when
  // custom metrics are on, and reads JSON lines from the FIFO at this path.
  const path = globalThis.process?.env?.VERCEL_CUSTOM_METRICS_PATH;
  if (!path) {
    return;
  }

  const line = new TextEncoder().encode(
    `${JSON.stringify({ name, value, tags })}\n`
  );
  if (line.byteLength > PIPE_BUF) {
    throw new RangeError(
      `metric(): "${name}" is ${line.byteLength} bytes as a JSON line. The limit in a daemon is ${PIPE_BUF} bytes.`
    );
  }

  const fs = loadFs();
  if (!fs) {
    return;
  }

  try {
    // No O_CREAT, so a missing FIFO is ENOENT, not a new regular file.
    // O_NONBLOCK: no reader is ENXIO and a full pipe is EAGAIN.
    const fd = fs.openSync(
      path,
      fs.constants.O_WRONLY | fs.constants.O_NONBLOCK
    );
    try {
      fs.writeSync(fd, line);
    } finally {
      fs.closeSync(fd);
    }
  } catch (err) {
    if (!DROP_METRIC_ERRORS.has((err as NodeJS.ErrnoException).code ?? '')) {
      throw err;
    }
  }
}

// `getBuiltinModule` keeps `node:fs` out of Edge and middleware bundles.
function loadFs(): typeof NodeFs | undefined {
  try {
    return globalThis.process?.getBuiltinModule?.('node:fs');
  } catch {
    // The Edge runtime of Next.js defines it as a stub that throws.
    return undefined;
  }
}
