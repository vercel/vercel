# @vercel/cli-exec

## 2.0.0

### Major Changes

- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.

## 1.1.0

### Minor Changes

- c8d09ae: `@vercel/cli-exec` gains a `localBin: false` option that ignores project-local Vercel CLI installations and the `PATH` entries a checkout could supply: entries inside the project, any `node_modules/.bin` directory, and relative entries. OIDC token refresh through the CLI (keyring storage or DPoP) no longer runs a Vercel CLI from the current project and needs one on `PATH` outside it.

## 1.0.1

### Patch Changes

- 6d7fbfa: Bump all workspace packages to trigger a full publish from vercel-internal.

## 1.0.0

### Major Changes

- 3f21605: Improve project-local `vercel` binary lookup fidelity by resolving only through the local `vercel` package, stopping lookup at project boundaries, and skipping directories that have unsafe ownership or access mode. Major bump, because `findVercelCli` has been made async and `clearVercelCliCache` renamed to `clearVercelCliLookupCache`. It is also substantially a complete rewrite.

## 0.1.1

### Patch Changes

- 82edff0: Bump only

## 0.1.0

### Minor Changes

- 4873263: Add a reusable CLI wrapper package for resolving and executing the local Vercel CLI.
