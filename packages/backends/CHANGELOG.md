# @vercel/backends

## 36.0.0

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

## 35.0.0

### Patch Changes

- 9e10186: Bump `@vercel/nft` to 1.11.2, which depends on `glob` 14. `glob` 13 is deprecated, so installing the CLI printed a deprecation warning.
- Updated dependencies [a5dd3aa]
- Updated dependencies [dcc9399]
  - @vercel/build-utils@15.13.0

## 34.0.1

### Patch Changes

- bb5190c: Move framework-specific build and dev behavior (entrypoint rules, route introspection, typecheck, prebuilt output directories and dev loader) behind a framework adapter interface. Build output is unchanged.
- 49d3052: Fix three causes of failed Windows unit jobs in CI. The `@vercel/backends` tests extract a Lambda with `tar.exe` on Windows, because Git for Windows 2.56.1.2 does not include `unzip`. The `@vercel/static-build` Build Output API tests build a copy of their fixture outside the repository, so they do not run `pnpm install` for the full workspace. The unit job runs its setup actions in sequence.
- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.
- Updated dependencies [9e9c9e6]
  - @vercel/build-utils@15.12.1
  - @vercel/static-config@3.4.5

## 34.0.0

### Patch Changes

- Updated dependencies [247d749]
- Updated dependencies [ffcf491]
  - @vercel/build-utils@15.12.0

## 33.0.0

### Patch Changes

- a298d8d: Use a dependency-free fixture for the isolated V2 service output test so package installation latency does not cause timeouts.
- Updated dependencies [683841a]
  - @vercel/build-utils@15.11.0

## 32.0.0

### Patch Changes

- e307c03: Fail the build of a TypeScript schedule entrypoint whose default export can't take a schedule's metadata as its only argument, such as `(count: number) => {}` or a handler with a second required parameter. Each firing calls the default export with that metadata only. A firing also fails when the default export returns an error `Response` (status 400 or above), as `export default handleSchedule(...)` does without running its function.
- Updated dependencies [be58945]
- Updated dependencies [bfbd4ee]
- Updated dependencies [b0e7468]
  - @vercel/build-utils@15.10.0

## 31.0.0

### Patch Changes

- d4d8d04: Mark where installing dependencies and building start in the build log when the build container sets `VERCEL_BUILD_STEP_MARKERS=1`, so it can split the log into steps.
- Updated dependencies [d4d8d04]
  - @vercel/build-utils@15.9.0

## 30.0.0

### Patch Changes

- Updated dependencies [a2c81d5]
- Updated dependencies [fe950dd]
  - @vercel/build-utils@15.8.0

## 29.0.0

### Patch Changes

- Updated dependencies [4f832e2]
- Updated dependencies [04322ca]
  - @vercel/build-utils@15.7.0

## 28.0.0

### Patch Changes

- fcc7f83: Bump `zod` to 4.6.7 (GHSA-mrhx-c7xc-m3w5), and drop the unused `zod` dependency from `@vercel/express` and `@vercel/hono`. Invalid config error messages from `@vercel/python-analysis` now use zod 4 wording.
- 9daaa39: Skip the backends typecheck instead of crashing when the resolved `typescript` (e.g. typescript@7) has no legacy compiler API (vercel/vercel#17390).
- Updated dependencies [5bb1bbf]
- Updated dependencies [f64d637]
  - @vercel/build-utils@15.6.0

## 27.0.0

### Patch Changes

- Updated dependencies [200bff2]
- Updated dependencies [a35a659]
- Updated dependencies [88289f2]
  - @vercel/build-utils@15.5.0

## 26.0.2

### Patch Changes

- Updated dependencies [f32d550]
  - @vercel/build-utils@15.4.2

## 26.0.1

### Patch Changes

- 9d50eb8: Run JavaScript and TypeScript schedules from a file's default export. A schedule whose `entrypoint` is a `.js`, `.mjs`, `.ts`, `.mts` or `.cts` file, such as `"jobs": { "root": "jobs", "entrypoint": "cleanup.ts" }`, builds as a `@vercel/backends` service named after the schedule, in its `root`. The file's `export const config` sets the `schedule`, `timezone`, `jitter`, `maxDuration` and `regions`, and the schedule is named `<service>.<file name>`, or `<service>.<name>` when `config` sets `name`. Each firing calls the default export with the schedule's metadata. An app build that picks a schedule's entrypoint, such as `server.ts` with the Node preset, fails. Node.js schedules are experimental: the build requires the environment variable `VERCEL_EXPERIMENTAL_NODE_SCHEDULES=1`.
- Updated dependencies [5101269]
- Updated dependencies [9d50eb8]
- Updated dependencies [160d952]
  - @vercel/build-utils@15.4.1

## 26.0.0

### Patch Changes

- Updated dependencies [4a4ac86]
- Updated dependencies [d92b1fb]
- Updated dependencies [598ca10]
  - @vercel/build-utils@15.4.0

## 25.0.0

### Patch Changes

- Updated dependencies [a995013]
- Updated dependencies [e29c83e]
- Updated dependencies [e9320e2]
- Updated dependencies [ffeca14]
- Updated dependencies [a7f771b]
  - @vercel/build-utils@15.3.0

## 24.0.1

### Patch Changes

- Updated dependencies [8e49a01]
  - @vercel/build-utils@15.2.1

## 24.0.0

### Patch Changes

- Updated dependencies [cd2647b]
  - @vercel/build-utils@15.2.0

## 23.0.1

### Patch Changes

- Updated dependencies [11a7991]
  - @vercel/build-utils@15.1.1

## 23.0.0

### Patch Changes

- Updated dependencies [5f55ccc]
- Updated dependencies [d0629bd]
  - @vercel/build-utils@15.1.0

## 22.0.2

### Patch Changes

- 2f0edaf: Report the runtime preset for services without a framework.
- Updated dependencies [2f0edaf]
  - @vercel/build-utils@15.0.2

## 22.0.1

### Patch Changes

- Updated dependencies [1a379a3]
  - @vercel/build-utils@15.0.1

## 22.0.0

### Patch Changes

- Updated dependencies [9b1b587]
- Updated dependencies [fec2df1]
- Updated dependencies [d123652]
  - @vercel/build-utils@15.0.0

## 21.0.0

### Patch Changes

- Updated dependencies [9abaa6d]
- Updated dependencies [179d4ab]
- Updated dependencies [d39dd61]
- Updated dependencies [5aa1b58]
  - @vercel/build-utils@14.23.0

## 20.0.0

### Patch Changes

- Updated dependencies [a19979c]
- Updated dependencies [a2e9f5d]
  - @vercel/build-utils@14.22.0

## 19.0.3

### Patch Changes

- Updated dependencies [bb42e81]
  - @vercel/build-utils@14.21.3

## 19.0.2

### Patch Changes

- Updated dependencies [cd68435]
  - @vercel/build-utils@14.21.2

## 19.0.1

### Patch Changes

- Updated dependencies [1336097]
  - @vercel/build-utils@14.21.1

## 19.0.0

### Patch Changes

- Updated dependencies [24a7e04]
- Updated dependencies [7e396f7]
  - @vercel/build-utils@14.21.0

## 18.0.1

### Patch Changes

- Updated dependencies [42cc083]
  - @vercel/build-utils@14.20.1

## 18.0.0

### Patch Changes

- Updated dependencies [e041037]
  - @vercel/build-utils@14.20.0

## 17.0.0

### Patch Changes

- Updated dependencies [e58b37a]
  - @vercel/build-utils@14.19.0

## 16.0.0

### Patch Changes

- 8ac5320: Add an experimental workspace-scoped install path for Node builds to avoid installing unrelated monorepo workspaces.
- Updated dependencies [94f6cea]
- Updated dependencies [3eeaad5]
- Updated dependencies [8ac5320]
  - @vercel/build-utils@14.18.0

## 15.0.0

### Patch Changes

- Updated dependencies [28a7ab7]
- Updated dependencies [28a7ab7]
  - @vercel/build-utils@14.17.0

## 14.0.0

### Patch Changes

- Updated dependencies [20c5940]
  - @vercel/build-utils@14.16.0

## 13.0.0

### Patch Changes

- Updated dependencies [a7ef28c]
  - @vercel/build-utils@14.15.0

## 12.0.0

### Patch Changes

- Updated dependencies [deb48cd]
  - @vercel/build-utils@14.14.0

## 11.0.2

### Patch Changes

- Updated dependencies [5d88f1f]
- Updated dependencies [ff3d2f7]
  - @vercel/static-config@3.4.4
  - @vercel/build-utils@14.13.2

## 11.0.1

### Patch Changes

- Updated dependencies [5082546]
  - @vercel/build-utils@14.13.1

## 11.0.0

### Patch Changes

- Updated dependencies [34b2c8e]
  - @vercel/build-utils@14.13.0

## 10.0.0

### Patch Changes

- Updated dependencies [6e68e60]
  - @vercel/build-utils@14.12.0

## 9.0.0

### Patch Changes

- Updated dependencies [888f59e]
- Updated dependencies [7eb63c0]
  - @vercel/build-utils@14.11.0

## 8.0.2

### Patch Changes

- Updated dependencies [53a6086]
  - @vercel/build-utils@14.10.2

## 8.0.1

### Patch Changes

- Updated dependencies [f9d0e90]
- Updated dependencies [8a277e4]
- Updated dependencies [66e443e]
- Updated dependencies [08b0be2]
  - @vercel/build-utils@14.10.1

## 8.0.0

### Patch Changes

- Updated dependencies [2a57243]
- Updated dependencies [54a6d73]
- Updated dependencies [3d16792]
  - @vercel/build-utils@14.10.0

## 7.0.4

### Patch Changes

- 55e8d1e: Reduce CLI startup and deployment preparation time through lazy shared dependencies, smaller bundles, parallel Git metadata and file collection, and native executable startup caching. Allow deployment options to resolve asynchronously while the client collects local files.

  Keep startup regression tests compatible with asynchronous prompts and Windows Git paths, and allow the NestJS build fixture sufficient time for cold dependency installation.

- Updated dependencies [55e8d1e]
  - @vercel/build-utils@14.9.3

## 7.0.3

### Patch Changes

- Updated dependencies [b174f14]
  - @vercel/build-utils@14.9.2

## 7.0.2

### Patch Changes

- Updated dependencies [1817491]
  - @vercel/build-utils@14.9.1

## 7.0.1

### Patch Changes

- 1453e3a: CI flake cleanup: retry Turborepo remote cache setup everywhere via the shared composite action, and commit lockfiles for the backends test fixtures so fixture installs are fast and deterministic.

## 7.0.0

### Patch Changes

- Updated dependencies [392c759]
  - @vercel/build-utils@14.9.0

## 6.0.0

### Patch Changes

- Updated dependencies [a652a99]
  - @vercel/build-utils@14.8.0

## 5.0.0

### Patch Changes

- Updated dependencies [26b891e]
- Updated dependencies [37ff9da]
  - @vercel/build-utils@14.7.0

## 4.0.1

### Patch Changes

- aad9541: Run on-disk JavaScript workers with a lazily resolved system Node.js executable in native CLI installations, and install the matching Build Utils preview tarball for dynamically installed Builders.
- Updated dependencies [aad9541]
  - @vercel/build-utils@14.6.1

## 4.0.0

### Patch Changes

- Updated dependencies [e82de48]
  - @vercel/build-utils@14.6.0

## 3.0.3

### Patch Changes

- Updated dependencies [b9e12f0]
  - @vercel/static-config@3.4.3

## 3.0.2

### Patch Changes

- Updated dependencies [a443e57]
  - @vercel/build-utils@14.5.1

## 3.0.1

### Patch Changes

- Updated dependencies [2c363fd]
  - @vercel/static-config@3.4.2

## 3.0.0

### Minor Changes

- 90afd71: Expose the resolved rewrite destination as the request path observed by Node backend framework applications (express, hono, h3, koa, nestjs, fastify, elysia) and the unified backends builder, and warn affected backend projects about the behavior change.

### Patch Changes

- Updated dependencies [90afd71]
  - @vercel/build-utils@14.5.0

## 2.0.1

### Patch Changes

- Updated dependencies [e5b0363]
  - @vercel/build-utils@14.4.1

## 2.0.0

### Patch Changes

- Updated dependencies [f8add0a]
  - @vercel/build-utils@14.4.0

## 1.0.0

### Patch Changes

- cd6b038: Honor `package.json` pnpm pins without Corepack, and default new projects to pnpm 11.

  When Corepack is off, `devEngines.packageManager` is preferred, then a lockfile-compatible `packageManager` field, then `engines.pnpm` as a selector. Unpinned lockfile `9.0` projects created on or after 2026-08-19 use pnpm 11 (Node 22+) if `/pnpm11` is present in the build image; otherwise they keep pnpm 10.

- 0d71a61: Declare `@vercel/build-utils` as a peer dependency provided by Vercel CLI so builders load correctly with strict dependency isolation, including pnpm global installs.
- Updated dependencies [0b08df6]
- Updated dependencies [cd6b038]
- Updated dependencies [96444ba]
  - @vercel/build-utils@14.3.0

## 0.8.39

### Patch Changes

- Updated dependencies [e340c58]
  - @vercel/build-utils@14.2.0

## 0.8.38

### Patch Changes

- b4f09c1: Support selecting Bun 1.4.x as an explicit runtime and build-time package manager, including local Bun servers.
- Updated dependencies [b4f09c1]
  - @vercel/build-utils@14.1.1

## 0.8.37

### Patch Changes

- Updated dependencies [852e1a0]
  - @vercel/build-utils@14.1.0

## 0.8.36

### Patch Changes

- 2da7809: Remove redundant and ineffective package tests.
- Updated dependencies [2da7809]
  - @vercel/build-utils@14.0.5

## 0.8.35

### Patch Changes

- Updated dependencies [13f81ac]
  - @vercel/build-utils@14.0.4

## 0.8.34

### Patch Changes

- Updated dependencies [d72826e]
  - @vercel/build-utils@14.0.3

## 0.8.33

### Patch Changes

- Updated dependencies [b7ec19b]
  - @vercel/build-utils@14.0.2

## 0.8.32

### Patch Changes

- 6d7fbfa: Bump all workspace packages to trigger a full publish from vercel-internal.
- Updated dependencies [6d7fbfa]
  - @vercel/build-utils@14.0.1
  - @vercel/static-config@3.4.1

## 0.8.31

### Patch Changes

- ce2eba4: Align entrypoint detection with the framework wrapper builders as a permissive union: framework-import-gated well-known filenames win over `package.json#main`, NestJS prefers `src/main`, `koa` is recognized, `outputDirectory` is searched first when configured, and error messages match the wrapper builders. Historical backends behaviors are kept where they accept more projects (`main` without a framework import, `main`/`src/main` filenames for all frameworks, fallthrough to the source tree when the output directory has no entrypoint).
- ce2eba4: Detect the entrypoint after the install and build commands run, matching the wrapper builders. Projects whose entrypoint is generated by the Build Command (e.g. `package.json#main` pointing into `dist/`) no longer fail with "no entrypoint found".
- 3586b18: Align TypeScript typecheck behavior with `@vercel/node`: discover tsconfig from the entrypoint, ignore diagnostics 6059/18002/18003, default `target` from the Node.js version, strip emit-oriented options, and prefer the user's `typescript` install.
- Updated dependencies [b747ab4]
- Updated dependencies [5c33351]
- Updated dependencies [5619873]
  - @vercel/build-utils@14.0.0

## 0.8.30

### Patch Changes

- Updated dependencies [a69c714]
- Updated dependencies [654e898]
  - @vercel/build-utils@13.36.3

## 0.8.29

### Patch Changes

- 57dec92: Fix output directory discovery after the build command: the `dist`/`build`/`output` fallback was unreachable dead code, and `outputDirectory` was only read from `config.outputDirectory`, missing `config.projectSettings.outputDirectory` (the key wrapper builders use).
- Updated dependencies [2c75803]
  - @vercel/build-utils@13.36.2

## 0.8.28

### Patch Changes

- Updated dependencies [17ee736]
  - @vercel/build-utils@13.36.1

## 0.8.27

### Patch Changes

- Updated dependencies [4502520]
  - @vercel/build-utils@13.36.0

## 0.8.26

### Patch Changes

- Updated dependencies [7dd4301]
  - @vercel/build-utils@13.35.0

## 0.8.25

### Patch Changes

- Updated dependencies [238543c]
  - @vercel/build-utils@13.34.0

## 0.8.24

### Patch Changes

- Updated dependencies [def07fc]
  - @vercel/build-utils@13.33.1

## 0.8.23

### Patch Changes

- Updated dependencies [607f0ef]
  - @vercel/build-utils@13.33.0

## 0.8.22

### Patch Changes

- Updated dependencies [7b30856]
  - @vercel/build-utils@13.32.3

## 0.8.21

### Patch Changes

- cbf22bf: Reject services that opt into the Edge Runtime. A service entrypoint exporting `config.runtime = 'edge'` (or `'experimental-edge'`) was previously ignored and silently built as a Node function; the build now fails with a clear `EDGE_RUNTIME_UNSUPPORTED_IN_SERVICES` error.

## 0.8.20

### Patch Changes

- Updated dependencies [6b49a17]
  - @vercel/build-utils@13.32.2

## 0.8.19

### Patch Changes

- 62a884e: Simplify isolated `services` and `experimentalServicesV2` runtime outputs by emitting their function at `index` instead of `_svc/<service-name>/index`.

## 0.8.18

### Patch Changes

- 8dc4702: Fix `vercel dev` for standalone Node servers, including projects without a `package.json`, and reuse the server process between requests.
- Updated dependencies [8dc4702]
  - @vercel/build-utils@13.32.1

## 0.8.17

### Patch Changes

- fdb6121: Fix build failure when `outputDirectory` is set to the project root (e.g. `.`). The builder no longer globs the working tree as build output in that case, avoiding tracing errors from package-manager symlinks in `node_modules`.
- Updated dependencies [9fb2976]
- Updated dependencies [186014d]
- Updated dependencies [cb0988f]
  - @vercel/build-utils@13.32.0

## 0.8.16

### Patch Changes

- Updated dependencies [2158ab6]
  - @vercel/build-utils@13.31.1

## 0.8.15

### Patch Changes

- Updated dependencies [8dec9ea]
- Updated dependencies [3afdb18]
- Updated dependencies [04f830c]
  - @vercel/build-utils@13.31.0

## 0.8.14

### Patch Changes

- c453e66: Trace CommonJS package entrypoints used by Rolldown shims so pnpm-symlinked dependencies are included in Node function output.

## 0.8.13

### Patch Changes

- 4421ad9: Allow the Node framework preset to work without a `package.json`. The `node`
  framework is now detected from a `server.*` entrypoint alone, and the
  `@vercel/backends` builder defaults the module format to ESM (`"module"`) when
  no `package.json` is present instead of erroring with "Unable to resolve format".

## 0.8.12

### Patch Changes

- 52f005f: Fix a `@vercel/backends` performance regression. Passing `stat`/`readlink`/`readFile` overrides to `nodeFileTrace` replaces @vercel/nft's internal `CachedFileSystem`, so repeated (mostly missing) path probes during module resolution became uncached syscalls that throw on every miss. The `stat`/`readlink` overrides are now only applied when there are in-memory rolldown output files to serve, and all fs overrides are memoized (including negative results) to restore nft's caching.
- 2d2aad9: Fix corruption of native addon (`.node`) and other binary files during file tracing. Traced files were read as UTF-8 strings, which mangled non-text bytes and caused runtime errors such as `ELF file's phentsize not the expected size` (e.g. with `argon2` on pnpm). Binary files are now preserved byte-for-byte.
- Updated dependencies [01e18e8]
  - @vercel/build-utils@13.30.0

## 0.8.11

### Patch Changes

- Updated dependencies [32a730e]
  - @vercel/build-utils@13.29.1

## 0.8.10

### Patch Changes

- Updated dependencies [8d8e871]
  - @vercel/build-utils@13.29.0

## 0.8.9

### Patch Changes

- Updated dependencies [4e849dd]
  - @vercel/build-utils@13.28.0

## 0.8.8

### Patch Changes

- Updated dependencies [c5eeb30]
- Updated dependencies [09c39af]
  - @vercel/build-utils@13.27.2

## 0.8.7

### Patch Changes

- aeb5bfa: Trace runtime dependencies from both TypeScript sources and rolldown output chunks. NFT picks the `require` vs `import` exports condition based on the parent file's parse result, so source-only tracing miscategorises packages whose conditional exports point at different files (e.g. `@planetscale/database` -> `dist/index.js` for `import`, `dist/cjs/index.js` for `require`). A CJS bundle that did `require('@planetscale/database')` at runtime would fail with `Cannot find module` because the CJS variant was never traced or uploaded.
- Updated dependencies [0a170fd]
  - @vercel/build-utils@13.27.1

## 0.8.6

### Patch Changes

- Updated dependencies [338cc35]
  - @vercel/build-utils@13.27.0

## 0.8.5

### Patch Changes

- Updated dependencies [3019788]
- Updated dependencies [fe893ec]
  - @vercel/build-utils@13.26.6

## 0.8.4

### Patch Changes

- Updated dependencies [1180675]
  - @vercel/build-utils@13.26.5

## 0.8.3

### Patch Changes

- ab0e5aa: Bump @vercel/nft to 1.10.0 and enable moduleSyncCatchall tracing in node, backends, and next builders.

## 0.8.2

### Patch Changes

- Updated dependencies [6495585]
  - @vercel/build-utils@13.26.4

## 0.8.1

### Patch Changes

- Updated dependencies [b66bd3e]
  - @vercel/build-utils@13.26.3

## 0.8.0

### Minor Changes

- e917989: Add cron host script and spawn helper for vc dev.

### Patch Changes

- Updated dependencies [647c1e8]
  - @vercel/build-utils@13.26.2

## 0.7.2

### Patch Changes

- Updated dependencies [fa25cb7]
- Updated dependencies [972cc84]
  - @vercel/build-utils@13.26.1

## 0.7.1

### Patch Changes

- Updated dependencies [bb61428]
- Updated dependencies [137e5d1]
  - @vercel/build-utils@13.26.0

## 0.7.0

### Minor Changes

- 0a691bf: Change getServiceCrons to async.
- fb0cb8d: Add normalized entrypoint detector for runtime builders.

### Patch Changes

- Updated dependencies [fb0cb8d]
- Updated dependencies [4fc110b]
  - @vercel/build-utils@13.25.0

## 0.6.0

### Minor Changes

- 9615277: Add exportName to js crons.

### Patch Changes

- Updated dependencies [d874af6]
  - @vercel/build-utils@13.24.0

## 0.5.0

### Minor Changes

- 22f77b9: Add project manifest to node builder.

### Patch Changes

- Updated dependencies [22f77b9]
- Updated dependencies [979d70a]
  - @vercel/build-utils@13.23.0

## 0.4.1

### Patch Changes

- Updated dependencies [f0d7d32]
  - @vercel/build-utils@13.22.1

## 0.4.0

### Minor Changes

- e53dd86: Add service type to project manifest.
- b4ada64: Implement scheduled jobs for JS/TS.

### Patch Changes

- ae20217: Upgrade to TypeScript 5.9
- Updated dependencies [e53dd86]
  - @vercel/build-utils@13.22.0

## 0.3.0

### Minor Changes

- c56f851: Upgrade to TypeScript 5.9

### Patch Changes

- Updated dependencies [c56f851]
  - @vercel/build-utils@13.21.0

## 0.2.0

### Minor Changes

- Add framework to package manifest for python and backends builders. ([#16072](https://github.com/vercel/vercel/pull/16072))

### Patch Changes

- Updated dependencies [[`2aa78415831fe89d1b21dd89704706bd1ad5e78d`](https://github.com/vercel/vercel/commit/2aa78415831fe89d1b21dd89704706bd1ad5e78d), [`2aa78415831fe89d1b21dd89704706bd1ad5e78d`](https://github.com/vercel/vercel/commit/2aa78415831fe89d1b21dd89704706bd1ad5e78d)]:
  - @vercel/build-utils@13.20.0

## 0.1.2

### Patch Changes

- Updated dependencies [[`c1866cf1add2107f91cae8292e38e4854bfe0aca`](https://github.com/vercel/vercel/commit/c1866cf1add2107f91cae8292e38e4854bfe0aca)]:
  - @vercel/build-utils@13.19.1

## 0.1.1

### Patch Changes

- Updated dependencies [[`93be6d188176cdd4451a6c62155f3ccd7dfa89e1`](https://github.com/vercel/vercel/commit/93be6d188176cdd4451a6c62155f3ccd7dfa89e1), [`0793b7d31e4ff21dd12ff727f2906be2fd63fe3e`](https://github.com/vercel/vercel/commit/0793b7d31e4ff21dd12ff727f2906be2fd63fe3e)]:
  - @vercel/build-utils@13.19.0

## 0.1.0

### Minor Changes

- Generate PROJECTMANIFEST in @vercel/backends for Node deployments. ([#15991](https://github.com/vercel/vercel/pull/15991))

### Patch Changes

- Updated dependencies [[`055f6239a4fe763b9f3b33cfbb5baa2e0e214767`](https://github.com/vercel/vercel/commit/055f6239a4fe763b9f3b33cfbb5baa2e0e214767)]:
  - @vercel/build-utils@13.18.0

## 0.0.64

### Patch Changes

- Updated dependencies [[`2a6344e205910dafc05cb74a80f98165d95322d7`](https://github.com/vercel/vercel/commit/2a6344e205910dafc05cb74a80f98165d95322d7)]:
  - @vercel/build-utils@13.17.2

## 0.0.63

### Patch Changes

- Typecheck deployment TypeScript via the compiler API (entry + import graph), deduplicate the cervel `typescript` module, and extend the turborepo fixture with a chained `tsconfig` for monorepo path resolution. ([#15980](https://github.com/vercel/vercel/pull/15980))

- Relax failures when we don't find an entrypoint for backends to maximize backwards compatibility ([#15980](https://github.com/vercel/vercel/pull/15980))

- Updated dependencies [[`5219572d21a2ba4b49cc1c27d244c1ff5d76c591`](https://github.com/vercel/vercel/commit/5219572d21a2ba4b49cc1c27d244c1ff5d76c591)]:
  - @vercel/build-utils@13.17.1

## 0.0.62

### Patch Changes

- Updated dependencies [[`44897297d569742e93725d71ca481803c9b0b9cc`](https://github.com/vercel/vercel/commit/44897297d569742e93725d71ca481803c9b0b9cc)]:
  - @vercel/build-utils@13.17.0

## 0.0.61

### Patch Changes

- Updated dependencies [[`86d1f5b3cbd520af2632d4a3d6a1f24557448c0e`](https://github.com/vercel/vercel/commit/86d1f5b3cbd520af2632d4a3d6a1f24557448c0e), [`1056be976b6ba9b42cc1e2ffe895d255ab6c9850`](https://github.com/vercel/vercel/commit/1056be976b6ba9b42cc1e2ffe895d255ab6c9850), [`c27eedaa1b0e3f6e3770b578f62e5463d82f06e0`](https://github.com/vercel/vercel/commit/c27eedaa1b0e3f6e3770b578f62e5463d82f06e0)]:
  - @vercel/build-utils@13.16.0

## 0.0.60

### Patch Changes

- Include the entrypoint path in the build complete log message. ([#15914](https://github.com/vercel/vercel/pull/15914))

- Updated dependencies [[`4e62f6c2204dd148643f86f140f0ae7995778017`](https://github.com/vercel/vercel/commit/4e62f6c2204dd148643f86f140f0ae7995778017), [`42a70e1e6318615bd420933f9cc978bed3a43936`](https://github.com/vercel/vercel/commit/42a70e1e6318615bd420933f9cc978bed3a43936)]:
  - @vercel/build-utils@13.15.0

## 0.0.59

### Patch Changes

- Updated dependencies [[`9b3ea340f23c1faad6d56c2a54d75bb2e77b0162`](https://github.com/vercel/vercel/commit/9b3ea340f23c1faad6d56c2a54d75bb2e77b0162)]:
  - @vercel/build-utils@13.14.2

## 0.0.58

### Patch Changes

- Updated dependencies [[`2e15ee828f14de4a849a462429ca03feab161174`](https://github.com/vercel/vercel/commit/2e15ee828f14de4a849a462429ca03feab161174), [`a31c84d1bda56a60da6d7bc6d611b0b18ba3bf57`](https://github.com/vercel/vercel/commit/a31c84d1bda56a60da6d7bc6d611b0b18ba3bf57)]:
  - @vercel/build-utils@13.14.1

## 0.0.57

### Patch Changes

- remove experimental flag on node preset ([#15628](https://github.com/vercel/vercel/pull/15628))

- Updated dependencies [[`42b6ff3113eb7ba5302b8469f8dd10070ecec6f0`](https://github.com/vercel/vercel/commit/42b6ff3113eb7ba5302b8469f8dd10070ecec6f0)]:
  - @vercel/build-utils@13.14.0

## 0.0.56

### Patch Changes

- Updated dependencies [[`a80217a9ed60d7b7f3e98537b0468cc5488078c1`](https://github.com/vercel/vercel/commit/a80217a9ed60d7b7f3e98537b0468cc5488078c1)]:
  - @vercel/build-utils@13.13.0

## 0.0.55

### Patch Changes

- Updated dependencies [[`c98a02d87276f41b1580b78d37f9f671fd9d1f12`](https://github.com/vercel/vercel/commit/c98a02d87276f41b1580b78d37f9f671fd9d1f12)]:
  - @vercel/build-utils@13.12.2

## 0.0.54

### Patch Changes

- Updated dependencies [[`6cb5c6e1216d7a0dbaa6f740875a36f1b7166900`](https://github.com/vercel/vercel/commit/6cb5c6e1216d7a0dbaa6f740875a36f1b7166900)]:
  - @vercel/build-utils@13.12.1

## 0.0.53

### Patch Changes

- Fix crash when a workspace dependency cannot be resolved by rolldown ([#15667](https://github.com/vercel/vercel/pull/15667))

- Updated dependencies [[`3427149c3751192b54bb4fad9d3b50f171a28666`](https://github.com/vercel/vercel/commit/3427149c3751192b54bb4fad9d3b50f171a28666)]:
  - @vercel/build-utils@13.12.0

## 0.0.52

### Patch Changes

- Updated dependencies [[`a54b8f246ac6b43ac8f1674093402e3fe145fd64`](https://github.com/vercel/vercel/commit/a54b8f246ac6b43ac8f1674093402e3fe145fd64)]:
  - @vercel/build-utils@13.11.0

## 0.0.51

### Patch Changes

- Bump @vercel/nft to 1.5.0 ([#15683](https://github.com/vercel/vercel/pull/15683))

- Updated dependencies [[`4839214ae9cbcc95d448429bf93133e58284e03f`](https://github.com/vercel/vercel/commit/4839214ae9cbcc95d448429bf93133e58284e03f), [`ece813e0a9a75e3ad262817f00050c62f5ad67eb`](https://github.com/vercel/vercel/commit/ece813e0a9a75e3ad262817f00050c62f5ad67eb), [`d7107d025500d6be305895dfd5cd89d87e6eb9f0`](https://github.com/vercel/vercel/commit/d7107d025500d6be305895dfd5cd89d87e6eb9f0), [`25a6a2daa46baba6e8d7dec90eb49213b8150b8c`](https://github.com/vercel/vercel/commit/25a6a2daa46baba6e8d7dec90eb49213b8150b8c)]:
  - @vercel/build-utils@13.10.0

## 0.0.50

### Patch Changes

- Updated dependencies [[`e5564b684ee40dd60f745327ef206bbe58a5191a`](https://github.com/vercel/vercel/commit/e5564b684ee40dd60f745327ef206bbe58a5191a)]:
  - @vercel/build-utils@13.9.0

## 0.0.49

### Patch Changes

- Update @vercel/nft to 1.4.0 across packages ([#15626](https://github.com/vercel/vercel/pull/15626))

## 0.0.48

### Patch Changes

- Updated dependencies [[`761dd2d91fd2d21f5cb99ece4539c257c83ef3bf`](https://github.com/vercel/vercel/commit/761dd2d91fd2d21f5cb99ece4539c257c83ef3bf)]:
  - @vercel/build-utils@13.8.2

## 0.0.47

### Patch Changes

- Strip service route prefixes in experimental backends builds before requests reach the Node app. ([#15571](https://github.com/vercel/vercel/pull/15571))

- Switch "node" framework preset to use @vercel/backends ([#15248](https://github.com/vercel/vercel/pull/15248))

  Fix services-mode internal function output aliasing to use slashless `_svc/*` output keys so Node service routes can resolve their Lambda targets.

## 0.0.46

### Patch Changes

- Updated dependencies []:
  - @vercel/build-utils@13.8.1

## 0.0.45

### Patch Changes

- Updated dependencies [[`b5542a65e3f1b0e1d1a4b93b89ef7b14d1abfab6`](https://github.com/vercel/vercel/commit/b5542a65e3f1b0e1d1a4b93b89ef7b14d1abfab6), [`8a3558f680d592b4ea47ac7e48c99145d6368941`](https://github.com/vercel/vercel/commit/8a3558f680d592b4ea47ac7e48c99145d6368941)]:
  - @vercel/build-utils@13.8.0

## 0.0.44

### Patch Changes

- Updated dependencies []:
  - @vercel/build-utils@13.7.2

## 0.0.43

### Patch Changes

- Updated dependencies [[`768300b7bfb247613908984d8d86974434ee5473`](https://github.com/vercel/vercel/commit/768300b7bfb247613908984d8d86974434ee5473)]:
  - @vercel/build-utils@13.7.1

## 0.0.42

### Patch Changes

- Updated dependencies [[`83e804013528fc54de31082960ae31f58339bd71`](https://github.com/vercel/vercel/commit/83e804013528fc54de31082960ae31f58339bd71), [`921314f958c4ec85adb09e020310a5becb7f866c`](https://github.com/vercel/vercel/commit/921314f958c4ec85adb09e020310a5becb7f866c)]:
  - @vercel/build-utils@13.7.0

## 0.0.41

### Patch Changes

- Updated dependencies []:
  - @vercel/build-utils@13.6.3

## 0.0.40

### Patch Changes

- Updated dependencies [[`9721f4948a72d273f792c54f5393aa50ac279209`](https://github.com/vercel/vercel/commit/9721f4948a72d273f792c54f5393aa50ac279209)]:
  - @vercel/build-utils@13.6.2

## 0.0.39

### Patch Changes

- Updated dependencies []:
  - @vercel/build-utils@13.6.1

## 0.0.38

### Patch Changes

- Support function overrides in backends builder ([#15214](https://github.com/vercel/vercel/pull/15214))

- Updated dependencies [[`2db57840669ca2fa8dadf492bd38c21bf9e3cfeb`](https://github.com/vercel/vercel/commit/2db57840669ca2fa8dadf492bd38c21bf9e3cfeb), [`0d42acfd22e51e51cb0e4a5aea7c19f3886ed496`](https://github.com/vercel/vercel/commit/0d42acfd22e51e51cb0e4a5aea7c19f3886ed496), [`8404a7315260851495d708f1c7c6e870d7ffa007`](https://github.com/vercel/vercel/commit/8404a7315260851495d708f1c7c6e870d7ffa007), [`b3a96cc4f276ce8d16c695eabd499d3a17e73aa8`](https://github.com/vercel/vercel/commit/b3a96cc4f276ce8d16c695eabd499d3a17e73aa8), [`9a6358529f0737415110cf03d626dc9ee8e99126`](https://github.com/vercel/vercel/commit/9a6358529f0737415110cf03d626dc9ee8e99126)]:
  - @vercel/build-utils@13.6.0

## 0.0.37

### Patch Changes

- Updated dependencies [[`cb79f6f8080fddd3673a8911566085e0265b060b`](https://github.com/vercel/vercel/commit/cb79f6f8080fddd3673a8911566085e0265b060b)]:
  - @vercel/build-utils@13.5.0

## 0.0.36

### Patch Changes

- Updated dependencies [[`09b3540742ac86b768de9775929fef1ef36db412`](https://github.com/vercel/vercel/commit/09b3540742ac86b768de9775929fef1ef36db412)]:
  - @vercel/build-utils@13.4.3

## 0.0.35

### Patch Changes

- Updated dependencies []:
  - @vercel/build-utils@13.4.2

## 0.0.34

### Patch Changes

- Updated dependencies [[`e7685ebeba19b30ae6549860aa8fcd07ba49a6d0`](https://github.com/vercel/vercel/commit/e7685ebeba19b30ae6549860aa8fcd07ba49a6d0)]:
  - @vercel/build-utils@13.4.1

## 0.0.33

### Patch Changes

- Updated dependencies [[`8f2c79045858cd41fa89522ee13f2ce5d6c81be1`](https://github.com/vercel/vercel/commit/8f2c79045858cd41fa89522ee13f2ce5d6c81be1), [`2686071de8e17161babea397fcd12226de8ecce9`](https://github.com/vercel/vercel/commit/2686071de8e17161babea397fcd12226de8ecce9), [`2b9147bd5678dd9c6b4710aa5c1e8388f993898c`](https://github.com/vercel/vercel/commit/2b9147bd5678dd9c6b4710aa5c1e8388f993898c)]:
  - @vercel/build-utils@13.4.0

## 0.0.32

### Patch Changes

- Updated dependencies [[`012a8e410d09d9a5dcf060b30b4b24b08500823d`](https://github.com/vercel/vercel/commit/012a8e410d09d9a5dcf060b30b4b24b08500823d)]:
  - @vercel/build-utils@13.3.5

## 0.0.31

### Patch Changes

- Add exclude/include support for backends builder ([#14950](https://github.com/vercel/vercel/pull/14950))

- Ignore bun builtins ([#14950](https://github.com/vercel/vercel/pull/14950))

- Updated dependencies [[`45963f54f26a3e54df58a3b6a30e383de4094dd1`](https://github.com/vercel/vercel/commit/45963f54f26a3e54df58a3b6a30e383de4094dd1), [`87ff85b1277d84021bc83aec6fc97021d3fdab9d`](https://github.com/vercel/vercel/commit/87ff85b1277d84021bc83aec6fc97021d3fdab9d)]:
  - @vercel/build-utils@13.3.4

## 0.0.30

### Patch Changes

- [backends] Re-add bun support ([#14916](https://github.com/vercel/vercel/pull/14916))

- Updated dependencies []:
  - @vercel/build-utils@13.3.3

## 0.0.29

### Patch Changes

- Updated dependencies [[`fc357e11cb4b00ab8ec413a0ea3586a87e733f0e`](https://github.com/vercel/vercel/commit/fc357e11cb4b00ab8ec413a0ea3586a87e733f0e), [`ff320caa5c8a0857aad0b989699207a6a703256f`](https://github.com/vercel/vercel/commit/ff320caa5c8a0857aad0b989699207a6a703256f)]:
  - @vercel/build-utils@13.3.2

## 0.0.28

### Patch Changes

- [backends]: Improve cjs interop in monorepos ([#14846](https://github.com/vercel/vercel/pull/14846))

- Updated dependencies [[`f45189244c2ca28083b0077532be4e2d9945faf0`](https://github.com/vercel/vercel/commit/f45189244c2ca28083b0077532be4e2d9945faf0)]:
  - @vercel/build-utils@13.3.1

## 0.0.27

### Patch Changes

- Updated dependencies [[`3ee91bd6782888e626486c706dcba65fd51ba0e5`](https://github.com/vercel/vercel/commit/3ee91bd6782888e626486c706dcba65fd51ba0e5), [`ce9208286ed6d29d6764ea4d290680ad98e65d22`](https://github.com/vercel/vercel/commit/ce9208286ed6d29d6764ea4d290680ad98e65d22)]:
  - @vercel/build-utils@13.3.0

## 0.0.26

### Patch Changes

- Updated dependencies [[`4500f1f482cdc19e0904be3b0e5922ceffc6de62`](https://github.com/vercel/vercel/commit/4500f1f482cdc19e0904be3b0e5922ceffc6de62), [`6d87d02723d4385ed1d08bb855fcc43f9466a984`](https://github.com/vercel/vercel/commit/6d87d02723d4385ed1d08bb855fcc43f9466a984)]:
  - @vercel/build-utils@13.2.17

## 0.0.25

### Patch Changes

- Improve handling of cjs/esm interop during imports ([#14798](https://github.com/vercel/vercel/pull/14798))

## 0.0.24

### Patch Changes

- Improve handling of cjs/esm interop during imports ([#14730](https://github.com/vercel/vercel/pull/14730))

- Updated dependencies [[`3df0f7787542be38aa74f3ccfa744a724a6dde80`](https://github.com/vercel/vercel/commit/3df0f7787542be38aa74f3ccfa744a724a6dde80)]:
  - @vercel/cervel@0.0.11
  - @vercel/introspection@0.0.10

## 0.0.23

### Patch Changes

- Add tracing for backends builder usage ([#14671](https://github.com/vercel/vercel/pull/14671))

- Updated dependencies [[`6782a7a16c33dd56873a78a687f0ab4870466fc7`](https://github.com/vercel/vercel/commit/6782a7a16c33dd56873a78a687f0ab4870466fc7), [`31a5321f0914f09236d1100c962dfeb201885302`](https://github.com/vercel/vercel/commit/31a5321f0914f09236d1100c962dfeb201885302), [`8e4b946e795ae36f7b9984edbc5d8cd4887e6fc4`](https://github.com/vercel/vercel/commit/8e4b946e795ae36f7b9984edbc5d8cd4887e6fc4)]:
  - @vercel/introspection@0.0.10
  - @vercel/cervel@0.0.10

## 0.0.22

### Patch Changes

- - Parrallelize NFT and introspection steps ([#14619](https://github.com/vercel/vercel/pull/14619))
  - Increase timeout to 8 seconds. It's taking up to 5 seconds for a large app we have been testing with
  - Add more debug logs to introspection process
- Updated dependencies [[`2763c6ce1c5e0181eb97817bb79d793c7ad13a19`](https://github.com/vercel/vercel/commit/2763c6ce1c5e0181eb97817bb79d793c7ad13a19)]:
  - @vercel/introspection@0.0.9

## 0.0.21

### Patch Changes

- Remove getSpawnOptions ([#14604](https://github.com/vercel/vercel/pull/14604))

- Updated dependencies []:
  - @vercel/introspection@0.0.8

## 0.0.20

### Patch Changes

- Replace getNodeVersion with getRuntimeNodeVersion ([#14600](https://github.com/vercel/vercel/pull/14600))

- Updated dependencies []:
  - @vercel/introspection@0.0.8

## 0.0.19

### Patch Changes

- Remove unnecessary dependency ([#14564](https://github.com/vercel/vercel/pull/14564))

- Cleanup esbuild and rolldown dependencies ([#14577](https://github.com/vercel/vercel/pull/14577))

- Ensure internal build step runs if a build script is missing ([#14564](https://github.com/vercel/vercel/pull/14564))

- Updated dependencies [[`239b4181e311b43cdd705376c27e83466295be2f`](https://github.com/vercel/vercel/commit/239b4181e311b43cdd705376c27e83466295be2f), [`6d3c5b66324221f33290022897674af54461333e`](https://github.com/vercel/vercel/commit/6d3c5b66324221f33290022897674af54461333e)]:
  - @vercel/cervel@0.0.9
  - @vercel/introspection@0.0.8

## 0.0.18

### Patch Changes

- Updated dependencies [[`65d137b939883f468712f61570f6e6182fd39b27`](https://github.com/vercel/vercel/commit/65d137b939883f468712f61570f6e6182fd39b27)]:
  - @vercel/introspection@0.0.8
  - @vercel/cervel@0.0.8

## 0.0.17

### Patch Changes

- Upgrade rolldown ([#14446](https://github.com/vercel/vercel/pull/14446))

- Updated dependencies [[`bc36a99aac6d9400ad158890e54a4e9f7a49d91d`](https://github.com/vercel/vercel/commit/bc36a99aac6d9400ad158890e54a4e9f7a49d91d)]:
  - @vercel/cervel@0.0.7
  - @vercel/introspection@0.0.7

## 0.0.16

### Patch Changes

- Updated dependencies [[`d6d8776c54836244dc8e1c0fc3b1f884fced98a8`](https://github.com/vercel/vercel/commit/d6d8776c54836244dc8e1c0fc3b1f884fced98a8)]:
  - @vercel/introspection@0.0.7

## 0.0.15

### Patch Changes

- Use `workspace:*` for workspace dependencies ([#14396](https://github.com/vercel/vercel/pull/14396))

- Updated dependencies [[`6bdbf9e170507a973a53bd881c8c7ecbaa3a930c`](https://github.com/vercel/vercel/commit/6bdbf9e170507a973a53bd881c8c7ecbaa3a930c), [`2c0cdad76930441f92efedcc27a15eb22a2509a3`](https://github.com/vercel/vercel/commit/2c0cdad76930441f92efedcc27a15eb22a2509a3)]:
  - @vercel/introspection@0.0.6

## 0.0.14

### Patch Changes

- Bump NFT dependency ([#14373](https://github.com/vercel/vercel/pull/14373))

- Updated dependencies [[`f9b8fb23d1d2f873c5c3a0534b12d1e463689bb6`](https://github.com/vercel/vercel/commit/f9b8fb23d1d2f873c5c3a0534b12d1e463689bb6)]:
  - @vercel/introspection@0.0.5

## 0.0.13

### Patch Changes

- Disables auto instrumentation when the app has manual instrumentation setup ([#14345](https://github.com/vercel/vercel/pull/14345))

- Updated dependencies []:
  - @vercel/introspection@0.0.4

## 0.0.12

### Patch Changes

- Update NFT dependency ([#14357](https://github.com/vercel/vercel/pull/14357))

- Updated dependencies [[`e2b3a0b0a939f09d8fdefc8d493733defac4997a`](https://github.com/vercel/vercel/commit/e2b3a0b0a939f09d8fdefc8d493733defac4997a)]:
  - @vercel/introspection@0.0.4

## 0.0.11

### Patch Changes

- Updated dependencies [[`a9340f6f5022eed96d1e42344b5bb67f1239ca41`](https://github.com/vercel/vercel/commit/a9340f6f5022eed96d1e42344b5bb67f1239ca41)]:
  - @vercel/introspection@0.0.3

## 0.0.10

### Patch Changes

- Add bun detection for experimental backends ([#14311](https://github.com/vercel/vercel/pull/14311))

- Updated dependencies [[`10de9d8d6ebdef57f4b0ca7dabc277651b317d7c`](https://github.com/vercel/vercel/commit/10de9d8d6ebdef57f4b0ca7dabc277651b317d7c)]:
  - @vercel/cervel@0.0.6
  - @vercel/introspection@0.0.2

## 0.0.9

### Patch Changes

- Updated dependencies [[`06a9b9a8281fa327e9f04a689d512f09eb85201d`](https://github.com/vercel/vercel/commit/06a9b9a8281fa327e9f04a689d512f09eb85201d)]:
  - @vercel/cervel@0.0.5
  - @vercel/introspection@0.0.2

## 0.0.8

### Patch Changes

- Fix build issue with experimental backends builder ([#14281](https://github.com/vercel/vercel/pull/14281))

- Updated dependencies [[`cf1183cb80e407238af2dd2a8d5e605f621c5d91`](https://github.com/vercel/vercel/commit/cf1183cb80e407238af2dd2a8d5e605f621c5d91)]:
  - @vercel/cervel@0.0.4
  - @vercel/introspection@0.0.2

## 0.0.7

### Patch Changes

- Revert "Remove getSpawnOptions" ([#14261](https://github.com/vercel/vercel/pull/14261))

## 0.0.6

### Patch Changes

- Pull introspection module out of backends for external use ([#14210](https://github.com/vercel/vercel/pull/14210))

- Updated dependencies [[`62651e302de8c2913b658b5cfd5c9e1dd192a03c`](https://github.com/vercel/vercel/commit/62651e302de8c2913b658b5cfd5c9e1dd192a03c)]:
  - @vercel/introspection@0.0.2

## 0.0.5

### Patch Changes

- Remove getSpawnOptions ([#14176](https://github.com/vercel/vercel/pull/14176))

## 0.0.4

### Patch Changes

- Move tsdown to dev dep ([#14157](https://github.com/vercel/vercel/pull/14157))

- Updated dependencies [[`2de7ca658769b3d4d3c38c5194bb75a63bd895a4`](https://github.com/vercel/vercel/commit/2de7ca658769b3d4d3c38c5194bb75a63bd895a4)]:
  - @vercel/cervel@0.0.3

## 0.0.3

### Patch Changes

- Fix dependency ([#14148](https://github.com/vercel/vercel/pull/14148))

- Support sub-apps for Hono's experimental o11y ([#14148](https://github.com/vercel/vercel/pull/14148))

## 0.0.2

### Patch Changes

- Replace experimental builders for Express and Hono with a @vercel/backends package ([#14065](https://github.com/vercel/vercel/pull/14065))

- Updated dependencies [[`c6cf33d7db28f858d7e34d08ec871a28423ded2a`](https://github.com/vercel/vercel/commit/c6cf33d7db28f858d7e34d08ec871a28423ded2a), [`c6cf33d7db28f858d7e34d08ec871a28423ded2a`](https://github.com/vercel/vercel/commit/c6cf33d7db28f858d7e34d08ec871a28423ded2a)]:
  - @vercel/cervel@0.0.2
