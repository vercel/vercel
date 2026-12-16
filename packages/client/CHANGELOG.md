# @vercel/client

## 19.1.1

### Patch Changes

- 47944f4: Skip the Rust `target/` directory and the Yarn `.yarn/cache` directory of a project in a subdirectory, such as a service.

  The default `/target` rule only matched a `Cargo.toml` at the project root, and
  the default `.yarn/cache` rule only matched at the root, so `vercel deploy`
  uploaded `services/api/target/` and `services/web/.yarn/cache/`. A `target`
  directory next to any `Cargo.toml` and a `.yarn/cache` directory at any depth
  are now ignored by default during `vercel deploy` and `vercel dev`. Re-include
  one with a negation in `.vercelignore`, such as `!/services/api/target`.

  Prebuilt deployments keep `filePathMap` entries in these nested directories
  even when `.vercelignore` lists them, as they already did at the root.

- Updated dependencies [22e53a8]
- Updated dependencies [75c70c6]
  - @vercel/build-utils@15.14.0

## 19.1.0

### Minor Changes

- dcc9399: Accept top-level `subscribers` and bare `queue/v1` markers in function `triggers` or `experimentalTriggers` in `vercel.json`.

### Patch Changes

- Updated dependencies [a5dd3aa]
- Updated dependencies [dcc9399]
  - @vercel/build-utils@15.13.0

## 19.0.0

### Major Changes

- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.

### Patch Changes

- Updated dependencies [9e9c9e6]
  - @vercel/build-utils@15.12.1
  - @vercel/error-utils@2.2.2
  - @vercel/routing-utils@6.6.2

## 18.15.2

### Patch Changes

- Updated dependencies [247d749]
- Updated dependencies [ffcf491]
  - @vercel/build-utils@15.12.0

## 18.15.1

### Patch Changes

- Updated dependencies [683841a]
  - @vercel/build-utils@15.11.0

## 18.15.0

### Minor Changes

- 90e6a7f: Print a stderr warning with the wait duration when the Vercel API returns HTTP 429 (or 503 with `Retry-After`) before sleeping to retry, avoid sleeping on the final failed attempt, and add a global `--no-retry` option (plus `noRetry` and `onRetryAfterWait` on `@vercel/client`) to fail immediately instead of waiting on rate-limited requests.

## 18.14.3

### Patch Changes

- 443328a: Revoke the previous OAuth session best-effort after persisting a new `vercel login` or SAML re-authentication, and reload a newer saved login for the same user once on 401/403 invalid-token responses (including concurrent requests and `@vercel/client` deployment requests) so commands running in another terminal keep working.
- Updated dependencies [be58945]
- Updated dependencies [bfbd4ee]
- Updated dependencies [b0e7468]
  - @vercel/build-utils@15.10.0

## 18.14.2

### Patch Changes

- b693c20: `vercel deploy` now uploads `.dockerignore` files, so a container build from the CLI applies the same ignore rules as a build from Git. `@vercel/static` and `@vercel/static-build` leave `.dockerignore` and `.containerignore` out of the static files they collect from the project root or an output directory.

## 18.14.1

### Patch Changes

- Updated dependencies [d4d8d04]
  - @vercel/build-utils@15.9.0

## 18.14.0

### Minor Changes

- fe950dd: Add `publishContainerImages` option in `vercel.json` (top-level, `services.<name>`, `schedules.<name>`, and `builds[].config`) to push Dockerfile images to Vercel Container Registry when OCI layout output is enabled.

### Patch Changes

- Updated dependencies [a2c81d5]
- Updated dependencies [fe950dd]
  - @vercel/build-utils@15.8.0

## 18.13.0

### Minor Changes

- 4f832e2: Services now take a proxy field with the same shape as the top-level proxy.
- 21cc44c: The deploy trace of the CLI records each deployment creation request with a body of 16 KB or more, with the number of bytes that it sent. `createDeployment()` accepts an `onCreationRequest` option, which is called around each creation request. `@vercel/client` exports `MIN_GZIP_BYTES`, the smallest body that it compresses.

### Patch Changes

- ae61513: After the API says that it accepts gzip, a later deployment creation request of the same deployment sends a gzip body. In practice this is the request that follows the file upload. A body under 16 KB, or with `env` or `build.env` values, stays uncompressed. If the API answers a gzip body with a 415, or with a 400 that can come from the encoding, the request is sent again uncompressed.
- Updated dependencies [4f832e2]
- Updated dependencies [04322ca]
  - @vercel/build-utils@15.7.0

## 18.12.5

### Patch Changes

- 19b1c0c: Exclude Vercel CLI state files (such as `.vercel/anonymous.json`, `.vercel/project.json`, and `.vercel/.env.*.local`) referenced by prebuilt `filePathMap` entries from uploads and `describe` packaging, matching normal deploys.
- 34b0b74: `vercel deploy --prebuilt` applies the source exclusions to the bulk redirects path and the microfrontends config: the version-control defaults, `.env.local`, `.env.*.local`, `.vercel`, `.now`, and the rules in `.vercelignore`. If an exclusion matches the bulk redirects path, the deployment stops with an error before the upload. The CLI skips an excluded file in a bulk redirects directory and an excluded microfrontends config.
- 6367e77: `vercel deploy --prebuilt` now reports the references that the source exclusions skip in each mode. The CLI prints the warning before the upload, also for `--dry` and `deploy continue`, and the warning names the fix. JSON results and JSON errors list it in `warnings` with the reason `prebuilt_reference_skipped`.
- Updated dependencies [5bb1bbf]
- Updated dependencies [f64d637]
  - @vercel/build-utils@15.6.0

## 18.12.4

### Patch Changes

- Updated dependencies [200bff2]
- Updated dependencies [a35a659]
- Updated dependencies [88289f2]
  - @vercel/build-utils@15.5.0

## 18.12.3

### Patch Changes

- Updated dependencies [f32d550]
  - @vercel/build-utils@15.4.2

## 18.12.2

### Patch Changes

- Updated dependencies [5101269]
- Updated dependencies [9d50eb8]
- Updated dependencies [160d952]
  - @vercel/build-utils@15.4.1

## 18.12.1

### Patch Changes

- 4623010: Stop waiting forever on deployments the API creates as `BLOCKED`, such as when the commit author lacks team access or a Deployment Policy rule doesn't allow the deployment. `@vercel/client` now treats `BLOCKED` as final and emits a `blocked` event. `vercel deploy` and `vercel redeploy` report the block (status, `readyStateReason`, `errorLink`, and `seatBlock.blockCode`) in human and `--json` output and exit `1`. Only a team access block suggests `vercel teams invite`; other blocks point to the reason and docs. `vercel redeploy` is never suggested.
- Updated dependencies [4a4ac86]
- Updated dependencies [d92b1fb]
- Updated dependencies [598ca10]
  - @vercel/build-utils@15.4.0

## 18.12.0

### Minor Changes

- 112700d: Deploying a lone HTML page (`vercel report.html`, or a plain HTML folder with no `index.html`) now also serves it at `/`, so the printed URL opens the page instead of a 404. `@vercel/client` adds the `servePageAtRoot` option for this.

## 18.11.2

### Patch Changes

- 1e40241: A project's first deployment of up to 1 MB sends its files inline in the create request, so it skips the separate upload and second request. Later deployments, `--prebuilt`, and `--archive` still send file references, so unchanged files aren't sent again. If the API can't store inline files, the deployment is sent again with file references.
- Updated dependencies [a995013]
- Updated dependencies [e29c83e]
- Updated dependencies [e9320e2]
- Updated dependencies [ffeca14]
- Updated dependencies [a7f771b]
  - @vercel/build-utils@15.3.0

## 18.11.1

### Patch Changes

- Updated dependencies [8e49a01]
  - @vercel/build-utils@15.2.1

## 18.11.0

### Minor Changes

- dc2c86d: Add an optional `getAuthHeaders` option to `@vercel/client`, called for every API request, retries included, so a caller can authenticate with headers other than `Bearer`, like a DPoP proof. Without it, requests send `Bearer` with the token as before. With a DPoP login (`__VERCEL_FF_DPOP=1`), `vercel deploy`, `vercel redeploy`, `vercel remove`, and the dev tunnel now send a proof on every request.
- dc2c86d: With a DPoP login (`__VERCEL_FF_DPOP=1`), `@vercel/client` requests (deploy, continue, file uploads, and deployment status) now get the same DPoP handling as the CLI's own requests: a proof rejected for its nonce or for a wrong clock on this device is sent once more with a new proof, and file uploads retry with a new body. `@vercel/client` exports `shouldResendDpopRequest`, which the CLI now uses too.

### Patch Changes

- dc2c86d: Support DPoP nonces (RFC 9449) for a DPoP login (`__VERCEL_FF_DPOP=1`): each proof carries the server's latest `DPoP-Nonce`, and a request the server rejects with `use_dpop_nonce` is sent once more with a new proof. `getAuthHeaders` in `@vercel/client` can now have an `onResponse` that is given each response's headers.
- Updated dependencies [cd2647b]
  - @vercel/build-utils@15.2.0

## 18.10.1

### Patch Changes

- Updated dependencies [1a8615b]
- Updated dependencies [11a7991]
  - @vercel/routing-utils@6.6.1
  - @vercel/build-utils@15.1.1

## 18.10.0

### Minor Changes

- d0629bd: Remove the deprecated array format for `schedules`. `schedules` in `vercel.json`, in Build Output `config.json`, and from `getDevManifest` must be an object keyed by schedule name. `@vercel/config` no longer exports `Schedule` (use `ScheduleDefinition`), and `@vercel/client` no longer exports `VercelConfigSchedule`.

### Patch Changes

- Updated dependencies [5f55ccc]
- Updated dependencies [d0629bd]
  - @vercel/build-utils@15.1.0

## 18.9.3

### Patch Changes

- Updated dependencies [2f0edaf]
  - @vercel/build-utils@15.0.2

## 18.9.2

### Patch Changes

- Updated dependencies [1a379a3]
  - @vercel/build-utils@15.0.1

## 18.9.1

### Patch Changes

- Updated dependencies [9b1b587]
- Updated dependencies [fec2df1]
- Updated dependencies [d123652]
  - @vercel/build-utils@15.0.0

## 18.9.0

### Minor Changes

- 5aa1b58: `schedules` in `vercel.json` can now be an object keyed by schedule name, like `"schedules": { "nightly": { "schedule": "0 0 * * *", "path": "/api/cron" } }`. `vercel build` writes `schedules` to Build Output `config.json` in the format it was given, and builders can return it from `getDevManifest`. The array of named schedules still works but is deprecated, and `vercel build` and `vercel dev` warn when it's used.

### Patch Changes

- Updated dependencies [9abaa6d]
- Updated dependencies [179d4ab]
- Updated dependencies [d39dd61]
- Updated dependencies [5aa1b58]
  - @vercel/build-utils@14.23.0

## 18.8.8

### Patch Changes

- Updated dependencies [a19979c]
- Updated dependencies [a2e9f5d]
  - @vercel/build-utils@14.22.0

## 18.8.7

### Patch Changes

- Updated dependencies [bb42e81]
  - @vercel/build-utils@14.21.3

## 18.8.6

### Patch Changes

- Updated dependencies [cd68435]
  - @vercel/build-utils@14.21.2

## 18.8.5

### Patch Changes

- 72b1b84: Prevent deployment archives from including ignored files through directory entries.

## 18.8.4

### Patch Changes

- Updated dependencies [1336097]
  - @vercel/build-utils@14.21.1

## 18.8.3

### Patch Changes

- Updated dependencies [24a7e04]
- Updated dependencies [7e396f7]
  - @vercel/build-utils@14.21.0

## 18.8.2

### Patch Changes

- Updated dependencies [42cc083]
  - @vercel/build-utils@14.20.1

## 18.8.1

### Patch Changes

- 76b6025: Retry transient upload and deployment status failures, improve network diagnostics, and clarify errors when a deployment outcome cannot be confirmed.
- Updated dependencies [e041037]
  - @vercel/build-utils@14.20.0

## 18.8.0

### Minor Changes

- e58b37a: Breaking (beta): the nested `expression`/`target` `schedules` format is no longer supported in `vercel.json` or Build Output. `schedules` entries use `schedule` plus exactly one of `path`, `function`, `topic`, or `entrypoint`, with optional `name`, `timezone`, and `jitter`. When `name` is omitted, it defaults to a hash of the target and cron expression, matching the name the API derives. `vercel build` leaves unnamed schedules unnamed in `config.json`, except entrypoint schedules, which keep the derived name their function dispatches on.

  `Schedule` now has the flat shape. Removed exports: `parseScheduleDefinition`, `formatBuildOutputSchedule`, `FlatBuildOutputSchedule`, `ScheduleExpression`, and `ScheduleTarget` from `@vercel/build-utils`; `FlatScheduleDefinition`, `LegacyScheduleDefinition`, and `ScheduleDefinition` from `@vercel/config`; and `VercelConfigFlatSchedule` from `@vercel/client`.

### Patch Changes

- Updated dependencies [e58b37a]
  - @vercel/build-utils@14.19.0

## 18.7.0

### Minor Changes

- 94f6cea: Flat path `schedules` accept an optional `requestMethod` of `GET` or `POST`, defaulting to `POST`. `vercel build` writes it to Build Output, and `vercel dev` invokes path schedules with it.

### Patch Changes

- 800d820: Reject prebuilt file references to version-control files before upload while preserving environment-file and dependency references.
- Updated dependencies [94f6cea]
- Updated dependencies [3eeaad5]
- Updated dependencies [8ac5320]
  - @vercel/build-utils@14.18.0

## 18.6.2

### Patch Changes

- Updated dependencies [28a7ab7]
- Updated dependencies [28a7ab7]
  - @vercel/build-utils@14.17.0

## 18.6.1

### Patch Changes

- 20c5940: Make `name` optional for flat `schedules` entries. When omitted, the name defaults to a hash of the target and cron expression, matching the name the API derives. `vercel build` leaves unnamed schedules unnamed in `config.json`, except entrypoint schedules, which keep the derived name their function dispatches on.
- Updated dependencies [20c5940]
  - @vercel/build-utils@14.16.0

## 18.6.0

### Minor Changes

- a7ef28c: Accept a top-level `daemons` field in `vercel.json`. `vercel dev` warns that it doesn't run daemons, and `vercel build` doesn't build them yet.

### Patch Changes

- Updated dependencies [a7ef28c]
  - @vercel/build-utils@14.15.0

## 18.5.0

### Minor Changes

- deb48cd: Accept a flat `schedules` format in `vercel.json` that is aligned with `crons` (`schedule` plus one of `path`, `function`, `topic`, or `entrypoint`), and emit schedules in the flat format in Build Output API `config.json`. The nested `expression`/`target` format is still accepted.

### Patch Changes

- Updated dependencies [deb48cd]
  - @vercel/build-utils@14.14.0

## 18.4.8

### Patch Changes

- 86268cb: List up to 100 `.vercelignore` violations needed by prebuilt functions, including each path's effective matching rule and line number, before truncating the deployment warning.

## 18.4.7

### Patch Changes

- Updated dependencies [ff3d2f7]
  - @vercel/build-utils@14.13.2

## 18.4.6

### Patch Changes

- Updated dependencies [5082546]
  - @vercel/build-utils@14.13.1

## 18.4.5

### Patch Changes

- Updated dependencies [34b2c8e]
  - @vercel/build-utils@14.13.0

## 18.4.4

### Patch Changes

- Updated dependencies [6e68e60]
  - @vercel/build-utils@14.12.0

## 18.4.3

### Patch Changes

- 7eb63c0: Accept runtime-specific schedule entrypoints and provide build plumbing for lowering dedicated entrypoints to function targets. All schedule entrypoints must use one runtime, including for static frameworks and `framework: null`. Entrypoints must also match the runtime of frameworks that own one (Next.js, FastAPI, Express). The builder contract still supports multiple entrypoints per function for future runtimes.
- Updated dependencies [888f59e]
- Updated dependencies [7eb63c0]
  - @vercel/build-utils@14.11.0

## 18.4.2

### Patch Changes

- Updated dependencies [53a6086]
  - @vercel/build-utils@14.10.2

## 18.4.1

### Patch Changes

- Updated dependencies [f9d0e90]
- Updated dependencies [8a277e4]
- Updated dependencies [f8eb285]
- Updated dependencies [66e443e]
- Updated dependencies [08b0be2]
  - @vercel/build-utils@14.10.1
  - @vercel/routing-utils@6.6.0

## 18.4.0

### Minor Changes

- 54a6d73: Require schedule jitter to be an integer from 1 to 15 minutes in vercel.json and Build Output API config, matching the maximum SQS message delay. Duration strings are no longer accepted.

### Patch Changes

- 348e6f1: Bump `@vercel/microfrontends` from 1.2.2 to 2.4.0 so `@vercel/client` uses patched `path-to-regexp@6.3.0` (GHSA-9wv6-86v2-598j).

  This is the request-time matcher, unlike the CLI's vendored compile-only copy. 2.x signatures: `findConfig` takes `customConfigFilename`, and `inferMicrofrontendsLocation` takes `applicationContext` instead of `applicationName`. Passing `undefined` for `customConfigFilename` keeps the old search for `microfrontends.json` / `microfrontends.jsonc`.

- Updated dependencies [2a57243]
- Updated dependencies [54a6d73]
- Updated dependencies [3d16792]
  - @vercel/build-utils@14.10.0

## 18.3.5

### Patch Changes

- bf9ade1: Warn on `--prebuilt` deploys when a `filePathMap` entry is excluded by `.vercelignore`. An upcoming release will fail closed instead of uploading without those files. Default-ignored dependency directories (`node_modules`, `.next`, etc.) are still kept. The CLI records telemetry when a deploy would fail closed.

## 18.3.4

### Patch Changes

- 55e8d1e: Reduce CLI startup and deployment preparation time through lazy shared dependencies, smaller bundles, parallel Git metadata and file collection, and native executable startup caching. Allow deployment options to resolve asynchronously while the client collects local files.

  Keep startup regression tests compatible with asynchronous prompts and Windows Git paths, and allow the NestJS build fixture sufficient time for cold dependency installation.

- Updated dependencies [55e8d1e]
  - @vercel/build-utils@14.9.3

## 18.3.3

### Patch Changes

- Updated dependencies [b174f14]
  - @vercel/build-utils@14.9.2

## 18.3.2

### Patch Changes

- Updated dependencies [1817491]
  - @vercel/build-utils@14.9.1

## 18.3.1

### Patch Changes

- Updated dependencies [392c759]
  - @vercel/build-utils@14.9.0

## 18.3.0

### Minor Changes

- a652a99: Propagate top-level `schedules` from vercel.json into the Build Output API `config.json` during `vercel build`, and validate the property against the schedules schema

### Patch Changes

- Updated dependencies [a652a99]
  - @vercel/build-utils@14.8.0

## 18.2.22

### Patch Changes

- Updated dependencies [26b891e]
- Updated dependencies [37ff9da]
  - @vercel/build-utils@14.7.0

## 18.2.21

### Patch Changes

- Updated dependencies [aad9541]
  - @vercel/build-utils@14.6.1

## 18.2.20

### Patch Changes

- Updated dependencies [e82de48]
  - @vercel/build-utils@14.6.0

## 18.2.19

### Patch Changes

- Updated dependencies [a443e57]
  - @vercel/build-utils@14.5.1

## 18.2.18

### Patch Changes

- Updated dependencies [90afd71]
  - @vercel/build-utils@14.5.0

## 18.2.17

### Patch Changes

- Updated dependencies [e5b0363]
  - @vercel/build-utils@14.4.1

## 18.2.16

### Patch Changes

- Updated dependencies [f8add0a]
  - @vercel/build-utils@14.4.0

## 18.2.15

### Patch Changes

- Updated dependencies [0b08df6]
- Updated dependencies [cd6b038]
- Updated dependencies [96444ba]
  - @vercel/build-utils@14.3.0

## 18.2.14

### Patch Changes

- Updated dependencies [e340c58]
  - @vercel/build-utils@14.2.0

## 18.2.13

### Patch Changes

- f497896: Keep `--prebuilt` `filePathMap` entries under default-ignored dependency/output directories (`node_modules`, `.next`, Yarn PnP, Python venv, Rust `target`) even when those paths are also listed in `.vercelignore`. Other ignore rules, including `.env*` secrets, are still applied.

## 18.2.12

### Patch Changes

- Updated dependencies [b4f09c1]
  - @vercel/build-utils@14.1.1

## 18.2.11

### Patch Changes

- Updated dependencies [852e1a0]
  - @vercel/routing-utils@6.5.0
  - @vercel/build-utils@14.1.0

## 18.2.10

### Patch Changes

- 299d5cd: Root-anchor the prebuilt deploy ignore negations so files under `.vercel` other than `.vercel/output` are not accidentally re-included when a positive `.vercel` pattern was compiled earlier in the same process (e.g. an in-process `vercel build`).

## 18.2.9

### Patch Changes

- 2da7809: Remove redundant and ineffective package tests.
- Updated dependencies [2da7809]
  - @vercel/build-utils@14.0.5

## 18.2.8

### Patch Changes

- Updated dependencies [13f81ac]
  - @vercel/build-utils@14.0.4

## 18.2.7

### Patch Changes

- Updated dependencies [d72826e]
  - @vercel/build-utils@14.0.3

## 18.2.6

### Patch Changes

- Updated dependencies [b7ec19b]
  - @vercel/build-utils@14.0.2

## 18.2.5

### Patch Changes

- 6d7fbfa: Bump all workspace packages to trigger a full publish from vercel-internal.
- Updated dependencies [6d7fbfa]
  - @vercel/build-utils@14.0.1
  - @vercel/error-utils@2.2.1
  - @vercel/routing-utils@6.4.1

## 18.2.4

### Patch Changes

- 4584bbd: Send eligible small static deployments inline so the API can use the instant static deployment path.
- 17d9eba: Include the deploy path relative to the detected git repository root in `gitMetadata.rootDirectory`.
- Updated dependencies [b747ab4]
- Updated dependencies [5c33351]
- Updated dependencies [5619873]
  - @vercel/build-utils@14.0.0

## 18.2.3

### Patch Changes

- 682bf8b: Fix `vercel deploy --prebuilt` re-adding `.vercelignore`d files through `filePathMap`. Source paths referenced by `.vc-config.json` `filePathMap` entries are now re-checked against the project's `.vercelignore`/`.nowignore` rules and rejected when they resolve outside the deployment root, so a tampered or lower-trust build artifact can no longer reintroduce ignored files (e.g. `.env`) into the deployment upload set.
- Updated dependencies [a69c714]
- Updated dependencies [654e898]
  - @vercel/build-utils@13.36.3

## 18.2.2

### Patch Changes

- Updated dependencies [2c75803]
  - @vercel/build-utils@13.36.2

## 18.2.1

### Patch Changes

- Updated dependencies [17ee736]
  - @vercel/build-utils@13.36.1

## 18.2.0

### Minor Changes

- 4502520: Support Node.js Routing Middleware entrypoints through `proxy.entrypoint`, with optional path matching through `proxy.matcher`. The matcher may be configured in the entrypoint source or `vercel.json`, but not both.

### Patch Changes

- Updated dependencies [4502520]
  - @vercel/build-utils@13.36.0

## 18.1.1

### Patch Changes

- Updated dependencies [7dd4301]
  - @vercel/build-utils@13.35.0

## 18.1.0

### Minor Changes

- e4866e9: Skip the Rust `target/` directory by default for Rust projects.

  Rust projects produce a `target/` directory of build artifacts that can be
  hundreds of MB. It's rebuilt on Vercel during the deployment (and cached
  server-side), so uploading it only slows deployments down. When a root
  `Cargo.toml` is detected, `target/` is now ignored by default during
  `vercel deploy` and `vercel dev`. Users can opt back in with `!/target` in
  their `.vercelignore`.

  Also hardened the local file scanner used by `vercel dev` so that a directory
  removed mid-scan (a common race with `cargo build` churning `target/`) is
  skipped instead of crashing the process.

### Patch Changes

- Updated dependencies [238543c]
  - @vercel/build-utils@13.34.0

## 18.0.0

### Major Changes

- def07fc: Migrate `@vercel/client` and `@vercel/build-utils` from `node-fetch` to native `fetch`. This removes the last `url.parse()` usage from the CLI bundle, which triggered a `DEP0169` DeprecationWarning on Node 24 (visible in the standalone binary during `vercel deploy`).

  BREAKING CHANGE (`@vercel/client`): the `agent?: http.Agent` option was replaced with `dispatcher?: FetchDispatcher` (an undici dispatcher, e.g. `undici.ProxyAgent`), since native `fetch` does not support Node.js HTTP agents. The CLI now threads its proxy-aware dispatcher through automatically, so `HTTP_PROXY`/`HTTPS_PROXY` behavior is unchanged for CLI users.

### Patch Changes

- Updated dependencies [def07fc]
  - @vercel/build-utils@13.33.1

## 17.6.5

### Patch Changes

- Updated dependencies [607f0ef]
  - @vercel/build-utils@13.33.0

## 17.6.4

### Patch Changes

- 067a068: Finish CLI deployments from alias-assigned build stream events while retaining deployment polling as a fallback.
- Updated dependencies [7b30856]
  - @vercel/build-utils@13.32.3

## 17.6.3

### Patch Changes

- Updated dependencies [6b49a17]
  - @vercel/build-utils@13.32.2

## 17.6.2

### Patch Changes

- 5d37c78: Handle deployments containing very large files without crashing. Files larger than Node's `fs.readFile` limit (~2 GiB) are now hashed and uploaded by streaming instead of being read into a single Buffer (which threw `ERR_FS_FILE_TOO_LARGE` — "File size ... is greater than 2 GiB"), and the CLI upload progress no longer assumes every file is held in memory. When a file still exceeds the server's per-request upload limit (HTTP 413), the CLI now suggests `--archive=tgz`, which uploads the deployment in smaller chunks.
- Updated dependencies [7cecf55]
  - @vercel/routing-utils@6.4.0
  - @vercel/build-utils@13.32.1

## 17.6.1

### Patch Changes

- 96e9513: Add `vercel deploy --dry` to inspect the detected framework preset and local deployment file set without uploading or creating a deployment, with complete JSON output for non-TTY consumers.
- Updated dependencies [8dc4702]
  - @vercel/build-utils@13.32.1

## 17.6.0

### Minor Changes

- 9fb2976: Add `services` as the canonical multi-service project configuration and keep `experimentalServicesV2` as a deprecated backwards-compatible alias.

### Patch Changes

- Updated dependencies [9fb2976]
- Updated dependencies [186014d]
- Updated dependencies [cb0988f]
  - @vercel/build-utils@13.32.0

## 17.5.18

### Patch Changes

- Updated dependencies [2158ab6]
  - @vercel/build-utils@13.31.1

## 17.5.17

### Patch Changes

- Updated dependencies [8dec9ea]
- Updated dependencies [c4afec8]
- Updated dependencies [3afdb18]
- Updated dependencies [04f830c]
  - @vercel/build-utils@13.31.0
  - @vercel/routing-utils@6.3.1

## 17.5.16

### Patch Changes

- fd26487: Remove deprecated `public` from deployment test fixtures and helpers, and stop the CLI from sending the removed `public` field on deploy (including the `--public` flag).

## 17.5.15

### Patch Changes

- Updated dependencies [01e18e8]
  - @vercel/build-utils@13.30.0

## 17.5.14

### Patch Changes

- Updated dependencies [32a730e]
  - @vercel/build-utils@13.29.1

## 17.5.13

### Patch Changes

- Updated dependencies [8d8e871]
- Updated dependencies [90a7cc1]
  - @vercel/build-utils@13.29.0
  - @vercel/routing-utils@6.3.0

## 17.5.12

### Patch Changes

- Updated dependencies [4e849dd]
  - @vercel/build-utils@13.28.0

## 17.5.11

### Patch Changes

- Updated dependencies [c5eeb30]
- Updated dependencies [09c39af]
  - @vercel/build-utils@13.27.2

## 17.5.10

### Patch Changes

- Updated dependencies [0a170fd]
  - @vercel/build-utils@13.27.1

## 17.5.9

### Patch Changes

- Updated dependencies [338cc35]
  - @vercel/build-utils@13.27.0

## 17.5.8

### Patch Changes

- 3019788: [services] Remove the `services` field from `vercel.json` and the `VERCEL_USE_SERVICES` gate.
- fe893ec: [services] Add `experimentalServicesV2` field to `vercel.json` implementing the new schema for services.
- Updated dependencies [3019788]
- Updated dependencies [fe893ec]
- Updated dependencies [fddeb55]
  - @vercel/build-utils@13.26.6
  - @vercel/error-utils@2.2.0

## 17.5.7

### Patch Changes

- Updated dependencies [1180675]
  - @vercel/build-utils@13.26.5

## 17.5.6

### Patch Changes

- 6495585: [services] drop top-level `env` support for the new `service-ref` shape for services.
- Updated dependencies [6495585]
  - @vercel/build-utils@13.26.4

## 17.5.5

### Patch Changes

- Updated dependencies [b66bd3e]
  - @vercel/build-utils@13.26.3

## 17.5.4

### Patch Changes

- Updated dependencies [647c1e8]
  - @vercel/build-utils@13.26.2

## 17.5.3

### Patch Changes

- Updated dependencies [fa25cb7]
- Updated dependencies [972cc84]
  - @vercel/build-utils@13.26.1

## 17.5.2

### Patch Changes

- Updated dependencies [bb61428]
- Updated dependencies [137e5d1]
  - @vercel/build-utils@13.26.0

## 17.5.1

### Patch Changes

- Updated dependencies [fb0cb8d]
- Updated dependencies [4fc110b]
  - @vercel/build-utils@13.25.0

## 17.5.0

### Minor Changes

- d874af6: Add support for env vars injection that reference other services in `services` with an explicit `env` configuration.

### Patch Changes

- Updated dependencies [d874af6]
  - @vercel/build-utils@13.24.0

## 17.4.3

### Patch Changes

- 979d70a: [services] `services` schema support
- Updated dependencies [22f77b9]
- Updated dependencies [979d70a]
  - @vercel/build-utils@13.23.0

## 17.4.2

### Patch Changes

- Updated dependencies [f0d7d32]
  - @vercel/build-utils@13.22.1

## 17.4.1

### Patch Changes

- Updated dependencies [e53dd86]
  - @vercel/build-utils@13.22.0

## 17.4.0

### Minor Changes

- c56f851: Upgrade to TypeScript 5.9

### Patch Changes

- Updated dependencies [c56f851]
  - @vercel/routing-utils@6.2.0
  - @vercel/build-utils@13.21.0
  - @vercel/error-utils@2.1.0

## 17.3.10

### Patch Changes

- Updated dependencies [[`2aa78415831fe89d1b21dd89704706bd1ad5e78d`](https://github.com/vercel/vercel/commit/2aa78415831fe89d1b21dd89704706bd1ad5e78d), [`2aa78415831fe89d1b21dd89704706bd1ad5e78d`](https://github.com/vercel/vercel/commit/2aa78415831fe89d1b21dd89704706bd1ad5e78d)]:
  - @vercel/build-utils@13.20.0

## 17.3.9

### Patch Changes

- Updated dependencies [[`c1866cf1add2107f91cae8292e38e4854bfe0aca`](https://github.com/vercel/vercel/commit/c1866cf1add2107f91cae8292e38e4854bfe0aca)]:
  - @vercel/build-utils@13.19.1

## 17.3.8

### Patch Changes

- Updated dependencies [[`93be6d188176cdd4451a6c62155f3ccd7dfa89e1`](https://github.com/vercel/vercel/commit/93be6d188176cdd4451a6c62155f3ccd7dfa89e1), [`0793b7d31e4ff21dd12ff727f2906be2fd63fe3e`](https://github.com/vercel/vercel/commit/0793b7d31e4ff21dd12ff727f2906be2fd63fe3e)]:
  - @vercel/build-utils@13.19.0

## 17.3.7

### Patch Changes

- Updated dependencies [[`055f6239a4fe763b9f3b33cfbb5baa2e0e214767`](https://github.com/vercel/vercel/commit/055f6239a4fe763b9f3b33cfbb5baa2e0e214767)]:
  - @vercel/build-utils@13.18.0

## 17.3.6

### Patch Changes

- Updated dependencies [[`2a6344e205910dafc05cb74a80f98165d95322d7`](https://github.com/vercel/vercel/commit/2a6344e205910dafc05cb74a80f98165d95322d7)]:
  - @vercel/build-utils@13.17.2

## 17.3.5

### Patch Changes

- Updated dependencies [[`5219572d21a2ba4b49cc1c27d244c1ff5d76c591`](https://github.com/vercel/vercel/commit/5219572d21a2ba4b49cc1c27d244c1ff5d76c591)]:
  - @vercel/build-utils@13.17.1

## 17.3.4

### Patch Changes

- Updated dependencies [[`44897297d569742e93725d71ca481803c9b0b9cc`](https://github.com/vercel/vercel/commit/44897297d569742e93725d71ca481803c9b0b9cc)]:
  - @vercel/build-utils@13.17.0

## 17.3.3

### Patch Changes

- Updated dependencies [[`86d1f5b3cbd520af2632d4a3d6a1f24557448c0e`](https://github.com/vercel/vercel/commit/86d1f5b3cbd520af2632d4a3d6a1f24557448c0e), [`1056be976b6ba9b42cc1e2ffe895d255ab6c9850`](https://github.com/vercel/vercel/commit/1056be976b6ba9b42cc1e2ffe895d255ab6c9850), [`c27eedaa1b0e3f6e3770b578f62e5463d82f06e0`](https://github.com/vercel/vercel/commit/c27eedaa1b0e3f6e3770b578f62e5463d82f06e0)]:
  - @vercel/build-utils@13.16.0

## 17.3.2

### Patch Changes

- Updated dependencies [[`4e62f6c2204dd148643f86f140f0ae7995778017`](https://github.com/vercel/vercel/commit/4e62f6c2204dd148643f86f140f0ae7995778017), [`42a70e1e6318615bd420933f9cc978bed3a43936`](https://github.com/vercel/vercel/commit/42a70e1e6318615bd420933f9cc978bed3a43936)]:
  - @vercel/build-utils@13.15.0

## 17.3.1

### Patch Changes

- Updated dependencies [[`9b3ea340f23c1faad6d56c2a54d75bb2e77b0162`](https://github.com/vercel/vercel/commit/9b3ea340f23c1faad6d56c2a54d75bb2e77b0162)]:
  - @vercel/build-utils@13.14.2

## 17.3.0

### Minor Changes

- Add Deployment Checks support to `deploy --prod`. Shows "Running Checks..." spinner when checks are pending, detects check failures before alias promotion, and displays failed check run details with links to logs. ([#15884](https://github.com/vercel/vercel/pull/15884))

### Patch Changes

- Updated dependencies [[`2e15ee828f14de4a849a462429ca03feab161174`](https://github.com/vercel/vercel/commit/2e15ee828f14de4a849a462429ca03feab161174), [`a31c84d1bda56a60da6d7bc6d611b0b18ba3bf57`](https://github.com/vercel/vercel/commit/a31c84d1bda56a60da6d7bc6d611b0b18ba3bf57)]:
  - @vercel/build-utils@13.14.1

## 17.2.69

### Patch Changes

- Updated dependencies [[`42b6ff3113eb7ba5302b8469f8dd10070ecec6f0`](https://github.com/vercel/vercel/commit/42b6ff3113eb7ba5302b8469f8dd10070ecec6f0)]:
  - @vercel/build-utils@13.14.0

## 17.2.68

### Patch Changes

- Updated dependencies [[`a80217a9ed60d7b7f3e98537b0468cc5488078c1`](https://github.com/vercel/vercel/commit/a80217a9ed60d7b7f3e98537b0468cc5488078c1)]:
  - @vercel/build-utils@13.13.0

## 17.2.67

### Patch Changes

- Updated dependencies [[`c98a02d87276f41b1580b78d37f9f671fd9d1f12`](https://github.com/vercel/vercel/commit/c98a02d87276f41b1580b78d37f9f671fd9d1f12)]:
  - @vercel/build-utils@13.12.2

## 17.2.66

### Patch Changes

- Updated dependencies [[`6cb5c6e1216d7a0dbaa6f740875a36f1b7166900`](https://github.com/vercel/vercel/commit/6cb5c6e1216d7a0dbaa6f740875a36f1b7166900)]:
  - @vercel/build-utils@13.12.1

## 17.2.65

### Patch Changes

- Updated dependencies [[`3427149c3751192b54bb4fad9d3b50f171a28666`](https://github.com/vercel/vercel/commit/3427149c3751192b54bb4fad9d3b50f171a28666)]:
  - @vercel/build-utils@13.12.0

## 17.2.64

### Patch Changes

- Add --archive support to `deploy continue` command. ([#15197](https://github.com/vercel/vercel/pull/15197))

- Updated dependencies [[`a54b8f246ac6b43ac8f1674093402e3fe145fd64`](https://github.com/vercel/vercel/commit/a54b8f246ac6b43ac8f1674093402e3fe145fd64)]:
  - @vercel/build-utils@13.11.0

## 17.2.63

### Patch Changes

- Updated dependencies [[`4839214ae9cbcc95d448429bf93133e58284e03f`](https://github.com/vercel/vercel/commit/4839214ae9cbcc95d448429bf93133e58284e03f), [`13f719da050ba4b73b95b51e8edf7141c967b9a2`](https://github.com/vercel/vercel/commit/13f719da050ba4b73b95b51e8edf7141c967b9a2), [`ece813e0a9a75e3ad262817f00050c62f5ad67eb`](https://github.com/vercel/vercel/commit/ece813e0a9a75e3ad262817f00050c62f5ad67eb), [`d7107d025500d6be305895dfd5cd89d87e6eb9f0`](https://github.com/vercel/vercel/commit/d7107d025500d6be305895dfd5cd89d87e6eb9f0), [`25a6a2daa46baba6e8d7dec90eb49213b8150b8c`](https://github.com/vercel/vercel/commit/25a6a2daa46baba6e8d7dec90eb49213b8150b8c)]:
  - @vercel/build-utils@13.10.0
  - @vercel/routing-utils@6.1.1

## 17.2.62

### Patch Changes

- Updated dependencies [[`e5564b684ee40dd60f745327ef206bbe58a5191a`](https://github.com/vercel/vercel/commit/e5564b684ee40dd60f745327ef206bbe58a5191a)]:
  - @vercel/build-utils@13.9.0

## 17.2.61

### Patch Changes

- Updated dependencies [[`62b9c34a92fe6d60d73f81a1674c2e483f12fc8f`](https://github.com/vercel/vercel/commit/62b9c34a92fe6d60d73f81a1674c2e483f12fc8f)]:
  - @vercel/routing-utils@6.1.0
  - @vercel/build-utils@13.8.2

## 17.2.60

### Patch Changes

- Updated dependencies [[`761dd2d91fd2d21f5cb99ece4539c257c83ef3bf`](https://github.com/vercel/vercel/commit/761dd2d91fd2d21f5cb99ece4539c257c83ef3bf)]:
  - @vercel/build-utils@13.8.2

## 17.2.59

### Patch Changes

- Updated dependencies []:
  - @vercel/build-utils@13.8.1

## 17.2.58

### Patch Changes

- Fix bulkRedirectsPath with --prebuilt to support directories ([#15484](https://github.com/vercel/vercel/pull/15484))

  When using `bulkRedirectsPath` with `--prebuilt` deployments, the path can now point to either a file or a directory containing redirect files. Previously, only single files were supported, causing deployments to fail with "No files found at path" when using a directory.

## 17.2.57

### Patch Changes

- Updated dependencies [[`b5542a65e3f1b0e1d1a4b93b89ef7b14d1abfab6`](https://github.com/vercel/vercel/commit/b5542a65e3f1b0e1d1a4b93b89ef7b14d1abfab6), [`8a3558f680d592b4ea47ac7e48c99145d6368941`](https://github.com/vercel/vercel/commit/8a3558f680d592b4ea47ac7e48c99145d6368941)]:
  - @vercel/build-utils@13.8.0

## 17.2.56

### Patch Changes

- Updated dependencies []:
  - @vercel/build-utils@13.7.2

## 17.2.55

### Patch Changes

- Updated dependencies [[`768300b7bfb247613908984d8d86974434ee5473`](https://github.com/vercel/vercel/commit/768300b7bfb247613908984d8d86974434ee5473)]:
  - @vercel/build-utils@13.7.1

## 17.2.54

### Patch Changes

- Updated dependencies [[`83e804013528fc54de31082960ae31f58339bd71`](https://github.com/vercel/vercel/commit/83e804013528fc54de31082960ae31f58339bd71), [`921314f958c4ec85adb09e020310a5becb7f866c`](https://github.com/vercel/vercel/commit/921314f958c4ec85adb09e020310a5becb7f866c)]:
  - @vercel/build-utils@13.7.0

## 17.2.53

### Patch Changes

- Updated dependencies []:
  - @vercel/build-utils@13.6.3

## 17.2.52

### Patch Changes

- Updated dependencies [[`e6c736fb74bedb975caad76d4c1f1e589a1c6cc9`](https://github.com/vercel/vercel/commit/e6c736fb74bedb975caad76d4c1f1e589a1c6cc9)]:
  - @vercel/routing-utils@6.0.2
  - @vercel/build-utils@13.6.2

## 17.2.51

### Patch Changes

- Updated dependencies [[`9721f4948a72d273f792c54f5393aa50ac279209`](https://github.com/vercel/vercel/commit/9721f4948a72d273f792c54f5393aa50ac279209)]:
  - @vercel/build-utils@13.6.2

## 17.2.50

### Patch Changes

- Updated dependencies [[`b3b94f2335026634f4fa9fdfe0671677fa00000e`](https://github.com/vercel/vercel/commit/b3b94f2335026634f4fa9fdfe0671677fa00000e)]:
  - @vercel/routing-utils@6.0.1
  - @vercel/build-utils@13.6.1

## 17.2.49

### Patch Changes

- Updated dependencies []:
  - @vercel/build-utils@13.6.1

## 17.2.48

### Patch Changes

- rename fetch to fetchApi ([#15231](https://github.com/vercel/vercel/pull/15231))

- Updated dependencies [[`e64a85daec784b4fe571abe7405a80aca150007a`](https://github.com/vercel/vercel/commit/e64a85daec784b4fe571abe7405a80aca150007a), [`2db57840669ca2fa8dadf492bd38c21bf9e3cfeb`](https://github.com/vercel/vercel/commit/2db57840669ca2fa8dadf492bd38c21bf9e3cfeb), [`0d42acfd22e51e51cb0e4a5aea7c19f3886ed496`](https://github.com/vercel/vercel/commit/0d42acfd22e51e51cb0e4a5aea7c19f3886ed496), [`8404a7315260851495d708f1c7c6e870d7ffa007`](https://github.com/vercel/vercel/commit/8404a7315260851495d708f1c7c6e870d7ffa007), [`b3a96cc4f276ce8d16c695eabd499d3a17e73aa8`](https://github.com/vercel/vercel/commit/b3a96cc4f276ce8d16c695eabd499d3a17e73aa8), [`9a6358529f0737415110cf03d626dc9ee8e99126`](https://github.com/vercel/vercel/commit/9a6358529f0737415110cf03d626dc9ee8e99126), [`af6a651229cad4ddb7fcc15bd14d06355c2b77ee`](https://github.com/vercel/vercel/commit/af6a651229cad4ddb7fcc15bd14d06355c2b77ee)]:
  - @vercel/routing-utils@6.0.0
  - @vercel/build-utils@13.6.0

## 17.2.47

### Patch Changes

- Updated dependencies [[`0c961fce30d495620542066249dae447764d2eba`](https://github.com/vercel/vercel/commit/0c961fce30d495620542066249dae447764d2eba)]:
  - @vercel/routing-utils@5.4.0
  - @vercel/build-utils@13.5.0

## 17.2.46

### Patch Changes

- Updated dependencies [[`cb79f6f8080fddd3673a8911566085e0265b060b`](https://github.com/vercel/vercel/commit/cb79f6f8080fddd3673a8911566085e0265b060b)]:
  - @vercel/build-utils@13.5.0

## 17.2.45

### Patch Changes

- Updated dependencies [[`09b3540742ac86b768de9775929fef1ef36db412`](https://github.com/vercel/vercel/commit/09b3540742ac86b768de9775929fef1ef36db412)]:
  - @vercel/build-utils@13.4.3

## 17.2.44

### Patch Changes

- Updated dependencies []:
  - @vercel/build-utils@13.4.2

## 17.2.43

### Patch Changes

- Updated dependencies [[`e7685ebeba19b30ae6549860aa8fcd07ba49a6d0`](https://github.com/vercel/vercel/commit/e7685ebeba19b30ae6549860aa8fcd07ba49a6d0)]:
  - @vercel/build-utils@13.4.1

## 17.2.42

### Patch Changes

- Add experimental manual deployment support ([#14857](https://github.com/vercel/vercel/pull/14857))

## 17.2.41

### Patch Changes

- Updated dependencies [[`3cd0b559f1815fdb13f7aa05114bae2b0b0b0e68`](https://github.com/vercel/vercel/commit/3cd0b559f1815fdb13f7aa05114bae2b0b0b0e68)]:
  - @vercel/routing-utils@5.3.3
  - @vercel/build-utils@13.4.0

## 17.2.40

### Patch Changes

- Updated dependencies [[`8f2c79045858cd41fa89522ee13f2ce5d6c81be1`](https://github.com/vercel/vercel/commit/8f2c79045858cd41fa89522ee13f2ce5d6c81be1), [`2686071de8e17161babea397fcd12226de8ecce9`](https://github.com/vercel/vercel/commit/2686071de8e17161babea397fcd12226de8ecce9), [`2b9147bd5678dd9c6b4710aa5c1e8388f993898c`](https://github.com/vercel/vercel/commit/2b9147bd5678dd9c6b4710aa5c1e8388f993898c)]:
  - @vercel/build-utils@13.4.0

## 17.2.39

### Patch Changes

- Updated dependencies [[`012a8e410d09d9a5dcf060b30b4b24b08500823d`](https://github.com/vercel/vercel/commit/012a8e410d09d9a5dcf060b30b4b24b08500823d)]:
  - @vercel/build-utils@13.3.5

## 17.2.38

### Patch Changes

- Remove `customErrorPage` configuration support from `vercel.json` ([#14832](https://github.com/vercel/vercel/pull/14832))

- Updated dependencies [[`45963f54f26a3e54df58a3b6a30e383de4094dd1`](https://github.com/vercel/vercel/commit/45963f54f26a3e54df58a3b6a30e383de4094dd1), [`87ff85b1277d84021bc83aec6fc97021d3fdab9d`](https://github.com/vercel/vercel/commit/87ff85b1277d84021bc83aec6fc97021d3fdab9d)]:
  - @vercel/build-utils@13.3.4

## 17.2.37

### Patch Changes

- Pass detected agent name as `actor` in deployment request body ([#14955](https://github.com/vercel/vercel/pull/14955))

## 17.2.36

### Patch Changes

- Updated dependencies []:
  - @vercel/build-utils@13.3.3

## 17.2.35

### Patch Changes

- Updated dependencies [[`fc357e11cb4b00ab8ec413a0ea3586a87e733f0e`](https://github.com/vercel/vercel/commit/fc357e11cb4b00ab8ec413a0ea3586a87e733f0e), [`ff320caa5c8a0857aad0b989699207a6a703256f`](https://github.com/vercel/vercel/commit/ff320caa5c8a0857aad0b989699207a6a703256f)]:
  - @vercel/build-utils@13.3.2

## 17.2.34

### Patch Changes

- Updated dependencies [[`f45189244c2ca28083b0077532be4e2d9945faf0`](https://github.com/vercel/vercel/commit/f45189244c2ca28083b0077532be4e2d9945faf0)]:
  - @vercel/build-utils@13.3.1

## 17.2.33

### Patch Changes

- Updated dependencies [[`3ee91bd6782888e626486c706dcba65fd51ba0e5`](https://github.com/vercel/vercel/commit/3ee91bd6782888e626486c706dcba65fd51ba0e5), [`ce9208286ed6d29d6764ea4d290680ad98e65d22`](https://github.com/vercel/vercel/commit/ce9208286ed6d29d6764ea4d290680ad98e65d22)]:
  - @vercel/build-utils@13.3.0

## 17.2.32

### Patch Changes

- Updated dependencies [[`4500f1f482cdc19e0904be3b0e5922ceffc6de62`](https://github.com/vercel/vercel/commit/4500f1f482cdc19e0904be3b0e5922ceffc6de62), [`6d87d02723d4385ed1d08bb855fcc43f9466a984`](https://github.com/vercel/vercel/commit/6d87d02723d4385ed1d08bb855fcc43f9466a984)]:
  - @vercel/build-utils@13.2.17

## 17.2.31

### Patch Changes

- Add up to 30 seconds of random skew to APIs returning `Retry-After` headers to prevent thundering herds fighting over a single rate limit token. ([#14737](https://github.com/vercel/vercel/pull/14737))

## 17.2.30

### Patch Changes

- Updated dependencies [[`556d9b418d411e74bd59f682264a31dc71163026`](https://github.com/vercel/vercel/commit/556d9b418d411e74bd59f682264a31dc71163026), [`556d9b418d411e74bd59f682264a31dc71163026`](https://github.com/vercel/vercel/commit/556d9b418d411e74bd59f682264a31dc71163026)]:
  - @vercel/build-utils@13.2.16

## 17.2.29

### Patch Changes

- Updated dependencies [[`ee4463453cfe0711bf46491c080f97b196bdaa5a`](https://github.com/vercel/vercel/commit/ee4463453cfe0711bf46491c080f97b196bdaa5a)]:
  - @vercel/build-utils@13.2.15

## 17.2.28

### Patch Changes

- Add `experimentalServices` to `vercel.json` ([#14612](https://github.com/vercel/vercel/pull/14612))

- Updated dependencies [[`c762e424822819ba1bd8dd0f1fe6496741f7b586`](https://github.com/vercel/vercel/commit/c762e424822819ba1bd8dd0f1fe6496741f7b586)]:
  - @vercel/build-utils@13.2.14

## 17.2.27

### Patch Changes

- Updated dependencies [[`5f085b86b26310e027de5b757a4aac3ff88a9c02`](https://github.com/vercel/vercel/commit/5f085b86b26310e027de5b757a4aac3ff88a9c02)]:
  - @vercel/build-utils@13.2.13

## 17.2.26

### Patch Changes

- Updated dependencies [[`186967277069593406948c0e3099477ba43e181a`](https://github.com/vercel/vercel/commit/186967277069593406948c0e3099477ba43e181a)]:
  - @vercel/build-utils@13.2.12

## 17.2.25

### Patch Changes

- Updated dependencies [[`06bf941478bf7bfe479193ca77cfe3b00ff1a85e`](https://github.com/vercel/vercel/commit/06bf941478bf7bfe479193ca77cfe3b00ff1a85e)]:
  - @vercel/build-utils@13.2.11

## 17.2.24

### Patch Changes

- Updated dependencies [[`f46cab88668c148f2ff9728dd8cafc4f4ea6dda6`](https://github.com/vercel/vercel/commit/f46cab88668c148f2ff9728dd8cafc4f4ea6dda6)]:
  - @vercel/build-utils@13.2.10

## 17.2.23

### Patch Changes

- Updated dependencies [[`74a6b49c53a5cee731c89437b06fc875731c0a87`](https://github.com/vercel/vercel/commit/74a6b49c53a5cee731c89437b06fc875731c0a87)]:
  - @vercel/build-utils@13.2.9

## 17.2.22

### Patch Changes

- Updated dependencies [[`92fe2dfd81c617fb733fec95a2547024d120a408`](https://github.com/vercel/vercel/commit/92fe2dfd81c617fb733fec95a2547024d120a408)]:
  - @vercel/build-utils@13.2.8

## 17.2.21

### Patch Changes

- Updated dependencies [[`b7fe57260459697e7bb16fabde80f4caf147aec4`](https://github.com/vercel/vercel/commit/b7fe57260459697e7bb16fabde80f4caf147aec4), [`460443ef814240f03bb385f95f22431bf496b5fa`](https://github.com/vercel/vercel/commit/460443ef814240f03bb385f95f22431bf496b5fa)]:
  - @vercel/build-utils@13.2.7

## 17.2.20

### Patch Changes

- Updated dependencies [[`984164ff5f148fb6fd397902d16db780e9b98e6c`](https://github.com/vercel/vercel/commit/984164ff5f148fb6fd397902d16db780e9b98e6c), [`6d3c5b66324221f33290022897674af54461333e`](https://github.com/vercel/vercel/commit/6d3c5b66324221f33290022897674af54461333e)]:
  - @vercel/build-utils@13.2.6

## 17.2.19

### Patch Changes

- Updated dependencies [[`e725853a6c41bed634d1e3e2382596f17a18f342`](https://github.com/vercel/vercel/commit/e725853a6c41bed634d1e3e2382596f17a18f342), [`39c95ff6b643a63509571818e67a792df09fd71f`](https://github.com/vercel/vercel/commit/39c95ff6b643a63509571818e67a792df09fd71f), [`d63084dac296ccb2077ed742bc2ade0264da851d`](https://github.com/vercel/vercel/commit/d63084dac296ccb2077ed742bc2ade0264da851d), [`567d2d41e685cd949274411ce0e60e61a3dc3942`](https://github.com/vercel/vercel/commit/567d2d41e685cd949274411ce0e60e61a3dc3942)]:
  - @vercel/routing-utils@5.3.2
  - @vercel/build-utils@13.2.5

## 17.2.18

### Patch Changes

- Updated dependencies [[`c55475f865ecf22f27b8b17f6fc98b9e1455ab5d`](https://github.com/vercel/vercel/commit/c55475f865ecf22f27b8b17f6fc98b9e1455ab5d)]:
  - @vercel/build-utils@13.2.4

## 17.2.17

### Patch Changes

- Add support for `customErrorPage` configuration in `vercel.json` to customize pages for platform errors. ([#14466](https://github.com/vercel/vercel/pull/14466))

## 17.2.16

### Patch Changes

- Updated dependencies [[`288b97aa5ffda33c892dd4fb6ee85d7fef126fdc`](https://github.com/vercel/vercel/commit/288b97aa5ffda33c892dd4fb6ee85d7fef126fdc)]:
  - @vercel/routing-utils@5.3.1
  - @vercel/build-utils@13.2.3

## 17.2.15

### Patch Changes

- Fix example API url ([#14417](https://github.com/vercel/vercel/pull/14417))

## 17.2.14

### Patch Changes

- checkDeploymentStatus now retries up to 3 times on HTTP 429 or 5xx ([#14407](https://github.com/vercel/vercel/pull/14407))

- Use `workspace:*` for workspace dependencies ([#14396](https://github.com/vercel/vercel/pull/14396))

- Updated dependencies [[`6bdbf9e170507a973a53bd881c8c7ecbaa3a930c`](https://github.com/vercel/vercel/commit/6bdbf9e170507a973a53bd881c8c7ecbaa3a930c)]:
  - @vercel/build-utils@13.2.3

## 17.2.13

### Patch Changes

- Updated dependencies [[`f9b8fb23d1d2f873c5c3a0534b12d1e463689bb6`](https://github.com/vercel/vercel/commit/f9b8fb23d1d2f873c5c3a0534b12d1e463689bb6)]:
  - @vercel/build-utils@13.2.2

## 17.2.12

### Patch Changes

- Updated dependencies [[`2ac2f0ea5597a9cd242707fba3ed28a521a75da3`](https://github.com/vercel/vercel/commit/2ac2f0ea5597a9cd242707fba3ed28a521a75da3)]:
  - @vercel/build-utils@13.2.1

## 17.2.11

### Patch Changes

- Updated dependencies [[`2beb1222fbdde06e8a153521871c0a3b33228045`](https://github.com/vercel/vercel/commit/2beb1222fbdde06e8a153521871c0a3b33228045)]:
  - @vercel/build-utils@13.2.0

## 17.2.10

### Patch Changes

- Updated dependencies [[`fb70f3eef445879bcb28962a86c5691bff618f73`](https://github.com/vercel/vercel/commit/fb70f3eef445879bcb28962a86c5691bff618f73)]:
  - @vercel/build-utils@13.1.2

## 17.2.9

### Patch Changes

- Updated dependencies [[`a9340f6f5022eed96d1e42344b5bb67f1239ca41`](https://github.com/vercel/vercel/commit/a9340f6f5022eed96d1e42344b5bb67f1239ca41)]:
  - @vercel/build-utils@13.1.1

## 17.2.8

### Patch Changes

- Updated dependencies [[`045b88c0cb376100492915caf7f11aa3adc88903`](https://github.com/vercel/vercel/commit/045b88c0cb376100492915caf7f11aa3adc88903)]:
  - @vercel/routing-utils@5.3.0

## 17.2.7

### Patch Changes

- Updated dependencies [[`0a1db0d2f42aa5c6f80541d6cadf3904d6131a80`](https://github.com/vercel/vercel/commit/0a1db0d2f42aa5c6f80541d6cadf3904d6131a80)]:
  - @vercel/build-utils@13.1.0

## 17.2.6

### Patch Changes

- Updated dependencies [[`2329dff0836e8699922eed7e70326511f93dd9f8`](https://github.com/vercel/vercel/commit/2329dff0836e8699922eed7e70326511f93dd9f8)]:
  - @vercel/build-utils@13.0.2

## 17.2.5

### Patch Changes

- Include `.vercel/routes.json` during `vc deploy` ([#14279](https://github.com/vercel/vercel/pull/14279))

## 17.2.4

### Patch Changes

- Updated dependencies [[`7faa102e3ff50f54921465ec56162120cb9146ff`](https://github.com/vercel/vercel/commit/7faa102e3ff50f54921465ec56162120cb9146ff)]:
  - @vercel/routing-utils@5.2.2

## 17.2.3

### Patch Changes

- Updated dependencies [[`6221d3c49375450891d4bb1bba9e9702132f671b`](https://github.com/vercel/vercel/commit/6221d3c49375450891d4bb1bba9e9702132f671b)]:
  - @vercel/build-utils@13.0.1

## 17.2.2

### Patch Changes

- Updated dependencies [[`314a62920d965765c71b198ca672ff44242fd1fd`](https://github.com/vercel/vercel/commit/314a62920d965765c71b198ca672ff44242fd1fd)]:
  - @vercel/build-utils@13.0.0

## 17.2.1

### Patch Changes

- Updated dependencies [[`21214ebaf1077f1a9d1d7d4046bffe79db0196d2`](https://github.com/vercel/vercel/commit/21214ebaf1077f1a9d1d7d4046bffe79db0196d2)]:
  - @vercel/build-utils@12.2.4

## 17.2.0

### Minor Changes

- Add TanStack Start framework preset ([#14188](https://github.com/vercel/vercel/pull/14188))

## 17.1.4

### Patch Changes

- Updated dependencies [[`55a1f7691ab944e133a43fc859fb8f373c5982c0`](https://github.com/vercel/vercel/commit/55a1f7691ab944e133a43fc859fb8f373c5982c0)]:
  - @vercel/build-utils@12.2.3

## 17.1.3

### Patch Changes

- Updated dependencies [[`f843e147b71ce44af214647c78eab4a6109db98b`](https://github.com/vercel/vercel/commit/f843e147b71ce44af214647c78eab4a6109db98b)]:
  - @vercel/build-utils@12.2.2

## 17.1.2

### Patch Changes

- Updated dependencies [[`0e63b0b007dd5705434ff594e7576c86dda939bc`](https://github.com/vercel/vercel/commit/0e63b0b007dd5705434ff594e7576c86dda939bc)]:
  - @vercel/build-utils@12.2.1

## 17.1.1

### Patch Changes

- Updated dependencies [[`c4fca8a2ee0eeb863fbe1abeac73c6c760182303`](https://github.com/vercel/vercel/commit/c4fca8a2ee0eeb863fbe1abeac73c6c760182303)]:
  - @vercel/routing-utils@5.2.1

## 17.1.0

### Minor Changes

- Add support for Bun through a vercel.json property ([#14130](https://github.com/vercel/vercel/pull/14130))

### Patch Changes

- Updated dependencies [[`970781cb50ebdb0379056abe1700bba4a53fcf7c`](https://github.com/vercel/vercel/commit/970781cb50ebdb0379056abe1700bba4a53fcf7c)]:
  - @vercel/build-utils@12.2.0

## 17.0.4

### Patch Changes

- Updated dependencies [[`bcf9c18da437d9566eeff1fdaedb11abb00c080c`](https://github.com/vercel/vercel/commit/bcf9c18da437d9566eeff1fdaedb11abb00c080c)]:
  - @vercel/build-utils@12.1.3

## 17.0.3

### Patch Changes

- Updated dependencies [[`df38583152228b40060a5b11ef63c6a33cb12249`](https://github.com/vercel/vercel/commit/df38583152228b40060a5b11ef63c6a33cb12249)]:
  - @vercel/build-utils@12.1.2

## 17.0.2

### Patch Changes

- Updated dependencies [[`0fd2477a7510c7856c6d7e6622c72b712c285fe7`](https://github.com/vercel/vercel/commit/0fd2477a7510c7856c6d7e6622c72b712c285fe7)]:
  - @vercel/build-utils@12.1.1

## 17.0.1

### Patch Changes

- Updated dependencies [[`07cefee4765af8797855092d387a834eaa8a987a`](https://github.com/vercel/vercel/commit/07cefee4765af8797855092d387a834eaa8a987a), [`6deaf1c665aeacd57d075d2b808a8b2880023b53`](https://github.com/vercel/vercel/commit/6deaf1c665aeacd57d075d2b808a8b2880023b53)]:
  - @vercel/routing-utils@5.2.0

## 17.0.0

### Major Changes

- Set prebuilt in the client options when sending requests to api-deployments ([#13950](https://github.com/vercel/vercel/pull/13950))

## 16.0.1

### Patch Changes

- Updated dependencies [[`fa9310f879f9e4c72c64bbf542e1e242914f800f`](https://github.com/vercel/vercel/commit/fa9310f879f9e4c72c64bbf542e1e242914f800f)]:
  - @vercel/build-utils@12.1.0

## 16.0.0

### Major Changes

- Drop Node.js 18, bump minimum to Node.js 20 ([#13856](https://github.com/vercel/vercel/pull/13856))

### Patch Changes

- Updated dependencies [[`d1ca3ed3ac1b9830403dc9dc3520e963ef8bec8e`](https://github.com/vercel/vercel/commit/d1ca3ed3ac1b9830403dc9dc3520e963ef8bec8e)]:
  - @vercel/build-utils@12.0.0

## 15.3.15

### Patch Changes

- Updated dependencies [[`28a41c6fddc7a3bc92fa54279063428b329e3104`](https://github.com/vercel/vercel/commit/28a41c6fddc7a3bc92fa54279063428b329e3104)]:
  - @vercel/build-utils@11.0.2

## 15.3.14

### Patch Changes

- Updated dependencies [[`8a020e07c2116833bbe39ee43f62efad9f7de0de`](https://github.com/vercel/vercel/commit/8a020e07c2116833bbe39ee43f62efad9f7de0de)]:
  - @vercel/build-utils@11.0.1

## 15.3.13

### Patch Changes

- Updated dependencies [[`b79db72d870a8d2e98e36a7413c656ae80fed01f`](https://github.com/vercel/vercel/commit/b79db72d870a8d2e98e36a7413c656ae80fed01f)]:
  - @vercel/build-utils@11.0.0

## 15.3.12

### Patch Changes

- Reverting support for `preferredRegion` ([#13566](https://github.com/vercel/vercel/pull/13566))

- Updated dependencies [[`bae121f5ba238a7e98ac6159bc4cf36e23c33142`](https://github.com/vercel/vercel/commit/bae121f5ba238a7e98ac6159bc4cf36e23c33142)]:
  - @vercel/routing-utils@5.1.1
  - @vercel/build-utils@10.6.7

## 15.3.11

### Patch Changes

- Updated dependencies [[`f37cd4e2eb35764a658f617643e2ab228191e7e2`](https://github.com/vercel/vercel/commit/f37cd4e2eb35764a658f617643e2ab228191e7e2)]:
  - @vercel/build-utils@10.6.6

## 15.3.10

### Patch Changes

- Updated dependencies [[`ed2d1c1ea934e803c5e656b1663034176aef2f27`](https://github.com/vercel/vercel/commit/ed2d1c1ea934e803c5e656b1663034176aef2f27)]:
  - @vercel/build-utils@10.6.5

## 15.3.9

### Patch Changes

- Updated dependencies [[`dc424e1b09230e35f4953e2c4d1ccdab18f57d8c`](https://github.com/vercel/vercel/commit/dc424e1b09230e35f4953e2c4d1ccdab18f57d8c)]:
  - @vercel/build-utils@10.6.4

## 15.3.8

### Patch Changes

- Updated dependencies [[`612f2af54c05ed758243122fe9ef2743c8ebd4c8`](https://github.com/vercel/vercel/commit/612f2af54c05ed758243122fe9ef2743c8ebd4c8), [`abf657ed5d52caa8965dcd3147174e940cca72b1`](https://github.com/vercel/vercel/commit/abf657ed5d52caa8965dcd3147174e940cca72b1)]:
  - @vercel/build-utils@10.6.3

## 15.3.7

### Patch Changes

- Updated dependencies [[`53cbed6a060885094384b27108ac162193326aae`](https://github.com/vercel/vercel/commit/53cbed6a060885094384b27108ac162193326aae), [`7103cde0b7e0468773d1c596e223105233260e40`](https://github.com/vercel/vercel/commit/7103cde0b7e0468773d1c596e223105233260e40)]:
  - @vercel/routing-utils@5.1.0
  - @vercel/build-utils@10.6.2

## 15.3.6

### Patch Changes

- Updated dependencies [[`8f791807ae04479e538c11ccd709b39ed210e477`](https://github.com/vercel/vercel/commit/8f791807ae04479e538c11ccd709b39ed210e477)]:
  - @vercel/routing-utils@5.0.8

## 15.3.5

### Patch Changes

- Updated dependencies [[`b5fed7cca786d93b7c88af275ce1dca5e5b59098`](https://github.com/vercel/vercel/commit/b5fed7cca786d93b7c88af275ce1dca5e5b59098)]:
  - @vercel/routing-utils@5.0.7

## 15.3.4

### Patch Changes

- Updated dependencies [[`826539f0236c5532c473e2490da6ea797d363423`](https://github.com/vercel/vercel/commit/826539f0236c5532c473e2490da6ea797d363423), [`3c6cc512cf74439053b3614f95fcdf211c2d8a6d`](https://github.com/vercel/vercel/commit/3c6cc512cf74439053b3614f95fcdf211c2d8a6d), [`ff37e3c80d945d98696c05071b3b3c95fe78212f`](https://github.com/vercel/vercel/commit/ff37e3c80d945d98696c05071b3b3c95fe78212f), [`826539f0236c5532c473e2490da6ea797d363423`](https://github.com/vercel/vercel/commit/826539f0236c5532c473e2490da6ea797d363423)]:
  - @vercel/build-utils@10.6.1
  - @vercel/routing-utils@5.0.6

## 15.3.3

### Patch Changes

- Updated dependencies [[`9e783f33df5181f93ff259b5f3c19e8cacf68afc`](https://github.com/vercel/vercel/commit/9e783f33df5181f93ff259b5f3c19e8cacf68afc)]:
  - @vercel/routing-utils@5.0.5

## 15.3.2

### Patch Changes

- Updated dependencies [[`36cd6a44bf4daf429babb430c7f1e3f7130d30ee`](https://github.com/vercel/vercel/commit/36cd6a44bf4daf429babb430c7f1e3f7130d30ee), [`0d86d9c3fa61ae91f0ed4ffe4c0c97655411468f`](https://github.com/vercel/vercel/commit/0d86d9c3fa61ae91f0ed4ffe4c0c97655411468f)]:
  - @vercel/build-utils@10.6.0

## 15.3.1

### Patch Changes

- Rename findConfig to findMicrofrontendsConfig ([#13277](https://github.com/vercel/vercel/pull/13277))

## 15.3.0

### Minor Changes

- Infer microfrontends.json and microfrontends.jsonc if rootDirectory not specified ([#13263](https://github.com/vercel/vercel/pull/13263))

## 15.2.0

### Minor Changes

- Add special case for including microfrontend config ([#13258](https://github.com/vercel/vercel/pull/13258))

## 15.1.6

### Patch Changes

- Updated dependencies [[`9c5bcad83a8e8b75bd7371649d1287890f33bb47`](https://github.com/vercel/vercel/commit/9c5bcad83a8e8b75bd7371649d1287890f33bb47), [`6ada3b30626582e9bad11a450a6b79bb387d6d49`](https://github.com/vercel/vercel/commit/6ada3b30626582e9bad11a450a6b79bb387d6d49)]:
  - @vercel/build-utils@10.5.1

## 15.1.5

### Patch Changes

- Add yarn Plug'n'Play files to default Vercel ignore list ([#13140](https://github.com/vercel/vercel/pull/13140))

- Updated dependencies [[`ac8efbbd20e6d006dfd050c452cf3ef28f7bb9a7`](https://github.com/vercel/vercel/commit/ac8efbbd20e6d006dfd050c452cf3ef28f7bb9a7)]:
  - @vercel/build-utils@10.5.0

## 15.1.4

### Patch Changes

- Updated dependencies [[`47e5335cadc62398600c456c09120582adb25c88`](https://github.com/vercel/vercel/commit/47e5335cadc62398600c456c09120582adb25c88)]:
  - @vercel/build-utils@10.4.0

## 15.1.3

### Patch Changes

- Updated dependencies [[`9f715de0aab615e5fb506a3a905a8076134e9f95`](https://github.com/vercel/vercel/commit/9f715de0aab615e5fb506a3a905a8076134e9f95), [`ae369a7b89bd328504b1c0a5fe83d4affb13e71f`](https://github.com/vercel/vercel/commit/ae369a7b89bd328504b1c0a5fe83d4affb13e71f)]:
  - @vercel/build-utils@10.3.2

## 15.1.2

### Patch Changes

- Updated dependencies [[`55008433b9ed9fe565142285f548f6d84cc021cc`](https://github.com/vercel/vercel/commit/55008433b9ed9fe565142285f548f6d84cc021cc), [`5155a42d1c193b0aba412c8d6be74782d40057ac`](https://github.com/vercel/vercel/commit/5155a42d1c193b0aba412c8d6be74782d40057ac), [`70bec851b77ec3093723da2fbadfd82ea7ffd5f3`](https://github.com/vercel/vercel/commit/70bec851b77ec3093723da2fbadfd82ea7ffd5f3)]:
  - @vercel/build-utils@10.3.1

## 15.1.1

### Patch Changes

- Updated dependencies [[`5211cd0493b9ec7e352860d1fd238d7fae1e9a5b`](https://github.com/vercel/vercel/commit/5211cd0493b9ec7e352860d1fd238d7fae1e9a5b), [`9143b8ccecbc7d3427a5534acfb00a0493e92fb2`](https://github.com/vercel/vercel/commit/9143b8ccecbc7d3427a5534acfb00a0493e92fb2)]:
  - @vercel/build-utils@10.3.0

## 15.1.0

### Minor Changes

- Detect v9 pnpm lock files as pnpm 10 for new projects ([#13072](https://github.com/vercel/vercel/pull/13072))

### Patch Changes

- fix(cli): catch json parse ([#13071](https://github.com/vercel/vercel/pull/13071))

- Updated dependencies [[`adb1f80db1337f10c6310e3d05bbabb7bac3f05d`](https://github.com/vercel/vercel/commit/adb1f80db1337f10c6310e3d05bbabb7bac3f05d), [`00c622d4497d37932d17571854c19bd2340d5c36`](https://github.com/vercel/vercel/commit/00c622d4497d37932d17571854c19bd2340d5c36), [`ef75bcc0ef2400f4f704f500b09a0f20e1f0d0a0`](https://github.com/vercel/vercel/commit/ef75bcc0ef2400f4f704f500b09a0f20e1f0d0a0), [`1b5c53642abca43ce6223f1f58d1586ee2fd87b1`](https://github.com/vercel/vercel/commit/1b5c53642abca43ce6223f1f58d1586ee2fd87b1)]:
  - @vercel/build-utils@10.2.0

## 15.0.8

### Patch Changes

- Updated dependencies [[`09c9c9fb0bb1ca4c23a7f1547c4d51b05f4eae24`](https://github.com/vercel/vercel/commit/09c9c9fb0bb1ca4c23a7f1547c4d51b05f4eae24)]:
  - @vercel/build-utils@10.1.0

## 15.0.7

### Patch Changes

- Updated dependencies [[`5f8cc837c400ee7b493caa03931310637193ed24`](https://github.com/vercel/vercel/commit/5f8cc837c400ee7b493caa03931310637193ed24), [`f25215c31d972cacb29ad254e768f993445e2a07`](https://github.com/vercel/vercel/commit/f25215c31d972cacb29ad254e768f993445e2a07), [`244c4101e68edcc82c920e713172a7d109916f03`](https://github.com/vercel/vercel/commit/244c4101e68edcc82c920e713172a7d109916f03), [`c98677c379b92654b6e9d03bef5f7ec1173cb93d`](https://github.com/vercel/vercel/commit/c98677c379b92654b6e9d03bef5f7ec1173cb93d)]:
  - @vercel/build-utils@10.0.1

## 15.0.6

### Patch Changes

- Updated dependencies [[`e4972fa9adbecd19687aff71ec22b46ce0f3a4fb`](https://github.com/vercel/vercel/commit/e4972fa9adbecd19687aff71ec22b46ce0f3a4fb)]:
  - @vercel/build-utils@10.0.0

## 15.0.5

### Patch Changes

- Updated dependencies [[`3688e7b3206f69f2456a9963c9e30077cab3fbd4`](https://github.com/vercel/vercel/commit/3688e7b3206f69f2456a9963c9e30077cab3fbd4), [`c93dbecb641890d2936547395d7744a5c197800a`](https://github.com/vercel/vercel/commit/c93dbecb641890d2936547395d7744a5c197800a)]:
  - @vercel/build-utils@9.3.1

## 15.0.4

### Patch Changes

- Updated dependencies [[`cc0b7194b119f72f59f77f9fba7e7a1188dac03c`](https://github.com/vercel/vercel/commit/cc0b7194b119f72f59f77f9fba7e7a1188dac03c)]:
  - @vercel/build-utils@9.3.0

## 15.0.3

### Patch Changes

- Updated dependencies [[`c2ffb3f987cdc6766cc4c1609fff2b0da724b70c`](https://github.com/vercel/vercel/commit/c2ffb3f987cdc6766cc4c1609fff2b0da724b70c)]:
  - @vercel/routing-utils@5.0.4

## 15.0.2

### Patch Changes

- Updated dependencies [[`5c404c56702ff8685628ffe0db8a90e8cb87568a`](https://github.com/vercel/vercel/commit/5c404c56702ff8685628ffe0db8a90e8cb87568a)]:
  - @vercel/build-utils@9.2.1

## 15.0.1

### Patch Changes

- Updated dependencies [[`150990344d7195c72bb336614153c77d8cefb78c`](https://github.com/vercel/vercel/commit/150990344d7195c72bb336614153c77d8cefb78c)]:
  - @vercel/routing-utils@5.0.3

## 15.0.0

### Major Changes

- [cli] Remove support for node@16 ([#12857](https://github.com/vercel/vercel/pull/12857))

## 14.0.1

### Patch Changes

- Updated dependencies [[`5c696af2b40f0fc368e84cafa6d82b2ce998fc19`](https://github.com/vercel/vercel/commit/5c696af2b40f0fc368e84cafa6d82b2ce998fc19)]:
  - @vercel/build-utils@9.2.0

## 14.0.0

### Major Changes

- Ignore .yarn/cache by default on vercel CLI deploys ([#12977](https://github.com/vercel/vercel/pull/12977))

- Make split-tgz the default for archive deployments ([#12943](https://github.com/vercel/vercel/pull/12943))

### Patch Changes

- Updated dependencies [[`b52b7e3a8cd775d56149683cb809b7ad9c77a514`](https://github.com/vercel/vercel/commit/b52b7e3a8cd775d56149683cb809b7ad9c77a514), [`3d310f508b9ff8f891838d8ba8ea24e428a06a9d`](https://github.com/vercel/vercel/commit/3d310f508b9ff8f891838d8ba8ea24e428a06a9d)]:
  - @vercel/build-utils@9.1.1
  - @vercel/routing-utils@5.0.2

## 13.5.6

### Patch Changes

- Updated dependencies [[`16b38a92574695f9961c7cc00cf631fe434c26c8`](https://github.com/vercel/vercel/commit/16b38a92574695f9961c7cc00cf631fe434c26c8)]:
  - @vercel/routing-utils@5.0.1

## 13.5.5

### Patch Changes

- Updated dependencies [[`745404610a836fa6c2068c5c192d2f3e8b86918f`](https://github.com/vercel/vercel/commit/745404610a836fa6c2068c5c192d2f3e8b86918f), [`3a5507fd1459c77b4491f1c9c3a64ad42e4ff009`](https://github.com/vercel/vercel/commit/3a5507fd1459c77b4491f1c9c3a64ad42e4ff009)]:
  - @vercel/build-utils@9.1.0

## 13.5.4

### Patch Changes

- Updated dependencies [[`e570a1660c2b18a41d8c3985e645a175a44a5ea4`](https://github.com/vercel/vercel/commit/e570a1660c2b18a41d8c3985e645a175a44a5ea4)]:
  - @vercel/build-utils@9.0.1

## 13.5.3

### Patch Changes

- Updated dependencies [[`e6b0343585cc3cdf02467fd3264b1f57b2ffb0da`](https://github.com/vercel/vercel/commit/e6b0343585cc3cdf02467fd3264b1f57b2ffb0da), [`e6b0343585cc3cdf02467fd3264b1f57b2ffb0da`](https://github.com/vercel/vercel/commit/e6b0343585cc3cdf02467fd3264b1f57b2ffb0da), [`e6b0343585cc3cdf02467fd3264b1f57b2ffb0da`](https://github.com/vercel/vercel/commit/e6b0343585cc3cdf02467fd3264b1f57b2ffb0da)]:
  - @vercel/build-utils@9.0.0

## 13.5.2

### Patch Changes

- Updated dependencies [[`f031084df97745754da800a8c23a29ae2d58e1e8`](https://github.com/vercel/vercel/commit/f031084df97745754da800a8c23a29ae2d58e1e8)]:
  - @vercel/routing-utils@5.0.0

## 13.5.1

### Patch Changes

- Updated dependencies [[`7c3114ff8a1bdf0933c008a83e46c3d8f6dfcf7d`](https://github.com/vercel/vercel/commit/7c3114ff8a1bdf0933c008a83e46c3d8f6dfcf7d), [`0c4ce9cfbf0c6d3108656584d56fa501e3efe15e`](https://github.com/vercel/vercel/commit/0c4ce9cfbf0c6d3108656584d56fa501e3efe15e)]:
  - @vercel/build-utils@8.8.0
  - @vercel/routing-utils@4.0.0

## 13.5.0

### Minor Changes

- Support splitting archive deployments in parts. ([#12671](https://github.com/vercel/vercel/pull/12671))

### Patch Changes

- Updated dependencies [[`a35f77e5dddc4faa6c4492b2b3c6971e7200749e`](https://github.com/vercel/vercel/commit/a35f77e5dddc4faa6c4492b2b3c6971e7200749e)]:
  - @vercel/build-utils@8.7.0

## 13.4.20

### Patch Changes

- Use `vitest` in client package ([#12530](https://github.com/vercel/vercel/pull/12530))

- Refactor to avoid setting max listeners globally ([#12647](https://github.com/vercel/vercel/pull/12647))

## 13.4.19

### Patch Changes

- Suggest archive flag during specific failed deployment errors ([#12636](https://github.com/vercel/vercel/pull/12636))

- Updated dependencies [[`d5474ec05886abfb2fc5dd69c54072a7c34498b5`](https://github.com/vercel/vercel/commit/d5474ec05886abfb2fc5dd69c54072a7c34498b5)]:
  - @vercel/build-utils@8.6.0

## 13.4.18

### Patch Changes

- Cancel other uploads when one fails ([#12635](https://github.com/vercel/vercel/pull/12635))

- Updated dependencies [[`a97f3f13ea3f27fd143e7692544bbd4919771a7a`](https://github.com/vercel/vercel/commit/a97f3f13ea3f27fd143e7692544bbd4919771a7a)]:
  - @vercel/build-utils@8.5.0

## 13.4.17

### Patch Changes

- Updated dependencies [[`79fbf1c95f4fa9bfe6af17aa3e13cf18424fc521`](https://github.com/vercel/vercel/commit/79fbf1c95f4fa9bfe6af17aa3e13cf18424fc521)]:
  - @vercel/error-utils@2.0.3

## 13.4.16

### Patch Changes

- Updated dependencies [[`5a6605bbd99c3b4c3f06fc315dd3978fe7801d00`](https://github.com/vercel/vercel/commit/5a6605bbd99c3b4c3f06fc315dd3978fe7801d00)]:
  - @vercel/build-utils@8.4.12

## 13.4.15

### Patch Changes

- Updated dependencies [[`d01c6b98d6f5f2718b69edec71b4aec40822bfe6`](https://github.com/vercel/vercel/commit/d01c6b98d6f5f2718b69edec71b4aec40822bfe6), [`3a2c2529c642cc2efc11d08a18f2da2ff423b15f`](https://github.com/vercel/vercel/commit/3a2c2529c642cc2efc11d08a18f2da2ff423b15f)]:
  - @vercel/build-utils@8.4.11

## 13.4.14

### Patch Changes

- Updated dependencies [[`6bc94805af7550967ca675194b5b956284da8797`](https://github.com/vercel/vercel/commit/6bc94805af7550967ca675194b5b956284da8797)]:
  - @vercel/build-utils@8.4.10

## 13.4.13

### Patch Changes

- Updated dependencies [[`dfad4af5c65a565e0afe28731d3918d03d5085b2`](https://github.com/vercel/vercel/commit/dfad4af5c65a565e0afe28731d3918d03d5085b2)]:
  - @vercel/build-utils@8.4.9

## 13.4.12

### Patch Changes

- Updated dependencies [[`226028a8f205a4f795ce8dfdeffc0265cca8d9e2`](https://github.com/vercel/vercel/commit/226028a8f205a4f795ce8dfdeffc0265cca8d9e2)]:
  - @vercel/build-utils@8.4.8

## 13.4.11

### Patch Changes

- Updated dependencies [[`a6227a56d7feec77b5355d2cd5fc07f151021d73`](https://github.com/vercel/vercel/commit/a6227a56d7feec77b5355d2cd5fc07f151021d73), [`e312d610177b28cf1592b18ca85b8d4e088ffc05`](https://github.com/vercel/vercel/commit/e312d610177b28cf1592b18ca85b8d4e088ffc05)]:
  - @vercel/build-utils@8.4.7

## 13.4.10

### Patch Changes

- Replace `@zeit/fetch` usage with `node-fetch` ([#12171](https://github.com/vercel/vercel/pull/12171))

- Updated dependencies [[`5431ffd5de6a572f247e63f737576b4a04884f7b`](https://github.com/vercel/vercel/commit/5431ffd5de6a572f247e63f737576b4a04884f7b)]:
  - @vercel/build-utils@8.4.6

## 13.4.9

### Patch Changes

- Updated dependencies [[`62f434a79fe25009e63fcaefda0abe283c590f58`](https://github.com/vercel/vercel/commit/62f434a79fe25009e63fcaefda0abe283c590f58)]:
  - @vercel/build-utils@8.4.5

## 13.4.8

### Patch Changes

- Updated dependencies [[`2dab096e952c25521bac2537039ed7ca15675095`](https://github.com/vercel/vercel/commit/2dab096e952c25521bac2537039ed7ca15675095)]:
  - @vercel/build-utils@8.4.4

## 13.4.7

### Patch Changes

- Updated dependencies [[`f1904566e5c24919425fc2b6c8c84f25f3478e74`](https://github.com/vercel/vercel/commit/f1904566e5c24919425fc2b6c8c84f25f3478e74)]:
  - @vercel/build-utils@8.4.3

## 13.4.6

### Patch Changes

- Updated dependencies [[`8e90f4156`](https://github.com/vercel/vercel/commit/8e90f415663226411ee6f294e30331a95806e53e)]:
  - @vercel/build-utils@8.4.2

## 13.4.5

### Patch Changes

- Updated dependencies [[`04e15410f`](https://github.com/vercel/vercel/commit/04e15410f09453c528c133d1432fd8b183c5097c)]:
  - @vercel/build-utils@8.4.1

## 13.4.4

### Patch Changes

- Updated dependencies [[`49c95b77a`](https://github.com/vercel/vercel/commit/49c95b77a2cea23c6f98c5e084dbe35d081b40bc)]:
  - @vercel/build-utils@8.4.0

## 13.4.3

### Patch Changes

- Updated dependencies [[`40b7ee0d2`](https://github.com/vercel/vercel/commit/40b7ee0d297c212961279639d9c73d4fed2312f8), [`78a3be23e`](https://github.com/vercel/vercel/commit/78a3be23edff1e59a09a75a8adc2013a5a53fb1d)]:
  - @vercel/build-utils@8.3.9

## 13.4.2

### Patch Changes

- Updated dependencies [[`06337ed0b`](https://github.com/vercel/vercel/commit/06337ed0bb1ab4becd1554642c162c75bdcc91c2), [`2fc9e6d81`](https://github.com/vercel/vercel/commit/2fc9e6d8104a3d6308873ef8dafa27c32f0b97be)]:
  - @vercel/build-utils@8.3.8

## 13.4.1

### Patch Changes

- Updated dependencies [[`c6d469595`](https://github.com/vercel/vercel/commit/c6d469595372d53398c3f2eb35b644a22c56e4f6)]:
  - @vercel/build-utils@8.3.7

## 13.4.0

### Minor Changes

- Display Deployment Retention Policies in vc ls [project] ([#11676](https://github.com/vercel/vercel/pull/11676))

## 13.3.4

### Patch Changes

- Updated dependencies [[`bec80e76a`](https://github.com/vercel/vercel/commit/bec80e76afe546072d4138f3ed3d6eda56d3f370)]:
  - @vercel/build-utils@8.3.6

## 13.3.3

### Patch Changes

- Updated dependencies [[`9d9b2fee6`](https://github.com/vercel/vercel/commit/9d9b2fee64b5638a313366ccb3eb2e0b337b4750)]:
  - @vercel/build-utils@8.3.5

## 13.3.2

### Patch Changes

- Updated dependencies [[`ae2bdab65`](https://github.com/vercel/vercel/commit/ae2bdab6544d76687785b40eded0a40e3ea477ff)]:
  - @vercel/build-utils@8.3.4

## 13.3.1

### Patch Changes

- Updated dependencies [[`9290c57b8`](https://github.com/vercel/vercel/commit/9290c57b83cc45a428e4ce96dd4402f97ec7f821)]:
  - @vercel/build-utils@8.3.3

## 13.3.0

### Minor Changes

- Send `customEnvironmentSlugOrId` to the create deployment endpoint ([#11789](https://github.com/vercel/vercel/pull/11789))

### Patch Changes

- Updated dependencies [[`3eb40c8c2`](https://github.com/vercel/vercel/commit/3eb40c8c2d205ff3c237774eb0b63135c9298d5d)]:
  - @vercel/build-utils@8.3.2

## 13.2.11

### Patch Changes

- Updated dependencies [[`fc82c3dac`](https://github.com/vercel/vercel/commit/fc82c3dac762c38ee74d6586c9bfe2f402b3fe57)]:
  - @vercel/build-utils@8.3.1

## 13.2.10

### Patch Changes

- Updated dependencies [[`394eddb2a`](https://github.com/vercel/vercel/commit/394eddb2a9f4d9096315fe53f8d27a5401900e5f), [`b9d18c583`](https://github.com/vercel/vercel/commit/b9d18c5835ff16316fafb854eb6447df9c841b98)]:
  - @vercel/build-utils@8.3.0

## 13.2.9

### Patch Changes

- Updated dependencies [[`5c12ed695`](https://github.com/vercel/vercel/commit/5c12ed69500ceff6a9dc544eab0acd7af64c044a), [`21444a38e`](https://github.com/vercel/vercel/commit/21444a38e50ed680c91b0e3955f15e378eeda64b), [`06d2d860e`](https://github.com/vercel/vercel/commit/06d2d860e47aed792247bf929805b180ed6e2dab)]:
  - @vercel/build-utils@8.2.2

## 13.2.8

### Patch Changes

- Updated dependencies [[`83741a0eb`](https://github.com/vercel/vercel/commit/83741a0eb9e44457b083e8790a11eb89984e6357)]:
  - @vercel/build-utils@8.2.1

## 13.2.7

### Patch Changes

- Updated dependencies [[`d3c1267e2`](https://github.com/vercel/vercel/commit/d3c1267e24082789ea6382cf6af81dd40df288ff), [`ccd7eb1fb`](https://github.com/vercel/vercel/commit/ccd7eb1fb78f7ac9effdbe1935de3bda82c97fe3)]:
  - @vercel/build-utils@8.2.0

## 13.2.6

### Patch Changes

- Updated dependencies [[`ad6945435`](https://github.com/vercel/vercel/commit/ad69454352b519b2b0ed326f245c779530554bf2)]:
  - @vercel/build-utils@8.1.3

## 13.2.5

### Patch Changes

- Updated dependencies [[`1682ad43d`](https://github.com/vercel/vercel/commit/1682ad43d0064b22b1248a7e946746b838f00076)]:
  - @vercel/build-utils@8.1.2

## 13.2.4

### Patch Changes

- Updated dependencies [[`2f7a6ed5f`](https://github.com/vercel/vercel/commit/2f7a6ed5f92d454000f92247d3b6548e2064f4e6)]:
  - @vercel/build-utils@8.1.1

## 13.2.3

### Patch Changes

- Updated dependencies [[`5014b1e82`](https://github.com/vercel/vercel/commit/5014b1e82a46181baeb727ffe6d14000b6a4b1d7)]:
  - @vercel/build-utils@8.1.0

## 13.2.2

### Patch Changes

- Updated dependencies [[`15475c8a2`](https://github.com/vercel/vercel/commit/15475c8a2c303a1dd189ba24044fac750280dd2e), [`21f5e7375`](https://github.com/vercel/vercel/commit/21f5e7375e4cb4ceed98ab56486d09a85fa3894d)]:
  - @vercel/build-utils@8.0.0

## 13.2.1

### Patch Changes

- Updated dependencies [[`2826563ff`](https://github.com/vercel/vercel/commit/2826563ffab7ab01d3c85def2cad8c4041cd88b1)]:
  - @vercel/build-utils@7.12.0

## 13.2.0

### Minor Changes

- Always use v13 of create deployment API endpoint ([#11351](https://github.com/vercel/vercel/pull/11351))

## 13.1.9

### Patch Changes

- Handle `--repo` linked in `vc deploy --prebuilt` ([#11309](https://github.com/vercel/vercel/pull/11309))

- Updated dependencies [[`73b112b1f`](https://github.com/vercel/vercel/commit/73b112b1f74480e1bb941e1b754105fc7dace401)]:
  - @vercel/build-utils@7.11.0

## 13.1.8

### Patch Changes

- Updated dependencies [[`1825b58df`](https://github.com/vercel/vercel/commit/1825b58df8d783e79f0addf262618f422246f4b3)]:
  - @vercel/build-utils@7.10.0

## 13.1.7

### Patch Changes

- Updated dependencies [[`11218a179`](https://github.com/vercel/vercel/commit/11218a179870a5420c5a6ff720cd4aec4f7e1c5e)]:
  - @vercel/build-utils@7.9.1

## 13.1.6

### Patch Changes

- Updated dependencies [[`8ea93839c`](https://github.com/vercel/vercel/commit/8ea93839ccc70816f3ece9d7cfdb857aa7a4b015)]:
  - @vercel/build-utils@7.9.0

## 13.1.5

### Patch Changes

- Updated dependencies [[`908e7837d`](https://github.com/vercel/vercel/commit/908e7837d55bc02e708f402c700e00208415e954), [`5e3656ec1`](https://github.com/vercel/vercel/commit/5e3656ec1b3f0561091636582715ba09ddd8cb2d)]:
  - @vercel/build-utils@7.8.0

## 13.1.4

### Patch Changes

- Updated dependencies [[`37b193c84`](https://github.com/vercel/vercel/commit/37b193c845d8b63d93bb0017fbc1a6a35306ef1f)]:
  - @vercel/build-utils@7.7.1

## 13.1.3

### Patch Changes

- Updated dependencies [[`24c3dd282`](https://github.com/vercel/vercel/commit/24c3dd282d7714cd63d2b94fb94745c45fdc79ab)]:
  - @vercel/build-utils@7.7.0

## 13.1.2

### Patch Changes

- Updated dependencies [[`b6ed28b9b`](https://github.com/vercel/vercel/commit/b6ed28b9b1712f882c93fe053b70d3eb1df21819), [`8ba0ce932`](https://github.com/vercel/vercel/commit/8ba0ce932434c6295fedb5307bee59a804b7e6a8), [`0d034b682`](https://github.com/vercel/vercel/commit/0d034b6820c0f3252949c0ffc483048c5aac7f04), [`abaa700ce`](https://github.com/vercel/vercel/commit/abaa700cea44c723cfc851baa2dfe9e1ae2e8a5c)]:
  - @vercel/build-utils@7.6.0

## 13.1.1

### Patch Changes

- More helpful error message when `vc deploy --prebuilt` has missing files ([#11105](https://github.com/vercel/vercel/pull/11105))

## 13.1.0

### Minor Changes

- Upload files referenced by "filePathMap" during `vc deploy --prebuilt` ([#11077](https://github.com/vercel/vercel/pull/11077))

## 13.0.14

### Patch Changes

- Updated dependencies [[`cdddb33ad`](https://github.com/vercel/vercel/commit/cdddb33ad49f6080c49f4fff3767e6111acd0bbe)]:
  - @vercel/build-utils@7.5.1

## 13.0.13

### Patch Changes

- Updated dependencies [[`98040ec24`](https://github.com/vercel/vercel/commit/98040ec24e1ee585865d11eb216b6525d39d209e)]:
  - @vercel/build-utils@7.5.0

## 13.0.12

### Patch Changes

- Updated dependencies [[`67fa2f3dd`](https://github.com/vercel/vercel/commit/67fa2f3dd6a6d5a3504b7f9081e56deff7b36eab)]:
  - @vercel/build-utils@7.4.1

## 13.0.11

### Patch Changes

- Updated dependencies [[`4d63d9e95`](https://github.com/vercel/vercel/commit/4d63d9e954549d811063d259250d1865b7de2ba1)]:
  - @vercel/build-utils@7.4.0

## 13.0.10

### Patch Changes

- Updated dependencies [[`dfe47f6e6`](https://github.com/vercel/vercel/commit/dfe47f6e6c1d395ae24d802f4b7c98e39b9f90f4)]:
  - @vercel/build-utils@7.3.0

## 13.0.9

### Patch Changes

- Updated dependencies [[`88da7463c`](https://github.com/vercel/vercel/commit/88da7463ce12df91d49fbde85cb617030d55f558)]:
  - @vercel/build-utils@7.2.5

## 13.0.8

### Patch Changes

- Updated dependencies [[`65dec5b7e`](https://github.com/vercel/vercel/commit/65dec5b7e752f4da8fe0ffdb25215170453f6f8b)]:
  - @vercel/build-utils@7.2.4

## 13.0.7

### Patch Changes

- Updated dependencies [[`0861dc8fb`](https://github.com/vercel/vercel/commit/0861dc8fbcea1037626b00664a4b6c22f1b0a7ed)]:
  - @vercel/build-utils@7.2.3

## 13.0.6

### Patch Changes

- Updated dependencies [[`9e9fac019`](https://github.com/vercel/vercel/commit/9e9fac0191cb1428ac9e5479c3d5c8afd7b7d357)]:
  - @vercel/routing-utils@3.1.0

## 13.0.5

### Patch Changes

- Updated dependencies [[`2f5b0aeeb`](https://github.com/vercel/vercel/commit/2f5b0aeeb183ed3ea8cbc68cb3bc3c949c486ada)]:
  - @vercel/build-utils@7.2.2

## 13.0.4

### Patch Changes

- Updated dependencies [[`decdf27fb`](https://github.com/vercel/vercel/commit/decdf27fb5ca914fe50a9320c4fd50ef79d2fbb3)]:
  - @vercel/build-utils@7.2.1

## 13.0.3

### Patch Changes

- Updated dependencies [[`50e04dd85`](https://github.com/vercel/vercel/commit/50e04dd8584664c842a86c15d92d654f4ea8dcbb), [`45b73c7e8`](https://github.com/vercel/vercel/commit/45b73c7e86458564dc0bab007f6f6365c4c4ab5d), [`d8bc570f6`](https://github.com/vercel/vercel/commit/d8bc570f604950d97156d4f33c8accecf3b3b28f)]:
  - @vercel/build-utils@7.2.0

## 13.0.2

### Patch Changes

- Updated dependencies [[`5609a1187`](https://github.com/vercel/vercel/commit/5609a1187be9d6cf8d5f16825690c5ea72f17dc5), [`1b4de4a98`](https://github.com/vercel/vercel/commit/1b4de4a986f7a612aac834ebae3ec7bb9e9b8cf8)]:
  - @vercel/build-utils@7.1.1

## 13.0.1

### Patch Changes

- Updated dependencies [[`9e3827c78`](https://github.com/vercel/vercel/commit/9e3827c785e1bc45f2bed421132167381481770f)]:
  - @vercel/build-utils@7.1.0

## 13.0.0

### Major Changes

- BREAKING CHANGE: Drop Node.js 14, bump minimum to Node.js 16 ([#10369](https://github.com/vercel/vercel/pull/10369))

### Patch Changes

- Updated dependencies [[`37f5c6270`](https://github.com/vercel/vercel/commit/37f5c6270058336072ca733673ea72dd6c56bd6a)]:
  - @vercel/build-utils@7.0.0
  - @vercel/routing-utils@3.0.0

## 12.6.6

### Patch Changes

- Updated dependencies [[`a8ecf40d6`](https://github.com/vercel/vercel/commit/a8ecf40d6f50e2fc8b13b02c8ef50b3dcafad3a6)]:
  - @vercel/build-utils@6.8.3

## 12.6.5

### Patch Changes

- Updated dependencies [[`0750517af`](https://github.com/vercel/vercel/commit/0750517af99aea41410d4f1f772ce427699554e7)]:
  - @vercel/build-utils@6.8.2

## 12.6.4

### Patch Changes

- Updated dependencies [[`7021279b2`](https://github.com/vercel/vercel/commit/7021279b284f314a4d1bdbb4306b4c22291efa08)]:
  - @vercel/build-utils@6.8.1

## 12.6.3

### Patch Changes

- Updated dependencies [[`346892210`](https://github.com/vercel/vercel/commit/3468922108f411482a72acd0331f0f2ee52a6d4c)]:
  - @vercel/build-utils@6.8.0

## 12.6.2

### Patch Changes

- Updated dependencies [[`cd35071f6`](https://github.com/vercel/vercel/commit/cd35071f609d615d47bc04634c123b33768436cb)]:
  - @vercel/build-utils@6.7.5

## 12.6.1

### Patch Changes

- Updated dependencies [[`c7bcea408`](https://github.com/vercel/vercel/commit/c7bcea408131df2d65338e50ce319a6d8e4a8a82)]:
  - @vercel/build-utils@6.7.4

## 12.6.0

### Minor Changes

- New `vc redeploy` command ([#9956](https://github.com/vercel/vercel/pull/9956))

### Patch Changes

- [cli] implement `vc deploy --prod --skip-build` ([#9836](https://github.com/vercel/vercel/pull/9836))

## 12.5.1

### Patch Changes

- Updated dependencies [[`71b9f3a94`](https://github.com/vercel/vercel/commit/71b9f3a94b7922607f8f24bf7b2bd1742e62cc05)]:
  - @vercel/build-utils@6.7.3
