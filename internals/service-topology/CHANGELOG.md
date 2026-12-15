# @vercel-internals/service-topology

## 1.0.47

### Patch Changes

- 22e53a8: Parallelize GitHub Actions E2E test suites across and within runners:

  - Harden `test/lib/deployment/` helpers: isolate failure page dumps to unique temp files, coalesce token refresh requests, and add jittered HTTP 429 `Retry-After` backoff for Vercel API requests. Project names stay the fixture directory basename so deployments keep using the existing e2e projects.
  - Add shared `vitest.e2e.config.mts` (`maxWorkers: 4`, `maxConcurrency: 8`, overridable via `E2E_MAX_WORKERS` / `E2E_MAX_CONCURRENCY`) for I/O-bound remote deployment suites and convert `@vercel/build-utils` and `@vercel/remix-builder` deployment loops to `it.concurrent`.
  - Split monolithic `internals/cli-core` `test/build-integration/index.test.ts` into 5 thematic test files (7 total) and split `test/dev/integration-{1..9}.test.ts` into 21 balanced files (23 total).
  - Expand and stripe fixture groups in `@vercel/python`, `@vercel/static-build`, `@vercel/container`, `@vercel-internals/service-topology`, `@vercel/node`, `@vercel/go`, and `@vercel/rust`, and shard `test-e2e-artifacts` suites (`examples`, `@vercel/container`, `@vercel-internals/service-topology`, `@vercel/rust`) via Vitest `--shard` in `utils/chunk-tests.js`.
  - Start `@vercel/next` builder shards first in the artifact matrix (capped at 75 parallel jobs), and pack Windows `test-build-integration` files into at most 4 jobs per Node version.
  - @vercel/fs-detectors@7.16.5

## 1.0.46

### Patch Changes

- @vercel/fs-detectors@7.16.4

## 1.0.45

### Patch Changes

- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.
- Updated dependencies [c45cb60]
- Updated dependencies [9e9c9e6]
  - @vercel/fs-detectors@7.16.3

## 1.0.44

### Patch Changes

- Updated dependencies [247d749]
  - @vercel/fs-detectors@7.16.2

## 1.0.43

### Patch Changes

- @vercel/fs-detectors@7.16.1

## 1.0.42

### Patch Changes

- Updated dependencies [be58945]
- Updated dependencies [bfbd4ee]
  - @vercel/fs-detectors@7.16.0

## 1.0.41

### Patch Changes

- @vercel/fs-detectors@7.15.1

## 1.0.40

### Patch Changes

- Updated dependencies [fe950dd]
  - @vercel/fs-detectors@7.15.0

## 1.0.39

### Patch Changes

- Updated dependencies [4f832e2]
- Updated dependencies [a05e371]
  - @vercel/fs-detectors@7.14.0

## 1.0.38

### Patch Changes

- Updated dependencies [b369c53]
- Updated dependencies [f64d637]
- Updated dependencies [1333f3e]
  - @vercel/fs-detectors@7.13.0

## 1.0.37

### Patch Changes

- Updated dependencies [a35a659]
  - @vercel/fs-detectors@7.12.4

## 1.0.36

### Patch Changes

- @vercel/fs-detectors@7.12.3

## 1.0.35

### Patch Changes

- Updated dependencies [9d50eb8]
- Updated dependencies [160d952]
  - @vercel/fs-detectors@7.12.2

## 1.0.34

### Patch Changes

- Updated dependencies [d92b1fb]
  - @vercel/fs-detectors@7.12.1

## 1.0.33

### Patch Changes

- Updated dependencies [a995013]
- Updated dependencies [e29c83e]
  - @vercel/fs-detectors@7.12.0

## 1.0.32

### Patch Changes

- @vercel/fs-detectors@7.11.5

## 1.0.31

### Patch Changes

- @vercel/fs-detectors@7.11.4

## 1.0.30

### Patch Changes

- @vercel/fs-detectors@7.11.3

## 1.0.29

### Patch Changes

- @vercel/fs-detectors@7.11.2

## 1.0.28

### Patch Changes

- @vercel/fs-detectors@7.11.1

## 1.0.27

### Patch Changes

- Updated dependencies [2f0edaf]
- Updated dependencies [c424ce6]
  - @vercel/fs-detectors@7.11.0

## 1.0.26

### Patch Changes

- @vercel/fs-detectors@7.10.2

## 1.0.25

### Patch Changes

- Updated dependencies [9e445b9]
  - @vercel/fs-detectors@7.10.1

## 1.0.24

### Patch Changes

- Updated dependencies [787f498]
  - @vercel/fs-detectors@7.10.0

## 1.0.23

### Patch Changes

- @vercel/fs-detectors@7.9.12

## 1.0.22

### Patch Changes

- Updated dependencies [a2e9f5d]
  - @vercel/fs-detectors@7.9.11

## 1.0.21

### Patch Changes

- @vercel/fs-detectors@7.9.10

## 1.0.20

### Patch Changes

- @vercel/fs-detectors@7.9.9

## 1.0.19

### Patch Changes

- @vercel/fs-detectors@7.9.8

## 1.0.18

### Patch Changes

- da51924: Add `detectDaemons`, which reads the daemons (name and entrypoint) in `vercel.json` or `vercel.toml`.
- Updated dependencies [da51924]
- Updated dependencies [8845006]
  - @vercel/fs-detectors@7.9.7

## 1.0.17

### Patch Changes

- 0d62534: Accept suffixed Dockerfile and Containerfile names in explicit service and daemon entrypoints.
- Updated dependencies [0d62534]
  - @vercel/fs-detectors@7.9.6

## 1.0.16

### Patch Changes

- @vercel/fs-detectors@7.9.5

## 1.0.15

### Patch Changes

- @vercel/fs-detectors@7.9.4

## 1.0.14

### Patch Changes

- Updated dependencies [8ac5320]
  - @vercel/fs-detectors@7.9.3

## 1.0.13

### Patch Changes

- @vercel/fs-detectors@7.9.2

## 1.0.12

### Patch Changes

- @vercel/fs-detectors@7.9.1

## 1.0.11

### Patch Changes

- Updated dependencies [1f558d0]
- Updated dependencies [b0c985b]
- Updated dependencies [5772e9e]
  - @vercel/fs-detectors@7.9.0

## 1.0.10

### Patch Changes

- @vercel/fs-detectors@7.8.1

## 1.0.9

### Patch Changes

- Updated dependencies [3520d5c]
  - @vercel/fs-detectors@7.8.0

## 1.0.8

### Patch Changes

- Updated dependencies [5082546]
  - @vercel/fs-detectors@7.7.3

## 1.0.7

### Patch Changes

- @vercel/fs-detectors@7.7.2

## 1.0.6

### Patch Changes

- @vercel/fs-detectors@7.7.1

## 1.0.5

### Patch Changes

- Updated dependencies [2a134f6]
- Updated dependencies [0d38103]
- Updated dependencies [7eb63c0]
  - @vercel/fs-detectors@7.7.0

## 1.0.4

### Patch Changes

- Updated dependencies [a20c274]
  - @vercel/fs-detectors@7.6.2

## 1.0.3

### Patch Changes

- @vercel/fs-detectors@7.6.1

## 1.0.2

### Patch Changes

- Updated dependencies [360ffab]
  - @vercel/fs-detectors@7.6.0

## 1.0.1

### Patch Changes

- Updated dependencies [e22e20f]
  - @vercel/fs-detectors@7.5.0
