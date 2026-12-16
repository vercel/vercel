# @vercel/python-analysis

## 0.16.1

### Patch Changes

- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.

## 0.16.0

### Minor Changes

- ec96236: Parse Python 3.15 lazy imports (PEP 810) by updating the ruff parser to 0.15.6. Previously, one `lazy import` or `lazy from ... import` statement made the whole file fail to parse: `findAppOrHandler` and `getStringConstant` returned `null`, `containsTopLevelCallable` returned `false`, and `extractImports` returned no imports, which cut the import closure off at that file. `collectImportClosure` follows lazy imports like regular imports.

## 0.15.4

### Patch Changes

- fcc7f83: Bump `zod` to 4.6.7 (GHSA-mrhx-c7xc-m3w5), and drop the unused `zod` dependency from `@vercel/express` and `@vercel/hono`. Invalid config error messages from `@vercel/python-analysis` now use zod 4 wording.

## 0.15.3

### Patch Changes

- e9795f5: With `VERCEL_PYPI_LOCKFILE_SCANNER=1`, check Python dependencies against the PyPI rules of the malware manifest before they are installed: a committed `uv.lock` or `pylock.toml` before any install step, the `uv.lock` translated from other manifests before `uv sync`, and, best effort, the exact pins in `requirements.txt` before a custom install command. Like the npm lockfile scanner, packages from any index or archive URL are matched by name and version, so pull-through mirrors of PyPI are covered, while VCS, local, and project sources are skipped. A blocked package fails the build only when `VERCEL_ENABLE_BLOCKED_PACKAGE_ENFORCEMENT=1`, and each check is recorded as a span. Malformed package coordinates are reported as parse failures without failing the build. The manifest is read from `VERCEL_MALWARE_MANIFEST_PATH` when it is set, and otherwise from the `/vercel/malware-manifest-*/manifest.json` file build-container writes. `@vercel/python-analysis` now exports `parseRequirementsFile`.

## 0.15.2

### Patch Changes

- 7fea9e0: Pin the Rust toolchain to 1.96.1 and make the `build:wasm` Turbo task cacheable. Its hash covers the Rust sources, the wasm build script, the output-affecting Rust env vars, and the build host's OS and CPU.

## 0.15.1

### Patch Changes

- bdb4ecb: Bundle `@renovatebot/pep440` instead of installing it, so installing the Vercel CLI no longer prints an `EBADENGINE` warning on Node versions outside that package's `engines` range, such as Node 25.

## 0.15.0

### Minor Changes

- 3d616ad: Normalize dependency group names when loading manifest.

## 0.14.0

### Minor Changes

- ac3120d: Exclude fastapi static files from build output and add tool.vercel.fastapi.static.exclude setting to pyproject.toml.

## 0.13.2

### Patch Changes

- 2da7809: Remove redundant and ineffective package tests.

## 0.13.1

### Patch Changes

- 6d7fbfa: Bump all workspace packages to trigger a full publish from vercel-internal.

## 0.13.0

### Minor Changes

- 08a2618: Rank precompiled bytecode by cold-start value instead of size. On every bytecode fill path (standard, runtime-install knapsack, bytecode-first, large functions), when `.pyc` files overflow the zip's fill capacity, selection is now per file: bytecode for modules the app actually imports at startup first (from a new static AST import closure in `@vercel/python-analysis` — no user code runs at build time), ranked by measured compile cost per byte, then everything else by the same ranking. Compile timings are now measured per file during `compileall`. Falls back to density-only, then per-file size ordering, so no build is worse than the old per-package size knapsack. When all bytecode fits, everything ships with no analysis. The import closure is bounded by a 30s timeout, and setting `VERCEL_PYTHON_DISABLE_BYTECODE_ANALYSIS=1` disables the closure and timing-based ranking entirely, reverting selection to per-file size ordering.

## 0.12.0

### Minor Changes

- 6aa29e5: Add [tool.vercel.fastapi.static] cdn opt-out flag.

## 0.11.1

### Patch Changes

- 8e999cb: Render a valid pyproject.toml for empty requirements.txt files.

## 0.11.0

### Minor Changes

- Simplify python runtime by always passing in app variable ([#15635](https://github.com/vercel/vercel/pull/15635))

### Patch Changes

- Fix env marker-excluded deps erroneously flagged as lacking wheels ([#15668](https://github.com/vercel/vercel/pull/15668))

## 0.10.1

### Patch Changes

- Add `diagnostics` callback to produce package-manifest.json ([#15373](https://github.com/vercel/vercel/pull/15373))

## 0.10.0

### Minor Changes

- Add requirements.txt parsing via `uv-requirements-txt` ([#15498](https://github.com/vercel/vercel/pull/15498))

### Patch Changes

- Stub unicode/IDNA crates to reduce WASM binary size ([#15499](https://github.com/vercel/vercel/pull/15499))

- Force-bundle packages without compatible wheels instead of failing ([#15587](https://github.com/vercel/vercel/pull/15587))

- replace `pip-requirements-js` with WASM-based uv parser ([#15513](https://github.com/vercel/vercel/pull/15513))

## 0.9.1

### Patch Changes

- Update `pip-requirements-js` to include fixes for grouped `requirements.txt` environment markers and add regression coverage for Poetry-style marker expressions. ([#15422](https://github.com/vercel/vercel/pull/15422))

## 0.9.0

### Minor Changes

- [python] add support for module-based entrypoints for cron jobs ([#15393](https://github.com/vercel/vercel/pull/15393))

- For the django frontend, dynamically load settings.py instead of parsing it ([#15367](https://github.com/vercel/vercel/pull/15367))

## 0.8.2

### Patch Changes

- Consolidate Python version resolution into `python-analysis` ([#15368](https://github.com/vercel/vercel/pull/15368))

## 0.8.1

### Patch Changes

- Add `prisma-client-py` support and the quirks system ([#15289](https://github.com/vercel/vercel/pull/15289))

## 0.8.0

### Minor Changes

- Find entrypoints for django projects. ([#15167](https://github.com/vercel/vercel/pull/15167))

## 0.7.0

### Minor Changes

- Add django experimental framework. ([#15196](https://github.com/vercel/vercel/pull/15196))

## 0.6.0

### Minor Changes

- Optimize cold starts for lambdas >250MB ([#15080](https://github.com/vercel/vercel/pull/15080))

  1. Remove `uv pip install` and replace it with `uv sync --inexact --frozen`
  2. Pack the lambda zip with dependencies up to 245MB then only install the remaining ones at runtime

## 0.5.0

### Minor Changes

- Use dist-info RECORD to properly manage installed Python dependencies ([#15083](https://github.com/vercel/vercel/pull/15083))

## 0.4.1

### Patch Changes

- log contents of malformed manifests ([#15019](https://github.com/vercel/vercel/pull/15019))

## 0.4.0

### Minor Changes

- Use python-analysis for manifest detection and conversion ([#14956](https://github.com/vercel/vercel/pull/14956))

## 0.3.2

### Patch Changes

- Revert "[python] Use python-analysis for manifest detection and conversion (#14891)" ([#14928](https://github.com/vercel/vercel/pull/14928))

## 0.3.1

### Patch Changes

- fix ESM/CJS cross-compatibility ([#14869](https://github.com/vercel/vercel/pull/14869))

## 0.3.0

### Minor Changes

- initial implementation of Python semantic analysis in Rust ([#14690](https://github.com/vercel/vercel/pull/14690))

## 0.2.0

### Minor Changes

- use vitest instead of jest for testing ([#14681](https://github.com/vercel/vercel/pull/14681))

## 0.1.1

### Patch Changes

- Fix release ([#14591](https://github.com/vercel/vercel/pull/14591))
