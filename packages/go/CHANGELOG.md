# @vercel/go

## 39.0.0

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

## 38.0.0

### Patch Changes

- Updated dependencies [a5dd3aa]
- Updated dependencies [dcc9399]
  - @vercel/build-utils@15.13.0

## 37.0.1

### Patch Changes

- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.
- Updated dependencies [9e9c9e6]
  - @vercel/build-utils@15.12.1

## 37.0.0

### Patch Changes

- Updated dependencies [247d749]
- Updated dependencies [ffcf491]
  - @vercel/build-utils@15.12.0

## 36.0.0

### Patch Changes

- Updated dependencies [683841a]
  - @vercel/build-utils@15.11.0

## 35.0.0

### Patch Changes

- Updated dependencies [be58945]
- Updated dependencies [bfbd4ee]
- Updated dependencies [b0e7468]
  - @vercel/build-utils@15.10.0

## 34.0.0

### Patch Changes

- Updated dependencies [d4d8d04]
  - @vercel/build-utils@15.9.0

## 33.0.0

### Patch Changes

- 12cfca2: The fallback Go toolchain download now lands in a per-account cache under `XDG_CACHE_HOME` (default `~/.cache`) created with owner-only permissions, instead of a predictable directory in the system temp dir. A cache directory that is a symlink or owned by another account is refused, and downloaded compilers are run by absolute path.
- Updated dependencies [a2c81d5]
- Updated dependencies [fe950dd]
  - @vercel/build-utils@15.8.0

## 32.0.0

### Patch Changes

- Updated dependencies [4f832e2]
- Updated dependencies [04322ca]
  - @vercel/build-utils@15.7.0

## 31.0.0

### Patch Changes

- Updated dependencies [5bb1bbf]
- Updated dependencies [f64d637]
  - @vercel/build-utils@15.6.0

## 30.0.0

### Patch Changes

- Updated dependencies [200bff2]
- Updated dependencies [a35a659]
- Updated dependencies [88289f2]
  - @vercel/build-utils@15.5.0

## 29.0.2

### Patch Changes

- Updated dependencies [f32d550]
  - @vercel/build-utils@15.4.2

## 29.0.1

### Patch Changes

- Updated dependencies [5101269]
- Updated dependencies [9d50eb8]
- Updated dependencies [160d952]
  - @vercel/build-utils@15.4.1

## 29.0.0

### Patch Changes

- Updated dependencies [4a4ac86]
- Updated dependencies [d92b1fb]
- Updated dependencies [598ca10]
  - @vercel/build-utils@15.4.0

## 28.0.2

### Patch Changes

- 06baad2: Add a `@vercel/go/dist/toolchain` entry with the Go toolchain and cache helpers, built separately from the Go builder. `@vercel/next` now bundles these helpers from source instead of the whole Go builder. Download Go toolchains with Node's built-in `fetch` instead of `node-fetch`, which nearly halves the size of the bundled Go builder.
- 06baad2: Add experimental packaging for precompiled Go App Router HTTP server outputs on the Next.js Adapter path. Go outputs deploy as separate executable functions alongside existing Node.js functions. Compilation remains owned by Next.js; Go route bundling and guaranteed post-response work are not supported.

  Omit generated Next.js route-parameter queries for Go handlers that parse the request pathname directly.

  Use Next.js's public Go output types and resolve App Router source directories independently of the Node launcher.

  Use the released `@next-community/adapter-vercel@0.0.1-beta.36` instead of a temporary distribution patch.

- 06baad2: Expose Go toolchain helpers from `@vercel/go` for Next.js adapter builds without changing the standalone Go cache hook. Prepare Go route dependencies before offline Next.js adapter compilation, and persist module and build caches through the Next.js builder cache lifecycle.

## 28.0.1

### Patch Changes

- ea0f4fe: Pass the schedule expression to schedule commands as `VERCEL_SCHEDULE_EXPRESSION`.

## 28.0.0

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

## 27.0.1

### Patch Changes

- Updated dependencies [8e49a01]
  - @vercel/build-utils@15.2.1

## 27.0.0

### Patch Changes

- Updated dependencies [cd2647b]
  - @vercel/build-utils@15.2.0

## 26.0.1

### Patch Changes

- aa36689: Complete IPC invocations when proxied responses abort or handlers panic, while preserving completion at the handshake for upgraded connections.
- Updated dependencies [11a7991]
  - @vercel/build-utils@15.1.1

## 26.0.0

### Minor Changes

- 2a5ebec: Run container schedule commands through a schedules dispatcher added to the built image.

### Patch Changes

- b2a9eb5: Expand HTTP regression coverage for the standalone IPC proxy.
- Updated dependencies [5f55ccc]
- Updated dependencies [d0629bd]
  - @vercel/build-utils@15.1.0

## 25.0.2

### Patch Changes

- 2f0edaf: Report the runtime preset for services without a framework.
- Updated dependencies [2f0edaf]
  - @vercel/build-utils@15.0.2

## 25.0.1

### Patch Changes

- Updated dependencies [1a379a3]
  - @vercel/build-utils@15.0.1

## 25.0.0

### Patch Changes

- 885a478: Extract shared Go IPC transport, request context handling and Go toolchain resolution without changing the server proxy lifecycle.
- Updated dependencies [9b1b587]
- Updated dependencies [fec2df1]
- Updated dependencies [d123652]
  - @vercel/build-utils@15.0.0

## 24.0.0

### Patch Changes

- Updated dependencies [9abaa6d]
- Updated dependencies [179d4ab]
- Updated dependencies [d39dd61]
- Updated dependencies [5aa1b58]
  - @vercel/build-utils@14.23.0

## 23.0.0

### Patch Changes

- Updated dependencies [a19979c]
- Updated dependencies [a2e9f5d]
  - @vercel/build-utils@14.22.0

## 22.0.3

### Patch Changes

- Updated dependencies [bb42e81]
  - @vercel/build-utils@14.21.3

## 22.0.2

### Patch Changes

- Updated dependencies [cd68435]
  - @vercel/build-utils@14.21.2

## 22.0.1

### Patch Changes

- Updated dependencies [1336097]
  - @vercel/build-utils@14.21.1

## 22.0.0

### Patch Changes

- Updated dependencies [24a7e04]
- Updated dependencies [7e396f7]
  - @vercel/build-utils@14.21.0

## 21.0.1

### Patch Changes

- Updated dependencies [42cc083]
  - @vercel/build-utils@14.20.1

## 21.0.0

### Patch Changes

- Updated dependencies [e041037]
  - @vercel/build-utils@14.20.0

## 20.0.0

### Patch Changes

- Updated dependencies [e58b37a]
  - @vercel/build-utils@14.19.0

## 19.0.0

### Patch Changes

- Updated dependencies [94f6cea]
- Updated dependencies [3eeaad5]
- Updated dependencies [8ac5320]
  - @vercel/build-utils@14.18.0

## 18.0.0

### Patch Changes

- Updated dependencies [28a7ab7]
- Updated dependencies [28a7ab7]
  - @vercel/build-utils@14.17.0

## 17.0.0

### Patch Changes

- Updated dependencies [20c5940]
  - @vercel/build-utils@14.16.0

## 16.0.0

### Patch Changes

- Updated dependencies [a7ef28c]
  - @vercel/build-utils@14.15.0

## 15.0.0

### Patch Changes

- Updated dependencies [deb48cd]
  - @vercel/build-utils@14.14.0

## 14.0.2

### Patch Changes

- Updated dependencies [ff3d2f7]
  - @vercel/build-utils@14.13.2

## 14.0.1

### Patch Changes

- Updated dependencies [5082546]
  - @vercel/build-utils@14.13.1

## 14.0.0

### Patch Changes

- Updated dependencies [34b2c8e]
  - @vercel/build-utils@14.13.0

## 13.0.0

### Patch Changes

- Updated dependencies [6e68e60]
  - @vercel/build-utils@14.12.0

## 12.0.0

### Patch Changes

- Updated dependencies [888f59e]
- Updated dependencies [7eb63c0]
  - @vercel/build-utils@14.11.0

## 11.0.2

### Patch Changes

- Updated dependencies [53a6086]
  - @vercel/build-utils@14.10.2

## 11.0.1

### Patch Changes

- Updated dependencies [f9d0e90]
- Updated dependencies [8a277e4]
- Updated dependencies [66e443e]
- Updated dependencies [08b0be2]
  - @vercel/build-utils@14.10.1

## 11.0.0

### Patch Changes

- Updated dependencies [2a57243]
- Updated dependencies [54a6d73]
- Updated dependencies [3d16792]
  - @vercel/build-utils@14.10.0

## 10.1.1

### Patch Changes

- Updated dependencies [55e8d1e]
  - @vercel/build-utils@14.9.3

## 10.1.0

### Minor Changes

- 1df8ab8: Fix Go toolchain selection and caching for services that share a `go.mod` above their root.

### Patch Changes

- Updated dependencies [b174f14]
  - @vercel/build-utils@14.9.2

## 10.0.1

### Patch Changes

- Updated dependencies [1817491]
  - @vercel/build-utils@14.9.1

## 10.0.0

### Patch Changes

- Updated dependencies [392c759]
  - @vercel/build-utils@14.9.0

## 9.0.0

### Patch Changes

- Updated dependencies [a652a99]
  - @vercel/build-utils@14.8.0

## 8.0.0

### Patch Changes

- Updated dependencies [26b891e]
- Updated dependencies [37ff9da]
  - @vercel/build-utils@14.7.0

## 7.0.1

### Patch Changes

- Updated dependencies [aad9541]
  - @vercel/build-utils@14.6.1

## 7.0.0

### Patch Changes

- Updated dependencies [e82de48]
  - @vercel/build-utils@14.6.0

## 6.0.1

### Patch Changes

- Updated dependencies [a443e57]
  - @vercel/build-utils@14.5.1

## 6.0.0

### Patch Changes

- Updated dependencies [90afd71]
  - @vercel/build-utils@14.5.0

## 5.0.1

### Patch Changes

- f880ce2: Install the Go toolchain atomically which will prevent torn installs from being mistaken for complete ones.
- Updated dependencies [e5b0363]
  - @vercel/build-utils@14.4.1

## 5.0.0

### Patch Changes

- 90543c2: Serve standalone Go dev servers through the shared dev proxy instead of a
  Go-compiled wrapper, so `vercel dev` no longer pays a second compile at startup.
  Dev builds keep their symbols, use the newer of the newest supported Go
  toolchain and the `go.mod` minimum, and remove cached executables after failed
  startup attempts. Deployed builds are unchanged.
- Updated dependencies [f8add0a]
  - @vercel/build-utils@14.4.0

## 4.0.0

### Patch Changes

- 0d71a61: Declare `@vercel/build-utils` as a peer dependency provided by Vercel CLI so builders load correctly with strict dependency isolation, including pnpm global installs.
- Updated dependencies [0b08df6]
- Updated dependencies [cd6b038]
- Updated dependencies [96444ba]
  - @vercel/build-utils@14.3.0

## 3.11.0

### Minor Changes

- a7fc7e8: Expose the resolved rewrite destination as the request path observed by standalone Go servers, and warn affected Go projects about the behavior change.

## 3.10.5

### Patch Changes

- 2da7809: Remove redundant and ineffective package tests.

## 3.10.4

### Patch Changes

- 6d7fbfa: Bump all workspace packages to trigger a full publish from vercel-internal.

## 3.10.3

### Patch Changes

- 5c33351: Go functions now always target the `provided.al2023` Lambda runtime. Previously the runtime was detected from the build host's `/etc/os-release`, so running `vercel build` on an Amazon Linux 2 machine emitted `provided.al2` and the resulting prebuilt deployment failed at deploy time.

## 3.10.2

### Patch Changes

- 62a884e: Simplify isolated `services` and `experimentalServicesV2` runtime outputs by emitting their function at `index` instead of `_svc/<service-name>/index`.

## 3.10.1

### Patch Changes

- 4b90a10: Route requests for named V2 standalone Go services to their internal function.

## 3.10.0

### Minor Changes

- e6759d0: Add WebSocket upgrade support for standalone Go servers.

## 3.9.2

### Patch Changes

- 2158ab6: [vc dev] Add support to `experimentalServicesV2` for bindings in `vc dev`

## 3.9.1

### Patch Changes

- 94671a4: [go] Supervise the user server after startup in standalone server mode. If the user's server process exits after the `server-started` handshake, the bootstrap now reports an `unrecoverable-error` over IPC with the child's exit code, so the platform can recycle the instance instead of leaving it serving 502s while the health check still reports OK.
- d4547af: Fix `vc dev` for standalone Go server mode:
  - matching the real Go entrypoint when the framework preset's placeholder src does not exist
  - serve all request paths
  - keep a persistent dev server across requests instead of respawning `go run` per request, and wait for the server port to be ready instead of a fixed 2s window

## 3.9.0

### Minor Changes

- 0c4ea01: Refactor: extract the standalone-server IPC proxy into a shared `@vercel-internals/ipc-proxy` package.

  The proxy is now compiled once into prebuilt static binaries (shipped per-architecture) and reused by compiled runtimes, instead of being compiled at deploy time. No change to deployed behavior.

## 3.8.0

### Minor Changes

- baac149: Add project manifest to go builder.
- b1f766a: Support preDeploy and build commands in go builder.

## 3.7.1

### Patch Changes

- e6dc048: Fix standalone Go server builds failing when user sets Go-version-specific env vars (e.g. GOEXPERIMENT). The bootstrap wrapper now builds with a clean environment, excluding user-provided env vars that may be incompatible with the Go version used for the wrapper. Also moves bootstrap source files to a `bootstrap/` subdirectory and bumps the bootstrap Go version from 1.21 to 1.23.

## 3.7.0

### Minor Changes

- fb0cb8d: Add normalized entrypoint detector for runtime builders.

## 3.6.0

### Minor Changes

- c56f851: Upgrade to TypeScript 5.9

## 3.5.0

### Minor Changes

- Support go apps using vendored dependencies. ([#15907](https://github.com/vercel/vercel/pull/15907))

## 3.4.7

### Patch Changes

- Do not hang if the go process panics on startup. ([#15761](https://github.com/vercel/vercel/pull/15761))

- [go] update `waitForServer` to not ping root endpoint ([#15765](https://github.com/vercel/vercel/pull/15765))

## 3.4.6

### Patch Changes

- Improve Go build failures by including the compiler output in surfaced errors. ([#15651](https://github.com/vercel/vercel/pull/15651))

## 3.4.5

### Patch Changes

- chore(deps-dev): bump tar from 7.5.7 to 7.5.11 ([#15492](https://github.com/vercel/vercel/pull/15492))

## 3.4.4

### Patch Changes

- [go] versions 1.26 + 1.25 ([#15432](https://github.com/vercel/vercel/pull/15432))

## 3.4.3

### Patch Changes

- Rename fetch to nodeFetch in cases where it is an import from node-fetch ([#15234](https://github.com/vercel/vercel/pull/15234))

## 3.4.2

### Patch Changes

- Fix service route-prefix stripping for standalone Go services in services mode. ([#15120](https://github.com/vercel/vercel/pull/15120))

  This updates Go's executable bootstrap to strip generated service route prefixes in production and adds a Go dev wrapper (`vc_init_dev.go`) so standalone Go dev also strips generated service route prefixes before forwarding requests to the user app.

  Update the `09-services-frontend-backend-go-zc` e2e fixture backend from Ruby/Sinatra to Go so it exercises Go services detection and routing in zero-config services mode.

## 3.4.1

### Patch Changes

- Forward Go and Ruby dev server output through `startDevServer` stdout/stderr callbacks so service logs are correctly prefixed in multi-service `vercel dev`. ([#14989](https://github.com/vercel/vercel/pull/14989))

## 3.4.0

### Minor Changes

- Add experimental Go runtime framework preset. ([#14865](https://github.com/vercel/vercel/pull/14865))

  This adds support for deploying standalone Go HTTP servers (using `package main` with `func main()`) in addition to the existing serverless function pattern. The preset supports:

  - `main.go` at project root (simple projects)
  - `cmd/api/main.go` (API servers)
  - `cmd/server/main.go` (HTTP servers)

  The Go application must listen on the port specified by the `PORT` environment variable.

## 3.3.5

### Patch Changes

- Update deprecated tar package ([#14877](https://github.com/vercel/vercel/pull/14877))

## 3.3.4

### Patch Changes

- Add syncpack to enforce @types/node version consistency across the monorepo. ([#14665](https://github.com/vercel/vercel/pull/14665))

  Update @types/node to 20.11.0 and fix type compatibility issues.

## 3.3.3

### Patch Changes

- [go] fix ci failing e2e tests ([#14640](https://github.com/vercel/vercel/pull/14640))

## 3.3.2

### Patch Changes

- Set runtimeLanguage to 'go' when creating Lambda functions ([#14628](https://github.com/vercel/vercel/pull/14628))

## 3.3.1

### Patch Changes

- Use deterministic tmpdir when setting GOMODCACHE and GOCACHE dirs. ([#14626](https://github.com/vercel/vercel/pull/14626))

## 3.3.0

### Minor Changes

- Use GOMODCACHE and GOCACHE to speed up rebuilding Go projects ([#14484](https://github.com/vercel/vercel/pull/14484))

## 3.2.4

### Patch Changes

- Use `workspace:*` for workspace dependencies ([#14396](https://github.com/vercel/vercel/pull/14396))

## 3.2.3

### Patch Changes

- Respect patch version of 0 ([#13672](https://github.com/vercel/vercel/pull/13672))

## 3.2.2

### Patch Changes

- Reverting support for `preferredRegion` ([#13566](https://github.com/vercel/vercel/pull/13566))

## 3.2.1

### Patch Changes

- fix bug on go.work in dev missing go version declaration ([#12574](https://github.com/vercel/vercel/pull/12574))

## 3.2.0

### Minor Changes

- Support parse go patch version in go.mod and allows to use specific toolchain ([#11064](https://github.com/vercel/vercel/pull/11064))

## 3.1.3

### Patch Changes

- Support patch versions in go mod ([#12110](https://github.com/vercel/vercel/pull/12110))

## 3.1.2

### Patch Changes

- Added support for Go 1.23 and updated Go patch versions of 1.22 and 1.21 ([#12027](https://github.com/vercel/vercel/pull/12027))

## 3.1.1

### Patch Changes

- Add support for `1.22` and update Go minor versions `1.19`, `1.20` and `1.21` ([#11156](https://github.com/vercel/vercel/pull/11156))

## 3.1.0

### Minor Changes

- Use `provided.al2023` runtime when using AL2023 build image ([#11370](https://github.com/vercel/vercel/pull/11370))

## 3.0.5

### Patch Changes

- Remove `VERCEL_USE_GO_PROVIDED_RUNTIME` env var check ([#10968](https://github.com/vercel/vercel/pull/10968))

## 3.0.4

### Patch Changes

- Set Lambda runtime to "provided.al2" ([#10880](https://github.com/vercel/vercel/pull/10880))

## 3.0.3

### Patch Changes

- Update broken documentation link ([#10579](https://github.com/vercel/vercel/pull/10579))

## 3.0.2

### Patch Changes

- Add support for Go v1.21.0 ([#10552](https://github.com/vercel/vercel/pull/10552))

## 3.0.1

### Patch Changes

- Update to esbuild script ([#10468](https://github.com/vercel/vercel/pull/10468))

## 3.0.0

### Major Changes

- BREAKING CHANGE: Drop Node.js 14, bump minimum to Node.js 16 ([#10369](https://github.com/vercel/vercel/pull/10369))
