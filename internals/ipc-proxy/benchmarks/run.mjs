import { spawn, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { cpus, release, tmpdir, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { csv, summarize } from './report.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const help = `Usage: pnpm --filter @vercel-internals/ipc-proxy benchmark [options]

  --smoke                  Validate every scenario with 16 requests, c=2, once
  --micro                  Run parser and IPC serialization Go microbenchmarks
  --list                   Show resolved matrix without generating load
  --scenarios=small,headers Comma-separated workload names (default: all 13)
  --modes=direct,legacy,experimental (default: available engines)
  --concurrency=1,16,64     Closed-loop workers (each value 1..128)
  --ipc=off,on             Include/exclude real Unix-socket completions
  --connections=keepalive  Also accepts close, or keepalive,close
  --duration=2s            Time per measured sample (warmup is excluded)
  --count=3                Repeats; engine order rotates each repeat
  --warmup=100             Requests before each sample (at least 2 per worker)
  --timeout=5s             Per-request / completion-drain timeout
  --procs=2                GOMAXPROCS for each isolated process
  --output=PATH            New results directory; existing paths are refused
  --help                   Print this help

Requires Go >= 1.23 on PATH, or GO_BIN. No packages are downloaded by this
runner. HTTP benchmarks require Linux or macOS; the experimental engine requires
Linux. --micro is also available on Windows.
The full default matrix takes roughly 25 minutes plus warmup/startup.
`;

function duration(value) {
  const match = /^(\d+(?:\.\d+)?)(ms|s|m)$/.exec(value);
  if (!match) throw new Error(`Invalid duration: ${value}`);
  const ms = Number(match[1]) * { ms: 1, s: 1000, m: 60_000 }[match[2]];
  if (!Number.isSafeInteger(ms) || ms < 1)
    throw new Error(`Invalid duration: ${value}`);
  return ms;
}

function integer(value, minimum = 1) {
  if (
    !/^\d+$/.test(value) ||
    !Number.isSafeInteger(Number(value)) ||
    Number(value) < minimum
  )
    throw new Error(`Invalid integer: ${value}`);
  return Number(value);
}

function list(value) {
  const result = value.split(',');
  if (result.some(item => !item) || new Set(result).size !== result.length)
    throw new Error(`Invalid list: ${value}`);
  return result;
}

async function main() {
  const options = new Map();
  const switches = new Set(['smoke', 'micro', 'list', 'help']);
  const values = new Set([
    'scenarios',
    'modes',
    'concurrency',
    'ipc',
    'connections',
    'duration',
    'count',
    'warmup',
    'timeout',
    'procs',
    'output',
  ]);
  for (const argument of process.argv.slice(2)) {
    if (argument === '--') continue;
    const match = /^--([a-z]+)(?:=(.+))?$/.exec(argument);
    if (
      !match ||
      options.has(match[1]) ||
      !(switches.has(match[1])
        ? match[2] == null
        : values.has(match[1]) && match[2] != null)
    )
      throw new Error(`Invalid option: ${argument}\n${help}`);
    options.set(match[1], match[2] ?? true);
  }
  if (options.has('help')) {
    console.log(help);
    return;
  }
  if (
    !options.has('micro') &&
    process.platform !== 'linux' &&
    process.platform !== 'darwin'
  ) {
    throw new Error(
      'HTTP benchmarks require Linux or macOS for subprocess cleanup; use --micro for portable Go microbenchmarks.'
    );
  }
  const smoke = options.has('smoke');
  const ipc = list(options.get('ipc') ?? 'off,on');
  if (ipc.some(value => !['off', 'on'].includes(value)))
    throw new Error('IPC must be off, on, or off,on');
  let revision = 'unknown';
  try {
    revision = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (
      execFileSync('git', ['status', '--porcelain'], {
        cwd: root,
        encoding: 'utf8',
      }).trim()
    )
      revision += '-dirty';
  } catch {
    /* An unpacked source archive need not have Git metadata. */
  }
  const config = {
    scenarios: options.has('scenarios') ? list(options.get('scenarios')) : [],
    modes: options.has('modes') ? list(options.get('modes')) : [],
    concurrency: list(
      options.get('concurrency') ?? (smoke ? '2' : '1,16,64')
    ).map(value => integer(value)),
    ipc: ipc.map(value => value === 'on'),
    connections: list(options.get('connections') ?? 'keepalive'),
    durationMs: duration(options.get('duration') ?? '2s'),
    requests: smoke ? 16 : 0,
    repeats: integer(options.get('count') ?? (smoke ? '1' : '3')),
    warmup: integer(options.get('warmup') ?? (smoke ? '2' : '100'), 0),
    timeoutMs: duration(options.get('timeout') ?? '5s'),
    procs: integer(options.get('procs') ?? '2'),
    revision,
    list: options.has('list'),
  };
  const go = process.env.GO_BIN || 'go';
  const env = {
    ...process.env,
    CGO_ENABLED: '0',
    GOTOOLCHAIN: process.env.GOTOOLCHAIN || 'local',
    GOMAXPROCS: String(config.procs),
    IPC_PROXY_BENCHMARK_ROLE: '',
    IPC_PROXY_BENCHMARK_CONFIG: '',
  };
  // Keep native execution explicit: an inherited cross-compilation environment
  // must not silently build an unusable helper binary or mislabel its platform.
  delete env.GOOS;
  delete env.GOARCH;
  const run = (command, args, overrides = {}) =>
    new Promise((resolveRun, reject) => {
      const child = spawn(command, args, {
        cwd: join(root, 'bootstrap'),
        env,
        stdio: 'inherit',
        ...overrides,
      });
      child.once('error', reject);
      child.once('exit', (code, signal) =>
        code === 0
          ? resolveRun()
          : reject(new Error(`Benchmark process failed (${signal ?? code})`))
      );
    });
  if (options.has('micro')) {
    await run(go, [
      'test',
      '-tags',
      'optimized',
      '-run=^$',
      '-bench=^Benchmark(Request|Response|IPCCompletion)',
      '-benchmem',
      `-benchtime=${config.durationMs}ms`,
      `-count=${config.repeats}`,
      './...',
    ]);
    return;
  }
  const temporary = await mkdtemp(join(tmpdir(), 'ipc-bench-bin-'));
  let raw;
  try {
    const binary = join(
      temporary,
      process.platform === 'win32' ? 'proxy.test.exe' : 'proxy.test'
    );
    await run(go, [
      'test',
      '-c',
      '-trimpath',
      '-tags',
      'optimized',
      '-o',
      binary,
      '.',
    ]);
    const output = resolve(
      options.get('output') ??
        join(
          root,
          'benchmarks/results',
          new Date().toISOString().replaceAll(':', '-')
        )
    );
    if (!config.list) {
      await mkdir(dirname(output), { recursive: true });
      await mkdir(output); // Refuse to overwrite a previous measurement.
      raw = await open(join(output, 'samples.jsonl'), 'wx');
      console.log(`Results: ${output}`);
      if (smoke)
        console.log(
          'Smoke validation only; these timings are not performance evidence.'
        );
    }
    const child = spawn(
      binary,
      ['-test.run=^TestIPCProxyBenchmarkProcess$', '-test.timeout=0'],
      {
        env: {
          ...env,
          IPC_PROXY_BENCHMARK_ROLE: 'driver',
          IPC_PROXY_BENCHMARK_CONFIG: JSON.stringify(config),
        },
        stdio: ['ignore', 'pipe', 'inherit'],
      }
    );
    const finished = new Promise((resolveRun, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => resolveRun({ code, signal }));
    });
    const cancel = () => child.kill('SIGTERM');
    process.on('SIGINT', cancel);
    process.on('SIGTERM', cancel);
    const samples = [];
    let metadata;
    try {
      for await (const line of createInterface({ input: child.stdout })) {
        if (!line.startsWith('{')) {
          if (line !== 'PASS') console.error(line);
          continue;
        }
        const row = JSON.parse(line);
        if (row.type === 'metadata') {
          row.host = {
            cpuModel: cpus()[0]?.model,
            memoryBytes: totalmem(),
            kernelRelease: release(),
            nodeVersion: process.version,
            goTuning: Object.fromEntries(
              ['GOGC', 'GOMEMLIMIT', 'GODEBUG']
                .filter(key => process.env[key] != null)
                .map(key => [key, process.env[key]])
            ),
          };
        }
        if (raw) await raw.write(`${JSON.stringify(row)}\n`);
        if (row.type === 'metadata') {
          metadata = row;
          const cells =
            row.scenarios.length *
            row.config.concurrency.length *
            row.config.ipc.length *
            row.config.connections.length *
            row.config.modes.length *
            row.config.repeats;
          console.log(
            `${row.goos}/${row.goarch} ${row.goVersion}; ${row.config.modes.join(', ')}; ${cells} samples`
          );
          if (config.list) console.log(JSON.stringify(row, null, 2));
        } else if (row.type === 'result') {
          samples.push(row);
          console.log(
            `${samples.length}: ${row.scenario} ${row.mode} c=${row.concurrency} ipc=${row.ipc ? 'on' : 'off'} ${row.connections} #${row.repeat}${row.valid ? '' : ' INVALID'}`
          );
        }
      }
      const { code, signal } = await finished;
      if (code !== 0)
        throw new Error(
          `Benchmark failed (${signal ?? code}); partial samples retained without a summary`
        );
      if (!metadata) throw new Error('Missing benchmark metadata');
      if (config.list) return;
      const summary = summarize(samples, metadata);
      await writeFile(
        join(output, 'summary.json'),
        JSON.stringify({ metadata, smoke, summary }, null, 2) + '\n',
        { flag: 'wx' }
      );
      await writeFile(join(output, 'summary.csv'), csv(summary), {
        flag: 'wx',
      });
      const format = value => (value == null ? '—' : value.toFixed(1));
      console.table(
        summary.map(row => ({
          scenario: row.scenario,
          c: row.concurrency,
          ipc: row.ipc ? 'on' : 'off',
          connections: row.connections,
          mode: row.mode,
          'req/s': Math.round(row.requestsPerSecond),
          'TTFB p50 µs': format(row.ttfb.p50Us),
          'RTT p50 µs': format(row.latency.p50Us),
          'RTT p99 µs': format(row.latency.p99Us),
          'mean RTT overhead %': format(row.vsDirect?.meanLatencyPercent),
          'proxy CPU µs/req': format(row.proxyCPUUsPerRequest),
        }))
      );
    } finally {
      process.off('SIGINT', cancel);
      process.off('SIGTERM', cancel);
      child.kill('SIGTERM');
      await finished;
    }
  } finally {
    await raw?.close();
    await rm(temporary, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
