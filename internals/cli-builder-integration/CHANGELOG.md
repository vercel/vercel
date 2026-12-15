# @vercel-internals/cli-builder-integration

## 1.9.0

### Minor Changes

- 75c70c6: Add `turbo setup` to `vercel build`. When a repository opts into Turborepo managed tool provisioning (`turbo.lock` or `futureFlags.experimentalSetup`), `vc build` runs `turbo setup` and applies the environment from `turbo exec --print-env=json`, skipping Corepack and package-manager PATH overrides.

  `runNpmInstall` honors `VERCEL_INSTALL_COMPLETED` when `meta` is omitted. A turbo setup workspace install skips later installs that share that lockfile, and still installs a service that has its own install root.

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
- Updated dependencies [47944f4]
- Updated dependencies [75c70c6]
  - @vercel-internals/service-topology@1.0.47
  - @vercel/build-utils@15.14.0
  - @vercel/client@19.1.1
  - @vercel-internals/builder-orchestration@1.2.10
  - @vercel-internals/runtimes@1.2.22
  - @vercel-internals/types@3.0.53
  - @vercel/fs-detectors@7.16.5

## 1.8.5

### Patch Changes

- dcc9399: Accept top-level `subscribers` and bare `queue/v1` markers in function `triggers` or `experimentalTriggers` in `vercel.json`.
- Updated dependencies [a5dd3aa]
- Updated dependencies [dcc9399]
  - @vercel/build-utils@15.13.0
  - @vercel/client@19.1.0
  - @vercel-internals/builder-orchestration@1.2.9
  - @vercel-internals/runtimes@1.2.21
  - @vercel-internals/types@3.0.52
  - @vercel/fs-detectors@7.16.4
  - @vercel-internals/service-topology@1.0.46

## 1.8.4

### Patch Changes

- 1b9ed7d: Skip the custom install command in `@vercel/next` when `vc build` already ran the same command in the same directory before it compiled a `vercel.ts` config file. `vc build` now records that command in `VERCEL_INSTALL_COMPLETED_COMMAND` and `VERCEL_INSTALL_COMPLETED_COMMAND_CWD`. A different install command still runs.
- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.
- Updated dependencies [c45cb60]
- Updated dependencies [9e9c9e6]
  - @vercel/fs-detectors@7.16.3
  - @vercel-internals/builder-orchestration@1.2.8
  - @vercel-internals/service-topology@1.0.45
  - @vercel-internals/types@3.0.51
  - @vercel/build-utils@15.12.1
  - @vercel/client@19.0.0
  - @vercel/frameworks@3.35.2
  - @vercel/routing-utils@6.6.2
  - @vercel-internals/runtimes@1.2.20

## 1.8.3

### Patch Changes

- 247d749: Next.js Go routes and middleware now ignore `publishContainerImages` in `vercel.json`. They export an OCI layout when `VERCEL_CONTAINER_OCI_LAYOUT=1` and otherwise publish to Vercel Container Registry. Dockerfile builds are unchanged.
- Updated dependencies [247d749]
- Updated dependencies [ffcf491]
  - @vercel/build-utils@15.12.0
  - @vercel/fs-detectors@7.16.2
  - @vercel-internals/builder-orchestration@1.2.7
  - @vercel-internals/runtimes@1.2.19
  - @vercel-internals/types@3.0.50
  - @vercel/client@18.15.2
  - @vercel-internals/service-topology@1.0.44

## 1.8.2

### Patch Changes

- Updated dependencies [683841a]
  - @vercel/build-utils@15.11.0
  - @vercel-internals/builder-orchestration@1.2.6
  - @vercel-internals/runtimes@1.2.18
  - @vercel-internals/types@3.0.49
  - @vercel/client@18.15.1
  - @vercel/fs-detectors@7.16.1
  - @vercel-internals/service-topology@1.0.43

## 1.8.1

### Patch Changes

- Updated dependencies [90e6a7f]
  - @vercel/client@18.15.0
  - @vercel-internals/builder-orchestration@1.2.5

## 1.8.0

### Minor Changes

- bfbd4ee: `publishContainerImages` in `vercel.json` (top-level, `services.<name>`, and `builds[].config`) now also pushes the container images of Next.js `route.go` handlers to Vercel Container Registry when OCI layout output is enabled.
- b0e7468: Support prebuilt Vercel Container Registry `image` on command schedules in `vercel.json`, deriving an image with `schedules-command-dispatcher` on top of the prebuilt image.

### Patch Changes

- Updated dependencies [be58945]
- Updated dependencies [bfbd4ee]
- Updated dependencies [443328a]
- Updated dependencies [b0e7468]
  - @vercel/build-utils@15.10.0
  - @vercel/fs-detectors@7.16.0
  - @vercel/client@18.14.3
  - @vercel-internals/builder-orchestration@1.2.4
  - @vercel-internals/runtimes@1.2.17
  - @vercel-internals/types@3.0.48
  - @vercel-internals/service-topology@1.0.42

## 1.7.2

### Patch Changes

- Updated dependencies [b693c20]
  - @vercel-internals/builder-orchestration@1.2.3
  - @vercel/client@18.14.2

## 1.7.1

### Patch Changes

- Updated dependencies [d4d8d04]
  - @vercel/build-utils@15.9.0
  - @vercel-internals/builder-orchestration@1.2.2
  - @vercel-internals/runtimes@1.2.16
  - @vercel-internals/types@3.0.47
  - @vercel/client@18.14.1
  - @vercel/fs-detectors@7.15.1
  - @vercel-internals/service-topology@1.0.41

## 1.7.0

### Minor Changes

- fe950dd: Add `publishContainerImages` option in `vercel.json` (top-level, `services.<name>`, `schedules.<name>`, and `builds[].config`) to push Dockerfile images to Vercel Container Registry when OCI layout output is enabled.

### Patch Changes

- Updated dependencies [a2c81d5]
- Updated dependencies [fe950dd]
  - @vercel/build-utils@15.8.0
  - @vercel/client@18.14.0
  - @vercel/fs-detectors@7.15.0
  - @vercel-internals/builder-orchestration@1.2.1
  - @vercel-internals/runtimes@1.2.15
  - @vercel-internals/types@3.0.46
  - @vercel-internals/service-topology@1.0.40

## 1.6.0

### Minor Changes

- ad13f46: Add `vercel global-config prepare`, which writes snapshots of the Global Configs connected through environment variables to `.vercel/output/snapshots/global-config` (or `--output`), reading each one with its own connection token. `vercel flags prepare --output <PATH>` also writes each flags datafile as a snapshot to that directory. When `VERCEL_EMBED_GLOBAL_CONFIGS_IN_ZIP=1`, `vercel build` writes both to `.vercel/output/snapshots/{global-config,vercel-flags}`, so the files can be embedded into the deployment's functions.

## 1.5.0

### Minor Changes

- 4f832e2: Services now take a proxy field with the same shape as the top-level proxy.
- a05e371: `vc build` now builds the proxy of each service.

### Patch Changes

- 04322ca: A `ContainerImage` output can carry its image as an OCI image layout: `image: { type: 'oci-layout', path }` names the layout's directory inside the function, and `files` holds the layout's files. `vercel build` moves those files into the function's directory and writes `image` to the function's `.vc-config.json`. No builder returns a layout yet.

  The CLI also handles a builder that returns a `ContainerImage`: `vercel dev` and a service build that runs in a forked worker restore it, and a queue-backed service keeps its queue subscriptions.

- Updated dependencies [4f832e2]
- Updated dependencies [a05e371]
- Updated dependencies [04322ca]
- Updated dependencies [21cc44c]
- Updated dependencies [ae61513]
- Updated dependencies [db4712d]
  - @vercel/build-utils@15.7.0
  - @vercel/client@18.13.0
  - @vercel/fs-detectors@7.14.0
  - @vercel-internals/builder-orchestration@1.2.0
  - @vercel-internals/runtimes@1.2.14
  - @vercel-internals/types@3.0.45
  - @vercel-internals/service-topology@1.0.39

## 1.4.0

### Minor Changes

- b369c53: Report runtime mismatch for root-level middleware.
- f64d637: Add `image` to `services.<name>` and `daemons.<name>` in `vercel.json` to run a prebuilt Vercel Container Registry image instead of building one. An image without a tag or digest runs `:latest`, written explicitly into the Build Output; a tag, a digest, or both are kept as written. An image service or daemon needs no `root` or `entrypoint`, can't set build settings or `functions`, and runs its image even when a Dockerfile is in the same folder. `vercel dev` pulls an image service's image. When the pull fails, it runs a local copy with a warning; with no local copy, it fails and asks you to run `vercel vcr login docker` when the pull isn't authorized.

### Patch Changes

- 5bb1bbf: Schedules with an `entrypoint` accept `bindings` to services in the same deployment, like daemons.
- Updated dependencies [b369c53]
- Updated dependencies [7ee1d5b]
- Updated dependencies [19b1c0c]
- Updated dependencies [34b0b74]
- Updated dependencies [6367e77]
- Updated dependencies [5bb1bbf]
- Updated dependencies [f64d637]
- Updated dependencies [1333f3e]
  - @vercel/fs-detectors@7.13.0
  - @vercel/frameworks@3.35.1
  - @vercel/client@18.12.5
  - @vercel/build-utils@15.6.0
  - @vercel-internals/builder-orchestration@1.1.0
  - @vercel-internals/service-topology@1.0.38
  - @vercel-internals/runtimes@1.2.13
  - @vercel-internals/types@3.0.44

## 1.3.3

### Patch Changes

- a35a659: A schedule whose `entrypoint` has no `run` must set `runtime`: `"python"` for a module path, such as `"jobs": { "root": "jobs", "entrypoint": "tasks", "runtime": "python" }`, or `"node"` for a `.js`, `.mjs`, `.ts`, `.mts` or `.cts` file, such as `"jobs": { "root": "jobs", "entrypoint": "cleanup.ts", "runtime": "node" }`. The build no longer guesses the runtime from the entrypoint. `runtime` is rejected with `run` or without `entrypoint`.
- Updated dependencies [200bff2]
- Updated dependencies [a35a659]
- Updated dependencies [88289f2]
  - @vercel-internals/builder-orchestration@1.0.40
  - @vercel/build-utils@15.5.0
  - @vercel-internals/runtimes@1.2.12
  - @vercel/fs-detectors@7.12.4
  - @vercel-internals/types@3.0.43
  - @vercel/client@18.12.4
  - @vercel-internals/service-topology@1.0.37

## 1.3.2

### Patch Changes

- Updated dependencies [f32d550]
  - @vercel/build-utils@15.4.2
  - @vercel-internals/builder-orchestration@1.0.39
  - @vercel-internals/runtimes@1.2.11
  - @vercel-internals/types@3.0.42
  - @vercel/client@18.12.3
  - @vercel/fs-detectors@7.12.3
  - @vercel-internals/service-topology@1.0.36

## 1.3.1

### Patch Changes

- 5101269: Emit package manifests for daemon builds.
- 9d50eb8: Run JavaScript and TypeScript schedules from a file's default export. A schedule whose `entrypoint` is a `.js`, `.mjs`, `.ts`, `.mts` or `.cts` file, such as `"jobs": { "root": "jobs", "entrypoint": "cleanup.ts" }`, builds as a `@vercel/backends` service named after the schedule, in its `root`. The file's `export const config` sets the `schedule`, `timezone`, `jitter`, `maxDuration` and `regions`, and the schedule is named `<service>.<file name>`, or `<service>.<name>` when `config` sets `name`. Each firing calls the default export with the schedule's metadata. An app build that picks a schedule's entrypoint, such as `server.ts` with the Node preset, fails. Node.js schedules are experimental: the build requires the environment variable `VERCEL_EXPERIMENTAL_NODE_SCHEDULES=1`.
- 160d952: Run Python schedules in-process from the `@schedule` handlers a module declares. A schedule whose `entrypoint` is a Python module path, such as `"jobs": { "root": "jobs", "entrypoint": "tasks" }`, builds as a service named after the schedule, in its `root` like a command schedule. The build imports the module and creates a schedule for each `@schedule`, named `<service>.<schedule name>`, with its cron, timezone, and jitter. A schedule can set the `max_duration` and `regions` of its function. Schedules with the same settings share a function, which runs the handler of the schedule that each firing names: `schedules` for schedules that set none, and a name from the settings for each other combination, such as `schedules-fra1-15m`. A module entrypoint rejects `schedule`, `timezone`, and `jitter`. Python schedules are experimental: the build requires the environment variable `VERCEL_EXPERIMENTAL_PYTHON_SCHEDULES=1`.

  `@vercel/build-utils` builders can return `schedules` from `build`.

- Updated dependencies [5101269]
- Updated dependencies [a977384]
- Updated dependencies [9d50eb8]
- Updated dependencies [160d952]
  - @vercel/build-utils@15.4.1
  - @vercel-internals/types@3.0.41
  - @vercel-internals/runtimes@1.2.10
  - @vercel/fs-detectors@7.12.2
  - @vercel-internals/builder-orchestration@1.0.38
  - @vercel/client@18.12.2
  - @vercel-internals/service-topology@1.0.35

## 1.3.0

### Minor Changes

- 598ca10: Rename `command` to `run` in `vercel.json` schedules. `run` takes the same argument array and has the same rules: it requires a Dockerfile or Containerfile `entrypoint` and a `root`. `command` is no longer accepted. The container builder now passes a schedule's `run` command to the dispatcher as `VERCEL_SCHEDULE_RUN_COMMAND` instead of `VERCEL_SCHEDULE_COMMAND`.

### Patch Changes

- 35cdb23: Pin the Go 0.4.0, Ruby 0.4.0 and Rust 0.5.0 buildpacks, and pass them the configured install and build commands as `VERCEL_INSTALL_COMMAND` and `VERCEL_BUILD_COMMAND`. The install command adds to the buildpack's own dependency install (for Ruby it runs after `bundle install`), and the build command replaces the buildpack's own build. A build command that used to be ignored now runs: for Go it must write the executable to `$VERCEL_OUTPUT_FILE`, for Rust either that or a `cargo build --release` the buildpack picks up, so projects with another build command should update it; for Ruby it replaces the Rails asset build. Daemons never receive them, and buildpack builds never receive the monorepo manager's default commands. For projects with a source config file such as `vercel.ts`, `vercel build` also runs the install command on the host to compile the config, so it should be safe to run twice. The project's build env can no longer set `VERCEL_INSTALL_COMMAND`, `VERCEL_BUILD_COMMAND`, or `VERCEL_OUTPUT_FILE` for a buildpack.
- 4a4ac86: With `VERCEL_EXPERIMENTAL_BUILD_CONCURRENCY`, uv workspaces declared with any TOML syntax, and vlt workspaces, are now recognized as shared install scopes, so their services' builds no longer run alongside each other's installs. `readConfigFile()` accepts a `silent` option to skip logging files it can't parse.
- d92b1fb: Remove schedule entrypoints that run a `.py` or JavaScript file as a script per firing. A schedule with an `entrypoint` now requires `run`, and runs as a command schedule. `vercel dev` warns about command schedules and runs the rest of the project, instead of failing.

  `@vercel/build-utils` no longer exports `getScheduleFunctionPath`, `ScheduleFunctionBuildConfig`, or `ScheduleFunctionEntrypoint`.

- f999365: With `VERCEL_EXPERIMENTAL_BUILD_CONCURRENCY`, services that share a Yarn or Bun workspace now also install their dependencies once up front and then build concurrently. A Yarn Classic workspace keeps per-service installs when a root install could run different lifecycle scripts than installing from each service: Yarn Classic runs `prepare` and `prepublish` only for the package it installs from, and once dependencies are up to date it also skips the install hooks (and `binding.gyp` builds) of every other package. It also keeps them when a `.yarnrc` sets `--focus`, which Yarn Classic refuses at the workspace root.
- 9992636: With `VERCEL_EXPERIMENTAL_BUILD_CONCURRENCY`, Python services that are members of one uv workspace now build concurrently, each into its own environment. When the workspace has no committed `uv.lock`, the first service locks the workspace and the others start once it has, unless a service's build backend supplies its dependencies (`project.dynamic`), which may then hide a local package. A workspace where any service uses a custom install command or install script, runs uv in its build command or build script, installs a package from a local directory such as a shared workspace library, or is built by a backend that can request build requirements of its own (anything but `uv_build`, `flit_core`, or `hatchling` without hooks), keeps building its services one at a time.
- Updated dependencies [4623010]
- Updated dependencies [4a4ac86]
- Updated dependencies [d92b1fb]
- Updated dependencies [598ca10]
- Updated dependencies [fe496d2]
  - @vercel-internals/types@3.0.40
  - @vercel/client@18.12.1
  - @vercel/build-utils@15.4.0
  - @vercel-internals/builder-orchestration@1.0.37
  - @vercel-internals/runtimes@1.2.9
  - @vercel/fs-detectors@7.12.1
  - @vercel-internals/service-topology@1.0.34

## 1.2.4

### Patch Changes

- 48981b9: With `VERCEL_EXPERIMENTAL_BUILD_CONCURRENCY`, a build that reuses another build's dependency install no longer runs while a different install in the same workspace rewrites those dependencies. The build log now also says how many builds can run at a time, so builds that end up running one after another are easy to spot.
- c8cc152: With `VERCEL_EXPERIMENTAL_BUILD_CONCURRENCY`, services that share an npm workspace now also install their dependencies once up front and then build concurrently, unless npm is configured to install only some of the workspaces.
- 3419cb2: With `VERCEL_EXPERIMENTAL_BUILD_CONCURRENCY`, services that share a pnpm workspace now install their dependencies once up front and then build concurrently, instead of waiting for each other's builds to finish.
- Updated dependencies [6a06858]
- Updated dependencies [e0f6b91]
  - @vercel-internals/types@3.0.39

## 1.2.3

### Patch Changes

- 3388a38: A command schedule's function is named after the schedule, so its invocations show as `/<name>` in runtime logs instead of `/container`.
  - @vercel-internals/types@3.0.38

## 1.2.2

### Patch Changes

- b8a0132: A project whose only workloads are a daemon or command schedule rooted at the project root now builds without static files, instead of failing because the static build would publish the workload's sources. If `outputDirectory` is set but missing or empty, the build fails with an error that names it.
- Updated dependencies [112700d]
  - @vercel/client@18.12.0
  - @vercel-internals/builder-orchestration@1.0.36

## 1.2.1

### Patch Changes

- f9ab751: A daemon builds with its `root` as the work path, like a service. A `root` that is missing or isn't a directory now fails with a configuration error before the image build, and a `builds` entry that sets `config.daemon` now fails instead of building an image that's never deployed.

## 1.2.0

### Minor Changes

- e29c83e: Container services and daemons can build one stage of a multi-stage Dockerfile by naming it after `#` in `entrypoint`, like `Dockerfile#worker` (`docker build --target worker`), so several of them can share one Dockerfile. Command schedules accept the same `entrypoint` form.

### Patch Changes

- a995013: Build Dockerfile command schedules as private container services rooted at the schedule's `root`, using existing schedule triggers and Build Output API targets. The service root is the schedule image's build context. Reject top-level `functions` keys that name a command schedule's Dockerfile, and exclude service files from unused-function matching. Keep command schedule sources out of static output like daemon sources, through a new `servicesContext` build meta field. `createStaticPublishFilter` replaces `createDaemonStaticFileFilter` and reads both fields from `meta`. Reject schedule roots and Dockerfiles that resolve outside the project.
- c32a5a9: Detect the Container preset on a first deployment even when a daemon builds from the root Dockerfile. A project with a root Dockerfile now deploys it as the app, and a daemon that uses the same Dockerfile runs next to it with its own `command`.
- c80cb17: A command schedule `root` can now point above the project root directory, such as `../..` in a monorepo, like a daemon `root`. Paths outside the repository are still rejected.
- a7f771b: Prevent a static service from publishing other services' source files. Static publishing now skips files under the roots of the project's other services, for example a backend at `server/` when a static service publishes `.`, and warns which service roots were skipped. Publishing a directory that is another service's root fails the build with `INVALID_SERVICE_ROOT`, asking to set `outputDirectory`.
- 8bf649b: Add tracing spans to the `writeBuildResult` step for builders that return a build output directory, so that the time to merge or clean the build output is visible.
- Updated dependencies [a995013]
- Updated dependencies [e29c83e]
- Updated dependencies [1e40241]
- Updated dependencies [e9320e2]
- Updated dependencies [ffeca14]
- Updated dependencies [a7f771b]
- Updated dependencies [8bf649b]
  - @vercel-internals/builder-orchestration@1.0.35
  - @vercel/build-utils@15.3.0
  - @vercel/fs-detectors@7.12.0
  - @vercel/client@18.11.2
  - @vercel-internals/runtimes@1.2.8
  - @vercel-internals/types@3.0.37
  - @vercel-internals/service-topology@1.0.33

## 1.1.3

### Patch Changes

- @vercel/fs-detectors@7.11.5
- @vercel-internals/types@3.0.36
- @vercel-internals/builder-orchestration@1.0.34
- @vercel-internals/service-topology@1.0.32

## 1.1.2

### Patch Changes

- 8e49a01: Record each build's workspace in deploy-manifest.json.
- Updated dependencies [8e49a01]
  - @vercel/build-utils@15.2.1
  - @vercel-internals/builder-orchestration@1.0.33
  - @vercel-internals/runtimes@1.2.7
  - @vercel-internals/types@3.0.35
  - @vercel/client@18.11.1
  - @vercel/fs-detectors@7.11.4
  - @vercel-internals/service-topology@1.0.31

## 1.1.1

### Patch Changes

- Updated dependencies [dc2c86d]
- Updated dependencies [dc2c86d]
- Updated dependencies [dc2c86d]
- Updated dependencies [cd2647b]
  - @vercel/client@18.11.0
  - @vercel/build-utils@15.2.0
  - @vercel-internals/builder-orchestration@1.0.32
  - @vercel-internals/types@3.0.34
  - @vercel-internals/runtimes@1.2.6
  - @vercel/fs-detectors@7.11.3
  - @vercel-internals/service-topology@1.0.30

## 1.1.0

### Minor Changes

- 0229a58: Build top-level `daemons` without `VERCEL_ENABLE_DAEMONS_BOA=1`. Daemons are available to every team, so `vercel build` always builds them and always records the daemon inventory in `config.json`.

### Patch Changes

- 11a7991: Record service and daemon counts, build concurrency, and per-build timing totals on the `vc.doBuild` span, and the service name, runtime, and kind on each service or daemon `vc.builder` span. Spans now expose their duration once stopped.
- Updated dependencies [1a8615b]
- Updated dependencies [11a7991]
  - @vercel/routing-utils@6.6.1
  - @vercel/build-utils@15.1.1
  - @vercel-internals/types@3.0.33
  - @vercel/client@18.10.1
  - @vercel/frameworks@3.35.0
  - @vercel/fs-detectors@7.11.2
  - @vercel-internals/builder-orchestration@1.0.31
  - @vercel-internals/runtimes@1.2.5
  - @vercel-internals/service-topology@1.0.29

## 1.0.33

### Patch Changes

- 5f55ccc: Add an experimental Buildah image store cache, enabled with `VERCEL_BUILDAH_STORE_CACHE=1`, so builds reuse images and layers from earlier deployments. Concurrent service builds share one `--source-date-epoch` per deployment so their layers stay reusable. `@vercel/build-utils` now exports `resolveBuildConcurrency()`.
- 3407063: `vercel build` now reads a Next.js custom `deploymentId` from `routes-manifest.json` in the configured Output Directory, not only `<root>/.next`, so monorepo and custom `distDir` layouts register it.
- Updated dependencies [5f55ccc]
- Updated dependencies [d0629bd]
  - @vercel/build-utils@15.1.0
  - @vercel/client@18.10.0
  - @vercel-internals/builder-orchestration@1.0.30
  - @vercel-internals/runtimes@1.2.4
  - @vercel-internals/types@3.0.32
  - @vercel/fs-detectors@7.11.1
  - @vercel-internals/service-topology@1.0.28

## 1.0.32

### Patch Changes

- 2f0edaf: Report the runtime preset for services without a framework.
- Updated dependencies [2f0edaf]
- Updated dependencies [c424ce6]
  - @vercel-internals/runtimes@1.2.3
  - @vercel/build-utils@15.0.2
  - @vercel/fs-detectors@7.11.0
  - @vercel-internals/builder-orchestration@1.0.29
  - @vercel-internals/types@3.0.31
  - @vercel/client@18.9.3
  - @vercel-internals/service-topology@1.0.27

## 1.0.31

### Patch Changes

- Updated dependencies [1a379a3]
  - @vercel/build-utils@15.0.1
  - @vercel-internals/builder-orchestration@1.0.28
  - @vercel-internals/runtimes@1.2.2
  - @vercel-internals/types@3.0.30
  - @vercel/client@18.9.2
  - @vercel/fs-detectors@7.10.2
  - @vercel-internals/service-topology@1.0.26

## 1.0.30

### Patch Changes

- Updated dependencies [9e445b9]
- Updated dependencies [9b1b587]
- Updated dependencies [fec2df1]
- Updated dependencies [d123652]
  - @vercel/fs-detectors@7.10.1
  - @vercel/build-utils@15.0.0
  - @vercel-internals/types@3.0.29
  - @vercel-internals/builder-orchestration@1.0.27
  - @vercel-internals/service-topology@1.0.25
  - @vercel-internals/runtimes@1.2.1
  - @vercel/client@18.9.1

## 1.0.29

### Patch Changes

- a4d7467: Update `@vercel/prepare-flags-definitions` to 0.6.1.
- Updated dependencies [9abaa6d]
- Updated dependencies [179d4ab]
- Updated dependencies [787f498]
- Updated dependencies [d39dd61]
- Updated dependencies [5aa1b58]
  - @vercel/build-utils@14.23.0
  - @vercel-internals/runtimes@1.2.0
  - @vercel/fs-detectors@7.10.0
  - @vercel/client@18.9.0
  - @vercel-internals/builder-orchestration@1.0.26
  - @vercel-internals/types@3.0.28
  - @vercel-internals/service-topology@1.0.24

## 1.0.28

### Patch Changes

- @vercel/fs-detectors@7.9.12
- @vercel-internals/builder-orchestration@1.0.25
- @vercel-internals/service-topology@1.0.23

## 1.0.27

### Patch Changes

- 76c6c54: A daemon `root` can now point above the project root directory, such as `../..` in a monorepo, when the files are in the build. Paths outside the repository are still rejected.
- a19979c: Use Vercel Flags project activation metadata to detect when to embed flag definitions, including builds without installed SDK packages. Preserve explicit embedding overrides and existing SDK detection for projects without activation metadata.
- Updated dependencies [a19979c]
- Updated dependencies [a2e9f5d]
- Updated dependencies [e8d5551]
  - @vercel/build-utils@14.22.0
  - @vercel/fs-detectors@7.9.11
  - @vercel-internals/types@3.0.27
  - @vercel-internals/builder-orchestration@1.0.24
  - @vercel-internals/runtimes@1.1.19
  - @vercel/client@18.8.8
  - @vercel-internals/service-topology@1.0.22

## 1.0.26

### Patch Changes

- Updated dependencies [bb42e81]
  - @vercel/build-utils@14.21.3
  - @vercel-internals/builder-orchestration@1.0.23
  - @vercel-internals/runtimes@1.1.18
  - @vercel-internals/types@3.0.26
  - @vercel/client@18.8.7
  - @vercel/fs-detectors@7.9.10
  - @vercel-internals/service-topology@1.0.21

## 1.0.25

### Patch Changes

- Updated dependencies [cd68435]
  - @vercel/build-utils@14.21.2
  - @vercel-internals/builder-orchestration@1.0.22
  - @vercel-internals/runtimes@1.1.17
  - @vercel-internals/types@3.0.25
  - @vercel/client@18.8.6
  - @vercel/fs-detectors@7.9.9
  - @vercel-internals/service-topology@1.0.20

## 1.0.24

### Patch Changes

- Updated dependencies [72b1b84]
  - @vercel/client@18.8.5
  - @vercel-internals/builder-orchestration@1.0.21

## 1.0.23

### Patch Changes

- Updated dependencies [dad675d]
- Updated dependencies [1336097]
  - @vercel-internals/types@3.0.24
  - @vercel/build-utils@14.21.1
  - @vercel/fs-detectors@7.9.8
  - @vercel-internals/builder-orchestration@1.0.20
  - @vercel-internals/runtimes@1.1.16
  - @vercel/client@18.8.4
  - @vercel-internals/service-topology@1.0.19

## 1.0.22

### Patch Changes

- Updated dependencies [24a7e04]
- Updated dependencies [7e396f7]
- Updated dependencies [da51924]
- Updated dependencies [8845006]
  - @vercel/build-utils@14.21.0
  - @vercel-internals/service-topology@1.0.18
  - @vercel/fs-detectors@7.9.7
  - @vercel-internals/builder-orchestration@1.0.19
  - @vercel-internals/runtimes@1.1.15
  - @vercel-internals/types@3.0.23
  - @vercel/client@18.8.3

## 1.0.21

### Patch Changes

- Updated dependencies [0d62534]
- Updated dependencies [42cc083]
  - @vercel/fs-detectors@7.9.6
  - @vercel-internals/service-topology@1.0.17
  - @vercel/build-utils@14.20.1
  - @vercel-internals/builder-orchestration@1.0.18
  - @vercel-internals/runtimes@1.1.14
  - @vercel-internals/types@3.0.22
  - @vercel/client@18.8.2

## 1.0.20

### Patch Changes

- 7431c35: Add stable diagnostics for uncoded build failures and report `vercel build` error codes in telemetry. Preserve existing upstream error codes and non-interactive output fields.
- Updated dependencies [76b6025]
- Updated dependencies [e041037]
  - @vercel/client@18.8.1
  - @vercel/build-utils@14.20.0
  - @vercel-internals/builder-orchestration@1.0.17
  - @vercel-internals/runtimes@1.1.13
  - @vercel-internals/types@3.0.21
  - @vercel/fs-detectors@7.9.5
  - @vercel-internals/service-topology@1.0.16

## 1.0.19

### Patch Changes

- 22591c7: `vercel build` now includes `schedules` from a builder's own Build Output `config.json`, such as a framework that maps its scheduled tasks to Vercel Schedules, alongside `vercel.json` schedules. A schedule name defined in more than one place fails the build.

## 1.0.18

### Patch Changes

- Updated dependencies [e58b37a]
  - @vercel/build-utils@14.19.0
  - @vercel/client@18.8.0
  - @vercel-internals/builder-orchestration@1.0.16
  - @vercel-internals/runtimes@1.1.12
  - @vercel-internals/types@3.0.20
  - @vercel/fs-detectors@7.9.4
  - @vercel-internals/service-topology@1.0.15

## 1.0.17

### Patch Changes

- 8ac5320: Add an experimental workspace-scoped install path for Node builds to avoid installing unrelated monorepo workspaces.
- Updated dependencies [800d820]
- Updated dependencies [94f6cea]
- Updated dependencies [3eeaad5]
- Updated dependencies [8ac5320]
  - @vercel/client@18.7.0
  - @vercel/build-utils@14.18.0
  - @vercel/fs-detectors@7.9.3
  - @vercel-internals/builder-orchestration@1.0.15
  - @vercel-internals/runtimes@1.1.11
  - @vercel-internals/types@3.0.19
  - @vercel-internals/service-topology@1.0.14

## 1.0.16

### Patch Changes

- 28a7ab7: Build top-level `daemons` when `VERCEL_ENABLE_DAEMONS_BOA=1`: `vercel build` builds the project as usual, pushes each daemon's Dockerfile image, and writes a Build Output API descriptor to `daemons/<name>/.vc-config.json`.
- 28a7ab7: Prevent static deployments from accidentally publishing daemon source files. Both static builders skip nested daemon roots with a warning and reject publishing a directory that is itself a daemon root. Build scripts can still deliberately publish files through a separate output directory.
- Updated dependencies [28a7ab7]
- Updated dependencies [28a7ab7]
  - @vercel/build-utils@14.17.0
  - @vercel-internals/builder-orchestration@1.0.14
  - @vercel-internals/runtimes@1.1.10
  - @vercel-internals/types@3.0.18
  - @vercel/client@18.6.2
  - @vercel/fs-detectors@7.9.2
  - @vercel-internals/service-topology@1.0.13

## 1.0.15

### Patch Changes

- Updated dependencies [20c5940]
  - @vercel/build-utils@14.16.0
  - @vercel/client@18.6.1
  - @vercel-internals/builder-orchestration@1.0.13
  - @vercel-internals/runtimes@1.1.9
  - @vercel-internals/types@3.0.17
  - @vercel/fs-detectors@7.9.1
  - @vercel-internals/service-topology@1.0.12

## 1.0.14

### Patch Changes

- a7ef28c: Accept a top-level `daemons` field in `vercel.json`. `vercel dev` warns that it doesn't run daemons, and `vercel build` doesn't build them yet.
- 1f558d0: `vercel dev` runs schedules that target an `entrypoint`. It plans them into the same functions `vercel build` does, such as `_vercel/schedules/default`, registers each one with the local scheduler, and builds it with the entrypoint's builder. Schedule functions are only invoked by the scheduler, never by a public URL. Projects with services still reject schedule entrypoints in `vercel dev`.
- Updated dependencies [a7ef28c]
- Updated dependencies [1f558d0]
- Updated dependencies [b0c985b]
- Updated dependencies [5772e9e]
  - @vercel/build-utils@14.15.0
  - @vercel/client@18.6.0
  - @vercel-internals/runtimes@1.1.8
  - @vercel/fs-detectors@7.9.0
  - @vercel-internals/builder-orchestration@1.0.12
  - @vercel-internals/types@3.0.16
  - @vercel-internals/service-topology@1.0.11

## 1.0.13

### Patch Changes

- Updated dependencies [deb48cd]
  - @vercel/build-utils@14.14.0
  - @vercel/client@18.5.0
  - @vercel-internals/builder-orchestration@1.0.11
  - @vercel-internals/runtimes@1.1.7
  - @vercel-internals/types@3.0.15
  - @vercel/fs-detectors@7.8.1
  - @vercel-internals/service-topology@1.0.10

## 1.0.12

### Patch Changes

- Updated dependencies [86268cb]
  - @vercel/client@18.4.8
  - @vercel-internals/builder-orchestration@1.0.10

## 1.0.11

### Patch Changes

- Updated dependencies [3520d5c]
- Updated dependencies [ff3d2f7]
  - @vercel/frameworks@3.35.0
  - @vercel/fs-detectors@7.8.0
  - @vercel/build-utils@14.13.2
  - @vercel-internals/builder-orchestration@1.0.9
  - @vercel-internals/runtimes@1.1.6
  - @vercel-internals/service-topology@1.0.9
  - @vercel-internals/types@3.0.14
  - @vercel/client@18.4.7

## 1.0.10

### Patch Changes

- 5082546: Build Python schedule entrypoints. A `.py` entrypoint such as `jobs/nightly.py` runs as a script once per firing in a private function under `_vercel/schedules/`. Entrypoints with the same `functions` config share one function, which runs the script for the dispatched schedule name, so the project's dependencies are bundled once per distinct config instead of once per script. Entrypoints without `functions` config share `_vercel/schedules/default`; the others' function is named after the `functions` patterns their config came from, such as `_vercel/schedules/jobs/report`. Schedule names must be unique within a shared function.

  Declared schedule entrypoints are not served as static files, but other files follow the normal static rules. When a project with Python schedule entrypoints publishes other `.py` files from its root, through the zero-config static fallback or `outputDirectory: "."`, `vercel build` now warns and lists them.

  Add `findMatchingFunction` to `@vercel/build-utils`, which returns the `functions` entry that applies to a function.

- Updated dependencies [5082546]
  - @vercel-internals/runtimes@1.1.5
  - @vercel/build-utils@14.13.1
  - @vercel/fs-detectors@7.7.3
  - @vercel-internals/builder-orchestration@1.0.8
  - @vercel-internals/types@3.0.13
  - @vercel/client@18.4.6
  - @vercel-internals/service-topology@1.0.8

## 1.0.9

### Patch Changes

- Updated dependencies [34b2c8e]
  - @vercel/build-utils@14.13.0
  - @vercel-internals/builder-orchestration@1.0.7
  - @vercel-internals/runtimes@1.1.4
  - @vercel-internals/types@3.0.12
  - @vercel/client@18.4.5
  - @vercel/fs-detectors@7.7.2
  - @vercel-internals/service-topology@1.0.7

## 1.0.8

### Patch Changes

- Updated dependencies [693a289]
  - @vercel-internals/types@3.0.11

## 1.0.7

### Patch Changes

- Updated dependencies [1cfef7b]
- Updated dependencies [6e68e60]
  - @vercel-internals/types@3.0.10
  - @vercel/build-utils@14.12.0
  - @vercel-internals/builder-orchestration@1.0.6
  - @vercel-internals/runtimes@1.1.3
  - @vercel/client@18.4.4
  - @vercel/fs-detectors@7.7.1
  - @vercel-internals/service-topology@1.0.6

## 1.0.6

### Patch Changes

- 7eb63c0: Accept runtime-specific schedule entrypoints and provide build plumbing for lowering dedicated entrypoints to function targets. All schedule entrypoints must use one runtime, including for static frameworks and `framework: null`. Entrypoints must also match the runtime of frameworks that own one (Next.js, FastAPI, Express). The builder contract still supports multiple entrypoints per function for future runtimes.
- Updated dependencies [888f59e]
- Updated dependencies [2a134f6]
- Updated dependencies [0d38103]
- Updated dependencies [7eb63c0]
  - @vercel/build-utils@14.11.0
  - @vercel/fs-detectors@7.7.0
  - @vercel-internals/builder-orchestration@1.0.5
  - @vercel-internals/runtimes@1.1.2
  - @vercel/client@18.4.3
  - @vercel-internals/types@3.0.9
  - @vercel-internals/service-topology@1.0.5

## 1.0.5

### Patch Changes

- Updated dependencies [a20c274]
  - @vercel/fs-detectors@7.6.2
  - @vercel-internals/builder-orchestration@1.0.4
  - @vercel-internals/service-topology@1.0.4

## 1.0.4

### Patch Changes

- Updated dependencies [53a6086]
  - @vercel/build-utils@14.10.2
  - @vercel-internals/builder-orchestration@1.0.3
  - @vercel-internals/runtimes@1.1.1
  - @vercel-internals/types@3.0.8
  - @vercel/client@18.4.2
  - @vercel/fs-detectors@7.6.1
  - @vercel-internals/service-topology@1.0.3

## 1.0.3

### Patch Changes

- @vercel-internals/types@3.0.7

## 1.0.2

### Patch Changes

- Updated dependencies [360ffab]
  - @vercel-internals/runtimes@1.1.0
  - @vercel/fs-detectors@7.6.0
  - @vercel-internals/builder-orchestration@1.0.2
  - @vercel-internals/service-topology@1.0.2

## 1.0.1

### Patch Changes

- Updated dependencies [e22e20f]
  - @vercel/fs-detectors@7.5.0
  - @vercel-internals/builder-orchestration@1.0.1
  - @vercel-internals/service-topology@1.0.1
