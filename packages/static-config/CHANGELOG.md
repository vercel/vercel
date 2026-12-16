# @vercel/static-config

## 3.4.5

### Patch Changes

- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.

## 3.4.4

### Patch Changes

- 5d88f1f: Include ajv's validation error details in the error thrown when the exported `config` object fails schema validation, so users can see which property is invalid and why instead of a generic "Invalid data" message.

## 3.4.3

### Patch Changes

- b9e12f0: Lazy-load `oxc-parser` so a native binding or `require(esm)` failure falls back to ts-morph instead of crashing config extraction. Load failures are tagged on `vc.builder.static_config` as `static_config.oxc_error:load`.

## 3.4.2

### Patch Changes

- 2c363fd: Use Oxc as `@vercel/static-config`'s primary parser with a traced ts-morph compatibility fallback.

## 3.4.1

### Patch Changes

- 6d7fbfa: Bump all workspace packages to trigger a full publish from vercel-internal.

## 3.4.0

### Minor Changes

- eecd10d: Allow opting into the Web API handler interface (`Request` → `Response`) from the static `config` export of a Node.js Serverless Function by setting `useWebApi: true`.

## 3.3.0

### Minor Changes

- c56f851: Upgrade to TypeScript 5.9

## 3.2.0

### Minor Changes

- Support `maxDuration: 'max'` to allow the backend to resolve the maximum duration based on account plan type ([#15217](https://github.com/vercel/vercel/pull/15217))

## 3.1.2

### Patch Changes

- fix validation of vercel.json for request cancellation ([#13831](https://github.com/vercel/vercel/pull/13831))

## 3.1.1

### Patch Changes

- support `config.regions` and `config.preferredRegion` in functions ([#13386](https://github.com/vercel/vercel/pull/13386))

## 3.1.0

### Minor Changes

- Allow configuring functions `architecture` via the `vercel.json` configuration ([#13344](https://github.com/vercel/vercel/pull/13344))

## 3.0.0

### Major Changes

- BREAKING CHANGE: Drop Node.js 14, bump minimum to Node.js 16 ([#10369](https://github.com/vercel/vercel/pull/10369))
