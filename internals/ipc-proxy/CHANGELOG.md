# @vercel-internals/ipc-proxy

## 1.1.6

### Patch Changes

- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.

## 1.1.5

### Patch Changes

- 12cfca2: The fallback Go toolchain download now lands in a per-account cache under `XDG_CACHE_HOME` (default `~/.cache`) created with owner-only permissions, instead of a predictable directory in the system temp dir. A cache directory that is a symlink or owned by another account is refused, and downloaded compilers are run by absolute path.

## 1.1.4

### Patch Changes

- 06baad2: Add experimental packaging for precompiled Go App Router HTTP server outputs on the Next.js Adapter path. Go outputs deploy as separate executable functions alongside existing Node.js functions. Compilation remains owned by Next.js; Go route bundling and guaranteed post-response work are not supported.

  Omit generated Next.js route-parameter queries for Go handlers that parse the request pathname directly.

  Use Next.js's public Go output types and resolve App Router source directories independently of the Node launcher.

  Use the released `@next-community/adapter-vercel@0.0.1-beta.36` instead of a temporary distribution patch.

## 1.1.3

### Patch Changes

- ea0f4fe: Pass the schedule expression to schedule commands as `VERCEL_SCHEDULE_EXPRESSION`.

## 1.1.2

### Patch Changes

- 21c9c54: Add an opt-in optimized Linux HTTP proxy for standalone Go and Rust servers behind `VERCEL_EXPERIMENTAL_IPC_PROXY=1`. Keep the original proxy as the default. The experimental path reuses connections, header storage, and IPC encoding with bounded buffering and net/http handling for streaming, trailers, and protocol upgrades.

  Preserve queued backend responses when socket errors arrive, and close incomplete uploads during response handoff so their remaining body cannot become another request.

  Complete valid requests rejected by compatibility admission so a 503 does not leave their invocation waiting for an IPC completion.

  Close admission rejections without a final HTTP response when invocation metadata cannot be validated, including fragmented large headers, so the runtime reports a transport failure instead of awaiting a missing completion.

- 21c9c54: Add opt-in, repeatable IPC proxy overhead benchmarks comparing direct, original and experimental HTTP paths, including latency distributions, process resource costs, real IPC completions and portable serialization microbenchmarks.
- c751f7c: Keep uploads flowing when the experimental proxy hands off informational responses, preserve connection half-closes for upgraded protocols, and back off accepting connections after file-descriptor exhaustion.

## 1.1.1

### Patch Changes

- aa36689: Complete IPC invocations when proxied responses abort or handlers panic, while preserving completion at the handshake for upgraded connections.

## 1.1.0

### Minor Changes

- 2a5ebec: Run container schedule commands through a schedules dispatcher added to the built image.

### Patch Changes

- b2a9eb5: Expand HTTP regression coverage for the standalone IPC proxy.

## 1.0.1

### Patch Changes

- 885a478: Extract shared Go IPC transport, request context handling and Go toolchain resolution without changing the server proxy lifecycle.
