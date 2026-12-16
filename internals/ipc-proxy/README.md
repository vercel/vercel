# Standalone IPC proxy

The runtime packages ship an HTTP proxy as `executable` alongside the compiled
application as `user-server`. `proxy.go` owns process supervision, startup and
error messages, service-prefix rewriting, and invocation completion. The public
listener remains on loopback port 3000, with an HTTP/1.1 TCP hop to the application.

`@vercel/go` and `@vercel/rust` select the same `proxy-linux-{amd64,arm64}`
binaries, built with the `optimized` tag. Both implementations are included in
each executable. By default, the original `net/http` proxy, IPC encoding and
request-completion behavior remain active. Set
`VERCEL_EXPERIMENTAL_IPC_PROXY=1` in the runtime environment to opt in to the new
system. Unset it, or use any other value, to roll back on the next process start.
The flag is evaluated at startup and does not require a different build.

When enabled, the Linux epoll reactors forward fixed-length request bodies and ordinary
fixed-length or chunked responses. They reuse header storage, pool upstream
connections, use bounded buffers with backpressure, and reuse the shared IPC
client's synchronous JSON encoder for NUL-delimited completion messages.

If a pooled backend closes before sending any response bytes, a bodyless GET,
HEAD, OPTIONS or TRACE retries once on a fresh connection. Requests with bodies,
other methods, and exchanges with any response bytes are not retried.
Queued response bytes are read before handling a backend socket error, including
when client backpressure delays delivery. Failed backend sockets are not pooled.

The optimization is based on the reusable-header candidate measured in the
`ipc-http-parse-20261021` experiment. It does not include the experimental simple
URL shortcut or traffic-dependent Host memoization. The original reactor was
adapted from Next.js commit `a93548b5b6e8c6e2020211187b34ec4607daa9cf`.
Its [MIT notice](bootstrap/LICENSE.nextjs) is included alongside both runtimes' binaries.

Requests outside the fast parser's grammar transfer their original socket and
prefetched bytes to the shared `net/http` handler. This preserves encoded paths,
HTTP/1.0, larger headers, chunked uploads, trailers and upgrades. If an upstream
response requires that handler, the proxy transfers the live response and never
replays the request. A handoff with an unfinished upload closes the public
connection after the response, preserving the boundary between body and request.
A successful upgrade emits one completion after the flushed handshake while the
tunnel remains open. Aborted responses complete their invocation in both modes.

If compatibility capacity is exhausted, identified requests with complete, valid
buffered headers receive a 503 and one invocation completion, including encoded
URLs and headers outside the fast parser's grammar. Requests without validated
invocation metadata, including fragmented large headers, are closed without a
final HTTP response. This lets the runtime report a transport failure rather
than wait for an `End` message the proxy cannot safely send. Only this rejection
path reparses buffered headers. Health checks, server-rejected headers, and
incomplete headers do not gain an invocation context, and active upload bytes
are never treated as another request's metadata.

The reactor admits up to 512 client and 512 upstream sockets. Its buffer
reservation budget is 256 MiB, including an allowance for up to 128 concurrent
compatibility connections. This is admission accounting, not a limit on total
process memory. Active exchanges inherit the platform's lifetime; the benchmark's
15-second idle-progress and five-minute exchange limits are not applied.

Each public runtime's build copies the same two Linux binaries and license notice.
The shared package builds one binary containing both paths per architecture with
`CGO_ENABLED=0`, supporting packaging from any host with Go >= 1.23. The standard
`net/http` handler is the default and handles compatibility connections when
the experimental path is enabled; there is no separate standard executable.

Run `pnpm test-go` for the portable baseline and, on Linux, the shipped binary's
default and experimental modes, race detection in both modes (three experimental
runs), and active fuzzing of all five fuzz targets with the experiment enabled. Linux
needs a C compiler for race detection. Other hosts run the baseline suite.
`pnpm test-go:race` and `pnpm test-go:fuzz` require Linux explicitly; the latter
uses `IPC_PROXY_FUZZ_TIME` to override the default 10 seconds per target.

The optimized suite compares bodyless responses and persistent-connection
handoffs with the production handler. It also checks reset/truncated responses,
upload cancellation, pool recovery, admission accounting and concurrent churn.
The new fuzz targets use `net/http` as an independent request/framing oracle and
exercise fragmented exchanges through real sockets.

`http_scenarios_test.go` runs the same assertions against the real production
entry point in both modes. On Linux builds with `optimized`, the flag selects
the reactor; the default uses the original handler. It covers method/status and
binary-body combinations, duplicate and hop headers, malformed framing with a
pipelined sentinel, HTTP/1.0 persistence, mixed body framing, public trailers,
conditional/range and multipart responses, explicit gzip negotiation, and early
hints followed by success or backend failure. Standard-handler scenarios also
run on macOS and Windows. Informational-response limit tests accommodate the
standard library's toolchain-dependent limit while requiring a final response
and exactly one completion.

The additional optimized tests use isolated reactor fixtures. Streaming tests
hold the backend at a channel barrier until the client receives the first bytes.
IPC assertions synchronize with the collector and repeat after proxy shutdown to
catch delayed duplicate completions. The method/status matrix covers every
method and status with explicit HEAD/POST interactions for bodyless responses;
persistent sequences cover fast forwarding before compatibility handoff. Separate
tests cover idle backend cleanup and deterministic rejection of stale pooled
sockets during acquisition. Real-socket tests vary write boundaries; TCP may
coalesce those writes, while chunk-framer fuzzing directly controls parser splits.

`pnpm test` additionally runs packaging and dev-proxy tests. The real Go builder
and its packaged executable are exercised by
`packages/go/test/integration-optimized-proxy.test.ts`, included in Go's Linux
e2e test matrix. After building dependencies, run it alone without deployments:

```
pnpm --filter @vercel/go exec vitest run --config ../../vitest.config.mts test/integration-optimized-proxy.test.ts
```

That suite builds the package and a real application, then checks both runtime
modes: IPC and HTTP behavior, streams and upgrades, long requests, child exits,
and local startup without IPC. Buffered upgrade bytes are additionally checked
in experimental mode. `pnpm build` cross-compiles both architectures.

For repeatable direct/original/experimental overhead measurements, see the
[benchmark harness](benchmarks/README.md). `pnpm benchmark --smoke` validates its
13 HTTP workloads without running the timed performance matrix. Results include
TTFB/response latency distributions, throughput, IPC on/off and process costs.
