# IPC proxy overhead benchmarks

This local harness compares direct HTTP access to the application, the original
proxy (`VERCEL_EXPERIMENTAL_IPC_PROXY` disabled), and the experimental proxy (`=1`).
The subprocess HTTP harness supports Linux and macOS. Linux uses the same
optimized-tag test executable for both proxy modes. macOS runs direct and original modes; it never labels its standard listener as the
experimental Linux engine. Explicitly requesting an unavailable engine fails.
Other platforms are rejected before building or spawning HTTP benchmark helpers.
The Go IPC microbenchmarks and Node report checks remain portable, including Windows.

The load generator, application, proxy and optional IPC receiver run in separate
processes on the same machine. They use real loopback HTTP/1.1 and Unix sockets.
Each case starts fresh processes on ephemeral ports; port 3000 and any running
applications are left alone. The proxy subprocess calls the production
`serveProxy` / `newProxyHandler` functions. Startup, building and process
supervision are outside the measurement.

## Running

Install Go >= 1.23 and Node >= 20. No additional benchmark dependencies are
needed, and the runner does not install a toolchain. `GO_BIN` selects a specific
Go executable; `GOCACHE` and other Go settings are honored. Run from any directory
using the workspace commands, or run `node benchmarks/run.mjs` from this package.

```sh
# Show the platform, toolchain and complete resolved matrix without load.
pnpm --filter @vercel-internals/ipc-proxy benchmark --list

# Validate all workloads and both IPC settings; 16 measured requests per case.
# This produces diagnostic timings, not performance evidence.
pnpm --filter @vercel-internals/ipc-proxy benchmark --smoke

# Low-concurrency latency and overhead, repeated five times.
pnpm --filter @vercel-internals/ipc-proxy benchmark \
  --scenarios=small,headers,upload-64k,chunked-64k \
  --concurrency=1 --duration=5s --count=5

# Throughput and latency as concurrency increases, including fresh client TCP connections.
pnpm --filter @vercel-internals/ipc-proxy benchmark \
  --scenarios=small,fixed-16k --concurrency=1,16,64,128 \
  --connections=keepalive,close --duration=5s --count=3

# Full matrix: 13 workloads × 3 concurrency levels × IPC on/off × available
# engines × 3 repeats. On Linux this is 702 samples, about 25 minutes plus setup.
pnpm --filter @vercel-internals/ipc-proxy benchmark

# Portable IPC serialization / contention microbenchmarks. Linux additionally
# includes the four parser/storage benchmarks already in the proxy suite.
pnpm --filter @vercel-internals/ipc-proxy benchmark:micro --duration=2s --count=5

# Check the report calculations without running a performance benchmark.
pnpm --filter @vercel-internals/ipc-proxy benchmark:check
```

Use `--output=/absolute/path/to/new-directory` to choose the result destination.
The default is a timestamped directory under `benchmarks/results/` (Git ignored).
Existing directories are refused. Interrupted/failed runs retain partial raw
samples and do not generate a successful summary. On supported HTTP benchmark
platforms, the Node runner forwards SIGINT/SIGTERM to the Go driver; the driver
cancels and stops its helper processes before exiting. The HTTP harness does not
run on Windows because terminating its driver there would bypass that cleanup.
No benchmark runs automatically in CI. The report calculation checks in
`report.check.mjs` run through the explicit `node --test` package commands, outside
Vitest discovery.

## Workloads and controls

| Scenario                | Purpose                                              |
| ----------------------- | ---------------------------------------------------- |
| `empty`, `small`        | Fixed per-request cost with 0 / 128 response bytes   |
| `fixed-16k`, `fixed-1m` | Body forwarding and payload-size sensitivity         |
| `head`                  | HEAD response processing with a declared 16 KiB body |
| `headers`               | 32 request and 32 response headers, 64 bytes each    |
| `upload-64k`            | Fixed-length upload through the fast path            |
| `chunked-upload-64k`    | Streaming upload / compatibility handler             |
| `chunked-64k`           | Flushed chunked response, 4 KiB writes               |
| `stream-delayed`        | First bytes immediately, then three 1 ms delays      |
| `encoded-path`          | Escaped path and query / compatibility handoff       |
| `trailers`              | Chunked response with a checked public trailer       |
| `service-prefix`        | Production service-prefix rewriting                  |

`--ipc=off,on` separates HTTP forwarding from completion overhead. Proxy cases
with IPC enabled send invocation/request IDs and one real completion per request
to a receiver process. The receiver validates frame shape/context and count;
missing, malformed or excess completions fail the case. Correctness tests remain
responsible for exhaustive uniqueness/protocol assertions. The direct baseline
has no IPC sender and is repeated in each IPC group for a paired comparison.

`--connections=close` opens a fresh _client-to-target_ connection per request.
Backend connection pooling follows each production implementation unchanged.
`keepalive` reuses client connections, with a client pool sized to concurrency.
Both modes disable automatic client decompression and explicitly request identity
encoding. Every request checks status, body length and any declared trailer.

Warmup defaults to 100 requests, with a minimum of twice the concurrency. Warmup
traffic and IPC are drained before snapshots and measurement. Engine order
rotates across repeats. `--procs=2` sets GOMAXPROCS independently for each process;
it does not reserve cores or pin processes. Use a quiet machine with enough cores
for the generator, backend and receiver as well as the proxy.

## Metrics and interpretation

`samples.jsonl` contains platform/toolchain/revision/config metadata and every raw
sample. `summary.json` and `summary.csv` report medians across repeats, retaining
throughput minimum/maximum so noisy runs remain visible. JSON latency values are
microseconds; CPU is microseconds per successful request.

- **Requests/second:** successful HTTP completions divided by the measured wall
  time plus final IPC drain. `httpSeconds` and `ipcDrainSeconds` are also recorded
  separately. In-flight requests finish before the timer stops; errors cause the
  run to fail instead of inflating a successful throughput result.
- **TTFB:** from immediately before constructing the client request until the
  client's `GotFirstResponseByte` callback. These workloads do not emit 1xx, so
  this measures the first response header byte. It includes connection setup in
  `close` mode. It does not mean first application body byte.
- **Full response latency:** the same start until the body has been drained and
  closed, including client request construction and transport work. Each sample
  records mean, p50, p95 and p99 for both latency and TTFB. Histograms retain every
  observation using bounded memory; quantiles are bucket upper bounds with less
  than 1.6% width, rather than a random tail sample.
- **Proxy cost:** process user+system CPU time, allocated bytes and objects per
  request, GC count, final Go heap size and peak RSS. CPU/RSS are available on
  Linux/macOS. Generator, backend and receiver costs are separate in raw JSON. These are
  process snapshots around the load, not load-generator `-benchmem` allocations.
  The two control snapshots add small fixed accounting overhead, so very short
  smoke runs must not be used to estimate per-request allocation or CPU cost.
- **Overhead:** proxy minus direct latency/TTFB, plus the percentage difference.
  Differences and ratios are calculated within the same repeat and configuration
  before taking medians. Experimental-versus-original throughput is also reported.
  Negative values are retained; they can reflect measurement noise and queueing.

This is a **closed-loop** benchmark: each worker waits for a response before
issuing another request. Concurrency is not a CPU-saturation assertion, and a
concurrency-64 latency difference includes queueing at different achieved rates.
Use concurrency 1 for low-load hop cost. This harness does not schedule fixed
arrival rates or correct coordinated omission and is not an open-loop tail-SLO
test. The client/backend can also bottleneck the shared machine. Server-side
stats help identify that, but isolated core placement remains an operator choice.

The IPC microbenchmarks use a discard `net.Conn` to isolate actual `Send` versus
`SendEnd` serialization, allocations and mutex contention, with short, escaped and
large invocation IDs. Their `ns/op`, `B/op` and `allocs/op` exclude socket/kernel
work. Keep them separate from the real-socket HTTP results. Microbenchmarks use
standard Go output and can be redirected to files for `benchstat`.
