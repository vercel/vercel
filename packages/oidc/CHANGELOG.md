# @vercel/oidc

## 6.0.1

### Patch Changes

- b4a6492: Reject project IDs from `.vercel/project.json` or `refreshToken({ project })` that are not a single safe name, such as `prj_abc` or `my-app`, before reading or writing the OIDC token cache, so a project ID cannot point the cache at a file outside its directory.

## 6.0.0

### Major Changes

- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.

### Patch Changes

- Updated dependencies [9e9c9e6]
  - @vercel/cli-config@0.5.1
  - @vercel/cli-exec@2.0.0

## 5.1.0

### Minor Changes

- c17a688: Add `createVercelAppTokenProvider`, which gets a short-lived Vercel App token with the OIDC token of a workload that runs outside Vercel or with the client secret of the Vercel App, `createVercelAppAuthHeaders`, which builds the auth headers of a Vercel API request with that token, and `oidcTokenFromFile`, which reads that OIDC token from a file.

## 5.0.2

### Patch Changes

- 789ee22: Export `exchangeVercelOidcToken` from the browser entry, keep the stored refresh token when a token refresh response has none, and stop publishing compiled test files.
- Updated dependencies [60a8a28]
  - @vercel/cli-config@0.5.0

## 5.0.1

### Patch Changes

- c8d09ae: `@vercel/cli-exec` gains a `localBin: false` option that ignores project-local Vercel CLI installations and the `PATH` entries a checkout could supply: entries inside the project, any `node_modules/.bin` directory, and relative entries. OIDC token refresh through the CLI (keyring storage or DPoP) no longer runs a Vercel CLI from the current project and needs one on `PATH` outside it.
- Updated dependencies [c8d09ae]
  - @vercel/cli-exec@1.1.0

## 5.0.0

### Major Changes

- 73e3c99: Move `verifyVercelOidcToken` from `@vercel/oidc` to the new `@vercel/oidc-verify` package, so `@vercel/oidc` no longer depends on `jose`. Import `verifyVercelOidcToken` from `@vercel/oidc-verify` instead.

## 4.0.9

### Patch Changes

- Updated dependencies [53e288c]
- Updated dependencies [e0f6b91]
  - @vercel/cli-config@0.4.0

## 4.0.8

### Patch Changes

- Updated dependencies [2998e1c]
  - @vercel/cli-config@0.3.8

## 4.0.7

### Patch Changes

- Updated dependencies [1942e01]
  - @vercel/cli-config@0.3.7

## 4.0.6

### Patch Changes

- Updated dependencies [a07e547]
  - @vercel/cli-config@0.3.6

## 4.0.5

### Patch Changes

- dc2c86d: With a DPoP login (`__VERCEL_FF_DPOP=1`), refresh the OIDC token with `vercel project token`, which signs the request, instead of sending the CLI's token as `Bearer`.
- dc2c86d: Refuse to refresh the OIDC token through `vercel project token` when the project or team ID from `.vercel/project.json` is not a valid ID or name, so a value such as `--api=...` can't be read by the CLI as an option.
- Updated dependencies [dc2c86d]
- Updated dependencies [dc2c86d]
- Updated dependencies [dc2c86d]
- Updated dependencies [dc2c86d]
  - @vercel/cli-config@0.3.5

## 4.0.4

### Patch Changes

- Updated dependencies [bcdc735]
  - @vercel/cli-config@0.3.4

## 4.0.3

### Patch Changes

- Updated dependencies [b0e01f5]
  - @vercel/cli-config@0.3.3

## 4.0.2

### Patch Changes

- Updated dependencies [637c7b9]
  - @vercel/cli-config@0.3.2

## 4.0.1

### Patch Changes

- d032cfb: Add experimental Connect event delivery authentication scoped to project, environment, registered path, preview branch and delivery purpose, with envelope schema validation. Distinguish OIDC identity failures from temporary signing-key outages.

  Preserve optional MCP event metadata and opaque cursors within the total delivery body limit.

## 4.0.0

### Major Changes

- ec76b68: Read the Vercel OIDC token from the file specified by `VERCEL_OIDC_TOKEN_FILE` on each call.

## 3.8.10

### Patch Changes

- Updated dependencies [85cfdc3]
  - @vercel/cli-config@0.3.1

## 3.8.9

### Patch Changes

- Updated dependencies [c610f14]
  - @vercel/cli-config@0.3.0

## 3.8.8

### Patch Changes

- Updated dependencies [c4c4f3f]
  - @vercel/cli-config@0.2.7

## 3.8.7

### Patch Changes

- Updated dependencies [55e8d1e]
  - @vercel/cli-config@0.2.6

## 3.8.6

### Patch Changes

- Updated dependencies [38a4acd]
  - @vercel/cli-config@0.2.5

## 3.8.5

### Patch Changes

- Updated dependencies [7a3a2ef]
  - @vercel/cli-config@0.2.4

## 3.8.4

### Patch Changes

- 2da7809: Remove redundant and ineffective package tests.

## 3.8.3

### Patch Changes

- Updated dependencies [92dfd87]
  - @vercel/cli-config@0.2.3

## 3.8.2

### Patch Changes

- 6d7fbfa: Bump all workspace packages to trigger a full publish from vercel-internal.
- Updated dependencies [6d7fbfa]
  - @vercel/cli-config@0.2.2
  - @vercel/cli-exec@1.0.1

## 3.8.1

### Patch Changes

- Updated dependencies [6e29745]
  - @vercel/cli-config@0.2.1

## 3.8.0

### Minor Changes

- d29a8f9: Cache exchanged OIDC tokens in memory, keyed by a hash of the source token, audience, and jti, so repeated exchanges reuse the result instead of calling the token-exchange endpoint every time. Cached tokens are evicted when the API-provided expiry passes, and the cache is bounded with least-recently-used eviction to avoid unbounded growth. Add a `skipCache` option (surfaced as `skipTokenCache` on `awsCredentialsProvider`) to bypass the cache. `jti` and the cache-skip flags are now only accepted alongside an `audience`, since they only take effect during a token exchange.

## 3.7.1

### Patch Changes

- fb93ff6: Deprecate `getVercelOidcTokenSync` in favor of `getVercelOidcToken`

## 3.7.0

### Minor Changes

- 415fde0: Add optional `audience` and `jti` parameters to exchange Vercel OIDC tokens for use with AWS STS and other providers.

## 3.6.2

### Patch Changes

- Updated dependencies [3f21605]
  - @vercel/cli-exec@1.0.0

## 3.6.1

### Patch Changes

- 01cf6c2: Add `verifyVercelOidcToken` for verifying Vercel OIDC tokens against Vercel's remote JWKS.

## 3.6.0

### Minor Changes

- fddeb55: Add configurable credentials storage handling across the CLI auth stack. Storage of credentials can be configured by the new `credStorage` key in global `config.json` or the new `VERCEL_TOKEN_STORAGE` environment variable. The environment variable takes precedence over the configuration key. Accepted values are `file` (store credentials in `auth.json`), `keyring` (store credentials in system keyring, e.g macOS Keychain or Secrets Service on Linux), and `auto` (try storing in keyring if available, fall back to `file` if keyring is not available).

  `@vercel/oidc` supports keyring-stored authentication credentials by delegating the OIDC minting to the CLI executable via `@vercel/cli-exec`.

### Patch Changes

- Updated dependencies [fddeb55]
  - @vercel/cli-config@0.2.0

## 3.5.0

### Minor Changes

- 5a700dc: Add conditional edge-light export to support Edge Runtime

## 3.4.1

### Patch Changes

- ae20217: Upgrade to TypeScript 5.9

## 3.4.0

### Minor Changes

- c56f851: Upgrade to TypeScript 5.9

## 3.3.1

### Patch Changes

- bf07448: Revert "auth: Make it possible to store CLI credentials in OS keychain (#16083)"

## 3.3.0

### Minor Changes

- 24686d0: Add configurable auth token storage with keyring-backed persistence and file fallback support.

### Patch Changes

- 56c9f89: add missing prettier dev dependency
- Updated dependencies [24686d0]
- Updated dependencies [d36ee35]
- Updated dependencies [56c9f89]
  - @vercel/cli-auth@0.1.0

## 3.2.1

### Patch Changes

- Pin `typedoc-plugin-markdown` to `3.15.2` and `typedoc-plugin-mdn-links` to `3.0.3` to match the version used by `@vercel/edge`. The previous `4.1.2` version requires `typedoc@0.26.x` as a peer dependency but was paired with `typedoc@0.24.6`, which caused CI failures whenever pnpm hoisted the 4.x plugin (the plugin calls `app.internationalization.addTranslations`, which does not exist in typedoc 0.24). The choice of which plugin version got hoisted was non-deterministic, which is why the failure appeared as flaky `Build @vercel/<pkg>` steps in CI. ([#16072](https://github.com/vercel/vercel/pull/16072))

## 3.2.0

### Minor Changes

- - Add optional `team` and `project` parameters to `getVercelOidcToken()` to allow explicit control over token refresh behavior instead of always reading from `.vercel/project.json` ([#14864](https://github.com/vercel/vercel/pull/14864))
  - Add `expirationBufferMs` option to both `getVercelOidcToken()` and `getVercelToken()` to proactively refresh tokens before they expire (useful for avoiding auth errors mid-request)
  - Export `getVercelToken()` function with `GetVercelTokenOptions` interface to allow refreshing CLI tokens with configurable expiration buffer

## 3.1.0

### Minor Changes

- Allow vercel/oidc to refresh the vercel CLI auth token when running locally ([#14543](https://github.com/vercel/vercel/pull/14543))

### Patch Changes

- improve error messages for package consumers ([#14449](https://github.com/vercel/vercel/pull/14449))

## 3.0.5

### Patch Changes

- Fix OIDC token expiry check ([#14306](https://github.com/vercel/vercel/pull/14306))

## 3.0.4

### Patch Changes

- Fix directory permissions so that files can be created under the OIDC data directory in linux ([#14214](https://github.com/vercel/vercel/pull/14214))

## 3.0.3

### Patch Changes

- fix(oidc): add `"workflow"` as export condition ([#14103](https://github.com/vercel/vercel/pull/14103))

## 3.0.2

### Patch Changes

- fix(oidc): add `"react-native"` as export condition ([#14066](https://github.com/vercel/vercel/pull/14066))

## 3.0.1

### Patch Changes

- feat(oidc): export `getContext()` method ([#14027](https://github.com/vercel/vercel/pull/14027))

- feat(oidc): add conditional export for browsers ([#14027](https://github.com/vercel/vercel/pull/14027))

  Introduces a browser export with mock methods that don't require access to a file system or environment variables. This makes `@vercel/oidc` usable for universal libraries that are run in both frontend and backend.

- fix(oidc): remove `ms` dependency ([#14027](https://github.com/vercel/vercel/pull/14027))

## 3.0.0

### Major Changes

- Drop Node.js 18, bump minimum to Node.js 20 ([#13856](https://github.com/vercel/vercel/pull/13856))

## 2.0.2

### Patch Changes

- fix "Cannot find module" error caused by dynamically importing files without their extensions ([#13815](https://github.com/vercel/vercel/pull/13815))

## 2.0.1

### Patch Changes

- Fix package versions for oidc-aws-credentials-provider, vercel/functions, and publish the next version of vercel/oidc ([#13765](https://github.com/vercel/vercel/pull/13765))

## 2.1.0

### Minor Changes

- Add refresh token ability to @vercel/oidc ([#13608](https://github.com/vercel/vercel/pull/13608))

## 2.0.0

### Major Changes

- extract oidc and aws oidc credential helpers from @vercel/functions into @vercel/oidc and @vercel/oidc-aws-credentials-provider. @vercel/functions re-exports the new functions as deprecated to maintain backwards compatibility. ([#13548](https://github.com/vercel/vercel/pull/13548))

## 1.0.0

### Major Changes

- Initial release ([#13548](https://github.com/vercel/vercel/pull/13548))
