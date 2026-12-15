# vercel-runtime

## 0.26.0

### Minor Changes

- 5c8da47: Support serving ASGI applications on Trio, enabled with `async_library = "trio"` under `[tool.vercel]` in pyproject.toml.

## 0.25.1

### Patch Changes

- 4bef20b: Cache optional Vercel SDK module discovery across invocations.

## 0.25.0

### Minor Changes

- d372ba5: Use a lightweight compat wrapper around asyncio/trio

### Patch Changes

- 160d952: Run Python schedules in-process from the `@schedule` handlers a module declares. A schedule whose `entrypoint` is a Python module path, such as `"jobs": { "root": "jobs", "entrypoint": "tasks" }`, builds as a service named after the schedule, in its `root` like a command schedule. The build imports the module and creates a schedule for each `@schedule`, named `<service>.<schedule name>`, with its cron, timezone, and jitter. A schedule can set the `max_duration` and `regions` of its function. Schedules with the same settings share a function, which runs the handler of the schedule that each firing names: `schedules` for schedules that set none, and a name from the settings for each other combination, such as `schedules-fra1-15m`. A module entrypoint rejects `schedule`, `timezone`, and `jitter`. Python schedules are experimental: the build requires the environment variable `VERCEL_EXPERIMENTAL_PYTHON_SCHEDULES=1`.

  `@vercel/build-utils` builders can return `schedules` from `build`.

## 0.24.3

### Patch Changes

- 6779acf: Start the cold-start install of Python dependencies from empty directories. An instance whose install was killed kept the files of that install: the scratch files `uv` left in `/tmp`, and packages that `uv` counted as installed with most of their files missing. The next start installed on top of them, which could fill `/tmp` or produce an environment that could not be imported. `uv` now writes its scratch files to `/tmp/_vc_uv_tmp`, and that directory and `/tmp/_vc_deps` are emptied before every install.
- 2ecb4f4: Install a uv workspace member's own dependencies when building it as a service, both at build time and when its dependencies are installed at cold start, whether the workspace lockfile is committed or generated during the build, and whichever service locks the workspace first. Previously a service in a workspace whose root is a project of its own could be deployed without its dependencies, and a service in a virtual workspace root could be deployed with every member's dependencies. A service that imports a package only another workspace member depends on must now declare that dependency itself.
- d92b1fb: Remove schedule entrypoints that run a `.py` or JavaScript file as a script per firing. A schedule with an `entrypoint` now requires `run`, and runs as a command schedule. `vercel dev` warns about command schedules and runs the rest of the project, instead of failing.

  `@vercel/build-utils` no longer exports `getScheduleFunctionPath`, `ScheduleFunctionBuildConfig`, or `ScheduleFunctionEntrypoint`.

## 0.24.2

### Patch Changes

- 13abf39: Only accept `http` or `https` as the suspense cache protocol; any other value falls back to `https`.

## 0.24.1

### Patch Changes

- a4c0116: Update uv and uv_build to 0.13.5, including rejection of certificate chains containing compromised eMudhra intermediate keys.

## 0.24.0

### Minor Changes

- 85020a6: When `VERCEL_IPC_PATH` is `/opt/vercel/ipc.sock`, ASGI apps now send `server-started` once lifespan startup completes and the server accepts connections, so the platform can hold traffic until the application is ready and cold start timings include lifespan startup. If the application reports a lifespan startup failure there, the runtime reports an unrecoverable error instead of announcing readiness and then exiting. Elsewhere, including AWS Lambda, the runtime still sends `server-started` before lifespan startup, so lifespan startup does not consume Lambda's Init phase budget.

## 0.23.3

### Patch Changes

- be7f5aa: Preserve TCP socket metadata so ASGI responses use TCP_NODELAY.
- 80fe638: Enable TCP_NODELAY for WSGI and `BaseHTTPRequestHandler` responses.

## 0.23.2

### Patch Changes

- 6434298: `vercel dev` serves schedule functions without uvicorn's reloader. Each firing already runs the script as a fresh process.

## 0.23.1

### Patch Changes

- 7102082: Add `vercel_runtime.schedules`, which runs a Python schedule entrypoint as a script once per firing. One function can serve several schedules; the dispatched schedule name selects the script. The script runs as `__main__` with its metadata in `VERCEL_SCHEDULE_*` environment variables; exit status 0 marks the firing successful. Output and `logging` records are attributed to the invocation, and the script is stopped before the function deadline.

## 0.23.0

### Minor Changes

- 0c45a22: Increase reload delay for python asgi dev server when watchfiles is not installed

## 0.22.1

### Patch Changes

- 37f5837: Keep unknown internal request headers out of Python applications.

## 0.22.0

### Minor Changes

- ea424e5: Expose each invocation's deadline through `vercel_runtime.get_deadline()` while keeping the internal deadline header out of user request data.

### Patch Changes

- 8096adc: Keep invocation deadlines available while WebSocket handlers are running.

## 0.21.1

### Patch Changes

- d7b6ff5: Serve Python queue subscribers through a runtime-owned callback handler instead of the removed `vercel.queue.asgi_app()` SDK API.

## 0.21.0

### Minor Changes

- d92066f: Report the cold start phase breakdown as server timings.

  The `bootstrap`, `import-fn` and `server-ready` phases are now reported on the
  first response through `x-vercel-internal-timing`, the same channel and names the
  Node bridge uses, instead of a `phases` field on the `server-started` handshake.
  `userInitDuration` continues to be reported on the handshake.

## 0.20.0

### Minor Changes

- 15e0a8e: Report a cold start phase breakdown from the Python runtime.

  The `server-started` handshake now includes `userInitDuration` and a `phases`
  breakdown (`bootstrap`, `importFn`, `serverReady`), and `initDuration` is
  measured from a timestamp stamped by the generated handler before it does any
  work, so it covers the `vercel_runtime` import chain and the user code import
  instead of starting after them.

## 0.19.0

### Minor Changes

- 4e2c621: Discover durable APScheduler subscribers, inject their stable runtime
  identities, and activate the integration consistently in web and queue
  Functions. Production schedulers activate on their first request, and
  opted-in previews use request activity to renew a durable scheduling
  deadline configured in pyproject.toml.
- bacf4ff: Execute `wait_until` only for HTTP requests that are short-lived in `vc dev`. Lifespan ASGI events or websocket events are skipped for this mechanism to not block a possible fast request from invoking hooks.
- 64879d7: Let invocation hook callbacks choose their next run time by returning a
  non-negative number of seconds. Returning a number keeps even a one-shot
  hook alive; returning None keeps the registered cadence.

## 0.18.0

### Minor Changes

- a029198: Add private invocation hooks: Vercel-owned integrations can call
  `run_on_next_invocation()` to run work once on an upcoming request, off the
  response path and with that request's context. Failures retry with backoff on
  later requests, and `repeat_after_seconds` re-arms a hook after each success.
- 8f1364b: Add invocation-scoped `wait_until` to the Python runtime. Awaitables attached
  during a request are drained after the response is sent, bounded by the
  Function's maximum duration, and exposed to the SDK's
  `vercel.functions.wait_until()` through the invocation context.

## 0.17.0

### Minor Changes

- 17ee736: Replace the vercel-workers integration for Python queue subscribers and workflows with the new vercel-queue SDK:

  - `[[tool.vercel.subscribers]]` entrypoints are introspected at build time via `vercel.queue.get_subscriptions()` and served through generated `vercel.queue.asgi_app()` handler modules, with `queue/v2beta` triggers carrying the SDK-registered consumer groups and per-subscription tuning.
  - Celery and Dramatiq projects get the matching `vercel-celery`/`vercel-dramatiq` integration package injected automatically (bundled variant unless `vercel-queue` is an explicit dependency), in builds and in `vercel dev`.
  - `[[tool.vercel.workflows]]` entrypoints follow the SDK generation: projects on `vercel` >= 0.8.0 are served through vercel-queue like subscribers; older or undeterminable versions keep the legacy vercel-workers serving (worker env markers, injected pinned `vercel-workers`).
  - Projects that depend on `vercel-workers` directly keep the legacy integration wholesale: legacy subscriber schema, direct entrypoint serving, worker env markers.
  - `vercel dev` serves queue sidecars through `vercel.queue.asgi_app()` for new-SDK projects, and its queue broker delivers with the SDK-registered consumer groups introspected at sidecar startup (matching production trigger behavior); legacy projects keep the vercel-workers bootstrap.
  - The CLI no longer injects `config.hasWorkerServices`; the Python builder makes all queue-serving decisions from project metadata.

## 0.16.0

### Minor Changes

- ee389a1: Support WebSockets for WSGI apps (e.g. Flask via `flask-sock`). The runtime now
  exposes the raw connection socket in the WSGI `environ` as `werkzeug.socket` /
  `gunicorn.socket` for WebSocket upgrade requests, and ends the request lifecycle
  once the `101` handshake is written so the platform can begin bidirectional
  streaming — matching the ASGI `websocket.accept` behavior.

## 0.15.0

### Minor Changes

- fe6d98b: Add WebSocket support for Python ASGI applications via vendored wsproto

## 0.14.2

### Patch Changes

- 76aeb97: Decode `Transfer-Encoding: chunked` WSGI request bodies that arrive without a `Content-Length`, and strip the hop-by-hop framing header from the WSGI environ (PEP 3333).

## 0.14.1

### Patch Changes

- 1318682: minor performance improvements

## 0.14.0

### Minor Changes

- 4d56632: Configure runtime cache for Python functions

### Patch Changes

- 796452d: Set exclude-newer to 2 days.

## 0.13.2

### Patch Changes

- 2767cb8: Expose `VERCEL_OIDC_TOKEN` as the `x-vercel-oidc-token` request header when no request-scoped OIDC header is present.

## 0.13.1

### Patch Changes

- 894e7d4: [python/vercel-workers] refactor framework-specific logic into vercel-workers

## 0.13.0

### Minor Changes

- Support dynamically specifying crons from a python service ([#15930](https://github.com/vercel/vercel/pull/15930))

## 0.12.0

### Minor Changes

- Fix django static file serving for manifest storage backends. ([#15709](https://github.com/vercel/vercel/pull/15709))

### Patch Changes

- [django] Fix vc dev when staticfiles is not used ([#15772](https://github.com/vercel/vercel/pull/15772))

## 0.11.0

### Minor Changes

- Update uv to v0.10.11 ([#15623](https://github.com/vercel/vercel/pull/15623))

- Simplify python runtime by always passing in app variable ([#15635](https://github.com/vercel/vercel/pull/15635))

### Patch Changes

- Fix a flakey unit test ([#15647](https://github.com/vercel/vercel/pull/15647))

## 0.10.1

### Patch Changes

- Use hardlink link mode instead of copy. ([#15639](https://github.com/vercel/vercel/pull/15639))

## 0.10.0

### Minor Changes

- Make specifying a different entry point variable actually work ([#15614](https://github.com/vercel/vercel/pull/15614))

### Patch Changes

- [python] update celery worker services declaration to support broker_url="vercel://" instead of having to import from vercel.workers.celery ([#15454](https://github.com/vercel/vercel/pull/15454))

## 0.9.0

### Minor Changes

- [services] add support for background workers to vc dev ([#15434](https://github.com/vercel/vercel/pull/15434))

- Fix serving static files for a django WSGI app in vercel dev. ([#15501](https://github.com/vercel/vercel/pull/15501))

- [services] add support for cron services to vc dev ([#15433](https://github.com/vercel/vercel/pull/15433))

### Patch Changes

- Follow up fix to how the vendoring is done ([#15506](https://github.com/vercel/vercel/pull/15506))

## 0.8.0

### Minor Changes

- Fix error when running dev server on a django project. ([#15483](https://github.com/vercel/vercel/pull/15483))

## 0.7.0

### Minor Changes

- [python] move vc_init_dev into vercel-runtime ([#15419](https://github.com/vercel/vercel/pull/15419))

## 0.6.0

### Minor Changes

- [python] add support for Python worker services with Django tasks ([#15396](https://github.com/vercel/vercel/pull/15396))

- [python] add support for module-based entrypoints for cron jobs ([#15393](https://github.com/vercel/vercel/pull/15393))

## 0.5.6

### Patch Changes

- [services] adds support for python cron worker services ([#15175](https://github.com/vercel/vercel/pull/15175))

## 0.5.5

### Patch Changes

- Report fatal init errors via IPC `unrecoverable-error` message ([#15319](https://github.com/vercel/vercel/pull/15319))

## 0.5.4

### Patch Changes

- Move the matplotlib env var to quirks. ([#15305](https://github.com/vercel/vercel/pull/15305))

## 0.5.3

### Patch Changes

- Add `prisma-client-py` support and the quirks system ([#15289](https://github.com/vercel/vercel/pull/15289))

## 0.5.2

### Patch Changes

- fix ASGI lifecycle events in non-IPC codepath ([#15268](https://github.com/vercel/vercel/pull/15268))

## 0.5.1

### Patch Changes

- fix typings ([#15170](https://github.com/vercel/vercel/pull/15170))

## 0.5.0

### Minor Changes

- Optimize cold starts for lambdas >250MB ([#15080](https://github.com/vercel/vercel/pull/15080))

  1. Remove `uv pip install` and replace it with `uv sync --inexact --frozen`
  2. Pack the lambda zip with dependencies up to 245MB then only install the remaining ones at runtime

## 0.4.3

### Patch Changes

- [services] strip services route prefix in python runtime ([#15097](https://github.com/vercel/vercel/pull/15097))

- fix formatting and lint ([#15142](https://github.com/vercel/vercel/pull/15142))

## 0.4.2

### Patch Changes

- Add tests ([#15133](https://github.com/vercel/vercel/pull/15133))

## 0.4.1

### Patch Changes

- fix PyPI publication integration in release flow ([#15033](https://github.com/vercel/vercel/pull/15033))

## 0.4.0

### Minor Changes

- Install \_runtime_requirements.txt during lambda execution if provided. ([#15011](https://github.com/vercel/vercel/pull/15011))

## 0.3.0

### Minor Changes

- vendor Python runtime dependencies ([#14827](https://github.com/vercel/vercel/pull/14827))

## 0.2.0

### Minor Changes

- integrate python/vercel-runtime with changesets ([#14682](https://github.com/vercel/vercel/pull/14682))

## 0.1.0

### Initial Release

- Initial release of the `vercel-runtime` Python package
- Provides runtime utilities for Python functions on Vercel
