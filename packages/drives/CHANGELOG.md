# @vercel/drives

## 1.2.6

### Patch Changes

- Updated dependencies [b4a6492]
  - @vercel/oidc@6.0.1

## 1.2.5

### Patch Changes

- 3248e77: Fix `ERR_REQUIRE_ESM` when loading `@vercel/drives` in runtimes with `--no-experimental-require-module` (such as Vercel Functions) by defining workflow serialization symbols via `Symbol.for()` instead of importing ESM-only `@workflow/serde` at runtime.
- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.
- Updated dependencies [9e9c9e6]
  - @vercel/cli-config@0.5.1
  - @vercel/detect-agent@2.0.0
  - @vercel/oidc@6.0.0

## 1.2.4

### Patch Changes

- Updated dependencies [8123965]
  - @vercel/detect-agent@1.2.8

## 1.2.3

### Patch Changes

- Updated dependencies [c17a688]
  - @vercel/oidc@5.1.0

## 1.2.2

### Patch Changes

- 9c761e5: Add internal groundwork for a drive filesystem client. Nothing new is exported yet.
- d1269d2: Add writes to the internal drive filesystem client. Nothing new is exported yet.
- Updated dependencies [60a8a28]
- Updated dependencies [789ee22]
  - @vercel/cli-config@0.5.0
  - @vercel/oidc@5.0.2

## 1.2.1

### Patch Changes

- 1b8acf9: Remove the `drive.fs` API and its file read, export, write, and batch operations.

## 1.2.0

### Minor Changes

- a1edb8c: Add `drive.fs.batch()` to run up to 50 writes, removals, renames and directory creations on a drive's `head` in one request, and flush it with `flush: true`. A `DriveFsError` from a batch has `opIndex`, `appliedOps` and, when the flush went through, `revision`.
- 7fc2596: Add `drive.fs.write()`, `rm()`, `rename()` and `flush()` to change the files of a drive's `head`, with `ifRevision` to make a change only at a known revision. A `revision_conflict` error says in `pending` whether the drive has unflushed writes.
- ac48e49: Add support to create, get, list, and delete long-lived named drive snapshots. You can also fork a named snapshot into a new writable drive.

### Patch Changes

- Updated dependencies [c8d09ae]
  - @vercel/oidc@5.0.1

## 1.1.0

### Minor Changes

- 2f3af1e: Add `drive.fs.export()` to stream a tar archive of a drive, with `since` for only the changes since an earlier export.
- 9699dfb: Add `drive.fs` to stat, list and read the files of a drive snapshot. Errors are `DriveFsError`s with a `code`, `status` and `retryAfter`.

## 1.0.1

### Patch Changes

- Updated dependencies [73e3c99]
  - @vercel/oidc@5.0.0

## 1.0.0

### Major Changes

- 289c033: Add the Drives SDK, extracted from @vercel/sandbox.
