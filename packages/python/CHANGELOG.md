# @vercel/python

## 42.0.0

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

## 41.0.0

### Minor Changes

- c0404b1: Install `httptools` and `uvloop` into apps that use Starlette (including through FastAPI) and don't already have them, so uvicorn uses its faster event loop and HTTP parser. Set `VERCEL_PYTHON_DISABLE_ASGI_ACCELERATORS=1` to opt out.

### Patch Changes

- Updated dependencies [a5dd3aa]
- Updated dependencies [dcc9399]
  - @vercel/build-utils@15.13.0

## 40.0.1

### Patch Changes

- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.
- Updated dependencies [9e9c9e6]
  - @vercel/build-utils@15.12.1
  - @vercel/python-analysis@0.16.1

## 40.0.0

### Minor Changes

- 3aedcde: Support for Python 3.15.

  Python 3.15 is selected only when no older installed version satisfies the project, so existing projects such as those with `requires-python = ">=3.14"` keep their current version. To use it, set `3.15` in `.python-version` or require it in `requires-python`.

  The builder continues to force automatic Python downloads so exact patch pins keep working, even when downloads are disabled in the build image. It now warns if its `uv sync` switches to a different Python version.

  In a future release, Vercel will use preinstalled Python by default. Use a major.minor version in `.python-version` and a `requires-python` range that accepts the installed patch.

### Patch Changes

- Updated dependencies [247d749]
- Updated dependencies [ffcf491]
  - @vercel/build-utils@15.12.0

## 39.0.0

### Patch Changes

- Updated dependencies [683841a]
  - @vercel/build-utils@15.11.0

## 38.0.1

### Patch Changes

- e48bd12: Builder debug output for Django projects now logs only the settings module and Django version instead of the full settings.

## 38.0.0

### Patch Changes

- 71d541b: Stop writing the same session key for every FastHTML deployment when `SESSKEY` is not set. A `.sesskey` in the project is kept, and otherwise each deployment gets a random key.
- 878a06e: When a build uses the default Python version, warn that the default will change in the future and explain how to pin a version.
- Updated dependencies [be58945]
- Updated dependencies [bfbd4ee]
- Updated dependencies [b0e7468]
  - @vercel/build-utils@15.10.0

## 37.0.0

### Patch Changes

- d4d8d04: Mark where installing dependencies and building start in the build log when the build container sets `VERCEL_BUILD_STEP_MARKERS=1`, so it can split the log into steps.
- Updated dependencies [d4d8d04]
  - @vercel/build-utils@15.9.0

## 36.0.0

### Patch Changes

- c395a25: Local builds now extract the bundled uv binary from its checksum-verified release archive on every build instead of reusing a cached executable.
- Updated dependencies [a2c81d5]
- Updated dependencies [fe950dd]
  - @vercel/build-utils@15.8.0

## 35.0.1

### Patch Changes

- 4063add: Exclude `.vercel` directories nested under a Python function's root, such as another service's uv cache, from the function's files.
- 02598c4: Fix vercel dev not running matcher for python proxy.

## 35.0.0

### Patch Changes

- Updated dependencies [4f832e2]
- Updated dependencies [04322ca]
- Updated dependencies [ec96236]
  - @vercel/build-utils@15.7.0
  - @vercel/python-analysis@0.16.0

## 34.0.0

### Minor Changes

- aa77105: Enable bytecode precompilation by default. Set `VERCEL_PYTHON_COMPILEALL` to `0` or `false` to disable it.

### Patch Changes

- 9db4e89: When a Python schedule module raises on import, the build error now names the exception, such as `importing module "schedules" raised ValueError: Unknown timezone "Mars/Olympus"`, and the full traceback is printed to the build log. The error no longer includes the introspection command and its script.
- Updated dependencies [fcc7f83]
- Updated dependencies [5bb1bbf]
- Updated dependencies [f64d637]
  - @vercel/python-analysis@0.15.4
  - @vercel/build-utils@15.6.0

## 33.0.0

### Patch Changes

- 88289f2: Name schedule functions after their settings with `getScheduleFunction` from `@vercel/build-utils`, which other builders can share. Python schedule functions keep their names.
- Updated dependencies [200bff2]
- Updated dependencies [a35a659]
- Updated dependencies [88289f2]
  - @vercel/build-utils@15.5.0

## 32.1.0

### Minor Changes

- 5c8da47: Support serving ASGI applications on Trio, enabled with `async_library = "trio"` under `[tool.vercel]` in pyproject.toml.

## 32.0.2

### Patch Changes

- Updated dependencies [f32d550]
  - @vercel/build-utils@15.4.2

## 32.0.1

### Patch Changes

- 160d952: Run Python schedules in-process from the `@schedule` handlers a module declares. A schedule whose `entrypoint` is a Python module path, such as `"jobs": { "root": "jobs", "entrypoint": "tasks" }`, builds as a service named after the schedule, in its `root` like a command schedule. The build imports the module and creates a schedule for each `@schedule`, named `<service>.<schedule name>`, with its cron, timezone, and jitter. A schedule can set the `max_duration` and `regions` of its function. Schedules with the same settings share a function, which runs the handler of the schedule that each firing names: `schedules` for schedules that set none, and a name from the settings for each other combination, such as `schedules-fra1-15m`. A module entrypoint rejects `schedule`, `timezone`, and `jitter`. Python schedules are experimental: the build requires the environment variable `VERCEL_EXPERIMENTAL_PYTHON_SCHEDULES=1`.

  `@vercel/build-utils` builders can return `schedules` from `build`.

- 9d50eb8: Check `@schedule` names with the schedule name check that `@vercel/backends` also uses.
- Updated dependencies [5101269]
- Updated dependencies [9d50eb8]
- Updated dependencies [160d952]
  - @vercel/build-utils@15.4.1

## 32.0.0

### Patch Changes

- b026b97: The PyPI lockfile scanner now fails builds for blocked packages when `VERCEL_ENABLE_PYPI_BLOCKED_PACKAGE_ENFORCEMENT=1`, the flag the other PyPI checks use, instead of `VERCEL_ENABLE_BLOCKED_PACKAGE_ENFORCEMENT`.
- 49b35c5: Bundle all Python dependencies and install none at cold start when `VERCEL_PYTHON_ON_HIVE=1`, the same as `VERCEL_PYTHON_DISABLE_RUNTIME_INSTALL=1`. Only the exact value `1` turns this on, matching how the platform routes Python functions to Hive. `VERCEL_SUPPORT_LARGE_FUNCTIONS` is unchanged: it still installs dependencies at cold start when the bundle fits the ephemeral-storage limit, and bundles everything for Hive when it cannot fit Lambda.
- 78381bc: Restore public PyPI URLs in runtime-install lockfiles generated through the build proxy.
- 2ecb4f4: Install a uv workspace member's own dependencies when building it as a service, both at build time and when its dependencies are installed at cold start, whether the workspace lockfile is committed or generated during the build, and whichever service locks the workspace first. Previously a service in a workspace whose root is a project of its own could be deployed without its dependencies, and a service in a virtual workspace root could be deployed with every member's dependencies. A service that imports a package only another workspace member depends on must now declare that dependency itself.
- d92b1fb: Remove schedule entrypoints that run a `.py` or JavaScript file as a script per firing. A schedule with an `entrypoint` now requires `run`, and runs as a command schedule. `vercel dev` warns about command schedules and runs the rest of the project, instead of failing.

  `@vercel/build-utils` no longer exports `getScheduleFunctionPath`, `ScheduleFunctionBuildConfig`, or `ScheduleFunctionEntrypoint`.

- Updated dependencies [4a4ac86]
- Updated dependencies [d92b1fb]
- Updated dependencies [598ca10]
  - @vercel/build-utils@15.4.0

## 31.0.2

### Patch Changes

- cee4c9b: Request the plan's maximum function duration for Python workflows, allowing extended durations when enabled.

## 31.0.1

### Patch Changes

- 13abf39: Only accept `http` or `https` as the suspense cache protocol; any other value falls back to `https`.

## 31.0.0

### Patch Changes

- Updated dependencies [a995013]
- Updated dependencies [e29c83e]
- Updated dependencies [e9320e2]
- Updated dependencies [ffeca14]
- Updated dependencies [a7f771b]
  - @vercel/build-utils@15.3.0

## 30.1.0

### Minor Changes

- e9795f5: With `VERCEL_PYPI_LOCKFILE_SCANNER=1`, check Python dependencies against the PyPI rules of the malware manifest before they are installed: a committed `uv.lock` or `pylock.toml` before any install step, the `uv.lock` translated from other manifests before `uv sync`, and, best effort, the exact pins in `requirements.txt` before a custom install command. Like the npm lockfile scanner, packages from any index or archive URL are matched by name and version, so pull-through mirrors of PyPI are covered, while VCS, local, and project sources are skipped. A blocked package fails the build only when `VERCEL_ENABLE_BLOCKED_PACKAGE_ENFORCEMENT=1`, and each check is recorded as a span. Malformed package coordinates are reported as parse failures without failing the build. The manifest is read from `VERCEL_MALWARE_MANIFEST_PATH` when it is set, and otherwise from the `/vercel/malware-manifest-*/manifest.json` file build-container writes. `@vercel/python-analysis` now exports `parseRequirementsFile`.

### Patch Changes

- Updated dependencies [e9795f5]
  - @vercel/python-analysis@0.15.3

## 30.0.1

### Patch Changes

- Updated dependencies [8e49a01]
  - @vercel/build-utils@15.2.1

## 30.0.0

### Patch Changes

- Updated dependencies [cd2647b]
  - @vercel/build-utils@15.2.0

## 29.0.1

### Patch Changes

- Updated dependencies [11a7991]
  - @vercel/build-utils@15.1.1

## 29.0.0

### Patch Changes

- Updated dependencies [5f55ccc]
- Updated dependencies [d0629bd]
  - @vercel/build-utils@15.1.0

## 28.0.2

### Patch Changes

- 2f0edaf: Report the runtime preset for services without a framework.
- Updated dependencies [2f0edaf]
  - @vercel/build-utils@15.0.2

## 28.0.1

### Patch Changes

- a4c0116: Update uv and uv_build to 0.13.5, including rejection of certificate chains containing compromised eMudhra intermediate keys.
- Updated dependencies [1a379a3]
  - @vercel/build-utils@15.0.1

## 28.0.0

### Patch Changes

- Updated dependencies [9b1b587]
- Updated dependencies [fec2df1]
- Updated dependencies [d123652]
  - @vercel/build-utils@15.0.0

## 27.0.0

### Minor Changes

- 01fb583: Fix concurrent requests starting duplicate python dev servers.

### Patch Changes

- Updated dependencies [7fea9e0]
- Updated dependencies [9abaa6d]
- Updated dependencies [179d4ab]
- Updated dependencies [d39dd61]
- Updated dependencies [5aa1b58]
  - @vercel/python-analysis@0.15.2
  - @vercel/build-utils@14.23.0

## 26.0.1

### Patch Changes

- Updated dependencies [bdb4ecb]
  - @vercel/python-analysis@0.15.1

## 26.0.0

### Patch Changes

- c12c8e1: Python builds and `vercel dev` no longer fail when `UV_REQUIRE_HASHES=true` is set, or when `require-hashes` is enabled in uv config. The packages Vercel installs on top of your dependencies, such as `vercel-runtime`, have no hashes in their pins, so their install now ignores that setting. Installing your own dependencies is unchanged.
- Updated dependencies [a19979c]
- Updated dependencies [a2e9f5d]
  - @vercel/build-utils@14.22.0

## 25.1.3

### Patch Changes

- Updated dependencies [bb42e81]
  - @vercel/build-utils@14.21.3

## 25.1.2

### Patch Changes

- b365ba2: Leave the `pip` that the build seeds into its virtualenv out of the function bundle unless the project's `uv.lock` includes it. This saves about 5 MB per function, which leaves more room for precompiled bytecode in functions near the size limit.

## 25.1.1

### Patch Changes

- Updated dependencies [cd68435]
  - @vercel/build-utils@14.21.2

## 25.1.0

### Minor Changes

- 3d616ad: Normalize dependency group names when loading manifest.
- 9716b20: Support python proxies in vc dev.

### Patch Changes

- Updated dependencies [3d616ad]
- Updated dependencies [1336097]
  - @vercel/python-analysis@0.15.0
  - @vercel/build-utils@14.21.1

## 25.0.0

### Patch Changes

- Updated dependencies [24a7e04]
- Updated dependencies [7e396f7]
  - @vercel/build-utils@14.21.0

## 24.0.1

### Patch Changes

- Updated dependencies [42cc083]
  - @vercel/build-utils@14.20.1

## 24.0.0

### Patch Changes

- Updated dependencies [e041037]
  - @vercel/build-utils@14.20.0

## 23.0.0

### Patch Changes

- Updated dependencies [e58b37a]
  - @vercel/build-utils@14.19.0

## 22.0.0

### Minor Changes

- 8bece00: Update fastapi static file handling for 0.140.
- 3eeaad5: Move static file copying to build utils.
- 59cbb00: Update static file fixtures to latest fastapi.

### Patch Changes

- Updated dependencies [94f6cea]
- Updated dependencies [3eeaad5]
- Updated dependencies [8ac5320]
  - @vercel/build-utils@14.18.0

## 21.0.0

### Patch Changes

- Updated dependencies [28a7ab7]
- Updated dependencies [28a7ab7]
  - @vercel/build-utils@14.17.0

## 20.0.0

### Patch Changes

- Updated dependencies [20c5940]
  - @vercel/build-utils@14.16.0

## 19.0.0

### Patch Changes

- 6434298: `vercel dev` serves Python schedule functions from the project's virtual environment, through the same dev server as Python apps, instead of running them as local Lambdas with the `python3` on `PATH`.
- Updated dependencies [a7ef28c]
  - @vercel/build-utils@14.15.0

## 18.0.0

### Patch Changes

- Updated dependencies [deb48cd]
  - @vercel/build-utils@14.14.0

## 17.0.2

### Patch Changes

- Updated dependencies [ff3d2f7]
  - @vercel/build-utils@14.13.2

## 17.0.1

### Patch Changes

- 5082546: Build Python schedule entrypoints. A `.py` entrypoint such as `jobs/nightly.py` runs as a script once per firing in a private function under `_vercel/schedules/`. Entrypoints with the same `functions` config share one function, which runs the script for the dispatched schedule name, so the project's dependencies are bundled once per distinct config instead of once per script. Entrypoints without `functions` config share `_vercel/schedules/default`; the others' function is named after the `functions` patterns their config came from, such as `_vercel/schedules/jobs/report`. Schedule names must be unique within a shared function.

  Declared schedule entrypoints are not served as static files, but other files follow the normal static rules. When a project with Python schedule entrypoints publishes other `.py` files from its root, through the zero-config static fallback or `outputDirectory: "."`, `vercel build` now warns and lists them.

  Add `findMatchingFunction` to `@vercel/build-utils`, which returns the `functions` entry that applies to a function.

- Updated dependencies [5082546]
  - @vercel/build-utils@14.13.1

## 17.0.0

### Patch Changes

- Updated dependencies [34b2c8e]
  - @vercel/build-utils@14.13.0

## 16.0.0

### Minor Changes

- a12aba1: Build raw python proxies.

### Patch Changes

- Updated dependencies [6e68e60]
  - @vercel/build-utils@14.12.0

## 15.0.0

### Minor Changes

- c6a6ad5: Factor out helper functions for python builder.

### Patch Changes

- Updated dependencies [888f59e]
- Updated dependencies [7eb63c0]
  - @vercel/build-utils@14.11.0

## 14.2.1

### Patch Changes

- Updated dependencies [53a6086]
  - @vercel/build-utils@14.10.2

## 14.2.0

### Minor Changes

- 9fb771e: Replace FastAPI static shadow routes with miss and rewrite routes.

## 14.1.1

### Patch Changes

- 8d92b22: Expand native npm release acceptance coverage for authentication, VLT cache validation, host Node execution, TypeScript configuration, and cross-runtime services.

## 14.1.0

### Minor Changes

- 4d6b3e5: Move Lambda catch-all to handle: 'rewrite' phase.
- 7b375d2: Fix FastAPI CDN collision when a frontend collides with another from a sub-router.
- 08ee268: Fix dependency-guarded frontend leaving its CDN prefix unshadowed.

### Patch Changes

- 9ce46da: Unify Python runtime request handling by proxying non-IPC invocations through the same local HTTP server used for IPC invocations.
- Updated dependencies [f9d0e90]
- Updated dependencies [8a277e4]
- Updated dependencies [66e443e]
- Updated dependencies [08b0be2]
  - @vercel/build-utils@14.10.1

## 14.0.0

### Patch Changes

- d2c8e05: Honor `includeFiles` and `excludeFiles` from the matching `functions` entry.
- Updated dependencies [2a57243]
- Updated dependencies [54a6d73]
- Updated dependencies [3d16792]
  - @vercel/build-utils@14.10.0

## 13.0.4

### Patch Changes

- b5ca4f0: Pin `vercel-internal-shared-vendored-deps` to 0.1.1 when injecting queue adapter bundles so Celery, Dramatiq, and APScheduler subscribers keep importing vendored `httpx`.

## 13.0.3

### Patch Changes

- 0f64eff: Add `VERCEL_PYTHON_DISABLE_RUNTIME_INSTALL` to bundle all Python dependencies instead of installing them at cold start. Set it to `1` to disable runtime installation, or `0` to keep the existing behavior. Deployment size limits and Hive eligibility still apply.
- Updated dependencies [55e8d1e]
  - @vercel/build-utils@14.9.3

## 13.0.2

### Patch Changes

- Updated dependencies [b174f14]
  - @vercel/build-utils@14.9.2

## 13.0.1

### Patch Changes

- Updated dependencies [1817491]
  - @vercel/build-utils@14.9.1

## 13.0.0

### Patch Changes

- Updated dependencies [392c759]
  - @vercel/build-utils@14.9.0

## 12.0.0

### Patch Changes

- Updated dependencies [a652a99]
  - @vercel/build-utils@14.8.0

## 11.0.0

### Patch Changes

- Updated dependencies [26b891e]
- Updated dependencies [37ff9da]
  - @vercel/build-utils@14.7.0

## 10.0.1

### Patch Changes

- Updated dependencies [aad9541]
  - @vercel/build-utils@14.6.1

## 10.0.0

### Patch Changes

- Updated dependencies [e82de48]
  - @vercel/build-utils@14.6.0

## 9.2.0

### Minor Changes

- a4a3c28: Promote fastapi frontend to CDN when cdn=true.

## 9.1.0

### Minor Changes

- d9dca36: Skip static file collection for fastapi mounts with middleware.
- 697834c: Default to not excluding static files from the lambda when promoting to CDN.

## 9.0.1

### Patch Changes

- Updated dependencies [a443e57]
  - @vercel/build-utils@14.5.1

## 9.0.0

### Patch Changes

- Updated dependencies [90afd71]
  - @vercel/build-utils@14.5.0

## 8.1.0

### Minor Changes

- a341730: Fix FastAPI static discovery for apps that use imports.

### Patch Changes

- Updated dependencies [e5b0363]
  - @vercel/build-utils@14.4.1

## 8.0.0

### Patch Changes

- Updated dependencies [f8add0a]
  - @vercel/build-utils@14.4.0

## 7.0.0

### Patch Changes

- cd6b038: Honor `package.json` pnpm pins without Corepack, and default new projects to pnpm 11.

  When Corepack is off, `devEngines.packageManager` is preferred, then a lockfile-compatible `packageManager` field, then `engines.pnpm` as a selector. Unpinned lockfile `9.0` projects created on or after 2026-08-19 use pnpm 11 (Node 22+) if `/pnpm11` is present in the build image; otherwise they keep pnpm 10.

- d7b6ff5: Serve Python queue subscribers through a runtime-owned callback handler instead of the removed `vercel.queue.asgi_app()` SDK API.
- 0d71a61: Declare `@vercel/build-utils` as a peer dependency provided by Vercel CLI so builders load correctly with strict dependency isolation, including pnpm global installs.
- Updated dependencies [0b08df6]
- Updated dependencies [cd6b038]
- Updated dependencies [96444ba]
  - @vercel/build-utils@14.3.0

## 6.58.0

### Minor Changes

- ac3120d: Exclude fastapi static files from build output and add tool.vercel.fastapi.static.exclude setting to pyproject.toml.

### Patch Changes

- Updated dependencies [ac3120d]
  - @vercel/python-analysis@0.14.0

## 6.57.1

### Patch Changes

- 596868c: Recognize the standalone `vercel-workflow` distribution when deciding whether to serve workflows through vercel-queue

## 6.57.0

### Minor Changes

- de992e6: Fix FastAPI static/frontend route precedence on the CDN.

## 6.56.2

### Patch Changes

- 7846a8c: Connect the JavaScript runtime builds to their native Python and Rust build tasks.
- 962d043: Report the full function footprint (source + venv + runtime-install tooling) as `python.bundle.totalSizeBytes`, and the shipped zip size as `python.bundle.shippedSizeBytes`.
- 15e0a8e: Report a cold start phase breakdown from the Python runtime.

  The `server-started` handshake now includes `userInitDuration` and a `phases`
  breakdown (`bootstrap`, `importFn`, `serverReady`), and `initDuration` is
  measured from a timestamp stamped by the generated handler before it does any
  work, so it covers the `vercel_runtime` import chain and the user code import
  instead of starting after them.

## 6.56.1

### Patch Changes

- a8fee66: Install all matching `vercel-*` Python packages from a local SDK checkout.
- Updated dependencies [2da7809]
  - @vercel/python-analysis@0.13.2

## 6.56.0

### Minor Changes

- 4e2c621: Discover durable APScheduler subscribers, inject their stable runtime
  identities, and activate the integration consistently in web and queue
  Functions. Production schedulers activate on their first request, and
  opted-in previews use request activity to renew a durable scheduling
  deadline configured in pyproject.toml.

### Patch Changes

- eee4afc: Only inject and activate the queue adapter when the project declares `[[tool.vercel.subscribers]]`, instead of for any project depending on Celery or Dramatiq.
- d0f5927: Accept bare module paths as `[[tool.vercel.subscribers]]` entrypoints. vercel-queue subscribers only need their module imported (subscriptions register globally on import), so `entrypoint = "tasks"` or `entrypoint = "pkg.tasks"` now works alongside `entrypoint = "module:object"`. File paths like `tasks.py` are rejected with a pointer to the equivalent import path. The legacy vercel-workers schema still requires `module:object` because it serves the named object directly.
- bacf4ff: Skip integration ownership probes for subscribers declared with a bare module entrypoint.

## 6.55.3

### Patch Changes

- a61bdfc: Allow multiple `[[tool.vercel.workflows]]` entrypoints with namespaced registries
  Queue-served workflow Lambdas already attach the topics their registry
  registers, so namespaced registries (`Workflows(namespace="billing")`) get
  their `__billing_wkf_*` triggers from introspection with no extra detection
  step. The builder now recognizes namespaced topics when partitioning
  subscriptions between subscriber and workflow Lambdas, rejects entrypoints
  whose topics overlap, and keeps the single-entrypoint requirement only for
  the legacy vercel-workers serving mode where every consumer shares `__wkf_*`.

## 6.55.2

### Patch Changes

- c446421: Generalize queue adapter injection to per-adapter dependency checks and
  support installing an integration before the subscriber module imports.

## 6.55.1

### Patch Changes

- 6d7fbfa: Bump all workspace packages to trigger a full publish from vercel-internal.
- Updated dependencies [6d7fbfa]
  - @vercel/python-analysis@0.13.1

## 6.55.0

### Minor Changes

- 08a2618: Rank precompiled bytecode by cold-start value instead of size. On every bytecode fill path (standard, runtime-install knapsack, bytecode-first, large functions), when `.pyc` files overflow the zip's fill capacity, selection is now per file: bytecode for modules the app actually imports at startup first (from a new static AST import closure in `@vercel/python-analysis` — no user code runs at build time), ranked by measured compile cost per byte, then everything else by the same ranking. Compile timings are now measured per file during `compileall`. Falls back to density-only, then per-file size ordering, so no build is worse than the old per-package size knapsack. When all bytecode fits, everything ships with no analysis. The import closure is bounded by a 30s timeout, and setting `VERCEL_PYTHON_DISABLE_BYTECODE_ANALYSIS=1` disables the closure and timing-based ranking entirely, reverting selection to per-file size ordering.

### Patch Changes

- Updated dependencies [08a2618]
  - @vercel/python-analysis@0.13.0

## 6.54.1

### Patch Changes

- 5858c35: Validate every configured Python queue subscriber topic against build-time introspected subscriptions. The `topics` field remains optional and, when omitted, all introspected subscriptions are used.

## 6.54.0

### Minor Changes

- 17ee736: Replace the vercel-workers integration for Python queue subscribers and workflows with the new vercel-queue SDK:

  - `[[tool.vercel.subscribers]]` entrypoints are introspected at build time via `vercel.queue.get_subscriptions()` and served through generated `vercel.queue.asgi_app()` handler modules, with `queue/v2beta` triggers carrying the SDK-registered consumer groups and per-subscription tuning.
  - Celery and Dramatiq projects get the matching `vercel-celery`/`vercel-dramatiq` integration package injected automatically (bundled variant unless `vercel-queue` is an explicit dependency), in builds and in `vercel dev`.
  - `[[tool.vercel.workflows]]` entrypoints follow the SDK generation: projects on `vercel` >= 0.8.0 are served through vercel-queue like subscribers; older or undeterminable versions keep the legacy vercel-workers serving (worker env markers, injected pinned `vercel-workers`).
  - Projects that depend on `vercel-workers` directly keep the legacy integration wholesale: legacy subscriber schema, direct entrypoint serving, worker env markers.
  - `vercel dev` serves queue sidecars through `vercel.queue.asgi_app()` for new-SDK projects, and its queue broker delivers with the SDK-registered consumer groups introspected at sidecar startup (matching production trigger behavior); legacy projects keep the vercel-workers bootstrap.
  - The CLI no longer injects `config.hasWorkerServices`; the Python builder makes all queue-serving decisions from project metadata.

## 6.53.0

### Minor Changes

- 6aa29e5: Add [tool.vercel.fastapi.static] cdn opt-out flag.

### Patch Changes

- Updated dependencies [6aa29e5]
  - @vercel/python-analysis@0.12.0

## 6.52.0

### Minor Changes

- bfa1873: Reduce Python bytecode compilation work by compiling bundled application and dependency sources in a single subprocess.
- 9a4f1e7: Collect fastapi static files to serve via CDN.
- ae12b01: Expose the resolved rewrite destination as the request path observed by Python framework applications, and warn affected Python projects about the behavior change.

## 6.51.1

### Patch Changes

- 393645b: Refactor installed Python distribution handling into a dedicated component and simplify dependency externalizer configuration.
- 41a3f2f: fix 70-workflow-pyproject integration test

## 6.51.0

### Minor Changes

- c555d3a: Make vc dev support pyproject.toml entrypoints
- 238543c: Support Python services that declare their web app and development workflow sidecars through a `pyproject.toml` entrypoint in `vercel dev`.

### Patch Changes

- b0ed8e5: Always run bytecode precompilation when `VERCEL_PYTHON_COMPILEALL` is enabled, removing the coverage-ratio heuristic that skipped compiles when the estimated bytecode would not sufficiently fit the remaining zip capacity.
- f97e2e0: Report the final bundle size (including compiled bytecode and runtime-install tooling) and the packing mode (`standard` | `runtime-install` | `hive`) on the `vc.builder.python.bundle` trace span. The source-only size is still recorded before size-limit enforcement so oversized builds that fail remain tagged.

## 6.50.0

### Minor Changes

- 7bbfd48: Support `"entrypoint": "pyproject.toml"` for services. A service may now set `entrypoint: "pyproject.toml"` to build exactly what that file declares: the web app from `tool.vercel.entrypoint` (when present) and queue subscribers from `[[tool.vercel.subscribers]]`. Filename-based entrypoint auto-detection never runs in this mode, and subscribers-only services (no web function) are supported.
- f11c4c4: Bytecode-first packing for runtime-dependency-install builds (>225 MB) when `VERCEL_PYTHON_COMPILEALL` is enabled.

  The zip bundles only the mandatory packages plus a `sys.pycache_prefix` bytecode tree covering the app and all dependencies including those installed into `/tmp` at cold start, and defers every other public package to the cold-start `uv sync`. Falls back to knapsack packing (now with a slack-capacity bytecode fill) when the externalized set would not fit Lambda ephemeral storage.

### Patch Changes

- 9637ae6: Add support for declaring the workflow entrypoint via `tool.vercel.workflows` in `pyproject.toml`.

## 6.49.0

### Minor Changes

- dbefe95: Require Python `pyproject.toml` subscribers to be declared with `[[tool.vercel.subscribers]]` array entries instead of named subscriber tables.
- 8b36776: Precompile Python bytecode for standard-size Lambda functions when enough of the estimated bytecode fits the remaining capacity, and allow bytecode precompilation when a custom build command is configured.
- e12b1bd: Fail the build when `tool.vercel.entrypoint` in pyproject.toml is set but cannot be resolved, instead of silently falling back to filename-based entrypoint detection. A stale or typo'd declaration could previously build a different app than the one declared. Speculative detection (monorepo auto-detection, project linking) still degrades gracefully: one directory's broken config does not abort the sweep.

### Patch Changes

- 89ef74f: Skip bytecode precompilation when a service has a `preDeployCommand`. Precompiled bytecode uses `--invalidation-mode unchecked-hash`, which trusts the `.pyc` without re-checking the source at import — safe only because build output is normally immutable. A `preDeployCommand` runs after the build and can rewrite source files, leaving the already-compiled bytecode stale so the old source is served at runtime. Precompilation is now disabled for such services so the pre-deploy changes take effect.
- 7b30856: Add `vercel dev` support for Python queue subscribers defined in `pyproject.toml`.

## 6.48.0

### Minor Changes

- 4097a62: Fix django services when using static assets and vc dev.

## 6.47.3

### Patch Changes

- 62a884e: Simplify isolated `services` and `experimentalServicesV2` runtime outputs by emitting their function at `index` instead of `_svc/<service-name>/index`.

## 6.47.2

### Patch Changes

- 34b2c4c: Apply `functions` config to Python framework builds using the resolved Python entrypoint.

## 6.47.1

### Patch Changes

- 95d8879: python: restrict bytecode precompilation to large functions
- 82b3c3c: python: update functions bundle size limits
- 96e3137: Emit catch-all routes for services V2 so requests reach the Python Lambda
- f5fe588: python: update log messages
- f076559: python: support large functions on Hive via supportLargeFunctions and retire the python-on-hive size path

## 6.47.0

### Minor Changes

- f530cd5: Add Python `pyproject.toml` subscriber support for queue-triggered worker Lambdas.

## 6.46.1

### Patch Changes

- 480ee7c: Record the `python.bundle.totalSizeBytes` build span tag before the bundle size-limit checks, so oversized functions that exceed the limit (and fail the build) still report their size instead of being omitted from telemetry.

## 6.46.0

### Minor Changes

- e84cf48: Produce an error message when the uv version is too old

### Patch Changes

- 0d9bc23: Scope `compileall` bytecode precompilation to Hive deployments. It now runs only when `VERCEL_PYTHON_ON_HIVE` is set and is gated behind `VERCEL_PYTHON_COMPILEALL` as an explicit opt-in flag (default off). The dev and custom-command guards are unchanged.

## 6.45.1

### Patch Changes

- e9aa6f5: Remove hidden `--functions-beta` / `--no-functions-beta` deploy flags and the size-limit hint messaging

## 6.45.0

### Minor Changes

- d712d41: Override uv's exclude-newer when install vercel-runtime/vercel-workers
- dbb31fc: Override uv's exclude-newer when installing vercel-runtime/vercel-workers for dev server

### Patch Changes

- f7f0003: Refactor dev server dep injection to not be so duplicated

## 6.44.1

### Patch Changes

- 4637f0a: Force Python bytecode precompilation to rewrite existing `.pyc` files with unchecked-hash invalidation.
- c5d53d7: Use the in-repo `python/vercel-runtime` and `python/vercel-workers` source as the install target during monorepo `vercel build` runs (mirroring the existing dev-server behavior). This prevents CLI unit tests from depending on a PyPI release of a version that has not been published yet — the case that breaks Version Packages PRs that bump these packages.

## 6.44.0

### Minor Changes

- 4f782b1: Support bytecode compilation for hive deployment path.

## 6.43.3

### Patch Changes

- 0e04bc5: Reduce lambda threshold bytes when VERCEL_DEPLOYMENT_HAS_OTEL_LAYER is set.

  When the deployments use the otel collector it can push the deployment over the limit since we don't account
  for the size overhead added by this layer. Reduce the total uncompressed size for these types of deployments.

## 6.43.2

### Patch Changes

- 1318682: minor performance improvements

## 6.43.1

### Patch Changes

- 972cc84: Support workflow-triggered job services in queue infrastructure

  Add `isWorkflowTriggeredService()` and `isQueueBackedService()` helpers so workflow services
  are recognized by the queue broker, dev server, and build pipeline. Update Python runtime to
  bootstrap workflow services as queue-backed workers.

## 6.43.0

### Minor Changes

- 2cd64ea: Support `vc build` + `vc deploy --prebuilt` for Python functions. When building outside the Vercel build image, `uv sync` now targets `x86_64-unknown-linux-gnu` so Linux-compatible wheels are resolved. Downloads the Linux `uv` binary (with SHA-256 verification) for runtime dependency installation, and uses the Lambda target platform for PEP 508 marker evaluation and Prisma engine binary selection.

## 6.42.0

### Minor Changes

- fb0cb8d: Add normalized entrypoint detector for runtime builders.

## 6.41.0

### Minor Changes

- bf42168: Provide better suggestion for how to fix entry point error

### Patch Changes

- 94a214c: Use copy link mode for injected uv pip installs to avoid cross-device cache clone failures.

## 6.40.0

### Minor Changes

- 22f77b9: Add project manifest to node builder.

### Patch Changes

- f93148b: Reduce redundant file stat and subprocess calls.
- 979d70a: [services] `services` schema support

## 6.39.0

### Minor Changes

- e53dd86: Add service type to project manifest.

## 6.38.0

### Minor Changes

- fa5f57a: Enable Python build dependency caching by default.

### Patch Changes

- 8e29c9c: Improve Python entrypoint error messages and documentation links.
- 2da36f3: Show a `--functions-beta`-aware hint at the Hive-extended 1 GB size-limit error path.

## 6.37.0

### Minor Changes

- 25e84c6: Support specifying entrypoint in vercel.tool.entrypoint in pyproject.toml

### Patch Changes

- Updated dependencies [8e999cb]
  - @vercel/python-analysis@0.11.1

## 6.36.1

### Patch Changes

- 894e7d4: [python/vercel-workers] refactor framework-specific logic into vercel-workers

## 6.36.0

### Minor Changes

- Add framework to package manifest for python and backends builders. ([#16072](https://github.com/vercel/vercel/pull/16072))

### Patch Changes

- Don't pass --python 3.0 to uv venv when running vc dev ([#16072](https://github.com/vercel/vercel/pull/16072))

## 6.35.0

### Minor Changes

- [services] move Python workers to v2beta triggers with private routing ([#15920](https://github.com/vercel/vercel/pull/15920))

## 6.34.0

### Minor Changes

- Generate PROJECTMANIFEST in @vercel/backends for Node deployments. ([#15991](https://github.com/vercel/vercel/pull/15991))

## 6.33.3

### Patch Changes

- [experimental-services] add new job service type support ([#15944](https://github.com/vercel/vercel/pull/15944))

## 6.33.2

### Patch Changes

- Update the error for custom installCommand builds >250MB. ([#15946](https://github.com/vercel/vercel/pull/15946))

## 6.33.1

### Patch Changes

- Enable functions beta hint when flag is true ([#15965](https://github.com/vercel/vercel/pull/15965))

- [services] don't catch all routes for non-web Python services ([#15960](https://github.com/vercel/vercel/pull/15960))

- Remove duplicated error message. ([#16000](https://github.com/vercel/vercel/pull/16000))

## 6.33.0

### Minor Changes

- Fix local builds when pinned Python version is not on PATH. ([#15897](https://github.com/vercel/vercel/pull/15897))

- Support dynamically specifying crons from a python service ([#15930](https://github.com/vercel/vercel/pull/15930))

## 6.32.0

### Minor Changes

- Add a new flag to vercel deploy to let users deploy to hive ([#15892](https://github.com/vercel/vercel/pull/15892))

## 6.31.0

### Minor Changes

- Parse python module:variable entrypoint notation in experimentalServices for all service types. ([#15844](https://github.com/vercel/vercel/pull/15844))

### Patch Changes

- [python] set the `UV_PROJECT_ENVIRONMENT` and `UV_NO_DEV` env vars so that custom `installCommand` and `buildCommand` commands can be called without the `--active` and `--no-dev` flags ([#15715](https://github.com/vercel/vercel/pull/15715))

## 6.30.1

### Patch Changes

- Replace subprocess calls with fs.existsSync ([#15913](https://github.com/vercel/vercel/pull/15913))

## 6.30.0

### Minor Changes

- Enable caching for python builds using prepareCache ([#15634](https://github.com/vercel/vercel/pull/15634))

## 6.29.0

### Minor Changes

- Simplify and streamline python builder logic ([#15696](https://github.com/vercel/vercel/pull/15696))

- Fix django static file serving for manifest storage backends. ([#15709](https://github.com/vercel/vercel/pull/15709))

- [django] Don't exclude the /static directory when using staticfiles ([#15705](https://github.com/vercel/vercel/pull/15705))

- [django] Only look at STATICFILES_STORAGE value when on a django that supports it ([#15706](https://github.com/vercel/vercel/pull/15706))

- Produce a better diagnostic when Django settings discovery fails ([#15770](https://github.com/vercel/vercel/pull/15770))

### Patch Changes

- Always make the path name for a python service be `/index` ([#15773](https://github.com/vercel/vercel/pull/15773))

## 6.28.0

### Minor Changes

- Update uv to v0.10.11 ([#15623](https://github.com/vercel/vercel/pull/15623))

- Simplify python runtime by always passing in app variable ([#15635](https://github.com/vercel/vercel/pull/15635))

### Patch Changes

- Fix env marker-excluded deps erroneously flagged as lacking wheels ([#15668](https://github.com/vercel/vercel/pull/15668))

- Updated dependencies [[`ac87d5a5ef5d79b55765e094efc957de987d7ac4`](https://github.com/vercel/vercel/commit/ac87d5a5ef5d79b55765e094efc957de987d7ac4), [`25a6a2daa46baba6e8d7dec90eb49213b8150b8c`](https://github.com/vercel/vercel/commit/25a6a2daa46baba6e8d7dec90eb49213b8150b8c)]:
  - @vercel/python-analysis@0.11.0

## 6.27.0

### Minor Changes

- Ensure django static files are copied in build output. ([#15557](https://github.com/vercel/vercel/pull/15557))

## 6.26.0

### Minor Changes

- Fix building python projects with pyproject.toml but no python-version ([#15554](https://github.com/vercel/vercel/pull/15554))

### Patch Changes

- Add a small buffer to the final lambda size check. ([#15663](https://github.com/vercel/vercel/pull/15663))

## 6.25.0

### Minor Changes

- Make specifying a different entry point variable actually work ([#15614](https://github.com/vercel/vercel/pull/15614))

### Patch Changes

- [services] allow services to share builder source ([#15631](https://github.com/vercel/vercel/pull/15631))

- [python] update celery worker services declaration to support broker_url="vercel://" instead of having to import from vercel.workers.celery ([#15454](https://github.com/vercel/vercel/pull/15454))

- Add `diagnostics` callback to produce package-manifest.json ([#15373](https://github.com/vercel/vercel/pull/15373))

- Run the typechecker ([#15558](https://github.com/vercel/vercel/pull/15558))

- Updated dependencies [[`8e8110d2eca5832e109f5efb64b192690100927d`](https://github.com/vercel/vercel/commit/8e8110d2eca5832e109f5efb64b192690100927d)]:
  - @vercel/python-analysis@0.10.1

## 6.24.0

### Minor Changes

- [services] add support for background workers to vc dev ([#15434](https://github.com/vercel/vercel/pull/15434))

- Fix serving static files for a django WSGI app in vercel dev. ([#15501](https://github.com/vercel/vercel/pull/15501))

- [services] add support for cron services to vc dev ([#15433](https://github.com/vercel/vercel/pull/15433))

### Patch Changes

- Use LAMBDA_SIZE_THRESHOLD_BYTES to determine remaining capacity. ([#15596](https://github.com/vercel/vercel/pull/15596))

- [services] increase Python startup timeout to 5 minutes to match orchestrator ([#15535](https://github.com/vercel/vercel/pull/15535))

- Force-bundle packages without compatible wheels instead of failing ([#15587](https://github.com/vercel/vercel/pull/15587))

- Updated dependencies [[`3c4355fa1414aa3270ba4d36423aa647d49a9cf3`](https://github.com/vercel/vercel/commit/3c4355fa1414aa3270ba4d36423aa647d49a9cf3), [`267223f86eb578cc740db501fb2c2cbf43a27b37`](https://github.com/vercel/vercel/commit/267223f86eb578cc740db501fb2c2cbf43a27b37), [`e9a791d0fa04ef58695535fa508554415137fb58`](https://github.com/vercel/vercel/commit/e9a791d0fa04ef58695535fa508554415137fb58), [`12811e7bc827900d534aa25f5f3e2331a80ca6a8`](https://github.com/vercel/vercel/commit/12811e7bc827900d534aa25f5f3e2331a80ca6a8)]:
  - @vercel/python-analysis@0.10.0

## 6.23.0

### Minor Changes

- Run Django's `collectstatic` during Vercel builds, serving static files from the CDN and excluding them from the Lambda bundle. ([#15391](https://github.com/vercel/vercel/pull/15391))

### Patch Changes

- Leave 10mb of space for src code before packing lambda. ([#15475](https://github.com/vercel/vercel/pull/15475))

## 6.22.1

### Patch Changes

- Revert the prepareCache python implementation. ([#15470](https://github.com/vercel/vercel/pull/15470))

## 6.22.0

### Minor Changes

- [python] move vc_init_dev into vercel-runtime ([#15419](https://github.com/vercel/vercel/pull/15419))

### Patch Changes

- Updated dependencies [[`a67131396956632b060895afe44b26bb99941817`](https://github.com/vercel/vercel/commit/a67131396956632b060895afe44b26bb99941817)]:
  - @vercel/python-analysis@0.9.1

## 6.21.0

### Minor Changes

- [python] add support for module-based entrypoints for cron jobs ([#15393](https://github.com/vercel/vercel/pull/15393))

- Avoid doing entry point detection on every request to a python dev server ([#15365](https://github.com/vercel/vercel/pull/15365))

- For the django frontend, dynamically load settings.py instead of parsing it ([#15367](https://github.com/vercel/vercel/pull/15367))

### Patch Changes

- speed up python entrypoint detection ([#15402](https://github.com/vercel/vercel/pull/15402))

- Add Python builder cache preparation for Build Output API v3 cache globs, the builder virtualenv, and the repo-local uv cache. ([#15407](https://github.com/vercel/vercel/pull/15407))

- Updated dependencies [[`83e804013528fc54de31082960ae31f58339bd71`](https://github.com/vercel/vercel/commit/83e804013528fc54de31082960ae31f58339bd71), [`921314f958c4ec85adb09e020310a5becb7f866c`](https://github.com/vercel/vercel/commit/921314f958c4ec85adb09e020310a5becb7f866c)]:
  - @vercel/python-analysis@0.9.0

## 6.20.2

### Patch Changes

- Consolidate Python version resolution into `python-analysis` ([#15368](https://github.com/vercel/vercel/pull/15368))

- Updated dependencies [[`d1c4d7052033aaf7b3f2044aa24484cb143b9348`](https://github.com/vercel/vercel/commit/d1c4d7052033aaf7b3f2044aa24484cb143b9348)]:
  - @vercel/python-analysis@0.8.2

## 6.20.1

### Patch Changes

- Add background worker service support for Python (Dramatiq/Celery) and propagate vercel headers context to worker handlers. ([#15361](https://github.com/vercel/vercel/pull/15361))

## 6.20.0

### Minor Changes

- Add traces to python builder. ([#15282](https://github.com/vercel/vercel/pull/15282))

### Patch Changes

- Add no install project flag to the predeploy uv sync command ([#15341](https://github.com/vercel/vercel/pull/15341))

- Move the matplotlib env var to quirks. ([#15305](https://github.com/vercel/vercel/pull/15305))

## 6.19.0

### Minor Changes

- [python] setup logging in `vc_init_dev` to route records with level <= `WARNING` to `stdout` and with level >= `ERROR` to `stderr`. ([#15328](https://github.com/vercel/vercel/pull/15328))

## 6.18.1

### Patch Changes

- add litellm proxy support ([#15313](https://github.com/vercel/vercel/pull/15313))

## 6.18.0

### Minor Changes

- Run Python build commands _after_ install commands and in the virtual env ([#15171](https://github.com/vercel/vercel/pull/15171))

### Patch Changes

- Add `prisma-client-py` support and the quirks system ([#15289](https://github.com/vercel/vercel/pull/15289))

- Updated dependencies [[`3880e1028840aae6883211b79a1a30c7432580f3`](https://github.com/vercel/vercel/commit/3880e1028840aae6883211b79a1a30c7432580f3)]:
  - @vercel/python-analysis@0.8.1

## 6.17.0

### Minor Changes

- Find entrypoints for django projects. ([#15167](https://github.com/vercel/vercel/pull/15167))

### Patch Changes

- Rename fetch to nodeFetch when importing from node-fetch ([#15232](https://github.com/vercel/vercel/pull/15232))

- [services] fix dev server hang when FastAPI CLI is used ([#15274](https://github.com/vercel/vercel/pull/15274))

- [python] fix dev server crash on relative imports ([#15269](https://github.com/vercel/vercel/pull/15269))

- Updated dependencies [[`b3a96cc4f276ce8d16c695eabd499d3a17e73aa8`](https://github.com/vercel/vercel/commit/b3a96cc4f276ce8d16c695eabd499d3a17e73aa8)]:
  - @vercel/python-analysis@0.8.0

## 6.16.1

### Patch Changes

- Disable runtime dependency installs for projects with custom build/install commands ([#15240](https://github.com/vercel/vercel/pull/15240))

## 6.16.0

### Minor Changes

- [python] add support for running generic ASGI/WSGI applications to vc dev ([#15174](https://github.com/vercel/vercel/pull/15174))

### Patch Changes

- Updated dependencies [[`cb79f6f8080fddd3673a8911566085e0265b060b`](https://github.com/vercel/vercel/commit/cb79f6f8080fddd3673a8911566085e0265b060b)]:
  - @vercel/python-analysis@0.7.0

## 6.15.1

### Patch Changes

- Check if file exists before mirroring into vendor ([#15181](https://github.com/vercel/vercel/pull/15181))

## 6.15.0

### Minor Changes

- Optimize cold starts for lambdas >250MB ([#15080](https://github.com/vercel/vercel/pull/15080))

  1. Remove `uv pip install` and replace it with `uv sync --inexact --frozen`
  2. Pack the lambda zip with dependencies up to 245MB then only install the remaining ones at runtime

### Patch Changes

- Updated dependencies [[`fc56fb91b4dafabe0f68f86efeabbaf98b2642bc`](https://github.com/vercel/vercel/commit/fc56fb91b4dafabe0f68f86efeabbaf98b2642bc)]:
  - @vercel/python-analysis@0.6.0

## 6.14.1

### Patch Changes

- Skip runtime dependency install logic when VERCEL_PYTHON_ON_HIVE is set ([#15111](https://github.com/vercel/vercel/pull/15111))

- Use dist-info RECORD to properly manage installed Python dependencies ([#15083](https://github.com/vercel/vercel/pull/15083))

- Updated dependencies [[`88353afe588b95709af20ba2b82ba83d8a60f90c`](https://github.com/vercel/vercel/commit/88353afe588b95709af20ba2b82ba83d8a60f90c)]:
  - @vercel/python-analysis@0.5.0

## 6.14.0

### Minor Changes

- Enable runtime dependency installs for lambdas >250MB in size ([#15082](https://github.com/vercel/vercel/pull/15082))

## 6.13.0

### Minor Changes

- Add runtime dependency install to support larger Python functions ([#14976](https://github.com/vercel/vercel/pull/14976))

  This adds logic to calculate the total size of a lambda at build time and offload dependencies
  to a \_runtime_requirements.txt file so they can be installed at runtime by uv. This allows us to
  deploy functions up to the total size of the /tmp folder.

## 6.12.0

### Minor Changes

- [services] synchronize dependencies in dev mode for JS/TS and Python services ([#14987](https://github.com/vercel/vercel/pull/14987))

### Patch Changes

- log contents of malformed manifests ([#15019](https://github.com/vercel/vercel/pull/15019))

- Updated dependencies [[`a960cf23a42ff1a570c808ee9567670c24422f98`](https://github.com/vercel/vercel/commit/a960cf23a42ff1a570c808ee9567670c24422f98)]:
  - @vercel/python-analysis@0.4.1

## 6.11.1

### Patch Changes

- [python] preserve error code on uv error ([#14990](https://github.com/vercel/vercel/pull/14990))

## 6.11.0

### Minor Changes

- Use python-analysis for manifest detection and conversion ([#14956](https://github.com/vercel/vercel/pull/14956))

- [services] detect and manage virtual environments for Python services ([#14952](https://github.com/vercel/vercel/pull/14952))

### Patch Changes

- Updated dependencies [[`9b8f974bbb64fb857b068428b0c2fdccee6ad83c`](https://github.com/vercel/vercel/commit/9b8f974bbb64fb857b068428b0c2fdccee6ad83c)]:
  - @vercel/python-analysis@0.4.0

## 6.10.0

### Minor Changes

- [python] prefer `fastapi dev` to start ASGI application if FastAPI CLI is available and monitor module changes ([#14861](https://github.com/vercel/vercel/pull/14861))

## 6.9.0

### Minor Changes

- [services] add a dev lock for `vercel dev` to prevent launching multiple `vercel dev` processes for a multi-service projects. ([#14897](https://github.com/vercel/vercel/pull/14897))

## 6.8.0

### Minor Changes

- fix a build regression on projects with changed rootDirectory ([#14931](https://github.com/vercel/vercel/pull/14931))

### Patch Changes

- Revert "[python] Use python-analysis for manifest detection and conversion (#14891)" ([#14928](https://github.com/vercel/vercel/pull/14928))

## 6.7.0

### Minor Changes

- Enable standalone runtime unconditionally ([#14876](https://github.com/vercel/vercel/pull/14876))

## 6.6.0

### Minor Changes

- Add multi-service support for `vercel dev`. When `VERCEL_USE_EXPERIMENTAL_SERVICES=1` is set, the CLI auto-detects different multi-service layouts and orchestrates dev servers for each service through a single proxy server. ([#14805](https://github.com/vercel/vercel/pull/14805))

### Patch Changes

- Skip filtering system pythons on local vercel builds. ([#14858](https://github.com/vercel/vercel/pull/14858))

## 6.5.1

### Patch Changes

- switch tests to vitest ([#14853](https://github.com/vercel/vercel/pull/14853))

## 6.5.0

### Minor Changes

- vendor Python runtime dependencies ([#14827](https://github.com/vercel/vercel/pull/14827))

- Bump vercel-runtime version automatically on its releases ([#14842](https://github.com/vercel/vercel/pull/14842))

## 6.4.2

### Patch Changes

- Fix issue when .python-version file is provided without a pyproject.toml ([#14811](https://github.com/vercel/vercel/pull/14811))

## 6.4.1

### Patch Changes

- Preserve error code when re-throwing errors in UvRunner methods ([#14796](https://github.com/vercel/vercel/pull/14796))

## 6.4.0

### Minor Changes

- Enable support for python 3.13 and 3.14 runtimes ([#14740](https://github.com/vercel/vercel/pull/14740))

  Preserves the current behaviour of "falling back" to python3.12 when an unsupported version of python is selected

## 6.3.2

### Patch Changes

- Revert removing pip from the isInstalled check ([#14728](https://github.com/vercel/vercel/pull/14728))

## 6.3.1

### Patch Changes

- isInstalled check only needs to check for python on the path. ([#14712](https://github.com/vercel/vercel/pull/14712))

## 6.3.0

### Minor Changes

- enable standalone python-runtime behind a feature flag ([#14673](https://github.com/vercel/vercel/pull/14673))

### Patch Changes

- Add syncpack to enforce @types/node version consistency across the monorepo. ([#14665](https://github.com/vercel/vercel/pull/14665))

  Update @types/node to 20.11.0 and fix type compatibility issues.

## 6.2.1

### Patch Changes

- [python] experimental python runtime framework preset ([#14646](https://github.com/vercel/vercel/pull/14646))

- Re-enable automatic python installs at build time. ([#14670](https://github.com/vercel/vercel/pull/14670))

## 6.2.0

### Minor Changes

- Support for python 3.13 and 3.14 ([#14601](https://github.com/vercel/vercel/pull/14601))

## 6.1.6

### Patch Changes

- [python] fix handling of ASGI headers in local runtime ([#14513](https://github.com/vercel/vercel/pull/14513))

## 6.1.5

### Patch Changes

- [python] only create api builders for `.py` files that export an app or handler ([#14493](https://github.com/vercel/vercel/pull/14493))

## 6.1.4

### Patch Changes

- [python] add install script to pyproject.toml ([#14420](https://github.com/vercel/vercel/pull/14420))

- [python] uv workspaces fix don't throw on missing `uv.lock` ([#14467](https://github.com/vercel/vercel/pull/14467))

## 6.1.3

### Patch Changes

- [python] fix custom install command ([#14418](https://github.com/vercel/vercel/pull/14418))

- Ensure python install errors retain the error code ([#14452](https://github.com/vercel/vercel/pull/14452))

## 6.1.2

### Patch Changes

- [python] update dependency installation to use a .venv + uv sync ([#14415](https://github.com/vercel/vercel/pull/14415))

## 6.1.1

### Patch Changes

- Use `workspace:*` for workspace dependencies ([#14396](https://github.com/vercel/vercel/pull/14396))

## 6.1.0

### Minor Changes

- Improved error message for missing entrypoint ([#14369](https://github.com/vercel/vercel/pull/14369))

## 6.0.8

### Patch Changes

- [python] uv workspaces support ([#14327](https://github.com/vercel/vercel/pull/14327))

## 6.0.7

### Patch Changes

- [python] flush startup logs atexit ([#14334](https://github.com/vercel/vercel/pull/14334))

## 6.0.6

### Patch Changes

- [python] patch: build commands uv bugfix ([#14303](https://github.com/vercel/vercel/pull/14303))

## 6.0.5

### Patch Changes

- make python version range detection in requires-python in pyproject.toml more robust ([#14258](https://github.com/vercel/vercel/pull/14258))

## 6.0.4

### Patch Changes

- [python] build command support ([#14244](https://github.com/vercel/vercel/pull/14244))

- Adding tests for fast api middleware ([#14236](https://github.com/vercel/vercel/pull/14236))

## 6.0.3

### Patch Changes

- [python] avoid installing dev dependencies ([#14232](https://github.com/vercel/vercel/pull/14232))

- [python] swaps custom http server handler for asgi apps with uvicorn ([#14192](https://github.com/vercel/vercel/pull/14192))

- Exclude JS package manager lock files ([#14233](https://github.com/vercel/vercel/pull/14233))

- [python] surface tracebacks on user code import error ([#14250](https://github.com/vercel/vercel/pull/14250))

## 6.0.2

### Patch Changes

- [python] surface tracebacks on error logs ([#14193](https://github.com/vercel/vercel/pull/14193))

- write to stderr on startup error logs ([#14198](https://github.com/vercel/vercel/pull/14198))

## 6.0.1

### Patch Changes

- [python] allow arbitrary entrypoints in pyproject.toml ([#14181](https://github.com/vercel/vercel/pull/14181))

- [python] update predefined excludes ([#14166](https://github.com/vercel/vercel/pull/14166))

- [python] fix logging ([#14165](https://github.com/vercel/vercel/pull/14165))

## 6.0.0

### Major Changes

- [python] allowing /api folder entrypoints for FastAPI + Flask ([#14168](https://github.com/vercel/vercel/pull/14168))

## 5.0.10

### Patch Changes

- [python] flask start dev server ([#14103](https://github.com/vercel/vercel/pull/14103))

- [python] streaming e2e tests ([#14103](https://github.com/vercel/vercel/pull/14103))

## 5.0.9

### Patch Changes

- reverts fastapi background task commit ([#14074](https://github.com/vercel/vercel/pull/14074))

## 5.0.8

### Patch Changes

- [python] FastAPI background tasks bugfix, enhanced probes and fixture ([#14050](https://github.com/vercel/vercel/pull/14050))

- [python] flask zero-config ([#14055](https://github.com/vercel/vercel/pull/14055))

## 5.0.7

### Patch Changes

- [python] fixes logging categorization ([#14035](https://github.com/vercel/vercel/pull/14035))

- [python] better build logging ([#14026](https://github.com/vercel/vercel/pull/14026))

## 5.0.6

### Patch Changes

- [python] switch build pip install step to prefer uv ([#14027](https://github.com/vercel/vercel/pull/14027))

- [python] FastAPI background task support ([#14011](https://github.com/vercel/vercel/pull/14011))

- [python] relative paths in requirements.txt fix ([#14022](https://github.com/vercel/vercel/pull/14022))

- [python] Use static builder for /public for FastAPI ([#14027](https://github.com/vercel/vercel/pull/14027))

## 5.0.5

### Patch Changes

- [python] switch build pip install step to prefer uv ([#13953](https://github.com/vercel/vercel/pull/13953))

## 5.0.4

### Patch Changes

- [python]: move python packages vendor dir out of /cache ([#13921](https://github.com/vercel/vercel/pull/13921))

## 5.0.3

### Patch Changes

- [python] FastAPI entrypoint discovery ([#13914](https://github.com/vercel/vercel/pull/13914))

## 5.0.2

### Patch Changes

- Vercel build command on python projects installs dependencies into vendor dir instead of project root. ([#13884](https://github.com/vercel/vercel/pull/13884))

## 5.0.1

### Patch Changes

- fix(python): Avoid uploading pycache ([#13909](https://github.com/vercel/vercel/pull/13909))

## 5.0.0

### Major Changes

- By default, the Python builder excludes certain directories from the zip output. ([#13609](https://github.com/vercel/vercel/pull/13609))
  In vercel.json it's also possible to specify a custom `excludeFiles` rule.
  Previously `excludeFiles` would replace the default exclusions entirely. Now the
  default exclusions will always apply. The default exclusions consist of:

  - .git
  - .vercel
  - .pnpm-store
  - node_modules (also excluded when nested)
  - .next
  - .nuxt

## 4.8.0

### Minor Changes

- Improve Fluid support ([#13589](https://github.com/vercel/vercel/pull/13589))

## 4.7.4

### Patch Changes

- Ignore .pnpm_store in Python lambdas ([#13568](https://github.com/vercel/vercel/pull/13568))

## 4.7.3

### Patch Changes

- Reverting support for `preferredRegion` ([#13566](https://github.com/vercel/vercel/pull/13566))

## 4.7.2

### Patch Changes

- Fix bug in WSGI streaming ([#13213](https://github.com/vercel/vercel/pull/13213))

## 4.7.1

### Patch Changes

- Remove support for VERCEL_IPC_FD ([#12908](https://github.com/vercel/vercel/pull/12908))

- Add `supportsResponseStreaming` to build output ([#12884](https://github.com/vercel/vercel/pull/12884))

## 4.7.0

### Minor Changes

- Add support for in-function concurrency ([#12850](https://github.com/vercel/vercel/pull/12850))

## 4.6.0

### Minor Changes

- Update default ignored folders from the zip output: ([#12813](https://github.com/vercel/vercel/pull/12813))

  - nested `node_modules`
  - nested `.next` & `.nuxt`
  - `.git` & `.vercel`

### Patch Changes

- Support VERCEL_IPC_PATH along with VERCEL_IPC_FD ([#12813](https://github.com/vercel/vercel/pull/12813))

## 4.5.1

### Patch Changes

- Fix ASGI response streaming ([#12610](https://github.com/vercel/vercel/pull/12610))

## 4.5.0

### Minor Changes

- Report Request Metrics when using urllib3/requests ([#12580](https://github.com/vercel/vercel/pull/12580))

## 4.4.1

### Patch Changes

- Use a ThreadingHTTPServer to handle concurrent requests ([#12578](https://github.com/vercel/vercel/pull/12578))

## 4.4.0

### Minor Changes

- Add support for HTTP streaming ([#12557](https://github.com/vercel/vercel/pull/12557))

## 4.3.1

### Patch Changes

- Improvements to "fasthtml" framework preset ([#11900](https://github.com/vercel/vercel/pull/11900))

## 4.3.0

### Minor Changes

- support newer python versions ([#11675](https://github.com/vercel/vercel/pull/11675))

## 4.2.0

### Minor Changes

- Add support for Python 3.12 ([#11478](https://github.com/vercel/vercel/pull/11478))

## 4.1.1

### Patch Changes

- Remove deprecated `createLambda()` usage ([#11080](https://github.com/vercel/vercel/pull/11080))

## 4.1.0

### Minor Changes

- Add support for pip3.10 and pip3.11 ([#10648](https://github.com/vercel/vercel/pull/10648))

## 4.0.2

### Patch Changes

- Fix docs URL in error message ([#10544](https://github.com/vercel/vercel/pull/10544))

## 4.0.1

### Patch Changes

- Update to esbuild script ([#10470](https://github.com/vercel/vercel/pull/10470))

## 4.0.0

### Major Changes

- BREAKING CHANGE: Drop Node.js 14, bump minimum to Node.js 16 ([#10369](https://github.com/vercel/vercel/pull/10369))
