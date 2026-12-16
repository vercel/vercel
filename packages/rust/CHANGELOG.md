# @vercel/rust

## 37.0.0

### Patch Changes

- 22e53a8: Parallelize GitHub Actions E2E test suites across and within runners:

  - Harden `test/lib/deployment/` helpers: isolate failure page dumps to unique temp files, coalesce token refresh requests, and add jittered HTTP 429 `Retry-After` backoff for Vercel API requests. Project names stay the fixture directory basename so deployments keep using the existing e2e projects.
  - Add shared `vitest.e2e.config.mts` (`maxWorkers: 4`, `maxConcurrency: 8`, overridable via `E2E_MAX_WORKERS` / `E2E_MAX_CONCURRENCY`) for I/O-bound remote deployment suites and convert `@vercel/build-utils` and `@vercel/remix-builder` deployment loops to `it.concurrent`.
  - Split monolithic `internals/cli-core` `test/build-integration/index.test.ts` into 5 thematic test files (7 total) and split `test/dev/integration-{1..9}.test.ts` into 21 balanced files (23 total).
  - Expand and stripe fixture groups in `@vercel/python`, `@vercel/static-build`, `@vercel/container`, `@vercel-internals/service-topology`, `@vercel/node`, `@vercel/go`, and `@vercel/rust`, and shard `test-e2e-artifacts` suites (`examples`, `@vercel/container`, `@vercel-internals/service-topology`, `@vercel/rust`) via Vitest `--shard` in `utils/chunk-tests.js`.
  - Start `@vercel/next` builder shards first in the artifact matrix (capped at 75 parallel jobs), and pack Windows `test-build-integration` files into at most 4 jobs per Node version.

- Updated dependencies [22e53a8]
- Updated dependencies [75c70c6]
  - @vercel/build-utils@15.14.0

## 36.0.0

### Patch Changes

- Updated dependencies [a5dd3aa]
- Updated dependencies [dcc9399]
  - @vercel/build-utils@15.13.0

## 35.0.1

### Patch Changes

- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.
- Updated dependencies [9e9c9e6]
  - @vercel/build-utils@15.12.1

## 35.0.0

### Patch Changes

- Updated dependencies [247d749]
- Updated dependencies [ffcf491]
  - @vercel/build-utils@15.12.0

## 34.0.0

### Patch Changes

- Updated dependencies [683841a]
  - @vercel/build-utils@15.11.0

## 33.0.0

### Patch Changes

- Updated dependencies [be58945]
- Updated dependencies [bfbd4ee]
- Updated dependencies [b0e7468]
  - @vercel/build-utils@15.10.0

## 32.0.0

### Patch Changes

- Updated dependencies [d4d8d04]
  - @vercel/build-utils@15.9.0

## 31.0.0

### Patch Changes

- 12cfca2: The fallback Go toolchain download now lands in a per-account cache under `XDG_CACHE_HOME` (default `~/.cache`) created with owner-only permissions, instead of a predictable directory in the system temp dir. A cache directory that is a symlink or owned by another account is refused, and downloaded compilers are run by absolute path.
- Updated dependencies [a2c81d5]
- Updated dependencies [fe950dd]
  - @vercel/build-utils@15.8.0

## 30.0.0

### Patch Changes

- Updated dependencies [4f832e2]
- Updated dependencies [04322ca]
  - @vercel/build-utils@15.7.0

## 29.0.0

### Patch Changes

- 31f4f5d: Declare the build host's architecture for Rust functions built on Vercel, so a build on an arm64 host no longer deploys an arm64 binary as an x86_64 function.
- Updated dependencies [5bb1bbf]
- Updated dependencies [f64d637]
  - @vercel/build-utils@15.6.0

## 28.0.0

### Patch Changes

- Updated dependencies [200bff2]
- Updated dependencies [a35a659]
- Updated dependencies [88289f2]
  - @vercel/build-utils@15.5.0

## 27.0.2

### Patch Changes

- Updated dependencies [f32d550]
  - @vercel/build-utils@15.4.2

## 27.0.1

### Patch Changes

- Updated dependencies [5101269]
- Updated dependencies [9d50eb8]
- Updated dependencies [160d952]
  - @vercel/build-utils@15.4.1

## 27.0.0

### Patch Changes

- Updated dependencies [4a4ac86]
- Updated dependencies [d92b1fb]
- Updated dependencies [598ca10]
  - @vercel/build-utils@15.4.0

## 26.0.2

### Patch Changes

- 06baad2: Add experimental packaging for precompiled Go App Router HTTP server outputs on the Next.js Adapter path. Go outputs deploy as separate executable functions alongside existing Node.js functions. Compilation remains owned by Next.js; Go route bundling and guaranteed post-response work are not supported.

  Omit generated Next.js route-parameter queries for Go handlers that parse the request pathname directly.

  Use Next.js's public Go output types and resolve App Router source directories independently of the Node launcher.

  Use the released `@next-community/adapter-vercel@0.0.1-beta.36` instead of a temporary distribution patch.

## 26.0.1

### Patch Changes

- ea0f4fe: Pass the schedule expression to schedule commands as `VERCEL_SCHEDULE_EXPRESSION`.

## 26.0.0

### Patch Changes

- 21c9c54: Add an opt-in optimized Linux HTTP proxy for standalone Go and Rust servers behind `VERCEL_EXPERIMENTAL_IPC_PROXY=1`. Keep the original proxy as the default. The experimental path reuses connections, header storage, and IPC encoding with bounded buffering and net/http handling for streaming, trailers, and protocol upgrades.

  Preserve queued backend responses when socket errors arrive, and close incomplete uploads during response handoff so their remaining body cannot become another request.

  Complete valid requests rejected by compatibility admission so a 503 does not leave their invocation waiting for an IPC completion.

  Close admission rejections without a final HTTP response when invocation metadata cannot be validated, including fragmented large headers, so the runtime reports a transport failure instead of awaiting a missing completion.

- 21c9c54: Add opt-in, repeatable IPC proxy overhead benchmarks comparing direct, original and experimental HTTP paths, including latency distributions, process resource costs, real IPC completions and portable serialization microbenchmarks.
- c751f7c: Keep uploads flowing when the experimental proxy hands off informational responses, preserve connection half-closes for upgraded protocols, and back off accepting connections after file-descriptor exhaustion.
- Updated dependencies [a995013]
- Updated dependencies [e29c83e]
- Updated dependencies [e9320e2]
- Updated dependencies [ffeca14]
- Updated dependencies [a7f771b]
  - @vercel/build-utils@15.3.0

## 25.0.1

### Patch Changes

- Updated dependencies [8e49a01]
  - @vercel/build-utils@15.2.1

## 25.0.0

### Patch Changes

- Updated dependencies [cd2647b]
  - @vercel/build-utils@15.2.0

## 24.0.1

### Patch Changes

- aa36689: Complete IPC invocations when proxied responses abort or handlers panic, while preserving completion at the handshake for upgraded connections.
- Updated dependencies [11a7991]
  - @vercel/build-utils@15.1.1

## 24.0.0

### Minor Changes

- 2a5ebec: Run container schedule commands through a schedules dispatcher added to the built image.

### Patch Changes

- b2a9eb5: Expand HTTP regression coverage for the standalone IPC proxy.
- Updated dependencies [5f55ccc]
- Updated dependencies [d0629bd]
  - @vercel/build-utils@15.1.0

## 23.0.2

### Patch Changes

- 2f0edaf: Report the runtime preset for services without a framework.
- Updated dependencies [2f0edaf]
  - @vercel/build-utils@15.0.2

## 23.0.1

### Patch Changes

- Updated dependencies [1a379a3]
  - @vercel/build-utils@15.0.1

## 23.0.0

### Patch Changes

- 885a478: Extract shared Go IPC transport, request context handling and Go toolchain resolution without changing the server proxy lifecycle.
- Updated dependencies [9b1b587]
- Updated dependencies [fec2df1]
- Updated dependencies [d123652]
  - @vercel/build-utils@15.0.0

## 22.0.0

### Patch Changes

- Updated dependencies [9abaa6d]
- Updated dependencies [179d4ab]
- Updated dependencies [d39dd61]
- Updated dependencies [5aa1b58]
  - @vercel/build-utils@14.23.0

## 21.0.0

### Patch Changes

- Updated dependencies [a19979c]
- Updated dependencies [a2e9f5d]
  - @vercel/build-utils@14.22.0

## 20.0.3

### Patch Changes

- Updated dependencies [bb42e81]
  - @vercel/build-utils@14.21.3

## 20.0.2

### Patch Changes

- Updated dependencies [cd68435]
  - @vercel/build-utils@14.21.2

## 20.0.1

### Patch Changes

- Updated dependencies [1336097]
  - @vercel/build-utils@14.21.1

## 20.0.0

### Patch Changes

- Updated dependencies [24a7e04]
- Updated dependencies [7e396f7]
  - @vercel/build-utils@14.21.0

## 19.0.1

### Patch Changes

- Updated dependencies [42cc083]
  - @vercel/build-utils@14.20.1

## 19.0.0

### Patch Changes

- Updated dependencies [e041037]
  - @vercel/build-utils@14.20.0

## 18.0.0

### Patch Changes

- Updated dependencies [e58b37a]
  - @vercel/build-utils@14.19.0

## 17.0.0

### Patch Changes

- Updated dependencies [94f6cea]
- Updated dependencies [3eeaad5]
- Updated dependencies [8ac5320]
  - @vercel/build-utils@14.18.0

## 16.0.0

### Patch Changes

- Updated dependencies [28a7ab7]
- Updated dependencies [28a7ab7]
  - @vercel/build-utils@14.17.0

## 15.0.0

### Patch Changes

- Updated dependencies [20c5940]
  - @vercel/build-utils@14.16.0

## 14.0.0

### Patch Changes

- Updated dependencies [a7ef28c]
  - @vercel/build-utils@14.15.0

## 13.0.0

### Patch Changes

- Updated dependencies [deb48cd]
  - @vercel/build-utils@14.14.0

## 12.0.2

### Patch Changes

- Updated dependencies [ff3d2f7]
  - @vercel/build-utils@14.13.2

## 12.0.1

### Patch Changes

- Updated dependencies [5082546]
  - @vercel/build-utils@14.13.1

## 12.0.0

### Patch Changes

- Updated dependencies [34b2c8e]
  - @vercel/build-utils@14.13.0

## 11.0.0

### Patch Changes

- Updated dependencies [6e68e60]
  - @vercel/build-utils@14.12.0

## 10.0.0

### Patch Changes

- Updated dependencies [888f59e]
- Updated dependencies [7eb63c0]
  - @vercel/build-utils@14.11.0

## 9.0.2

### Patch Changes

- Updated dependencies [53a6086]
  - @vercel/build-utils@14.10.2

## 9.0.1

### Patch Changes

- Updated dependencies [f9d0e90]
- Updated dependencies [8a277e4]
- Updated dependencies [66e443e]
- Updated dependencies [08b0be2]
  - @vercel/build-utils@14.10.1

## 9.0.0

### Patch Changes

- Updated dependencies [2a57243]
- Updated dependencies [54a6d73]
- Updated dependencies [3d16792]
  - @vercel/build-utils@14.10.0

## 8.0.3

### Patch Changes

- Updated dependencies [55e8d1e]
  - @vercel/build-utils@14.9.3

## 8.0.2

### Patch Changes

- Updated dependencies [b174f14]
  - @vercel/build-utils@14.9.2

## 8.0.1

### Patch Changes

- Updated dependencies [1817491]
  - @vercel/build-utils@14.9.1

## 8.0.0

### Patch Changes

- Updated dependencies [392c759]
  - @vercel/build-utils@14.9.0

## 7.0.0

### Patch Changes

- Updated dependencies [a652a99]
  - @vercel/build-utils@14.8.0

## 6.0.0

### Patch Changes

- Updated dependencies [26b891e]
- Updated dependencies [37ff9da]
  - @vercel/build-utils@14.7.0

## 5.0.1

### Patch Changes

- Updated dependencies [aad9541]
  - @vercel/build-utils@14.6.1

## 5.0.0

### Patch Changes

- Updated dependencies [e82de48]
  - @vercel/build-utils@14.6.0

## 4.0.1

### Patch Changes

- Updated dependencies [a443e57]
  - @vercel/build-utils@14.5.1

## 4.0.0

### Patch Changes

- Updated dependencies [90afd71]
  - @vercel/build-utils@14.5.0

## 3.0.1

### Patch Changes

- 359a57c: Mark the Rust framework as stable. Detection stays keyed on `src/main.rs` so `api/**/*.rs` function projects (which declare a `[[bin]]` per handler) remain framework-less and build zero-config; `[[bin]]`-only servers and cargo workspaces are supported by setting the Rust preset manually. Projects with an explicit output directory (e.g. wasm frontends built with Trunk) keep the static-build path instead of the Rust runtime, while preserving `api/**/*.rs` functions, and committed prebuilt output is served directly when no build command is configured.
- Updated dependencies [e5b0363]
  - @vercel/build-utils@14.4.1

## 3.0.0

### Patch Changes

- Updated dependencies [f8add0a]
  - @vercel/build-utils@14.4.0

## 2.0.0

### Patch Changes

- 0d71a61: Declare `@vercel/build-utils` as a peer dependency provided by Vercel CLI so builders load correctly with strict dependency isolation, including pnpm global installs.
- Updated dependencies [0b08df6]
- Updated dependencies [cd6b038]
- Updated dependencies [96444ba]
  - @vercel/build-utils@14.3.0

## 1.5.0

### Minor Changes

- bd5f1a7: Add standalone server mode for Rust, matching the Go framework preset. A project
  that is not an `api/**` handler and does not depend on the `vercel_runtime` crate
  now deploys as a plain HTTP server listening on `$PORT`, adapted to the
  executable runtime by the shared IPC proxy. The binary comes from `Cargo.toml`;
  for a multi-binary crate or workspace, point the entrypoint at the binary or set
  `default-run`.

  Projects using `vercel_runtime` are unaffected. `waitUntil` and request-scoped
  logs still require `vercel_runtime`. Cargo's `target` directory is now excluded
  from the files the builder downloads.

## 1.4.2

### Patch Changes

- 7846a8c: Connect the JavaScript runtime builds to their native Python and Rust build tasks.

## 1.4.1

### Patch Changes

- 6d7fbfa: Bump all workspace packages to trigger a full publish from vercel-internal.

## 1.4.0

### Minor Changes

- 69892ba: Fix `vercel dev` instability with the Rust runtime by allocating a unique free port per dev server instance. Previously the dev server relied on the `vercel_runtime` crate's fixed default port, which caused intermittent "address already in use" failures (surfacing as `Process exited before completing request`) when `vercel dev` restarted the server between requests. The runtime now passes a `VERCEL_DEV_PORT`, waits for the process to exit during shutdown so the port is released, and reports a clear error on port collisions instead of silently falling back to lambda invocation. The shutdown grace period now also allows the runtime's dev-mode `waitUntil` drain to complete before force-killing, so background work registered via `waitUntil` runs as expected under `vercel dev`.

## 1.3.0

### Minor Changes

- 6860c32: Add project manifest to rust builder.

## 1.2.0

### Minor Changes

- c56f851: Upgrade to TypeScript 5.9

## 1.1.1

### Patch Changes

- Support entry point without extension for dev server ([#15998](https://github.com/vercel/vercel/pull/15998))

## 1.1.0

### Minor Changes

- Support configuration via vercel.toml ([#15750](https://github.com/vercel/vercel/pull/15750))

## 1.0.6

### Patch Changes

- Switch to using smol-toml for toml parsing ([#15730](https://github.com/vercel/vercel/pull/15730))

## 1.0.5

### Patch Changes

- Do not allow production prebuilt deployments on Windows ([#14724](https://github.com/vercel/vercel/pull/14724))

## 1.0.4

### Patch Changes

- Use `workspace:*` for workspace dependencies ([#14396](https://github.com/vercel/vercel/pull/14396))

## 1.0.3

### Patch Changes

- Tweak logs, support `runtimeLanguage` in build outputs ([#14347](https://github.com/vercel/vercel/pull/14347))

## 1.0.2

### Patch Changes

- Fix default architecture, support cross compile to arm64 ([#14329](https://github.com/vercel/vercel/pull/14329))

## 1.0.1

### Patch Changes

- Re-publish due to failed run ([#14316](https://github.com/vercel/vercel/pull/14316))

## 1.0.0

### Major Changes

- Introduce @vercel/rust ([#14315](https://github.com/vercel/vercel/pull/14315))
