# @vercel/node

## 41.0.0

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

## 40.0.0

### Patch Changes

- 9e10186: Bump `@vercel/nft` to 1.11.2, which depends on `glob` 14. `glob` 13 is deprecated, so installing the CLI printed a deprecation warning.
- Updated dependencies [a5dd3aa]
- Updated dependencies [dcc9399]
  - @vercel/build-utils@15.13.0

## 39.0.1

### Patch Changes

- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.
- Updated dependencies [9e9c9e6]
  - @vercel/build-utils@15.12.1
  - @vercel/error-utils@2.2.2
  - @vercel/static-config@3.4.5

## 39.0.0

### Patch Changes

- Updated dependencies [247d749]
- Updated dependencies [ffcf491]
  - @vercel/build-utils@15.12.0

## 38.0.0

### Patch Changes

- Updated dependencies [683841a]
  - @vercel/build-utils@15.11.0

## 37.0.0

### Patch Changes

- Updated dependencies [be58945]
- Updated dependencies [bfbd4ee]
- Updated dependencies [b0e7468]
  - @vercel/build-utils@15.10.0

## 36.0.0

### Patch Changes

- d4d8d04: Mark where installing dependencies and building start in the build log when the build container sets `VERCEL_BUILD_STEP_MARKERS=1`, so it can split the log into steps.
- Updated dependencies [d4d8d04]
  - @vercel/build-utils@15.9.0

## 35.0.0

### Patch Changes

- Updated dependencies [a2c81d5]
- Updated dependencies [fe950dd]
  - @vercel/build-utils@15.8.0

## 34.0.0

### Patch Changes

- Updated dependencies [4f832e2]
- Updated dependencies [04322ca]
  - @vercel/build-utils@15.7.0

## 33.0.0

### Patch Changes

- Updated dependencies [5bb1bbf]
- Updated dependencies [f64d637]
  - @vercel/build-utils@15.6.0

## 32.0.0

### Patch Changes

- Updated dependencies [200bff2]
- Updated dependencies [a35a659]
- Updated dependencies [88289f2]
  - @vercel/build-utils@15.5.0

## 31.0.2

### Patch Changes

- Updated dependencies [f32d550]
  - @vercel/build-utils@15.4.2

## 31.0.1

### Patch Changes

- Updated dependencies [5101269]
- Updated dependencies [9d50eb8]
- Updated dependencies [160d952]
  - @vercel/build-utils@15.4.1

## 31.0.0

### Patch Changes

- Updated dependencies [4a4ac86]
- Updated dependencies [d92b1fb]
- Updated dependencies [598ca10]
  - @vercel/build-utils@15.4.0

## 30.0.0

### Patch Changes

- Updated dependencies [a995013]
- Updated dependencies [e29c83e]
- Updated dependencies [e9320e2]
- Updated dependencies [ffeca14]
- Updated dependencies [a7f771b]
  - @vercel/build-utils@15.3.0

## 29.0.1

### Patch Changes

- Updated dependencies [8e49a01]
  - @vercel/build-utils@15.2.1

## 29.0.0

### Patch Changes

- Updated dependencies [cd2647b]
  - @vercel/build-utils@15.2.0

## 28.0.1

### Patch Changes

- Updated dependencies [11a7991]
  - @vercel/build-utils@15.1.1

## 28.0.0

### Patch Changes

- Updated dependencies [5f55ccc]
- Updated dependencies [d0629bd]
  - @vercel/build-utils@15.1.0

## 27.0.2

### Patch Changes

- 2f0edaf: Report the runtime preset for services without a framework.
- Updated dependencies [2f0edaf]
  - @vercel/build-utils@15.0.2

## 27.0.1

### Patch Changes

- Updated dependencies [1a379a3]
  - @vercel/build-utils@15.0.1

## 27.0.0

### Patch Changes

- fec2df1: Remove the legacy BYOC extension's build-output collection and deserialization utilities, Lambda finalization and size validation, and serverless environment/streaming helpers. BYOC function preparation now uses `vercel deploy describe`.

  The removed exports include `deserializeBuildOutput`, `deserializeLambda`, `deserializeEdgeFunction`, `finalizeLambda`, `collectUncompressedSize`, the `validateBuildResult` and `validateLambdaSize` families, `getEncryptedEnv`, `getLambdaEnvironment`, `getLambdaPreloadScripts`, `getLambdaSupportsStreaming`, and the associated collection/deserialization and serverless types. Also remove the unused standalone `md5` helper. Preserve `streamToDigestAsync`, `sha256`, `FileDigest`, and `ExtendedBodyData`, which still have build-container consumers.

  Remove the Node builder's outdated reference to the shared streaming helper; its AWS custom-handler streaming behavior is unchanged.

- Updated dependencies [9b1b587]
- Updated dependencies [fec2df1]
- Updated dependencies [d123652]
  - @vercel/build-utils@15.0.0

## 26.0.0

### Patch Changes

- Updated dependencies [9abaa6d]
- Updated dependencies [179d4ab]
- Updated dependencies [d39dd61]
- Updated dependencies [5aa1b58]
  - @vercel/build-utils@14.23.0

## 25.0.0

### Minor Changes

- a2e9f5d: Add `functions[glob].installCommand`. For matching `@vercel/node` functions, an empty string skips the dependency install and a non-empty value runs instead of the default install. Builds warn when the property matches functions of other runtimes, which ignore it.

### Patch Changes

- Updated dependencies [a19979c]
- Updated dependencies [a2e9f5d]
  - @vercel/build-utils@14.22.0

## 24.0.3

### Patch Changes

- bb42e81: Display the edge middleware deprecation warning in yellow with a bold WARNING! prefix during builds and at `vercel dev` startup. Add an optional builder hook for detecting startup warnings without starting a development server.
- Updated dependencies [bb42e81]
  - @vercel/build-utils@14.21.3

## 24.0.2

### Patch Changes

- Updated dependencies [cd68435]
  - @vercel/build-utils@14.21.2

## 24.0.1

### Patch Changes

- Updated dependencies [1336097]
  - @vercel/build-utils@14.21.1

## 24.0.0

### Patch Changes

- Updated dependencies [24a7e04]
- Updated dependencies [7e396f7]
  - @vercel/build-utils@14.21.0

## 23.0.1

### Patch Changes

- Updated dependencies [42cc083]
  - @vercel/build-utils@14.20.1

## 23.0.0

### Patch Changes

- Updated dependencies [e041037]
  - @vercel/build-utils@14.20.0

## 22.0.0

### Patch Changes

- Updated dependencies [e58b37a]
  - @vercel/build-utils@14.19.0

## 21.0.0

### Patch Changes

- 8ac5320: Add an experimental workspace-scoped install path for Node builds to avoid installing unrelated monorepo workspaces.
- Updated dependencies [94f6cea]
- Updated dependencies [3eeaad5]
- Updated dependencies [8ac5320]
  - @vercel/build-utils@14.18.0

## 20.0.0

### Patch Changes

- Updated dependencies [28a7ab7]
- Updated dependencies [28a7ab7]
  - @vercel/build-utils@14.17.0

## 19.0.0

### Patch Changes

- Updated dependencies [20c5940]
  - @vercel/build-utils@14.16.0

## 18.0.0

### Patch Changes

- Updated dependencies [a7ef28c]
  - @vercel/build-utils@14.15.0

## 17.0.0

### Patch Changes

- Updated dependencies [deb48cd]
  - @vercel/build-utils@14.14.0

## 16.0.2

### Patch Changes

- Updated dependencies [5d88f1f]
- Updated dependencies [ff3d2f7]
  - @vercel/static-config@3.4.4
  - @vercel/build-utils@14.13.2

## 16.0.1

### Patch Changes

- Updated dependencies [5082546]
  - @vercel/build-utils@14.13.1

## 16.0.0

### Patch Changes

- Updated dependencies [34b2c8e]
  - @vercel/build-utils@14.13.0

## 15.0.0

### Patch Changes

- Updated dependencies [6e68e60]
  - @vercel/build-utils@14.12.0

## 14.0.0

### Patch Changes

- Updated dependencies [888f59e]
- Updated dependencies [7eb63c0]
  - @vercel/build-utils@14.11.0

## 13.0.2

### Patch Changes

- Updated dependencies [53a6086]
  - @vercel/build-utils@14.10.2

## 13.0.1

### Patch Changes

- Updated dependencies [f9d0e90]
- Updated dependencies [8a277e4]
- Updated dependencies [66e443e]
- Updated dependencies [08b0be2]
  - @vercel/build-utils@14.10.1

## 13.0.0

### Patch Changes

- Updated dependencies [2a57243]
- Updated dependencies [54a6d73]
- Updated dependencies [3d16792]
  - @vercel/build-utils@14.10.0

## 12.0.3

### Patch Changes

- Updated dependencies [55e8d1e]
  - @vercel/build-utils@14.9.3

## 12.0.2

### Patch Changes

- Updated dependencies [b174f14]
  - @vercel/build-utils@14.9.2

## 12.0.1

### Patch Changes

- Updated dependencies [1817491]
  - @vercel/build-utils@14.9.1

## 12.0.0

### Patch Changes

- Updated dependencies [392c759]
  - @vercel/build-utils@14.9.0

## 11.0.0

### Patch Changes

- Updated dependencies [a652a99]
  - @vercel/build-utils@14.8.0

## 10.0.0

### Patch Changes

- Updated dependencies [26b891e]
- Updated dependencies [37ff9da]
  - @vercel/build-utils@14.7.0

## 9.0.1

### Patch Changes

- aad9541: Run on-disk JavaScript workers with a lazily resolved system Node.js executable in native CLI installations, and install the matching Build Utils preview tarball for dynamically installed Builders.
- Updated dependencies [aad9541]
  - @vercel/build-utils@14.6.1

## 9.0.0

### Patch Changes

- Updated dependencies [e82de48]
  - @vercel/build-utils@14.6.0

## 8.1.2

### Patch Changes

- Updated dependencies [b9e12f0]
  - @vercel/static-config@3.4.3

## 8.1.1

### Patch Changes

- Updated dependencies [a443e57]
  - @vercel/build-utils@14.5.1

## 8.1.0

### Minor Changes

- 44be84d: Default `middleware.[jt]s` to the Node.js runtime for projects created on or after 2026-09-01, and warn that the edge runtime is deprecated.

  Outside of `vercel dev` the new default also requires `VERCEL_MIDDLEWARE_DEFAULT_RUNTIME_NODEJS=1`, which the platform sets during rollout. An explicit `export const config = { runtime: 'edge' }` keeps the edge runtime.

### Patch Changes

- 2c363fd: Use Oxc as `@vercel/static-config`'s primary parser with a traced ts-morph compatibility fallback.
- Updated dependencies [2c363fd]
  - @vercel/static-config@3.4.2

## 8.0.0

### Patch Changes

- Updated dependencies [90afd71]
  - @vercel/build-utils@14.5.0

## 7.0.1

### Patch Changes

- 1c3e6e9: Encode and document compatibility criteria for Node.js Lambda metadata, build lifecycle commands, TypeScript compilation and diagnostics, file tracing, workspace layouts, Edge builds, public development server startup, and serverless runtime behavior. Restore the global HTTP listen method when user module initialization fails.
- Updated dependencies [e5b0363]
  - @vercel/build-utils@14.4.1

## 7.0.0

### Patch Changes

- Updated dependencies [f8add0a]
  - @vercel/build-utils@14.4.0

## 6.0.0

### Patch Changes

- cd6b038: Honor `package.json` pnpm pins without Corepack, and default new projects to pnpm 11.

  When Corepack is off, `devEngines.packageManager` is preferred, then a lockfile-compatible `packageManager` field, then `engines.pnpm` as a selector. Unpinned lockfile `9.0` projects created on or after 2026-08-19 use pnpm 11 (Node 22+) if `/pnpm11` is present in the build image; otherwise they keep pnpm 10.

- 0d71a61: Declare `@vercel/build-utils` as a peer dependency provided by Vercel CLI so builders load correctly with strict dependency isolation, including pnpm global installs.
- Updated dependencies [0b08df6]
- Updated dependencies [cd6b038]
- Updated dependencies [96444ba]
  - @vercel/build-utils@14.3.0

## 5.10.2

### Patch Changes

- Updated dependencies [e340c58]
  - @vercel/build-utils@14.2.0

## 5.10.1

### Patch Changes

- b4f09c1: Support selecting Bun 1.4.x as an explicit runtime and build-time package manager, including local Bun servers.
- Updated dependencies [b4f09c1]
  - @vercel/build-utils@14.1.1

## 5.10.0

### Minor Changes

- 852e1a0: Move middleware matcher utils from node builder to general build utils.

### Patch Changes

- Updated dependencies [852e1a0]
  - @vercel/build-utils@14.1.0

## 5.9.9

### Patch Changes

- 2da7809: Remove redundant and ineffective package tests.
- Updated dependencies [2da7809]
  - @vercel/build-utils@14.0.5

## 5.9.8

### Patch Changes

- e829b31: Fix TypeScript 7 support in the `@vercel/node` builder by using the project-installed compiler.
- Updated dependencies [13f81ac]
  - @vercel/build-utils@14.0.4

## 5.9.7

### Patch Changes

- Updated dependencies [d72826e]
  - @vercel/build-utils@14.0.3

## 5.9.6

### Patch Changes

- Updated dependencies [b7ec19b]
  - @vercel/build-utils@14.0.2

## 5.9.5

### Patch Changes

- 6d7fbfa: Bump all workspace packages to trigger a full publish from vercel-internal.
- Updated dependencies [6d7fbfa]
  - @vercel/build-utils@14.0.1
  - @vercel/error-utils@2.2.1
  - @vercel/static-config@3.4.1

## 5.9.4

### Patch Changes

- Updated dependencies [b747ab4]
- Updated dependencies [5c33351]
- Updated dependencies [5619873]
  - @vercel/build-utils@14.0.0

## 5.9.3

### Patch Changes

- Updated dependencies [a69c714]
- Updated dependencies [654e898]
  - @vercel/build-utils@13.36.3

## 5.9.2

### Patch Changes

- Updated dependencies [2c75803]
  - @vercel/build-utils@13.36.2

## 5.9.1

### Patch Changes

- Updated dependencies [17ee736]
  - @vercel/build-utils@13.36.1

## 5.9.0

### Minor Changes

- 4502520: Support Node.js Routing Middleware entrypoints through `proxy.entrypoint`, with optional path matching through `proxy.matcher`. The matcher may be configured in the entrypoint source or `vercel.json`, but not both.

### Patch Changes

- Updated dependencies [4502520]
  - @vercel/build-utils@13.36.0

## 5.8.27

### Patch Changes

- Updated dependencies [7dd4301]
  - @vercel/build-utils@13.35.0

## 5.8.26

### Patch Changes

- Updated dependencies [238543c]
  - @vercel/build-utils@13.34.0

## 5.8.25

### Patch Changes

- Updated dependencies [def07fc]
  - @vercel/build-utils@13.33.1

## 5.8.24

### Patch Changes

- Updated dependencies [607f0ef]
  - @vercel/build-utils@13.33.0

## 5.8.23

### Patch Changes

- Updated dependencies [7b30856]
  - @vercel/build-utils@13.32.3

## 5.8.22

### Patch Changes

- Updated dependencies [6b49a17]
  - @vercel/build-utils@13.32.2

## 5.8.21

### Patch Changes

- Updated dependencies [8dc4702]
  - @vercel/build-utils@13.32.1

## 5.8.20

### Patch Changes

- Updated dependencies [9fb2976]
- Updated dependencies [186014d]
- Updated dependencies [cb0988f]
  - @vercel/build-utils@13.32.0

## 5.8.19

### Patch Changes

- 2158ab6: [vc dev] Add support to `experimentalServicesV2` for bindings in `vc dev`
- Updated dependencies [2158ab6]
  - @vercel/build-utils@13.31.1

## 5.8.18

### Patch Changes

- Updated dependencies [8dec9ea]
- Updated dependencies [3afdb18]
- Updated dependencies [04f830c]
  - @vercel/build-utils@13.31.0

## 5.8.17

### Patch Changes

- Updated dependencies [01e18e8]
  - @vercel/build-utils@13.30.0

## 5.8.16

### Patch Changes

- Updated dependencies [32a730e]
  - @vercel/build-utils@13.29.1

## 5.8.15

### Patch Changes

- Updated dependencies [8d8e871]
  - @vercel/build-utils@13.29.0

## 5.8.14

### Patch Changes

- Updated dependencies [4e849dd]
  - @vercel/build-utils@13.28.0

## 5.8.13

### Patch Changes

- Updated dependencies [c5eeb30]
- Updated dependencies [09c39af]
  - @vercel/build-utils@13.27.2

## 5.8.12

### Patch Changes

- Updated dependencies [0a170fd]
  - @vercel/build-utils@13.27.1

## 5.8.11

### Patch Changes

- Updated dependencies [338cc35]
  - @vercel/build-utils@13.27.0

## 5.8.10

### Patch Changes

- Updated dependencies [3019788]
- Updated dependencies [fe893ec]
- Updated dependencies [fddeb55]
  - @vercel/build-utils@13.26.6
  - @vercel/error-utils@2.2.0

## 5.8.9

### Patch Changes

- Updated dependencies [1180675]
  - @vercel/build-utils@13.26.5

## 5.8.8

### Patch Changes

- ab0e5aa: Bump @vercel/nft to 1.10.0 and enable moduleSyncCatchall tracing in node, backends, and next builders.

## 5.8.7

### Patch Changes

- Updated dependencies [6495585]
  - @vercel/build-utils@13.26.4

## 5.8.6

### Patch Changes

- eecd10d: Allow opting into the Web API handler interface (`Request` → `Response`) from the static `config` export of a Node.js Serverless Function by setting `useWebApi: true`.
- Updated dependencies [b66bd3e]
- Updated dependencies [eecd10d]
  - @vercel/build-utils@13.26.3
  - @vercel/static-config@3.4.0

## 5.8.5

### Patch Changes

- ecf5033: Pass service type and framework to node manifest.
- Updated dependencies [647c1e8]
  - @vercel/build-utils@13.26.2

## 5.8.4

### Patch Changes

- Updated dependencies [fa25cb7]
- Updated dependencies [972cc84]
  - @vercel/build-utils@13.26.1

## 5.8.3

### Patch Changes

- Updated dependencies [bb61428]
- Updated dependencies [137e5d1]
  - @vercel/build-utils@13.26.0

## 5.8.2

### Patch Changes

- Updated dependencies [fb0cb8d]
- Updated dependencies [4fc110b]
  - @vercel/build-utils@13.25.0

## 5.8.1

### Patch Changes

- Updated dependencies [d874af6]
  - @vercel/build-utils@13.24.0

## 5.8.0

### Minor Changes

- 22f77b9: Add project manifest to node builder.

### Patch Changes

- Updated dependencies [22f77b9]
- Updated dependencies [979d70a]
  - @vercel/build-utils@13.23.0

## 5.7.17

### Patch Changes

- f0d7d32: Disable response streaming for lambdas with `awsLambdaHandler` set inside `getLambdaSupportsStreaming`. This closes a gap where non-Node builders (e.g. `@vercel/redwood`) constructed `NodejsLambda` with `awsLambdaHandler` but no explicit `supportsResponseStreaming`, causing `finalizeLambda` to silently flip streaming on for AWS custom handlers. With the gate now enforced centrally in `finalizeLambda`, the equivalent `@vercel/node` build-time check from #16266 is consolidated away — all builders go through the same gate.
- Updated dependencies [f0d7d32]
  - @vercel/build-utils@13.22.1

## 5.7.16

### Patch Changes

- 94c29b8: Disable response streaming for AWS custom handler lambdas
- Updated dependencies [e53dd86]
  - @vercel/build-utils@13.22.0

## 5.7.15

### Patch Changes

- f7b5377: fix(node): replace deprecated `url.parse()` with WHATWG URL API to silence DEP0169 deprecation warning on cold starts

## 5.7.14

### Patch Changes

- Updated dependencies [c56f851]
  - @vercel/static-config@3.3.0
  - @vercel/build-utils@13.21.0
  - @vercel/error-utils@2.1.0

## 5.7.13

### Patch Changes

- Updated dependencies [[`2aa78415831fe89d1b21dd89704706bd1ad5e78d`](https://github.com/vercel/vercel/commit/2aa78415831fe89d1b21dd89704706bd1ad5e78d), [`2aa78415831fe89d1b21dd89704706bd1ad5e78d`](https://github.com/vercel/vercel/commit/2aa78415831fe89d1b21dd89704706bd1ad5e78d)]:
  - @vercel/build-utils@13.20.0

## 5.7.12

### Patch Changes

- Updated dependencies [[`c1866cf1add2107f91cae8292e38e4854bfe0aca`](https://github.com/vercel/vercel/commit/c1866cf1add2107f91cae8292e38e4854bfe0aca)]:
  - @vercel/build-utils@13.19.1

## 5.7.11

### Patch Changes

- Updated dependencies [[`93be6d188176cdd4451a6c62155f3ccd7dfa89e1`](https://github.com/vercel/vercel/commit/93be6d188176cdd4451a6c62155f3ccd7dfa89e1), [`0793b7d31e4ff21dd12ff727f2906be2fd63fe3e`](https://github.com/vercel/vercel/commit/0793b7d31e4ff21dd12ff727f2906be2fd63fe3e)]:
  - @vercel/build-utils@13.19.0

## 5.7.10

### Patch Changes

- Updated dependencies [[`055f6239a4fe763b9f3b33cfbb5baa2e0e214767`](https://github.com/vercel/vercel/commit/055f6239a4fe763b9f3b33cfbb5baa2e0e214767)]:
  - @vercel/build-utils@13.18.0

## 5.7.9

### Patch Changes

- Updated dependencies [[`2a6344e205910dafc05cb74a80f98165d95322d7`](https://github.com/vercel/vercel/commit/2a6344e205910dafc05cb74a80f98165d95322d7)]:
  - @vercel/build-utils@13.17.2

## 5.7.8

### Patch Changes

- Updated dependencies [[`5219572d21a2ba4b49cc1c27d244c1ff5d76c591`](https://github.com/vercel/vercel/commit/5219572d21a2ba4b49cc1c27d244c1ff5d76c591)]:
  - @vercel/build-utils@13.17.1

## 5.7.7

### Patch Changes

- Fix bundled vanilla Node API routing for projects that build from a root directory. ([#15891](https://github.com/vercel/vercel/pull/15891))

- Updated dependencies [[`44897297d569742e93725d71ca481803c9b0b9cc`](https://github.com/vercel/vercel/commit/44897297d569742e93725d71ca481803c9b0b9cc)]:
  - @vercel/build-utils@13.17.0

## 5.7.6

### Patch Changes

- Updated dependencies [[`86d1f5b3cbd520af2632d4a3d6a1f24557448c0e`](https://github.com/vercel/vercel/commit/86d1f5b3cbd520af2632d4a3d6a1f24557448c0e), [`1056be976b6ba9b42cc1e2ffe895d255ab6c9850`](https://github.com/vercel/vercel/commit/1056be976b6ba9b42cc1e2ffe895d255ab6c9850), [`c27eedaa1b0e3f6e3770b578f62e5463d82f06e0`](https://github.com/vercel/vercel/commit/c27eedaa1b0e3f6e3770b578f62e5463d82f06e0)]:
  - @vercel/build-utils@13.16.0

## 5.7.5

### Patch Changes

- Updated dependencies [[`4e62f6c2204dd148643f86f140f0ae7995778017`](https://github.com/vercel/vercel/commit/4e62f6c2204dd148643f86f140f0ae7995778017), [`42a70e1e6318615bd420933f9cc978bed3a43936`](https://github.com/vercel/vercel/commit/42a70e1e6318615bd420933f9cc978bed3a43936)]:
  - @vercel/build-utils@13.15.0

## 5.7.4

### Patch Changes

- Updated dependencies [[`9b3ea340f23c1faad6d56c2a54d75bb2e77b0162`](https://github.com/vercel/vercel/commit/9b3ea340f23c1faad6d56c2a54d75bb2e77b0162)]:
  - @vercel/build-utils@13.14.2

## 5.7.3

### Patch Changes

- Updated dependencies [[`2e15ee828f14de4a849a462429ca03feab161174`](https://github.com/vercel/vercel/commit/2e15ee828f14de4a849a462429ca03feab161174), [`a31c84d1bda56a60da6d7bc6d611b0b18ba3bf57`](https://github.com/vercel/vercel/commit/a31c84d1bda56a60da6d7bc6d611b0b18ba3bf57)]:
  - @vercel/build-utils@13.14.1

## 5.7.2

### Patch Changes

- Updated dependencies [[`42b6ff3113eb7ba5302b8469f8dd10070ecec6f0`](https://github.com/vercel/vercel/commit/42b6ff3113eb7ba5302b8469f8dd10070ecec6f0)]:
  - @vercel/build-utils@13.14.0

## 5.7.1

### Patch Changes

- Updated dependencies [[`a80217a9ed60d7b7f3e98537b0468cc5488078c1`](https://github.com/vercel/vercel/commit/a80217a9ed60d7b7f3e98537b0468cc5488078c1)]:
  - @vercel/build-utils@13.13.0

## 5.7.0

### Minor Changes

- Add experimental bundling to node bundler ([#15691](https://github.com/vercel/vercel/pull/15691))

## 5.6.24

### Patch Changes

- Updated dependencies [[`c98a02d87276f41b1580b78d37f9f671fd9d1f12`](https://github.com/vercel/vercel/commit/c98a02d87276f41b1580b78d37f9f671fd9d1f12)]:
  - @vercel/build-utils@13.12.2

## 5.6.23

### Patch Changes

- Updated dependencies [[`6cb5c6e1216d7a0dbaa6f740875a36f1b7166900`](https://github.com/vercel/vercel/commit/6cb5c6e1216d7a0dbaa6f740875a36f1b7166900)]:
  - @vercel/build-utils@13.12.1

## 5.6.22

### Patch Changes

- Updated dependencies [[`3427149c3751192b54bb4fad9d3b50f171a28666`](https://github.com/vercel/vercel/commit/3427149c3751192b54bb4fad9d3b50f171a28666)]:
  - @vercel/build-utils@13.12.0

## 5.6.21

### Patch Changes

- Updated dependencies [[`a54b8f246ac6b43ac8f1674093402e3fe145fd64`](https://github.com/vercel/vercel/commit/a54b8f246ac6b43ac8f1674093402e3fe145fd64)]:
  - @vercel/build-utils@13.11.0

## 5.6.20

### Patch Changes

- Bump @vercel/nft to 1.5.0 ([#15683](https://github.com/vercel/vercel/pull/15683))

- Updated dependencies [[`4839214ae9cbcc95d448429bf93133e58284e03f`](https://github.com/vercel/vercel/commit/4839214ae9cbcc95d448429bf93133e58284e03f), [`ece813e0a9a75e3ad262817f00050c62f5ad67eb`](https://github.com/vercel/vercel/commit/ece813e0a9a75e3ad262817f00050c62f5ad67eb), [`d7107d025500d6be305895dfd5cd89d87e6eb9f0`](https://github.com/vercel/vercel/commit/d7107d025500d6be305895dfd5cd89d87e6eb9f0), [`25a6a2daa46baba6e8d7dec90eb49213b8150b8c`](https://github.com/vercel/vercel/commit/25a6a2daa46baba6e8d7dec90eb49213b8150b8c)]:
  - @vercel/build-utils@13.10.0

## 5.6.19

### Patch Changes

- Updated dependencies [[`e5564b684ee40dd60f745327ef206bbe58a5191a`](https://github.com/vercel/vercel/commit/e5564b684ee40dd60f745327ef206bbe58a5191a)]:
  - @vercel/build-utils@13.9.0

## 5.6.18

### Patch Changes

- Update @vercel/nft to 1.4.0 across packages ([#15626](https://github.com/vercel/vercel/pull/15626))

## 5.6.17

### Patch Changes

- Updated dependencies [[`761dd2d91fd2d21f5cb99ece4539c257c83ef3bf`](https://github.com/vercel/vercel/commit/761dd2d91fd2d21f5cb99ece4539c257c83ef3bf)]:
  - @vercel/build-utils@13.8.2

## 5.6.16

### Patch Changes

- Updated dependencies []:
  - @vercel/build-utils@13.8.1

## 5.6.15

### Patch Changes

- Updated dependencies [[`b5542a65e3f1b0e1d1a4b93b89ef7b14d1abfab6`](https://github.com/vercel/vercel/commit/b5542a65e3f1b0e1d1a4b93b89ef7b14d1abfab6), [`8a3558f680d592b4ea47ac7e48c99145d6368941`](https://github.com/vercel/vercel/commit/8a3558f680d592b4ea47ac7e48c99145d6368941)]:
  - @vercel/build-utils@13.8.0
  - @vercel/static-config@3.2.0

## 5.6.14

### Patch Changes

- Updated dependencies []:
  - @vercel/build-utils@13.7.2

## 5.6.13

### Patch Changes

- Updated dependencies [[`768300b7bfb247613908984d8d86974434ee5473`](https://github.com/vercel/vercel/commit/768300b7bfb247613908984d8d86974434ee5473)]:
  - @vercel/build-utils@13.7.1

## 5.6.12

### Patch Changes

- Updated dependencies [[`83e804013528fc54de31082960ae31f58339bd71`](https://github.com/vercel/vercel/commit/83e804013528fc54de31082960ae31f58339bd71), [`921314f958c4ec85adb09e020310a5becb7f866c`](https://github.com/vercel/vercel/commit/921314f958c4ec85adb09e020310a5becb7f866c)]:
  - @vercel/build-utils@13.7.0

## 5.6.11

### Patch Changes

- Updated dependencies []:
  - @vercel/build-utils@13.6.3

## 5.6.10

### Patch Changes

- Updated dependencies [[`9721f4948a72d273f792c54f5393aa50ac279209`](https://github.com/vercel/vercel/commit/9721f4948a72d273f792c54f5393aa50ac279209)]:
  - @vercel/build-utils@13.6.2

## 5.6.9

### Patch Changes

- Updated dependencies []:
  - @vercel/build-utils@13.6.1

## 5.6.8

### Patch Changes

- Rename fetch to nodeFetch when importing from node-fetch ([#15232](https://github.com/vercel/vercel/pull/15232))

- Updated dependencies [[`2db57840669ca2fa8dadf492bd38c21bf9e3cfeb`](https://github.com/vercel/vercel/commit/2db57840669ca2fa8dadf492bd38c21bf9e3cfeb), [`0d42acfd22e51e51cb0e4a5aea7c19f3886ed496`](https://github.com/vercel/vercel/commit/0d42acfd22e51e51cb0e4a5aea7c19f3886ed496), [`8404a7315260851495d708f1c7c6e870d7ffa007`](https://github.com/vercel/vercel/commit/8404a7315260851495d708f1c7c6e870d7ffa007), [`b3a96cc4f276ce8d16c695eabd499d3a17e73aa8`](https://github.com/vercel/vercel/commit/b3a96cc4f276ce8d16c695eabd499d3a17e73aa8), [`9a6358529f0737415110cf03d626dc9ee8e99126`](https://github.com/vercel/vercel/commit/9a6358529f0737415110cf03d626dc9ee8e99126)]:
  - @vercel/build-utils@13.6.0

## 5.6.7

### Patch Changes

- Updated dependencies [[`cb79f6f8080fddd3673a8911566085e0265b060b`](https://github.com/vercel/vercel/commit/cb79f6f8080fddd3673a8911566085e0265b060b)]:
  - @vercel/build-utils@13.5.0

## 5.6.6

### Patch Changes

- Updated dependencies [[`09b3540742ac86b768de9775929fef1ef36db412`](https://github.com/vercel/vercel/commit/09b3540742ac86b768de9775929fef1ef36db412)]:
  - @vercel/build-utils@13.4.3

## 5.6.5

### Patch Changes

- Updated dependencies []:
  - @vercel/build-utils@13.4.2

## 5.6.4

### Patch Changes

- Updated dependencies [[`e7685ebeba19b30ae6549860aa8fcd07ba49a6d0`](https://github.com/vercel/vercel/commit/e7685ebeba19b30ae6549860aa8fcd07ba49a6d0)]:
  - @vercel/build-utils@13.4.1

## 5.6.3

### Patch Changes

- Updated dependencies [[`8f2c79045858cd41fa89522ee13f2ce5d6c81be1`](https://github.com/vercel/vercel/commit/8f2c79045858cd41fa89522ee13f2ce5d6c81be1), [`2686071de8e17161babea397fcd12226de8ecce9`](https://github.com/vercel/vercel/commit/2686071de8e17161babea397fcd12226de8ecce9), [`2b9147bd5678dd9c6b4710aa5c1e8388f993898c`](https://github.com/vercel/vercel/commit/2b9147bd5678dd9c6b4710aa5c1e8388f993898c)]:
  - @vercel/build-utils@13.4.0

## 5.6.2

### Patch Changes

- Updated dependencies [[`012a8e410d09d9a5dcf060b30b4b24b08500823d`](https://github.com/vercel/vercel/commit/012a8e410d09d9a5dcf060b30b4b24b08500823d)]:
  - @vercel/build-utils@13.3.5

## 5.6.1

### Patch Changes

- Updated dependencies [[`45963f54f26a3e54df58a3b6a30e383de4094dd1`](https://github.com/vercel/vercel/commit/45963f54f26a3e54df58a3b6a30e383de4094dd1), [`87ff85b1277d84021bc83aec6fc97021d3fdab9d`](https://github.com/vercel/vercel/commit/87ff85b1277d84021bc83aec6fc97021d3fdab9d)]:
  - @vercel/build-utils@13.3.4

## 5.6.0

### Minor Changes

- [services] add a dev lock for `vercel dev` to prevent launching multiple `vercel dev` processes for a multi-service projects. ([#14897](https://github.com/vercel/vercel/pull/14897))

## 5.5.33

### Patch Changes

- Remove TypeScript 4 and use TypeScript 5 as the default built-in compiler. Replace ts-node with tsx for dev server transpilation. ([#14892](https://github.com/vercel/vercel/pull/14892))

- Updated dependencies []:
  - @vercel/build-utils@13.3.3

## 5.5.32

### Patch Changes

- Updated dependencies [[`fc357e11cb4b00ab8ec413a0ea3586a87e733f0e`](https://github.com/vercel/vercel/commit/fc357e11cb4b00ab8ec413a0ea3586a87e733f0e), [`ff320caa5c8a0857aad0b989699207a6a703256f`](https://github.com/vercel/vercel/commit/ff320caa5c8a0857aad0b989699207a6a703256f)]:
  - @vercel/build-utils@13.3.2

## 5.5.31

### Patch Changes

- Updated dependencies [[`f45189244c2ca28083b0077532be4e2d9945faf0`](https://github.com/vercel/vercel/commit/f45189244c2ca28083b0077532be4e2d9945faf0)]:
  - @vercel/build-utils@13.3.1

## 5.5.30

### Patch Changes

- Updated dependencies [[`3ee91bd6782888e626486c706dcba65fd51ba0e5`](https://github.com/vercel/vercel/commit/3ee91bd6782888e626486c706dcba65fd51ba0e5), [`ce9208286ed6d29d6764ea4d290680ad98e65d22`](https://github.com/vercel/vercel/commit/ce9208286ed6d29d6764ea4d290680ad98e65d22)]:
  - @vercel/build-utils@13.3.0

## 5.5.29

### Patch Changes

- Updated dependencies [[`4500f1f482cdc19e0904be3b0e5922ceffc6de62`](https://github.com/vercel/vercel/commit/4500f1f482cdc19e0904be3b0e5922ceffc6de62), [`6d87d02723d4385ed1d08bb855fcc43f9466a984`](https://github.com/vercel/vercel/commit/6d87d02723d4385ed1d08bb855fcc43f9466a984)]:
  - @vercel/build-utils@13.2.17

## 5.5.28

### Patch Changes

- Updated dependencies [[`556d9b418d411e74bd59f682264a31dc71163026`](https://github.com/vercel/vercel/commit/556d9b418d411e74bd59f682264a31dc71163026), [`556d9b418d411e74bd59f682264a31dc71163026`](https://github.com/vercel/vercel/commit/556d9b418d411e74bd59f682264a31dc71163026)]:
  - @vercel/build-utils@13.2.16

## 5.5.27

### Patch Changes

- Updated dependencies [[`ee4463453cfe0711bf46491c080f97b196bdaa5a`](https://github.com/vercel/vercel/commit/ee4463453cfe0711bf46491c080f97b196bdaa5a)]:
  - @vercel/build-utils@13.2.15

## 5.5.26

### Patch Changes

- Updated dependencies [[`c762e424822819ba1bd8dd0f1fe6496741f7b586`](https://github.com/vercel/vercel/commit/c762e424822819ba1bd8dd0f1fe6496741f7b586)]:
  - @vercel/build-utils@13.2.14

## 5.5.25

### Patch Changes

- Updated dependencies [[`5f085b86b26310e027de5b757a4aac3ff88a9c02`](https://github.com/vercel/vercel/commit/5f085b86b26310e027de5b757a4aac3ff88a9c02)]:
  - @vercel/build-utils@13.2.13

## 5.5.24

### Patch Changes

- Updated dependencies [[`186967277069593406948c0e3099477ba43e181a`](https://github.com/vercel/vercel/commit/186967277069593406948c0e3099477ba43e181a)]:
  - @vercel/build-utils@13.2.12

## 5.5.23

### Patch Changes

- Updated dependencies [[`06bf941478bf7bfe479193ca77cfe3b00ff1a85e`](https://github.com/vercel/vercel/commit/06bf941478bf7bfe479193ca77cfe3b00ff1a85e)]:
  - @vercel/build-utils@13.2.11

## 5.5.22

### Patch Changes

- Updated dependencies [[`f46cab88668c148f2ff9728dd8cafc4f4ea6dda6`](https://github.com/vercel/vercel/commit/f46cab88668c148f2ff9728dd8cafc4f4ea6dda6)]:
  - @vercel/build-utils@13.2.10

## 5.5.21

### Patch Changes

- replace getRuntimeNodeVersion with getNodeVersion ([#14622](https://github.com/vercel/vercel/pull/14622))

- Updated dependencies [[`74a6b49c53a5cee731c89437b06fc875731c0a87`](https://github.com/vercel/vercel/commit/74a6b49c53a5cee731c89437b06fc875731c0a87)]:
  - @vercel/build-utils@13.2.9

## 5.5.20

### Patch Changes

- Remove getSpawnOptions ([#14604](https://github.com/vercel/vercel/pull/14604))

- Updated dependencies [[`92fe2dfd81c617fb733fec95a2547024d120a408`](https://github.com/vercel/vercel/commit/92fe2dfd81c617fb733fec95a2547024d120a408)]:
  - @vercel/build-utils@13.2.8

## 5.5.19

### Patch Changes

- Replace getNodeVersion with getRuntimeNodeVersion ([#14600](https://github.com/vercel/vercel/pull/14600))

- Updated dependencies [[`b7fe57260459697e7bb16fabde80f4caf147aec4`](https://github.com/vercel/vercel/commit/b7fe57260459697e7bb16fabde80f4caf147aec4), [`460443ef814240f03bb385f95f22431bf496b5fa`](https://github.com/vercel/vercel/commit/460443ef814240f03bb385f95f22431bf496b5fa)]:
  - @vercel/build-utils@13.2.7

## 5.5.18

### Patch Changes

- Cleanup esbuild and rolldown dependencies ([#14577](https://github.com/vercel/vercel/pull/14577))

- Updated dependencies [[`984164ff5f148fb6fd397902d16db780e9b98e6c`](https://github.com/vercel/vercel/commit/984164ff5f148fb6fd397902d16db780e9b98e6c), [`6d3c5b66324221f33290022897674af54461333e`](https://github.com/vercel/vercel/commit/6d3c5b66324221f33290022897674af54461333e)]:
  - @vercel/build-utils@13.2.6

## 5.5.17

### Patch Changes

- Updated dependencies [[`39c95ff6b643a63509571818e67a792df09fd71f`](https://github.com/vercel/vercel/commit/39c95ff6b643a63509571818e67a792df09fd71f), [`d63084dac296ccb2077ed742bc2ade0264da851d`](https://github.com/vercel/vercel/commit/d63084dac296ccb2077ed742bc2ade0264da851d)]:
  - @vercel/build-utils@13.2.5

## 5.5.16

### Patch Changes

- Updated dependencies [[`c55475f865ecf22f27b8b17f6fc98b9e1455ab5d`](https://github.com/vercel/vercel/commit/c55475f865ecf22f27b8b17f6fc98b9e1455ab5d)]:
  - @vercel/build-utils@13.2.4

## 5.5.15

### Patch Changes

- Use `workspace:*` for workspace dependencies ([#14396](https://github.com/vercel/vercel/pull/14396))

- Updated dependencies [[`6bdbf9e170507a973a53bd881c8c7ecbaa3a930c`](https://github.com/vercel/vercel/commit/6bdbf9e170507a973a53bd881c8c7ecbaa3a930c)]:
  - @vercel/build-utils@13.2.3

## 5.5.14

### Patch Changes

- Bump NFT dependency ([#14373](https://github.com/vercel/vercel/pull/14373))

- Updated dependencies [[`f9b8fb23d1d2f873c5c3a0534b12d1e463689bb6`](https://github.com/vercel/vercel/commit/f9b8fb23d1d2f873c5c3a0534b12d1e463689bb6)]:
  - @vercel/build-utils@13.2.2

## 5.5.13

### Patch Changes

- Disables auto instrumentation when the app has manual instrumentation setup ([#14345](https://github.com/vercel/vercel/pull/14345))

- Updated dependencies [[`2ac2f0ea5597a9cd242707fba3ed28a521a75da3`](https://github.com/vercel/vercel/commit/2ac2f0ea5597a9cd242707fba3ed28a521a75da3)]:
  - @vercel/build-utils@13.2.1

## 5.5.12

### Patch Changes

- Update NFT dependency ([#14357](https://github.com/vercel/vercel/pull/14357))

## 5.5.11

### Patch Changes

- Updated dependencies [[`2beb1222fbdde06e8a153521871c0a3b33228045`](https://github.com/vercel/vercel/commit/2beb1222fbdde06e8a153521871c0a3b33228045)]:
  - @vercel/build-utils@13.2.0

## 5.5.10

### Patch Changes

- Updated dependencies [[`fb70f3eef445879bcb28962a86c5691bff618f73`](https://github.com/vercel/vercel/commit/fb70f3eef445879bcb28962a86c5691bff618f73)]:
  - @vercel/build-utils@13.1.2

## 5.5.9

### Patch Changes

- Updated dependencies [[`a9340f6f5022eed96d1e42344b5bb67f1239ca41`](https://github.com/vercel/vercel/commit/a9340f6f5022eed96d1e42344b5bb67f1239ca41)]:
  - @vercel/build-utils@13.1.1

## 5.5.8

### Patch Changes

- Updated dependencies [[`0a1db0d2f42aa5c6f80541d6cadf3904d6131a80`](https://github.com/vercel/vercel/commit/0a1db0d2f42aa5c6f80541d6cadf3904d6131a80)]:
  - @vercel/build-utils@13.1.0

## 5.5.7

### Patch Changes

- Improve warning messages surrounding Elysia ([#14272](https://github.com/vercel/vercel/pull/14272))

- Updated dependencies [[`2329dff0836e8699922eed7e70326511f93dd9f8`](https://github.com/vercel/vercel/commit/2329dff0836e8699922eed7e70326511f93dd9f8)]:
  - @vercel/build-utils@13.0.2

## 5.5.6

### Patch Changes

- Revert "Remove getSpawnOptions" ([#14261](https://github.com/vercel/vercel/pull/14261))

- Use typescript 5 for backend builders ([#14252](https://github.com/vercel/vercel/pull/14252))

- Updated dependencies [[`6221d3c49375450891d4bb1bba9e9702132f671b`](https://github.com/vercel/vercel/commit/6221d3c49375450891d4bb1bba9e9702132f671b)]:
  - @vercel/build-utils@13.0.1

## 5.5.5

### Patch Changes

- Remove getSpawnOptions ([#14176](https://github.com/vercel/vercel/pull/14176))

- Updated dependencies [[`314a62920d965765c71b198ca672ff44242fd1fd`](https://github.com/vercel/vercel/commit/314a62920d965765c71b198ca672ff44242fd1fd)]:
  - @vercel/build-utils@13.0.0

## 5.5.4

### Patch Changes

- Updated dependencies [[`21214ebaf1077f1a9d1d7d4046bffe79db0196d2`](https://github.com/vercel/vercel/commit/21214ebaf1077f1a9d1d7d4046bffe79db0196d2)]:
  - @vercel/build-utils@12.2.4

## 5.5.3

### Patch Changes

- Add Elysia framework ([#14164](https://github.com/vercel/vercel/pull/14164))

- Updated dependencies [[`55a1f7691ab944e133a43fc859fb8f373c5982c0`](https://github.com/vercel/vercel/commit/55a1f7691ab944e133a43fc859fb8f373c5982c0)]:
  - @vercel/build-utils@12.2.3

## 5.5.2

### Patch Changes

- Updated dependencies [[`f843e147b71ce44af214647c78eab4a6109db98b`](https://github.com/vercel/vercel/commit/f843e147b71ce44af214647c78eab4a6109db98b)]:
  - @vercel/build-utils@12.2.2

## 5.5.1

### Patch Changes

- Updated dependencies [[`0e63b0b007dd5705434ff594e7576c86dda939bc`](https://github.com/vercel/vercel/commit/0e63b0b007dd5705434ff594e7576c86dda939bc)]:
  - @vercel/build-utils@12.2.1

## 5.5.0

### Minor Changes

- Add support for Bun through a vercel.json property ([#14130](https://github.com/vercel/vercel/pull/14130))

### Patch Changes

- Updated dependencies [[`970781cb50ebdb0379056abe1700bba4a53fcf7c`](https://github.com/vercel/vercel/commit/970781cb50ebdb0379056abe1700bba4a53fcf7c)]:
  - @vercel/build-utils@12.2.0

## 5.4.1

### Patch Changes

- Ensure `vc dev` uses project-level ts when available ([#14115](https://github.com/vercel/vercel/pull/14115))

## 5.4.0

### Minor Changes

- Add vc dev support for NestJS ([#14103](https://github.com/vercel/vercel/pull/14103))

### Patch Changes

- Updated dependencies [[`bcf9c18da437d9566eeff1fdaedb11abb00c080c`](https://github.com/vercel/vercel/commit/bcf9c18da437d9566eeff1fdaedb11abb00c080c)]:
  - @vercel/build-utils@12.1.3

## 5.3.26

### Patch Changes

- Updated dependencies [[`df38583152228b40060a5b11ef63c6a33cb12249`](https://github.com/vercel/vercel/commit/df38583152228b40060a5b11ef63c6a33cb12249)]:
  - @vercel/build-utils@12.1.2

## 5.3.25

### Patch Changes

- Updated dependencies [[`0fd2477a7510c7856c6d7e6622c72b712c285fe7`](https://github.com/vercel/vercel/commit/0fd2477a7510c7856c6d7e6622c72b712c285fe7)]:
  - @vercel/build-utils@12.1.1

## 5.3.24

### Patch Changes

- Add support for public asset folder for Hono preset ([#13958](https://github.com/vercel/vercel/pull/13958))

## 5.3.23

### Patch Changes

- Add support for inlclude/exclude files config from vercel.json ([#13946](https://github.com/vercel/vercel/pull/13946))

## 5.3.22

### Patch Changes

- Revert change to module resolution which slowed down Typescript builds for functions ([#13897](https://github.com/vercel/vercel/pull/13897))

## 5.3.21

### Patch Changes

- Add support for public asset folder for Express preset ([#13879](https://github.com/vercel/vercel/pull/13879))

## 5.3.20

### Patch Changes

- Support package.json#main field as the entrypoint ([#13846](https://github.com/vercel/vercel/pull/13846))

- Fix issue where install scripts from project settings didn't pick up the appropriate pnpm version ([#13846](https://github.com/vercel/vercel/pull/13846))

- Updated dependencies [[`fa9310f879f9e4c72c64bbf542e1e242914f800f`](https://github.com/vercel/vercel/commit/fa9310f879f9e4c72c64bbf542e1e242914f800f)]:
  - @vercel/build-utils@12.1.0

## 5.3.19

### Patch Changes

- Always compile `.mts` to ESM ([#13693](https://github.com/vercel/vercel/pull/13693))

## 5.3.18

### Patch Changes

- Updated dependencies [[`d1ca3ed3ac1b9830403dc9dc3520e963ef8bec8e`](https://github.com/vercel/vercel/commit/d1ca3ed3ac1b9830403dc9dc3520e963ef8bec8e)]:
  - @vercel/build-utils@12.0.0

## 5.3.17

### Patch Changes

- Add .cts support to express and hono builders ([#13828](https://github.com/vercel/vercel/pull/13828))

- Add support for http listener when it's not default exported ([#13826](https://github.com/vercel/vercel/pull/13826))

- Fix issue where install scripts from project settings didn't pick up the appropriate pnpm version ([#13840](https://github.com/vercel/vercel/pull/13840))

## 5.3.16

### Patch Changes

- Updated dependencies [[`6260486192ca407fc2d91f317ed81533548b8629`](https://github.com/vercel/vercel/commit/6260486192ca407fc2d91f317ed81533548b8629)]:
  - @vercel/static-config@3.1.2

## 5.3.15

### Patch Changes

- Add support for specifying an output directory for Express and Hono apps ([#13805](https://github.com/vercel/vercel/pull/13805))

- [next][node][redwood][remix] bump `@vercel/nft@0.30.1` ([#13818](https://github.com/vercel/vercel/pull/13818))

## 5.3.14

### Patch Changes

- Updated dependencies [[`28a41c6fddc7a3bc92fa54279063428b329e3104`](https://github.com/vercel/vercel/commit/28a41c6fddc7a3bc92fa54279063428b329e3104)]:
  - @vercel/build-utils@11.0.2

## 5.3.13

### Patch Changes

- Support running project build script for node builder if its being treated as the project's primary builder ([#13767](https://github.com/vercel/vercel/pull/13767))

## 5.3.12

### Patch Changes

- Add `.mts` support to node builder ([#13687](https://github.com/vercel/vercel/pull/13687))

- Skip lib check on node dev server ([#13696](https://github.com/vercel/vercel/pull/13696))

- Updated dependencies [[`8a020e07c2116833bbe39ee43f62efad9f7de0de`](https://github.com/vercel/vercel/commit/8a020e07c2116833bbe39ee43f62efad9f7de0de)]:
  - @vercel/build-utils@11.0.1

## 5.3.11

### Patch Changes

- Support fetchable apps out of the box for Node dev server. ([#13664](https://github.com/vercel/vercel/pull/13664))

  Support CommonJS for Hono

## 5.3.10

### Patch Changes

- Fix issue where .mjs files weren't transpiled properly for Hono ([#13658](https://github.com/vercel/vercel/pull/13658))

## 5.3.9

### Patch Changes

- Fix relative path issue when Hono builder uses the Node builder ([#13649](https://github.com/vercel/vercel/pull/13649))

## 5.3.8

### Patch Changes

- Fix issue with hono support in monorepos ([#13642](https://github.com/vercel/vercel/pull/13642))

## 5.3.7

### Patch Changes

- Adds framework detection and an associated builder for Hono. ([#13594](https://github.com/vercel/vercel/pull/13594))

- Updated dependencies [[`b79db72d870a8d2e98e36a7413c656ae80fed01f`](https://github.com/vercel/vercel/commit/b79db72d870a8d2e98e36a7413c656ae80fed01f)]:
  - @vercel/build-utils@11.0.0

## 5.3.6

### Patch Changes

- Reverting support for `preferredRegion` ([#13566](https://github.com/vercel/vercel/pull/13566))

- Updated dependencies [[`bae121f5ba238a7e98ac6159bc4cf36e23c33142`](https://github.com/vercel/vercel/commit/bae121f5ba238a7e98ac6159bc4cf36e23c33142)]:
  - @vercel/build-utils@10.6.7

## 5.3.5

### Patch Changes

- Updated dependencies [[`f37cd4e2eb35764a658f617643e2ab228191e7e2`](https://github.com/vercel/vercel/commit/f37cd4e2eb35764a658f617643e2ab228191e7e2)]:
  - @vercel/build-utils@10.6.6

## 5.3.4

### Patch Changes

- Updated dependencies [[`ed2d1c1ea934e803c5e656b1663034176aef2f27`](https://github.com/vercel/vercel/commit/ed2d1c1ea934e803c5e656b1663034176aef2f27)]:
  - @vercel/build-utils@10.6.5

## 5.3.3

### Patch Changes

- Updated dependencies [[`dc424e1b09230e35f4953e2c4d1ccdab18f57d8c`](https://github.com/vercel/vercel/commit/dc424e1b09230e35f4953e2c4d1ccdab18f57d8c)]:
  - @vercel/build-utils@10.6.4

## 5.3.2

### Patch Changes

- Updated dependencies [[`612f2af54c05ed758243122fe9ef2743c8ebd4c8`](https://github.com/vercel/vercel/commit/612f2af54c05ed758243122fe9ef2743c8ebd4c8), [`abf657ed5d52caa8965dcd3147174e940cca72b1`](https://github.com/vercel/vercel/commit/abf657ed5d52caa8965dcd3147174e940cca72b1)]:
  - @vercel/build-utils@10.6.3

## 5.3.1

### Patch Changes

- Updated dependencies [[`7103cde0b7e0468773d1c596e223105233260e40`](https://github.com/vercel/vercel/commit/7103cde0b7e0468773d1c596e223105233260e40)]:
  - @vercel/build-utils@10.6.2

## 5.3.0

### Minor Changes

- Allow to set Node.js runtime for middleware ([#13461](https://github.com/vercel/vercel/pull/13461))

## 5.2.2

### Patch Changes

- Updated dependencies [[`826539f0236c5532c473e2490da6ea797d363423`](https://github.com/vercel/vercel/commit/826539f0236c5532c473e2490da6ea797d363423), [`3c6cc512cf74439053b3614f95fcdf211c2d8a6d`](https://github.com/vercel/vercel/commit/3c6cc512cf74439053b3614f95fcdf211c2d8a6d), [`ff37e3c80d945d98696c05071b3b3c95fe78212f`](https://github.com/vercel/vercel/commit/ff37e3c80d945d98696c05071b3b3c95fe78212f)]:
  - @vercel/build-utils@10.6.1

## 5.2.1

### Patch Changes

- support `config.regions` and `config.preferredRegion` in functions ([#13386](https://github.com/vercel/vercel/pull/13386))

- Updated dependencies [[`6c8e763ab63c79e12c7d5455fd79cf158f43cc77`](https://github.com/vercel/vercel/commit/6c8e763ab63c79e12c7d5455fd79cf158f43cc77)]:
  - @vercel/static-config@3.1.1

## 5.2.0

### Minor Changes

- Allow configuring functions `architecture` via the `vercel.json` configuration ([#13344](https://github.com/vercel/vercel/pull/13344))

### Patch Changes

- Updated dependencies [[`36cd6a44bf4daf429babb430c7f1e3f7130d30ee`](https://github.com/vercel/vercel/commit/36cd6a44bf4daf429babb430c7f1e3f7130d30ee), [`0d86d9c3fa61ae91f0ed4ffe4c0c97655411468f`](https://github.com/vercel/vercel/commit/0d86d9c3fa61ae91f0ed4ffe4c0c97655411468f)]:
  - @vercel/build-utils@10.6.0
  - @vercel/static-config@3.1.0

## 5.1.16

### Patch Changes

- Bump @vercel/nft to latest ([#13312](https://github.com/vercel/vercel/pull/13312))

## 5.1.15

### Patch Changes

- Make backwards compatible with pnpm 10 ([#13268](https://github.com/vercel/vercel/pull/13268))

## 5.1.14

### Patch Changes

- Updated dependencies [[`9c5bcad83a8e8b75bd7371649d1287890f33bb47`](https://github.com/vercel/vercel/commit/9c5bcad83a8e8b75bd7371649d1287890f33bb47), [`6ada3b30626582e9bad11a450a6b79bb387d6d49`](https://github.com/vercel/vercel/commit/6ada3b30626582e9bad11a450a6b79bb387d6d49)]:
  - @vercel/build-utils@10.5.1

## 5.1.13

### Patch Changes

- [cli] get maxDuration from function configuration ([#13141](https://github.com/vercel/vercel/pull/13141))

- Updated dependencies [[`ac8efbbd20e6d006dfd050c452cf3ef28f7bb9a7`](https://github.com/vercel/vercel/commit/ac8efbbd20e6d006dfd050c452cf3ef28f7bb9a7)]:
  - @vercel/build-utils@10.5.0

## 5.1.12

### Patch Changes

- Updated dependencies [[`47e5335cadc62398600c456c09120582adb25c88`](https://github.com/vercel/vercel/commit/47e5335cadc62398600c456c09120582adb25c88)]:
  - @vercel/build-utils@10.4.0

## 5.1.11

### Patch Changes

- Updated dependencies [[`9f715de0aab615e5fb506a3a905a8076134e9f95`](https://github.com/vercel/vercel/commit/9f715de0aab615e5fb506a3a905a8076134e9f95), [`ae369a7b89bd328504b1c0a5fe83d4affb13e71f`](https://github.com/vercel/vercel/commit/ae369a7b89bd328504b1c0a5fe83d4affb13e71f)]:
  - @vercel/build-utils@10.3.2

## 5.1.10

### Patch Changes

- Updated dependencies [[`55008433b9ed9fe565142285f548f6d84cc021cc`](https://github.com/vercel/vercel/commit/55008433b9ed9fe565142285f548f6d84cc021cc), [`5155a42d1c193b0aba412c8d6be74782d40057ac`](https://github.com/vercel/vercel/commit/5155a42d1c193b0aba412c8d6be74782d40057ac), [`70bec851b77ec3093723da2fbadfd82ea7ffd5f3`](https://github.com/vercel/vercel/commit/70bec851b77ec3093723da2fbadfd82ea7ffd5f3)]:
  - @vercel/build-utils@10.3.1

## 5.1.9

### Patch Changes

- Updated dependencies [[`5211cd0493b9ec7e352860d1fd238d7fae1e9a5b`](https://github.com/vercel/vercel/commit/5211cd0493b9ec7e352860d1fd238d7fae1e9a5b), [`9143b8ccecbc7d3427a5534acfb00a0493e92fb2`](https://github.com/vercel/vercel/commit/9143b8ccecbc7d3427a5534acfb00a0493e92fb2)]:
  - @vercel/build-utils@10.3.0

## 5.1.8

### Patch Changes

- Updated dependencies [[`adb1f80db1337f10c6310e3d05bbabb7bac3f05d`](https://github.com/vercel/vercel/commit/adb1f80db1337f10c6310e3d05bbabb7bac3f05d), [`00c622d4497d37932d17571854c19bd2340d5c36`](https://github.com/vercel/vercel/commit/00c622d4497d37932d17571854c19bd2340d5c36), [`ef75bcc0ef2400f4f704f500b09a0f20e1f0d0a0`](https://github.com/vercel/vercel/commit/ef75bcc0ef2400f4f704f500b09a0f20e1f0d0a0), [`1b5c53642abca43ce6223f1f58d1586ee2fd87b1`](https://github.com/vercel/vercel/commit/1b5c53642abca43ce6223f1f58d1586ee2fd87b1)]:
  - @vercel/build-utils@10.2.0

## 5.1.7

### Patch Changes

- Updated dependencies [[`09c9c9fb0bb1ca4c23a7f1547c4d51b05f4eae24`](https://github.com/vercel/vercel/commit/09c9c9fb0bb1ca4c23a7f1547c4d51b05f4eae24)]:
  - @vercel/build-utils@10.1.0

## 5.1.6

### Patch Changes

- Updated dependencies [[`5f8cc837c400ee7b493caa03931310637193ed24`](https://github.com/vercel/vercel/commit/5f8cc837c400ee7b493caa03931310637193ed24), [`f25215c31d972cacb29ad254e768f993445e2a07`](https://github.com/vercel/vercel/commit/f25215c31d972cacb29ad254e768f993445e2a07), [`244c4101e68edcc82c920e713172a7d109916f03`](https://github.com/vercel/vercel/commit/244c4101e68edcc82c920e713172a7d109916f03), [`c98677c379b92654b6e9d03bef5f7ec1173cb93d`](https://github.com/vercel/vercel/commit/c98677c379b92654b6e9d03bef5f7ec1173cb93d)]:
  - @vercel/build-utils@10.0.1

## 5.1.5

### Patch Changes

- Updated dependencies [[`e4972fa9adbecd19687aff71ec22b46ce0f3a4fb`](https://github.com/vercel/vercel/commit/e4972fa9adbecd19687aff71ec22b46ce0f3a4fb)]:
  - @vercel/build-utils@10.0.0

## 5.1.4

### Patch Changes

- Updated dependencies [[`3688e7b3206f69f2456a9963c9e30077cab3fbd4`](https://github.com/vercel/vercel/commit/3688e7b3206f69f2456a9963c9e30077cab3fbd4), [`c93dbecb641890d2936547395d7744a5c197800a`](https://github.com/vercel/vercel/commit/c93dbecb641890d2936547395d7744a5c197800a)]:
  - @vercel/build-utils@9.3.1

## 5.1.3

### Patch Changes

- Updated dependencies [[`cc0b7194b119f72f59f77f9fba7e7a1188dac03c`](https://github.com/vercel/vercel/commit/cc0b7194b119f72f59f77f9fba7e7a1188dac03c)]:
  - @vercel/build-utils@9.3.0

## 5.1.2

### Patch Changes

- Updated dependencies [[`5c404c56702ff8685628ffe0db8a90e8cb87568a`](https://github.com/vercel/vercel/commit/5c404c56702ff8685628ffe0db8a90e8cb87568a)]:
  - @vercel/build-utils@9.2.1

## 5.1.1

### Patch Changes

- better path-to-regexp diff logging ([#12962](https://github.com/vercel/vercel/pull/12962))

## 5.1.0

### Minor Changes

- Add .yarn/cache to build cache ([#12961](https://github.com/vercel/vercel/pull/12961))

### Patch Changes

- Updated dependencies [[`5c696af2b40f0fc368e84cafa6d82b2ce998fc19`](https://github.com/vercel/vercel/commit/5c696af2b40f0fc368e84cafa6d82b2ce998fc19)]:
  - @vercel/build-utils@9.2.0

## 5.0.5

### Patch Changes

- Updated dependencies [[`b52b7e3a8cd775d56149683cb809b7ad9c77a514`](https://github.com/vercel/vercel/commit/b52b7e3a8cd775d56149683cb809b7ad9c77a514)]:
  - @vercel/build-utils@9.1.1

## 5.0.4

### Patch Changes

- log diff between current and updated versions of path-to-regexp ([#12926](https://github.com/vercel/vercel/pull/12926))

## 5.0.3

### Patch Changes

- Fix requests failing due to the presence of `Transfer-Encoding` header in edge-function dev server. ([#10701](https://github.com/vercel/vercel/pull/10701))

- Split `build()`, `prepareCache()` and `startDevServer()` into separate files ([#12872](https://github.com/vercel/vercel/pull/12872))

- Updated dependencies [[`745404610a836fa6c2068c5c192d2f3e8b86918f`](https://github.com/vercel/vercel/commit/745404610a836fa6c2068c5c192d2f3e8b86918f), [`3a5507fd1459c77b4491f1c9c3a64ad42e4ff009`](https://github.com/vercel/vercel/commit/3a5507fd1459c77b4491f1c9c3a64ad42e4ff009)]:
  - @vercel/build-utils@9.1.0

## 5.0.2

### Patch Changes

- Upgrade @vercel/nft to 0.27.10 ([#12109](https://github.com/vercel/vercel/pull/12109))

- Updated dependencies [[`e570a1660c2b18a41d8c3985e645a175a44a5ea4`](https://github.com/vercel/vercel/commit/e570a1660c2b18a41d8c3985e645a175a44a5ea4)]:
  - @vercel/build-utils@9.0.1

## 5.0.1

### Patch Changes

- Updated dependencies [[`e6b0343585cc3cdf02467fd3264b1f57b2ffb0da`](https://github.com/vercel/vercel/commit/e6b0343585cc3cdf02467fd3264b1f57b2ffb0da), [`e6b0343585cc3cdf02467fd3264b1f57b2ffb0da`](https://github.com/vercel/vercel/commit/e6b0343585cc3cdf02467fd3264b1f57b2ffb0da), [`e6b0343585cc3cdf02467fd3264b1f57b2ffb0da`](https://github.com/vercel/vercel/commit/e6b0343585cc3cdf02467fd3264b1f57b2ffb0da)]:
  - @vercel/build-utils@9.0.0

## 5.0.0

### Major Changes

- [remix-builder][node][routing-utils] revert path-to-regexp updates ([#12746](https://github.com/vercel/vercel/pull/12746))

## 4.0.0

### Major Changes

- update path-to-regexp ([#12734](https://github.com/vercel/vercel/pull/12734))

### Patch Changes

- Updated dependencies [[`7c3114ff8a1bdf0933c008a83e46c3d8f6dfcf7d`](https://github.com/vercel/vercel/commit/7c3114ff8a1bdf0933c008a83e46c3d8f6dfcf7d)]:
  - @vercel/build-utils@8.8.0

## 3.2.29

### Patch Changes

- update express even more ([#12703](https://github.com/vercel/vercel/pull/12703))

- Updated dependencies [[`a35f77e5dddc4faa6c4492b2b3c6971e7200749e`](https://github.com/vercel/vercel/commit/a35f77e5dddc4faa6c4492b2b3c6971e7200749e)]:
  - @vercel/build-utils@8.7.0

## 3.2.28

### Patch Changes

- [cli] bump express version ([#12689](https://github.com/vercel/vercel/pull/12689))

## 3.2.27

### Patch Changes

- Updated dependencies [[`d5474ec05886abfb2fc5dd69c54072a7c34498b5`](https://github.com/vercel/vercel/commit/d5474ec05886abfb2fc5dd69c54072a7c34498b5)]:
  - @vercel/build-utils@8.6.0

## 3.2.26

### Patch Changes

- Updated dependencies [[`a97f3f13ea3f27fd143e7692544bbd4919771a7a`](https://github.com/vercel/vercel/commit/a97f3f13ea3f27fd143e7692544bbd4919771a7a)]:
  - @vercel/build-utils@8.5.0

## 3.2.25

### Patch Changes

- Updated dependencies [[`79fbf1c95f4fa9bfe6af17aa3e13cf18424fc521`](https://github.com/vercel/vercel/commit/79fbf1c95f4fa9bfe6af17aa3e13cf18424fc521)]:
  - @vercel/error-utils@2.0.3

## 3.2.24

### Patch Changes

- Updated dependencies [[`5a6605bbd99c3b4c3f06fc315dd3978fe7801d00`](https://github.com/vercel/vercel/commit/5a6605bbd99c3b4c3f06fc315dd3978fe7801d00)]:
  - @vercel/build-utils@8.4.12

## 3.2.23

### Patch Changes

- Updated dependencies [[`d01c6b98d6f5f2718b69edec71b4aec40822bfe6`](https://github.com/vercel/vercel/commit/d01c6b98d6f5f2718b69edec71b4aec40822bfe6), [`3a2c2529c642cc2efc11d08a18f2da2ff423b15f`](https://github.com/vercel/vercel/commit/3a2c2529c642cc2efc11d08a18f2da2ff423b15f)]:
  - @vercel/build-utils@8.4.11

## 3.2.22

### Patch Changes

- Updated dependencies [[`6bc94805af7550967ca675194b5b956284da8797`](https://github.com/vercel/vercel/commit/6bc94805af7550967ca675194b5b956284da8797)]:
  - @vercel/build-utils@8.4.10

## 3.2.21

### Patch Changes

- Updated dependencies [[`dfad4af5c65a565e0afe28731d3918d03d5085b2`](https://github.com/vercel/vercel/commit/dfad4af5c65a565e0afe28731d3918d03d5085b2)]:
  - @vercel/build-utils@8.4.9

## 3.2.20

### Patch Changes

- Updated dependencies [[`226028a8f205a4f795ce8dfdeffc0265cca8d9e2`](https://github.com/vercel/vercel/commit/226028a8f205a4f795ce8dfdeffc0265cca8d9e2)]:
  - @vercel/build-utils@8.4.8

## 3.2.19

### Patch Changes

- Updated dependencies [[`a6227a56d7feec77b5355d2cd5fc07f151021d73`](https://github.com/vercel/vercel/commit/a6227a56d7feec77b5355d2cd5fc07f151021d73), [`e312d610177b28cf1592b18ca85b8d4e088ffc05`](https://github.com/vercel/vercel/commit/e312d610177b28cf1592b18ca85b8d4e088ffc05)]:
  - @vercel/build-utils@8.4.7

## 3.2.18

### Patch Changes

- Updated dependencies [[`5431ffd5de6a572f247e63f737576b4a04884f7b`](https://github.com/vercel/vercel/commit/5431ffd5de6a572f247e63f737576b4a04884f7b)]:
  - @vercel/build-utils@8.4.6

## 3.2.17

### Patch Changes

- Updated dependencies [[`62f434a79fe25009e63fcaefda0abe283c590f58`](https://github.com/vercel/vercel/commit/62f434a79fe25009e63fcaefda0abe283c590f58)]:
  - @vercel/build-utils@8.4.5

## 3.2.16

### Patch Changes

- Updated dependencies [[`2dab096e952c25521bac2537039ed7ca15675095`](https://github.com/vercel/vercel/commit/2dab096e952c25521bac2537039ed7ca15675095)]:
  - @vercel/build-utils@8.4.4

## 3.2.15

### Patch Changes

- Updated dependencies [[`f1904566e5c24919425fc2b6c8c84f25f3478e74`](https://github.com/vercel/vercel/commit/f1904566e5c24919425fc2b6c8c84f25f3478e74)]:
  - @vercel/build-utils@8.4.3

## 3.2.14

### Patch Changes

- Updated dependencies [[`8e90f4156`](https://github.com/vercel/vercel/commit/8e90f415663226411ee6f294e30331a95806e53e)]:
  - @vercel/build-utils@8.4.2

## 3.2.13

### Patch Changes

- Updated dependencies [[`04e15410f`](https://github.com/vercel/vercel/commit/04e15410f09453c528c133d1432fd8b183c5097c)]:
  - @vercel/build-utils@8.4.1

## 3.2.12

### Patch Changes

- Updated dependencies [[`49c95b77a`](https://github.com/vercel/vercel/commit/49c95b77a2cea23c6f98c5e084dbe35d081b40bc)]:
  - @vercel/build-utils@8.4.0

## 3.2.11

### Patch Changes

- Updated dependencies [[`40b7ee0d2`](https://github.com/vercel/vercel/commit/40b7ee0d297c212961279639d9c73d4fed2312f8), [`78a3be23e`](https://github.com/vercel/vercel/commit/78a3be23edff1e59a09a75a8adc2013a5a53fb1d)]:
  - @vercel/build-utils@8.3.9

## 3.2.10

### Patch Changes

- Updated dependencies [[`06337ed0b`](https://github.com/vercel/vercel/commit/06337ed0bb1ab4becd1554642c162c75bdcc91c2), [`2fc9e6d81`](https://github.com/vercel/vercel/commit/2fc9e6d8104a3d6308873ef8dafa27c32f0b97be)]:
  - @vercel/build-utils@8.3.8

## 3.2.9

### Patch Changes

- Updated dependencies [[`c6d469595`](https://github.com/vercel/vercel/commit/c6d469595372d53398c3f2eb35b644a22c56e4f6)]:
  - @vercel/build-utils@8.3.7

## 3.2.8

### Patch Changes

- Updated dependencies [[`bec80e76a`](https://github.com/vercel/vercel/commit/bec80e76afe546072d4138f3ed3d6eda56d3f370)]:
  - @vercel/build-utils@8.3.6

## 3.2.7

### Patch Changes

- Updated dependencies [[`9d9b2fee6`](https://github.com/vercel/vercel/commit/9d9b2fee64b5638a313366ccb3eb2e0b337b4750)]:
  - @vercel/build-utils@8.3.5

## 3.2.6

### Patch Changes

- Updated dependencies [[`ae2bdab65`](https://github.com/vercel/vercel/commit/ae2bdab6544d76687785b40eded0a40e3ea477ff)]:
  - @vercel/build-utils@8.3.4

## 3.2.5

### Patch Changes

- Updated dependencies [[`9290c57b8`](https://github.com/vercel/vercel/commit/9290c57b83cc45a428e4ce96dd4402f97ec7f821)]:
  - @vercel/build-utils@8.3.3

## 3.2.4

### Patch Changes

- Upgrade to @vercel/nft 0.27.3 with a bug fix for browser mapping support ([#11841](https://github.com/vercel/vercel/pull/11841))

## 3.2.3

### Patch Changes

- Updated dependencies [[`3eb40c8c2`](https://github.com/vercel/vercel/commit/3eb40c8c2d205ff3c237774eb0b63135c9298d5d)]:
  - @vercel/build-utils@8.3.2

## 3.2.2

### Patch Changes

- Updated dependencies [[`fc82c3dac`](https://github.com/vercel/vercel/commit/fc82c3dac762c38ee74d6586c9bfe2f402b3fe57)]:
  - @vercel/build-utils@8.3.1

## 3.2.1

### Patch Changes

- Updated dependencies [[`394eddb2a`](https://github.com/vercel/vercel/commit/394eddb2a9f4d9096315fe53f8d27a5401900e5f), [`b9d18c583`](https://github.com/vercel/vercel/commit/b9d18c5835ff16316fafb854eb6447df9c841b98)]:
  - @vercel/build-utils@8.3.0

## 3.2.0

### Minor Changes

- Ignore `shouldAddHelpers` when exporting a server to match production ([#11738](https://github.com/vercel/vercel/pull/11738))

### Patch Changes

- Update undici dep to address vulnerabilities ([#11749](https://github.com/vercel/vercel/pull/11749))

## 3.1.7

### Patch Changes

- Upgrade to @vercel/nft 0.27.2 with browser remapping support ([#11700](https://github.com/vercel/vercel/pull/11700))

- Updated dependencies [[`5c12ed695`](https://github.com/vercel/vercel/commit/5c12ed69500ceff6a9dc544eab0acd7af64c044a), [`21444a38e`](https://github.com/vercel/vercel/commit/21444a38e50ed680c91b0e3955f15e378eeda64b), [`06d2d860e`](https://github.com/vercel/vercel/commit/06d2d860e47aed792247bf929805b180ed6e2dab)]:
  - @vercel/build-utils@8.2.2

## 3.1.6

### Patch Changes

- Updated dependencies [[`83741a0eb`](https://github.com/vercel/vercel/commit/83741a0eb9e44457b083e8790a11eb89984e6357)]:
  - @vercel/build-utils@8.2.1

## 3.1.5

### Patch Changes

- Updated dependencies [[`d3c1267e2`](https://github.com/vercel/vercel/commit/d3c1267e24082789ea6382cf6af81dd40df288ff), [`ccd7eb1fb`](https://github.com/vercel/vercel/commit/ccd7eb1fb78f7ac9effdbe1935de3bda82c97fe3)]:
  - @vercel/build-utils@8.2.0

## 3.1.4

### Patch Changes

- Updated dependencies [[`ad6945435`](https://github.com/vercel/vercel/commit/ad69454352b519b2b0ed326f245c779530554bf2)]:
  - @vercel/build-utils@8.1.3

## 3.1.3

### Patch Changes

- Updated dependencies [[`1682ad43d`](https://github.com/vercel/vercel/commit/1682ad43d0064b22b1248a7e946746b838f00076)]:
  - @vercel/build-utils@8.1.2

## 3.1.2

### Patch Changes

- Updated dependencies [[`2f7a6ed5f`](https://github.com/vercel/vercel/commit/2f7a6ed5f92d454000f92247d3b6548e2064f4e6)]:
  - @vercel/build-utils@8.1.1

## 3.1.1

### Patch Changes

- Bump `@vercel/nft@0.27.0` ([#11580](https://github.com/vercel/vercel/pull/11580))

- Updated dependencies [[`5014b1e82`](https://github.com/vercel/vercel/commit/5014b1e82a46181baeb727ffe6d14000b6a4b1d7)]:
  - @vercel/build-utils@8.1.0

## 3.1.0

### Minor Changes

- Make waitUntil consistent for Node.js & Edge ([#11553](https://github.com/vercel/vercel/pull/11553))

## 3.0.28

### Patch Changes

- Updated dependencies [[`15475c8a2`](https://github.com/vercel/vercel/commit/15475c8a2c303a1dd189ba24044fac750280dd2e), [`21f5e7375`](https://github.com/vercel/vercel/commit/21f5e7375e4cb4ceed98ab56486d09a85fa3894d)]:
  - @vercel/build-utils@8.0.0

## 3.0.27

### Patch Changes

- Updated dependencies [[`2826563ff`](https://github.com/vercel/vercel/commit/2826563ffab7ab01d3c85def2cad8c4041cd88b1)]:
  - @vercel/build-utils@7.12.0

## 3.0.26

### Patch Changes

- Fix issue with serverless function on docker ([#11226](https://github.com/vercel/vercel/pull/11226))

- Add import and require ts-node files for TypeScript in `vc dev` ([#11371](https://github.com/vercel/vercel/pull/11371))

- Updated dependencies [[`73b112b1f`](https://github.com/vercel/vercel/commit/73b112b1f74480e1bb941e1b754105fc7dace401)]:
  - @vercel/build-utils@7.11.0

## 3.0.25

### Patch Changes

- Updated dependencies [[`1825b58df`](https://github.com/vercel/vercel/commit/1825b58df8d783e79f0addf262618f422246f4b3)]:
  - @vercel/build-utils@7.10.0

## 3.0.24

### Patch Changes

- Updated dependencies [[`11218a179`](https://github.com/vercel/vercel/commit/11218a179870a5420c5a6ff720cd4aec4f7e1c5e)]:
  - @vercel/build-utils@7.9.1

## 3.0.23

### Patch Changes

- Updated dependencies [[`8ea93839c`](https://github.com/vercel/vercel/commit/8ea93839ccc70816f3ece9d7cfdb857aa7a4b015)]:
  - @vercel/build-utils@7.9.0

## 3.0.22

### Patch Changes

- Updated dependencies [[`908e7837d`](https://github.com/vercel/vercel/commit/908e7837d55bc02e708f402c700e00208415e954), [`5e3656ec1`](https://github.com/vercel/vercel/commit/5e3656ec1b3f0561091636582715ba09ddd8cb2d)]:
  - @vercel/build-utils@7.8.0

## 3.0.21

### Patch Changes

- Updated dependencies [[`37b193c84`](https://github.com/vercel/vercel/commit/37b193c845d8b63d93bb0017fbc1a6a35306ef1f)]:
  - @vercel/build-utils@7.7.1

## 3.0.20

### Patch Changes

- bump `@vercel/nft@0.26.4` ([#11155](https://github.com/vercel/vercel/pull/11155))

## 3.0.19

### Patch Changes

- build: upgrade edge-runtime ([#11148](https://github.com/vercel/vercel/pull/11148))

- refactor: simplify content-length check ([#11150](https://github.com/vercel/vercel/pull/11150))

- Updated dependencies [[`24c3dd282`](https://github.com/vercel/vercel/commit/24c3dd282d7714cd63d2b94fb94745c45fdc79ab)]:
  - @vercel/build-utils@7.7.0

## 3.0.18

### Patch Changes

- [node][next][redwood][remix] bump `@vercel/nft@0.26.3` ([#11115](https://github.com/vercel/vercel/pull/11115))

- Updated dependencies [[`b6ed28b9b`](https://github.com/vercel/vercel/commit/b6ed28b9b1712f882c93fe053b70d3eb1df21819), [`8ba0ce932`](https://github.com/vercel/vercel/commit/8ba0ce932434c6295fedb5307bee59a804b7e6a8), [`0d034b682`](https://github.com/vercel/vercel/commit/0d034b6820c0f3252949c0ffc483048c5aac7f04), [`abaa700ce`](https://github.com/vercel/vercel/commit/abaa700cea44c723cfc851baa2dfe9e1ae2e8a5c)]:
  - @vercel/build-utils@7.6.0

## 3.0.17

### Patch Changes

- Updated dependencies [[`cdddb33ad`](https://github.com/vercel/vercel/commit/cdddb33ad49f6080c49f4fff3767e6111acd0bbe)]:
  - @vercel/build-utils@7.5.1

## 3.0.16

### Patch Changes

- Deprecate `EdgeFunction#name` property ([#11010](https://github.com/vercel/vercel/pull/11010))

- Updated dependencies [[`98040ec24`](https://github.com/vercel/vercel/commit/98040ec24e1ee585865d11eb216b6525d39d209e)]:
  - @vercel/build-utils@7.5.0

## 3.0.15

### Patch Changes

- Await waitUntil promises to resolve before exiting ([#10915](https://github.com/vercel/vercel/pull/10915))

- [next][node][redwood][remix] Bump `@vercel/nft@0.26.1` ([#11009](https://github.com/vercel/vercel/pull/11009))

## 3.0.14

### Patch Changes

- Updated dependencies [[`67fa2f3dd`](https://github.com/vercel/vercel/commit/67fa2f3dd6a6d5a3504b7f9081e56deff7b36eab)]:
  - @vercel/build-utils@7.4.1

## 3.0.13

### Patch Changes

- Updated dependencies [[`4d63d9e95`](https://github.com/vercel/vercel/commit/4d63d9e954549d811063d259250d1865b7de2ba1)]:
  - @vercel/build-utils@7.4.0

## 3.0.12

### Patch Changes

- Updated dependencies [[`dfe47f6e6`](https://github.com/vercel/vercel/commit/dfe47f6e6c1d395ae24d802f4b7c98e39b9f90f4)]:
  - @vercel/build-utils@7.3.0

## 3.0.11

### Patch Changes

- Updated dependencies [[`88da7463c`](https://github.com/vercel/vercel/commit/88da7463ce12df91d49fbde85cb617030d55f558)]:
  - @vercel/build-utils@7.2.5

## 3.0.10

### Patch Changes

- Updated dependencies [[`65dec5b7e`](https://github.com/vercel/vercel/commit/65dec5b7e752f4da8fe0ffdb25215170453f6f8b)]:
  - @vercel/build-utils@7.2.4

## 3.0.9

### Patch Changes

- Replace usage of `fetch` with `undici.request` ([#10767](https://github.com/vercel/vercel/pull/10767))

## 3.0.8

### Patch Changes

- bump: edge-runtime ([#10712](https://github.com/vercel/vercel/pull/10712))

- Updated dependencies [[`0861dc8fb`](https://github.com/vercel/vercel/commit/0861dc8fbcea1037626b00664a4b6c22f1b0a7ed), [`34dd9c091`](https://github.com/vercel/vercel/commit/34dd9c0918585cf6d3b04bddd9158978b0b4192f)]:
  - @vercel/build-utils@7.2.3
  - @vercel/error-utils@2.0.2

## 3.0.7

### Patch Changes

- Revert "[next][node][redwood][remix] Update @vercel/nft (#10540)" ([#10633](https://github.com/vercel/vercel/pull/10633))

- Update `@vercel/nft` to 0.24.2 ([#10644](https://github.com/vercel/vercel/pull/10644))

- Updated dependencies [[`2f5b0aeeb`](https://github.com/vercel/vercel/commit/2f5b0aeeb183ed3ea8cbc68cb3bc3c949c486ada)]:
  - @vercel/build-utils@7.2.2

## 3.0.6

### Patch Changes

- Use "esbuild" to build package ([#10553](https://github.com/vercel/vercel/pull/10553))

- Update `@vercel/nft` to v0.24.1. ([#10540](https://github.com/vercel/vercel/pull/10540))

- Updated dependencies [[`decdf27fb`](https://github.com/vercel/vercel/commit/decdf27fb5ca914fe50a9320c4fd50ef79d2fbb3)]:
  - @vercel/build-utils@7.2.1

## 3.0.5

### Patch Changes

- [node] upgrade edge-runtime ([#10451](https://github.com/vercel/vercel/pull/10451))

- Updated dependencies [[`50e04dd85`](https://github.com/vercel/vercel/commit/50e04dd8584664c842a86c15d92d654f4ea8dcbb), [`45b73c7e8`](https://github.com/vercel/vercel/commit/45b73c7e86458564dc0bab007f6f6365c4c4ab5d), [`d8bc570f6`](https://github.com/vercel/vercel/commit/d8bc570f604950d97156d4f33c8accecf3b3b28f)]:
  - @vercel/build-utils@7.2.0

## 3.0.4

### Patch Changes

- remove console.log ([#10417](https://github.com/vercel/vercel/pull/10417))

- Updated dependencies [[`5609a1187`](https://github.com/vercel/vercel/commit/5609a1187be9d6cf8d5f16825690c5ea72f17dc5), [`1b4de4a98`](https://github.com/vercel/vercel/commit/1b4de4a986f7a612aac834ebae3ec7bb9e9b8cf8)]:
  - @vercel/build-utils@7.1.1

## 3.0.3

### Patch Changes

- Updated dependencies [[`9e3827c78`](https://github.com/vercel/vercel/commit/9e3827c785e1bc45f2bed421132167381481770f)]:
  - @vercel/build-utils@7.1.0

## 3.0.2

### Patch Changes

- upgrade edge-runtime ([#10385](https://github.com/vercel/vercel/pull/10385))

- use `undici` instead of `node-fetch` ([#10387](https://github.com/vercel/vercel/pull/10387))

## 3.0.1

### Patch Changes

- Updated dependencies [[`96f99c714`](https://github.com/vercel/vercel/commit/96f99c714715651b85eb7a03f58ecc9e1316d156)]:
  - @vercel/error-utils@2.0.1

## 3.0.0

### Major Changes

- BREAKING CHANGE: Drop Node.js 14, bump minimum to Node.js 16 ([#10369](https://github.com/vercel/vercel/pull/10369))

### Patch Changes

- Updated dependencies [[`37f5c6270`](https://github.com/vercel/vercel/commit/37f5c6270058336072ca733673ea72dd6c56bd6a)]:
  - @vercel/build-utils@7.0.0
  - @vercel/error-utils@2.0.0
  - @vercel/static-config@3.0.0

## 2.15.10

### Patch Changes

- Update 'edge-runtime' to 2.4.4 ([#10255](https://github.com/vercel/vercel/pull/10255))

- `edge-light` condition interoperability with `vercel dev` ([#10313](https://github.com/vercel/vercel/pull/10313))

## 2.15.9

### Patch Changes

- Updated dependencies [[`a8ecf40d6`](https://github.com/vercel/vercel/commit/a8ecf40d6f50e2fc8b13b02c8ef50b3dcafad3a6)]:
  - @vercel/build-utils@6.8.3

## 2.15.8

### Patch Changes

- Move `@types/content-type` to dev dependency ([#10292](https://github.com/vercel/vercel/pull/10292))

- fix: compress condition ([#10288](https://github.com/vercel/vercel/pull/10288))

## 2.15.7

### Patch Changes

- fix: move content-type as dependency ([#10274](https://github.com/vercel/vercel/pull/10274))

## 2.15.6

### Patch Changes

- [node] fix: runs edge user code inside IIFE ([#10220](https://github.com/vercel/vercel/pull/10220))

## 2.15.5

### Patch Changes

- Updated dependencies [[`0750517af`](https://github.com/vercel/vercel/commit/0750517af99aea41410d4f1f772ce427699554e7)]:
  - @vercel/build-utils@6.8.2

## 2.15.4

### Patch Changes

- [node] fix decompress mismatching ([#10184](https://github.com/vercel/vercel/pull/10184))

- Updated dependencies [[`7021279b2`](https://github.com/vercel/vercel/commit/7021279b284f314a4d1bdbb4306b4c22291efa08)]:
  - @vercel/build-utils@6.8.1

## 2.15.3

### Patch Changes

- Updated dependencies [[`346892210`](https://github.com/vercel/vercel/commit/3468922108f411482a72acd0331f0f2ee52a6d4c)]:
  - @vercel/build-utils@6.8.0

## 2.15.2

### Patch Changes

- add tests to getBodyParser helper ([#10109](https://github.com/vercel/vercel/pull/10109))

- [node] use `undici.Websocket` when is possible ([#10051](https://github.com/vercel/vercel/pull/10051))

## 2.15.1

### Patch Changes

- handle undefined content type in `vc dev` ([#10077](https://github.com/vercel/vercel/pull/10077))

## 2.15.0

### Minor Changes

- Add maxDuration config support for vc node deployments ([#10028](https://github.com/vercel/vercel/pull/10028))

- [node] Add isomorphic functions ([#9947](https://github.com/vercel/vercel/pull/9947))

## 2.14.5

### Patch Changes

- Updated dependencies [[`cd35071f6`](https://github.com/vercel/vercel/commit/cd35071f609d615d47bc04634c123b33768436cb)]:
  - @vercel/build-utils@6.7.5

## 2.14.4

### Patch Changes

- Updated dependencies [[`c7bcea408`](https://github.com/vercel/vercel/commit/c7bcea408131df2d65338e50ce319a6d8e4a8a82)]:
  - @vercel/build-utils@6.7.4

## 2.14.3

### Patch Changes

- Updated dependencies [[`71b9f3a94`](https://github.com/vercel/vercel/commit/71b9f3a94b7922607f8f24bf7b2bd1742e62cc05)]:
  - @vercel/build-utils@6.7.3
