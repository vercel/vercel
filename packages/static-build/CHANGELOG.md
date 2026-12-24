# @vercel/static-build

## 38.0.0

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
  - @vercel/gatsby-plugin-vercel-builder@2.2.99

## 37.0.0

### Patch Changes

- Updated dependencies [a5dd3aa]
- Updated dependencies [dcc9399]
  - @vercel/build-utils@15.13.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.98

## 36.0.1

### Patch Changes

- 49d3052: Fix three causes of failed Windows unit jobs in CI. The `@vercel/backends` tests extract a Lambda with `tar.exe` on Windows, because Git for Windows 2.56.1.2 does not include `unzip`. The `@vercel/static-build` Build Output API tests build a copy of their fixture outside the repository, so they do not run `pnpm install` for the full workspace. The unit job runs its setup actions in sequence.
- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.
- Updated dependencies [9e9c9e6]
  - @vercel/build-utils@15.12.1
  - @vercel/gatsby-plugin-vercel-builder@2.2.97
  - @vercel/static-config@3.4.5

## 36.0.0

### Patch Changes

- Updated dependencies [247d749]
- Updated dependencies [ffcf491]
  - @vercel/build-utils@15.12.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.96

## 35.0.0

### Patch Changes

- Updated dependencies [683841a]
  - @vercel/build-utils@15.11.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.95

## 34.0.0

### Patch Changes

- Updated dependencies [be58945]
- Updated dependencies [bfbd4ee]
- Updated dependencies [b0e7468]
  - @vercel/build-utils@15.10.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.94

## 33.0.1

### Patch Changes

- b693c20: `vercel deploy` now uploads `.dockerignore` files, so a container build from the CLI applies the same ignore rules as a build from Git. `@vercel/static` and `@vercel/static-build` leave `.dockerignore` and `.containerignore` out of the static files they collect from the project root or an output directory.

## 33.0.0

### Patch Changes

- d4d8d04: Mark where installing dependencies and building start in the build log when the build container sets `VERCEL_BUILD_STEP_MARKERS=1`, so it can split the log into steps.
- Updated dependencies [d4d8d04]
  - @vercel/build-utils@15.9.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.93

## 32.0.0

### Patch Changes

- 9fef424: Exclude project root files (such as `.env*`, `.git`, `.vercel`, and `node_modules`) when a nested entrypoint publishes `workPath` as its output directory.
- Updated dependencies [a2c81d5]
- Updated dependencies [fe950dd]
  - @vercel/build-utils@15.8.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.92

## 31.0.0

### Minor Changes

- a05e371: `vc build` now builds the proxy of each service.
- 04322ca: A `ContainerImage` output can carry its image as an OCI image layout: `image: { type: 'oci-layout', path }` names the layout's directory inside the function, and `files` holds the layout's files. `vercel build` moves those files into the function's directory and writes `image` to the function's `.vc-config.json`. No builder returns a layout yet.

  The CLI also handles a builder that returns a `ContainerImage`: `vercel dev` and a service build that runs in a forked worker restore it, and a queue-backed service keeps its queue subscriptions.

- db4712d: Support excludeFiles in @vercel/static-build.

### Patch Changes

- Updated dependencies [4f832e2]
- Updated dependencies [04322ca]
  - @vercel/build-utils@15.7.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.91

## 30.0.0

### Patch Changes

- Updated dependencies [5bb1bbf]
- Updated dependencies [f64d637]
  - @vercel/build-utils@15.6.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.90

## 29.0.0

### Patch Changes

- Updated dependencies [200bff2]
- Updated dependencies [a35a659]
- Updated dependencies [88289f2]
  - @vercel/build-utils@15.5.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.89

## 28.0.2

### Patch Changes

- Updated dependencies [f32d550]
  - @vercel/build-utils@15.4.2
  - @vercel/gatsby-plugin-vercel-builder@2.2.88

## 28.0.1

### Patch Changes

- Updated dependencies [5101269]
- Updated dependencies [9d50eb8]
- Updated dependencies [160d952]
  - @vercel/build-utils@15.4.1
  - @vercel/gatsby-plugin-vercel-builder@2.2.87

## 28.0.0

### Patch Changes

- Updated dependencies [4a4ac86]
- Updated dependencies [d92b1fb]
- Updated dependencies [598ca10]
  - @vercel/build-utils@15.4.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.86

## 27.0.0

### Patch Changes

- a995013: Build Dockerfile command schedules as private container services rooted at the schedule's `root`, using existing schedule triggers and Build Output API targets. The service root is the schedule image's build context. Reject top-level `functions` keys that name a command schedule's Dockerfile, and exclude service files from unused-function matching. Keep command schedule sources out of static output like daemon sources, through a new `servicesContext` build meta field. `createStaticPublishFilter` replaces `createDaemonStaticFileFilter` and reads both fields from `meta`. Reject schedule roots and Dockerfiles that resolve outside the project.
- a7f771b: Prevent a static service from publishing other services' source files. Static publishing now skips files under the roots of the project's other services, for example a backend at `server/` when a static service publishes `.`, and warns which service roots were skipped. Publishing a directory that is another service's root fails the build with `INVALID_SERVICE_ROOT`, asking to set `outputDirectory`.
- Updated dependencies [a995013]
- Updated dependencies [e29c83e]
- Updated dependencies [e9320e2]
- Updated dependencies [ffeca14]
- Updated dependencies [a7f771b]
  - @vercel/build-utils@15.3.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.85

## 26.0.1

### Patch Changes

- Updated dependencies [8e49a01]
  - @vercel/build-utils@15.2.1
  - @vercel/gatsby-plugin-vercel-builder@2.2.84

## 26.0.0

### Patch Changes

- Updated dependencies [cd2647b]
  - @vercel/build-utils@15.2.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.83

## 25.0.1

### Patch Changes

- Updated dependencies [11a7991]
  - @vercel/build-utils@15.1.1
  - @vercel/gatsby-plugin-vercel-builder@2.2.82

## 25.0.0

### Patch Changes

- Updated dependencies [5f55ccc]
- Updated dependencies [d0629bd]
  - @vercel/build-utils@15.1.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.81

## 24.0.2

### Patch Changes

- 2f0edaf: Report the runtime preset for services without a framework.
- Updated dependencies [2f0edaf]
  - @vercel/build-utils@15.0.2
  - @vercel/gatsby-plugin-vercel-builder@2.2.80

## 24.0.1

### Patch Changes

- Updated dependencies [1a379a3]
  - @vercel/build-utils@15.0.1
  - @vercel/gatsby-plugin-vercel-builder@2.2.79

## 24.0.0

### Patch Changes

- Updated dependencies [9b1b587]
- Updated dependencies [fec2df1]
- Updated dependencies [d123652]
  - @vercel/build-utils@15.0.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.78

## 23.0.0

### Patch Changes

- Updated dependencies [9abaa6d]
- Updated dependencies [179d4ab]
- Updated dependencies [d39dd61]
- Updated dependencies [5aa1b58]
  - @vercel/build-utils@14.23.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.77

## 22.0.0

### Patch Changes

- Updated dependencies [a19979c]
- Updated dependencies [a2e9f5d]
  - @vercel/build-utils@14.22.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.76

## 21.0.3

### Patch Changes

- Updated dependencies [bb42e81]
  - @vercel/build-utils@14.21.3
  - @vercel/gatsby-plugin-vercel-builder@2.2.75

## 21.0.2

### Patch Changes

- Updated dependencies [cd68435]
  - @vercel/build-utils@14.21.2
  - @vercel/gatsby-plugin-vercel-builder@2.2.74

## 21.0.1

### Patch Changes

- Updated dependencies [1336097]
  - @vercel/build-utils@14.21.1
  - @vercel/gatsby-plugin-vercel-builder@2.2.73

## 21.0.0

### Patch Changes

- Updated dependencies [24a7e04]
- Updated dependencies [7e396f7]
  - @vercel/build-utils@14.21.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.72

## 20.0.1

### Patch Changes

- Updated dependencies [42cc083]
  - @vercel/build-utils@14.20.1
  - @vercel/gatsby-plugin-vercel-builder@2.2.71

## 20.0.0

### Patch Changes

- Updated dependencies [e041037]
  - @vercel/build-utils@14.20.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.70

## 19.0.0

### Patch Changes

- Updated dependencies [e58b37a]
  - @vercel/build-utils@14.19.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.69

## 18.0.0

### Patch Changes

- Updated dependencies [94f6cea]
- Updated dependencies [3eeaad5]
- Updated dependencies [8ac5320]
  - @vercel/build-utils@14.18.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.68

## 17.0.0

### Patch Changes

- 28a7ab7: Prevent static deployments from accidentally publishing daemon source files. Both static builders skip nested daemon roots with a warning and reject publishing a directory that is itself a daemon root. Build scripts can still deliberately publish files through a separate output directory.
- Updated dependencies [28a7ab7]
- Updated dependencies [28a7ab7]
  - @vercel/build-utils@14.17.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.67

## 16.0.0

### Patch Changes

- Updated dependencies [20c5940]
  - @vercel/build-utils@14.16.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.66

## 15.0.0

### Patch Changes

- Updated dependencies [a7ef28c]
  - @vercel/build-utils@14.15.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.65

## 14.0.0

### Patch Changes

- Updated dependencies [deb48cd]
  - @vercel/build-utils@14.14.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.64

## 13.0.2

### Patch Changes

- Updated dependencies [5d88f1f]
- Updated dependencies [ff3d2f7]
  - @vercel/static-config@3.4.4
  - @vercel/build-utils@14.13.2
  - @vercel/gatsby-plugin-vercel-builder@2.2.63

## 13.0.1

### Patch Changes

- Updated dependencies [5082546]
  - @vercel/build-utils@14.13.1
  - @vercel/gatsby-plugin-vercel-builder@2.2.62

## 13.0.0

### Patch Changes

- Updated dependencies [34b2c8e]
  - @vercel/build-utils@14.13.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.61

## 12.0.0

### Patch Changes

- Updated dependencies [6e68e60]
  - @vercel/build-utils@14.12.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.60

## 11.0.0

### Patch Changes

- Updated dependencies [888f59e]
- Updated dependencies [7eb63c0]
  - @vercel/build-utils@14.11.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.59

## 10.0.2

### Patch Changes

- Updated dependencies [53a6086]
  - @vercel/build-utils@14.10.2
  - @vercel/gatsby-plugin-vercel-builder@2.2.58

## 10.0.1

### Patch Changes

- Updated dependencies [f9d0e90]
- Updated dependencies [8a277e4]
- Updated dependencies [66e443e]
- Updated dependencies [08b0be2]
  - @vercel/build-utils@14.10.1
  - @vercel/gatsby-plugin-vercel-builder@2.2.57

## 10.0.0

### Patch Changes

- Updated dependencies [2a57243]
- Updated dependencies [54a6d73]
- Updated dependencies [3d16792]
  - @vercel/build-utils@14.10.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.56

## 9.0.3

### Patch Changes

- Updated dependencies [55e8d1e]
  - @vercel/build-utils@14.9.3
  - @vercel/gatsby-plugin-vercel-builder@2.2.55

## 9.0.2

### Patch Changes

- Updated dependencies [b174f14]
  - @vercel/build-utils@14.9.2
  - @vercel/gatsby-plugin-vercel-builder@2.2.54

## 9.0.1

### Patch Changes

- Updated dependencies [1817491]
  - @vercel/build-utils@14.9.1
  - @vercel/gatsby-plugin-vercel-builder@2.2.53

## 9.0.0

### Patch Changes

- Updated dependencies [392c759]
  - @vercel/build-utils@14.9.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.52

## 8.0.0

### Patch Changes

- Updated dependencies [a652a99]
  - @vercel/build-utils@14.8.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.51

## 7.0.0

### Patch Changes

- Updated dependencies [26b891e]
- Updated dependencies [37ff9da]
  - @vercel/build-utils@14.7.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.50

## 6.0.1

### Patch Changes

- Updated dependencies [aad9541]
  - @vercel/build-utils@14.6.1
  - @vercel/gatsby-plugin-vercel-builder@2.2.49

## 6.0.0

### Minor Changes

- e82de48: Add strict function affinity configuration and serialize it into function outputs.

### Patch Changes

- Updated dependencies [e82de48]
  - @vercel/build-utils@14.6.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.48

## 5.0.3

### Patch Changes

- Updated dependencies [b9e12f0]
  - @vercel/static-config@3.4.3

## 5.0.2

### Patch Changes

- Updated dependencies [a443e57]
  - @vercel/build-utils@14.5.1
  - @vercel/gatsby-plugin-vercel-builder@2.2.47

## 5.0.1

### Patch Changes

- 2c363fd: Use Oxc as `@vercel/static-config`'s primary parser with a traced ts-morph compatibility fallback.
- Updated dependencies [2c363fd]
  - @vercel/static-config@3.4.2

## 5.0.0

### Patch Changes

- Updated dependencies [90afd71]
  - @vercel/build-utils@14.5.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.46

## 4.0.1

### Patch Changes

- Updated dependencies [e5b0363]
  - @vercel/build-utils@14.4.1
  - @vercel/gatsby-plugin-vercel-builder@2.2.45

## 4.0.0

### Patch Changes

- Updated dependencies [f8add0a]
  - @vercel/build-utils@14.4.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.44

## 3.0.0

### Patch Changes

- cd6b038: Honor `package.json` pnpm pins without Corepack, and default new projects to pnpm 11.

  When Corepack is off, `devEngines.packageManager` is preferred, then a lockfile-compatible `packageManager` field, then `engines.pnpm` as a selector. Unpinned lockfile `9.0` projects created on or after 2026-08-19 use pnpm 11 (Node 22+) if `/pnpm11` is present in the build image; otherwise they keep pnpm 10.

- 0d71a61: Declare `@vercel/build-utils` as a peer dependency provided by Vercel CLI so builders load correctly with strict dependency isolation, including pnpm global installs.
- Updated dependencies [0b08df6]
- Updated dependencies [cd6b038]
- Updated dependencies [96444ba]
  - @vercel/build-utils@14.3.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.43

## 2.12.8

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.42

## 2.12.7

### Patch Changes

- b4f09c1: Support selecting Bun 1.4.x as an explicit runtime and build-time package manager, including local Bun servers.
  - @vercel/gatsby-plugin-vercel-builder@2.2.41

## 2.12.6

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.40

## 2.12.5

### Patch Changes

- 2da7809: Remove redundant and ineffective package tests.
  - @vercel/gatsby-plugin-vercel-builder@2.2.39

## 2.12.4

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.38

## 2.12.3

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.37

## 2.12.2

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.36

## 2.12.1

### Patch Changes

- 6d7fbfa: Bump all workspace packages to trigger a full publish from vercel-internal.
- Updated dependencies [6d7fbfa]
  - @vercel/gatsby-plugin-vercel-analytics@1.0.12
  - @vercel/gatsby-plugin-vercel-builder@2.2.35
  - @vercel/static-config@3.4.1

## 2.12.0

### Minor Changes

- 5619873: Fix api dir builds receiving incorrect framework or runtime.

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.34

## 2.11.13

### Patch Changes

- a69c714: Propagate per-function `maxConcurrency` configuration into build outputs and keep every configured Next.js route in its own Lambda group, including routes with the same limit.
  - @vercel/gatsby-plugin-vercel-builder@2.2.33

## 2.11.12

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.32

## 2.11.11

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.31

## 2.11.10

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.30

## 2.11.9

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.29

## 2.11.8

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.28

## 2.11.7

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.27

## 2.11.6

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.26

## 2.11.5

### Patch Changes

- 6b2cfc6: Reject routePrefix path traversal when mounting static build output
  - @vercel/gatsby-plugin-vercel-builder@2.2.25

## 2.11.4

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.24

## 2.11.3

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.23

## 2.11.2

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.22

## 2.11.1

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.21

## 2.11.0

### Minor Changes

- 3afdb18: Emit project manifest for hugo, zola, jekyll, and middleman frameworks.

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.20

## 2.10.3

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.19

## 2.10.2

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.18

## 2.10.1

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.17

## 2.10.0

### Minor Changes

- 78e5d4f: Add project manifest to node frontend builders.

## 2.9.39

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.16

## 2.9.38

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.15

## 2.9.37

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.14

## 2.9.36

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.13

## 2.9.35

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.12

## 2.9.34

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.11

## 2.9.33

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.10

## 2.9.32

### Patch Changes

- Updated dependencies [eecd10d]
  - @vercel/static-config@3.4.0
  - @vercel/gatsby-plugin-vercel-builder@2.2.9

## 2.9.31

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.8

## 2.9.30

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.7

## 2.9.29

### Patch Changes

- 23eee91: Revert "[static-build] Support Vite Environments API for SSR projects (#16354)"

## 2.9.28

### Patch Changes

- 7923d34: [static-build] Add vite-environments path for TanStack Start
  - @vercel/gatsby-plugin-vercel-builder@2.2.6

## 2.9.27

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.5

## 2.9.26

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.4

## 2.9.25

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.3

## 2.9.24

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.2

## 2.9.23

### Patch Changes

- @vercel/gatsby-plugin-vercel-builder@2.2.1

## 2.9.22

### Patch Changes

- Updated dependencies [c56f851]
  - @vercel/gatsby-plugin-vercel-builder@2.2.0
  - @vercel/static-config@3.3.0

## 2.9.21

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.1.21

## 2.9.20

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.1.20

## 2.9.19

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.1.19

## 2.9.18

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.1.18

## 2.9.17

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.1.17

## 2.9.16

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.1.16

## 2.9.15

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.1.15

## 2.9.14

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.1.14

## 2.9.13

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.1.13

## 2.9.12

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.1.12

## 2.9.11

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.1.11

## 2.9.10

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.1.10

## 2.9.9

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.1.9

## 2.9.8

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.1.8

## 2.9.7

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.1.7

## 2.9.6

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.1.6

## 2.9.5

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.1.5

## 2.9.4

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.1.4

## 2.9.3

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.1.3

## 2.9.2

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.1.2

## 2.9.1

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.1.1

## 2.9.0

### Minor Changes

- Support `maxDuration: 'max'` to allow the backend to resolve the maximum duration based on account plan type ([#15217](https://github.com/vercel/vercel/pull/15217))

### Patch Changes

- Updated dependencies [[`8a3558f680d592b4ea47ac7e48c99145d6368941`](https://github.com/vercel/vercel/commit/8a3558f680d592b4ea47ac7e48c99145d6368941)]:
  - @vercel/static-config@3.2.0
  - @vercel/gatsby-plugin-vercel-builder@2.1.0

## 2.8.48

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.146

## 2.8.47

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.145

## 2.8.46

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.144

## 2.8.45

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.143

## 2.8.44

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.142

## 2.8.43

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.141

## 2.8.42

### Patch Changes

- Rename fetch to nodeFetch in cases where it is an import from node-fetch ([#15234](https://github.com/vercel/vercel/pull/15234))

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.140

## 2.8.41

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.139

## 2.8.40

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.138

## 2.8.39

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.137

## 2.8.38

### Patch Changes

- Add support for `functions[*].functionFailoverRegions` in `vercel.json` and build output config generation. ([#14969](https://github.com/vercel/vercel/pull/14969))

  This enables per-function failover region configuration instead of only top-level defaults for all functions.

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.136

## 2.8.37

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.135

## 2.8.36

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.134

## 2.8.35

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.133

## 2.8.34

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.132

## 2.8.33

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.131

## 2.8.32

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.130

## 2.8.31

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.129

## 2.8.30

### Patch Changes

- [services] static-build frontends support ([#14819](https://github.com/vercel/vercel/pull/14819))

## 2.8.29

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.128

## 2.8.28

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.127

## 2.8.27

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.126

## 2.8.26

### Patch Changes

- [ruby] fix static build failures, add gem executable to PATH ([#14683](https://github.com/vercel/vercel/pull/14683))

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.125

## 2.8.25

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.124

## 2.8.24

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.123

## 2.8.23

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.122

## 2.8.22

### Patch Changes

- Updated dependencies [[`b5818a2d059ca58a7423968571f817a3b3a79580`](https://github.com/vercel/vercel/commit/b5818a2d059ca58a7423968571f817a3b3a79580)]:
  - @vercel/gatsby-plugin-vercel-builder@2.0.121

## 2.8.21

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.120

## 2.8.20

### Patch Changes

- replace getRuntimeNodeVersion with getNodeVersion ([#14622](https://github.com/vercel/vercel/pull/14622))

- Updated dependencies [[`74a6b49c53a5cee731c89437b06fc875731c0a87`](https://github.com/vercel/vercel/commit/74a6b49c53a5cee731c89437b06fc875731c0a87)]:
  - @vercel/gatsby-plugin-vercel-builder@2.0.119

## 2.8.19

### Patch Changes

- Remove getSpawnOptions ([#14604](https://github.com/vercel/vercel/pull/14604))

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.118

## 2.8.18

### Patch Changes

- Replace getNodeVersion with getRuntimeNodeVersion ([#14600](https://github.com/vercel/vercel/pull/14600))

- Updated dependencies [[`b7fe57260459697e7bb16fabde80f4caf147aec4`](https://github.com/vercel/vercel/commit/b7fe57260459697e7bb16fabde80f4caf147aec4)]:
  - @vercel/gatsby-plugin-vercel-builder@2.0.117

## 2.8.17

### Patch Changes

- Updated dependencies [[`239b4181e311b43cdd705376c27e83466295be2f`](https://github.com/vercel/vercel/commit/239b4181e311b43cdd705376c27e83466295be2f)]:
  - @vercel/gatsby-plugin-vercel-builder@2.0.116

## 2.8.16

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.115

## 2.8.15

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.114

## 2.8.14

### Patch Changes

- Use `workspace:*` for workspace dependencies ([#14396](https://github.com/vercel/vercel/pull/14396))

- Updated dependencies [[`6bdbf9e170507a973a53bd881c8c7ecbaa3a930c`](https://github.com/vercel/vercel/commit/6bdbf9e170507a973a53bd881c8c7ecbaa3a930c)]:
  - @vercel/gatsby-plugin-vercel-builder@2.0.113

## 2.8.13

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.112

## 2.8.12

### Patch Changes

- Disables auto instrumentation when the app has manual instrumentation setup ([#14345](https://github.com/vercel/vercel/pull/14345))

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.111

## 2.8.11

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.110

## 2.8.10

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.109

## 2.8.9

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.108

## 2.8.8

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.107

## 2.8.7

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.106

## 2.8.6

### Patch Changes

- Revert "Remove getSpawnOptions" ([#14261](https://github.com/vercel/vercel/pull/14261))

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.105

## 2.8.5

### Patch Changes

- Remove getSpawnOptions ([#14176](https://github.com/vercel/vercel/pull/14176))

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.104

## 2.8.4

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.103

## 2.8.3

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.102

## 2.8.2

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.101

## 2.8.1

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.100

## 2.8.0

### Minor Changes

- Add support for Bun through a vercel.json property ([#14130](https://github.com/vercel/vercel/pull/14130))

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.99

## 2.7.26

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.98

## 2.7.25

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.97

## 2.7.24

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.96

## 2.7.23

### Patch Changes

- Improve no output directory error message ([#13899](https://github.com/vercel/vercel/pull/13899))

## 2.7.22

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.95

## 2.7.21

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.94

## 2.7.20

### Patch Changes

- Updated dependencies [[`6260486192ca407fc2d91f317ed81533548b8629`](https://github.com/vercel/vercel/commit/6260486192ca407fc2d91f317ed81533548b8629)]:
  - @vercel/static-config@3.1.2

## 2.7.19

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.93

## 2.7.18

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.92

## 2.7.17

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.91

## 2.7.16

### Patch Changes

- Reverting support for `preferredRegion` ([#13566](https://github.com/vercel/vercel/pull/13566))

- Updated dependencies [[`bae121f5ba238a7e98ac6159bc4cf36e23c33142`](https://github.com/vercel/vercel/commit/bae121f5ba238a7e98ac6159bc4cf36e23c33142)]:
  - @vercel/gatsby-plugin-vercel-builder@2.0.90

## 2.7.15

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.89

## 2.7.14

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.88

## 2.7.13

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.87

## 2.7.12

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.86

## 2.7.11

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.85

## 2.7.10

### Patch Changes

- Updated dependencies [[`826539f0236c5532c473e2490da6ea797d363423`](https://github.com/vercel/vercel/commit/826539f0236c5532c473e2490da6ea797d363423)]:
  - @vercel/gatsby-plugin-vercel-builder@2.0.84

## 2.7.9

### Patch Changes

- Updated dependencies [[`6c8e763ab63c79e12c7d5455fd79cf158f43cc77`](https://github.com/vercel/vercel/commit/6c8e763ab63c79e12c7d5455fd79cf158f43cc77), [`953b06e9a94089c6e124a36c6e4040e90aab03b1`](https://github.com/vercel/vercel/commit/953b06e9a94089c6e124a36c6e4040e90aab03b1)]:
  - @vercel/static-config@3.1.1
  - @vercel/gatsby-plugin-vercel-builder@2.0.83

## 2.7.8

### Patch Changes

- Updated dependencies [[`0d86d9c3fa61ae91f0ed4ffe4c0c97655411468f`](https://github.com/vercel/vercel/commit/0d86d9c3fa61ae91f0ed4ffe4c0c97655411468f)]:
  - @vercel/static-config@3.1.0
  - @vercel/gatsby-plugin-vercel-builder@2.0.82

## 2.7.7

### Patch Changes

- Updated dependencies [[`1569176380cf3953051254d535a9f295ae328372`](https://github.com/vercel/vercel/commit/1569176380cf3953051254d535a9f295ae328372)]:
  - @vercel/gatsby-plugin-vercel-builder@2.0.81

## 2.7.6

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.80

## 2.7.5

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.79

## 2.7.4

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.78

## 2.7.3

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.77

## 2.7.2

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.76

## 2.7.1

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.75

## 2.7.0

### Minor Changes

- Detect v9 pnpm lock files as pnpm 10 for new projects ([#13072](https://github.com/vercel/vercel/pull/13072))

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.74

## 2.6.6

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.73

## 2.6.5

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.72

## 2.6.4

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.71

## 2.6.3

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.70

## 2.6.2

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.69

## 2.6.1

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.68

## 2.6.0

### Minor Changes

- Add .yarn/cache to build cache ([#12961](https://github.com/vercel/vercel/pull/12961))

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.67

## 2.5.44

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.66

## 2.5.43

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.65

## 2.5.42

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.64

## 2.5.41

### Patch Changes

- Revert build utils refactor ([#12818](https://github.com/vercel/vercel/pull/12818))

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.63

## 2.5.40

### Patch Changes

- Refactor build-util usage to reuse detected lockfile ([#12813](https://github.com/vercel/vercel/pull/12813))

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.62

## 2.5.39

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.61

## 2.5.38

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.60

## 2.5.37

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.59

## 2.5.36

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.58

## 2.5.35

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.57

## 2.5.34

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.56

## 2.5.33

### Patch Changes

- Fix corepack `packageManager` detection on monorepos ([#12258](https://github.com/vercel/vercel/pull/12258))

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.55

## 2.5.32

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.54

## 2.5.31

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.53

## 2.5.30

### Patch Changes

- Revert "[build-utils] Fix corepack `packageManager` detection on monorepos" ([#12242](https://github.com/vercel/vercel/pull/12242))

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.52

## 2.5.29

### Patch Changes

- Disable corepack when Turborepo does not support `COREPACK_HOME` ([#12211](https://github.com/vercel/vercel/pull/12211))

- Fix corepack `packageManager` detection on monorepos ([#12219](https://github.com/vercel/vercel/pull/12219))

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.51

## 2.5.28

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.50

## 2.5.27

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.49

## 2.5.26

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.48

## 2.5.25

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.47

## 2.5.24

### Patch Changes

- Revert "Revert "Revert "Fix corepack `packageManager` detection on monorepos""" ([#12099](https://github.com/vercel/vercel/pull/12099))

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.46

## 2.5.23

### Patch Changes

- Revert "Revert "Fix corepack `packageManager` detection on monorepos"" ([#11871](https://github.com/vercel/vercel/pull/11871))

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.45

## 2.5.22

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.44

## 2.5.21

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.43

## 2.5.20

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.42

## 2.5.19

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.41

## 2.5.18

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.40

## 2.5.17

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.39

## 2.5.16

### Patch Changes

- Revert "Fix corepack `packageManager` detection on monorepos" ([#11865](https://github.com/vercel/vercel/pull/11865))

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.38

## 2.5.15

### Patch Changes

- Fix corepack `packageManager` detection on monorepos ([#11811](https://github.com/vercel/vercel/pull/11811))

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.37

## 2.5.14

### Patch Changes

- [framework-fixtures]: Bump the core group across 1 directory with 3 updates ([#11773](https://github.com/vercel/vercel/pull/11773))

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.36

## 2.5.13

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.35

## 2.5.12

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.34

## 2.5.11

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.33

## 2.5.10

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.32

## 2.5.9

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.31

## 2.5.8

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.30

## 2.5.7

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.29

## 2.5.6

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.28

## 2.5.5

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.27

## 2.5.4

### Patch Changes

- Fix `Cannot read properties of null` error ([#11559](https://github.com/vercel/vercel/pull/11559))

## 2.5.3

### Patch Changes

- Support Ruby and Python static site generators in AL2023 build image ([#11529](https://github.com/vercel/vercel/pull/11529))

## 2.5.2

### Patch Changes

- Revert `SUPPORTED_RUBY_VERSION` change to fix Ruby site generators on AL2 build image ([#11522](https://github.com/vercel/vercel/pull/11522))

## 2.5.1

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.26

## 2.5.0

### Minor Changes

- Don't rely on `hugo` binary existing in build-container ([#11455](https://github.com/vercel/vercel/pull/11455))

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.25

## 2.4.6

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.24

## 2.4.5

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.23

## 2.4.4

### Patch Changes

- [framework-fixtures]: Bump the core group in /packages/static-build/test/fixtures/angular-v17 with 15 updates ([#11274](https://github.com/vercel/vercel/pull/11274))

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.22

## 2.4.3

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.21

## 2.4.2

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.20

## 2.4.1

### Patch Changes

- [build-utils] increase max memory limit ([#11209](https://github.com/vercel/vercel/pull/11209))

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.19

## 2.4.0

### Minor Changes

- Revert "Revert "Default ruby to only currently supported version (3.2.0)"" ([#11137](https://github.com/vercel/vercel/pull/11137))

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.18

## 2.3.0

### Minor Changes

- Revert "Default ruby to only currently supported version (3.2.0)" ([#11135](https://github.com/vercel/vercel/pull/11135))

### Patch Changes

- Updated dependencies [[`ab2444466`](https://github.com/vercel/vercel/commit/ab24444660339eaeacdaad7ff74594171a142b1e)]:
  - @vercel/gatsby-plugin-vercel-builder@2.0.17

## 2.2.0

### Minor Changes

- Default ruby to only currently supported version (3.2.0) ([#11104](https://github.com/vercel/vercel/pull/11104))

### Patch Changes

- [tests] Update Gatsby fixture versions ([#11101](https://github.com/vercel/vercel/pull/11101))

## 2.1.0

### Minor Changes

- chore: deprecate next/nuxt/gastby Speed Insights injection in favor of @vercel/speed-insights ([#11048](https://github.com/vercel/vercel/pull/11048))

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.16

## 2.0.17

### Patch Changes

- Deprecate `EdgeFunction#name` property ([#11010](https://github.com/vercel/vercel/pull/11010))

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.15

## 2.0.16

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.14

## 2.0.15

### Patch Changes

- Updated dependencies [[`652a31275`](https://github.com/vercel/vercel/commit/652a3127533974c426ea8e5b1047af1aecddb57e)]:
  - @vercel/gatsby-plugin-vercel-builder@2.0.13

## 2.0.14

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.12

## 2.0.13

### Patch Changes

- [tests] Update Gatsby fixture versions ([#10875](https://github.com/vercel/vercel/pull/10875))

## 2.0.12

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.11

## 2.0.11

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.10

## 2.0.10

### Patch Changes

- Updated dependencies [[`efd3cc05d`](https://github.com/vercel/vercel/commit/efd3cc05dcf3993a68eb2ac41f39d42ed905b036)]:
  - @vercel/gatsby-plugin-vercel-builder@2.0.9

## 2.0.9

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.8

## 2.0.8

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.7

## 2.0.7

### Patch Changes

- Mark `@vercel/static-config` and `ts-morph` as externals ([#10543](https://github.com/vercel/vercel/pull/10543))

- Updated dependencies [[`4b376a564`](https://github.com/vercel/vercel/commit/4b376a564a09679dc1085d3bfcd6290c6f15760e), [`b8bc682d3`](https://github.com/vercel/vercel/commit/b8bc682d3eef0e6033fd6e8db2089c6c4ca671af)]:
  - @vercel/gatsby-plugin-vercel-builder@2.0.6
  - @vercel/gatsby-plugin-vercel-analytics@1.0.11

## 2.0.6

### Patch Changes

- Add support for bun detection in monorepo ([#10511](https://github.com/vercel/vercel/pull/10511))

## 2.0.5

### Patch Changes

- Build package using "esbuild" ([#10462](https://github.com/vercel/vercel/pull/10462))

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.5

## 2.0.4

### Patch Changes

- Updated semver dependency ([#10411](https://github.com/vercel/vercel/pull/10411))

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.4

## 2.0.3

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.3

## 2.0.2

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.2

## 2.0.1

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@2.0.1

## 2.0.0

### Major Changes

- BREAKING CHANGE: Drop Node.js 14, bump minimum to Node.js 16 ([#10369](https://github.com/vercel/vercel/pull/10369))

### Patch Changes

- Updated dependencies [[`bc7a5d38b`](https://github.com/vercel/vercel/commit/bc7a5d38be1016e265fd19f3cf146aa5609fc4ec), [`37f5c6270`](https://github.com/vercel/vercel/commit/37f5c6270058336072ca733673ea72dd6c56bd6a)]:
  - @vercel/gatsby-plugin-vercel-builder@2.0.0

## 1.4.0

### Minor Changes

- Force-publish ([#10358](https://github.com/vercel/vercel/pull/10358))

## 1.3.46

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@1.3.18

## 1.3.45

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@1.3.17

## 1.3.44

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@1.3.16

## 1.3.43

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@1.3.15

## 1.3.42

### Patch Changes

- Add `ignorePackageJsonScript` configuration for Framework command settings to ignore the `package.json` script. ([#10228](https://github.com/vercel/vercel/pull/10228))

  Enable this mode for Storybook's `buildCommand`, since it should not invoke the "build" script, which is most likely designated for the frontend app build.

## 1.3.41

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@1.3.14

## 1.3.40

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@1.3.13

## 1.3.39

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@1.3.12

## 1.3.38

### Patch Changes

- Use `getNodeBinPaths()` function to improve monorepo support ([#10150](https://github.com/vercel/vercel/pull/10150))

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@1.3.11

## 1.3.37

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@1.3.10

## 1.3.36

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@1.3.9

## 1.3.35

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@1.3.8

## 1.3.34

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@1.3.7

## 1.3.33

### Patch Changes

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@1.3.6

## 1.3.32

### Patch Changes

- Updated dependencies [[`e94a153b2`](https://github.com/vercel/vercel/commit/e94a153b2f4d9f23bf74241a62a06fe9996a7b07)]:
  - @vercel/gatsby-plugin-vercel-builder@1.3.5

## 1.3.31

### Patch Changes

- ensure cleanup after gatsby plugin runs ([#9975](https://github.com/vercel/vercel/pull/9975))

- Updated dependencies []:
  - @vercel/gatsby-plugin-vercel-builder@1.3.4
