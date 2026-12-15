# @vercel-internals/runtimes

## 1.2.22

### Patch Changes

- Updated dependencies [22e53a8]
- Updated dependencies [75c70c6]
  - @vercel/build-utils@15.14.0

## 1.2.21

### Patch Changes

- Updated dependencies [a5dd3aa]
- Updated dependencies [dcc9399]
  - @vercel/build-utils@15.13.0

## 1.2.20

### Patch Changes

- Updated dependencies [9e9c9e6]
  - @vercel/build-utils@15.12.1
  - @vercel/frameworks@3.35.2

## 1.2.19

### Patch Changes

- Updated dependencies [247d749]
- Updated dependencies [ffcf491]
  - @vercel/build-utils@15.12.0

## 1.2.18

### Patch Changes

- Updated dependencies [683841a]
  - @vercel/build-utils@15.11.0

## 1.2.17

### Patch Changes

- Updated dependencies [be58945]
- Updated dependencies [bfbd4ee]
- Updated dependencies [b0e7468]
  - @vercel/build-utils@15.10.0

## 1.2.16

### Patch Changes

- Updated dependencies [d4d8d04]
  - @vercel/build-utils@15.9.0

## 1.2.15

### Patch Changes

- Updated dependencies [a2c81d5]
- Updated dependencies [fe950dd]
  - @vercel/build-utils@15.8.0

## 1.2.14

### Patch Changes

- Updated dependencies [4f832e2]
- Updated dependencies [04322ca]
  - @vercel/build-utils@15.7.0

## 1.2.13

### Patch Changes

- Updated dependencies [7ee1d5b]
- Updated dependencies [5bb1bbf]
- Updated dependencies [f64d637]
  - @vercel/frameworks@3.35.1
  - @vercel/build-utils@15.6.0

## 1.2.12

### Patch Changes

- a35a659: A schedule whose `entrypoint` has no `run` must set `runtime`: `"python"` for a module path, such as `"jobs": { "root": "jobs", "entrypoint": "tasks", "runtime": "python" }`, or `"node"` for a `.js`, `.mjs`, `.ts`, `.mts` or `.cts` file, such as `"jobs": { "root": "jobs", "entrypoint": "cleanup.ts", "runtime": "node" }`. The build no longer guesses the runtime from the entrypoint. `runtime` is rejected with `run` or without `entrypoint`.
- Updated dependencies [200bff2]
- Updated dependencies [a35a659]
- Updated dependencies [88289f2]
  - @vercel/build-utils@15.5.0

## 1.2.11

### Patch Changes

- Updated dependencies [f32d550]
  - @vercel/build-utils@15.4.2

## 1.2.10

### Patch Changes

- 9d50eb8: Run JavaScript and TypeScript schedules from a file's default export. A schedule whose `entrypoint` is a `.js`, `.mjs`, `.ts`, `.mts` or `.cts` file, such as `"jobs": { "root": "jobs", "entrypoint": "cleanup.ts" }`, builds as a `@vercel/backends` service named after the schedule, in its `root`. The file's `export const config` sets the `schedule`, `timezone`, `jitter`, `maxDuration` and `regions`, and the schedule is named `<service>.<file name>`, or `<service>.<name>` when `config` sets `name`. Each firing calls the default export with the schedule's metadata. An app build that picks a schedule's entrypoint, such as `server.ts` with the Node preset, fails. Node.js schedules are experimental: the build requires the environment variable `VERCEL_EXPERIMENTAL_NODE_SCHEDULES=1`.
- 160d952: Run Python schedules in-process from the `@schedule` handlers a module declares. A schedule whose `entrypoint` is a Python module path, such as `"jobs": { "root": "jobs", "entrypoint": "tasks" }`, builds as a service named after the schedule, in its `root` like a command schedule. The build imports the module and creates a schedule for each `@schedule`, named `<service>.<schedule name>`, with its cron, timezone, and jitter. A schedule can set the `max_duration` and `regions` of its function. Schedules with the same settings share a function, which runs the handler of the schedule that each firing names: `schedules` for schedules that set none, and a name from the settings for each other combination, such as `schedules-fra1-15m`. A module entrypoint rejects `schedule`, `timezone`, and `jitter`. Python schedules are experimental: the build requires the environment variable `VERCEL_EXPERIMENTAL_PYTHON_SCHEDULES=1`.

  `@vercel/build-utils` builders can return `schedules` from `build`.

- Updated dependencies [5101269]
- Updated dependencies [9d50eb8]
- Updated dependencies [160d952]
  - @vercel/build-utils@15.4.1

## 1.2.9

### Patch Changes

- d92b1fb: Remove schedule entrypoints that run a `.py` or JavaScript file as a script per firing. A schedule with an `entrypoint` now requires `run`, and runs as a command schedule. `vercel dev` warns about command schedules and runs the rest of the project, instead of failing.

  `@vercel/build-utils` no longer exports `getScheduleFunctionPath`, `ScheduleFunctionBuildConfig`, or `ScheduleFunctionEntrypoint`.

- Updated dependencies [4a4ac86]
- Updated dependencies [d92b1fb]
- Updated dependencies [598ca10]
  - @vercel/build-utils@15.4.0

## 1.2.8

### Patch Changes

- Updated dependencies [a995013]
- Updated dependencies [e29c83e]
- Updated dependencies [e9320e2]
- Updated dependencies [ffeca14]
- Updated dependencies [a7f771b]
  - @vercel/build-utils@15.3.0

## 1.2.7

### Patch Changes

- Updated dependencies [8e49a01]
  - @vercel/build-utils@15.2.1

## 1.2.6

### Patch Changes

- Updated dependencies [cd2647b]
  - @vercel/build-utils@15.2.0

## 1.2.5

### Patch Changes

- Updated dependencies [11a7991]
  - @vercel/build-utils@15.1.1
  - @vercel/frameworks@3.35.0

## 1.2.4

### Patch Changes

- Updated dependencies [5f55ccc]
- Updated dependencies [d0629bd]
  - @vercel/build-utils@15.1.0

## 1.2.3

### Patch Changes

- 2f0edaf: Report the runtime preset for services without a framework.
- Updated dependencies [2f0edaf]
  - @vercel/build-utils@15.0.2

## 1.2.2

### Patch Changes

- Updated dependencies [1a379a3]
  - @vercel/build-utils@15.0.1

## 1.2.1

### Patch Changes

- Updated dependencies [9b1b587]
- Updated dependencies [fec2df1]
- Updated dependencies [d123652]
  - @vercel/build-utils@15.0.0

## 1.2.0

### Minor Changes

- 787f498: Report proxy runtime mismatch before framework conflict.

### Patch Changes

- Updated dependencies [9abaa6d]
- Updated dependencies [179d4ab]
- Updated dependencies [d39dd61]
- Updated dependencies [5aa1b58]
  - @vercel/build-utils@14.23.0

## 1.1.19

### Patch Changes

- Updated dependencies [a19979c]
- Updated dependencies [a2e9f5d]
  - @vercel/build-utils@14.22.0

## 1.1.18

### Patch Changes

- Updated dependencies [bb42e81]
  - @vercel/build-utils@14.21.3

## 1.1.17

### Patch Changes

- Updated dependencies [cd68435]
  - @vercel/build-utils@14.21.2

## 1.1.16

### Patch Changes

- Updated dependencies [1336097]
  - @vercel/build-utils@14.21.1

## 1.1.15

### Patch Changes

- Updated dependencies [24a7e04]
- Updated dependencies [7e396f7]
  - @vercel/build-utils@14.21.0

## 1.1.14

### Patch Changes

- Updated dependencies [42cc083]
  - @vercel/build-utils@14.20.1

## 1.1.13

### Patch Changes

- Updated dependencies [e041037]
  - @vercel/build-utils@14.20.0

## 1.1.12

### Patch Changes

- Updated dependencies [e58b37a]
  - @vercel/build-utils@14.19.0

## 1.1.11

### Patch Changes

- Updated dependencies [94f6cea]
- Updated dependencies [3eeaad5]
- Updated dependencies [8ac5320]
  - @vercel/build-utils@14.18.0

## 1.1.10

### Patch Changes

- Updated dependencies [28a7ab7]
- Updated dependencies [28a7ab7]
  - @vercel/build-utils@14.17.0

## 1.1.9

### Patch Changes

- Updated dependencies [20c5940]
  - @vercel/build-utils@14.16.0

## 1.1.8

### Patch Changes

- 1f558d0: `vercel dev` runs schedules that target an `entrypoint`. It plans them into the same functions `vercel build` does, such as `_vercel/schedules/default`, registers each one with the local scheduler, and builds it with the entrypoint's builder. Schedule functions are only invoked by the scheduler, never by a public URL. Projects with services still reject schedule entrypoints in `vercel dev`.
- Updated dependencies [a7ef28c]
  - @vercel/build-utils@14.15.0

## 1.1.7

### Patch Changes

- Updated dependencies [deb48cd]
  - @vercel/build-utils@14.14.0

## 1.1.6

### Patch Changes

- Updated dependencies [3520d5c]
- Updated dependencies [ff3d2f7]
  - @vercel/frameworks@3.35.0
  - @vercel/build-utils@14.13.2

## 1.1.5

### Patch Changes

- 5082546: Build Python schedule entrypoints. A `.py` entrypoint such as `jobs/nightly.py` runs as a script once per firing in a private function under `_vercel/schedules/`. Entrypoints with the same `functions` config share one function, which runs the script for the dispatched schedule name, so the project's dependencies are bundled once per distinct config instead of once per script. Entrypoints without `functions` config share `_vercel/schedules/default`; the others' function is named after the `functions` patterns their config came from, such as `_vercel/schedules/jobs/report`. Schedule names must be unique within a shared function.

  Declared schedule entrypoints are not served as static files, but other files follow the normal static rules. When a project with Python schedule entrypoints publishes other `.py` files from its root, through the zero-config static fallback or `outputDirectory: "."`, `vercel build` now warns and lists them.

  Add `findMatchingFunction` to `@vercel/build-utils`, which returns the `functions` entry that applies to a function.

- Updated dependencies [5082546]
  - @vercel/build-utils@14.13.1

## 1.1.4

### Patch Changes

- Updated dependencies [34b2c8e]
  - @vercel/build-utils@14.13.0

## 1.1.3

### Patch Changes

- Updated dependencies [6e68e60]
  - @vercel/build-utils@14.12.0

## 1.1.2

### Patch Changes

- 7eb63c0: Accept runtime-specific schedule entrypoints and provide build plumbing for lowering dedicated entrypoints to function targets. All schedule entrypoints must use one runtime, including for static frameworks and `framework: null`. Entrypoints must also match the runtime of frameworks that own one (Next.js, FastAPI, Express). The builder contract still supports multiple entrypoints per function for future runtimes.
- Updated dependencies [888f59e]
- Updated dependencies [7eb63c0]
  - @vercel/build-utils@14.11.0

## 1.1.1

### Patch Changes

- Updated dependencies [53a6086]
  - @vercel/build-utils@14.10.2

## 1.1.0

### Minor Changes

- 360ffab: Re-add @vercel-internals/runtimes as a dev dep to fs-detectors.
