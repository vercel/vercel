# AGENTS.md

Guidelines for AI agents working on the Vercel monorepo.

## Repository Structure

This is a pnpm monorepo containing 44+ packages for the Vercel CLI and runtimes:

- `/packages/*` - Public npm packages (@vercel scope)
- `/internals/*` - Internal shared packages (@vercel-internals scope)
- `/crates` - Rust workspace
- `/examples` - Framework examples for testing
- `/utils` - Build and test utilities

## Essential Commands

```bash
pnpm install          # Install dependencies
pnpm build            # Build all packages
pnpm type-check       # TypeScript validation
pnpm lint             # ESLint check
pnpm test-unit        # Run unit tests
pnpm test-e2e         # Run e2e tests
```

CLI Testserver tests (`internals/storm-suite`; see `internals/cli-core/AGENTS.md`). Load storm's skills first (see "Storm Suite" below):

```bash
cd internals/storm-suite
pnpm test-storm -- test/commands/<name>
```

Run tests for a specific package:

```bash
cd packages/<name>
pnpm test-unit
```

## Changesets

**Always create a changeset for all PRs.**

```bash
pnpm changeset
```

A changeset is a markdown file in `.changeset/` with YAML frontmatter listing affected packages and their bump type (patch/minor/major).

### Changeset Rules

1. Every PR must include a changeset (use empty frontmatter for non-package changes).
2. If your change modifies a package in `/packages/*`, include it in the changeset frontmatter
3. If your change modifies a package in `/internals/*`, include that `@vercel-internals/...` package. `pnpm ci:version` adds the public packages that bundle it (`vercel`, `@vercel/cli-support`, `@vercel/go`, `@vercel/rust`) so you do not list those by hand.
4. If your change only affects non-package files (docs, config, examples, `/api`), create a changeset with **empty frontmatter** - just the description
5. Packages in `/api` and `/examples` are ignored by changesets (see `.changeset/config.json`)

Example changeset for a package change:

```md
---
'@vercel/node': patch
---

Fixed edge case in serverless function bundling.
```

Example changeset for an internal package (the public packages that bundle it are added at version time):

```md
---
'@vercel-internals/runtimes': patch
---

Shared runtime helper used by builder detection.
```

Example changeset for non-package changes:

```md
---
---

Updated CI workflow configuration.
```

## Code Style

- **Formatting**: Prettier with single quotes, trailing commas (es5), no parens for single arrow params
- **Linting**: ESLint with TypeScript rules
- **No unused variables**: `@typescript-eslint/no-unused-vars` is enforced
- **No focused/disabled tests**: `jest/no-focused-tests` and `jest/no-disabled-tests` are errors
- **Use `slice()` over `substr()`**: substr is deprecated

Run before committing:

```bash
pnpm prettier --write .
pnpm lint
```

## Testing Patterns

- **Unit tests**: Jest or Vitest, located in `packages/<name>/test/unit/`
- **E2E tests**: Fixture-based, test real deployments
- **Affected testing**: CI only runs tests for changed packages and dependents

When adding tests:

```typescript
// Vitest style
import { describe, test, expect } from 'vitest';

describe('feature', () => {
  test('should work', () => {
    expect(true).toBe(true);
  });
});
```

## Storm Suite

The CLI Testserver tests in `internals/storm-suite` and the Linux CLI unit test lane in `internals/cli-core` run on storm. storm is a binary from `bin` (Vercel's internal binary manager), pinned in the root `bin.toml`; it is not an npm dependency. The packages install only its SDK, `@cnc-tools/storm-sdk`. If `storm` is not found, or `storm --version` doesn't match the pin, run `bin sync` at the repo root (see https://storm.playground-vercel.tools/ to set up `bin`). storm ships skills for agents. They are the source of information about storm: its concepts, commands, flags, and run output. Get that information from the skills, not from storm's SDK in `node_modules` or from its run directories. Load them before you run the suite. Run these commands in `internals/storm-suite`:

```bash
storm skills list                  # list the skills
storm skills get overview          # read this one first
storm skills get read-run-output
```

- Read `overview` before your first `pnpm test-storm` run.
- Read `read-run-output` before you read the results, failed tests, test output, or logs of a run.
- Read a run with `storm runs ...`. Do not read the files in a run directory.
- Load each other skill in `skills list` when your task matches its description.
- Before you use a storm command, run `storm <command> --help`.
- For now, pass `--testserver-sandboxes 8` on each run: `pnpm test-storm --testserver-sandboxes 8 <args>`.
- Run `pnpm test-storm` in the foreground, so its logs stream as it runs. Do not run it in the background. Do not pipe its output through `tail`, and do not redirect it to a file.

The suite's own guides are in `internals/storm-suite/docs/`. They cover the suite's code, which storm's skills don't know. Read the one that matches your task:

- Before you write or change a test: `write-a-test.md`.
- When a test needs data that `login()` doesn't seed, or a factory fails: `seed-data.md`.
- When a test fails, and before you quarantine one: `failing-test.md`.
- When a command calls a part of the Vercel API that Testserver doesn't serve: `testserver-coverage.md`.
- When a test needs `vercel/api` code that is not on the `stable` Testserver build: `testserver-builds.md`.

## Package Development

Each package follows this structure:

```
packages/<name>/
├── src/
│   └── index.ts      # Main entry
├── test/
├── package.json
├── tsconfig.json     # Extends ../../tsconfig.base.json
└── build.mjs         # esbuild config (if applicable)
```

Workspace dependencies use `workspace:*`:

```json
{
  "dependencies": {
    "@vercel/build-utils": "workspace:*"
  }
}
```

Internal packages (`@vercel-internals/*`) are private, versioned by changesets, and never published to npm. Public packages must list them as **`devDependencies` only** and bundle them at build time (mark `package.json` `dependencies` as esbuild externals, the same pattern as the CLI and builders). Do not add `@vercel-internals/*` to `dependencies` or `peerDependencies` of a public package.

Changesets will not bump a package that only has a `devDependency` on the changed workspace package. `utils/expand-internal-changesets.mjs` runs before `changeset version` and adds the public packages that bundle the released internals. When a public package bundles another public package from source (such as `@vercel/next` bundling `@vercel/go`'s toolchain helpers), list it in `BUNDLED_PUBLIC_PACKAGES` in that script so the bundler is released too.

### New Package Setup

When creating a new package, configure it for public npm access:

```json
{
  "name": "@vercel/new-package",
  "publishConfig": {
    "access": "public"
  }
}
```

## Runtime Packages

Runtime packages (node, python, go, ruby, rust) implement the Builder API:

```typescript
export const version = 3;

export async function build(options: BuildOptions): Promise<BuildResult> {
  // Build implementation
}

// Optional exports
export async function prepareCache(
  options: PrepareCacheOptions
): Promise<Files> {}
export async function startDevServer(
  options: StartDevServerOptions
): Promise<StartDevServerResult> {}
```

## CLI Development

Test the CLI against an external repository:

```bash
cd internals/cli-core
pnpm vercel deploy --cwd /path/to/external/repo
```

This runs your local CLI build against any project without needing to install it globally.

The CLI source, tests and builds live in `internals/cli-core` (`@vercel-internals/cli-core`). The published packages wrap its build: `vercel` (`packages/cli`) is only the launcher, and `@vercel/cli-support` (`packages/cli-support`) is the JS CLI. Name `@vercel-internals/cli-core` in changesets for CLI changes.

## Common Pitfalls

1. **Don't use `console.log` in CLI package** - `no-console` rule is enforced there
2. **Don't skip CI hooks** - Lint and type checks run in pre-commit
3. **Don't forget type-check** - Run `pnpm type-check` before pushing
4. **Don't modify examples for testing** - They're used for integration tests

## Cursor Cloud specific instructions

The Cloud Agent environment is defined by `.cursor/environment.json`, which runs
`.cursor/install.sh` after checkout. The default base image already provides Node
22, pnpm, Go, and Python, but two extra tools are required for a full build and
are installed by that script:

- **`uv`** - Turborepo resolves the Python workspace (`python/*`) with `uv`.
  Without it, `pnpm build` fails with `The \`uv\` binary is not available for
  native task resolution`. Installed to `~/.local/bin` (already on PATH via the
  base image's shell profile).
- **Rust >= 1.85** - the `crates/` workspace uses `edition = "2024"` and
  `resolver = "3"`. An older stable toolchain fails with
  `feature \`edition2024\` is required`. The script runs `rustup update stable`
  only when the active toolchain is below 1.85.

If you set up or debug the environment, see the `env-setup` skill. When you need
`uv` or a newer Rust in an ad-hoc shell, run `bash .cursor/install.sh` (it is
idempotent) or `export PATH="$HOME/.local/bin:$PATH"` for `uv`.
