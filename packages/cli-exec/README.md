# `@vercel/cli-exec`

Helpers for locating and executing the Vercel CLI from other Node packages.

## API

### `findVercelCli(options?)`

Asynchronously resolves the Vercel CLI executable without running it.

Returns a `Promise<VercelCliInvocation | null>`.

- Prefers the nearest `node_modules/.bin/vercel`
- Falls back to the provided `PATH`
- Returns `null` when no usable CLI installation is found

Pass `localBin: false` to resolve only from `path`, ignoring project-local
installations and the `path` entries a checkout could supply. See
[`execVercelCli`](#execvercelcliargs-options) for which entries those are.

### `execVercelCli(args, options?)`

Resolves and runs the Vercel CLI, returning:

- `stdout`
- `stderr`
- `invocation`

It preserves access to local `node_modules/.bin` entries and Node itself even
when the caller passes a sanitized `PATH`.

Pass `localBin: false` when the caller must not execute a CLI that ships with
the current checkout. Project-local `node_modules/.bin` installations are then
ignored, and these `PATH` entries are skipped when resolving and kept off the
child process's `PATH`:

- entries inside the project
- any `node_modules/.bin` directory
- relative entries

The project is the nearest ancestor directory with a `.git` entry, or the
working directory when there is none. This boundary is a guess in two cases:

- Every `PATH` entry at or below the project is skipped, whoever put it there.
  With a `.git` entry in the home directory and no nearer one, or when running
  from the home directory, that includes a CLI installed under the home
  directory, even next to the running Node executable. The lookup then fails
  with `VERCEL_CLI_NOT_FOUND` and lists the skipped entries. A CLI installed
  outside the home directory, or a `.git` entry in the project itself, avoids
  this.
- Without a `.git` entry, how far the project extends above the working
  directory is unknown. An absolute `PATH` entry there, such as `<root>/bin`
  when running from `<root>/apps/web`, is still searched.

### `clearVercelCliLookupCache()`

Clears cached CLI lookups. Use this when a long-lived process needs to pick up
an install or uninstall that happened after an earlier resolution attempt.

### `VercelCliError`

Thrown when resolution or execution fails. The `code` field is one of:

- `VERCEL_CLI_INVALID_CWD`
- `VERCEL_CLI_NOT_FOUND`
- `VERCEL_CLI_PERMISSION_DENIED`
- `VERCEL_CLI_ERRORED`
- `VERCEL_CLI_TIMED_OUT`
- `VERCEL_CLI_CANCELED`
- `VERCEL_CLI_SIGNALED`
- `VERCEL_CLI_EXEC_FAILED`

Available fields:

- `message`: human-readable error message
- `code`: stable machine-readable error code
- `invocation`: resolved CLI command metadata when a command was selected
- `stdout`: captured standard output when the child process produced output
- `stderr`: captured standard error when the child process produced output
- `exitCode`: numeric exit code for non-zero process exits
- `cause`: original underlying error when available
