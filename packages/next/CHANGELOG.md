# @vercel/next

## 40.0.0

### Patch Changes

- 22e53a8: Parallelize GitHub Actions E2E test suites across and within runners:

  - Harden `test/lib/deployment/` helpers: isolate failure page dumps to unique temp files, coalesce token refresh requests, and add jittered HTTP 429 `Retry-After` backoff for Vercel API requests. Project names stay the fixture directory basename so deployments keep using the existing e2e projects.
  - Add shared `vitest.e2e.config.mts` (`maxWorkers: 4`, `maxConcurrency: 8`, overridable via `E2E_MAX_WORKERS` / `E2E_MAX_CONCURRENCY`) for I/O-bound remote deployment suites and convert `@vercel/build-utils` and `@vercel/remix-builder` deployment loops to `it.concurrent`.
  - Split monolithic `internals/cli-core` `test/build-integration/index.test.ts` into 5 thematic test files (7 total) and split `test/dev/integration-{1..9}.test.ts` into 21 balanced files (23 total).
  - Expand and stripe fixture groups in `@vercel/python`, `@vercel/static-build`, `@vercel/container`, `@vercel-internals/service-topology`, `@vercel/node`, `@vercel/go`, and `@vercel/rust`, and shard `test-e2e-artifacts` suites (`examples`, `@vercel/container`, `@vercel-internals/service-topology`, `@vercel/rust`) via Vitest `--shard` in `utils/chunk-tests.js`.
  - Start `@vercel/next` builder shards first in the artifact matrix (capped at 75 parallel jobs), and pack Windows `test-build-integration` files into at most 4 jobs per Node version.

- 2ec8f0e: Update `@next-community/adapter-vercel` to `0.1.0-beta.46` to support `htmlLimitedBots` regexes up to 5,120 UTF-8 bytes with Cache Components and reduce filesystem calls when writing build outputs.
- Updated dependencies [6cbbf06]
- Updated dependencies [b4fd1ec]
- Updated dependencies [475b4f2]
- Updated dependencies [22e53a8]
- Updated dependencies [75c70c6]
  - @vercel/container@36.0.0
  - @vercel/build-utils@15.14.0

## 39.0.0

### Patch Changes

- 9e10186: Bump `@vercel/nft` to 1.11.2, which depends on `glob` 14. `glob` 13 is deprecated, so installing the CLI printed a deprecation warning.
- Updated dependencies [a5dd3aa]
- Updated dependencies [dcc9399]
  - @vercel/build-utils@15.13.0
  - @vercel/container@35.0.0

## 38.0.1

### Patch Changes

- 1b9ed7d: Skip the custom install command in `@vercel/next` when `vc build` already ran the same command in the same directory before it compiled a `vercel.ts` config file. `vc build` now records that command in `VERCEL_INSTALL_COMPLETED_COMMAND` and `VERCEL_INSTALL_COMPLETED_COMMAND_CWD`. A different install command still runs.
- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.
- Updated dependencies [3773fab]
- Updated dependencies [f3f8833]
- Updated dependencies [9e9c9e6]
  - @vercel/container@34.1.0
  - @vercel/build-utils@15.12.1

## 38.0.0

### Patch Changes

- 247d749: Next.js Go routes and middleware now ignore `publishContainerImages` in `vercel.json`. They export an OCI layout when `VERCEL_CONTAINER_OCI_LAYOUT=1` and otherwise publish to Vercel Container Registry. Dockerfile builds are unchanged.
- a93080c: Preserve project registry settings when configuring npm authentication and restore `.npmrc` even when an install or build command fails.
- Updated dependencies [247d749]
- Updated dependencies [ffcf491]
  - @vercel/build-utils@15.12.0
  - @vercel/container@34.0.0

## 37.0.0

### Patch Changes

- 55cde0d: Update `@next-community/adapter-vercel` to `0.1.0-beta.45`, which fixes builds that failed with "Source and destination must not be the same" when Next.js lists the same output more than once, as it does for the default locale's error pages of an app with i18n.
- Updated dependencies [683841a]
  - @vercel/build-utils@15.11.0
  - @vercel/container@33.0.0

## 36.0.0

### Minor Changes

- bfbd4ee: `publishContainerImages` in `vercel.json` (top-level, `services.<name>`, and `builds[].config`) now also pushes the container images of Next.js `route.go` handlers to Vercel Container Registry when OCI layout output is enabled.

### Patch Changes

- 615a445: Package Next.js Go middleware (`proxy.go`) as a prebuilt container on Hive, just like Go route handlers.
- e857472: Update `@next-community/adapter-vercel` to `0.1.0-beta.44`, which hard-links static files and prerender fallbacks into the output directory instead of copying them.
- Updated dependencies [be58945]
- Updated dependencies [0643be3]
- Updated dependencies [bfbd4ee]
- Updated dependencies [b0e7468]
  - @vercel/build-utils@15.10.0
  - @vercel/container@32.0.0

## 35.0.1

### Patch Changes

- c0f95d4: The Go build cache for Next.js builds now lives in a per-account directory under the system temp dir created with owner-only permissions, and a cache directory that is a symlink or owned by another account is refused instead of used.
- 5de3cb3: Update `@next-community/adapter-vercel` to `0.1.0-beta.43`, which warns during builds with Cache Components when an `htmlLimitedBots` regex exceeds the 4,096 UTF-8 byte limit for Vercel's deployment matcher.
  - @vercel/container@31.0.0

## 35.0.0

### Patch Changes

- d4d8d04: Mark where installing dependencies and building start in the build log when the build container sets `VERCEL_BUILD_STEP_MARKERS=1`, so it can split the log into steps.
- Updated dependencies [d4d8d04]
- Updated dependencies [c044794]
- Updated dependencies [0feef18]
  - @vercel/build-utils@15.9.0
  - @vercel/container@31.0.0

## 34.0.0

### Patch Changes

- 12cfca2: The fallback Go toolchain download now lands in a per-account cache under `XDG_CACHE_HOME` (default `~/.cache`) created with owner-only permissions, instead of a predictable directory in the system temp dir. A cache directory that is a symlink or owned by another account is refused, and downloaded compilers are run by absolute path.
- Updated dependencies [a2c81d5]
- Updated dependencies [3f46208]
- Updated dependencies [12cfca2]
- Updated dependencies [fe950dd]
  - @vercel/build-utils@15.8.0
  - @vercel/container@30.0.0

## 33.0.1

### Patch Changes

- fbe7652: Update the Next.js Go adapter test fixture to use `package route`.
- f1b8364: Honor `VERCEL_CONTAINER_OCI_LAYOUT=1` when packaging Next.js Go route handlers. Builds without the flag continue to push images to the registry.
- Updated dependencies [e2bca18]
  - @vercel/container@29.1.0

## 33.0.0

### Patch Changes

- f7a7529: Update `@next-community/adapter-vercel` to `0.1.0-beta.42`. The HTML-limited bot policy and method-based prerender bypass rules no longer need the `VERCEL_NEXT_ADAPTER_PRERENDER_BYPASS_POLICIES` build environment opt-in, and `htmlLimitedBots` regexes up to 4,096 UTF-8 bytes are allowed in `afterCacheBypass`.
- Updated dependencies [4f832e2]
- Updated dependencies [04322ca]
- Updated dependencies [634ff5b]
- Updated dependencies [6b2ff2e]
  - @vercel/build-utils@15.7.0
  - @vercel/container@29.0.0

## 32.0.0

### Patch Changes

- e3cc0b2: Package Next.js Go route handlers as container images. The Go packager now uses protocol version 2: the adapter passes each Go output's type to `prepareGoFunction`, which builds a container image for a route handler with `@vercel/container`'s `ExecutableImageBuilder` and returns it, so the adapter writes a container function. Routes compiled into the same executable share one image. Images are pushed to the Vercel Container Registry; OCI layout output stays off until the CLI can deploy it. Go middleware (`proxy.go`) stays an executable function behind the IPC proxy until the platform can serve container functions as middleware.
- Updated dependencies [48e2a4d]
- Updated dependencies [62b4c1a]
- Updated dependencies [0572bb0]
- Updated dependencies [86416bb]
- Updated dependencies [cd35f6a]
- Updated dependencies [5bb1bbf]
- Updated dependencies [f64d637]
- Updated dependencies [e171f62]
  - @vercel/container@28.0.0
  - @vercel/build-utils@15.6.0

## 31.0.2

### Patch Changes

- 81a3f12: Update the Next.js adapter to `0.1.0-beta.40`.

## 31.0.1

### Patch Changes

- d6cf868: Update the Next.js adapter to `0.1.0-beta.39`.

## 31.0.0

### Patch Changes

- 200bff2: Add support for `functions[glob].perimeter` in `vercel.json` and preserve it in function build output.

  ```json
  {
    "functions": {
      "api/private/*.js": {
        "perimeter": "pmtr_0123456789abcdefghijklmnopqr"
      }
    }
  }
  ```

  Functions without a perimeter keep their existing behavior.

  Keep functions with different perimeters in separate CLI bundles, including when bundling is forced.

- Updated dependencies [200bff2]
- Updated dependencies [a35a659]
- Updated dependencies [88289f2]
  - @vercel/build-utils@15.5.0

## 30.1.0

### Minor Changes

- 0204705: Prepare the Go toolchain, dependencies, and caches for proxy.go applications, including applications without Go route handlers.

### Patch Changes

- ec6c082: Update Next.js adapter to 0.1.0-beta.38
- Updated dependencies [f32d550]
  - @vercel/build-utils@15.4.2

## 30.0.1

### Patch Changes

- Updated dependencies [5101269]
- Updated dependencies [9d50eb8]
- Updated dependencies [160d952]
  - @vercel/build-utils@15.4.1

## 30.0.0

### Patch Changes

- 9d7000b: Copy `@vercel/otel` from the build image to `.vercel/otel/` once before `next build` when default tracing is enabled, so the adapter doesn't copy it in every build worker.
- aaceb12: Update Next.js adapter to 0.0.1-beta.37
- Updated dependencies [4a4ac86]
- Updated dependencies [d92b1fb]
- Updated dependencies [598ca10]
  - @vercel/build-utils@15.4.0

## 29.1.0

### Minor Changes

- 06baad2: Add experimental packaging for precompiled Go App Router HTTP server outputs on the Next.js Adapter path. Go outputs deploy as separate executable functions alongside existing Node.js functions. Compilation remains owned by Next.js; Go route bundling and guaranteed post-response work are not supported.

  Omit generated Next.js route-parameter queries for Go handlers that parse the request pathname directly.

  Use Next.js's public Go output types and resolve App Router source directories independently of the Node launcher.

  Use the released `@next-community/adapter-vercel@0.0.1-beta.36` instead of a temporary distribution patch.

### Patch Changes

- 06baad2: Add a `@vercel/go/dist/toolchain` entry with the Go toolchain and cache helpers, built separately from the Go builder. `@vercel/next` now bundles these helpers from source instead of the whole Go builder. Download Go toolchains with Node's built-in `fetch` instead of `node-fetch`, which nearly halves the size of the bundled Go builder.
- 06baad2: Expose Go toolchain helpers from `@vercel/go` for Next.js adapter builds without changing the standalone Go cache hook. Prepare Go route dependencies before offline Next.js adapter compilation, and persist module and build caches through the Next.js builder cache lifecycle.
- 06baad2: Preserve Go build-cache entry ages across adapter cache restoration and exclude entries removed by Go from later snapshots.

  Discard corrupt Go build-cache archives and rebuild the cache without failing the build.

- 06baad2: Materialize the Next.js Go SDK and module cache before compiler probes so cold and restored builds use the same physical project-local paths.

  Use the actual `go.exe` executable path for prepared Windows toolchains.

## 29.0.0

### Patch Changes

- 096e847: Update Next.js adapter to 0.0.1-beta.36
- e9320e2: Accept the keyless `method` rule in `experimentalBypassFor`.

  ```ts
  experimentalBypassFor: [{ type: 'method', value: 'POST' }];
  ```

  Like `host`, a `method` rule matches its `value` against the request itself and
  takes no `key`. The proxy already honors it, which lets Next.js replace the
  `next-action` / `content-type` header pair it emits for Server Actions with a
  single method rule. `PrerenderExperimentalBypassFor` extends the existing bypass
  rules with method matching while route `HasField` conditions stay unchanged.
  Method rules must define a `value`; omitted or `undefined` values are rejected.

- Updated dependencies [a995013]
- Updated dependencies [e29c83e]
- Updated dependencies [e9320e2]
- Updated dependencies [ffeca14]
- Updated dependencies [a7f771b]
  - @vercel/build-utils@15.3.0

## 28.0.1

### Patch Changes

- 34bb1e3: Update Next.js adapter to 0.0.1-beta.35
- Updated dependencies [8e49a01]
  - @vercel/build-utils@15.2.1

## 28.0.0

### Patch Changes

- Updated dependencies [cd2647b]
  - @vercel/build-utils@15.2.0

## 27.0.1

### Patch Changes

- Updated dependencies [11a7991]
  - @vercel/build-utils@15.1.1

## 27.0.0

### Patch Changes

- Updated dependencies [5f55ccc]
- Updated dependencies [d0629bd]
  - @vercel/build-utils@15.1.0

## 26.0.2

### Patch Changes

- 2f0edaf: Report the runtime preset for services without a framework.
- Updated dependencies [2f0edaf]
  - @vercel/build-utils@15.0.2

## 26.0.1

### Patch Changes

- Updated dependencies [1a379a3]
  - @vercel/build-utils@15.0.1

## 26.0.0

### Patch Changes

- Updated dependencies [9b1b587]
- Updated dependencies [fec2df1]
- Updated dependencies [d123652]
  - @vercel/build-utils@15.0.0

## 25.0.0

### Patch Changes

- Updated dependencies [9abaa6d]
- Updated dependencies [179d4ab]
- Updated dependencies [d39dd61]
- Updated dependencies [5aa1b58]
  - @vercel/build-utils@14.23.0

## 24.0.0

### Patch Changes

- Updated dependencies [a19979c]
- Updated dependencies [a2e9f5d]
  - @vercel/build-utils@14.22.0

## 23.0.3

### Patch Changes

- Updated dependencies [bb42e81]
  - @vercel/build-utils@14.21.3

## 23.0.2

### Patch Changes

- Updated dependencies [cd68435]
  - @vercel/build-utils@14.21.2

## 23.0.1

### Patch Changes

- Updated dependencies [1336097]
  - @vercel/build-utils@14.21.1

## 23.0.0

### Patch Changes

- Updated dependencies [24a7e04]
- Updated dependencies [7e396f7]
  - @vercel/build-utils@14.21.0

## 22.0.1

### Patch Changes

- Updated dependencies [42cc083]
  - @vercel/build-utils@14.20.1

## 22.0.0

### Patch Changes

- Updated dependencies [e041037]
  - @vercel/build-utils@14.20.0

## 21.0.0

### Patch Changes

- Updated dependencies [e58b37a]
  - @vercel/build-utils@14.19.0

## 20.0.1

### Patch Changes

- d2ac1cc: Reject immutable static assets in Next.js static export builds when not using the adapter.

## 20.0.0

### Patch Changes

- Updated dependencies [94f6cea]
- Updated dependencies [3eeaad5]
- Updated dependencies [8ac5320]
  - @vercel/build-utils@14.18.0

## 19.0.0

### Patch Changes

- Updated dependencies [28a7ab7]
- Updated dependencies [28a7ab7]
  - @vercel/build-utils@14.17.0

## 18.0.0

### Patch Changes

- Updated dependencies [20c5940]
  - @vercel/build-utils@14.16.0

## 17.0.0

### Patch Changes

- Updated dependencies [a7ef28c]
  - @vercel/build-utils@14.15.0

## 16.0.0

### Patch Changes

- f5ba1b7: Preserve function affinity when building grouped Next.js functions.
- Updated dependencies [deb48cd]
  - @vercel/build-utils@14.14.0

## 15.0.2

### Patch Changes

- Updated dependencies [ff3d2f7]
  - @vercel/build-utils@14.13.2

## 15.0.1

### Patch Changes

- Updated dependencies [5082546]
  - @vercel/build-utils@14.13.1

## 15.0.0

### Patch Changes

- Updated dependencies [34b2c8e]
  - @vercel/build-utils@14.13.0

## 14.0.0

### Patch Changes

- Updated dependencies [6e68e60]
  - @vercel/build-utils@14.12.0

## 13.0.0

### Patch Changes

- fad00b1: Disable adapters by default
- 41d2343: Expose a development manifest for static Next.js App Router handlers and Pages API routes, including functions without triggers, deployment output identities, local HTTP invocation targets, and normalized Queue and Schedule trigger metadata. Use the project's isolated development configuration and diagnose unsupported trigger mappings and conflicting output identities.
- Updated dependencies [888f59e]
- Updated dependencies [7eb63c0]
  - @vercel/build-utils@14.11.0

## 12.0.5

### Patch Changes

- aaf949a: Enable adapters by default

## 12.0.4

### Patch Changes

- ab7bc75: Update Next.js adapter to 0.0.1-beta.34
- Updated dependencies [53a6086]
  - @vercel/build-utils@14.10.2

## 12.0.3

### Patch Changes

- 29601cf: Update `@next-community/adapter-vercel` to `0.0.1-beta.33`. Revert server-action meta routes so adapter-built deploys no longer emit those firewall/observability routes or the sanitization/CDN-cap trim from beta.32.

## 12.0.2

### Patch Changes

- 5438961: Update `@next-community/adapter-vercel` to `0.0.1-beta.32`. Percent-encode server-action meta route transform args outside the API charset, and drop extra action meta routes so the CDN table stays under 2048.

## 12.0.1

### Patch Changes

- 99eef31: Update to latest Next.js adapter
- 074d76d: Update to latest Next.js adapter
- 3647e4f: Fail adapter-disabled builds that produce `_next/static/immutable` files.
- Updated dependencies [f9d0e90]
- Updated dependencies [8a277e4]
- Updated dependencies [66e443e]
- Updated dependencies [08b0be2]
  - @vercel/build-utils@14.10.1

## 12.0.0

### Patch Changes

- 2a57243: More robust Next.js framework version detection
- Updated dependencies [2a57243]
- Updated dependencies [54a6d73]
- Updated dependencies [3d16792]
  - @vercel/build-utils@14.10.0

## 11.0.4

### Patch Changes

- Updated dependencies [55e8d1e]
  - @vercel/build-utils@14.9.3

## 11.0.3

### Patch Changes

- Updated dependencies [b174f14]
  - @vercel/build-utils@14.9.2

## 11.0.2

### Patch Changes

- Updated dependencies [1817491]
  - @vercel/build-utils@14.9.1

## 11.0.1

### Patch Changes

- ac6a489: Fix `vercel build` on Windows for nested static App Router routes (`NEXT_MISSING_LAMBDA`). Lambda keys from `getServerlessPages` now use posix separators so routes like `/a/b` look up correctly.

## 11.0.0

### Patch Changes

- Updated dependencies [392c759]
  - @vercel/build-utils@14.9.0

## 10.0.0

### Patch Changes

- 45738e7: Restore normal Lambda grouping for functions that set `maxConcurrency`.
- 8b2cdbb: Emit one action metadata route per server action id, and set rather than append `x-server-action-name`.

  An action id is a hash of its source file and export name with no runtime component, so an action reachable from both a Node and an Edge entry was listed under the same id in both maps of the server reference manifest and routed twice, adding `x-server-action-name` twice.

- Updated dependencies [a652a99]
  - @vercel/build-utils@14.8.0

## 9.0.0

### Patch Changes

- 1e2ac0d: Update `@next-community/adapter-vercel` to `0.0.1-beta.29` to include the latest downstream fixes.
- Updated dependencies [26b891e]
- Updated dependencies [37ff9da]
  - @vercel/build-utils@14.7.0

## 8.0.1

### Patch Changes

- Updated dependencies [aad9541]
  - @vercel/build-utils@14.6.1

## 8.0.0

### Patch Changes

- Updated dependencies [e82de48]
  - @vercel/build-utils@14.6.0

## 7.0.1

### Patch Changes

- Updated dependencies [a443e57]
  - @vercel/build-utils@14.5.1

## 7.0.0

### Patch Changes

- Updated dependencies [90afd71]
  - @vercel/build-utils@14.5.0

## 6.0.1

### Patch Changes

- Updated dependencies [e5b0363]
  - @vercel/build-utils@14.4.1

## 6.0.0

### Minor Changes

- f8add0a: Replace `prerenderClassification` on `Prerender` with `initialMetadata`.

  The platform consumes only the request-time compute mode and the HTML shell
  size, so the flattened four-field taxonomy (`routeType`, `response`,
  `compute`, `htmlSize`) is reduced to a single grouped field:

  ```ts
  initialMetadata?: {
    compute: 'blocking' | 'resuming' | 'static';
    htmlSize?: number;
  }
  ```

  The group is named `initialMetadata` because the values describe the
  deployment as it was built: revalidation can regenerate a route's output over
  the deployment's lifetime, so readers must treat them as initial values, not
  live state. `@vercel/next` reads `compute` and `htmlSize` off the v4
  prerender-manifest taxonomy and deliberately ignores `routeType` and
  `response`; the values are still carried unvalidated so a compute mode added
  by a future framework release cannot hard-fail a deploy, and they are still
  set only on the primary output of each prerender group. `htmlSize: 0` is a
  real size (a shell that postponed everything); `htmlSize` is absent when
  there is no HTML shell to measure (route handlers, Pages Router). Absence of
  the whole group remains legitimate (`notFoundRoutes`, Pages Router
  `fallback: false`, older frameworks).

### Patch Changes

- Updated dependencies [f8add0a]
  - @vercel/build-utils@14.4.0

## 5.0.0

### Patch Changes

- cd6b038: Honor `package.json` pnpm pins without Corepack, and default new projects to pnpm 11.

  When Corepack is off, `devEngines.packageManager` is preferred, then a lockfile-compatible `packageManager` field, then `engines.pnpm` as a selector. Unpinned lockfile `9.0` projects created on or after 2026-08-19 use pnpm 11 (Node 22+) if `/pnpm11` is present in the build image; otherwise they keep pnpm 10.

- 0d71a61: Declare `@vercel/build-utils` as a peer dependency provided by Vercel CLI so builders load correctly with strict dependency isolation, including pnpm global installs.
- Updated dependencies [0b08df6]
- Updated dependencies [cd6b038]
- Updated dependencies [96444ba]
  - @vercel/build-utils@14.3.0

## 4.21.7

### Patch Changes

- ed9797e: Clean up the `NEXT_EXPERIMENTAL_LARGE_FUNCTIONS` flag: routes that individually exceed the default packing budget are now always emitted as their own function, no opt-in required.

## 4.21.6

### Patch Changes

- bded29c: Declare the postponed state length of a partially prerendered output in bytes, so the CDN splits the output at the right offset when the state contains a multi-byte character.
- a684b77: Update `@next-community/adapter-vercel` to `0.0.1-beta.27`, which includes the postponed state byte-length fix for partially prerendered output.

## 4.21.5

### Patch Changes

- b4f09c1: Support selecting Bun 1.4.x as an explicit runtime and build-time package manager, including local Bun servers.

## 4.21.4

### Patch Changes

- 7ddf258: Remove obsolete shared-lambda size coverage for an unsupported dependency stack.
- b517588: Update the Next.js adapter to 0.0.1-beta.26.

## 4.21.3

### Patch Changes

- 0dd2105: Update to latest Next.js adapter
- 4a1b21c: Infer `NEXT_DEPLOYMENT_ID` from `VERCEL_DEPLOYMENT_ID` for non-adapter builds when Skew Protection is enabled, so Next.js builds resolved per-service still use the deployment id for skew-protected requests.

## 4.21.2

### Patch Changes

- d72826e: Prevented unit tests and generated outputs from changing Turborepo task inputs during CI, and removed the redundant affected Unit test retry.

## 4.21.1

### Patch Changes

- 6d7fbfa: Bump all workspace packages to trigger a full publish from vercel-internal.

## 4.21.0

### Minor Changes

- b747ab4: Replace the inferred PPR fields on `Prerender` with the Next.js prerender taxonomy.

  `hasPostponed`, `hasFallback`, `isDynamicRoute` and `htmlSize` were derived by
  `@vercel/next` from build artifacts (the `.meta` postponed state, which manifest
  section a route came from, and a `statSync` of the `.html` shell). Next.js
  `>= 16.3.0-canary.96` publishes its own classification in the prerender
  manifest, so those four fields are removed in favour of a single optional
  `prerenderClassification` on `Prerender` / `PrerenderOptions`:

  - `routeType` — `'route' | 'page' | 'shell' | 'fallback'`
  - `response` — `'empty' | 'initial' | 'complete'`
  - `compute` — `'blocking' | 'resuming' | 'static'`
  - `htmlSize` — byte size of the prerendered HTML shell, when the entry has one

  The values are carried through unvalidated so a taxonomy value added by a future
  Next.js release cannot hard-fail a deploy. `@vercel/next` sets the field only
  when Next.js supplied the complete group — absence is legitimate for
  `notFoundRoutes` and Pages Router `fallback: false` templates — and only on the
  primary output of each prerender group, so a route is classified exactly once.

## 4.20.5

### Patch Changes

- a69c714: Propagate per-function `maxConcurrency` configuration into build outputs and keep every configured Next.js route in its own Lambda group, including routes with the same limit.

## 4.20.4

### Patch Changes

- 0f67a94: Include instrumentation for Node.js Middleware

## 4.20.3

### Patch Changes

- 6dbc280: [next] Update to latest Next.js adapter

## 4.20.2

### Patch Changes

- e05ed3c: Add support for stable Cache Components without experimental PPR

## 4.20.1

### Patch Changes

- d538795: Revert update to latest Next.js adapter

## 4.20.0

### Minor Changes

- 68ed45c: Add opt-in handling for routes that individually do not fit the default uncompressed function budget.

  When `NEXT_EXPERIMENTAL_LARGE_FUNCTIONS` is set, any route whose own uncompressed size exceeds the default per-runtime packing budget (e.g. 225 MiB on Node) is emitted as its own function under a higher 5 GiB ceiling rather than bundled. Such routes are never bundled together or with normal routes; the default bundling pool is unchanged.

  The gate is read at build time and defaults to off, so behavior is unchanged unless the env var is set. It relies on the upstream build system supporting functions above the default uncompressed limit.

## 4.19.1

### Patch Changes

- bc6f22f: Upgrade to the latest Next.js adapter

## 4.19.0

### Minor Changes

- 01e18e8: Add `hasFallback`, `htmlSize`, and `isDynamicRoute` to `Prerender`

  These optional fields surface per-route PPR shell metadata in the Build Output so consumers can classify prerenders (e.g. full shell vs. empty shell vs. concrete prerender):

  - `hasFallback` — whether a dynamic route template had a static fallback (`undefined` for concrete prerenders)
  - `htmlSize` — byte size of the prerendered `.html` shell (`0` for an empty shell, `undefined` when there's no `.html`)
  - `isDynamicRoute` — whether the entry came from a dynamic route template rather than a concrete prerender

## 4.18.0

### Minor Changes

- 78e5d4f: Add project manifest to node frontend builders.

## 4.17.6

### Patch Changes

- 4e849dd: Add a per-route `hasPostponed` signal to `Prerender`.

  `@vercel/build-utils` exposes a new optional `hasPostponed?: boolean` field on `Prerender` / `PrerenderOptions`. It is a tri-state: `true` when the route's `.meta` postponed state is present (React suspended during the build-time prerender), `false` when the framework prerendered a Prerender route without postponing, and `undefined` when the framework did not provide the signal.

  `@vercel/next` populates it for app-router PPR routes (computed from the route's postponed state) and leaves it `undefined` for pages-router and other non-app-router prerenders. This is an additive, finer-grained signal — it does not change the existing `chain` / `experimentalStreamingLambdaPath` behavior — so downstream consumers can distinguish a route that actually postponed from one that has PPR machinery but fully prerendered (e.g. under `cacheComponents: true`).

## 4.17.5

### Patch Changes

- ab0e5aa: Bump @vercel/nft to 1.10.0 and enable moduleSyncCatchall tracing in node, backends, and next builders.

## 4.17.4

### Patch Changes

- c8bce3b: Upgrade to the latest Next.js adapter

## 4.17.3

### Patch Changes

- 79d9508: Update to latest Next.js adapter

## 4.17.2

### Patch Changes

- bb61428: Include framework slug in output/config.json

## 4.17.1

### Patch Changes

- 34e7b09: Update to latest Next.js adapter

## 4.17.0

### Minor Changes

- c56f851: Upgrade to TypeScript 5.9

## 4.16.8

### Patch Changes

- Update to latest Next.js adapter ([#15970](https://github.com/vercel/vercel/pull/15970))

## 4.16.7

### Patch Changes

- Update to latest Next.js adapter ([#15456](https://github.com/vercel/vercel/pull/15456))

## 4.16.6

### Patch Changes

- Remove the `x-nextjs-data` request header for non-`/_next/data` routes before Next.js data route normalization. ([#15894](https://github.com/vercel/vercel/pull/15894))

## 4.16.5

### Patch Changes

- Update to latest Next.js adapter ([#15775](https://github.com/vercel/vercel/pull/15775))

## 4.16.4

### Patch Changes

- Copy post-build public files into V3 build output so they are included in Git-driven deploys ([#15780](https://github.com/vercel/vercel/pull/15780))

## 4.16.3

### Patch Changes

- Bump @vercel/nft to 1.5.0 ([#15683](https://github.com/vercel/vercel/pull/15683))

- fix(next): merge next-minimal-server.js.nft.json into server trace for prebuilt deployments ([#15688](https://github.com/vercel/vercel/pull/15688))

- Update to latest Next.js adapter ([#15695](https://github.com/vercel/vercel/pull/15695))

## 4.16.2

### Patch Changes

- Update @vercel/nft to 1.4.0 across packages ([#15626](https://github.com/vercel/vercel/pull/15626))

## 4.16.1

### Patch Changes

- Update to latest Next.js adapter ([#15440](https://github.com/vercel/vercel/pull/15440))

## 4.16.0

### Minor Changes

- Support `maxDuration: 'max'` to allow the backend to resolve the maximum duration based on account plan type ([#15217](https://github.com/vercel/vercel/pull/15217))

## 4.15.42

### Patch Changes

- Revert "[next] vary fallback allowQuery for partial fallback shells" ([#15418](https://github.com/vercel/vercel/pull/15418))

## 4.15.41

### Patch Changes

- Update Next.js adapter version ([#15382](https://github.com/vercel/vercel/pull/15382))

## 4.15.40

### Patch Changes

- vary fallback `allowQuery` by params for partial fallback shells ([#15338](https://github.com/vercel/vercel/pull/15338))

## 4.15.39

### Patch Changes

- Update Next.js adapter version ([#15366](https://github.com/vercel/vercel/pull/15366))

## 4.15.38

### Patch Changes

- Update Next.js adapter version ([#15360](https://github.com/vercel/vercel/pull/15360))

## 4.15.37

### Patch Changes

- add partialFallback flag to prerender output ([#14703](https://github.com/vercel/vercel/pull/14703))

## 4.15.36

### Patch Changes

- Update Next.js adapter version ([#15296](https://github.com/vercel/vercel/pull/15296))

## 4.15.35

### Patch Changes

- Rename fetch to nodeFetch when importing from node-fetch ([#15232](https://github.com/vercel/vercel/pull/15232))

## 4.15.34

### Patch Changes

- Add support for funcitonFailoverRegions in next builder ([#15237](https://github.com/vercel/vercel/pull/15237))

## 4.15.33

### Patch Changes

- Support regions in Next.js builder from vercel.json only ([#15230](https://github.com/vercel/vercel/pull/15230))

## 4.15.32

### Patch Changes

- Revert per function builder support ([#15209](https://github.com/vercel/vercel/pull/15209))

## 4.15.31

### Patch Changes

- Added support for `regions` and `functionFailoverRegions` in per-function configuration from `vercel.json` for Next.js projects. ([#15149](https://github.com/vercel/vercel/pull/15149))

## 4.15.30

### Patch Changes

- Update to latest Next.js adapter version' ([#15124](https://github.com/vercel/vercel/pull/15124))

- Add `NEXT_BUILDER_INTEGRATION` env to all `packages/next` vercel.json fixtures. ([#15124](https://github.com/vercel/vercel/pull/15124))

## 4.15.29

### Patch Changes

- Update to latest Next.js adapter version ([#15088](https://github.com/vercel/vercel/pull/15088))

## 4.15.28

### Patch Changes

- [ppr] Support config.cacheComponents ([#14937](https://github.com/vercel/vercel/pull/14937))

## 4.15.27

### Patch Changes

- Update Next.js adapter version ([#14922](https://github.com/vercel/vercel/pull/14922))

## 4.15.26

### Patch Changes

- Update to latest Next.js adapter ([#14909](https://github.com/vercel/vercel/pull/14909))

- Strip routes-manifest.json for determinism more ([#14908](https://github.com/vercel/vercel/pull/14908))

## 4.15.25

### Patch Changes

- [next] Apply routes-manifest onMatchHeaders ([#14903](https://github.com/vercel/vercel/pull/14903))

- Make adapters flag explicit value for opt-in ([#14905](https://github.com/vercel/vercel/pull/14905))

## 4.15.24

### Patch Changes

- Add version gate for adapters opt-in ([#14896](https://github.com/vercel/vercel/pull/14896))

## 4.15.23

### Patch Changes

- Update to latest Next.js adapter ([#14888](https://github.com/vercel/vercel/pull/14888))

- Fix pages-manifest.json when using i18n ([#14878](https://github.com/vercel/vercel/pull/14878))

## 4.15.22

### Patch Changes

- Remove 404.html prerenders from serverless function ([#14836](https://github.com/vercel/vercel/pull/14836))

## 4.15.21

### Patch Changes

- Strip routes-manifest.json for determinism ([#14783](https://github.com/vercel/vercel/pull/14783))

- Update Next.js adapter version ([#14801](https://github.com/vercel/vercel/pull/14801))

## 4.15.20

### Patch Changes

- Fix assertion for cacheComponents with getStaticProps route ([#14807](https://github.com/vercel/vercel/pull/14807))

## 4.15.19

### Patch Changes

- Revert "[next] Remove 404.html prerenders from functions" ([#14793](https://github.com/vercel/vercel/pull/14793))

- ensure static .rsc outputs are served as fallbacks ([#14770](https://github.com/vercel/vercel/pull/14770))

## 4.15.18

### Patch Changes

- Update to latest Next.js adapter ([#14773](https://github.com/vercel/vercel/pull/14773))

## 4.15.17

### Patch Changes

- fix segment fallback initial headers to properly include cache tags for expiration ([#14695](https://github.com/vercel/vercel/pull/14695))

## 4.15.16

### Patch Changes

- Add Next.js adapter opt-in behind flag ([#14574](https://github.com/vercel/vercel/pull/14574))

- attach segment fallbacks when client param parsing is enabled ([#14689](https://github.com/vercel/vercel/pull/14689))

## 4.15.15

### Patch Changes

- replace getRuntimeNodeVersion with getNodeVersion ([#14622](https://github.com/vercel/vercel/pull/14622))

## 4.15.14

### Patch Changes

- Remove getSpawnOptions ([#14604](https://github.com/vercel/vercel/pull/14604))

## 4.15.13

### Patch Changes

- Replace getNodeVersion with getRuntimeNodeVersion ([#14600](https://github.com/vercel/vercel/pull/14600))

## 4.15.12

### Patch Changes

- Add error status header for \_error rendering ([#14588](https://github.com/vercel/vercel/pull/14588))

- Cleanup esbuild and rolldown dependencies ([#14577](https://github.com/vercel/vercel/pull/14577))

## 4.15.11

### Patch Changes

- Add early validation for Next.js output directory and improve error messages to guide users when the output directory is missing, empty, or misconfigured. Introduces new error codes `NEXT_OUTPUT_DIR_MISSING` and `NEXT_OUTPUT_DIR_EMPTY` with actionable guidance for common issues like Turborepo cache misconfiguration. ([#14542](https://github.com/vercel/vercel/pull/14542))

## 4.15.10

### Patch Changes

- Fix experimentalTriggers not applying to Pages Router workflow routes ([#14505](https://github.com/vercel/vercel/pull/14505))

## 4.15.9

### Patch Changes

- fix route info from being overwritten in dynamic routes ([#14468](https://github.com/vercel/vercel/pull/14468))

## 4.15.8

### Patch Changes

- Use `workspace:*` for workspace dependencies ([#14396](https://github.com/vercel/vercel/pull/14396))

## 4.15.7

### Patch Changes

- Bump NFT dependency ([#14373](https://github.com/vercel/vercel/pull/14373))

## 4.15.6

### Patch Changes

- Fix Node.js proxy/middleware with basePath and matcher not being invoked on Vercel ([#14372](https://github.com/vercel/vercel/pull/14372))

- Disables auto instrumentation when the app has manual instrumentation setup ([#14345](https://github.com/vercel/vercel/pull/14345))

## 4.15.5

### Patch Changes

- Update NFT dependency ([#14357](https://github.com/vercel/vercel/pull/14357))

## 4.15.4

### Patch Changes

- fix trailing slash handling for next build ([#14356](https://github.com/vercel/vercel/pull/14356))

## 4.15.3

### Patch Changes

- skip generating pages routes when only using app dir ([#14235](https://github.com/vercel/vercel/pull/14235))

- Revert "Remove getSpawnOptions" ([#14261](https://github.com/vercel/vercel/pull/14261))

## 4.15.2

### Patch Changes

- Fix dynamic interception routes not being recognized during prerendering when cache components is enabled ([#14177](https://github.com/vercel/vercel/pull/14177))

- Remove getSpawnOptions ([#14176](https://github.com/vercel/vercel/pull/14176))

## 4.15.1

### Patch Changes

- version gate clientSegmentCache flag ([#14200](https://github.com/vercel/vercel/pull/14200))

## 4.15.0

### Minor Changes

- Update functions size threshold when using Bun as a runtime ([#14171](https://github.com/vercel/vercel/pull/14171))

## 4.14.1

### Patch Changes

- Support proxy.ts in Next.js 16+ and suppress middleware warnings ([#14140](https://github.com/vercel/vercel/pull/14140))

  Adds support for the new proxy.ts file format introduced in Next.js 16, while maintaining backward compatibility with middleware.ts. The builder now checks for proxy.ts first in Next.js 16+, falls back to middleware.ts, and suppresses unnecessary warnings when neither file exists. This ensures vercel.json function configurations are properly applied to proxy.ts files.

## 4.14.0

### Minor Changes

- Add support for Bun through a vercel.json property ([#14130](https://github.com/vercel/vercel/pull/14130))

## 4.13.4

### Patch Changes

- Update locale in prerender-manifest dataRoute ([#14101](https://github.com/vercel/vercel/pull/14101))

## 4.13.3

### Patch Changes

- Fix allowQuery logic for RDC navigations with fallback root params ([#14053](https://github.com/vercel/vercel/pull/14053))

## 4.13.2

### Patch Changes

- Revert "Fix allowQuery logic for RDC navigations with fallback root params" ([#14051](https://github.com/vercel/vercel/pull/14051))

## 4.13.1

### Patch Changes

- Fix allowQuery logic for RDC navigations with fallback root params ([#14040](https://github.com/vercel/vercel/pull/14040))

## 4.13.0

### Minor Changes

- Let global error handlers handle errors that next.js passes up to the function runtime rather than directly exiting the process ([#13981](https://github.com/vercel/vercel/pull/13981))

## 4.12.6

### Patch Changes

- Add diagnostics for .next/trace-turbopack and .next/trace-build ([#13961](https://github.com/vercel/vercel/pull/13961))

- Fix segment route suffix capture in dynamic routes to ensure .segments/.+\.segment\.rsc routes are properly rewritten ([#13927](https://github.com/vercel/vercel/pull/13927))

## 4.12.5

### Patch Changes

- Add support for .well-known directory in next API route ([#13923](https://github.com/vercel/vercel/pull/13923))

- Fix \_next/data middleware resolving without header ([#13924](https://github.com/vercel/vercel/pull/13924))

## 4.12.4

### Patch Changes

- Skip adding rewrite headers when the destination has no rewritten pathname or query (and when external origin is not allowed). This prevents generating an empty `rewrite.headers` object that fails schema validation and restores previous behavior for external or no-op rewrites. ([#13844](https://github.com/vercel/vercel/pull/13844))

## 4.12.3

### Patch Changes

- Add emitting supportsCancellation ([#13841](https://github.com/vercel/vercel/pull/13841))

## 4.12.2

### Patch Changes

- Optimize segment prerender with blank allowQuery for client parsing ([#13838](https://github.com/vercel/vercel/pull/13838))

  When client segment cache, parsing, and PPR are enabled, use empty allowQuery for segment prerenders since segments don't vary based on route parameters. This ensures both RSC and segment prerenders are in the same group and revalidated together, improving cache efficiency.

## 4.12.1

### Patch Changes

- [next][node][redwood][remix] bump `@vercel/nft@0.30.1` ([#13818](https://github.com/vercel/vercel/pull/13818))

## 4.12.0

### Minor Changes

- Add client param parsing support with experimental flag ([#13740](https://github.com/vercel/vercel/pull/13740))

### Patch Changes

- Add clientParamParsingOrigins configuration for secure external rewrite headers ([#13799](https://github.com/vercel/vercel/pull/13799))

## 4.11.3

### Patch Changes

- Handle building for app router without internal pages entries ([#13704](https://github.com/vercel/vercel/pull/13704))

- Add action metadata routes ([#13775](https://github.com/vercel/vercel/pull/13775))

## 4.11.2

### Patch Changes

- Return plain text 404 for `/_next/static/` paths instead of HTML to prevent SEO issues. ([#12906](https://github.com/vercel/vercel/pull/12906))

## 4.11.1

### Patch Changes

- Handle generated function config ([#13720](https://github.com/vercel/vercel/pull/13720))

## 4.11.0

### Minor Changes

- Improve fallback root params handling with hasFallbackRootParams flag ([#13653](https://github.com/vercel/vercel/pull/13653))

  - Add hasFallbackRootParams flag to RoutesManifestRoute type for simplified route regex generation
  - Update route handling logic to conditionally apply fallback root params processing
  - Enhance prerender manifest structure with fallback root params support

## 4.10.11

### Patch Changes

- fix routing issue when clientSegmentCache is enabled ([#13625](https://github.com/vercel/vercel/pull/13625))

## 4.10.10

### Patch Changes

- Ensure RSC headers have exact value '1' for proper routing and prefetch handling consistency ([#13644](https://github.com/vercel/vercel/pull/13644))

- fix erroneous source file warning when using dynamic not-found ([#13641](https://github.com/vercel/vercel/pull/13641))

## 4.10.9

### Patch Changes

- Only route prefetches to a static file if the prefetch header value is '1' ([#13547](https://github.com/vercel/vercel/pull/13547))

## 4.10.8

### Patch Changes

- Reduce segment routes ([#13602](https://github.com/vercel/vercel/pull/13602))

## 4.10.7

### Patch Changes

- Correct node middleware require path ([#13603](https://github.com/vercel/vercel/pull/13603))

## 4.10.6

### Patch Changes

- Fix applying sourcePage mapping for lambdas ([#13599](https://github.com/vercel/vercel/pull/13599))

## 4.10.5

### Patch Changes

- Add cacheComponents support for getRequestHandlerWithMetadata export ([#13595](https://github.com/vercel/vercel/pull/13595))

## 4.10.4

### Patch Changes

- Add support for experimental.cacheComponents in PPR detection ([#13585](https://github.com/vercel/vercel/pull/13585))

  Enables the experimental.cacheComponents configuration option to activate PPR (Partial Pre-Rendering) alongside existing ppr configuration options (true and 'incremental').

## 4.10.3

### Patch Changes

- Fix node middleware with hoisted distDir ([#13584](https://github.com/vercel/vercel/pull/13584))

- Fix case for \_next/data for i18n-basepath-middleware ([#13572](https://github.com/vercel/vercel/pull/13572))

## 4.10.2

### Patch Changes

- Added support for partial routes defining a source page by adding lambdas for these routes ([#13574](https://github.com/vercel/vercel/pull/13574))

## 4.10.1

### Patch Changes

- Reverting support for `preferredRegion` ([#13566](https://github.com/vercel/vercel/pull/13566))

## 4.10.0

### Minor Changes

- Adds support for user configured `preferredRegion` for Node.js Functions ([#13546](https://github.com/vercel/vercel/pull/13546))

## 4.9.5

### Patch Changes

- simplify experimental triggers ([#13527](https://github.com/vercel/vercel/pull/13527))

## 4.9.4

### Patch Changes

- Update more handling for experimentalTriggers ([#13517](https://github.com/vercel/vercel/pull/13517))

## 4.9.3

### Patch Changes

- Add CloudEventTrigger support for Lambda functions ([#13503](https://github.com/vercel/vercel/pull/13503))

## 4.9.2

### Patch Changes

- Added support for the Resume Data Cache (RDC) for React Server Component (RSC) requests ([#13459](https://github.com/vercel/vercel/pull/13459))

## 4.9.1

### Patch Changes

- Ensure we await node middleware import for top-level await ([#13479](https://github.com/vercel/vercel/pull/13479))

## 4.9.0

### Minor Changes

- make the output of collectTracedFiles deterministic ([#13410](https://github.com/vercel/vercel/pull/13410))

## 4.8.0

### Minor Changes

- Allow configuring functions `architecture` via the `vercel.json` configuration ([#13344](https://github.com/vercel/vercel/pull/13344))

### Patch Changes

- reinstate Vary header ([#13359](https://github.com/vercel/vercel/pull/13359))

## 4.7.11

### Patch Changes

- Bump @vercel/nft to latest ([#13312](https://github.com/vercel/vercel/pull/13312))

## 4.7.10

### Patch Changes

- Add .next/turbopack file into diagnostics output ([#13293](https://github.com/vercel/vercel/pull/13293))

## 4.7.9

### Patch Changes

- Support blocking static shells by not loading a fallback when none is present. Also updated the allowQuery logic to support this case. ([#13272](https://github.com/vercel/vercel/pull/13272))

- Fix segment prefetching for PPR-disabled static routes ([#13275](https://github.com/vercel/vercel/pull/13275))

## 4.7.8

### Patch Changes

- Added support for more specific route keys for prefetch segments ([#13262](https://github.com/vercel/vercel/pull/13262))

## 4.7.7

### Patch Changes

- Fix for rewrite headers that ensures that we don't check post-non rewrite operations (like adding headers). ([#13229](https://github.com/vercel/vercel/pull/13229))

- [next] ensure app router 404 page is still included in functions when using pages i18n ([#13222](https://github.com/vercel/vercel/pull/13222))

- [next] improve error message for "No Next.js version" ([#13239](https://github.com/vercel/vercel/pull/13239))

## 4.7.6

### Patch Changes

- Support fallback blocking routes to provide a fallback root params configuration ([#13215](https://github.com/vercel/vercel/pull/13215))

## 4.7.5

### Patch Changes

- Make prerender groups deterministic for client segment caches ([#13205](https://github.com/vercel/vercel/pull/13205))

## 4.7.4

### Patch Changes

- bug: do not emit vary header in next.js >=13.4.6 ([#13011](https://github.com/vercel/vercel/pull/13011))

## 4.7.3

### Patch Changes

- Add support for expire values in Next.js prerender manifest ([#13087](https://github.com/vercel/vercel/pull/13087))

- Add pnpm 10 detection to next metrics ([#13121](https://github.com/vercel/vercel/pull/13121))

## 4.7.2

### Patch Changes

- Ensure we lookup middleware function config properly ([#13107](https://github.com/vercel/vercel/pull/13107))

## 4.7.1

### Patch Changes

- Add node middleware handling ([#13028](https://github.com/vercel/vercel/pull/13028))

## 4.7.0

### Minor Changes

- Detect v9 pnpm lock files as pnpm 10 for new projects ([#13072](https://github.com/vercel/vercel/pull/13072))

## 4.6.2

### Patch Changes

- Handle patterns in rewrite destinations correctly ([#13052](https://github.com/vercel/vercel/pull/13052))

## 4.6.1

### Patch Changes

- Fix duplicate trace names generated from builders ([#13051](https://github.com/vercel/vercel/pull/13051))

## 4.6.0

### Minor Changes

- Support process tracing ([#12894](https://github.com/vercel/vercel/pull/12894))

### Patch Changes

- Fixed bug where rewrites would be applied twice in some cases ([#13040](https://github.com/vercel/vercel/pull/13040))

- pin fixtures and set up auto updates ([#12979](https://github.com/vercel/vercel/pull/12979))

## 4.5.2

### Patch Changes

- Added new prefetch segments feature for Next.js ([#12897](https://github.com/vercel/vercel/pull/12897))

## 4.5.1

### Patch Changes

- ensure non-locale prefixed route variants come after more specific ones ([#13003](https://github.com/vercel/vercel/pull/13003))

## 4.5.0

### Minor Changes

- Add .yarn/cache to build cache ([#12961](https://github.com/vercel/vercel/pull/12961))

## 4.4.5

### Patch Changes

- Add test case for locale false rewrite ([#12959](https://github.com/vercel/vercel/pull/12959))

## 4.4.4

### Patch Changes

- flag behavior to defer defaultLocale rewrite ([#12941](https://github.com/vercel/vercel/pull/12941))

## 4.4.3

### Patch Changes

- ensure defaultLocale rewrite doesn't conflict with user-defined redirects ([#12916](https://github.com/vercel/vercel/pull/12916))

- Added headers for user-supplied rewrites ([#12847](https://github.com/vercel/vercel/pull/12847))

## 4.4.2

### Patch Changes

- Upgrade @vercel/nft to 0.27.10 ([#12109](https://github.com/vercel/vercel/pull/12109))

- Revert build utils refactor ([#12818](https://github.com/vercel/vercel/pull/12818))

- Fix bug where when page doesn't postpone it still generates a correct fallback ([#12811](https://github.com/vercel/vercel/pull/12811))

## 4.4.1

### Patch Changes

- Added root params support for pages powered by partial prerendering ([#12813](https://github.com/vercel/vercel/pull/12813))

- Fix next data route replacing ([#12813](https://github.com/vercel/vercel/pull/12813))

- Refactor build-util usage to reuse detected lockfile ([#12813](https://github.com/vercel/vercel/pull/12813))

- add support for `images.qualities` ([#12813](https://github.com/vercel/vercel/pull/12813))

## 4.4.0

### Minor Changes

- Provide `waitUntil` via `@next/request-context` ([#12286](https://github.com/vercel/vercel/pull/12286))

## 4.3.21

### Patch Changes

- Revert "Fix edge cases with internal redirect sorting" ([#12615](https://github.com/vercel/vercel/pull/12615))

## 4.3.20

### Patch Changes

- Fix edge cases with internal redirect sorting ([#12599](https://github.com/vercel/vercel/pull/12599))

## 4.3.19

### Patch Changes

- Fix basePath root matching for error pages ([#12559](https://github.com/vercel/vercel/pull/12559))

- Stabilize Chained Prerenders ([#12507](https://github.com/vercel/vercel/pull/12507))

## 4.3.18

### Patch Changes

- Support allowHeader from Next.js for filtering request headers during revalidation ([#12420](https://github.com/vercel/vercel/pull/12420))

## 4.3.17

### Patch Changes

- Fix caching issue with prerenders while Partial Prerendering is enabled ([#12325](https://github.com/vercel/vercel/pull/12325))

- Revert disabling generation of route shells ([#12323](https://github.com/vercel/vercel/pull/12323))

## 4.3.16

### Patch Changes

- Partial Prerendering Fallback Shells now respect the revalidate config and now do not produce route shells on-demand. ([#12268](https://github.com/vercel/vercel/pull/12268))

- Ensure app-paths-manifest is filtered properly ([#12284](https://github.com/vercel/vercel/pull/12284))

## 4.3.15

### Patch Changes

- Fix corepack `packageManager` detection on monorepos ([#12258](https://github.com/vercel/vercel/pull/12258))

## 4.3.14

### Patch Changes

- Revert "[build-utils] Fix corepack `packageManager` detection on monorepos" ([#12242](https://github.com/vercel/vercel/pull/12242))

## 4.3.13

### Patch Changes

- Disable corepack when Turborepo does not support `COREPACK_HOME` ([#12211](https://github.com/vercel/vercel/pull/12211))

- Fix corepack `packageManager` detection on monorepos ([#12219](https://github.com/vercel/vercel/pull/12219))

## 4.3.12

### Patch Changes

- add support for `images.localPatterns` ([#12195](https://github.com/vercel/vercel/pull/12195))

## 4.3.11

### Patch Changes

- Introduce new chain configuration for Partial Prerendering ([#12117](https://github.com/vercel/vercel/pull/12117))

- fix defaultLocale redirect when using domains pattern ([#12166](https://github.com/vercel/vercel/pull/12166))

## 4.3.10

### Patch Changes

- Revert "Revert "Revert "Fix corepack `packageManager` detection on monorepos""" ([#12099](https://github.com/vercel/vercel/pull/12099))

## 4.3.9

### Patch Changes

- Revert "Revert "Fix corepack `packageManager` detection on monorepos"" ([#11871](https://github.com/vercel/vercel/pull/11871))

## 4.3.8

### Patch Changes

- Combine Partial Prerendering lambdas for revalidation and dynamic resumes. ([#12064](https://github.com/vercel/vercel/pull/12064))

- Added support for Partial Fallback Prerendering ([#12036](https://github.com/vercel/vercel/pull/12036))

## 4.3.7

### Patch Changes

- remove experimental .action output handling ([#11998](https://github.com/vercel/vercel/pull/11998))

## 4.3.6

### Patch Changes

- Revert "Fix corepack `packageManager` detection on monorepos" ([#11865](https://github.com/vercel/vercel/pull/11865))

## 4.3.5

### Patch Changes

- Make app route prerender filter dynamic route specific ([#11863](https://github.com/vercel/vercel/pull/11863))

## 4.3.4

### Patch Changes

- Fix missing app route with mixed SSR/SSG dynamic route ([#11862](https://github.com/vercel/vercel/pull/11862))

- Fix corepack `packageManager` detection on monorepos ([#11811](https://github.com/vercel/vercel/pull/11811))

## 4.3.3

### Patch Changes

- fix glob path for next.js diagnostics ([#11859](https://github.com/vercel/vercel/pull/11859))

- Upgrade to @vercel/nft 0.27.3 with a bug fix for browser mapping support ([#11841](https://github.com/vercel/vercel/pull/11841))

## 4.3.2

### Patch Changes

- Ensure we do not include ending slash in matched path ([#11830](https://github.com/vercel/vercel/pull/11830))

## 4.3.1

### Patch Changes

- Bump fs-extra ([#11809](https://github.com/vercel/vercel/pull/11809))

- don't skip creation of `.rsc` outputs for route handlers ([#11808](https://github.com/vercel/vercel/pull/11808))

- Fix re-tracing app router entries ([#11812](https://github.com/vercel/vercel/pull/11812))

- Add build callback handling ([#11807](https://github.com/vercel/vercel/pull/11807))

- Log when tracing in builder instead of next build ([#11810](https://github.com/vercel/vercel/pull/11810))

- Fix route handlers operation type ([#11800](https://github.com/vercel/vercel/pull/11800))

## 4.3.0

### Minor Changes

- Adds the ability for builders to define a `diagnostics` step that is called after the build operation is done. ([#11653](https://github.com/vercel/vercel/pull/11653))
  Implements the diagnostics step in the `next` builder.

## 4.2.18

### Patch Changes

- Allow app router prerender functions to use streaming ([#11745](https://github.com/vercel/vercel/pull/11745))

- Add experimental preload flag ([#11753](https://github.com/vercel/vercel/pull/11753))

## 4.2.17

### Patch Changes

- Ensure all prerenders have matching .action output ([#11719](https://github.com/vercel/vercel/pull/11719))

## 4.2.16

### Patch Changes

- prevent /index from being incorrectly normalized in rewrites ([#11707](https://github.com/vercel/vercel/pull/11707))

- Upgrade to @vercel/nft 0.27.2 with browser remapping support ([#11700](https://github.com/vercel/vercel/pull/11700))

- ensure unmatched rsc rewrites are routed to correct handler ([#11688](https://github.com/vercel/vercel/pull/11688))

## 4.2.15

### Patch Changes

- ensure unmatched action rewrites are routed to correct handler ([#11686](https://github.com/vercel/vercel/pull/11686))

- Adds a route for the `.rsc` pathname as well when app has ppr enabled but not all routes. ([#11681](https://github.com/vercel/vercel/pull/11681))

## 4.2.14

### Patch Changes

- Don't create streaming lambdas for pages router routes ([#11660](https://github.com/vercel/vercel/pull/11660))

- Ensure user rewrites still match to action outputs ([#11628](https://github.com/vercel/vercel/pull/11628))

## 4.2.13

### Patch Changes

- Fix static case for detecting when a page supports PPR ([#11635](https://github.com/vercel/vercel/pull/11635))

- Fix related to erroring when a prefetch route is not provided but the route is PPR enabled ([#11638](https://github.com/vercel/vercel/pull/11638))

## 4.2.12

### Patch Changes

- Support incremental PPR for large applications ([#11625](https://github.com/vercel/vercel/pull/11625))

## 4.2.11

### Patch Changes

- normalize source file locations for special metadata files ([#11579](https://github.com/vercel/vercel/pull/11579))

## 4.2.10

### Patch Changes

- skip action rewrites for RSC requests ([#11576](https://github.com/vercel/vercel/pull/11576))

- Bump `@vercel/nft@0.27.0` ([#11580](https://github.com/vercel/vercel/pull/11580))

## 4.2.9

### Patch Changes

- Support incremental partial prerendering ([#11560](https://github.com/vercel/vercel/pull/11560))

- ensure `.action` outputs are created for edge functions ([#11568](https://github.com/vercel/vercel/pull/11568))

- ([#11566](https://github.com/vercel/vercel/pull/11566))

## 4.2.8

### Patch Changes

- Fix missing initial RSC headers ([#11552](https://github.com/vercel/vercel/pull/11552))

- Remove .prefetch.rsc rewrites for non-PPR ([#11540](https://github.com/vercel/vercel/pull/11540))

- [next] rename middleware manifest env ([#11549](https://github.com/vercel/vercel/pull/11549))

## 4.2.7

### Patch Changes

- Fix missing .rsc outputs for pages prerenders ([#11503](https://github.com/vercel/vercel/pull/11503))

- Fix base path app index RSC handling ([#11528](https://github.com/vercel/vercel/pull/11528))

- Fix interception routes PPR route handling ([#11527](https://github.com/vercel/vercel/pull/11527))

## 4.2.6

### Patch Changes

- [next] Update test fixture version ([#11514](https://github.com/vercel/vercel/pull/11514))

## 4.2.5

### Patch Changes

- Only rewrite next-action requests to `.action` handlers ([#11504](https://github.com/vercel/vercel/pull/11504))

## 4.2.4

### Patch Changes

- [next]: Revert .action handling for dynamic routes ([#11509](https://github.com/vercel/vercel/pull/11509))

## 4.2.3

### Patch Changes

- [next] Reland add .action handling for dynamic routes ([#11487](https://github.com/vercel/vercel/pull/11487))

## 4.2.2

### Patch Changes

- [next] revert .action rewrites ([#11470](https://github.com/vercel/vercel/pull/11470))

- Next.js builds: support sectioned source maps ([#11453](https://github.com/vercel/vercel/pull/11453))

## 4.2.1

### Patch Changes

- [next] add streaming prerender group for actions ([#11454](https://github.com/vercel/vercel/pull/11454))

- [next] Ensure \_not-found is included properly in app router functions ([#11441](https://github.com/vercel/vercel/pull/11441))

- [next] add .action handling for dynamic routes ([#11461](https://github.com/vercel/vercel/pull/11461))

- [next] Remove un-necessary compressed function size calc/constraint ([#11442](https://github.com/vercel/vercel/pull/11442))

## 4.2.0

### Minor Changes

- Add support for edge function environment variables ([#11390](https://github.com/vercel/vercel/pull/11390))

## 4.1.6

### Patch Changes

- Ensure that static PPR pages have static streaming lambda paths. ([#11259](https://github.com/vercel/vercel/pull/11259))

## 4.1.5

### Patch Changes

- Rename variants to flags and remove legacy flags ([#11121](https://github.com/vercel/vercel/pull/11121))

## 4.1.4

### Patch Changes

- Enable partial prerendering support for pre-generated pages ([#11183](https://github.com/vercel/vercel/pull/11183))

## 4.1.3

### Patch Changes

- Fix manifest with experimental flag ([#11192](https://github.com/vercel/vercel/pull/11192))

## 4.1.2

### Patch Changes

- Update experimental bundle flag ([#11187](https://github.com/vercel/vercel/pull/11187))

- [next] Add flag for experimental grouping ([#11177](https://github.com/vercel/vercel/pull/11177))

- bump `@vercel/nft@0.26.4` ([#11155](https://github.com/vercel/vercel/pull/11155))

- fix: missing experimental field ([#11184](https://github.com/vercel/vercel/pull/11184))

## 4.1.1

### Patch Changes

- [node][next][redwood][remix] bump `@vercel/nft@0.26.3` ([#11115](https://github.com/vercel/vercel/pull/11115))

- Load common chunks on module initialization ([#11126](https://github.com/vercel/vercel/pull/11126))

- Fix index normalizing for app outputs ([#11099](https://github.com/vercel/vercel/pull/11099))

- Mark `flags` as deprecated and replace them with `variants` ([#11098](https://github.com/vercel/vercel/pull/11098))

- Fix rewrite RSC handling with trailingSlash ([#11107](https://github.com/vercel/vercel/pull/11107))

## 4.1.0

### Minor Changes

- fix error when @vercel/analytics is a transitive dependency of the deployed application ([#10892](https://github.com/vercel/vercel/pull/10892))

### Patch Changes

- Use `worker.name` instead of edge function name to fix type error in `@vercel/next` ([#11050](https://github.com/vercel/vercel/pull/11050))

## 4.0.17

### Patch Changes

- Ensure rewrites handle RSC requests ([#11005](https://github.com/vercel/vercel/pull/11005))

- [next][node][redwood][remix] Bump `@vercel/nft@0.26.1` ([#11009](https://github.com/vercel/vercel/pull/11009))

## 4.0.16

### Patch Changes

- Entries in the `prerender-manifest.json` without a `dataRoute` but with a `prefetchDataRoute` will be treated as an App Page. App Route's that do not have ([#10978](https://github.com/vercel/vercel/pull/10978))
  a body will not cause a build error.

## 4.0.15

### Patch Changes

- ensure function configs work for paths inside of route groups ([#10855](https://github.com/vercel/vercel/pull/10855))

## 4.0.14

### Patch Changes

- Fixed headers for static routes when PPR is enabled ([#10808](https://github.com/vercel/vercel/pull/10808))

## 4.0.13

### Patch Changes

- Added `getRequestHandlerWithMetadata` export ([#10753](https://github.com/vercel/vercel/pull/10753))

## 4.0.12

### Patch Changes

- fix re-mapping logic for index prefetches ([#10750](https://github.com/vercel/vercel/pull/10750))

- Fixes a case where using `basePath` along with static generation would output a lambda that conflicts with the root route. ([#10738](https://github.com/vercel/vercel/pull/10738))

- Rework prefetch route handling ([#10779](https://github.com/vercel/vercel/pull/10779))

## 4.0.11

### Patch Changes

- fix `build` in appDir on Windows ([#10708](https://github.com/vercel/vercel/pull/10708))

- Fix RSC prefetch for index route with catch-all ([#10734](https://github.com/vercel/vercel/pull/10734))

## 4.0.10

### Patch Changes

- Revert "[next] Correct output file tracing and limit calculation (#10631)" ([#10651](https://github.com/vercel/vercel/pull/10651))

- next: bump minimal version for bundled server usage ([#10646](https://github.com/vercel/vercel/pull/10646))

## 4.0.9

### Patch Changes

- Correct output file tracing and limit calculation ([#10631](https://github.com/vercel/vercel/pull/10631))

- Fix the instrumentation hook on Next.js Edge Functions ([#10608](https://github.com/vercel/vercel/pull/10608))

- [next] fix lambda creation for i18n edge pages ([#10630](https://github.com/vercel/vercel/pull/10630))

- Revert "[next][node][redwood][remix] Update @vercel/nft (#10540)" ([#10633](https://github.com/vercel/vercel/pull/10633))

- Update `@vercel/nft` to 0.24.2 ([#10644](https://github.com/vercel/vercel/pull/10644))

## 4.0.8

### Patch Changes

- Fix edge case for setting `__NEXT_PRIVATE_PREBUNDLED_REACT` ([#10568](https://github.com/vercel/vercel/pull/10568))

## 4.0.7

### Patch Changes

- Internal variants ([#10549](https://github.com/vercel/vercel/pull/10549))

- Update `@vercel/nft` to v0.24.1. ([#10540](https://github.com/vercel/vercel/pull/10540))

- Build package using "esbuild" ([#10482](https://github.com/vercel/vercel/pull/10482))

## 4.0.6

### Patch Changes

- Fix feature flag detection ([#10531](https://github.com/vercel/vercel/pull/10531))

## 4.0.5

### Patch Changes

- missed a prerender for experimentalBypassFor ([#10504](https://github.com/vercel/vercel/pull/10504))

## 4.0.4

### Patch Changes

- provide `experimentalBypassFor` to Prerender from manifest ([#10497](https://github.com/vercel/vercel/pull/10497))

- next.js: move app route handlers in their own lambda grouping, add flag to use bundled runtime ([#10485](https://github.com/vercel/vercel/pull/10485))

## 4.0.3

### Patch Changes

- fix content-type for RSC prefetches ([#10487](https://github.com/vercel/vercel/pull/10487))

## 4.0.2

### Patch Changes

- Fix Next.js with `basePath` + Edge runtime + App Router on a top level `page.jsx` ([#10465](https://github.com/vercel/vercel/pull/10465))

- Updated semver dependency ([#10411](https://github.com/vercel/vercel/pull/10411))

- Fix RSC rewrite behavior ([#10415](https://github.com/vercel/vercel/pull/10415))

- fix ENOENT on /404.html when `fallback: false` w/ `basePath` ([#10473](https://github.com/vercel/vercel/pull/10473))

- fix 404 enoent for i18n ([#10416](https://github.com/vercel/vercel/pull/10416))

## 4.0.1

### Patch Changes

- fix RSC matching behavior & 404 status code on `fallback: false` ([#10388](https://github.com/vercel/vercel/pull/10388))

- Add handling to leverage RSC prefetch outputs ([#10390](https://github.com/vercel/vercel/pull/10390))

## 4.0.0

### Major Changes

- BREAKING CHANGE: Drop Node.js 14, bump minimum to Node.js 16 ([#10369](https://github.com/vercel/vercel/pull/10369))

## 3.9.4

### Patch Changes

- Preserve sourceMappingURL comments in template literals ([#10275](https://github.com/vercel/vercel/pull/10275))

## 3.9.3

### Patch Changes

- fix dynamic not found pages ([#10262](https://github.com/vercel/vercel/pull/10262))

## 3.9.2

### Patch Changes

- Fix pages/404 gsp + i18n case ([#10258](https://github.com/vercel/vercel/pull/10258))

## 3.9.1

### Patch Changes

- Fix pages and app router i18n handling ([#10243](https://github.com/vercel/vercel/pull/10243))

## 3.9.0

### Minor Changes

- Support maxDuration in Next.js deployments ([#10069](https://github.com/vercel/vercel/pull/10069))

### Patch Changes

- Fix 404 page in edge runtime ([#10223](https://github.com/vercel/vercel/pull/10223))

## 3.8.8

### Patch Changes

- [next] Ensure RSC paths handle basePath ([#10155](https://github.com/vercel/vercel/pull/10155))

## 3.8.7

### Patch Changes

- [next] Update payload flag ([#10147](https://github.com/vercel/vercel/pull/10147))

- Use `getNodeBinPaths()` function to improve monorepo support ([#10150](https://github.com/vercel/vercel/pull/10150))

## 3.8.6

### Patch Changes

- [next] Fix `functions` config with App Router ([#9889](https://github.com/vercel/vercel/pull/9889))

- [next] Pass `pageExtensions` data to `apiLambdaGroups` ([#10015](https://github.com/vercel/vercel/pull/10015))

- Revert "[next] Update rsc content-type test fixtures" ([#10040](https://github.com/vercel/vercel/pull/10040))

- Remove usage of `env` from Edge Functions and Middleware ([#10018](https://github.com/vercel/vercel/pull/10018))

## 3.8.5

### Patch Changes

- [next] Ensure app functions are detected/separated properly ([#9989](https://github.com/vercel/vercel/pull/9989))

## 3.8.4

### Patch Changes

- Update handling for react prebundled flag ([#9974](https://github.com/vercel/vercel/pull/9974))

## 3.8.3

### Patch Changes

- Ensure un-necessary rsc routes are not added ([#9963](https://github.com/vercel/vercel/pull/9963))
