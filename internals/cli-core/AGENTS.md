# Vercel CLI Agent Guide

Always-loaded guidance for work inside `internals/cli-core`. Keep this file small. The CLI UX design system lives in `internals/cli-core/.agents/skills/cli-ux/` and should be loaded only when the task or code review touches user-facing CLI behavior.

## Packages

All CLI source, tests and builds live here, in the private `@vercel-internals/cli-core`. Two published packages wrap its build:

- `vercel` (`packages/cli`): the launcher only, `src/launcher.js` and the modules it loads on demand (`dist-launcher/`). It has no dependencies. It runs the native binary, or the JS CLI from `@vercel/cli-support` on operating systems without one, and never falls back to the JS CLI where a native binary should run. See `docs/launcher.md`.
- `@vercel/cli-support` (`packages/cli-support`): the JS CLI (`dist/`), entered through `src/vc.js`. An optional dependency of `vercel` whose `os` field leaves out macOS, Linux and Windows. Its `dependencies` and `builders` must match this package's.

The three versions are fixed together. Name `'@vercel-internals/cli-core'` in changesets for CLI changes: `utils/expand-internal-changesets.mjs` adds `vercel` and `@vercel/cli-support`, so the entry reaches both changelogs.

## First Steps

1. Inspect the current source and tests before changing behavior.
2. Identify whether the task or review changes implementation only, or CLI UX/copy/output/help/errors/prompts/non-interactive behavior.
3. For CLI UX implementation or review, use `internals/cli-core/.agents/skills/cli-ux/SKILL.md` and its references. The `cli-ux` skill folder is the canonical source for CLI design, copywriting, output layout, prompts, machine-readable output, agent behavior, and command-specific UX contracts.
4. Reuse local helpers and command-family patterns before adding new abstractions.
5. Preserve compatibility for command names, flags, exit codes, env vars, config files, JSON fields, parseable stdout, and telemetry semantics unless the change intentionally migrates them with tests.

## Task Routing

- UX/copy/prompt/output/help/error/JSON/agent behavior: use `internals/cli-core/.agents/skills/cli-ux/SKILL.md` and load the references it names.
- Vercel Agent Review and any other code review of those surfaces: load the `cli-ux` skill before assessing the diff or posting findings, even when the review makes no edits.
- New or changed command metadata: update `src/commands/<name>/command.ts`, telemetry, help snapshots, and tests.
- New or renamed command, option, noun, or verb: check `internals/cli-core/.agents/skills/cli-ux/references/registry.md` first and update it in the same change.
- Command implementation: follow the surrounding command family in `src/commands/<name>/` and shared helpers in `src/util/`.
- Shared output, prompt, target resolution, or remote-mutation behavior: inspect parallel command paths before editing one path.
- New durable CLI UX rule or command-specific UX contract: update the `cli-ux` skill, not this file.

## Code Map

```text
src/commands/<name>/
  command.ts      command metadata: description, args, options, examples
  index.ts        routing, parsing, telemetry, errors
  <action>.ts     subcommand/action implementation

src/util/telemetry/commands/<name>/
  index.ts        telemetry client

test/unit/commands/<name>/
  *.test.ts
```

Common shared areas:

- `src/util/arg-common.ts` for shared flags and command-string helpers
- `src/util/agent-output*` for non-interactive/agent payloads
- `src/util/output/*` and output-manager helpers for terminal output
- `src/util/input/*` for prompts and validated interactive input
- `src/util/{projects,teams,target,config}` for shared resource and target resolution
- `src/util/{deploy,link,env,domains,alias}` for high-impact remote mutation flows

## Implementation Rules

- Define commands in `command.ts` as const command objects.
- Use lowercase kebab-case for flags.
- Reuse shared options from `src/util/arg-common.ts` (`jsonOption`, `yesOption`, `limitOption`, `nextCursorOption`, `sinceOption`, `untilOption`, `projectOption`, and the rest). For a command-specific default, spread one and replace only `description`.
- Rename a command or option by keeping the old name as a hidden alias (or a `deprecated: true` option), warning with `warnDeprecatedSubcommand()` when it's used, tracking telemetry under the canonical name, updating the `cli-ux` registry, and adding a `minor` changeset.
- Parse flags with `parseArguments(args, getFlagsSpecification(command.options))`.
- Parent commands with subcommands may use permissive parsing to route; subcommands should parse strictly.
- Resolve subcommands with the `src/util/get-subcommand` default export and the named `getCommandAliases` helper.
- Exit `0` for completed success, `1` for operational failure, `2` for usage errors (unknown option, missing or invalid argument or flag value, unknown subcommand), and `130` for user cancellation (see the `cli-ux` Exit Codes section). Change an existing command's exit codes only as an intentional, tested contract change. A usage error reported with `outputAgentError()` or `outputActionRequired()` gets exit code `2` from its `reason` (`getExitCodeForReason()`); return the same code from the human path. A new usage-error `reason` or error code must be added to `USAGE_ERROR_REASONS` (`src/util/agent-output-constants.ts`) or `USAGE_ERROR_CODES` (`src/util/command-validation.ts`), or it exits `1`.
- Print warnings with `output.warning()` (the `!` gutter), not the legacy `output.warn()` and its `WARNING!` banner.
- The CLI entry point answers `--help` for every command (stdout, exit `0`) and shows a group's help when it runs without a subcommand (stdout, exit `0`), from the command metadata, so do not add per-command `--help` or bare-group handling; describe help content in `command.ts`, set `dynamicHelp` only when help depends on runtime data, and set `runsWithoutSubcommand` on a group that does work when run bare.
- Wrap top-level command logic in `try/catch`, print user-facing errors, and return `1`.
- Track telemetry after parsing and before command execution.
- Do not record tokens, secrets, env values, file contents, request bodies, or unredacted user content in telemetry.

## Testing

- Command behavior that calls the Vercel API gets a Testserver test in `internals/storm-suite/test/commands/<name>/` when Testserver's factories can seed the data that the test needs. These tests run the built CLI against real `vercel/api` services. CI requires them for pull requests into main.
  - A factory that exists in vercel/api but not yet in the suite's factory client counts: add its definition, as `internals/storm-suite/docs/seed-data.md` says.
  - When no factory can seed the data, give the command a unit test instead. Say in the pull request description that it has no Testserver test, and which factory it needs.
- Pure logic, such as parsing, formatting and argument handling, gets a unit test under `internals/cli-core/test/unit/commands/<name>/`.
- Prefer focused tests for changed command behavior before broad test runs.
- In unit tests, use the existing mock client/scenario patterns for API behavior.
- When changing output, update direct expectations and add negative assertions for removed strings.
- When changing JSON, parse stdout and assert shape; do not snapshot incidental formatting only.
- When changing interactive behavior, test both TTY and non-interactive paths when both exist.
- When changing shared output, prompt, target-resolution, or remote-mutation helpers, inspect and test parallel command paths.
- `test/unit/commands/option-uniformity.test.ts` checks every command's options against the `cli-ux` registry. Its exception lists only shrink: fixing a command removes its entry.

Focused examples:

```bash
cd internals/cli-core
pnpm test test/unit/commands/<name>/<file>.test.ts
pnpm test-unit-storm --sandboxes 8
```

Testserver tests live in `internals/storm-suite`; read `internals/storm-suite/docs/write-a-test.md` before you write one. Both `internals/storm-suite` and `pnpm test-unit-storm` run on `storm`, pinned in the root `bin.toml` (run `bin sync` at the repo root if `storm` is not installed or outdated). Get information about storm from the skills that ship in its binary (`storm skills list`), not from its SDK in `node_modules` or its run directories. Load them as the root `AGENTS.md` ("Storm Suite") tells you, before your first run. Before you push a change to a command, run that command's Testserver tests:

```bash
cd internals/storm-suite
pnpm test-storm -- test/commands/<name>
```

- The run needs `vercel login` with an account on the `vercel` team and `storm` from `bin sync`.
- You don't build the CLI first. The script type-checks the suite before it starts storm, so a type error fails in seconds.
- To read why a test failed, follow storm's `read-run-output` skill.
- When a test skips or fails because the Testserver build doesn't have the `vercel/api` change yet, follow `internals/storm-suite/docs/testserver-builds.md`. The suite pins the `stable` build; don't commit a different build.
- A run takes about 2–3 minutes. Set a generous command timeout, and narrow the run to the files you changed.
- Run `pnpm test-storm` with no arguments to run every test, as CI does.
- If a test fails for a cause outside your change, don't change the test to make it pass. Put it on the quarantine list, `internals/storm-suite/quarantine.ts`, in its own pull request with an issue. `internals/storm-suite/docs/failing-test.md` says how.

Repo-level checks when appropriate:

```bash
pnpm build
pnpm type-check
pnpm lint
pnpm test-unit
```

## Local CLI

Run the local CLI against an external project without installing globally:

```bash
cd internals/cli-core
pnpm vercel deploy --cwd /path/to/project
```

## Guardrails

Always-loaded digest; full CLI UX gates live in `internals/cli-core/.agents/skills/cli-ux/references/guidelines.md` (Verification and Review).

- Do not prompt in non-interactive mode.
- Do not put human prose, warnings, ANSI, or spinners on JSON stdout.
- Do not expose secrets in output, JSON, debug logs, telemetry, or suggested commands.
- Validate local input before remote mutations.
- Do not retry non-idempotent remote mutations in a way that can duplicate resources.
- Do not edit examples, fixtures, generated files, or package-lock artifacts unless they are directly required for the task.
- Every PR needs a changeset naming `'@vercel-internals/cli-core'`. Use an empty changeset only for guide-only or `internals/cli-core/.agents`-only changes.
