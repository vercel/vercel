# @vercel/react-router

## 1.3.8

### Patch Changes

- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.
- Updated dependencies [9e9c9e6]
  - @vercel/static-config@3.4.5

## 1.3.7

### Patch Changes

- Updated dependencies [5d88f1f]
  - @vercel/static-config@3.4.4

## 1.3.6

### Patch Changes

- Updated dependencies [b9e12f0]
  - @vercel/static-config@3.4.3

## 1.3.5

### Patch Changes

- 2c363fd: Use Oxc as `@vercel/static-config`'s primary parser with a traced ts-morph compatibility fallback.
- Updated dependencies [2c363fd]
  - @vercel/static-config@3.4.2

## 1.3.4

### Patch Changes

- 9a9a6f8: Restrict KV session operations to adapter-generated session keys.

## 1.3.3

### Patch Changes

- 1b62f2c: Set the `__vdpl` Skew Protection cookie for React Router via a routing-layer header rule instead of `Set-Cookie` on the SSR response, so document responses stay cacheable by the CDN.

## 1.3.2

### Patch Changes

- 6d7fbfa: Bump all workspace packages to trigger a full publish from vercel-internal.
- Updated dependencies [6d7fbfa]
  - @vercel/static-config@3.4.1

## 1.3.1

### Patch Changes

- Updated dependencies [eecd10d]
  - @vercel/static-config@3.4.0

## 1.3.0

### Minor Changes

- c56f851: Upgrade to TypeScript 5.9

### Patch Changes

- Updated dependencies [c56f851]
  - @vercel/static-config@3.3.0

## 1.2.6

### Patch Changes

- Updated dependencies [[`8a3558f680d592b4ea47ac7e48c99145d6368941`](https://github.com/vercel/vercel/commit/8a3558f680d592b4ea47ac7e48c99145d6368941)]:
  - @vercel/static-config@3.2.0

## 1.2.5

### Patch Changes

- Add syncpack to enforce @types/node version consistency across the monorepo. ([#14665](https://github.com/vercel/vercel/pull/14665))

  Update @types/node to 20.11.0 and fix type compatibility issues.

## 1.2.4

### Patch Changes

- Use `workspace:*` for workspace dependencies ([#14396](https://github.com/vercel/vercel/pull/14396))

## 1.2.3

### Patch Changes

- Updated dependencies [[`6260486192ca407fc2d91f317ed81533548b8629`](https://github.com/vercel/vercel/commit/6260486192ca407fc2d91f317ed81533548b8629)]:
  - @vercel/static-config@3.1.2

## 1.2.2

### Patch Changes

- Reverting support for `preferredRegion` ([#13566](https://github.com/vercel/vercel/pull/13566))

## 1.2.1

### Patch Changes

- Use cookie method for Vercel Skew Protection ([#13552](https://github.com/vercel/vercel/pull/13552))

## 1.2.0

### Minor Changes

- Add support for Vercel Skew Protection ([#13536](https://github.com/vercel/vercel/pull/13536))

## 1.1.2

### Patch Changes

- Updated dependencies [[`6c8e763ab63c79e12c7d5455fd79cf158f43cc77`](https://github.com/vercel/vercel/commit/6c8e763ab63c79e12c7d5455fd79cf158f43cc77)]:
  - @vercel/static-config@3.1.1

## 1.1.1

### Patch Changes

- Updated dependencies [[`0d86d9c3fa61ae91f0ed4ffe4c0c97655411468f`](https://github.com/vercel/vercel/commit/0d86d9c3fa61ae91f0ed4ffe4c0c97655411468f)]:
  - @vercel/static-config@3.1.0

## 1.1.0

### Minor Changes

- Use underscore for server bundle ID for compatibility with Vite Environments API ([#13101](https://github.com/vercel/vercel/pull/13101))

## 1.0.2

### Patch Changes

- Fix "entry.server" Edge runtime condition ([#12986](https://github.com/vercel/vercel/pull/12986))

## 1.0.1

### Patch Changes

- Ensure proper files are published ([#12984](https://github.com/vercel/vercel/pull/12984))

## 1.0.0

### Major Changes

- Initial release ([#12903](https://github.com/vercel/vercel/pull/12903))
