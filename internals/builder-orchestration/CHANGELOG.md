# @vercel-internals/builder-orchestration

## 1.2.10

### Patch Changes

- Updated dependencies [22e53a8]
- Updated dependencies [47944f4]
- Updated dependencies [75c70c6]
  - @vercel/build-utils@15.14.0
  - @vercel/client@19.1.1
  - @vercel/fs-detectors@7.16.5

## 1.2.9

### Patch Changes

- Updated dependencies [a5dd3aa]
- Updated dependencies [dcc9399]
  - @vercel/build-utils@15.13.0
  - @vercel/client@19.1.0
  - @vercel/fs-detectors@7.16.4

## 1.2.8

### Patch Changes

- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.
- Updated dependencies [c45cb60]
- Updated dependencies [9e9c9e6]
  - @vercel/fs-detectors@7.16.3
  - @vercel/build-utils@15.12.1
  - @vercel/client@19.0.0
  - @vercel/error-utils@2.2.2
  - @vercel/frameworks@3.35.2

## 1.2.7

### Patch Changes

- Updated dependencies [247d749]
- Updated dependencies [ffcf491]
  - @vercel/build-utils@15.12.0
  - @vercel/fs-detectors@7.16.2
  - @vercel/client@18.15.2

## 1.2.6

### Patch Changes

- Updated dependencies [683841a]
  - @vercel/build-utils@15.11.0
  - @vercel/client@18.15.1
  - @vercel/fs-detectors@7.16.1

## 1.2.5

### Patch Changes

- Updated dependencies [90e6a7f]
  - @vercel/client@18.15.0

## 1.2.4

### Patch Changes

- Updated dependencies [be58945]
- Updated dependencies [bfbd4ee]
- Updated dependencies [443328a]
- Updated dependencies [b0e7468]
  - @vercel/build-utils@15.10.0
  - @vercel/fs-detectors@7.16.0
  - @vercel/client@18.14.3

## 1.2.3

### Patch Changes

- b693c20: `vercel deploy` now uploads `.dockerignore` files, so a container build from the CLI applies the same ignore rules as a build from Git. `@vercel/static` and `@vercel/static-build` leave `.dockerignore` and `.containerignore` out of the static files they collect from the project root or an output directory.
- Updated dependencies [b693c20]
  - @vercel/client@18.14.2

## 1.2.2

### Patch Changes

- Updated dependencies [d4d8d04]
  - @vercel/build-utils@15.9.0
  - @vercel/client@18.14.1
  - @vercel/fs-detectors@7.15.1

## 1.2.1

### Patch Changes

- Updated dependencies [a2c81d5]
- Updated dependencies [fe950dd]
  - @vercel/build-utils@15.8.0
  - @vercel/client@18.14.0
  - @vercel/fs-detectors@7.15.0

## 1.2.0

### Minor Changes

- a05e371: `vc build` now builds the proxy of each service.
- 04322ca: A `ContainerImage` output can carry its image as an OCI image layout: `image: { type: 'oci-layout', path }` names the layout's directory inside the function, and `files` holds the layout's files. `vercel build` moves those files into the function's directory and writes `image` to the function's `.vc-config.json`. No builder returns a layout yet.

  The CLI also handles a builder that returns a `ContainerImage`: `vercel dev` and a service build that runs in a forked worker restore it, and a queue-backed service keeps its queue subscriptions.

### Patch Changes

- db4712d: Support excludeFiles in @vercel/static-build.
- Updated dependencies [4f832e2]
- Updated dependencies [a05e371]
- Updated dependencies [04322ca]
- Updated dependencies [21cc44c]
- Updated dependencies [ae61513]
  - @vercel/build-utils@15.7.0
  - @vercel/client@18.13.0
  - @vercel/fs-detectors@7.14.0

## 1.1.0

### Minor Changes

- 1333f3e: Exclude platform files for static builder services.

### Patch Changes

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

## 1.0.40

### Patch Changes

- 200bff2: Add support for `functions[glob].perimeter` in `vercel.json` and preserve it in function build output.

  ```json
  {
    "functions": {
      "api/private/*.js": {
        "perimeter": "pmtr_0123456789abcdefghijklmnopqr"
      }
    }
  }
  ```

  Functions without a perimeter keep their existing behavior.

  Keep functions with different perimeters in separate CLI bundles, including when bundling is forced.

- Updated dependencies [200bff2]
- Updated dependencies [a35a659]
- Updated dependencies [88289f2]
  - @vercel/build-utils@15.5.0
  - @vercel/fs-detectors@7.12.4
  - @vercel/client@18.12.4

## 1.0.39

### Patch Changes

- Updated dependencies [f32d550]
  - @vercel/build-utils@15.4.2
  - @vercel/client@18.12.3
  - @vercel/fs-detectors@7.12.3

## 1.0.38

### Patch Changes

- Updated dependencies [5101269]
- Updated dependencies [9d50eb8]
- Updated dependencies [160d952]
  - @vercel/build-utils@15.4.1
  - @vercel/fs-detectors@7.12.2
  - @vercel/client@18.12.2

## 1.0.37

### Patch Changes

- d92b1fb: Remove schedule entrypoints that run a `.py` or JavaScript file as a script per firing. A schedule with an `entrypoint` now requires `run`, and runs as a command schedule. `vercel dev` warns about command schedules and runs the rest of the project, instead of failing.

  `@vercel/build-utils` no longer exports `getScheduleFunctionPath`, `ScheduleFunctionBuildConfig`, or `ScheduleFunctionEntrypoint`.

- Updated dependencies [4623010]
- Updated dependencies [4a4ac86]
- Updated dependencies [d92b1fb]
- Updated dependencies [598ca10]
  - @vercel/client@18.12.1
  - @vercel/build-utils@15.4.0
  - @vercel/fs-detectors@7.12.1

## 1.0.36

### Patch Changes

- Updated dependencies [112700d]
  - @vercel/client@18.12.0

## 1.0.35

### Patch Changes

- a995013: Build Dockerfile command schedules as private container services rooted at the schedule's `root`, using existing schedule triggers and Build Output API targets. The service root is the schedule image's build context. Reject top-level `functions` keys that name a command schedule's Dockerfile, and exclude service files from unused-function matching. Keep command schedule sources out of static output like daemon sources, through a new `servicesContext` build meta field. `createStaticPublishFilter` replaces `createDaemonStaticFileFilter` and reads both fields from `meta`. Reject schedule roots and Dockerfiles that resolve outside the project.
- a7f771b: Prevent a static service from publishing other services' source files. Static publishing now skips files under the roots of the project's other services, for example a backend at `server/` when a static service publishes `.`, and warns which service roots were skipped. Publishing a directory that is another service's root fails the build with `INVALID_SERVICE_ROOT`, asking to set `outputDirectory`.
- 8bf649b: Add tracing spans to the `writeBuildResult` step for builders that return a build output directory, so that the time to merge or clean the build output is visible.
- Updated dependencies [a995013]
- Updated dependencies [e29c83e]
- Updated dependencies [1e40241]
- Updated dependencies [e9320e2]
- Updated dependencies [ffeca14]
- Updated dependencies [a7f771b]
  - @vercel/build-utils@15.3.0
  - @vercel/fs-detectors@7.12.0
  - @vercel/client@18.11.2

## 1.0.34

### Patch Changes

- @vercel/fs-detectors@7.11.5

## 1.0.33

### Patch Changes

- Updated dependencies [8e49a01]
  - @vercel/build-utils@15.2.1
  - @vercel/client@18.11.1
  - @vercel/fs-detectors@7.11.4

## 1.0.32

### Patch Changes

- Updated dependencies [dc2c86d]
- Updated dependencies [dc2c86d]
- Updated dependencies [dc2c86d]
- Updated dependencies [cd2647b]
  - @vercel/client@18.11.0
  - @vercel/build-utils@15.2.0
  - @vercel/fs-detectors@7.11.3

## 1.0.31

### Patch Changes

- Updated dependencies [11a7991]
  - @vercel/build-utils@15.1.1
  - @vercel/client@18.10.1
  - @vercel/frameworks@3.35.0
  - @vercel/fs-detectors@7.11.2

## 1.0.30

### Patch Changes

- Updated dependencies [5f55ccc]
- Updated dependencies [d0629bd]
  - @vercel/build-utils@15.1.0
  - @vercel/client@18.10.0
  - @vercel/fs-detectors@7.11.1

## 1.0.29

### Patch Changes

- Updated dependencies [2f0edaf]
- Updated dependencies [c424ce6]
  - @vercel/build-utils@15.0.2
  - @vercel/fs-detectors@7.11.0
  - @vercel/client@18.9.3

## 1.0.28

### Patch Changes

- Updated dependencies [1a379a3]
  - @vercel/build-utils@15.0.1
  - @vercel/client@18.9.2
  - @vercel/fs-detectors@7.10.2

## 1.0.27

### Patch Changes

- Updated dependencies [9e445b9]
- Updated dependencies [9b1b587]
- Updated dependencies [fec2df1]
- Updated dependencies [d123652]
  - @vercel/fs-detectors@7.10.1
  - @vercel/build-utils@15.0.0
  - @vercel/client@18.9.1

## 1.0.26

### Patch Changes

- Updated dependencies [9abaa6d]
- Updated dependencies [179d4ab]
- Updated dependencies [787f498]
- Updated dependencies [d39dd61]
- Updated dependencies [5aa1b58]
  - @vercel/build-utils@14.23.0
  - @vercel/fs-detectors@7.10.0
  - @vercel/client@18.9.0

## 1.0.25

### Patch Changes

- @vercel/fs-detectors@7.9.12

## 1.0.24

### Patch Changes

- Updated dependencies [a19979c]
- Updated dependencies [a2e9f5d]
  - @vercel/build-utils@14.22.0
  - @vercel/fs-detectors@7.9.11
  - @vercel/client@18.8.8

## 1.0.23

### Patch Changes

- Updated dependencies [bb42e81]
  - @vercel/build-utils@14.21.3
  - @vercel/client@18.8.7
  - @vercel/fs-detectors@7.9.10

## 1.0.22

### Patch Changes

- Updated dependencies [cd68435]
  - @vercel/build-utils@14.21.2
  - @vercel/client@18.8.6
  - @vercel/fs-detectors@7.9.9

## 1.0.21

### Patch Changes

- Updated dependencies [72b1b84]
  - @vercel/client@18.8.5

## 1.0.20

### Patch Changes

- Updated dependencies [1336097]
  - @vercel/build-utils@14.21.1
  - @vercel/fs-detectors@7.9.8
  - @vercel/client@18.8.4

## 1.0.19

### Patch Changes

- Updated dependencies [24a7e04]
- Updated dependencies [7e396f7]
- Updated dependencies [da51924]
- Updated dependencies [8845006]
  - @vercel/build-utils@14.21.0
  - @vercel/fs-detectors@7.9.7
  - @vercel/client@18.8.3

## 1.0.18

### Patch Changes

- Updated dependencies [0d62534]
- Updated dependencies [42cc083]
  - @vercel/fs-detectors@7.9.6
  - @vercel/build-utils@14.20.1
  - @vercel/client@18.8.2

## 1.0.17

### Patch Changes

- Updated dependencies [76b6025]
- Updated dependencies [e041037]
  - @vercel/client@18.8.1
  - @vercel/build-utils@14.20.0
  - @vercel/fs-detectors@7.9.5

## 1.0.16

### Patch Changes

- Updated dependencies [e58b37a]
  - @vercel/build-utils@14.19.0
  - @vercel/client@18.8.0
  - @vercel/fs-detectors@7.9.4

## 1.0.15

### Patch Changes

- Updated dependencies [800d820]
- Updated dependencies [94f6cea]
- Updated dependencies [3eeaad5]
- Updated dependencies [8ac5320]
  - @vercel/client@18.7.0
  - @vercel/build-utils@14.18.0
  - @vercel/fs-detectors@7.9.3

## 1.0.14

### Patch Changes

- 28a7ab7: Prevent static deployments from accidentally publishing daemon source files. Both static builders skip nested daemon roots with a warning and reject publishing a directory that is itself a daemon root. Build scripts can still deliberately publish files through a separate output directory.
- Updated dependencies [28a7ab7]
- Updated dependencies [28a7ab7]
  - @vercel/build-utils@14.17.0
  - @vercel/client@18.6.2
  - @vercel/fs-detectors@7.9.2

## 1.0.13

### Patch Changes

- Updated dependencies [20c5940]
  - @vercel/build-utils@14.16.0
  - @vercel/client@18.6.1
  - @vercel/fs-detectors@7.9.1

## 1.0.12

### Patch Changes

- Updated dependencies [a7ef28c]
- Updated dependencies [1f558d0]
- Updated dependencies [b0c985b]
- Updated dependencies [5772e9e]
  - @vercel/build-utils@14.15.0
  - @vercel/client@18.6.0
  - @vercel/fs-detectors@7.9.0

## 1.0.11

### Patch Changes

- Updated dependencies [deb48cd]
  - @vercel/build-utils@14.14.0
  - @vercel/client@18.5.0
  - @vercel/fs-detectors@7.8.1

## 1.0.10

### Patch Changes

- Updated dependencies [86268cb]
  - @vercel/client@18.4.8

## 1.0.9

### Patch Changes

- Updated dependencies [3520d5c]
- Updated dependencies [ff3d2f7]
  - @vercel/frameworks@3.35.0
  - @vercel/fs-detectors@7.8.0
  - @vercel/build-utils@14.13.2
  - @vercel/client@18.4.7

## 1.0.8

### Patch Changes

- Updated dependencies [5082546]
  - @vercel/build-utils@14.13.1
  - @vercel/fs-detectors@7.7.3
  - @vercel/client@18.4.6

## 1.0.7

### Patch Changes

- Updated dependencies [34b2c8e]
  - @vercel/build-utils@14.13.0
  - @vercel/client@18.4.5
  - @vercel/fs-detectors@7.7.2

## 1.0.6

### Patch Changes

- Updated dependencies [6e68e60]
  - @vercel/build-utils@14.12.0
  - @vercel/client@18.4.4
  - @vercel/fs-detectors@7.7.1

## 1.0.5

### Patch Changes

- 7eb63c0: Accept runtime-specific schedule entrypoints and provide build plumbing for lowering dedicated entrypoints to function targets. All schedule entrypoints must use one runtime, including for static frameworks and `framework: null`. Entrypoints must also match the runtime of frameworks that own one (Next.js, FastAPI, Express). The builder contract still supports multiple entrypoints per function for future runtimes.
- Updated dependencies [888f59e]
- Updated dependencies [2a134f6]
- Updated dependencies [0d38103]
- Updated dependencies [7eb63c0]
  - @vercel/build-utils@14.11.0
  - @vercel/fs-detectors@7.7.0
  - @vercel/client@18.4.3

## 1.0.4

### Patch Changes

- Updated dependencies [a20c274]
  - @vercel/fs-detectors@7.6.2

## 1.0.3

### Patch Changes

- Updated dependencies [53a6086]
  - @vercel/build-utils@14.10.2
  - @vercel/client@18.4.2
  - @vercel/fs-detectors@7.6.1

## 1.0.2

### Patch Changes

- Updated dependencies [360ffab]
  - @vercel/fs-detectors@7.6.0

## 1.0.1

### Patch Changes

- Updated dependencies [e22e20f]
  - @vercel/fs-detectors@7.5.0
