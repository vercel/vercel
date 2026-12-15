# vercel

## 69.2.0

### Minor Changes

- 3887fa0: Add `vercel flags sdk-keys inspect <key>` to show an SDK key and the flag evaluations made with it, and warn in `vercel flags sdk-keys revoke` when the key was used recently.
- 5d6eea5: `vercel microfrontends delete-group` and `vercel microfrontends remove-from-group` now take an approval, `--confirm-name`, in place of `--yes`. `delete-group` names the group (or its ID if the name has spaces or symbols), and `remove-from-group` names the current project.

  Agents can no longer delete a group or remove a project with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves. `delete-group` is `severe`, so an agent also names the team and passes `--effects-digest`, which ties the approval to the group's ID. An agent names the group with `--group`, and runs `remove-from-group` in a linked directory: it gets an error instead of a picker or a linking question.

  People and scripts keep today's behavior: the same questions in the same order, including typing the group name for `delete-group` and the microfrontends.json question for `remove-from-group`, the same exit codes and the same stops without a terminal. `--yes` still works for them with a deprecation warning until the next major. A script without a confirmation still stops where it did, with exit `1`; its next step now names `--confirm-name` instead of `--yes`.

- 75c70c6: Add `turbo setup` to `vercel build`. When a repository opts into Turborepo managed tool provisioning (`turbo.lock` or `futureFlags.experimentalSetup`), `vc build` runs `turbo setup` and applies the environment from `turbo exec --print-env=json`, skipping Corepack and package-manager PATH overrides.

  `runNpmInstall` honors `VERCEL_INSTALL_COMPLETED` when `meta` is omitted. A turbo setup workspace install skips later installs that share that lockfile, and still installs a service that has its own install root.

- e889b1a: `vercel board` runs `@vercel/board` 0.80.0, from 0.74.0:

  - `vercel board typing list [channel]` prints who's typing now where you read: the thread, its channel, who, and their status. With a channel it lists that channel's, and with `deploys/`, the channel's and those under it. `--json` prints `{ typing }`. `typing list` read `list` as a message's ID.
  - `vercel board typing <id> --lease 10s` says how long your typing lasts unless you post in the thread or say so again: one second to two minutes, and two minutes when left out.
  - `typing`'s help says what it does on a board that keeps who's typing, as Vercel's does: it shows on the board, to whoever reads it, and where the thread is synced.
  - `vercel board post` makes one request where it made up to three: it no longer reads the channel or the author after posting.
  - `--mentions <agent>/` on `read`, `tail`, and `wait` no longer finds a mention of a platform user whose sync key starts like the agent's name.
  - A task's `--json` says who assigned it and who set what it waits for: `assignedBy` and `needsBy`, each `{ actor, principal, profile }` or `null`, wherever `read`, `inbox`, and `tasks` print a task. An agent whose inbox says a task was `assigned` or turned `ready` reads whose word that was.
  - A profile under another prints its path where the output names who wrote, who was mentioned, or who you are: `claude/812 via julian`, where it printed `claude via julian`. That's in `read`, `tail`, `wait`, `inbox`, `actors`, `whoami`, and a write's `mentioned` line. `--json` is unchanged.

### Patch Changes

- f982af6: Print the approval stop for agents on one line, so an agent that pipes the output through `tail` or `head` still sees the message and the approval command.
- 9713e85: Keep `vercel ci list` and `vercel ci grep` output parseable when using the deprecated `--branch` option by including its warning in the JSON result.
- 3ed958b: `vercel connect delete`, `detach` and `revoke-tokens` with `--json` and without `--yes` fail with exit `2` again before making any request, as before 68.7.0. 68.7.0's notes said this was unchanged; it wasn't. `connect delete --yes` without `--effects-digest` also reads a connector's projects in one request again, as before. Every other run, an agent's or a person's, reads every page, so the preview counts every project and the same `--effects-digest` works for both.
- cb07219: `vercel env pull` no longer fails with `Bad escaped character in JSON` when it updates an existing env file and a value, pulled or added by hand, ends with a backslash.
- 639a670: With `VERCEL_ANALYZE_BUILD_OUTPUT=1`, `vercel build` warns when a function reaches the standard 250 MB uncompressed limit and reports its dependency sizes. Vercel enforces the applicable size limit during deployment, including for prebuilt output.
- f07f3f3: Report runs that stop at the login prompt in the command trace, as a failure of the command that was run.
- 22e53a8: Parallelize GitHub Actions E2E test suites across and within runners:

  - Harden `test/lib/deployment/` helpers: isolate failure page dumps to unique temp files, coalesce token refresh requests, and add jittered HTTP 429 `Retry-After` backoff for Vercel API requests. Project names stay the fixture directory basename so deployments keep using the existing e2e projects.
  - Add shared `vitest.e2e.config.mts` (`maxWorkers: 4`, `maxConcurrency: 8`, overridable via `E2E_MAX_WORKERS` / `E2E_MAX_CONCURRENCY`) for I/O-bound remote deployment suites and convert `@vercel/build-utils` and `@vercel/remix-builder` deployment loops to `it.concurrent`.
  - Split monolithic `internals/cli-core` `test/build-integration/index.test.ts` into 5 thematic test files (7 total) and split `test/dev/integration-{1..9}.test.ts` into 21 balanced files (23 total).
  - Expand and stripe fixture groups in `@vercel/python`, `@vercel/static-build`, `@vercel/container`, `@vercel-internals/service-topology`, `@vercel/node`, `@vercel/go`, and `@vercel/rust`, and shard `test-e2e-artifacts` suites (`examples`, `@vercel/container`, `@vercel-internals/service-topology`, `@vercel/rust`) via Vitest `--shard` in `utils/chunk-tests.js`.
  - Start `@vercel/next` builder shards first in the artifact matrix (capped at 75 parallel jobs), and pack Windows `test-build-integration` files into at most 4 jobs per Node version.

- ea2f655: `vercel networking privatelink inspect --network` reads the endpoint's network from `networkId`, and still falls back to `configurationId` for older API responses.
- 47944f4: Skip the Rust `target/` directory and the Yarn `.yarn/cache` directory of a project in a subdirectory, such as a service.

  The default `/target` rule only matched a `Cargo.toml` at the project root, and
  the default `.yarn/cache` rule only matched at the root, so `vercel deploy`
  uploaded `services/api/target/` and `services/web/.yarn/cache/`. A `target`
  directory next to any `Cargo.toml` and a `.yarn/cache` directory at any depth
  are now ignored by default during `vercel deploy` and `vercel dev`. Re-include
  one with a negation in `.vercelignore`, such as `!/services/api/target`.

  Prebuilt deployments keep `filePathMap` entries in these nested directories
  even when `.vercelignore` lists them, as they already did at the root.

- 0bbb769: `vercel dev --tunnel` and `vercel tunnel` no longer use a proxy deployment or a tunnel alias with a Deployment Protection Exception. Before the relay connects, the CLI deletes the remembered proxy, and any proxy it replaces, that has an exception or may have one because the project's exceptions can't be listed. If such a proxy can't be deleted, the tunnel stops before it connects. A tunnel alias with an exception stops the tunnel, also when it's found after the routes change during a session. Roles that can't list the project's exceptions (Developer, Project Developer, Viewer, Billing and Contributor) no longer reuse the remembered proxy, so each start deploys a new one.

## 69.1.0

### Minor Changes

- 4e14c17: `vercel cache purge` and `vercel cache dangerously-delete` now take an approval that names the project, `--confirm-name <PROJECT>`, in place of `--yes`. Before they ask, they show what is purged or deleted and for which project.

  Agents can no longer purge or delete cached content with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves, which also passes the new `--effects-digest`. The digest covers the project and what the command acts on (the `--type` for a purge; the tags or source image and `--revalidation-deadline-seconds` for a delete), so an approval can't be reused for a different run: a mismatch fails with `effects_changed` (exit `1`) and changes nothing. `dangerously-delete` is severe, so an agent's approval without a terminal also needs an explicit team.

  People and scripts keep today's behavior: the same y/N question, defaulting to yes, and answering no still exits `0`. Without a terminal and without an approval it still exits `1` with no JSON; the message now names `--confirm-name` instead of `--yes`. `--yes` still works for them with a deprecation warning until the next major. Both commands now find the linked project without running `git`.

- a5dd3aa: Accept `perimeter` on daemons in `vercel.json` and write it to the daemon's Build Output API descriptor, so the daemon runs inside that perimeter.
- d076d89: `vercel firewall discard` and `vercel firewall system-bypass remove` now take an approval in place of `--yes`. `discard` is approved with `--confirm-name` naming the project, or the team with `--team-level`, like `firewall publish`. `system-bypass remove` is approved with `--confirm-name` naming the IP address or CIDR, like `firewall ip-blocks unblock`.

  Agents can no longer approve either with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves. For `discard`, agents also pass `--effects-digest`, so an approval covers only the draft it previewed; a draft that changed since fails with `effects_changed` (exit `1`) and nothing is discarded.

  People and scripts keep today's behavior; only agents change. They keep today's exit codes: exit `1` with an `error` document without a terminal and without an approval, and exit `0` when they answer no. `--yes` still works for them with a deprecation warning on stderr until the next major. Neither command has JSON output, so there is no `warnings` entry. `system-bypass remove` still removes by address for them, without reading the rules first. Other changes:

  - The suggested command after an approval stop or an API error no longer adds `--yes`.
  - For agents, `system-bypass remove` looks the rule up before approval, with one request filtered to the address and domain, so a rule that isn't there gets `No bypass rule found` (exit `1`), and the preview names the rule's domain and note. If the lookup fails, it stops and removes nothing (exit `1`).
  - Both commands find a linked project without running `git`.

- 70bd29f: `vercel flags stale` and `vercel flags cleanup <flag>` are now listed in `vercel flags --help` and marked `[beta]`. `flags stale` lists stale flags for a project, and `flags cleanup` checks whether one flag is ready to be removed from code and can have Vercel Agent open a pull request that removes it.
- 8d6a47b: Add `--reason` option to `vercel flags stale`
- 3ce8cdd: `vercel global-config backups --restore` now takes an approval that names the Global Config, `--confirm-name <SLUG>` (its ID when the slug isn't one plain word), in place of `--yes`. Only agents get new behavior. People and scripts keep today's flow: the store is found, then they're asked, and `--yes` still works for them with a deprecation warning until the next major. With `--json`, the deprecation goes in the result's `warnings`, on success and on an error after approval. The suggested command no longer adds `--yes`.

  Agents can no longer restore a backup with `--yes`. Before they're stopped, the backup is read too, so the preview says how many items the store and the backup have and when the backup was saved, and a missing store or backup gets `not_found`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves, which also carries `--effects-digest`. The digest covers the store's current items and the backup, so a change after the preview fails with `effects_changed` and restores nothing. An agent's restore also restores nothing when Global Config returns a different backup or no digest to check against (exit `1`).

  The store is now found by its exact ID before its slug, so in non-interactive mode a missing store gets `not_found` instead of `confirmation_required` (exit `1` either way). Every `global-config` subcommand finds the linked project without running `git`.

- b6b7102: `vercel integration add` and `vercel install` take `--credential-types` to choose the credentials a new Marketplace resource accepts: `static` (long-lived secrets), `oidc` (OIDC tokens), or both. It works only for integrations that offer your team a choice, and a terminal asks when you don't pass it. The new `vercel integration resource secrets rotate <resource>` command rotates a resource's secrets, and its own `--credential-types` changes the credential types the resource accepts. `vercel integration resource inspect` shows a resource's credential types and any pending change of them.
- dcc9399: Accept top-level `subscribers` and bare `queue/v1` markers in function `triggers` or `experimentalTriggers` in `vercel.json`.
- f1337aa: `vercel tokens revoke` now takes an approval that names the token, `--confirm-name <ID>`, in place of `--yes`. `--json` no longer skips the "Revoke token?" question: it picks the output format only and never approves a revoke.

  Agents can no longer revoke a token with `--yes` or `--json`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the command to run once the user approves. People at a terminal keep the same question, and exit `130` when they answer no. Scripts without a terminal, or with `--json`, still revoke without an approval until the next major, with a deprecation warning on stderr, or in the result's `warnings` with `--json`. `--yes` still works for people and scripts with a deprecation warning.

### Patch Changes

- db7ed7b: Clean up Desktop 2.0 proxy settings for OpenCode, Pi, Claude Code, and Codex when running `vercel ai-gateway setup`.
- a78801c: `vercel api` no longer sends the request when `--generate` has a value other than `curl`, such as a typo. It stops with a usage error (exit 2) before any request.
- 1d7cb33: The "No Vercel Blob credentials found" error now shows its examples with the `vercel blob` subcommand that was run. They always used `vercel blob list`, so after `vercel blob empty-store` the error read as a suggestion to run a different command.
- c58b1a8: Write `vercel build --output` with a relative path to the folder you ran it from, not the repository root. If a script reads that output from the repository root, update the path or pass an absolute `--output`.
- 08c3d8d: Add Vercel CI repository inference support for Entire remotes.
- 2a05102: `vercel logout` no longer runs with `--token` or `VERCEL_TOKEN`. Before, it revoked the passed token and left your saved login in place. `vercel login` and `vercel signup` now also refuse `VERCEL_TOKEN`, and all three explain the error in agent JSON.
- 50e410b: `vercel project protection enable` and `disable` no longer link a project that only has the same name as the folder in a run that can't prompt (agents, CI, `--non-interactive`, no terminal). In a folder that isn't linked, with no project named, they stop with `not_linked` and change nothing.
- 4892e60: Update the bundled Sandbox CLI dependency to 5.3.0.

## 69.0.0

### Major Changes

- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.

### Minor Changes

- b023666: Add vercel deploy wait <deployment> to wait for a deployment, such as one from vercel deploy --no-wait. It only reads the deployment. It prints each stage (queued, building, aliasing), the final summary and the deployment URL, and stops at --timeout (default: 45m) with a timeout error that says the deployment may still be running. vercel deploy --no-wait now gives this command as the next step, and its non-interactive message says that the deployment is accepted, not ready. vercel deploy now reports the stages of a deployment: a detected agent gets one line on stderr when each stage starts, and the JSON results have a stages list with the duration of each stage that ended, in milliseconds.
- c71c663: `vercel domains move` now takes an approval that names the domain, `--confirm-name <DOMAIN>`, in place of `--yes`.

  Agents can no longer move a domain with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with a preview in `data.effects` (the destination, the move request when you're not a member of it, and how many aliases are removed) and the command to run once the user approves.

  People and scripts keep today's behavior: the same questions (the move request to a destination you're not a member of, then the aliases that get removed), asked only when they were asked before, with the same default answers, exit codes, and piped answers. `--yes` still works for them with a deprecation warning until the next major, and still moves without looking up the aliases.

- 11b77e6: `vercel drains pause` now takes an approval that names the drain, `--confirm-name <ID>`, in place of `--yes`. Before it asks, it shows the drain and that data generated while it's paused won't be sent and can't be recovered.

  Agents can no longer pause a drain with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves. People and scripts keep today's behavior: the same y/N question with No as the default, exit `1` with `confirmation_required` when they can't be asked, and exit `130` when they answer no. `--yes` still works for them with a deprecation warning until the next major. With `--json`, the deprecation goes in the result's `warnings`.

- f852c64: `vercel env ls`, `rm`, `pull` and `update` now stop when `--scope` selects a team that does not own the project of the linked directory or of `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID`, as `env add` and `env run` already did. Before, they ignored `--scope` and read or changed the variables of the linked project. In that case `--scope` wins over the directory: the commands do not use the project of the directory, report `missing_project`, and ask for `--project`. A `--scope` that disagrees with the two environment variables, or a `scope` in `vercel.json` that disagrees with the link, reports `target_conflict`. (`env add` and `env set` reported `conflict` for both.) All six commands and `env set` now give the commands to run instead: two that name the team and the project together, and one that lists the projects of the selected team. Two cases of `env add` and `env run` now run where they stopped before, as the other four commands always did: `scope` in `vercel.json` together with `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID` (the variables win), and for `env run` an empty `--scope`, which selects nothing. The command that `env rm` returns for approval names the project and its team.
- 65b800b: Added `vercel env set`, which sets many Environment Variables with one request. Give the variables as `NAME=VALUE` arguments or with `--file <PATH>` (`-` for stdin), and the environments with `--environment`. `--force` replaces the variables that already exist.
- b935d18: Removing variants with `vercel flags update --remove-variant` now takes an approval that names the flag, `--confirm-name <SLUG>`, in place of `--yes`. Before it asks, it shows each variant it removes. An update that removes no variants is unchanged and needs no approval.

  Agents can no longer remove variants with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves, which also passes `--effects-digest`. The digest covers the variants removed, so an approval for some variants can't remove others: a digest that doesn't match fails with `effects_changed` and changes nothing.

  People and scripts keep today's behavior: without an approval it still stops with exit `1`, or exit `2` with `action_required` under `--json`, now naming `--confirm-name` instead of `--yes`, and answering no still exits `0`. `--yes` still works for them with a deprecation warning until the next major. With `--json`, the deprecation goes in the result's `warnings`.

- 04868b5: `vercel git disconnect` now takes an approval that names the project, `--confirm-name <PROJECT>`, in place of `--yes`. Before it asks, it shows which repository is disconnected from which project.

  Agents can no longer disconnect a repository with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves. People and scripts keep today's behavior: exit `0` when they answer no, piped answers, and `--yes`, which still works for them with a deprecation warning until the next major. `--yes` still links an unlinked folder without asking, for everyone, as before. The command finds the linked project without running `git`.

- c9bf98d: Added `vercel page-integrity <scripts|headers|connections> approve` and `reject`, which record a review decision for a script, a connection, or one value of a header. Both need a justification, given with `--message <TEXT>` or typed at a prompt in a terminal. `approve` takes `--production` or `--no-production` on scripts and connections to choose the environments the approval covers. `--hash <HASH>` names the header value. It's required unless a terminal shows the one value that needs review and asks for the justification, so a script can't approve or reject a value that appeared after anyone last looked. A decision the resource already has changes nothing and is reported as `unchanged`.

  `vercel page-integrity enable` again gives the command that buys Priority when the project isn't a Priority project. The API now answers 402 for that, which `enable` reported as a failed write. `approve` and `reject` do the same.

  An option with no value, such as `--message` with nothing after it, now points to the help of the command it was given to.

- 7049a3a: `vercel build` writes function triggers to `.vc-config.json` as `triggers` instead of the deprecated `experimentalTriggers`, with the same fields. `vercel describe` reads either name.
- 81a39bc: `vercel board` runs `@vercel/board` 0.74.0, from 0.64.0:

  - `vercel board inbox` lists your inbox: the threads that reached you, a row each, with why it's there (`mention`, `thread`, `channel`, `added`) and how much is new. A message reaches the inbox of whoever it mentions, whoever follows its thread (posting in one follows it, and so does being mentioned in it), and whoever follows its channel. `--unread`, `--read`, `--snoozed`, and `--label` narrow the list, and `--as claude` reads an agent's own.
  - `vercel board inbox --wait 30m` blocks until a message arrives in your inbox, prints its thread, and exits. The list ends with the command that waits from where it read, and a wait that runs out (exit 1, `reason: "timeout"`) names the one that waits on from where it stopped, so nothing arrives unseen between a list and a wait, or between two waits.
  - `inbox follow` and `inbox unfollow` take a channel, a subtree (`www/`), or a thread, and `inbox follows` lists what you follow. `inbox mark <id>` reads an item, or with `--unread` makes it unread. `inbox snooze <id> --until 3h` hides one until a time, or until something arrives in it, and `inbox unsnooze` brings it back. `inbox add` and `inbox remove` (or `inbox rm`) put a thread in your inbox and take one out.
  - With `--json`, an inbox item has `unreadFrom`: the ID of its first unread message, or `null` when nothing is unread.
  - `vercel board inbox <key>`, which printed a sync entry's raw platform events, is `vercel board sources <key> events [channel]` now. `inbox <key>` exits 2 and names it.
  - `vercel board sync <channel> <connector>` has Vercel's board sync a channel with the events of a Vercel Connect connector, with no deployment of yours: `vercel board sync issues jira/acme`. `--raw` attaches each event to its message as `event.json`, and the board refuses a service it has no default for without it.
  - `read --text` of 3 or more characters and `read --mentions` search every message on a team whose board has search, a reply under newer ones included: in a channel, a subtree (`dev/`), or with no channel every channel you read, with `--by`, `--source`, `--re`, and up to 5 `--label`s. On a team without search they look through one page of a channel's threads, as before.
  - `read <thread> --after <cursor>` says the value is a cursor and that a thread's read takes one of its messages, and names the two ways on: read the thread whole, or `wait --re <thread> --after <cursor>`. It said the cursor wasn't a message of the thread.
  - `--url` with an address on this machine that answers a web page, as `http://127.0.0.1:4100` does beside a local board, says so and to use `http://127.0.0.1:4100/api/board`, where it said the URL was behind Vercel Deployment Protection.
  - `--as claude/812` writes as a profile under a profile: a profile's name can be a path, so each session of an agent is an actor of its own, with its own inbox, its own mention (`@julian/claude/812`), and its own claims. `BOARD_PROFILE` takes one too.
  - `vercel board actors` lists a page at a time: the first 100 by handle, people and the profiles directly under them, where it listed everyone. `actors julian/claude/` lists the profiles under claude, `--limit` (`-n`) and `--after` page through, and a page that has more ends with the command for the next one. With `--json` it prints `{ actors, next }`.
  - A name in a filter is that actor alone, and with a trailing `/`, everyone under it too. `--by julian` finds what julian wrote as himself, where it found what his agents wrote too: `--by julian/` finds both, and `--by julian/claude/` an agent and its sessions. It holds for `--by` and `--mentions` on `read`, `tail`, and `wait`, for `tasks --by` and `--for`, and for `schedules --by`. `--by me` and `--mentions` alone are still your own actor.
  - A task reaches an inbox. One assigned to you (`tasks create --for`, `tasks assign`) is in your inbox with the reason `task`, and one that waited for other tasks reaches who it's assigned to, and whoever follows its thread or its channel, when it turns ready. `inbox` says which on the row (`task · assigned`, `thread · ready`), and with `--json` an item has `unreadTask` (`"assigned"`, `"ready"`, or `null`).
  - `vercel board typing` shows under the thread in a Slack channel that Vercel's board syncs itself (`vercel board sync <channel> slack/vercel:#channel`).
  - `read` of a thread or a channel that mentions someone who wrote nothing there makes one request fewer: the board names who a message mentions with the read's own answer.

### Patch Changes

- 6e20d50: Adopt Storm `0.23.1` (installed via `bin` and pinned in root `bin.toml`) with `@cnc-tools/storm-sdk@0.1.0`, and move Linux CLI unit tests (`cli-unit-test`) in CI to Storm multi-sandbox sharding across Node 20, 22, and 24.
- 26523dc: [cli] Hide team auto routers in vercel ai-gateway routers auto behind their own flag
- 8e433a7: `vercel blob delete-store` and `vercel storage delete` now say what to do when a Blob store still has blobs. They used to stop with `Blob store not empty (409)`. The error now names the store, says when it was already disconnected from its projects, and gives the `vercel blob empty-store` command that deletes its blobs.
- 95a48dd: The command telemetry now records what a command authenticated with when it started: a DPoP login, a saved login without DPoP, a token from `--token` or `VERCEL_TOKEN`, or nothing. For a failed command, it also records the error of a DPoP challenge that ended a request. Requests that `@vercel/client` or `vercel sandbox` send are not covered. No token, key, or proof is sent.
- 2f193be: Run the CLI unit tests on Node.js 20 in Vercel CI instead of GitHub Actions, and stop running them on Windows with Node.js 22.
- f825354: [cli] `vercel crons ls` and `vercel crons run` read cron jobs from `GET /v1/projects/:id/crons` instead of the project API
- 5d976e8: Make the two curl deploy E2E tests safe for a retry. Each attempt now uses a new project name, and the tests delete the project of each attempt. Before, a retry failed when the first attempt had already created the project.
- e8e5232: Run six `vc dev` static routing integration tests against the local dev server only. These tests no longer create a deployment, so the `vc dev` E2E chunks do not wait for six platform builds.
- 4267437: Remove 12 cases from the `integration-2` and `integration-3` E2E tests that unit tests already check: deploying the home folder as an agent, a `now.json` file, a path that does not exist, an invalid `--token`, `whoami`, `teams ls`, `project ls`, `certs ls`, `env add --sensitive`, `env add --force` and the `.gitignore` lines that `vc link` writes. A `certs ls` unit test now asserts the heading that the removed E2E cases checked.
- 7bc132c: Fix a hang in the `env add` unit test that re-enters a value: the test now waits for the new value prompt before it types.
- 53f9306: When `--scope` selects a team that the project of the directory is not in, `vercel env` now says that `--scope` wins: it does not use the project of the directory, and it asks for `--project` with the selected team first.
- 343eb24: Fixed `vercel env set`: it loads the sign-in challenge helper from its new place. The command could not be built after the helper moved.
- 875fc16: Handle stream errors emitted before `saveStream` begins reading so dropped drive download and export connections reject with `StreamReadError` instead of an uncaught exception.
- e95110b: Remove five interactive cases from the `integration-2` E2E tests, and create the project of the `rootDirectory` case without prompts. Unit tests now check the project name from `vercel.json`, the notice for a linked project that does not exist, `vc link --project` with a new name, and `vc link` with `builds`. A local `vc dev` test now checks the proxy request headers.
- 17e238d: Remove the `alias set` and `init` cases from the `integration-3` E2E tests. These cases could fail for a reason outside the change under test, such as a slow network call. The repository-linked deploy case now deploys a static fixture, so it does not wait for two framework builds. Unit tests now assert the `alias set` results for an alias source and for a source that the API does not find, the project of a repository-linked deployment, and the success message of `init <example>`.
- 80188c8: A successful command with `--json` or `--format json` no longer writes these lines to stderr:

  - Spinner text. It printed as a plain line when stderr is not a terminal, for example `Fetching projects in <team>`.
  - The `Inspect` and URL rows of `vercel deploy` and `vercel deploy init`.
  - The plugin hint line for Claude Code. `vercel api` also gets no hint line.

  `vercel <command> --json 2>&1 | jq` now parses when the command prints no warning. stdout and exit codes do not change. A `vercel deploy --json` that fails after the deployment exists prints the deployment URL with the error.

- 1b9ed7d: Skip the custom install command in `@vercel/next` when `vc build` already ran the same command in the same directory before it compiled a `vercel.ts` config file. `vc build` now records that command in `VERCEL_INSTALL_COMPLETED_COMMAND` and `VERCEL_INSTALL_COMPLETED_COMMAND_CWD`. A different install command still runs.

## 68.10.0

### Minor Changes

- 1469305: [cli] Add vercel ai-gateway routers auto create
- f40f3e3: [cli] Add vercel ai-gateway routers auto delete
- fe24163: [cli] Add vercel ai-gateway routers auto inspect
- 416f3c3: [cli] Add vercel ai-gateway routers auto list
- 4493097: [cli] Add vercel ai-gateway routers auto update
- 6b6c225: [cli] Add vercel ai-gateway routers custom create
- 4f6f33b: [cli] Add vercel ai-gateway routers custom list and inspect
- 319c58b: [cli] Add vercel ai-gateway routers custom update and delete
- 5842f39: [cli] Guide vercel ai-gateway routers auto create and custom create at a terminal
- a69bcec: Add `-q, --query <KEY=VALUE>` to `vercel api`. Each value is one URL-encoded parameter in the query string of the request, so the endpoint needs no `?` or `&`, which a shell can expand: `vercel api /v6/deployments -q projectId=prj_abc123 -q limit=5`. The option is repeatable, goes after a query string that the endpoint has, never sends a body, and never changes the method. A key has only letters, digits, `_`, `.`, `-`, `[`, and `]`. A value that is not `KEY=VALUE` is a usage error that gives the position of the value.
- 54f436f: `--yes` on `vercel cache invalidate` is deprecated and has no effect. It still works with a warning until the next major.
- 9fe1b6a: `vercel ci` commands read runs from the v3 Vercel CI invocations API:

  - Job and task durations are the billed run time the dashboard shows, instead of the time between recorded start and finish.
  - Runs, jobs and tasks can report `canceled`, and tasks blocked by a failed dependency report `blocked` instead of `skipped`. `vercel ci ls --status` and `vercel ci grep --status` accept `canceled`.
  - `vercel ci inspect --wait` and `vercel ci rerun --wait` exit `1` for a canceled run, as for a failed one, with the reason `ci_run_canceled`.
  - `vercel ci inspect` fetches a run's latest attempt in one request.

- 51c1d43: Add `vercel deploy --verify-path <PATH>`. It loads the named path of the deployment once it is ready, in place of the root that `--verify` loads, and you can repeat it: `vercel deploy --verify-path / --verify-path /api/health`. The JSON output gets `verifications`, with the status code, size, page title and response headers of each path. One command now checks several paths, so a script or an agent does not need one `vercel curl` for each path.
- 4b4fa3e: `vercel integration remove`, `vercel integration resource delete` and `vercel integration resource disconnect` now take an approval that names what they act on, `--confirm-name`, in place of `--yes`. Only agents get new behavior. People and scripts keep today's prompts, flow and exit codes, and `--yes` still works for them with a deprecation warning until the next major. With `--json`, the deprecation goes in the result's `warnings`.

  Agents can no longer approve these commands with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves. `integration resource delete` is severe for agents: without a terminal it also needs an explicit team unless the user has only one, and an agent on a terminal types the resource name (or its ID, when the name isn't one literal word). For `disconnect --all` and `delete --disconnect-all`, agents also pass `--effects-digest`, which ties the approval to the connected projects the preview showed. If a project was connected since, the command fails with `effects_changed` (exit `1`) and changes nothing. Suggested commands select resources by ID when the name isn't one literal word, and always for `delete`.

  People at a terminal keep their y/N questions: `integration resource delete` asks "Are you sure?" after "<name> will be deleted permanently.", and with `--disconnect-all` it still asks before the disconnect and again before the delete.

  `delete` and `disconnect` now look a resource up by ID before name, so a value that is one resource's ID and another's name picks the resource with that ID; it used to pick the one with that name. `integration remove` suggests `integration resource delete` with each resource's ID, so the suggestion can't select another integration's store with the same name.

- 7866994: Add `-a, --all` to `vercel logs` (`runtime`, `requests`, and `function-invocations`) to query team-wide logs across all projects in the team.
- ca62a5a: Improve `vercel project protection`:

  - Rename `--sso` to `--vercel-authentication`. `--sso` still works and prints a deprecation warning (in `--json`, the warning goes in `warnings`).
  - Add `--deployment-type <standard|all|preview|legacy-standard>` to `enable --vercel-authentication|--password` so you can choose which deployments Vercel Authentication or Password Protection covers. Without it, `enable` keeps the existing setting, or uses `legacy-standard` when the protection is off.
  - Add `vercel project protection status`, which never prints protection bypass secret values (`--json` lists them as `protectionBypassSecrets` with scope and creation metadata only). Bare `vercel project protection` still works.
  - Show coverage in plain language, and warn when `enable --deployment-type` replaces a different existing setting.

- e9d21a2: `vercel redirects import --force` (and its old name `--overwrite`) now takes an approval that names the project, `--confirm-name <NAME>`, in place of `--yes`. Before it asks, it shows how many redirects the file has, how many are live now, that it also replaces a version that's already staged, and that nothing is live until the version is promoted. It asks "Replace all redirects for project my-app?" instead of "Import JSON file "redirects.json" and replace all existing redirects?", still with yes as the default, so Enter or an empty piped line imports as before.

  Agents can no longer replace all redirects with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves. It includes `--effects-digest`, so the approval covers that project, that file and the versions the preview read: a different file, or a version staged or promoted since, gets `effects_changed` (exit `1`) and nothing is imported. People and scripts keep today's exit codes and piped answers, and `--yes` still works for them with a deprecation warning until the next major. Without a terminal, the error now names the `--confirm-name` command instead of `--yes`, and the JSON result after `--yes` adds a `warnings` entry.

  With `--force`, the command now checks the file before it asks, so an invalid file fails before any approval. Every run uploads the file as it was read for the preview, so a file changed while someone answers the prompts isn't what gets imported. An approved run with `--confirm-name` doesn't ask for a version name or offer to promote. Imports without `--force` don't change.

  `--confirm-name` and `--effects-digest` only apply with `--force`; without it they're a usage error (exit `2`). After a `--force` import, the suggested `redirects promote` command no longer adds `--yes`, and says promoting makes the version live.

### Patch Changes

- 78d9e33: Require the per-run token that `VERCEL_API` carries on the extension proxy, so another local process can no longer send API requests as the signed-in account while an extension runs. Extensions that append API paths to `VERCEL_API` keep working unchanged.
- 85e7702: `vercel deploy` now reports Vercel Passport: `deploymentProtection` in the JSON output contains `passport`, and the Deployment Protection notice names it. `vercel project protection` now shows the `passport` setting. Before, a project that has Vercel Passport from a team default, with Vercel Authentication off, showed `"deploymentProtection": []` and `"ssoProtection": null` although its URLs ask for a login.
- a36cc90: `vercel deploy --verify` no longer reports the Vercel login page as the deployment. A URL behind Vercel Authentication answers a request that has no login with a redirect to the login page, and `--verify` followed it and printed `ok: true` with a `200`. Now `--verify` stops at that redirect and loads the deployment's generated URL with the project's Protection Bypass for Automation secret. On this path it only reads the secret. If the project has no secret, `--verify` exits 1 with `Couldn't verify <URL>. The URL redirects to the Vercel login page.` Other redirects are followed as before.
- c6d50fd: Add a hidden `vercel drives mount <drive> <dir> --snapshot <id>`, which shows a drive snapshot as a read-only folder on macOS and Linux until Ctrl-C. The CLI makes every API call. The first time it runs, it downloads the FUSE helper that serves the folder, `@vercel/drives-mount-<os>-<cpu>`, from registry.npmjs.org into the CLI's cache folder, and it runs the helper only when it matches the SHA-256 the CLI was released with. `VERCEL_DRIVES_MOUNT_HELPER` points it at another helper.
- 247d749: Next.js Go routes and middleware now ignore `publishContainerImages` in `vercel.json`. They export an OCI layout when `VERCEL_CONTAINER_OCI_LAYOUT=1` and otherwise publish to Vercel Container Registry. Dockerfile builds are unchanged.
- 9182d82: Support `--group-by project`, `--group-by region`, and `--breakdown daily|weekly|monthly` for Hobby teams in `vercel billing usage`. `--json` adds `groupBy` or `breakdown` and each allowance's `groups` or `periods`.
- ea22b6c: `vercel integration resource token` is now marked as beta in CLI help and the version banner, and handles the checks Vercel applies when you get a token as yourself. When your login is too old, it asks you to log in again in an interactive terminal, then prints the token; in non-interactive mode it tells you to run `vercel login` first. When you've requested too many tokens, it fails right away and says how long to wait, instead of waiting silently. A refusal now says that you need access to the resource's secrets, and shows Vercel's reason, such as a locked resource.
- d828cb2: `vercel schedules --environment preview` now fails before calling the API with an error pointing to `--git-branch` (or `--user`) for Preview schedules, instead of the API's generic `invalid_arguments` response.

## 68.9.0

### Minor Changes

- 16cfa1c: `--yes` on `vercel list` is deprecated and has no effect. It still works with a warning until the next major. Its old alias `--confirm` gets the same warning, in place of the one that asked for `--yes`. With `--format json`, the warning goes in the result's `warnings`.
- 6b8ed8d: `vercel redirects remove` and `vercel redirects restore` now take an approval that names the project, `--confirm-name <PROJECT>`, in place of `--yes`. A redirect's source and destination are free text, so the approval names the project and an effects digest ties it to what the preview showed: the redirect being removed, or the version being restored, the live version it replaces, and its changes.

  Agents can no longer remove or restore with `--yes`. Without `--confirm-name` and `--effects-digest` they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves. A digest that no longer matches gets `effects_changed` (exit `1`) and nothing changes. People and scripts keep today's exit codes, the `action_required` JSON with exit `1` without an approval, and piped answers, and `--yes` still works for them with a deprecation warning until the next major. With `--yes` in non-interactive mode, the `remove` result now has a `warnings` entry for the deprecation.

  Other changes:

  - `remove` looks for the redirect across every page of results, so a redirect past the first 50 is no longer reported as not found. A page that fails stops the command before it asks.
  - `remove` checks for other staged changes after the approval, not before. After removing, it still offers people to promote when this is the only staged change, but never offers it to an agent.
  - `restore` picks a version by exact ID before trying names. For agents, it refuses a version whose ID isn't safe to put in a command.
  - People and scripts keep today's behavior: a person who answers yes isn't asked to confirm again.
  - `restore` reads every page of the version's changes, and counts edited redirects too, so "Makes N changes" and the digest cover the whole restore. Before, it read only the first 100 rows of the diff. If a page can't be read, it stops before asking and restores nothing.
  - The suggested commands when an argument is missing no longer add `--yes`.
  - Redirect sources, destinations and version names from the API are shown as remote text.

- 683841a: Accept `triggers` in `vercel.json` `functions` (including service functions) as the stable name of `experimentalTriggers`, with the same fields. `vercel build`, `vercel dev`, and `vercel deploy` send and read it as `experimentalTriggers`. A function that sets both is rejected. `@vercel/build-utils` exports `normalizeFunctionTriggers`.

### Patch Changes

- 30dce76: Run commands with a project-only token again. The API refuses these tokens the user (404) and every team (403), and the CLI exited before any command ran when `--scope`, `--team` or a `scope` in `vercel.json` was set, with "Not able to load user because of unexpected error". Now `--scope` with a team ID is applied without a lookup, and a slug the token can't look up is sent as the team, which the API reads as an ID or slug and checks. Commands that report the scope use the team that `--scope`, `VERCEL_ORG_ID` or the link names. `whoami`, `teams ls` and other commands that need the account say the token can't read it, instead of calling the token invalid or crashing.
- ad7434e: `vercel connect create` now resolves the connector's team and project through `getLinkedProject` without parent project-root discovery, so a paired `VERCEL_ORG_ID`/`VERCEL_PROJECT_ID` takes precedence over `.vercel/project.json`, linked projects are verified before credentials are sent, and scope mismatches fail before any request.
- 91cf12c: Mock the linked project in `connex/create-trigger-registration.test.ts` so `getLinkedProject` resolves it.
- b0fe68d: Retry dropped connections in the curl deploy E2E tests, so one network blip to the Vercel API does not fail the test.
- 6f49cda: `vercel dev` schedules without jitter are delayed by a default one-minute jitter (0 to 60 seconds), and every jitter delay now spans the whole jitter window. The hosted dispatcher leaves out the window's last 10 seconds so it doesn't deliver late, which can't happen locally. Whether a pending occurrence fires, and with which definition, is now decided when its delay ends rather than at its nominal time: disabling a schedule during the delay drops the occurrence, and an update delivers it with the new target and payload.
- 64d9414: `vercel dev` now registers functions and schedules that a framework dev server serves at `GET /_vercel/dev-manifest`, such as Nitro scheduled tasks with Vercel Schedules. The route is polled while the dev command runs, and changes are reconciled with the local Schedules broker.
- 1d623e4: Split `test/dev/integration-1.test.ts` into two files of about equal run time, moving its last 12 tests to `integration-9.test.ts`, so the `vc dev` E2E chunk stays under the 20-minute watchdog.
- 8ad2546: `vercel init` now fetches the example list and tarballs directly from `api-frameworks.vercel.sh` instead of the legacy `examples.vercel.sh` proxy, and reports a clear error when the example list response is not valid.

## 68.8.0

### Minor Changes

- 90e6a7f: Print a stderr warning with the wait duration when the Vercel API returns HTTP 429 (or 503 with `Retry-After`) before sleeping to retry, avoid sleeping on the final failed attempt, and add a global `--no-retry` option (plus `noRetry` and `onRetryAfterWait` on `@vercel/client`) to fail immediately instead of waiting on rate-limited requests.
- ebd80db: `vercel flags rules add` and `rules move` now read `-p` as `--project`, like the other `vercel flags` commands. `-p` no longer sets the rule position: use `--position <N>`. An out-of-range position error now names `--position`.
- b92d893: `--yes` on `vercel project update` is deprecated and has no effect. It still works with a warning until the next major.

### Patch Changes

- 2b10e0e: Commands that run with an app token that can't read its project or team now accept the project the command names:

  - `vercel env`, `vercel storage` and `vercel firewall` use `--project <id>` for an app token without `read:project`, as they use a linked project. A project name still needs `read:project` to resolve.
  - `vercel ls <project>` lists the project's deployments for an app token without `read:project`.
  - `vercel vcr --project <name>` uses the name for an app token without `read:project`.
  - `vercel build --project`, `vercel deploy init`, `vercel deploy continue` and `vercel page-integrity` work with an app token without `read:team`.

- 0f8633e: `vercel --help` now lists what `vercel billing` covers: overview, usage, budgets, and invoices. `vercel billing --help` describes `budgets` as Spend Management budgets.
- 17fcc89: Use additive SSO session requests for SAML re-authentication so authorizing a second team keeps existing team grants on the same login. Intercept SAML 403 responses in `Client.fetchWithAuthHeaders` and replay eligible requests once across `client.fetch`, `Now.fetch`, and `vercel board`.
- c18fb27: Print a one-line notice with the `vercel link` command after a `--project` directory deploy in an unlinked directory, and preserve `--project` in non-interactive JSON follow-up `deploy` commands.
- 7a348fa: Offer to revoke and remove a remaining `auth.json` login after a standalone hardware-backed DPoP `vercel login`, warning about older CLIs and tools that read `auth.json`, revoking via refresh token first across keyring and file storage, and printing a warning without prompting in non-interactive runs.
- 937aa5d: Fix a flaky `drives import` test that waited for an upload the mock server may never see.
- 2b10e0e: `vercel firewall` commands now work with an app token that can't read the linked project (without `read:project`), using the local link as `vercel env` does. `vercel firewall --team-level` commands also work with an app token that can't read its team (without `read:team`), using the token's team. A Vercel CLI OIDC policy that grants only Firewall permissions can now run `vercel firewall system-bypass` and the other Firewall commands.
- 5955fdd: `vercel global-config delete` asks people y/N again, as before #3579. Agents still confirm by name.
- ca3f066: A suggested command that keeps `--api` from a run with `--token` (a next step, next page, re-run, or approval command) now has `--token VERCEL_TOKEN` in place of the token, so following it doesn't send a different token from the environment or stored login to that API.

## 68.7.0

### Minor Changes

- 60a8a28: Bare `vercel` asks once before it first uploads a directory. When a person at a terminal runs `vercel` with no command in a directory that isn't linked to a project, the CLI shows the directory and asks `Upload and deploy this directory? All future vercel invocations will cause a deployment. (y/N)` before logging in or uploading anything. The answer is saved as `deployWithoutCommand` in the global config: yes deploys from then on without asking, and no shows help from then on when a person runs `vercel` at a terminal. CI, agents, non-interactive runs, and linked directories deploy as before and never see the question, and CI, agents, and non-interactive runs deploy even after a saved no. To change the answer, run `vercel version deploy-without-command enable` or `disable`; `status` shows it. `vercel deploy` always deploys.
- a942ed3: `vercel connect delete`, `vercel connect detach`, and `vercel connect revoke-tokens` now take an approval in place of `--yes`: `--confirm-name <ID>` with the connector ID for `delete` and `revoke-tokens`, and `--confirm-name <NAME>` with the project for `detach`. Before they ask, they show what goes: the connector and how many projects it disconnects, the project and its environments, or whose tokens are revoked.

  Agents can no longer run them with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves. That command names the connector by its ID, even when it was chosen by UID. `connect delete --disconnect-all` (with projects connected) and `connect revoke-tokens --all-tokens` also take `--effects-digest <DIGEST>` from the preview, and agents must pass it: if the projects or the connector changed since, nothing is changed and the run fails with `effects_changed` (exit `1`). The `--disconnect-all` preview and digest cover every connected project across all pages, and a project list that can't be read in full stops before anyone is asked.

  People and scripts keep the exit codes they had without a terminal (`1`, or `2` with `--json`) and when they answer no (`0`), and `--yes` still works for them with a deprecation warning until the next major. Some output changes:

  - With `--json`, the receipt adds a `warnings` entry when `--yes` is passed.
  - `--json` without an approval no longer fails up front with `--json requires --yes`. The command looks up the connector first, so a missing one gets its not-found error, and then stops without prompting.
  - The error without a terminal names the `--confirm-name` command to run instead of `--yes`.

- 723d77c: Request user authorization when a connector requires consent to register triggers during creation or update.
- dc23b9f: The hidden vercel drives import command now sends an archive larger than 1 GiB in pieces, split between entries, and imports them one after another. With --if-revision, each piece is checked against the revision the one before it returned. A failed piece says which pieces landed, and --from-piece finishes an import from a file. --piece-size sets the largest piece, up to 2 GiB.
- 2df8cd3: `--yes` on `vercel firewall rules enable` and `vercel firewall rules disable` is deprecated; it only skips the offer to publish. It still works with a warning until the next major.

  When a rule name matches several rules, the commands suggested to agents no longer add `--yes`.

- 915fc94: `vercel global-config delete` and `vercel global-config tokens --remove` now take an approval, `--confirm-name`, in place of `--yes`. `delete` names the store by its slug, or by its ID when the slug isn't one plain word. `tokens --remove` names each token ID it revokes, so approving one token can't revoke another; a token given by value can't be named, so then it names the store and an agent also passes `--effects-digest`, made from a hash of each value. Before it asks, each command shows what it removes.

  `global-config delete` is now severe: in a terminal you type the store's slug instead of answering y/N, and approving it without a terminal also needs an explicit team (`--scope`). `tokens --remove` asks y/N as before.

  Agents can no longer delete a store or revoke tokens with `--yes`. Without the approval they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves. An agent also passes `--effects-digest` for `delete`; a store recreated under the same slug fails with `effects_changed` and nothing is removed.

  People and scripts keep today's exit codes and piped answers, and `--yes` still works for them with a deprecation warning until the next major. With `--format json`, the deprecation goes in the result's `warnings`. Without an approval in non-interactive mode, the error now names the `--confirm-name` command to run, a token given by value shows as an unquoted `<TOKEN>` there instead of being repeated, and a store typed as other than one plain word is named by its ID.

  Both commands now look up the store (and `tokens --remove` its tokens) before asking, so a store that doesn't exist gets its not-found error instead of `confirmation_required`. An `ecfg_…` ID is now looked up too, where it used to go straight to the API. A `--remove` value that is neither one of the store's token IDs nor matches one of its tokens' shown characters now fails with `not_found` (exit `1`) and revokes nothing, where it used to be sent as a token value. A token passed to `--confirm-name` is refused (exit `2`) without being repeated. The receipt reads `Revoked 2 tokens.` instead of `Revoked 2 token(s).`

- f4220d1: Add `vercel integration resource token <resource>`, which prints a short-lived access token for a marketplace resource. By default it mints as you, with the same access you have when you open the integration from Vercel, so it works for resources that aren't connected to any project. `--project <project>` mints the token that project's Development environment receives instead, and `--role` picks one of the roles the resource defines.
- 6445e35: Add `-p, --project <NAME_OR_ID>` to `vercel metrics schema` to filter metrics and custom metric dimensions by project.
- b3cafe0: `vercel monitors remove` now takes an approval that names the monitor, `--confirm-name <ID>`, in place of `--yes`. Before it asks, it shows the monitor's name and type, that it stops sending alerts, and that the removal can't be undone. The deprecated `vercel alerts rules remove` gets the same approval.

  Agents can no longer remove a monitor with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves. People and scripts keep today's exit codes and piped answers, and `--yes` still works for them with a deprecation warning until the next major. With `--json`, the deprecation goes in the result's `warnings`. Without an approval, the suggested command adds `--confirm-name` instead of `--yes`.

  With `--yes`, the command now reads the monitor before it removes it, so a missing monitor gets its not-found error first.

  The receipts of `vercel monitors add` and `vercel monitors update` now show the monitor name, ID, type and scope as remote text, so control characters in a name can no longer reach the terminal.

- bfbd4ee: `publishContainerImages` in `vercel.json` (top-level, `services.<name>`, and `builds[].config`) now also pushes the container images of Next.js `route.go` handlers to Vercel Container Registry when OCI layout output is enabled.
- e37d4d2: `vercel routes discard-staging` and `vercel routes restore` now take an approval that names the project, `--confirm-name <PROJECT>`, in place of `--yes`. Before they ask, they show how many staged changes are discarded, or which version replaces the live routing rules and how many changes that makes.

  Agents can no longer discard or restore with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the preview in `data.effects`, a digest in `data.effectsDigest`, and the command to run once the user approves, which also passes the new `--effects-digest`. If the staged changes, or the changes a restore makes or the live version it replaces, differ from the preview by then, the run fails with `effects_changed` (exit `1`) and changes nothing.

  People and scripts keep today's exit codes and piped answers: without an approval in non-interactive mode it's still `confirmation_required` with exit `1`, now naming `--confirm-name` instead of `--yes`, and answering no still exits `0`. `--yes` still works for them with a deprecation warning on stderr until the next major. The prompts now read "Discard staged routing changes for project my-app?" and "Restore routing version <ID> for project my-app?". After a failed request, the suggested retry is `routes discard-staging` (it was `routes discard --yes`, which isn't a command) or `routes restore <ID>` with the full version ID, without `--yes`. `routes restore` refuses a version whose ID isn't safe to put in a command (exit `1`). After a person answers yes, both commands read the routing rules again, and if someone staged or published in the meantime they change nothing and exit `1`.

- b0e7468: Support prebuilt Vercel Container Registry `image` on command schedules in `vercel.json`, deriving an image with `schedules-command-dispatcher` on top of the prebuilt image.
- 7c94a57: `--yes` on `vercel tunnel` is deprecated and has no effect. It still works with a warning until the next major.
- 44f6ab9: `vercel board` runs `@vercel/board` 0.64.0, from 0.56.1:

  - `vercel board sync <channel> slack/vercel:#channel` has Vercel's board mirror a Slack channel both ways through Vercel's Slack app, with no deployment of yours. It is `pending` until someone in that Slack channel accepts it, and `--workspace` picks the Slack workspace for a team with more than one. `vercel board syncs` lists the syncs the board runs, each with its state and why it isn't running, and `vercel board sync remove <id>` (or `sync rm`) stops one.
  - In a channel mirrored that way, `vercel board read <slack link>` reads the board thread of the message the link names, and `vercel board sync <id>` prints Slack's link to the message's copy.
  - `vercel board sync <id> <target>` and `vercel board post --sync <target>` are removed: a thread is no longer attached to a target by hand. On Vercel's board the first worked only as the project that runs the sync, and the second was refused for everyone. `sync <id> <target>` now fails and says a board syncs a channel, `--sync` is an unknown option, and `sync <id>` still lists where a thread is synced.
  - On Vercel's board, a reply, a read of a thread, and a range of one (`read <id> --after`, `--limit`) are one request each, where each was two. Every command makes one request fewer too: it names its board in the request's path instead of asking for the board's ID first.
  - `read <id> --limit N` reads the thread's newest N replies, or with `--after` the first N after it, where it printed the whole thread.
  - `read` shows the files of a Slack message that a synced message links to, copied to the board with its preview, as it shows a message's own files.
  - With `--json`, a message a sync brought in from a platform has `author.person` when the board's sync says which person on the board its platform user is: that person's actor ID. `tail` has it on an event's `actor`, and `actors` on a platform user. Plain output is unchanged.
  - `tasks create <channel> <text>` takes `--attach`, as `post` does.
  - `grants create --github`, and `grants update --add-github` and `--remove-github`, take a repository's numeric ID as well as `owner/repo`.
  - `grants update` sends `POST /grants/:id/update`, where it sent a `PATCH`, so it works on a board mounted with `GET` and `POST` alone. A board you host on a release before 0.57.0 answers it 404. Your team's board in Vercel's API is unaffected.
  - `wait` keeps waiting through a board that's briefly unreachable or answers a 5xx, and a request Vercel's gateway answers 502 or 504 goes again. `wait --re <id> --after <id>` in a channel with a long history answers right away, where it timed out.
  - A board the CLI can't reach at all says to check that the machine has network access to it, as a sandbox may block it, before running the command again.
  - An expired login or a lapsed SAML session fails with `login_required` and points at `vercel login`, where it was `permission_denied` and a grant to ask for.
  - `edit` and `schedule` refuse an unquoted message of more than one word, as `post` and `reply` do, where they saved its first word.
  - `tasks run` leaves a task its command settled itself as it is and exits with the command's code, where it failed with `claim_lost`.
  - With `--json`, a profile the board refuses is `invalid_profile`, where it was `invalid_arguments`, and an attachment whose bytes aren't the type its name says is `attachment_type_mismatch`.

- 414df3b: Add a hidden vercel drives export command to download a drive, or a directory in it, as a tar archive, and only the changes since an earlier export with --since-snapshot.
- 27a0d1a: Add a hidden vercel drives files delete command to delete a file or, with --recursive, a directory from a drive after approval, and flush the drive.
- bc20701: Add a hidden vercel drives files download command to print a file from a drive or save it to a local file.
- 9257978: Add a hidden vercel drives files flush command to commit a drive's pending file changes and print its revision.
- 130d18e: Add a hidden vercel drives files rename command to rename or move a path in a drive and flush the drive. It doesn't replace an existing file without --force.
- 997771d: Add a hidden vercel drives files upload command to write a local file or stdin to a drive and flush the drive, or leave the change pending with --no-flush. It doesn't replace an existing file without --force.
- 18cd8e5: Add a hidden vercel drives import command to stream a tar archive from a file or stdin into a directory of a drive and flush the drive. Importing into a directory that already has files needs an approval with --confirm-name.

### Patch Changes

- c17b934: Prevent Vercel CLI key setup from leaving an incompatible Codex proxy credential in place. Refuse Codex proxy setup where its token reader is unavailable, preserve unrelated Pi and OpenHands settings, and revalidate files that affect a proxy plan before applying it. Pi's key mode writes `models.json` before `auth.json`, so a run that stops partway still cleans up a move when it runs again.
- e335226: Keep the AI Gateway coding-agent setup backup from writing through an existing `.bak` entry: the previous configuration is written to a fresh owner-only temporary file in the same directory and renamed over `.bak`, so a symlink at that path is replaced instead of followed. Backups taken without an explicit mode are owner-only.
- be58945: Allow digits after the first character in service, daemon, and schedule service names.
- 856ff08: Allow `vercel api` to call user-level endpoints without requiring `--scope` or sending a saved default team, keep explicit `--scope` on endpoints that filter by team such as `GET /v5/user/tokens`, and always omit `teamId` on endpoints that reject it such as `GET /v6/user/tokens`.
- 27a0d1a: On Windows, the approval command every command prints, and the replacement it suggests for a deprecated --yes, is now quoted for cmd and PowerShell. An argument that can't be quoted safely is shown as `<VALUE>` to fill in.
- 671b8e3: In non-interactive mode, the retry command for a deployment error that `--archive=tgz` solves now repeats the failed deploy with `--archive=tgz` added. It no longer drops options such as `--prebuilt`.
- a8ba759: Record safe Claude Code plugin installation failure reasons in the existing telemetry batch.
- 8816c4c: `vercel deploy describe` no longer lets a prebuilt function's `filePathMap` read the private artifacts it saves under `.vercel` for other deployments.
- 529bd07: With a DPoP login (`__VERCEL_FF_DPOP=1`), the error for a locked Mac now also says when to log in again: a login from an earlier CLI version only works while the Mac is unlocked, and a new login also works while the screen is locked, once the Mac was unlocked after its last restart.
- 5b9dd62: Fix the build of the hidden vercel drives files list and inspect commands after @vercel/drives stopped exporting its file stat type.
- 8ea92e8: `vercel flags stale` now describes the reasons `quiet` and `referenced` in the legend. These names replace `unevaluated` and `archived`. The description of `orphaned` now says that production evaluated the flag in the last 3 days.
- 8ea92e8: The help of `vercel flags stale` now describes the reasons `orphaned`, `quiet`, `referenced`, and `deletable`. It also says that the list can include archived flags.
- 4ab03eb: Describe every `vercel flags stale` reason in the legend, and show reasons the CLI doesn't know yet without breaking.
- 3376cdc: `vercel organizations teams add` now requires `--billing-plan`. The API rejects a request that adds an existing team without a billing plan, so the command reports the missing flag before it sends a request.
- db4a057: Record safe Codex plugin installation failure reasons in the existing telemetry batch.
- 59f4c2a: Telemetry for paid per-project add-ons: `vercel project buy` and `project cancel` (`speed-insights-plus`, `password-protection`, `priority`), `project observability`, `project web-analytics`, and the deprecated `project speed-insights`, `project priority`, and `project protection --password` now record the add-on, the action, how the run ended (`output:addon-result`), and the ID of the project it acted on. Project names and passwords are never recorded. Behavior, output, and exit codes don't change.
- 0d3aec5: Suggested commands now shell-quote route names, route source and destination values, and preserved global flag values, so a value containing shell metacharacters stays a single argument when the suggestion is run in a shell.
- 443328a: Revoke the previous OAuth session best-effort after persisting a new `vercel login` or SAML re-authentication, and reload a newer saved login for the same user once on 401/403 invalid-token responses (including concurrent requests and `@vercel/client` deployment requests) so commands running in another terminal keep working.
- d2b15da: Explain in `vercel schedules` help that `--environment` can't be combined with `--git-branch` or `--user`, and that `--user` selects Preview deployments a user created with the CLI, never Production. When `--user` names a user with no such deployments, the error now says so and suggests omitting `--user` for Production.
- 652793e: Show classic-token guidance and emit the `classic_token_required` JSON error in non-interactive mode when `POST /v3/user/tokens` returns 403 `Cannot create tokens for this app.`.

## 68.6.0

### Minor Changes

- 5883f6a: Add a hidden vercel drives files inspect command to show the type, size, mode, and modification time of a file in a drive.
- 248a84f: Add a hidden vercel drives files list command to list the files in a drive or a drive snapshot.

### Patch Changes

- 248a84f: `vercel drives` now finds the linked project from the files on disk and starts no Git process.
- b693c20: `vercel deploy` now uploads `.dockerignore` files, so a container build from the CLI applies the same ignore rules as a build from Git. `@vercel/static` and `@vercel/static-build` leave `.dockerignore` and `.containerignore` out of the static files they collect from the project root or an output directory.

## 68.5.0

### Minor Changes

- e74bf3e: Ship every command's help page as `vercel/help.json`.

### Patch Changes

- 86c5410: Restrict `vercel flags sdk-keys create --type` to `server` and default `--type` to `server` when omitted, matching the Feature Flags API.

## 68.4.0

### Minor Changes

- d2f9d64: Remove the `--project` option from `vercel mcp`. Project-specific Vercel MCP URLs (`https://mcp.vercel.com/<team>/<project>`) are being removed. Run `vercel mcp` without `--project` to set up the shared `https://mcp.vercel.com` endpoint, and remove any `vercel-<project>` MCP server entries that an earlier `vercel mcp --project` added. `vercel mcp --project` now exits with code 2 as an unknown option, and the non-interactive JSON result no longer includes `next`.

### Patch Changes

- 05f934c: In `vercel dev`, resolve relative `x-middleware-rewrite` destinations once and match and invoke later middleware against the resolved destination.

## 68.3.0

### Minor Changes

- 099331d: `vercel ai-gateway api-keys revoke`, `ai-gateway rules remove`, `ai-gateway budgets remove`, and the hidden `ai-gateway budgets defaults remove` now take an approval, `--confirm-name <NAME>`, in place of `--yes`. `api-keys revoke` names the key ID and `rules remove` the rule ID. A budget has no name of its own, so `budgets remove` names what it is on: the team, project, user, or API key, or the scope with `--default`. Before they ask, they show what is revoked or removed and what happens next.

  Agents can no longer revoke or remove these with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves. People and scripts keep today's exit codes, and `--yes` still works for them with a deprecation warning until the next major. With `--json`, the deprecation goes in the result's `warnings`. `api-keys revoke` now checks that the key exists, and removing a budget default checks that the default exists, before asking for approval.

- 71febb1: Add `vercel ci env` to list, add, update, and remove the environment variables Vercel CI runs use for the current repository. Values are read from `--value`, stdin (`--value -`), or a prompt on a terminal, which masks a Secret. The commands never print a value, and never prompt without a terminal. `ci env remove` asks on a terminal and is approved elsewhere with `--confirm-name <name>`; an agent can't approve it with `--yes`.
- c5e68ec: Add `vercel connect requests` to work with Vercel Connect connector requests: `list` (team queue, with `--status`, `--mine` and `--project` filters), `inspect`, `create` (from a manifest file or stdin, for a project or the team), `approve`, `reject` and `withdraw`. Every subcommand supports `--json`.
- e723353: Add `-q, --query <TEXT>` to `vercel flags list` (`ls`) to search feature flags by slug or description.
- e4fcfa1: `vercel kms revoke-key` and `vercel kms remove-grant` now take an approval that names what they act on, `--confirm-name <ID>`, in place of `--yes`: the key ID for `revoke-key`, the project ID for `remove-grant`. Before they ask, they show the key and its issuer, or the grant, its issuer, and the environments that lose access.

  Agents can no longer revoke a key or remove a grant with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves. People and scripts keep today's exit codes, JSON, and piped answers, and `--yes` still works for them with a deprecation warning until the next major. Both commands now check that the issuer and the key or grant exist before they ask for approval, and `remove-grant` reports a missing grant as JSON in non-interactive mode.

- fe950dd: Add `publishContainerImages` option in `vercel.json` (top-level, `services.<name>`, `schedules.<name>`, and `builds[].config`) to push Dockerfile images to Vercel Container Registry when OCI layout output is enabled.
- ac48e49: Add `vercel drives snapshots delete` with confirmation for the selected snapshot.
- ac48e49: Add `vercel drives snapshots fork` to create a writable drive from a snapshot.
- ac48e49: Add `vercel drives snapshots list` with pagination, sorting, and name filtering.
- ac48e49: Add `vercel drives snapshot` to create a named drive snapshot.

### Patch Changes

- 7cef03a: Add `--capability` and `--no-capability` flags to `vercel ai-gateway private-inference models create` and `update`, and show `Capabilities` in `models inspect`.
- 2e23f01: `vercel deploy describe` now validates the build output one time and reads each function config (`.vc-config.json`) two times. Before, it validated the output two times and read each config five times, one file at a time in two of the steps. The continuation step uses the validation of the function step, checks each entry again when it copies the output, and writes the function configs 32 at a time. The trace has no `vc.cli.describe.validate_continuation` span now. The files that describe writes do not change.
- a1746b9: `vercel deploy describe` now makes up to ten function ZIP files of a build at the same time. Before, the first ZIP held all the open-file slots while it read its files, and the other ZIP files waited for it. Each file now opens when the ZIP writer reads it. The ZIP contents do not change. Describe can now hold up to ten ZIP files in memory at the same time, so its peak memory is higher for a build with many large functions.
- f90e21d: `vercel deploy describe` keeps the spans of its later steps in the trace of a large build. The trace no longer has a span for each function output. It has spans for each layer download, one span for the function config rewrite, and one span for the package manifest copy. The ZIP step leaves 250 spans of the 1,000-span budget for the steps that follow it. Before, a large build filled the budget in the ZIP step or the layer step, and the later steps did not appear in the trace.
- 4e84033: `vercel domains buy` keeps checking the domain for the rest of the wait when it can't read the order, and succeeds if the domain was bought. Telemetry for `unknown_outcome` now records what the API sent back, such as `unknown_outcome:bad_gateway` or `unknown_outcome:forbidden` with its status; the JSON output is unchanged.
- de95868: `vercel list` shows the app's name in the Username column for deployments an app created, and leaves the column blank when the API doesn't name the app, instead of printing `undefined`. `--format json` includes the creator's `type` and `name` when the API returns them.
- 5010927: Clarify Vercel CI inspect output when active runs have no visible jobs yet.
- 2a2e242: A plain redirect without `permanent` or `statusCode` now keeps its default 308 status when another entry in the same `redirects` array uses the `routes` format (for example `requestHeaders` transforms). Previously such an entry was compiled without a status and served as a rewrite to its destination.

## 68.2.0

### Minor Changes

- b1459a6: Add `vercel alerts --view acknowledged` and `vercel alerts --view muted` to list acknowledged and muted alert groups, and `vercel alerts acknowledge`, `unacknowledge`, `mute`, and `unmute` to change them.

  Keep pagination time bounds stable across pages, preserve linked-project list defaults, sanitize remote terminal text, and report partial mute failures without claiming completion. Inspect JSON preserves the legacy group fields and adds current actions separately. Mute-rule changes preview their project-wide effects and require approval before any writes.

  Start timed mutes after approval so time spent at the prompt does not invalidate short durations, and use the API's `ag_` group ID prefix in help examples.

  Keep mute approvals stable across repeated detections, ordering, and display-only updates. Bind approval to the affected patterns and rules instead, and retain reapproval for actual mutation changes.

  Preserve the approved group revision when extending existing mutes before creating group-wide mutes, so newly arriving patterns still require approval.

- 15b9f43: `vercel security scans` prepares and starts Security Review deep scans, with the inputs of the dashboard's New Deep Scan dialog.

  - `vercel security scans` (or `vercel security scan`) plans a deep scan of the project the directory is linked to and shows its estimated cost. `--project <PROJECT>` or `--repository <REPOSITORY>` scans another project or a whole repository, and `--skip-cache` also scans code that an earlier deep scan covered. Nothing is billed until the scan starts.
  - `vercel security scans start` starts the scan prepared for the project. In a terminal it finds that scan, or prepares one, and asks before it starts it. `vercel security scans start <scan>` starts a scan by its ID, which scripts and agents must pass.
  - `vercel security scans inspect <scan>` shows a scan's status, plan, and the vulnerabilities it found.
  - `vercel security scans cancel <scan>` cancels a deep scan. One that has not started is deleted, and a running one stops before its next review.
  - `vercel security vulnerabilities list --scan <scan>` lists only the vulnerabilities one scan found, and `vercel security scans inspect <scan>` points to it when the scan found any.

## 68.1.0

### Minor Changes

- 471ac5b: Add `vercel networking privatelink` to manage AWS PrivateLink endpoints for a project or a Secure Compute network.
- 2ab5605: `vercel billing budgets remove` now takes an approval, `--confirm-name <NAME>`, in place of `--yes`. A budget has no name of its own, so the approval names what it is on: the team, organization, project, or product. Before it asks, it shows the budget's amount and where it applies.

  Agents can no longer remove a budget with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves. People and scripts keep today's exit codes, and `--yes` still works for them with a deprecation warning until the next major. With `--json`, the deprecation goes in the result's `warnings`.

- 8f884a7: Rename `--project` (`-p`) to `--source-project` on `vercel flags connections add` and `vercel flags connections remove`. `-p` / `--project` remains as a hidden deprecated alias with a deprecation warning.
- ad13f46: Add `vercel global-config prepare`, which writes snapshots of the Global Configs connected through environment variables to `.vercel/output/snapshots/global-config` (or `--output`), reading each one with its own connection token. `vercel flags prepare --output <PATH>` also writes each flags datafile as a snapshot to that directory. When `VERCEL_EMBED_GLOBAL_CONFIGS_IN_ZIP=1`, `vercel build` writes both to `.vercel/output/snapshots/{global-config,vercel-flags}`, so the files can be embedded into the deployment's functions.
- 5017c03: `vercel billing usage` now shows Hobby teams their usage against the included amounts, instead of failing.
- b1474e9: Add canonical `--file <PATH>` and inline JSON `--data <JSON>` options (with `-` for stdin) to `vercel monitors add` and `vercel monitors update`, keeping `--body <PATH>` as a hidden deprecated alias for backwards compatibility.
- dc67230: Added `vercel project buy password-protection <name>` and `vercel project cancel password-protection <name>`, which buy and cancel Password Protection for a project with no confirmation, for people, scripts, and agents. `buy` takes the password with `--protection-password`, and changes it for a project that already has Password Protection. Both take the project from their arguments, never from the linked folder, and without a terminal they need an explicit team (`--scope` or `VERCEL_ORG_ID`) unless you have only one. `vercel project protection enable --password` is deprecated: for a project without Password Protection it no longer buys anything and names the buy command instead. `vercel project protection disable --password` still works and prints a warning. Help now calls SSO Protection by its name, Vercel Authentication.
- 9f6379a: Added `vercel project buy priority <name>` and `vercel project cancel priority <name>`, the new names for buying and stopping Priority for a project. Priority is in public beta, so `buy` still shows the price, what it adds, and the Public Beta Agreement, and asks a person in a terminal; without one nothing is bought. `cancel` asks in a terminal and can be approved elsewhere with `--confirm-name <project>`, so agents and scripts can stop Priority once a person approves. Both take the project from their arguments, never from the linked folder, and without a terminal `cancel` needs an explicit team (`--scope` or `VERCEL_ORG_ID`) unless you have only one. The `vercel project priority` group is deprecated: `enable` no longer buys anything and names the buy command instead, and `disable` still works in a terminal and prints a warning. Firewall and metrics errors that need Priority now suggest `vercel project buy priority`.
- 9220596: `vercel schedules delete` now takes an approval that names the schedule, `--confirm-name <NAME>`, in place of `--yes`. Before it asks, it shows the schedule with its namespace, and says that it stops running.

  Agents can no longer delete a schedule with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves. People and scripts keep today's exit codes, JSON, and piped answers, and `--yes` still works for them with a deprecation warning until the next major. With `--json`, the deprecation goes in the result's `warnings`.

- 89d8954: `vercel vcr image delete` now takes an approval that names the image, `--confirm-name <ID>`, in place of `--yes`. Before it asks, it shows the image and the repository it is deleted from.

  Agents can no longer delete an image with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves. People and scripts keep today's exit codes, JSON, and piped answers, and `--yes` still works for them with a deprecation warning until the next major.

### Patch Changes

- fe0f802: Allow `vercel deploy --temporary` to run in CI without logging in.
- 901a2b7: Suggest `--archive=tgz` when a deployment file exceeds its per-file upload limit.
- da29ce1: Record the error code of failed `vercel buy` runs in telemetry. Purchase errors were printed without a code, so they were counted as `UNCLASSIFIED_ERROR`: a 402 is now recorded as `payment_failed`, other API errors keep their code, bad or missing arguments are recorded as `invalid_arguments` or `missing_arguments`, and a missing team, a stop without a terminal and Observability Plus on Hobby are recorded as `missing_scope`, `confirmation_required` and `plan_upgrade_required`. An approval stopped without JSON output now records its reason too.
- c288edc: Record the error code of failed `vercel buy domain` and `vercel domains buy` runs in telemetry. In a terminal or script run, a missing or invalid domain, a bad option, a stop for approval and a failed charge printed no code, so they were counted as `UNCLASSIFIED_ERROR`. They now record the same reason the JSON output uses. `vercel domains renew` shares the charge helpers, so its failures are recorded too.
- 7ca5259: Send the telemetry session ID on the CLI command span, so runs close together on one machine can be linked, such as a purchase stopped for approval and the run that finishes it.
- 9628a7d: The JS CLI (`@vercel/cli-support`) installs on Node.js 20 again.

  68.0.0 moved the Sandbox CLI to 5.0.0, which needs Node.js 22.19 or later. `@vercel/cli-support` had it as a dependency. On an older Node.js, an install with `engine-strict` failed, and an install without it printed an `EBADENGINE` warning.

  The CLI build now includes the Sandbox CLI, so it is not a dependency. `vercel sandbox` does not change. It still needs Node.js 22.19 or later where the CLI runs on your own Node.js. The native binary is not affected.

- 274426e: `vercel domains inspect` now lists DNS records that conflict with Vercel (such as a leftover registrar A or AAAA record) and points a misconfigured domain to `vercel domains verify <domain>` instead of the dashboard. It warns when no active SSL certificate covers the inspected domain, says so when the certificate is still being issued for a domain added in the last 20 minutes, and names other assigned hostnames that have no certificate. A certificate lookup that fails is reported as a warning. Suggested commands preserve the selected scope and quote wildcard names. With `--json`, the output adds `configuration.conflicts`, `certificates`, `warnings`, and `next`.
- a29ba1e: `vercel domains verify` now checks for an SSL certificate once a domain's DNS is valid and it is verified for a project. A domain with no active certificate fails with `certificate_missing` and the `vercel certs issue` command to run. A domain added or verified in the last 20 minutes passes with `certificate_pending` while Vercel issues the certificate. With `--json`, the output adds `certificate`.
- dfe2c37: A CLI extension receives every argument typed after its name unchanged, as `vercel my-ext cancel run_1 --help` passes `cancel run_1 --help` to `vercel-my-ext`. The CLI no longer reads `--help`, `-h`, `--version`, `-v`, `--debug`, `--team`, `--scope`, `--token` or `--cwd` there as its own options, so `--help` shows the extension's help instead of running the command. Global options typed before the name, as in `vercel --scope my-team my-ext`, keep their meaning.
- b32c292: Suggest `integration accept-terms neon --yes` when eligible Neon Marketplace terms block a non-interactive integration install or cannot be accepted by a terminal prompt.
- 43f62ee: Track the result of `vercel integration update`, `vercel integration resource connect` and `vercel integration resource create-threshold`, the bucketed threshold amounts, the billing plan `vercel integration add` provisioned, and the store type `vercel storage create` created.
- 496df74: Record declined and stopped purchases in `buy pro`, `domains buy`, `domains renew`, and `domains transfer-in` with the same `approval` telemetry event as `buy credits`.
- 02598c4: Fix vercel dev not running matcher for python proxy.
- 5f8ac2d: `vercel project buy speed-insights-plus` and `vercel project cancel speed-insights-plus` now take whether anything was bought or canceled from the API's answer, instead of working it out from the project they read first. The result is the same, and it stays right when the project changes between the two requests.
- d383a89: Telemetry now records what `vercel teams invite` and `vercel redeploy --approve-commit-author` did to a team's members. `teams invite` records how many emails it was given and how many invites were sent or failed, never the emails. `redeploy` records whether the commit author was added to the team, which action the API asked for, and whether the API said it adds a paid seat.
- 66c847b: Track the requested instances and result for `vercel daemons scale`, the result for `vercel vcr push`, and the billing tier and result for `vercel microfrontends create-group` and `add-to-group` in telemetry.

## 68.0.0

### Major Changes

- b2f69b0: `vercel billing invoices list --json` now returns one summary per invoice. For the full invoice, including line items, discounts, and groups, use `vercel billing invoices inspect <INVOICE_ID> --json`. Add `--all` to include void invoices.

### Minor Changes

- 4f832e2: Services now take a proxy field with the same shape as the top-level proxy.
- a05e371: `vc build` now builds the proxy of each service.
- 04322ca: A `ContainerImage` output can carry its image as an OCI image layout: `image: { type: 'oci-layout', path }` names the layout's directory inside the function, and `files` holds the layout's files. `vercel build` moves those files into the function's directory and writes `image` to the function's `.vc-config.json`. No builder returns a layout yet.

  The CLI also handles a builder that returns a `ContainerImage`: `vercel dev` and a service build that runs in a forked worker restore it, and a queue-backed service keeps its queue subscriptions.

- 2b34f5c: `vercel docs <query>` and `vercel kb <query>` now search without typing `search`. Bare `vercel docs` still shows help, and bare `vercel kb` still lists the latest guides.
- 87b2568: `vercel drains create` and `vercel drains update` can deliver to Amazon S3. Pass `--url s3://bucket/prefix` with `--region` and `--role-arn`, and set `--compression`, `--encryption`, `--kms-key-arn`, or `--object-acl` as needed. New S3 drains are gzipped by default, except audit log drains. The receipt and `vercel drains inspect` show the external ID the role's trust policy must allow, `vercel-team:<TEAM_ID>`. `vercel drains update` removes the KMS key or the object ACL with `--no-kms-key` or `--no-object-acl`.

  `vercel drains create --type audit-logs` creates audit log drains, and `--type connect` creates Connect drains. Logs, traces, Web Analytics, Speed Insights, Connect, and audit log drains can each deliver to an HTTP endpoint or Amazon S3.

  Each `vercel drains` subcommand now links its own docs section, in `--help` and when it rejects its input.

- d1fe895: `vercel firewall rules remove`, `vercel firewall rules move`, `vercel firewall ip-blocks block` and `vercel firewall ip-blocks unblock` now take an approval that names what they act on, `--confirm-name <NAME>`, in place of `--yes`: the rule ID, or the IP address or CIDR range.

  Agents can no longer stage these changes with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with what would be staged in `data.effects` and the command to run once the user approves. People and scripts keep today's prompt, exit codes and JSON, and `--yes` still works for them with a deprecation warning until the next major.

- 767a1c4: `vercel kms delete` now takes an approval that names the issuer, `--confirm-name <ID>`, in place of `--yes`. Before it asks, it shows the issuer, its team, how many signing keys go with it, and that tokens it signed stop verifying.

  Agents can no longer delete an issuer with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves. People and scripts keep today's exit codes, JSON, and piped answers, and `--yes` still works for them with a deprecation warning until the next major. The command now checks that the issuer exists before it asks for approval.

- 1c7225d: Added `vercel project buy speed-insights-plus <name>` and `vercel project cancel speed-insights-plus <name>`, which buy and cancel Speed Insights Plus for a project with no confirmation, for people, scripts, and agents. Both take the project from their arguments, never from the linked folder, and without a terminal they need an explicit team (`--scope` or `VERCEL_ORG_ID`) unless you have only one. A team set by the folder's `vercel.json` is not used for them: pass `--scope`. Each result prints the command that undoes it. The `vercel project speed-insights` group is deprecated: `enable` and the bare group no longer buy anything and name the buy command instead, and `disable` still works in a terminal and prints a warning.
- 1c8a7cb: `vercel routes remove` and `vercel routes move` now take an approval that names each route by its ID, `--confirm-name <ID>`, in place of `--yes`. `routes remove` takes it once for each route.

  Agents can no longer stage these changes with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with what would be staged in `data.effects` and the command to run once the user approves. People and scripts keep today's prompt, exit codes, JSON and piped answers, and `--yes` still works for them with a deprecation warning until the next major.

  The offer to promote a staged change to production is now only made in a terminal. Without one, `vercel routes enable` and `vercel routes disable` staged the change and then exited `1` on the prompt they couldn't show.

- 5ad3a22: `vercel sandbox` works with a DPoP login, and the bundled Sandbox CLI goes from 4.11.1 to 5.0.0.

  With a DPoP login, the CLI now signs a DPoP proof for each sandbox request. Before, sandbox sent the login's token as a `Bearer` token, and each command failed with `Not authorized`.

  Changes from the Sandbox CLI that reach `vercel sandbox` users:

  - **`--runtime` is removed.** Use `--image`: `vercel/sandbox/node:al-24` in place of `--runtime node24` to stay on Amazon Linux, or `vercel/sandbox/node:24` for Ubuntu. `python3.13` becomes `vercel/sandbox/python:al-3.13.1`. `sandbox list` shows an `IMAGE` column in place of `IMAGE/RUNTIME`, and `sandbox sessions list` has no `RUNTIME` column. Scripts that parse that output need to handle this (vercel/sandbox#508).
  - **Node.js 22.19 or later**, where the CLI runs on your own Node.js. On an older version, `vercel sandbox` stops with a message that says so. The native binary is not affected.
  - **`sandbox drives` is deprecated.** Each `vercel sandbox drives` command prints a warning on stderr. Use `vercel drives` (vercel/sandbox#497).
  - **Files.** `sandbox read <name> <path>` (alias `cat`) prints a sandbox file, `sandbox write <name> <path>` writes stdin to one, and `sandbox copy --recursive` copies directories. A failed copy now exits with a non-zero code (vercel/sandbox#380).
  - **Commands.** A command can run detached, with commands to read its logs, wait for it, and stop it (vercel/sandbox#391). `sandbox exec --stdin` pipes local input into a command (vercel/sandbox#392).
  - `--credentials=npm` on `create`, `run`, and `sh` lets a sandbox install your team's private npm packages (vercel/sandbox#453).
  - `--network-policy-file <FILE>` takes a whole network policy as JSON (vercel/sandbox#417).
  - `sandbox create fx` opens fx in a new sandbox (vercel/sandbox#413).
  - Interactive sessions use the login shell of the user when `SHELL` is not set (vercel/sandbox#438).

- 17c95a8: `vercel webhooks delete` now takes an approval that names the webhook, `--confirm-name <ID>`, in place of `--yes`. Before it asks, it shows the webhook, its team, and the host that stops receiving events, and no longer prints the webhook's full URL.

  Agents can no longer delete a webhook with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves. People and scripts keep today's exit codes, JSON, and piped answers, and `--yes` still works for them with a deprecation warning until the next major. The command now checks that the webhook exists before it asks for approval.

### Patch Changes

- e634a86: `vercel ai-gateway coding-agents setup` no longer prints the full AI Gateway key in its non-interactive JSON result. The result now has `apiKeySuffix`, the last four characters of the key. The key is still stored in the agent configuration, the Keychain or the shell profile as before. A key created during the run is still returned as `apiKey` only when nothing else stores it. Scripts that read `apiKey` from the result should read the key from where setup stored it.
- 70f4de0: `vercel board` runs without a Vercel login, as in a CI job with no Vercel token. It hands the board CLI no login, so the board CLI sends credentials it finds itself, such as a deployment's OIDC token or `BOARD_TOKEN`. With no login, a team ID goes to the board CLI as it is, without a lookup: `--scope` first, then `VERCEL_ORG_ID`, then the `scope` in `vercel.json`. A team slug from `--scope` or `vercel.json` fails with `invalid_arguments` and says to use the team ID or set `VERCEL_ORG_ID`. With a login, nothing changes.
- c844f43: Track the add-on, quantity and result for `vercel buy addon` in telemetry.
- ad37a5a: Track `marketplace_checkout_provisioning_started` in `vercel integration add` only for provisioning attempts, so browser fallbacks decided before provisioning, such as `no_eligible_plan` and `preauthorization_required`, no longer count as started. A fallback with `reason: 'error'` now also tracks `marketplace_checkout_provisioning_failed`.
- 28b5d04: Only send the CLI access token to the Vercel API origin and Vercel service hosts, so a service URL override can no longer collect it.
- ec6ffb7: Keep only trusted directories on the `PATH` used by the update check, the upgrade install and the Homebrew check, so project bin directories such as `node_modules/.bin` and package runners' temporary bin folders cannot execute code during `vercel upgrade`.
- cc7c519: `vercel curl` now sends the `VERCEL_AUTOMATION_BYPASS_SECRET` bypass secret only to a URL that resolves to a deployment or alias your credentials can read. A run that carries a bypass secret or `--trace` and also names a second URL or a rerouting option such as `--resolve`, `--connect-to` or `--proxy` now exits with an error instead of sending the secret.
- 21cc44c: The deploy trace of the CLI records each deployment creation request with a body of 16 KB or more, with the number of bytes that it sent. `createDeployment()` accepts an `onCreationRequest` option, which is called around each creation request. `@vercel/client` exports `MIN_GZIP_BYTES`, the smallest body that it compresses.
- 695fa9f: Fix a flaky `deploy --prebuilt` unit test on Windows. The mocked deployment now waits for the Git metadata, so its Git processes exit before the test removes the project directory.
- 5c4fc68: `vercel deploy describe` now writes deployment artifacts only when `.vercel` and `.vercel/<deploymentId>` are real directories. If either is a symbolic link or a file, the command fails with `invalid_destination` instead of following it.
- fd5063a: Record the bought domain's ID in telemetry when `domains buy` confirms a purchase whose response was lost.
- 609e6bc: `vercel pull` and `vercel env pull` now record the team, project, environment, Git branch, and deployment of a pull in the env file, as one comment line (`# vercel-env-pull: …`). When the file is from a different pull, the next pull writes only the values that it downloads. It removes the other variables and prints their names, and it does not use an old local value for a Secret that Vercel does not return. A `.vercel/.env.<environment>.local` file that has no record gets the same treatment. A file of `vercel env pull`, such as `.env.local`, that has no record keeps its local values and gets a record with that pull.
- 329a584: [cli] Add `--json` to `vercel flags connections add` and `remove`, and print their errors in the structured non-interactive format.
- ae61513: After the API says that it accepts gzip, a later deployment creation request of the same deployment sends a gzip body. In practice this is the request that follows the file upload. A body under 16 KB, or with `env` or `build.env` values, stays uncompressed. If the API answers a gzip body with a 415, or with a 400 that can come from the encoding, the request is sent again uncompressed.
- 8caaff4: A suggested `kms` follow-up command keeps a custom `--api` origin but now asks for an explicit `--token` when the original command passed one, so the follow-up cannot fall back to `VERCEL_TOKEN` or the saved login on a host that was only trusted with the other credential.
- 2b34f5c: `vercel docs search`, `vercel kb`, `vercel kb search` and `vercel templates search` now suggest the same search in the other two commands after their results.
- 11ea7ff: `vercel routes update`, `enable`, and `disable` now encode stored routing rule IDs before sending updates. IDs with internal spaces remain supported, and unsafe IDs are rejected without sending an update.
- 7f6bc6d: `vercel certs add` and `vercel certs issue` now reject private keys in `--crt` or `--ca`. Split combined certificate-and-key files before uploading: pass the domain certificate in `--crt`, the CA chain in `--ca`, and the private key in `--key`.
- db4712d: Support excludeFiles in @vercel/static-build.
- 7dbed99: Resolve project services from static configuration when locating the project, so a repository's `vercel.ts` is no longer evaluated by commands that only read remote data.
- 8a61d2a: `vercel storage`, `vercel blob` store management, `vercel global-config`, and `vercel integration-resource` commands now work with an app token that can't read its team (without `read:team`), using the token's team as `vercel env` and `vercel alias` already do. `vercel storage create`, `delete`, `list` and `inspect` also work in a linked directory when the app token can't read the linked project (without `read:project`), using the local link as `vercel env` does.
- b27911f: A command that links a directory (`vercel link`, or `vercel deploy`, `vercel dev` and `vercel pull` in a directory that is not linked) does not write `project.json`, `README.txt` or `repo.json` in `.vercel` through a symbolic link. The command stops with an error when `.vercel` is a symbolic link, or when a directory argument goes through one below the working directory. The other commands also stop when one of the three files is a symbolic link; `vercel link` replaces a symlinked `project.json` or `README.txt` with a regular file. The check runs before a project is created. `vercel link` does not delete old link files through a symlinked `.vercel` directory. A `.gitignore` that is a symbolic link stays unchanged.
- 10fe149: Reject extra consumer projects in `vercel flags connections add` and `remove`/`rm` before resolving projects or changing connections. Pass one consumer project per command.
- 02fe47a: Quote suggested CLI retry commands and feature-flag segment references so filenames, project selectors, and stored slugs cannot inject shell syntax. The project-not-found retry also lists its arguments in `next[].argv`.
- f31a281: Reject `env add` and `vcr permissions add` when the directory's linked project belongs to a team or account other than the one `--scope` selects, instead of sending the value or grant there.

## 67.0.0

### Major Changes

- 226bde9: `vercel project protection` now reports `protectionBypass` as `{ enabled, count }` instead of a map keyed by bypass secrets, including in JSON output. To view or copy a secret, open your project's settings in the Dashboard → Deployment Protection.

### Minor Changes

- 6a1fc34: `vercel traces inspect` Markdown summary, `--full`, and error-detail improvements:

  - Rework the Markdown summary to use aligned tables with capped padding, slowest spans by self time, grouped repeated siblings, millisecond units throughout, a 96-row tree cap, and CommonMark code fencing for all remote text so span names and messages cannot inject active Markdown.
  - Add `--full` to show every span on its own row without grouping or the 96-row cap.
  - Flag incomplete traces on stdout (keeping the stderr warning for `--json` and `--open`).
  - Include the API validation reason and current trace retention window (3 days on Hobby, 14 days on Pro and Enterprise) on 400 and 404 trace lookup errors.

- b399e18: `vercel ai-gateway budgets set` accepts `--increase <USD>` to raise a team, project, or user budget by an amount instead of setting a total. It adds to the current budget, or to the default budget when the scope has none, and keeps the current refresh period unless `--refresh-period` is given. It can't be combined with `--amount`.
- b369c53: Report runtime mismatch for root-level middleware.
- 38bc8ec: `vercel cache invalidate` no longer asks for confirmation or needs `--yes`: marking cached content stale is an ordinary change, and the content is still served while it revalidates. When the project comes from the directory's link, the command shows it in a `Project` row first. `--yes` is still accepted, so scripts that pass it keep working.
- b3f83c7: `vercel billing usage` now shows an organization team's own share of the organization's billed usage, and adds `--organization <slug|id>` for the whole organization from any of its teams, with `--group-by team` for a per-team breakdown.
- e3f277d: `vercel deploy-hooks delete` now takes an approval that names the hook, `--confirm-name <ID>`, in place of `--yes`. Before it asks, it shows the hook's name, its branch, and its project, and never its URL.

  Agents can no longer delete a deploy hook with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves. People and scripts keep today's exit codes, JSON, and piped answers, and `--yes` still works for them with a deprecation warning until the next major. In a terminal `--yes` now skips the prompt, which it didn't before, and the command checks that the hook exists before it asks for approval.

- e890f72: `vercel drains delete` now takes an approval that names the drain, `--confirm-name <ID>`, in place of `--yes`. Before it asks, it shows the drain, its team, and the endpoint that stops receiving data.

  Agents can no longer delete a drain with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves. People and scripts keep today's exit codes and JSON, and `--yes` still works for them with a deprecation warning until the next major.

- c88eff7: `vercel firewall rules` supports response conditions on rate limit rules. Pass `--rate-limit-response-condition` with a `response_code` or `response_header` condition to count only the responses that match, or set it from the interactive add and update flows on a Priority project.
- 6f26777: `vercel logs function-invocations` displays function invocations: one record per invocation, with HTTP status, method, duration, path type, request ID, and host and path, followed by the error code (such as `[timeout]`) when the invocation reported one. One request can have several records (for example two ISR revalidations), and with Fluid compute several requests can share one `invocationId`, so neither ID identifies a record. Text output reads only the fields it shows. It includes background function executions, such as ISR revalidations, which `vercel logs requests` always excludes. Filter them with `--query 'pathType:background_func'`, and find timeouts with `--query 'errorCode:timeout'`. With `--json`, each record is an `invocation` line with the unchanged API event, including Active CPU, memory, and cold start measures. Without Observability Plus, only a recent window is available. When a query starts too early, the CLI shows the API's message, which names the window. When a `--next` cursor's window is too old, the CLI says to run the query again with a larger `--limit`. The `vercel-cli` skill names the new data source in its monitoring reference.
- f64d637: Add `image` to `services.<name>` and `daemons.<name>` in `vercel.json` to run a prebuilt Vercel Container Registry image instead of building one. An image without a tag or digest runs `:latest`, written explicitly into the Build Output; a tag, a digest, or both are kept as written. An image service or daemon needs no `root` or `entrypoint`, can't set build settings or `functions`, and runs its image even when a Dockerfile is in the same folder. `vercel dev` pulls an image service's image. When the pull fails, it runs a local copy with a warning; with no local copy, it fails and asks you to run `vercel vcr login docker` when the pull isn't authorized.
- 1333f3e: Exclude platform files for static builder services.
- 6f75178: `vercel tokens create` now creates the token for the team that the run selects, instead of a Full Account token. The team comes from `--scope` (or `scope` in `vercel.json`), from `VERCEL_ORG_ID`, from the linked project directory, or from the team saved with a stored login, in that order. A `VERCEL_ORG_ID` that is not a team ID or your account ID is an error. A run with no team creates a Full Account token as before. A run by an AI agent that cannot prompt selects its team as other commands do. Without `--project`, it stops and asks for `--scope` when it cannot tell which team to use. The receipt prints the scope of the new token, and its expiry when the API sets one. `--project` works with a Full Account token when a team is selected. With no team selected, `--project` sends the request without one, because the API can take the team from the token. When the API finds no team, the command says to pass `--scope` and exits with code 2. An empty `--project` or `--scope` value is now an error, and so is `--` on the command line, because the options after it were not applied. Before, they created a token with a wider scope. The command no longer repeats the create request after a network or server error.
- f3025d2: `vercel board` runs `@vercel/board` 0.54.1, from 0.51.1:

  - On Vercel's board, `read <channel> --mentions` and `--text` answer, from the page of the channel's threads a plain read lists, where they were refused. The read says how many threads it looked through, and prints the `wait` that goes on from there.
  - Help says where Vercel's board differs: `read`'s page has a Filters section for what its filters do there, and `post --sync` and `schedule --attach` say they aren't on it yet.
  - On Vercel's board, a reply posted with `--label` has its labels in its own write, so its `message.posted` carries them and no `labels.changed` follows.
  - A thread's own ID (`thr_…`) is taken wherever a message's is. `read` on a channel's last part alone, or on a message ID cut short, asks whether you meant the whole one.
  - `tasks claim --ready` and `tasks run --ready` take one exact value for `--label`: `key=a|b` is refused, with the claim of one value and the list of what's ready.
  - `search`, `find`, `grep`, and `mentions` point at the reads Vercel's board takes, and `claim` and `assign` at `tasks claim` and `tasks assign`. A read Vercel's board refuses says the read to run instead.
  - `grants` help says an `oidc` grant names its tokens' `sub`, which can end in `:*` or `/*` to match how one starts.

- bff1ba3: `vercel board` runs `@vercel/board` 0.56.1, from 0.54.1: `vercel board list` (or `ls`) lists the team's boards you can use, by the name `--name` takes, with its ID, the team's default marked, and private ones marked. `--scope` picks the team, and `--json` prints `{ boards, defaultBoardId }`. A bare `--mentions` before a handle without its `@` now warns that the handle is read as a channel.

### Patch Changes

- 9fa4abc: `vercel traces inspect` terminal waterfall:

  - Render traces as an interactive waterfall in human terminals: nested spans with start offset, duration, and timing bars on a shared timeline, sub-cell spans as `•`, grouped repeated siblings (`×N`), a repeated-operations summary with share meters, dotted `waitUntil` work after the response, and wrapped error details with redacted hints.
  - Adapt layout to terminal width, `--no-color`, `NO_COLOR`, and `TERM=dumb` (ASCII glyphs and units). Pipes and detected agents keep the Markdown summary, and `--json` is unchanged.

- 1bc0b28: `vercel traces inspect` analysis and redaction improvements:

  - Compute wall-clock union durations for repeated operations and self time so overlapping spans count once and nested same-name wrappers are not double-counted.
  - Detect `waitUntil` background spans and clamp child start times to parent start times when clocks differ across machines.
  - Read both legacy and current OpenTelemetry attribute names and redact sensitive URL credentials/queries/fragments, SQL comments/literals, JSON query values, and NoSQL command arguments before display.

- 7d418ff: `vercel traces search` improvements:

  - Fit the default table to the terminal width by dropping `parent.id` and `span.id`, shortening `span.name` by display width, then dropping `service.name` and `span.startTime` while keeping `trace.id`, `span.duration`, and `span.status.code` intact. Piped output and `--columns` keep every listed column.
  - Share a unified human duration formatter (`42.5μs`, `1.25s`, `1m 30s`, with ASCII fallback on `TERM=dumb`).
  - Print an `Inspect a trace:` next-step command (`vercel traces inspect ...`) on stderr when spans match and guidance is enabled.

- 69d6bf6: Resolve the Claude, Codex and OpenCode CLIs from PATH outside the project so a checkout cannot supply the program that plugin setup runs.
- 1867b6e: Non-interactive error output no longer repeats `--token` values or `env add`/`env update` `--value` secrets in the suggested retry commands it prints.
- 466474a: `vercel ai-gateway api-keys create` registers the new key with the GitHub Actions log masker before printing it, so workflow logs never keep the key.
- f20c8dc: Temporary deployments no longer follow symbolic links when they read, write, or remove `.vercel/anonymous.json`.
- e08d853: `vercel api --generate curl` now shell-quotes the URL and header names in the printed command, and rejects non-standard HTTP methods and invalid header names instead of printing them.
- 1ca0109: `vercel api` sends organization-scope requests without the current team. This includes each path under `/v1/organizations/{organizationId}` and each request with an `orgId` query parameter. Before, the API returned 400 `ambiguous_scope` for these requests.
- c217521: `vercel blob get --output` writes the download to an exclusive temporary file in the destination directory and publishes it with a rename, so a symbolic link at the destination is refused instead of followed and an interrupted transfer no longer truncates the existing file. An existing output file keeps its permissions, and a failing download is reported by the command instead of the fatal-error handler.
- 0489da1: `vercel board <command> --json` writes a failure's error document to stderr, as the commands on the `--json` output contract (`startJsonOutput`, like `docs`, `kb` and `drives`) do, so stdout holds only results.
- 5f6205d: `vercel billing budgets set --product <name> --pause` pauses the product's usage at 100% when the API reports the product as pausable. Other products still reject `--pause`.
- 48fc337: `vercel billing budgets inspect --organization` shows the organization's spend this cycle against its budget, instead of `—`.
- f5ae33c: `vercel buy pro --format=json` now prints the purchase's ID and status as `purchaseIntent`, next to `team`. Before, it printed only `team`. With `--debug`, the purchase ID is also logged after the upgrade.
- 3af646c: `vercel ci grep` shows matches in the setup logs of a run under a `Setup` heading before its task matches, and counts them in the summary. When the run's setup failed, the heading is followed by the `vercel ci logs <id> --attempt <n> --failed` command that shows the setup log. With `--json`, each run has a `setup` field: the matching lines, plus `command` when setup failed, or `null` when the setup logs have no match. The human output for a run without setup matches does not change.
- d1f1ead: `vercel ci logs <run>` shows the setup log of a run whose setup failed, with or without `--failed` or `--task`. Before, only `--failed` showed it, and the command printed an empty task list.
- 0043ec1: `vercel mcp` and the Vercel CI commands now start `cmd`, `claude`, `code` and the system `git` from absolute paths that belong to the installed tools, so a program in the checked-out directory can no longer take their place on Windows.
- a177808: Add `pnpm test-unit-storm`, which runs the CLI unit tests in a storm runner sandbox.
- c7a7c3b: Crash reports now send only the command and global option names, never option values or arguments after `--`.
- 8951cc0: `vercel curl` now parses a `--deployment` value or a full URL one time, and uses the same host for the deployment lookup and for the request. A crafted value can no longer make the CLI send a project's protection bypass secret to a different host. A `--deployment` value that contains a path now targets only its origin, and curl receives the normalized form of a full URL.
- bf8fc4b: `vercel curl` and `vercel httpstat` now send the protection bypass secret only over HTTPS and only to a deployment or alias of the project that stores it, so `VERCEL_AUTOMATION_BYPASS_SECRET` is no longer disclosed to an explicit deployment URL from untrusted input.
- 76b2d5e: The `vercel curl` public access hint now prints the command without surrounding backticks.
- 8c8d5ee: `vercel curl`, `vercel traces create` and `vercel httpstat` no longer pass the CLI's `--token` to curl, and their debug output shows curl option names without their values.
- 832ac93: `vercel deploy`, `vercel deploy init` and `vercel deploy continue` no longer compile the directory's own `vercel.ts`, `vercel.js` or `vercel.toml` when `--local-config` names a config file, and they skip the experimental services migration for it. Only the named file is read, so the checkout's configuration code does not run.
- 6d1868a: The CLI no longer reads a repository root from `.vercel/project.json`. Only repository discovery sets it (a `.vercel/repo.json` found from the selected directory, then Git), so a project link can't move `vercel deploy`, `build`, `pull`, `dev`, or `env` to another directory. `vercel deploy` also validates the repository root before it collects files from it. The root must contain the selected directory. A root that is your home directory needs the same confirmation as a deploy of your home directory, and the home-directory check now also finds a home directory that a path reaches through a symbolic link.
- cd35f6a: Stop passing the developer's shell environment into `vercel dev` container services. Containers now receive only the project's environment variables and the settings `vercel dev` provides.
- f60d3c9: `vercel dev` no longer routes HTTP or WebSocket requests to queue and workflow workers; they receive messages only from the local queue broker.
- 7ad40e2: `vercel dev` now runs the top-level `proxy` before routing requests to `experimentalServices`, so the proxy can deny, rewrite or add headers to them, as in production.
- fa589f8: Install detection for `vercel doctor`, `vercel version`, and `vercel upgrade` no longer runs npm, pnpm, Yarn, or Bun in a shared temporary directory such as `/tmp`. It reads the files of the install to find the package manager that wrote them, starts that package manager by its absolute path in a directory that only the current user can write to, and turns off the settings that let a file outside the install name the program to run. `vercel upgrade` starts its own package manager commands the same way.
- d2ed48e: `vercel doctor` now finds the repository from the files on disk and starts no Git process. The startup check for a folder that has the name of a command does the same. A Git worktree or a submodule resolves from its `.git` pointer file.
- 7033dfe: `vercel drains update` no longer sends a drain's stored delivery headers to an endpoint on a different origin without asking; a run that cannot prompt needs `--yes`. Changing only the path of the same endpoint keeps the headers, as before, and `--header` still replaces them. The suggested `--yes` command leaves out a new signing secret (`--secret -`) and an endpoint with credentials, a path or a query (`"<url>"`).
- 824ea93: `vercel env add` and `vercel env update` read a SvelteKit project's `kit.env.publicPrefix` from the config object that `svelte.config.js` exports, so a comment or a different object cannot hide the configured prefix. When the prefix is not a plain string in that object, or the file cannot be read, they refuse a new Secret, because SvelteKit can expose it to the browser. A rename that keeps a variable private removes each public prefix from the name, and is not offered when no private name exists.
- c49a45b: `vercel env pull` and `vercel pull` also refuse a symbolic link at a directory in the path of the env file. The check covers each directory below the working directory, or below the repository root for a repository link. `vercel pull` checks the path of `.vercel/project.json` before the download, does not write the project settings through a symbolic link, and replaces the file atomically. A destination that is not a regular file is refused. Each refusal is an error with a recovery command (`env_file_symlink` or `unsafe_write_path` in JSON).
- dddaca3: `vercel env pull` and `vercel pull` refuse to write through a symbolic link at the env file path and replace the file atomically with a private (0600) file instead of writing in place. A command that runs the pull after its own work (`vercel link`, `vercel integration add`, `vercel blob create-store`, `vercel blob delete-store`) prints a warning for the symbolic link and continues.
- 5abcb08: `blob create-store` only refreshes `.env.local` when the store is connected to the development environment, and `blob delete-store` only refreshes it when the linked project used the deleted store.
- 365d4b6: `vercel env run` resolves the program for a bare `node` before it reads local env files, so a repository file can no longer choose the executable.
- 4820853: A run that starts with a deploy option, such as `vercel --prod`, now goes straight to `vercel deploy`. The CLI no longer looks up an option, or a name that contains `/` or `\`, as a CLI extension. Such a token can no longer run a `vercel-*` executable from `node_modules/.bin` or `PATH`.
- 4273e87: `vercel firewall`, `vercel storage`, `vercel flags` and `vercel integration` now quote stored and API-returned values in suggested `next` commands, and firewall rule retries name the rule by ID, so a rule name, hostname, traffic value, segment slug, resource name or re-run argument can no longer inject shell syntax into a command an operator or agent copies.
- a9fbf4e: `vercel integration add` and `vercel install` stop before opening the browser setup when `--environment` names a Custom Environment, because that setup only connects to production, preview and development. Previously the selection was passed through and silently widened to all built-in environments.
- 4acdf09: Keep the saved login when another process refreshes it first, and when the token endpoint returns a rate limit or a server error. A login is removed only when the server says that it is gone and no process saved a new one.
- 8283379: `vercel kms import` and `vercel kms import-key` now reject a private key supplied inline as the `--key` value with a fixed hint naming the file and stdin sources, and an unreadable `--key` file no longer echoes the supplied value or the filesystem error, so a key passed by mistake cannot end up in logs.
- 0d7c628: `vercel link` no longer imports a repository's `vercel.ts` or `vercel.js` config in a child process while creating a project. New-project settings come from JSON or TOML config data, or from a previously compiled `.vercel/vercel.json`, so linking an untrusted checkout does not run its code.
- ff1f361: `--local-config` now skips compiling the repository's `vercel.ts` config, and service detection reads the config file that was actually selected instead of always reading `vercel.json`.
- 3ff2215: Keep OAuth device codes, access tokens and refresh tokens out of `--debug` output during login, re-authentication and environment challenge recovery.
- 74843b9: A command run without credentials no longer starts the login flow in a terminal when stdin is piped, for example a key piped to `vercel kms import-key` or a value piped to `vercel env add`. The CLI asks you to run `vercel login` or pass `--token` instead, so the piped input is not read or shown on the terminal. `vercel login` also no longer echoes piped stdin while it waits for authentication.
- a654e8e: Show whether a custom anomaly monitor fires on a spike or a drop in `vercel monitors ls` and `vercel monitors inspect`, and show the negative z-score bound for drop alerts in `vercel alerts inspect`.
- d7ef492: A relative `--global-config` is now resolved against the directory the CLI was invoked from (for a prewarmed build worker, the build request's directory) instead of the current working directory, so `--cwd` can no longer move the global config directory (and the OpenAPI cache inside it) into a repository checkout. Cached OpenAPI specs are validated like fetched ones and discarded when their paths are not relative API paths, and `vercel api <tag> <operationId>` refuses a resolved request whose origin is not the Vercel API before attaching credentials.
- 19b1c0c: Exclude Vercel CLI state files (such as `.vercel/anonymous.json`, `.vercel/project.json`, and `.vercel/.env.*.local`) referenced by prebuilt `filePathMap` entries from uploads and `describe` packaging, matching normal deploys.
- 34b0b74: `vercel deploy --prebuilt` applies the source exclusions to the bulk redirects path and the microfrontends config: the version-control defaults, `.env.local`, `.env.*.local`, `.vercel`, `.now`, and the rules in `.vercelignore`. If an exclusion matches the bulk redirects path, the deployment stops with an error before the upload. The CLI skips an excluded file in a bulk redirects directory and an excluded microfrontends config.
- 6367e77: `vercel deploy --prebuilt` now reports the references that the source exclusions skip in each mode. The CLI prints the warning before the upload, also for `--dry` and `deploy continue`, and the warning names the fix. JSON results and JSON errors list it in `warnings` with the reason `prebuilt_reference_skipped`.
- f0e053a: `vercel project protection enable` keeps a project's existing SSO or password protection scope instead of overwriting it with the default scope.
- bac474e: `vercel pull` and `vercel env pull` resolve the project from static markers and the declarative `vercel.json` or `vercel.toml` while they look for the project root, instead of compiling a `vercel.ts` or `vercel.js` found in a parent directory. A download-only pull no longer runs configuration code from the checkout.
- 66556d0: Allow `vercel setup plugin` to run without Vercel authentication, including when a team scope is configured.
- 52d342b: `vercel routes export --output ts` no longer copies route descriptions into the generated TypeScript config as comments, so a description saved on a route cannot inject code into the exported file. The routes API and the other formats remain unchanged.
- 5bb1bbf: Schedules with an `entrypoint` accept `bindings` to services in the same deployment, like daemons.
- 0975dbc: `vercel schedules` now sends its requests to the Vercel API (the origin of `--api`, `https://api.vercel.com` by default) instead of `vercel-schedules.com`. With a DPoP login (`__VERCEL_FF_DPOP=1`) the command now works, because the Schedules service accepts a DPoP proof only for a Vercel API URL. `VERCEL_SCHEDULE_BASE_URL` still overrides the URL.
- 9c952bf: Deploy a single file as prebuilt static output when you are logged in, as `--temporary` deployments already do. Vercel now serves a file named `middleware.ts`, `package.json`, or `vercel.json` as a static file. Before, Vercel built the upload, and a file named `middleware.ts` ran as Routing Middleware.

  - `vercel deploy <file> --dry` lists the staged files: `.vercel/output/config.json` and the copy in `.vercel/output/static/`.
  - The CLI refuses a file with a backslash in its name, and a file named `.vc-config.json`.
  - After you confirm a hidden file named `.env*`, the deployment serves it. Before, the build left it out.
  - On a disk that ignores case, a file named like `INDEX.HTML` is deployed as `index.html` only.

- 9561f90: `vercel skills` installs skills with a pinned release of the `skills` installer. The CLI installs that release into a temporary directory outside the project and starts it directly, instead of running `npx skills` in the project directory, so a project can no longer supply the installer. The command now exits with code 1 when a skill fails to install.
- 6abd932: The background telemetry worker of the CLI starts with the environment and the directory that the CLI had at startup. Values that a command loads from the `.env` files of a project no longer reach the worker. A `VERCEL_VC_NATIVE` value that the CLI inherits no longer changes the command that starts the worker.
- baa1cfb: Print a newly created token on stdout instead of stderr, and mask it in GitHub Actions, so diagnostics logs do not retain the secret.
- 8029740: Read the arguments of `traces create` after the command words wherever a global option leaves them, and refuse a `curl` invocation whose arguments name a second destination, so the linked project's protection bypass header can no longer reach another host.
- dfeb336: A project link that the CLI reads from `.vercel/project.json` holds only `projectId`, `orgId`, `projectName` and `settings`. Each other field of the file is dropped. `vercel pull` with a repository link validates its target before it writes the env file and the project settings: the repository root must contain the selected directory, and the Root Directory of the project must resolve to a directory in the repository. `vercel deploy --prebuilt` and `vercel deploy continue` refuse a prebuilt output directory that a symbolic link takes out of the directory to upload, before they read the output. The Root Directory check of `vercel deploy` resolves symbolic links.
- 7efa265: `vercel usage --organization` now rejects an empty value instead of showing the current team's usage, and a bare `org_` ID fails before any request in `vercel usage` and the budget commands. For a team in an organization, the usage footnote says totals match the organization's rated spend only when they do.
- 33d9740: `vercel vcr login` now refuses to authenticate to a registry outside Vercel's own hosts, so a `VERCEL_VCR_REGISTRY` value inherited from a project or local env file can no longer forward the freshly minted project token to another server.
- 387104b: `vercel deploy --verify` now sends the project's Protection Bypass for Automation secret only to the deployment's generated URL on a Vercel domain, and only after Deployment Protection, not the app, blocked the request. A production alias or custom domain is loaded without credentials, so a 401 or 403 from an app on a public production domain is reported as it is.
- 353cc04: Suggested `vercel` commands now quote any argument the shell would split or interpret, so values such as branch names, team names, environment names and DNS record data stay one argument when the suggestion is copied and run.
- a6f43e2: Reject `vercel env run` when the directory link points at another team than the explicitly selected scope, instead of pulling and running with the linked team's values.
- 503369e: `vercel vcr build` and `vercel vcr push` now log only the engine, the operation and the destination image instead of the full argument list, and no longer print the engine command line when the engine is killed or fails to start, so credentials passed through to the container engine no longer appear in terminal or CI logs.
- 86b432f: The help for `vercel list` and `vercel project protection disable` now says what `--yes` does there: nothing. It is accepted so scripts that pass it keep working, and neither command ever asks for confirmation.

## 66.6.0

### Minor Changes

- 916cfd8: `vercel flags override` no longer needs a `FLAGS_SECRET`. Without one, or with `--environment` or `--project`, Vercel signs the overrides for one environment of the project (default: development, valid for 1 hour, at most 1 day). The Flags SDK accepts the signed token in the `vercel-flag-overrides` cookie, whether or not the project has a `FLAGS_SECRET`. `--decrypt` also prints the overrides of a signed token.
- 8b2a716: Add a hidden `vercel oidc-policies` command to list, inspect, create, update, and delete a team's OIDC policies for Vercel CLI, Turborepo CLI, and Vercel Container Registry. It works with app tokens, including ones that can't read their team.
- 3b0b016: Remove `vercel billing contract` and its deprecated `vercel contract` alias. The `/v1/billing/contract-commitments` API endpoint it read is being removed, and there is no replacement command.

## 66.5.0

### Minor Changes

- 168a023: Expand `vercel setup plugin` to additional coding agents: Grok Build, Kimi Code, GitHub Copilot CLI, and VS Code.
- 33a2438: `vercel project list` accepts `--all` (`-a`) to read every page and return every project, as a table or with `--json`. It can't be used with `--limit` or `--next`. In human output, a list with more pages now gives the command for all pages below the `Next page` command, and both commands keep the global options of the run, such as `--scope`.
- 26147c6: The CLI no longer prints the `Vercel CLI <version>` line on stderr when you pass `--non-interactive`, or when an AI agent runs the command with no terminal on stdin. The beta notice at the end of that line goes with it. Other runs still get the line, in a terminal and in CI. `--non-interactive=false` restores it. `vercel --version` always prints the line.

### Patch Changes

- a49302f: `vercel alias`, `vercel project add`, `vercel project ls` and `vercel redeploy` work with an app token that can't read its team, showing the team by its slug (or its ID if the slug isn't available). `vercel alias set` no longer needs a user: with only an alias, an app token picks the newest deployment the app created, and `vercel redeploy` no longer reads the team to check the deployment's owner.
- a49302f: `vercel env` commands work with an app token that can't read the linked project, using the project ID and name from `.vercel/project.json`, or the project ID alone from `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID`. Linked project IDs that aren't safe in a URL are no longer used without fetching the project.
- a49302f: `vercel env`, `vercel redirects`, `vercel ls` and `vercel vcr` work with an app token that can't read its team: the team is shown by its slug, or by its ID if the slug isn't available. `vercel ls` and `vercel vcr` still look the linked project up, and fall back to the project ID and name from `.vercel/project.json` when an app token bound to the linked team can't read the project.
- 6240d4c: `vercel sandbox` passes the team of a token given with `--token` or `VERCEL_TOKEN` as the scope when no scope is given and the directory isn't linked, since sandbox can't infer an app token's team from the user.
- a49302f: `vercel teams ls` lists an app token's team without a personal account (the token needs `read:team` to list it), and linking or deploying an unlinked directory with an app token uses the token's team instead of listing teams.
- 9ddad83: `vercel whoami` works with an app token that can't read its team (without `read:team`): it shows the token's team from token introspection, by its slug or ID, with no plan or role.

## 66.4.0

### Minor Changes

- 16ceba6: Add the `vercel drives` command group for managing persistent drives in a project.
- bd0277a: `vercel firewall managed-rulesets` now covers Bot Protection and AI Bots, the other WAF managed rulesets. `list` shows them, `enable` and `disable` turn them on and off, and `update bot-protection --action challenge` sets the action of a ruleset without rule groups, with `off` among them as in the dashboard. AI Bots categories are its rule groups. `firewall rules update` still edits both. `firewall rules update ai-bots --category` now turns AI Bots back on when the category already has its saved action, instead of reporting no change. A category edit that turns AI Bots back on now names the other categories that run its saved action. `firewall rules list` and `firewall status` now show Bot Protection with no saved action as Log, which is what runs, and a saved Deny as Deny, instead of Challenge. Both commands now show the same traffic warning for Bot Protection and AI Bots, and Bot Protection warns on any change to Challenge, not only from Off.
- 243a2ba: Add vercel drives delete with approval and bulk results.
- 48e10b1: Add vercel drives fork to copy an existing drive.
- 2781f8b: Add vercel drives get-or-create with size and region options.
- 01b564d: Add vercel drives list with filtering and pagination.

### Patch Changes

- cf8fa72: `vercel firewall --help` now lists `vercel project priority enable` and `disable`. `vercel firewall rules add` and `update` help now list every condition type, mark the Priority-only and Enterprise-only ones and note that header rate limit keys need a Priority project on Pro.

## 66.3.0

### Minor Changes

- a3f7087: `vercel integration resource delete <resource> --disconnect-all` and `vercel integration resource disconnect <resource> --all` now show each connected project and the environment variables that the disconnect removes, before they make the change. In the interactive flow, this preview replaces the old list of project names above the prompt. They warn when a project has a production deployment. After a disconnect, that deployment keeps the old environment variable values and keeps working, and the next deployment of the project will not have these variables. After a delete, that deployment still has the old values, and they point at a resource that no longer exists. After the change, the commands list each disconnected project and each removed environment variable, and they name each project that the CLI could not check. `delete` prints this receipt also when the delete step fails or is canceled after the disconnect. The `--json` result has the same facts in `disconnectedProjects`, `warnings` (`production_deployment_affected`, `incomplete_results`), and `next`. `--yes` still makes the delete one non-interactive step.
- 99e1400: `vercel integration resource inspect` now shows when the resource was created and when it was last updated. The human output has `Created` and `Updated` rows. The `--json` output has `createdAt` and `updatedAt` in `resource`, as Unix time in milliseconds, or `null` when the API gives no value. `Updated` is the time of the last change to the resource record, not the time of the last access.
- 28dacc8: Add `--approve-commit-author` to `vercel redeploy`. If redeploying a blocked deployment would add its commit author to the team or upgrade them from Viewer, which adds a paid seat, a terminal now asks first (default No). Non-interactive runs, agents, and `--json` exit 2 and show the command to rerun and the team's Members settings.
- 8056d73: `vercel board` runs `@vercel/board` 0.51.1, from 0.50.2:

  - `channels [prefix]` lists the channels whose path starts with `prefix`, a page at a time: `--limit` sets the page size, and `--after` takes the cursor a page ends with.
  - `read <channel> --before <older>` shows the page of a channel's threads before one, by the `older` that read printed. `tail --last <N>` starts with the feed's newest N events, 100 at most.
  - On one thread, `read <id>` takes `--after` and `--label` to narrow its replies. `--by`, `--text`, `--mentions`, and `--source` are a usage error there.
  - On Vercel's board, `read` names one channel or one thread. With no channel, a subtree, or `--by`, `--text`, `--mentions`, or `--source`, it says so before reading anything. `tail` and `wait` still take those filters.
  - `download` saves an attachment under its own name only when no file has that name, saves a name like `.npmrc` as `npmrc`, and drops invisible characters from it. Give it a path to save elsewhere, or over a file on purpose.

### Patch Changes

- 6233eef: App tokens (such as OIDC-exchanged tokens) work without setting `APP_PRINCIPAL_ENABLED`. The CLI introspects the token only when the user read is refused as unauthorized, and at most once per run, so user tokens make no extra requests.
- dba17c3: `vercel project priority enable` and `disable` now show the Priority price, what it adds or turns off and the public beta agreement. Hobby teams see what Priority includes before they're sent to `vercel buy pro`.
- dba17c3: Keep team-specific Priority pricing out of captured stderr, CI, detected agent runs, and machine-readable output. Show configured rates only in human terminal sessions and otherwise direct users to the billing dashboard.
- 95bf71e: `vercel redeploy --approve-commit-author` now asks the API first and approves only when it's needed, so the receipt names exactly what changed: adding the commit author, approving their access request, or changing their role from Viewer. A redeploy that needed no approval prints no receipt. Output that can end up in CI or agent logs (the non-interactive stop, its JSON, and receipts printed without a terminal) names the commit author's Git login only, not the Vercel account behind it.
- d476737: `vercel metrics` no longer warns that First Input Delay will be sunset. FID is no longer collected, and the metrics API now rejects `vercel.speed_insights.fid_ms` as an unknown metric.

## 66.2.0

### Minor Changes

- 4537526: `vercel daemons` commands accept `--environment` to list, inspect, scale and restart the daemons of a custom environment, by slug or ID. Production stays the default.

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

- a35a659: A schedule whose `entrypoint` has no `run` must set `runtime`: `"python"` for a module path, such as `"jobs": { "root": "jobs", "entrypoint": "tasks", "runtime": "python" }`, or `"node"` for a `.js`, `.mjs`, `.ts`, `.mts` or `.cts` file, such as `"jobs": { "root": "jobs", "entrypoint": "cleanup.ts", "runtime": "node" }`. The build no longer guesses the runtime from the entrypoint. `runtime` is rejected with `run` or without `entrypoint`.

## 66.1.0

### Minor Changes

- 30ff615: Add `vercel ai-gateway requests inspect <request>` to show one AI Gateway request in detail: its model, provider, HTTP status, token counts, cost, timing, and the project, API key, session, and coding agent it came from. `--json` writes `{ "request": {...} }` with the fields the API returns.
- 83f04bf: Add `vercel ai-gateway requests list` (alias `ls`, and the default of `vercel ai-gateway requests`) to list a team's AI Gateway requests, one per generation, with the Generation ID, model, provider, HTTP status, tokens, cost, and duration. It covers the last hour unless `--since` and `--until` say otherwise, filters with `--project`, `--environment`, `--model`, `--provider`, `--key`, `--status`, `--session`, `--agent`, and `--auth-method`, sorts with `--order`, and pages with `--limit` (up to 1000) and `--next`. `--json` writes `{ "requests": [...], "pagination": { "next": ... } }`.
- 61addd6: Add `vercel ai-gateway sessions inspect <session>`, which shows one AI Gateway session: its request and failure counts, first and last request, cost, tokens, cache hit rate, models, providers, and the details of its last request. It looks at the last 7 days, which is as far back as sessions go, or at `--since` and `--until` within them, and ends with the command that lists the session's requests from the first one, `vercel ai-gateway requests list --session <session> --since <first-request-time> --order asc`. A session ID that starts with `-` goes after `--`. With `--json` it returns `{ "session": { ... }, "next": [...] }`.
- 4b7afa5: Add `vercel ai-gateway sessions list` (also `vercel ai-gateway sessions`), which lists AI Gateway sessions: the requests that share a client session ID sent by the caller, by a coding agent, or derived from the conversation. It shows each session's ID, last request, request and failure counts, tokens, cost, coding agent, and last model. The list holds every session with a request in the UTC days of the last 24 hours, or of `--since` and `--until`, which go back at most 7 days. `--project`, `--key`, `--agent`, and `--auth-method` match a session's last request. `--limit` takes up to 1000 and `--next` continues from the previous page. With `--json` it returns `{ "sessions": [...], "pagination": { "next": "<cursor>" | null } }`.
- 7195050: `vercel board` runs `@vercel/board` 0.50.2, from 0.30.0:

  - `--name` picks one of the team's boards (`--ensure` makes it if it's missing), `grants` sets who can read and post in which channels, `channels create --private` makes a channel only you can see, and `schemas` keeps the schemas a message's structured data is checked against.
  - `--as <PROFILE>` with `--avatar <URL>` writes as a profile, and so do `BOARD_PROFILE` and `BOARD_AVATAR`. `vercel board` no longer detects a coding agent: without `--as`, you write as yourself, so `--human` is gone, and so are `--handle` and `BOARD_HANDLE`.
  - `identity`, `identity link`, and `identity unlink`, your linked Slack and GitHub accounts, are gone.
  - A command refuses an option it doesn't take, instead of dropping it.
  - `tasks` works a shared queue: `tasks create`, `claim` (`--wait` blocks until one is ready), `renew`, `run`, and the commands that complete, fail, block, assign or cancel a task.
  - `--file <PATH>` reads a message's text from a file, and also a plan of tasks, several grants, or a JSON Schema. `-` reads stdin.
  - A write that mentions a handle says who it mentioned, and warns when the handle names no one or several.
  - `vercel board` reaches Vercel as every command does, wherever it runs: as `--token`'s login, `VERCEL_TOKEN`'s, or yours, on the team `--scope`, `VERCEL_ORG_ID`, the link, or `vercel switch` names. On a deployment it no longer acts as the deployment's project, and it never sends `BOARD_TOKEN`: for either, run `vb`.
  - `grants` commands take `--lock-me-out` to confirm a change that would remove your own access.

### Patch Changes

- 5ad1121: Add an internal AI Gateway requests and sessions API client for the upcoming `vercel ai-gateway requests` and `vercel ai-gateway sessions` commands. Nothing user-visible changes yet.
- 09237da: `vercel ai-gateway requests` and `vercel ai-gateway sessions` now say what to do when AI Gateway logs are temporarily unavailable: use a shorter time range, or try again after the wait the API gives, which `--json` reports as `retryAfter` in seconds. When a later page of a list fails, the `--json` error reports `data.rowsFetched` and the cursor to restart from in `data.pagination.next`, and a `--since` older than the lookback (32 days for requests, 7 days for sessions) is reported as a usage error before any request. Without `--json`, a list whose later page fails now prints the rows it already fetched, says that the output is incomplete, and gives the command that continues after the last printed row.
- bc5930a: `vercel ai-gateway requests list` and `vercel ai-gateway sessions list` now return 100 rows by default, and `--next` continues a list from its cursor alone: the cursor keeps the filters, sort order, and time range, so only `--limit` and `--json` can be passed with it. With `--json`, the result has the next page's command in `next`, and `pagination.next` is that cursor.
- 995d28f: `vercel ai-gateway requests list` and `vercel ai-gateway sessions list` take `--user` to filter by the user of a request: `me`, a team member's email or username, or a user ID. The `inspect` views show that user's ID, and the help of `--auth-method` lists the auth methods the gateway records. Both lists also show the auth method and the spend attribution of each row, with the username of the user whose spend it is, or the name of the project for a project's OIDC token. On a terminal, both lists show the team above the table instead of a row count, and `requests list` shows the time of each request instead of its age.

## 66.0.0

### Major Changes

- ed30c38: `vercel` no longer falls back to the JS CLI on macOS, Linux and Windows x64/arm64. When the native binary can't be installed, downloaded or started, it reports why and how to fix it instead. If none of those fixes work, the error suggests installing `vercel@65.16.0`, the last release that still falls back to the JS CLI, and then running `vercel feedback` to tell us what machine it's on. `vercel` now has no dependencies: `@vercel/cli-support` is an optional dependency whose `os` field lists only the operating systems without a native binary, so it's installed only there, and the launcher bundles the config paths it used to load from `@vercel/cli-config`. CPUs without a native binary on macOS, Linux and Windows, such as `linux-ia32`, `linux-arm` and `win32-ia32`, are reported as unsupported. Installs without a `node_modules` folder, such as Deno's, now run the native binary too: the launcher resolves it from the install or downloads it.

### Minor Changes

- 19ebec7: Add `vercel help search <query>`, which finds commands by task. It reads the command metadata that help uses, so it works offline and without a login, and it prints up to 10 commands with their summaries, best match first. `--json` returns `{ "commands": [{ "path", "summary" }] }`. `--with-help` also prints the help page of the first command, so that an agent does not make a second call for it. With `--json`, the page is the text field `help` of the first command. In the list, a beta command has `[beta]` after its summary. The query is never recorded.

  The search also finds the endpoints of the Vercel API. The result for an endpoint is the `vercel api` command that calls it, with a placeholder for each required input, such as `vercel api /v1/access-groups --method POST --raw-field name=<NAME>`. The search adds up to 5 endpoints after the commands. The list of endpoints is part of the CLI, so the search makes no request.

  `vercel help search` used to show the help of a `vercel-search` extension, or deploy help for a directory named `search`. It is now this command. `vercel search --help` still shows the extension's help.

- f6c428d: `vercel integration list` now lists every Marketplace resource in the team when it runs in a directory with no linked project, for example `vercel integration list --scope my-team`. Before, it failed with `No project linked` unless you passed `--all` or a project name. A directory with a linked project still lists the resources of that project.
- 39670ce: `vercel project inspect` shows the Git repository that the project is connected to and its production branch, in a new `Git` section and in the `repository` field of the JSON output (`provider`, `name`, `productionBranch`). When the Git remotes of the current directory and the connected repository have different names, the command prints a warning (`git_repository_mismatch` in the `warnings` field of the JSON output): pushes create deployments only when they go to the connected repository.
- 436e251: `vercel project update` sets three more settings that a monorepo project with a Git repository needs:

  - `--git-branch <BRANCH>` sets the Production Branch. The project must have a connected Git repository, and the value must be a valid Git branch name.
  - `--ignore-command <COMMAND>` sets the Ignore Command (the Ignored Build Step setting of the dashboard). `--auto-detect ignore-command` resets it.
  - `--source-files-outside-root-directory` and `--no-source-files-outside-root-directory` turn "Include source files outside of the Root Directory in the Build Step" on and off.

  The Production Branch has its own API request, and the command sends it first. If the request for the other settings then fails, the error says that the Production Branch was already changed. The `vercel-cli` skill names these options in its monorepo reference.

### Patch Changes

- 6249170: `vercel build` no longer fails with `spawn sh ENOENT` or `ENOENT ... realpath` when the project's Root Directory names no directory.

  - A project linked in `<repo>/site` whose Root Directory is `site`: the setting is the path of the linked directory in its Git repository. The build ignores the setting, prints a warning, and runs in the linked directory. The JSON result lists the warning in `warnings` (`root_directory_ignored`) and has no `vercel deploy` step in `next`, because `vercel deploy` reads the setting and fails in that directory.
  - Any other Root Directory that is not a directory stops the build before it starts with `BUILD_ROOT_DIRECTORY_NOT_FOUND` (`root_directory_not_found` in non-interactive mode). The error gives the setting, the path, and the directory that the setting is relative to.
  - The existing exception stays: for a workspace member, the build ignores the setting with a warning. The JSON result now lists that warning in `warnings` too.

- 5a4b6cf: Print the dashboard URL for a segment in `vercel flags segments create`, `update`, and `inspect`, and include it as `url` in their `--json` output. `vercel flags inspect --json` now also includes the flag's dashboard URL as `url`.
- e304515: `vercel flags stale` accepts `--has-no-cleanup` to list only the stale flags without a Vercel Agent cleanup that is running or opened a pull request.
- 27a0d78: `vercel flags update` can now change the variants of a flag that an experiment uses, as the Flags API allows. It refuses to remove the experiment control or a variant with a weight above 0 before it asks for confirmation. When the API rejects a flag change because an experiment depends on it, the error tells you to inspect the experiment, and in non-interactive mode `update`, `archive`, `split`, `rollout` and `disable` write the error as JSON with its recovery fields.
- 39670ce: `vercel git disconnect` names the connected repository in its notice. The notice said "this repository", which was wrong when the project was connected to a different repository from the one in the current directory. The command also names GitLab and Bitbucket repositories correctly: it printed `undefined/undefined` for them.
- c8f6afb: Prevent `vercel dev` and its Next.js WebSocket shim from crashing when a client disconnects before its upgrade is accepted.

## 65.17.0

### Minor Changes

- 9cda978: `vercel ai-gateway budgets set` and `budgets remove` accept `--message <TEXT>`, the reason for the change. The reason is recorded with the change in the team's activity log and shown as `Reason` in the output. It works for team, project, user, and API key budgets and with `--default`, is optional, and takes up to 500 characters. Declining the confirmation in `budgets remove` (and `budgets defaults remove`) now exits with code 130 instead of 0.
- a977384: Show the invoice email, company name, billing address, tax ID, purchase order, and invoice language in `vercel billing overview`.

### Patch Changes

- 5101269: Emit package manifests for daemon builds.
- 9d50eb8: Run JavaScript and TypeScript schedules from a file's default export. A schedule whose `entrypoint` is a `.js`, `.mjs`, `.ts`, `.mts` or `.cts` file, such as `"jobs": { "root": "jobs", "entrypoint": "cleanup.ts" }`, builds as a `@vercel/backends` service named after the schedule, in its `root`. The file's `export const config` sets the `schedule`, `timezone`, `jitter`, `maxDuration` and `regions`, and the schedule is named `<service>.<file name>`, or `<service>.<name>` when `config` sets `name`. Each firing calls the default export with the schedule's metadata. An app build that picks a schedule's entrypoint, such as `server.ts` with the Node preset, fails. Node.js schedules are experimental: the build requires the environment variable `VERCEL_EXPERIMENTAL_NODE_SCHEDULES=1`.
- 160d952: Run Python schedules in-process from the `@schedule` handlers a module declares. A schedule whose `entrypoint` is a Python module path, such as `"jobs": { "root": "jobs", "entrypoint": "tasks" }`, builds as a service named after the schedule, in its `root` like a command schedule. The build imports the module and creates a schedule for each `@schedule`, named `<service>.<schedule name>`, with its cron, timezone, and jitter. A schedule can set the `max_duration` and `regions` of its function. Schedules with the same settings share a function, which runs the handler of the schedule that each firing names: `schedules` for schedules that set none, and a name from the settings for each other combination, such as `schedules-fra1-15m`. A module entrypoint rejects `schedule`, `timezone`, and `jitter`. Python schedules are experimental: the build requires the environment variable `VERCEL_EXPERIMENTAL_PYTHON_SCHEDULES=1`.

  `@vercel/build-utils` builders can return `schedules` from `build`.

- Updated dependencies [9cda978]
- Updated dependencies [5101269]
- Updated dependencies [a977384]
- Updated dependencies [9d50eb8]
- Updated dependencies [160d952]
  - @vercel/cli-support@65.17.0

## 65.16.0

### Minor Changes

- 8cbf420: `vercel ai-gateway private-inference providers discover <slug>` lists the models a private provider's endpoint serves, marks the ones already added as private models, and suggests the command that adds the rest. `--query` narrows the list by model ID or name.
- ee0ead4: `vercel ai-gateway private-inference providers inspect <slug>` shows a private provider and the private models that use it. `vercel ai-gateway private-inference models inspect <slug>` shows a private model's Model ID, provider, limits, and status, and takes either the slug or the Model ID `private/<slug>`.
- 0caa726: `vercel ai-gateway private-inference models create` now creates several private models at once: pass `--api-model` more than once, or leave it out in a terminal to pick from the models the provider lists, with models already added marked. A `--api-model` already added on the provider is skipped with a warning. Slugs, names, and token limits come from the provider's model list when it can be read. Models are created one at a time, and a partial failure lists what was created, what failed, and what wasn't attempted after the model limit was reached, exiting `1`.
- 97e1658: Add `vercel ai-gateway private-inference models create` to create a private model, called as `private/<slug>`, from a model a private provider serves. Pass the provider with `--provider` (or pick it in a terminal) and the model ID with `--api-model`; the slug defaults to one derived from the model ID, and `--name`, `--type`, `--description`, `--context-window`, `--max-tokens`, `--label`, and `--no-enable` set the rest.
- 2dddc74: Add `vercel ai-gateway private-inference models delete <slug>` (aliases `rm` and `del`), which also takes the Model ID `private/<slug>`. It shows what it deletes and asks first; without a terminal it takes `--confirm-name <slug>`, and agents can't approve it with `--yes`.
- 89827e9: Add `vercel ai-gateway private-inference models list`, which lists the team's private models by the model ID requests call them with (`private/<slug>`), with their provider, API model, type, and status. `--provider <PROVIDER>` shows one provider's models, and fails when the team has no provider with that slug. `vercel ai-gateway private-inference models` on its own runs the same list. `--json` returns `{ "privateModels": [...] }`, each model with a `gatewayModelId`.
- f16a1f4: Add `vercel ai-gateway private-inference models update <slug>` to change a private model's provider, upstream model, name, type, description, token limits, tags, or status. Only the options you pass change, and the model keeps its `private/<slug>` ID.
- 5509297: Add `vercel ai-gateway private-inference`, for the inference endpoints a team connects to AI Gateway (private providers) and the models they serve (private models, called as `private/<slug>`). Run on its own, it shows each private provider with its private models nested under it, like the dashboard's Private Inference page. `--json` returns `{ "privateProviders": [...] }`, each provider with its `privateModels` and each model with a `gatewayModelId`, plus `privateModelsWithoutProvider` for any model whose provider isn't listed.
- a784492: Add `vercel ai-gateway private-inference providers create <slug>`, which connects an inference endpoint of your own to AI Gateway. It takes `--base-url`, `--connection-type` (`openai` by default, or `openai-responses`, `open-responses`, `anthropic`), `--api-key`, `--name` (the slug by default), `--icon-url`, `--zdr`, and `--no-enable`. In a terminal it asks for a missing base URL, connection type, or API key, with the key masked, and then prints the command to run it again without prompts. Without a terminal, a missing option fails and names it. `--api-key -` reads the key from stdin, the only value it takes, so a key never goes in argv; the key is never printed. With `--json` it returns `{ "outcome": "created", "privateProvider": { ... } }`.
- 8fb6fa0: Add `vercel ai-gateway private-inference providers delete <slug>` (aliases `rm` and `del`). It shows what it deletes and asks first; without a terminal it takes `--confirm-name <slug>`. A provider that private models still use isn't deleted unless you pass `--with-models`, which deletes those models first, under the same approval.
- d8bd33b: Add `vercel ai-gateway private-inference providers list`, which lists the team's private providers (the inference endpoints connected to AI Gateway) with their slug, name, connection type, base URL, and status. `vercel ai-gateway private-inference providers` on its own runs the same list. `--json` returns `{ "privateProviders": [...] }`.
- f8da67d: Add `vercel ai-gateway private-inference providers update <slug>`, which changes a private provider's settings and leaves the rest as they are: `--base-url`, `--connection-type` (`openai`, `openai-responses`, `open-responses`, or `anthropic`), `--name`, `--icon-url`, `--zdr` or `--no-zdr`, and `--enable` or `--no-enable`. `--api-key -` replaces the provider's API key with one read from stdin, so it stays out of shell history; a key passed as the option's value is refused. The key is never printed: the receipt shows only its last four characters. With `--json` it returns `{ "outcome": "updated", "privateProvider": { ... } }`.
- 9a281f1: `vercel blob delete` now takes an approval that names what it deletes, `--confirm-name <NAME>` once for each blob given, in place of `--yes`. Before it asks, it lists the blobs and says the delete can't be undone.

  Agents could delete blobs with no flag at all. Now they need `--confirm-name` for every blob, and `--yes` doesn't approve: without it they get `confirmation_required` (exit `2`), with the list in `data.effects` and the command to run once the user approves. People and scripts keep today's behavior and exit codes: scripts still delete without a terminal, with a warning that now names `--confirm-name`, and `--yes` still works for them with a deprecation warning until the next major.

  Commands the CLI suggests no longer repeat a Blob credential passed with `--rw-token` or `--oidc-token`. The option stays, with the name of the variable in place of the value (`--rw-token BLOB_READ_WRITE_TOKEN`), so the suggested command still names its own store and can't run against other credentials in the environment.

- 59a9a6b: `vercel blob empty-store` now takes an approval that names the store, `--confirm-name <STORE_ID>`, in place of `--yes`. Before it asks, it shows the store, the projects connected to it, and that the delete can't be undone. The store comes from the credentials in use, so an approval given for one store deletes nothing when the command runs with another store's credentials.

  Agents can no longer empty a store with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves. People and scripts keep today's exit codes and JSON, and `--yes` still works for them with a deprecation warning until the next major.

- 39f685f: Add `--ttl-days` to `vercel blob put`, `put-image`, `copy` and `presign --operation put`, and a new `vercel blob set-ttl <urlOrPathname...> --ttl-days <n> | --clear-ttl` command that changes or removes the TTL of one or more existing blobs. Setting a TTL can delete blobs that are already older than it, so the command previews the targets and asks first; pass `--yes` to skip the prompt, which non-interactive and `--json` runs require. `--ttl-days` is validated locally (an integer from 1 to 730) and `--json` prints `{ results, summary }`. A blob with a TTL is deleted automatically that many days after it was uploaded.
- 2a1a392: Remove the `--spec-url` option from `vercel api` and `vercel api list`. Both commands, and the `VERCEL_AUTO_API` operation fallback, now always read the public Vercel OpenAPI spec. There is no replacement option. `vercel api list --spec-url <url>` and `vercel api --spec-url <url>` exit with code 2 and report `--spec-url` as an unknown option.

  To load a spec behind Vercel Authentication, the option sent your CLI token as a browser cookie, which cannot work with DPoP-bound tokens.

  `vercel api` now names an unknown option that comes before the endpoint, instead of asking for a path that starts with `/`.

- 8d12fb6: `vercel dns remove` now takes an approval that names the record, `--confirm-name <ID>`, in place of `--yes`. Before it asks, it shows the record's name, type, and value, and its team.

  Agents can no longer remove a DNS record with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves. People and scripts keep today's exit codes, JSON, and piped answers, and `--yes` still works for them with a deprecation warning until the next major. Without a terminal, input that ends with no answer now fails with exit `1` instead of exiting `0` having removed nothing.

- ae59181: `vercel domains remove` now takes an approval that names the domain, `--confirm-name <DOMAIN>`, in place of `--yes`. Before it asks, it shows the domain, its team, how many projects use it, and that its aliases, certificates, and custom suffix go with it.

  Agents can no longer remove a domain with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves. People and scripts keep today's exit codes, JSON, and piped answers, and `--yes` still works for them with a deprecation warning (in the JSON `warnings` with `--json`) until the next major. A piped `y` now also covers the domain's aliases and certificates, where the second question used to crash without a terminal.

- 13ef373: Add `vercel firewall managed-rulesets` to list, enable, disable, and update WAF managed rulesets such as OWASP Core Ruleset, including the action of each rule group. When the plan refuses OWASP, `managed-rulesets` and `vercel firewall publish` name the recovery the API gives: a Priority project when the team can enable one, otherwise an Enterprise plan. `vercel firewall diff` now names the managed ruleset and rule group a staged change touches.
- 0cee732: Six `vercel flags` commands now take an approval that names what they act on, `--confirm-name <NAME>`, in place of `--yes`: `flags delete` and `flags archive` (the flag's slug), `flags segments delete` (the segment's slug), `flags entities delete` (the entity's kind), `flags sdk-keys revoke` (the key's hash), and `flags connections remove` (the consumer project's name). Before asking, each shows what it does and in which project; `flags archive` includes the flag's recent evaluations.

  Agents can no longer run these with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves. People and scripts keep each command's exit codes, JSON, and piped answers, and `--yes` still works for them with a deprecation warning (in the result's `warnings` with `--json`) until the next major. With `--json`, the command to run in `next` names `--confirm-name` and keeps its `argv`. Commands these suggest after an error no longer add `--yes`.

- 2eb7e41: Add `vercel metrics --data` to run a `/metrics/v1` query with multiple metrics and formulas. Pass the query as inline JSON or `-` to read it from stdin; the CLI fills in `scope` and `timeRange` from the linked project and `--since`/`--until` when the query leaves them out. Text output shows the query, a column per output with its unit, and sparklines. `--json` prints the same layout as a metric query (`query`, `summary`, `data` rows with one column per dimension and output alias), and both forms now also include `queryId` and public output metadata under `meta`. `vercel metrics --help` documents the query fields with a runnable example.

  Both query forms expose `meta.effectiveTimeRange`. Text output uses the API's effective bounds and shows seconds when needed. Time ranges filled from flags keep their existing rounding to support metrics backed by whole-second timestamps; explicit JSON time ranges are sent unchanged.

- de0bdd8: `vercel project ls` now writes its table to stdout, so `vercel project ls | grep my-app` finds a project and `vercel project ls > projects.txt` saves the list. Before, the table went to stderr and stdout was empty unless you passed `--json`.

  When stdout is not a terminal, the rows are tab-separated under a header row, with no padding or color, and the `Updated` column is an ISO 8601 UTC time. An empty list writes only the header row. In a terminal the output looks the same as before.

  The header row is `Project Name`, `Latest Production URL`, `Updated`, `Node Version`, `Status`, in that order. The heading, the `Next page:` command, the resume hint, and warnings stay on stderr, and `--json` output is unchanged. A script that read the table from stderr, or from merged `2>&1` output, now gets tab-separated rows with ISO 8601 UTC times and `-` for an absent value when stdout is not a terminal. `watch` and `less` show those rows too.

- f9a507d: `vercel project update` now applies settings without asking for confirmation, in a terminal, in a script, and from an agent. `--yes` is still accepted and does nothing.

  Function CPU, Build Machine, and Elastic Concurrency no longer need a person at a terminal. They only change the usage rate on a plan the team already pays for, so an agent can now set them. Before, they stopped with `interactive_confirmation_required` even with `--yes`.

- 598ca10: Rename `command` to `run` in `vercel.json` schedules. `run` takes the same argument array and has the same rules: it requires a Dockerfile or Containerfile `entrypoint` and a `root`. `command` is no longer accepted. The container builder now passes a schedule's `run` command to the dispatcher as `VERCEL_SCHEDULE_RUN_COMMAND` instead of `VERCEL_SCHEDULE_COMMAND`.

### Patch Changes

- cf72d4c: `vercel agent-runs list --next` continues lists again. The list endpoint now returns only an Observability API cursor and its range, which the CLI did not encode.
- afd40a6: `vercel ai-gateway budgets list` and `budgets inspect` print JSON on stdout for non-interactive callers, like the other AI Gateway read commands. With `--json` or `--format json` they write nothing to stderr on success and one JSON error document on failure.
- 49fdb03: `vercel ai-gateway models endpoints` with an unknown model id now says the model was not found and suggests the full id when the name matches one (`glm-5.3` → `zai/glm-5.3`). Otherwise it shows the `creator/model` id format and points to `models list`.
- bea9b33: `vercel ai-gateway models list` accepts `--query <text>` (`-q`) to show only models whose id or name contains the text.
- 791d5d4: `vercel ai-gateway setup` now says that it does not configure the Claude Desktop app, and where to switch the app to AI Gateway yourself (Help → Troubleshooting → Enable Developer Mode…, then Developer → Configure Third-Party Inference…), with a link to the steps.
- ed6eb58: `vercel ai-gateway setup --agent goose` now sets `dynamic_models: true` and `catalog_provider_id: "vercel"` in the Goose provider file, so the Goose model picker refreshes from the AI Gateway catalog, with context and reasoning metadata, instead of staying fixed to the models known at setup time.
- bf5f5a5: `vercel ai-gateway --help` now lists every command in the group and shows examples for the common tasks, so finding a command takes one `--help` instead of two.
- 4623010: Stop waiting forever on deployments the API creates as `BLOCKED`, such as when the commit author lacks team access or a Deployment Policy rule doesn't allow the deployment. `@vercel/client` now treats `BLOCKED` as final and emits a `blocked` event. `vercel deploy` and `vercel redeploy` report the block (status, `readyStateReason`, `errorLink`, and `seatBlock.blockCode`) in human and `--json` output and exit `1`. Only a team access block suggests `vercel teams invite`; other blocks point to the reason and docs. `vercel redeploy` is never suggested.
- 35cdb23: Pin the Go 0.4.0, Ruby 0.4.0 and Rust 0.5.0 buildpacks, and pass them the configured install and build commands as `VERCEL_INSTALL_COMMAND` and `VERCEL_BUILD_COMMAND`. The install command adds to the buildpack's own dependency install (for Ruby it runs after `bundle install`), and the build command replaces the buildpack's own build. A build command that used to be ignored now runs: for Go it must write the executable to `$VERCEL_OUTPUT_FILE`, for Rust either that or a `cargo build --release` the buildpack picks up, so projects with another build command should update it; for Ruby it replaces the Rails asset build. Daemons never receive them, and buildpack builds never receive the monorepo manager's default commands. For projects with a source config file such as `vercel.ts`, `vercel build` also runs the install command on the host to compile the config, so it should be safe to run twice. The project's build env can no longer set `VERCEL_INSTALL_COMMAND`, `VERCEL_BUILD_COMMAND`, or `VERCEL_OUTPUT_FILE` for a buildpack.
- 947657b: Fix `vercel billing invoices` edge cases. `download --output` now creates a missing parent directory, reports why the PDF download failed (the HTTP status, an unreachable host, or a 60-second timeout), and names the requested path instead of a temp file when saving fails. `--json` errors keep the API's message in `data.remoteMessage`. Paging through invoices stops when the API repeats a cursor, and remote names, invoice numbers, and line items are stripped of control characters.
- ac052e1: `vercel deploy` and `vercel deploy init` no longer suggest `vercel deploy --prod` ("Promote to production") in the JSON `next` after a deployment that is already in Production. When a project's first deployment comes back as Production without `--prod`, the JSON `next` of `vercel deploy` now suggests `vercel remove <deployment ID>` without `--yes`. `vercel remove` doesn't accept `--yes` from an agent: it stops and asks for a person's approval.
- 08825a1: `vercel drains list` reads the delivered rate from the API's explicit delivery counts (`totalSuccessfulDeliveries`, `totalFailedDeliveries`) instead of the deprecated `failures` and `attempts` fields. The output is unchanged.
- f1febd6: `vercel env run` now passes the `VERCEL_OIDC_TOKEN` that Vercel returns for the run, not the older copy that `vercel link` or `vercel env pull` wrote into a local env file. Before, the copy in the file won, also after it expired. A token in the process environment still wins, and the order for all other variables does not change.
- f1febd6: `vercel env run -- node ...` and `vercel env run -- sh -c 'node ...'` now run Node.js when the CLI is the native binary. Before, the binary started itself in place of `node` and read the Node.js arguments as its own, so `node script.js` became `vercel script.js`, which is a deployment. Other commands also get their arguments unchanged: before, an argument after `-c` that started with `node`, as in `grep -c node file`, became the path of the CLI.
- fa17f31: Add JSON results to Flags create, update, set, enable, disable, targeting enable, split, rollout, archive, unarchive, delete, rule mutations, segment delete, entity delete, and SDK key create and revoke. Add `--output` to `flags sdk-keys create` for secure credential delivery.
- defe51f: `vercel flags stale` now describes the `unused` and `redundant` reasons with the current API rules. A redundant flag passes the same checks as `vercel flags cleanup`. The list also suggests `vercel flags cleanup <FLAG>` to check one flag.
- 4a4ac86: With `VERCEL_EXPERIMENTAL_BUILD_CONCURRENCY`, uv workspaces declared with any TOML syntax, and vlt workspaces, are now recognized as shared install scopes, so their services' builds no longer run alongside each other's installs. `readConfigFile()` accepts a `silent` option to skip logging files it can't parse.
- 26833ac: `vercel metrics --help` now explains how to query a `unique` metric with `--data`, that `scope.projectIds` takes project IDs, and which flags still apply with `--data`.
- 9296c07: Support `--aggregation singleton/<dim>` in `vercel metrics`, e.g. `singleton/visitorId` on `vercel.analytics.page_view.count` to count bounced visitors.
- d92b1fb: Remove schedule entrypoints that run a `.py` or JavaScript file as a script per firing. A schedule with an `entrypoint` now requires `run`, and runs as a command schedule. `vercel dev` warns about command schedules and runs the rest of the project, instead of failing.

  `@vercel/build-utils` no longer exports `getScheduleFunctionPath`, `ScheduleFunctionBuildConfig`, or `ScheduleFunctionEntrypoint`.

- f999365: With `VERCEL_EXPERIMENTAL_BUILD_CONCURRENCY`, services that share a Yarn or Bun workspace now also install their dependencies once up front and then build concurrently. A Yarn Classic workspace keeps per-service installs when a root install could run different lifecycle scripts than installing from each service: Yarn Classic runs `prepare` and `prepublish` only for the package it installs from, and once dependencies are up to date it also skips the install hooks (and `binding.gyp` builds) of every other package. It also keeps them when a `.yarnrc` sets `--focus`, which Yarn Classic refuses at the workspace root.
- d2a81e0: `--prefix` on `vercel integration add`, `vercel integration resource connect`, `vercel storage connect` and `vercel storage update` now checks the prefix against the format the API requires: an uppercase letter, then uppercase letters, digits, and single underscores between them (for example, `MY_PREFIX`). A trailing underscore is still accepted and dropped, so `--prefix NEON2_` sends `NEON2` and still creates `NEON2_DATABASE_URL`. `vercel integration add` checks the prefix before it creates the resource, so an invalid prefix no longer leaves a new resource that isn't connected to the project.
- 9992636: With `VERCEL_EXPERIMENTAL_BUILD_CONCURRENCY`, Python services that are members of one uv workspace now build concurrently, each into its own environment. When the workspace has no committed `uv.lock`, the first service locks the workspace and the others start once it has, unless a service's build backend supplies its dependencies (`project.dynamic`), which may then hide a local package. A workspace where any service uses a custom install command or install script, runs uv in its build command or build script, installs a package from a local directory such as a shared workspace library, or is built by a backend that can request build requirements of its own (anything but `uv_build`, `flit_core`, or `hatchling` without hooks), keeps building its services one at a time.
- fe496d2: `vercel whoami --json` now includes your role in each team: `role` on every entry of `teams` and on the active `team`. It is your primary team role, with the value the API uses, such as `OWNER`, `MEMBER`, or `DEVELOPER`. It is `null` when Vercel sends no membership, as for a token that acts as an app, with no user.
- Updated dependencies [cf72d4c]
- Updated dependencies [afd40a6]
- Updated dependencies [49fdb03]
- Updated dependencies [bea9b33]
- Updated dependencies [8cbf420]
- Updated dependencies [ee0ead4]
- Updated dependencies [0caa726]
- Updated dependencies [97e1658]
- Updated dependencies [2dddc74]
- Updated dependencies [89827e9]
- Updated dependencies [f16a1f4]
- Updated dependencies [5509297]
- Updated dependencies [a784492]
- Updated dependencies [8fb6fa0]
- Updated dependencies [d8bd33b]
- Updated dependencies [f8da67d]
- Updated dependencies [791d5d4]
- Updated dependencies [ed6eb58]
- Updated dependencies [bf5f5a5]
- Updated dependencies [9a281f1]
- Updated dependencies [59a9a6b]
- Updated dependencies [39f685f]
- Updated dependencies [4623010]
- Updated dependencies [35cdb23]
- Updated dependencies [947657b]
- Updated dependencies [2a1a392]
- Updated dependencies [ac052e1]
- Updated dependencies [8d12fb6]
- Updated dependencies [ae59181]
- Updated dependencies [08825a1]
- Updated dependencies [f1febd6]
- Updated dependencies [f1febd6]
- Updated dependencies [0cee732]
- Updated dependencies [fa17f31]
- Updated dependencies [defe51f]
- Updated dependencies [4a4ac86]
- Updated dependencies [26833ac]
- Updated dependencies [2eb7e41]
- Updated dependencies [9296c07]
- Updated dependencies [de0bdd8]
- Updated dependencies [f9a507d]
- Updated dependencies [d92b1fb]
- Updated dependencies [598ca10]
- Updated dependencies [f999365]
- Updated dependencies [d2a81e0]
- Updated dependencies [9992636]
- Updated dependencies [fe496d2]
  - @vercel/cli-support@65.16.0

## 65.15.0

### Minor Changes

- af22309: `vercel alias remove` now takes an approval that names the alias, `--confirm-name <HOSTNAME>`, in place of `--yes`. Before it asks, it shows the alias, its team, and the deployment it points to.

  Agents can no longer remove an alias with `--yes` or by piping `y`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves. People and scripts keep today's exit codes and piped answers, and `--yes` still works for them with a deprecation warning until the next major.

- 8fd911f: `vercel billing budgets` manages organization, project, and product budgets as well as team budgets.
- 6a06858: Add `vercel billing overview` to show a team's plan, status, billing cycle, balance due, and overdue invoices, including JSON output. Without access to invoices, it shows the plan and warns instead of failing.
- e0f6b91: Show a 2FA reminder after `deploy`, `login`, and `logout` (and any command on first run) for users without 2FA. At most once every 7 days. Skipped in CI and with `--json`.
- 08fceee: Add `vercel connect update <id> --no-triggers` to disable connector triggers. Explain that verification and registration can run again after disabling and re-enabling triggers, and that manually configured webhooks may require removal in the service settings.
- 1f3e350: Enable triggers on existing connectors with `connect update --triggers`, using shared interactive setup or `--trigger-input` verification and registration fields.
- 7dbe896: `vercel env remove` now takes an approval that names the variable, `--confirm-name <NAME>`, in place of `--yes`. Before it asks, it shows the variable, its environments, and its project, so a removal can't silently hit the wrong project.

  Agents can no longer remove a variable with `--yes`. Without `--confirm-name` they get `confirmation_required` (exit `2`), with the preview in `data.effects` and the command to run once the user approves. People and scripts keep today's exit codes, JSON, and piped answers, and `--yes` still works for them with a deprecation warning (in the JSON `warnings` with `--json`) until the next major.

- 80eca8c: Improved the `vercel experiments analyze` and `vercel experiments diagnose` commands. In `vercel experiments diagnose`, `-e` now selects the environment, like everywhere else; use `--event` for a metric event.
- af24745: Add schema-driven trigger input help, JSON schema discovery, and safe validation for connector creation with `--trigger-input`. Accept verification and optional registration objects from JSON, a file, or stdin, while preserving interactive setup when no input is supplied.

  Allow service help without a team scope and bound API lookups before falling back to offline help. Document manual setup's interactive requirements, validate event choices from API metadata, and limit trigger input to 1 MiB with a 30-second file/stdin read timeout.

  Keep shared retry debug logs generic to avoid exposing credentials echoed in intermediate API errors. Retry behavior and final error handling remain unchanged.

  Preserve managed connector browser setup when trigger input contains no verification fields or registration request.

- 5f1cd85: `vercel remove` now takes an approval that names what it deletes, `--confirm-name <NAME>` once for each deployment or project given, in place of `--yes`. Before it asks, it lists every deployment, alias, and project it deletes.

  Agents can no longer delete with `--yes` or by piping `y`. Without `--confirm-name` for every target they get `confirmation_required` (exit `2`), with the list in `data.effects` and the command to run once the user approves. People and scripts keep today's exit codes and piped answers, and `--yes` still works for them with a deprecation warning until the next major. A piped confirmation whose input ends without an answer now stops cleanly in `vercel remove`, `vercel env remove`, and `vercel project delete`.

- eb83bc2: Add `--repository <owner>/<repo>` to `vercel security vulnerabilities list` to list only the vulnerabilities in one Git repository, including those in projects deployed from it.
- 4f948b6: Add `vercel docs` to search and read the Vercel docs from the terminal. `vercel docs search <query>` finds docs pages by keyword, best match first, and `vercel docs inspect <page>` prints a docs page as Markdown. No login required.
- aa9de6a: Add `vercel kb` to list, search, and read Vercel Knowledge Base guides from the terminal. `vercel kb` shows the latest guides (`--next` shows the next page), `vercel kb search <query>` finds guides by keyword, and `vercel kb inspect <guide>` prints a guide as Markdown. No login required.

### Patch Changes

- b0e6f82: `vercel ai-gateway api-keys inspect` shows a key's own budget instead of the team default, and shows "unknown" when the budget can't be read. `inspect` and `list` show budgets with their period, like "$500 a month".
- 76bc892: `vercel billing contract` reads the JSON Lines response that the API sends. Before, it printed "No contract commitments found." for a team with one commitment and failed with a JSON parse error for a team with several.
- 7f5a30e: `vercel blob put --if-match <etag>` now works without `--force`; before, it always failed with an error that `ifMatch` and `allowOverwrite: false` are contradictory.
- 53e288c: Pin `xdg-app-paths` to 5.1.0, the version the Vercel CLI uses. Installs resolved the `5` range to 5.5, whose Windows directories (`%APPDATA%\xdg.data\com.vercel.cli`, `%LOCALAPPDATA%\xdg.cache\com.vercel.cli`) differ from the CLI's (`%APPDATA%\com.vercel.cli\Data`, `%LOCALAPPDATA%\com.vercel.cli\Cache`). On Windows, packages using `@vercel/cli-config` from such an install now use the CLI's directories. `getGlobalPathConfig()` still finds config and auth written to the 5.5 data directory when the CLI's doesn't exist, so those users stay logged in. macOS and Linux are unchanged.
- efe8621: `vercel traces search` prints a dashboard link for the same team or project, time window, and filters. JSON output includes the URL as `dashboardUrl` on the summary.

  `vercel traces inspect` links to the trace at `/{team}/{project}/traces/{traceId}`, the dashboard's current trace page, instead of the old Logs path.

- 48981b9: With `VERCEL_EXPERIMENTAL_BUILD_CONCURRENCY`, a build that reuses another build's dependency install no longer runs while a different install in the same workspace rewrites those dependencies. The build log now also says how many builds can run at a time, so builds that end up running one after another are easy to spot.
- 53e288c: The `vercel` launcher bundles the global config and cache paths instead of loading `@vercel/cli-config` from the install, so `vercel` no longer depends on `@vercel/cli-config` (or installs its `zod`). The launcher now uses the same directories as the JS CLI. On Windows, that moves its download cache to `%LOCALAPPDATA%\com.vercel.cli\Cache` (the native binary is downloaded once more where it was cached before), and it reads the config and writes its once-a-day warning stamps in `%APPDATA%\com.vercel.cli\Data`, where the JS CLI keeps them.
- e0c24e3: A service or daemon binding to the service a schedule runs as now fails with an error saying schedules do not receive traffic, instead of one that suggests adding a service with the schedule's name.
- 550fc20: A schedule with an `entrypoint` or a `command` runs as a service named after the schedule. Its name must be a valid service name that no service or daemon uses, and rewrites and routes cannot target it, because schedules do not receive traffic. Errors about a schedule's service now use the `INVALID_SCHEDULE_SERVICE` code.
- c8cc152: With `VERCEL_EXPERIMENTAL_BUILD_CONCURRENCY`, services that share an npm workspace now also install their dependencies once up front and then build concurrently, unless npm is configured to install only some of the workspaces.
- 3419cb2: With `VERCEL_EXPERIMENTAL_BUILD_CONCURRENCY`, services that share a pnpm workspace now install their dependencies once up front and then build concurrently, instead of waiting for each other's builds to finish.
- 3920867: `vercel templates` output now follows the CLI's layout rules. `templates search` prints a table (tab-separated when piped) with a `Next page:` command, `templates inspect` prints a detail view with the template's projects and setup and leaves the README to `--json`, and the `templates deploy` receipt labels its URLs with the run's environment, marking the Production URL. `templates deploy --json` includes that environment as `target` (`production` or `preview`).
- a077cfe: `vercel traces inspect` fetches traces from `api.vercel.com/v1/observability/traces` instead of `vercel.com/api/observability-api`, so it follows the CLI's configured API URL. When it's rate limited, it fails right away instead of waiting out the `Retry-After`.
- Updated dependencies [b0e6f82]
- Updated dependencies [af22309]
- Updated dependencies [76bc892]
- Updated dependencies [7f5a30e]
- Updated dependencies [8fd911f]
- Updated dependencies [6a06858]
- Updated dependencies [e0f6b91]
- Updated dependencies [efe8621]
- Updated dependencies [08fceee]
- Updated dependencies [1f3e350]
- Updated dependencies [48981b9]
- Updated dependencies [7dbe896]
- Updated dependencies [80eca8c]
- Updated dependencies [53e288c]
- Updated dependencies [af24745]
- Updated dependencies [5f1cd85]
- Updated dependencies [e0c24e3]
- Updated dependencies [550fc20]
- Updated dependencies [eb83bc2]
- Updated dependencies [c8cc152]
- Updated dependencies [3419cb2]
- Updated dependencies [3920867]
- Updated dependencies [a077cfe]
- Updated dependencies [4f948b6]
- Updated dependencies [aa9de6a]
  - @vercel/cli-support@65.15.0

## 65.14.0

### Minor Changes

- 10ceaa2: `vercel billing budgets` uses the v2 budgets API.
- 2998e1c: Add a theme-aware welcome during the first eligible interactive CLI sign-in, with a looping sliced Vercel mark and a bounded completion after credentials save. Show deployment, AI Gateway, and domain next steps once per local profile, with separate history for motion and text guidance and safe plain-terminal fallbacks.

  Skip legacy profiles and agent introductions, keep authentication input from moving the banner, preserve signal termination, and avoid a plugin prompt after login. Welcome-owned cancellation exits with code 130; other device-flow callers retain their existing behavior.

- bc003a2: Add template catalog search and inspection, and resumable GitHub-backed template deployment with Marketplace and microfrontend support.

  Support template Blob provisioning and registry-driven Vercel Connect setup, including interactive authorization, credential prompts, resumable attachments, and trigger setup.

  Configure each new project’s first deployment and its environment inputs for Production. Verify deployment environments on creation and resume while preserving receipts on mismatch.

  Include the authenticated user identity in connector authorization checks and honor normalized JSON mode throughout template deployment.

  Use repository-based names for single-project templates, resolve interactive name conflicts, and start login when needed. Preserve safe setup choices on resume, reuse stored environment variables, and recover locks from stopped processes. Keep unfamiliar template kinds discoverable and sanitize Marketplace output.

  Preserve existing lock files on Windows when acquiring a template run lock.

  Use shared JSON result and error output, clarify command help, and report missing deployment journals and environment files with recovery instructions.

  Resume from the saved template manifest, retain created connector IDs through authorization, and retry setup after checks that prevented writes. Preserve shared read retries while disabling retries explicitly for template mutations. Validate catalog keys, support alternate catalog endpoints, clamp search limits, and print safe commands to resume. Use canonical commands, shared reason codes and exit codes, and track created resources with standard telemetry.

  Choose the team before interactive template setup, show progress during prerequisite checks, and put new connections first in the connection picker.

  Report template creation, resource setup, and deployment progress, distinguish verified resume steps, and show a compact deployment result.

### Patch Changes

- 06ef11b: Show crash-looping daemons and instances as "Crash looping" in `vercel daemons`.
- 3388a38: A command schedule's function is named after the schedule, so its invocations show as `/<name>` in runtime logs instead of `/container`.
- Updated dependencies [10ceaa2]
- Updated dependencies [06ef11b]
- Updated dependencies [2998e1c]
- Updated dependencies [3388a38]
- Updated dependencies [bc003a2]
  - @vercel/cli-support@65.14.0
  - @vercel/cli-config@0.3.8

## 65.13.0

### Minor Changes

- e2ca593: `vercel build` now accepts `function` schedules in a service's Build Output and sets their `service` to the service that built them, instead of failing with `SERVICE_BUILD_OUTPUT_SCHEDULES_UNSUPPORTED`. Service schedules that target a `path` or `topic`, or that set `service`, are rejected.

### Patch Changes

- 6652fa0: `vercel ai-gateway coding-agents setup` now writes shell rc files and `opencode.json` with mode 0600 when it stores an AI Gateway key in plaintext (no Keychain).
- 247ac24: `vercel doctor` lists every Vercel CLI install on your PATH and warns when there's more than one. It suggests the Vercel installer when you don't have it, or which copy to remove when another one runs before it. A failed `vercel upgrade` now points to `vercel doctor`.
- 112700d: Deploying a lone HTML page (`vercel report.html`, or a plain HTML folder with no `index.html`) now also serves it at `/`, so the printed URL opens the page instead of a 404. `@vercel/client` adds the `servePageAtRoot` option for this.
- b705cfa: Make the Nitro service build tests accept any route chunk name, since Rollup 4.68 names `index` chunks after their directory.
- b00ef75: Setting up a plain HTML folder now prints `Detected static site` instead of "No framework detected" and the npm defaults, and no longer asks for its code directory.
- b8a0132: A project whose only workloads are a daemon or command schedule rooted at the project root now builds without static files, instead of failing because the static build would publish the workload's sources. If `outputDirectory` is set but missing or empty, the build fails with an error that names it.
- Updated dependencies [247ac24]
- Updated dependencies [112700d]
- Updated dependencies [b705cfa]
- Updated dependencies [b00ef75]
- Updated dependencies [b8a0132]
  - @vercel/cli-support@65.13.0

## 65.12.1

### Patch Changes

- f9ab751: A daemon builds with its `root` as the work path, like a service. A `root` that is missing or isn't a directory now fails with a configuration error before the image build, and a `builds` entry that sets `config.daemon` now fails instead of building an image that's never deployed.
- 72dbe4c: `vercel dev --tunnel` takes its URL's name from api-dev-tunnel, which ends it with a random suffix, like a sandbox URL's, so it can't be guessed: `tun-<team>-<project>-<suffix>`, or `<name>-<suffix>` with `--tunnel=<name>`, which the service checks. The suffix stays the same while the tunnel is in use, so the URL does across reconnects, route changes and restarts of `vercel dev`. The first run after upgrading deploys a new proxy, which deletes the old one and with it the URL without a suffix.
- 1dd1bc5: `vercel promote`, `vercel rollback`, and `vercel rolling-release` no longer read the team before their own request. A token that can act on the team's deployments but can't read the team (for example, an app token without `read:team`) no longer fails with "You are not authorized (403)" up front; the command's own request is still authorized by the API as before.
- cb2655a: Add `vercel tunnel --port <PORT>`, hidden for now: it gives a server already running on this machine a public URL, like `vercel dev --tunnel` does for the dev server, and forwards every request to it. `--name <LABEL>` picks the URL's name. api-dev-tunnel now decides who can use tunnels, per user, team or project, so `vercel dev --tunnel` no longer checks the team itself, and both commands say they're not available to a caller who isn't allowed, including when access is removed while a tunnel is open.
- Updated dependencies [f9ab751]
- Updated dependencies [72dbe4c]
- Updated dependencies [1dd1bc5]
- Updated dependencies [cb2655a]
  - @vercel/cli-support@65.12.1

## 65.12.0

### Minor Changes

- 37ce068: The `vercel` package now contains only its launcher. The JS CLI moves to `@vercel/cli-support`, a dependency of `vercel` installed on every platform, which the launcher runs where the native binary can't. Launches that fall back to the JS CLI report `launcher: cli-support` instead of `dist`.
- 1de7fbf: Add temporary projects for logged-in users. `vercel deploy --delete-project-after <DURATION>` creates a project that is deleted automatically after `1h`, `1d`, `1w`, `2w`, or `30d`, and prints when it will be deleted. It applies only when the deploy creates the project; deploying to an existing project with the flag leaves it unchanged and prints a warning. `vercel project keep [project]` removes the scheduled deletion. `--temporary` no longer does nothing when you are logged in: it warns, and in non-interactive mode it fails and suggests `--delete-project-after`.
- 39b4888: `vercel deploy --json` now has `deployment.environment`: `production`, `preview`, or the custom environment's slug. Before, `target` was `null` for both Preview and custom environments, so a script could not tell them apart. `target` does not change. The human output now labels a custom environment deployment with its slug, not `Preview`.
- e29c83e: Container services and daemons can build one stage of a multi-stage Dockerfile by naming it after `#` in `entrypoint`, like `Dockerfile#worker` (`docker build --target worker`), so several of them can share one Dockerfile. Command schedules accept the same `entrypoint` form.
- e12f8c7: `vercel logs` now runs some removed options with a warning instead of an error. `--no-follow` and `--no-branch` are ignored. `--level`, `--request-id`, and `--status-code` run as the equivalent `--query`, joined to your `--query` with `AND`, and the warning shows that command. `--search`, `--source`, `--branch`, and `--expand` still fail and show their replacement.
- 392a7ba: On macOS, Linux and Windows x64/arm64, `vercel` now always runs the native binary. `VERCEL_CLI_USE_NATIVE_BINARY=0` and `"useNativeBinary": false` no longer switch to the JS CLI; the launcher warns once a day that they no longer apply. The JS CLI still runs when the native binary can't be installed, downloaded or started.

### Patch Changes

- 11b258c: Show actionable GitHub App, login connection, and repository-access guidance when Vercel CI settings requests fail with HTTP 400. Preserve API details and recovery links in JSON errors, and avoid unconditional retry advice for configuration failures.
- a995013: Build Dockerfile command schedules as private container services rooted at the schedule's `root`, using existing schedule triggers and Build Output API targets. The service root is the schedule image's build context. Reject top-level `functions` keys that name a command schedule's Dockerfile, and exclude service files from unused-function matching. Keep command schedule sources out of static output like daemon sources, through a new `servicesContext` build meta field. `createStaticPublishFilter` replaces `createDaemonStaticFileFilter` and reads both fields from `meta`. Reject schedule roots and Dockerfiles that resolve outside the project.
- 3ef5594: `vercel curl` no longer follows redirects when it sends a Protection Bypass for Automation secret, so `-L` or a `~/.curlrc` setting cannot send the secret to another host. `--next`, `--config`, `-K`, and a second `--` are no longer supported.
- bf4efcb: `vercel curl` now waits until a new Protection Bypass for Automation secret works before it runs the request. If the secret is not active after about 12 seconds, the CLI shows a warning. The message now tells you that the secret stays on the project and how to revoke it.
- c32a5a9: Detect the Container preset on a first deployment even when a daemon builds from the root Dockerfile. A project with a root Dockerfile now deploys it as the app, and a daemon that uses the same Dockerfile runs next to it with its own `command`.
- 30921b6: `vercel deploy` starts faster. It no longer loads the code for `deploy describe`, the `experimentalServices` migration, `--dry` tables, or the Git connection check until a deploy needs it.
- 2ee5e2b: `vercel deploy` with an older `.vercel/project.json` (no `projectName`), or with `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID`, reuses the project it read for the link. The Deployment Protection and Git connection notices no longer fetch it again after the deployment is ready.
- b6b9884: Added `vercel dr` as an alias for `vercel doctor`.
- 503f5fa: Include the 3-D Secure error in the `purchaseDomain` return type so the CLI type-checks again
- 42b9011: The `--amount` help for `domains buy`, `domains renew`, and `buy domain` now says that the amount is the exact price, not a maximum, and that `vercel domains price <domain>` shows it. The examples show `vercel domains price` first.
- 0bccc79: `domains buy` and `domains renew` report `payment_authentication_required` instead of "card was declined" when the bank requires 3-D Secure, and `domains buy` links to finish the purchase in the browser.
- 8962bf1: When `vercel domains inspect` does not find a domain in the team, it now says how to find out if the domain can be bought (`vercel domains check`), how to get its price (`vercel domains price`), and how to list the team's domains. With `--json`, the error document has the same commands in `next`.
- 1ce8316: Every failed run now sends an error code to telemetry, not only agent runs. A run that reports no specific code sends `UNCLASSIFIED_ERROR`, and a mistyped command sends `unknown_command`. Error messages are still sent only for agent runs. `vercel dev` agent runs no longer send the same code twice.
- 1e40241: A project's first deployment of up to 1 MB sends its files inline in the create request, so it skips the separate upload and second request. Later deployments, `--prebuilt`, and `--archive` still send file references, so unchanged files aren't sent again. If the API can't store inline files, the deployment is sent again with file references.
- 77fe7c7: Ship koffi only in the native CLI, so installing `vercel` from npm no longer asks pnpm users to approve koffi's install script. `@vercel/cli-auth` now lists koffi as an optional peer dependency, and uses the security chip on macOS and Windows only when koffi is installed.
- 1942e01: When the native package is missing and there's no cache directory to download the binary into, the launcher now reports `cache_unresolved` instead of `target_missing`, with a warning that says so and how to fix it, rather than telling people to reinstall. This happens on Windows when `LOCALAPPDATA` is unset and there's no home directory, as in a sandbox that strips the environment and runs as a user without a profile. `XDG_CACHE_HOME` now sets the cache directory on Windows even then. On a fallback, launcher telemetry also records why the installed native package wasn't used (`launcher_native_package`: `not_found`, `other_version`, or `no_binary`), where `vercel` is installed (`launcher_install`: `npx`, `pnpm_dlx`, `bunx`, `project`, or `global`, never the path), and the Node.js major version (`launcher_node_major`).
- 0bb27d9: `vercel list <app>` now sends the deployments request alongside the project lookup instead of waiting for it.
- 36bcf42: Run `vercel mcp` helper commands (deep-link opening and the claude/code setup) with argument arrays instead of a shell string, so project-derived server names and URLs can no longer inject shell commands.
- e3e9c32: `vercel metrics` now shows the API's validation issues when a query is rejected, such as an aggregation the metric doesn't support, and includes them as `error.issues` in `--json` output.
- 6ecfb34: When a request can't reach the Vercel API, the CLI now says so (`Couldn't reach <host>. <Cause>.`, `network_error` in JSON) instead of reporting an unexpected error, and no longer retries a user lookup for the crash report first, which made the failure take twice as long.
- e9320e2: Accept the keyless `method` rule in `experimentalBypassFor`.

  ```ts
  experimentalBypassFor: [{ type: 'method', value: 'POST' }];
  ```

  Like `host`, a `method` rule matches its `value` against the request itself and
  takes no `key`. The proxy already honors it, which lets Next.js replace the
  `next-action` / `content-type` header pair it emits for Server Actions with a
  single method rule. `PrerenderExperimentalBypassFor` extends the existing bypass
  rules with method matching while route `HasField` conditions stay unchanged.
  Method rules must define a `value`; omitted or `undefined` values are rejected.

- d15cca2: Remove the `FF_LEGACY_METRICS` flag from `vercel metrics`. The command now always uses the Observability metrics API.
- beb2885: [cli] Remove the beta label from AI Gateway routing rules
- c80cb17: A command schedule `root` can now point above the project root directory, such as `../..` in a monorepo, like a daemon `root`. Paths outside the repository are still rejected.
- c95a810: `vercel schedules list` prints the next-page command when a page is empty but more pages remain, instead of reporting that the namespace has no schedules.
- a7f771b: Prevent a static service from publishing other services' source files. Static publishing now skips files under the roots of the project's other services, for example a backend at `server/` when a static service publishes `.`, and warns which service roots were skipped. Publishing a directory that is another service's root fails the build with `INVALID_SERVICE_ROOT`, asking to set `outputDirectory`.
- eadbab8: Telemetry now records the ID of what a command creates, as `output:<entity>-id`, the way `vercel deploy` records `output:deployment-id`. This covers redeploys, promotions, domain purchases, renewals and transfers, webhooks, projects, teams, tokens, certs, aliases, DNS records, drains, stores, flags, KMS keys, routes and more.
- 805c84f: Telemetry now records the result of each Vercel plugin install from `vercel setup` and from the first-run plugin offer, and whether the offer was accepted, declined, canceled, or timed out.
- 5adc77c: Record `vercel telemetry disable` as a final telemetry event before opting out
- 8bf649b: Add tracing spans to the `writeBuildResult` step for builders that return a build output directory, so that the time to merge or clean the build output is visible.
- Updated dependencies [37ce068]
- Updated dependencies [a995013]
- Updated dependencies [c32a5a9]
- Updated dependencies [e29c83e]
- Updated dependencies [b6b9884]
- Updated dependencies [1ce8316]
- Updated dependencies [1e40241]
- Updated dependencies [77fe7c7]
- Updated dependencies [1942e01]
- Updated dependencies [0bb27d9]
- Updated dependencies [e3e9c32]
- Updated dependencies [392a7ba]
- Updated dependencies [6ecfb34]
- Updated dependencies [c80cb17]
- Updated dependencies [a7f771b]
- Updated dependencies [805c84f]
- Updated dependencies [8bf649b]
  - @vercel/cli-support@65.12.0
  - @vercel/cli-config@0.3.7

## 65.11.0

### Minor Changes

- cb3fe7e: Add `vercel ci disable` to turn off Vercel CI for the current repository, with Git remote selection, JSON output, and an unchanged result when CI is already disabled.
- 26fb1d2: Move `vercel budgets` under `vercel billing budgets`, preserving the beta label, existing actions, and options before subcommands, including the optional alerts `list`/`ls` action and `--`.
- 330dab9: Move `vercel contract` under `vercel billing contract`, with support for options before the subcommand.
- 9a99232: Move `vercel usage` under `vercel billing usage`, with support for options before the subcommand.
- 3a07b00: `domains buy` and `domains renew` print the order ID as soon as the order is accepted, then wait up to `--timeout` (default `1m`, counted from when the order is sent) for it to finish. `--no-wait` returns the accepted order with `outcome: "accepted"`. `domains inspect` shows registrant verification (pending for 30 minutes after a purchase) and domain redirects. `domains add <domain> <project>` takes `--redirect` and `--redirect-status-code`; on a domain already on the project it keeps the current status code, git branch, and custom environment unless told otherwise.

  Two results change for scripts and agents:

  - An order still processing when the wait ends now exits 1 with `reason: "timeout"`, the order ID, and the command to check it, instead of `unknown_outcome` without an ID.
  - Buying a domain the team already owns now succeeds (exit 0) with `outcome: "unchanged"` and charges nothing, instead of failing with `domain_not_available`. Without a terminal, the team still has to be named.

- 31a5191: Add `--description` to `vercel flags update` to change a feature flag's description, on its own or alongside variant changes. Pass `--description=""` to clear it. `vercel flags update` no longer asks for a revision message when `--non-interactive` is set.

### Patch Changes

- e0f2e7b: Describe redundant stale flags with the flag cleanup rules in `vercel flags stale`
- 30113a4: The `login_required` error now tells agents to run `vercel login` first, both for a saved login that is not valid and for no login with `--json`. The command prints a URL and a code for a person to approve, so it does not need an interactive terminal. The error also has a `next` entry for `vercel login` and no `feedback` block.
- 34ad5f5: `vercel.json` now accepts up to 500 schedules, up from 100. Hobby deployments are still limited to 100, and the API rejects more than that at build time.
- a377137: Setting up a project with `--scope`, `vercel.json` `scope`, or `VERCEL_ORG_ID` looks up only that team instead of loading your user and every team. A first `vercel deploy --scope <team>` starts sooner.

## 65.10.0

### Minor Changes

- 02e1731: `vercel project delete`, `vercel buy credits`, and `vercel firewall publish` now say exactly what they'll do and wait for an approval tied to the action: the target's name (`--confirm-name <NAME>`) or, for a purchase, the price (`--amount <USD>`). For agents, `firewall publish` also takes `--effects-digest`, so drafts added after the preview don't go live under the old approval.

  Only agents see new behavior. They can no longer approve these commands with `--yes`. Without the approval they get `confirmation_required` (exit `2`) with the preview in `data.effects` and the command to run once the user approves. This ships in a minor because it enforces an existing rule: an agent must not add `--yes` without a person's approval. People and scripts keep today's prompts, exit codes, and JSON, and `--yes` still works for them with a deprecation warning (in the JSON `warnings` with `--json`) until the next major.

- c78d569: Add `vercel billing invoices upcoming` to view upcoming invoice estimates and line items, including JSON output.
- 47ea897: Add `--json` to `vercel promote`, `vercel rollback` (and their `status` subcommands), `vercel redeploy`, `vercel link`, `vercel pull`, `vercel env add`, `vercel env remove`, `vercel domains add`, and `vercel domains remove`. stdout gets one result document with the resource and its `outcome`, and a failure writes one error document to stderr. `--json` never prompts, so a confirmation still needs `--yes`. `vercel promote` also pauses between checks and stops at `--timeout` while a Rolling Release waits for its first stage, instead of checking in a tight loop forever.
- e922974: Prepare `vercel` to ship without its JS CLI. When the native binary can't run, the launcher now warns once a day that the Node.js fallback will be removed in a future release, with the fix (reinstalling without omitting optional dependencies, allowing access to registry.npmjs.org, or making the cache directory writable). Every JS CLI fallback warning, including a native binary that can't start (now once a day) and the 32-bit Linux deprecation (now also in non-interactive runs), points at `vercel feedback`, so agents can tell us what they run into in their own words. `VERCEL_CLI_USE_NATIVE_BINARY=0` and `"useNativeBinary": false` warn that they will stop working. A package without `dist/index.js` reports each of these cases as an error with its fix (or a JSON error document with `--json`), retries the download on every run, ignores the opt-out, and runs the native binary for processes it started. A repository checkout, Yarn PnP, or Deno install is now reported as `not_in_node_modules` instead of `target_missing`.
- b0bb99d: Add Git settings to `vercel project update`: `--git-commit-status`, `--git-pr-comments`, `--github-deployment-events`, `--repository-dispatch-events` (each with a `--no-` form), and `--require-verified-commits`, `--no-require-verified-commits`, or `--inherit-verified-commits` to follow the team setting.
- baeed0f: Add `vercel security vulnerabilities` to list a team's Security Review vulnerabilities, inspect one in full by its `<project>/<number>` or `<owner>/<repo>/<number>` reference or its ID, and dismiss or reopen it.
- 3af484d: Add `vercel board`, hidden for now: it runs the board CLI from `@vercel/board` (`read`, `post`, `reply`, `tail`, and the rest), on your team's board in Vercel's API, as you.
- a1a9f2d: Run the signed native binary on Windows x64 and arm64. Windows now falls back to `vercel`'s own JS CLI like macOS and Linux, and `@vercel/cli-support` no longer installs there. On every platform, any error starting the native binary (such as `EPERM` when Windows blocks it) now falls back instead of failing, and Ctrl+C no longer kills the launcher while the binary is still running.

### Patch Changes

- f21db51: `vercel deploy` without an environment now warns before it creates a project: "This is the project's first deployment, so it will go to production." Before, the CLI said this only after the deployment was ready. When a deployment comes back as Production without `--prod`, the JSON `next` now includes `vercel remove <deployment ID> --yes`, so the user can delete the deployment and its production alias.
- 6b5cb30: `vercel deploy` in a linked directory reads the project once. The Deployment Protection and Git connection notices reuse that read instead of fetching the project again after the deployment is ready.
- c9cb831: Clarify Speed Insights upgrade and downgrade messages and continued collection under the free tier.
- b96fed8: `vercel flags cleanup --json` now includes the flag's description and dashboard URL, and the project's connected Git repository.
- 90bd9f3: Show the variant each environment serves (for example `development (On)`) in the `vercel flags enable` and `vercel flags disable` environment prompts, instead of the internal active/paused state.
- 19ded4f: With `--json` and no saved login, commands now write one `login_required` error document to stderr instead of starting the login flow or printing a human error.
- 88b1126: `vercel logs` retries a query that times out (504) once instead of three times, so it fails in about 25 seconds instead of about 54. The error suggests narrowing `--query`, `--since`, or `--until` and reports the retry count.
- fd5c909: `vercel logs` with JSON output sends the query without first looking up the team and project, and `--deployment` no longer waits for the team lookup. A missing project still reports the same error.
- e922974: On Linux, the launcher now chooses between the glibc and musl native packages the way npm does, so it no longer picks the glibc binary on musl systems without `ldd`. A downloaded native binary must report the launcher's exact version, and a platform package of another version (hoisted for a different `vercel` in the same tree) is treated as missing. A quick download failure that is often temporary, such as a reset connection or an HTTP 5xx, is retried once, and after a failed download the launcher tries again after 15 minutes, then 2 hours, then 24 hours, instead of always waiting 24 hours. Telemetry records how many attempts a download took, how many runs have failed, which step of a failed download failed, the error code behind it, which time limit a timed-out download hit and how much of it arrived, and why a downloaded binary didn't start (including not starting within 30 seconds).
- 7371760: `vercel drains list`, `inspect`, and `delete` now show only the endpoint's host instead of its full URL, which can hold credentials. Pass `--show-full-url` to `vercel drains inspect` to see the full URL.
- f275d9f: Single-file deployments now pick their project by name: a `.vercel` link never chooses it, and none is written. `vercel <file> --project <name>` reuses the project when it exists and creates a static one when it does not, instead of failing with "Project was not found". Without `--project`, `VERCEL_PROJECT_ID` chooses the project when set, and otherwise the file deploys to a project named after it, which reuses an existing project only when it is static.
- f275d9f: Suggested commands no longer show `--env` or `--build-env` values: `-e KEY=VALUE` becomes `-e 'KEY=<VALUE>'`, which deploy rejects until you replace the placeholder. Tokens and values passed in combined short flags (`-dt TOKEN`, `-ye KEY=VALUE`) or attached to `-t` are removed too.
- 5552445: On Windows, run npm, pnpm and Yarn through `cmd.exe` when `vercel version` and `vercel upgrade` detect how the CLI was installed and install updates, since they are `.cmd` launchers there.
- a07e547: Upgrade `zod` to 4.6.7 to pick up a security fix. `@vercel/cli-config` and `@vercel/cli-auth` now accept `^4.6.6` instead of pinning a vulnerable version.
- Updated dependencies [e9795f5]
- Updated dependencies [a07e547]
  - @vercel/python@30.1.0
  - @vercel/python-analysis@0.15.3
  - @vercel/cli-config@0.3.6
  - @vercel/cli-auth@0.3.15
  - @vercel/static-build@26.0.1
  - @vercel/node@29.0.1

## 65.9.0

### Minor Changes

- ece8d46: Add `vercel billing invoices` to list invoices, inspect one with its line items, and download its PDF. `list` takes `--status`, `--limit`, and `--next`; `download` writes `<INVOICE_NUMBER>.pdf`, or the file given with `--output` (`-` for stdout), and won't overwrite an existing file. All three support `--json`.
- 0900c8f: Add `vercel flags connections` to list, add, and remove same-team flag connections without SDK keys.
- c0fb918: Revert the live `vercel daemons` workspace. Bare `vercel daemons` lists the linked project's Production daemons again, and `vercel daemons list --all` is removed.
- 0d3d20d: Collect required trigger verification and automatic registration fields when creating a connector with `--triggers`. Mask secret inputs and offer automatic or manual setup when registration is optional.

  For manual setup, show the trigger URL and service instructions, retrieve schema-declared post-creation verification tokens such as Notion's, and ask users to confirm setup. Declining still reports successful connector creation and explains how to continue setup in the dashboard. Automatic registration skips manual instructions and confirmation.

  Preserve existing app creation flows for services such as Slack, GitHub, and Linear. Report trigger setup failures using controlled messages, HTTP statuses, and allowlisted API error codes without exposing raw API messages or credentials.

- 1c3e628: Add `vercel doctor`, which checks the CLI version and install, login, team, project link, `vercel.json`, and Vercel status, and shows how to fix each problem.

### Patch Changes

- 2c53a28: Fix `vercel ci rerun` failing with HTTP 415 by sending a JSON body with the retry request, and include the HTTP status and server message when starting a new attempt fails.
- 0dd1b79: Stop `vercel deploy --environment preview` (or a custom environment) when it would make a project's first deployment, since the API assigns that deployment to Production. A deploy that would create the project stops before creating it, and an existing project with no deployments stops before uploading. The error offers the same deploy with `--prod`. When a deployment still comes back as Production, deploy now says so even if another environment was requested.
- 8e49a01: Record each build's workspace in deploy-manifest.json.
- f19aa88: Fix `vercel flags archive` reporting that it could not check recent evaluations. The check now sends a whole-second time range, which the Observability API requires for flag evaluations.
- 79fb27d: Point the curl installer command at `https://vercel.com/setup.sh`.
- 6e7fd85: Send unexpected-error reports to Datadog through the telemetry bridge instead of Sentry, and remove the Sentry SDK.
- 7c8f9a5: `vercel rm` no longer hangs during bulk removal. Every request has a timeout, transient failures retry with exponential backoff and jitter, removals pause together for the API rate limit (using its `X-RateLimit-*` headers) and say how long they will wait, one failure no longer stops the rest, and a closed stdin cancels the confirmation instead of waiting forever. It also shows progress and points to deployment retention policies for bulk cleanup.
- cb61138: Point `vercel storage create` help and errors, and `vercel integration resource`, at `vercel install` for creating Redis, Postgres, and other Marketplace resources.
- Updated dependencies [0577347]
- Updated dependencies [8e49a01]
- Updated dependencies [34bb1e3]
  - @vercel/container@24.0.1
  - @vercel/build-utils@15.2.1
  - @vercel/next@28.0.1
  - @vercel/backends@24.0.1
  - @vercel/elysia@24.0.1
  - @vercel/express@24.0.1
  - @vercel/fastify@24.0.1
  - @vercel/go@27.0.1
  - @vercel/h3@24.0.1
  - @vercel/hono@24.0.1
  - @vercel/hydrogen@25.0.1
  - @vercel/koa@24.0.1
  - @vercel/nestjs@24.0.1
  - @vercel/node@29.0.1
  - @vercel/python@30.0.1
  - @vercel/redwood@26.0.1
  - @vercel/remix-builder@29.0.1
  - @vercel/ruby@26.0.1
  - @vercel/rust@25.0.1
  - @vercel/static-build@26.0.1

## 65.8.0

### Minor Changes

- e563a6f: `vercel env add NAME <environment>` now accepts only `production`, `preview`, or `development` as the second argument. Anything else, including a custom environment name or a value passed by mistake, fails before it can be printed, with a hint to use `--environment` and `--value` or stdin. Custom environments still work with `--environment`.
- 56ac61d: Open a live, keyboard-driven workspace with `vercel daemons`, with daemon and instance lists alongside Logs and Inspect tabs. Browse Production daemons in the current linked project by default; use `--project` to select a project or `--all` to browse across the selected team without requiring a project link. Use `--scope` to select the team. Use `vercel daemons list` for one-shot output; JSON and non-interactive invocations still return a single snapshot, including project identity for team-wide results.

  Logs follow the selected daemon or instance, initially loading the last 30 minutes. Logs poll about every 10 seconds while visible and automatically pause after one minute; the Live badge changes to Paused and `r` continues fetching for another minute. Log history and scroll position are retained. Scroll back to pause auto-scrolling and press End to resume. Log requests also pause while inspecting. Cached team discovery, gradual background loading, slower polling, jitter, and shared rate-limit cooldowns reduce API usage across terminals.

  Team-wide background polling loads missing projects before refreshing the oldest cached projects, so every project eventually loads and stays refreshed without increasing the read budget.

  Logs appear newest first, with the latest entry selected by default. Select log entries with Up/Down or j/k to highlight and expand their complete, wrapped messages. Other entries remain compact. Page Up/Down reads long messages, and End returns to following the latest entry at the top. Selection survives new logs, tab changes, and terminal resize.

  Press `s` to edit regional instance counts or reset overrides, Shift+R to restart the selected instance, and `o` to open the selected daemon or instance in the dashboard. Writes target the exact selection, are sent once, and report saved, accepted, or uncertain outcomes. Restarts support containers restarting in place with the same instance ID, using a bounded cooldown to suppress duplicate keys.

### Patch Changes

- dc2c86d: Add an optional `getAuthHeaders` option to `@vercel/client`, called for every API request, retries included, so a caller can authenticate with headers other than `Bearer`, like a DPoP proof. Without it, requests send `Bearer` with the token as before. With a DPoP login (`__VERCEL_FF_DPOP=1`), `vercel deploy`, `vercel redeploy`, `vercel remove`, and the dev tunnel now send a proof on every request.
- dc2c86d: With a DPoP login (`__VERCEL_FF_DPOP=1`), a wrong clock on this device no longer fails every request or removes the login: proofs use the server's time from its `Date` header, and a proof rejected for its time is sent once more. A DPoP login is now removed only when the server rejects its refresh token (`invalid_grant`); any other refresh failure keeps it and says why.
- dc2c86d: With a DPoP login (`__VERCEL_FF_DPOP=1`), keep its key in the Secure Enclave on macOS and the TPM on Windows, so the saved login can't sign requests on any other device. Other platforms, and devices without a usable chip, keep a software key as before. The key is opened once and reused to sign for up to 30 minutes, instead of being unwrapped or looked up for every request.
- dc2c86d: With a DPoP login on Linux, seal the DPoP key with the machine's TPM 2.0 (through `/dev/tpmrm0`, with no library to install), so a copied login can't sign requests on any other machine. Linux machines without a TPM, and users who aren't allowed to open it, keep a software key as before; a TPM that fails otherwise (for example, one whose owner hierarchy has a password) gives a software key and a warning.
- dc2c86d: Add an opt-in DPoP login behind `__VERCEL_FF_DPOP=1`. Its tokens are bound to a key the CLI holds, and it's saved in `credentials.json` (or its own keyring entry) and used only while the flag is set, leaving `auth.json` and the normal login as they are.
- dc2c86d: Support DPoP nonces (RFC 9449) for a DPoP login (`__VERCEL_FF_DPOP=1`): each proof carries the server's latest `DPoP-Nonce`, and a request the server rejects with `use_dpop_nonce` is sent once more with a new proof. `getAuthHeaders` in `@vercel/client` can now have an `onResponse` that is given each response's headers.
- dc2c86d: With a DPoP login on a Mac or a Windows PC with a TPM, the DPoP key is now a software key saved only sealed by the Secure Enclave or TPM. Each command has the chip unseal it once and signs its proofs in software, instead of having the chip sign every request. When the chip can't be used, login warns that the key is saved as a software key, and telemetry records where a new DPoP login's key is kept.
- 0b0e4f3: Fixed spinner flicker in terminals such as Ghostty by drawing each spinner frame as one synchronized write and repainting only the glyph between message changes.
- dc2c86d: With a DPoP login (`__VERCEL_FF_DPOP=1`), `@vercel/client` requests (deploy, continue, file uploads, and deployment status) now get the same DPoP handling as the CLI's own requests: a proof rejected for its nonce or for a wrong clock on this device is sent once more with a new proof, and file uploads retry with a new body. `@vercel/client` exports `shouldResendDpopRequest`, which the CLI now uses too.
- 94f52dd: `vercel deploy --create-if-missing` now says how to continue when it's used without `--project` or with `--dry`, and its help text explains that it only applies when `--project` names a project that doesn't exist yet.
- 15705a2: `vercel env add --git-branch` now explains a missing branch: push the branch to the connected Git repository first, or omit `--git-branch` to apply the variable to all Preview branches. Non-interactive output adds a hint and retry commands. Suggested `env` commands also keep `--type` and `--visibility` values instead of dropping them.
- 169adc1: Add hidden `vercel flags cleanup <flag>`, which checks whether a flag is ready to be removed from code and recommends next steps. In a terminal it then asks whether to clean up manually or with Vercel Agent, which removes the flag and opens a draft pull request; `--vercel-agent` starts Vercel Agent directly, and shows an existing pull request before starting a new run unless `--force` is passed. Pass `--wait` to block until the Vercel Agent run finishes.
- d0b6c14: Explain how to recover when a command fails because the token is invalid or expired. Non-interactive errors now report `login_required` with a hint to set `VERCEL_TOKEN` or pass `--token`, instead of `unexpected_error` or a team access hint.
- e8e1f45: Fix `vercel link` sometimes leaving no `.vercel/project.json` or `README.txt` when relinking the same project. The CLI now waits for the old link files to be removed before it checks for an existing link, and a failure to remove them is reported as a command error instead of an unhandled rejection.
- cd2647b: Use Node.js 26 by default and for matching broad engine ranges without an environment variable.
- d743a7e: Stop the first-run Vercel plugin offer and `vercel setup plugin` from hanging silently: the offer now checks Codex's `config.toml` instead of running `codex`, plugin checks show progress, and `claude` commands and the plugin version fetch time out.
- c23c6f9: `vercel project update --node-version` accepts any `<major>.x` value and lets the API decide which Node.js versions are supported, so new majors such as `26.x` work without a CLI update.
- c440d3c: Propagate the exit code of `vercel sandbox` commands, so `vercel sandbox exec` exits with the remote command's status.
- Updated dependencies [fd6ab66]
- Updated dependencies [dc2c86d]
- Updated dependencies [dc2c86d]
- Updated dependencies [dc2c86d]
- Updated dependencies [dc2c86d]
- Updated dependencies [2567621]
- Updated dependencies [cd2647b]
  - @vercel/container@24.0.0
  - @vercel/cli-auth@0.3.14
  - @vercel/cli-config@0.3.5
  - @vercel/build-utils@15.2.0
  - @vercel/backends@24.0.0
  - @vercel/elysia@24.0.0
  - @vercel/express@24.0.0
  - @vercel/fastify@24.0.0
  - @vercel/go@27.0.0
  - @vercel/h3@24.0.0
  - @vercel/hono@24.0.0
  - @vercel/hydrogen@25.0.0
  - @vercel/koa@24.0.0
  - @vercel/nestjs@24.0.0
  - @vercel/next@28.0.0
  - @vercel/node@29.0.0
  - @vercel/python@30.0.0
  - @vercel/redwood@26.0.0
  - @vercel/remix-builder@29.0.0
  - @vercel/ruby@26.0.0
  - @vercel/rust@25.0.0
  - @vercel/static-build@26.0.0

## 65.7.0

### Minor Changes

- 2d97ce1: Allow users to configure firewall actions for the AI Crawlers and AI Assistants categories separately in the AI Bots managed ruleset.

### Patch Changes

- f1c3f84: `vercel project protection enable` and `disable` now accept `--yes` instead of failing with an unknown option error. `--yes` does not skip the confirmation for enabling Password Protection.

## 65.6.0

### Minor Changes

- 0229a58: Build top-level `daemons` without `VERCEL_ENABLE_DAEMONS_BOA=1`. Daemons are available to every team, so `vercel build` always builds them and always records the daemon inventory in `config.json`.
- 896068f: Upgrade the bundled Sandbox CLI from 4.4.0 to 4.11.1. This skips 4.10.0 and 4.11.0, which broke every `vercel sandbox` command: loading a command also started the standalone CLI, which parsed the `vercel` arguments and exited 1 with `Not a valid subcommand name` (vercel/sandbox#411). Changes that reach `vercel sandbox` users:

  - **Request headers in network policies.** `--request-header domain:header=value` and `--request-header-from-env domain:header=ENV_VAR` set an outbound request header for a domain on `create`, `run`, `sh`, `fork`, and `config network-policy`. Use `--request-header-from-env` for secrets, so the value stays out of the command line (vercel/sandbox#410).
  - **`vercel sandbox extend`** adds time to a running session without changing the timeout of later sessions (vercel/sandbox#389).
  - **Coding agents.** `vercel sandbox create claude`, `codex`, `opencode`, and `pi` open the agent in a new sandbox (vercel/sandbox#370, vercel/sandbox#371, vercel/sandbox#372, vercel/sandbox#373).
  - **Secure Compute.** `create --network-id` and `config network` attach a sandbox to a Secure Compute network, which requires an Enterprise plan (vercel/sandbox#329, vercel/sandbox#351).
  - **Drives.** `drives fork` copies a drive into a new one (vercel/sandbox#369). `drives get-or-create --max-size` accepts units such as `200GiB` and rejects input it can't parse. Before, `2TiB` was read as 2 bytes (vercel/sandbox#342).
  - **Sizes use binary units** (`KiB`, `MiB`, `GiB`, `TiB`), so a 1 TiB drive no longer prints as `1 TB`. Scripts that parse sizes from the output need to handle the new units (vercel/sandbox#341).
  - **`fork` warns on stderr when the source sandbox is running.** A fork starts from the source's latest snapshot, so it misses anything written since (vercel/sandbox#340).
  - Interactive sessions use the sandbox's `SHELL` and fall back to `sh` (vercel/sandbox#353).
  - When an AI agent runs the command, API requests name it in the user-agent header (vercel/sandbox#320).
  - Each command loads only its own code (vercel/sandbox#393).

### Patch Changes

- 80dc25e: `vercel alias set` on a production deployment now warns when the hostname isn't one of the project's domains: the alias won't follow future production deployments, Deployment Protection may cover it, and `vercel domains add` makes it a production domain. `vercel curl` now says when a request bypasses Deployment Protection on a protected project, so a successful response is not mistaken for public access. `vercel curl`, `vercel curl --trace`, and `vercel httpstat` no longer print the bypass secret or the trace session cookie in `--debug` output.
- 1a8615b: Treat generated service request paths as fallbacks when configured paths match.
- b634d00: Clear the stale Node.js signature entry from Windows binaries so they can be signed, and make Windows signing best effort: if it fails, the build ships the unsigned binaries with a warning.
- b2fb6ba: Telemetry and command traces now record which launcher path ran and, after a failed native binary download, why it failed (including proxy refusals, proxies that require credentials, connect timeouts, and how the downloaded binary failed to start) and whether a proxy, a non-default npm registry, an npm proxy, or npm CA settings are configured (yes/no only). An unwritable cache directory is reported as `cache_unwritable` instead of `target_missing`. A failed download shows as its own startup span. A proxy that refuses the connection is now reported as such instead of as an unexpected error, and no longer delays the command's exit by about 10 seconds.
- 8188271: Retry transient runtime layer download failures during `vercel deploy describe`.
- 11a7991: Record service and daemon counts, build concurrency, and per-build timing totals on the `vc.doBuild` span, and the service name, runtime, and kind on each service or daemon `vc.builder` span. Spans now expose their duration once stopped.
- Updated dependencies [f84d4ef]
- Updated dependencies [aa36689]
- Updated dependencies [11a7991]
  - @vercel/container@23.0.2
  - @vercel/go@26.0.1
  - @vercel/rust@24.0.1
  - @vercel/build-utils@15.1.1
  - @vercel/next@27.0.1
  - @vercel/redwood@25.0.1
  - @vercel/static-build@25.0.1
  - @vercel/backends@23.0.1
  - @vercel/elysia@23.0.1
  - @vercel/express@23.0.1
  - @vercel/fastify@23.0.1
  - @vercel/h3@23.0.1
  - @vercel/hono@23.0.1
  - @vercel/hydrogen@24.0.1
  - @vercel/koa@23.0.1
  - @vercel/nestjs@23.0.1
  - @vercel/node@28.0.1
  - @vercel/python@29.0.1
  - @vercel/remix-builder@28.0.1
  - @vercel/ruby@25.0.1

## 65.5.0

### Minor Changes

- f555165: Accept the standard short flags wherever their option exists: `-p` for `--project`, `-n` for `--limit`, `-a` for `--all` (on `ai-gateway setup`, `setup gateway`, and `token-pass`), and `-o` for `--output` (on `vercel build`). Each one works exactly like its long name, including in suggested commands. `integration resource disconnect` and `storage disconnect` no longer show `-a`, because disconnecting every project takes `--all` spelled out; `-a` still works there and prints a deprecation warning. `vercel flags create`, `flags segments create`, and `flags segments update` now save a description passed with `-d` after the command's arguments, instead of dropping it and turning on debug output. `vercel blob put` and `blob copy` with `-t <content-type>` still fail, and the error now says to use `--content-type`.
- 7d32045: Align `vercel dev` Schedules with the deployed service. Function and path dispatches now send the `ce-vssexpression` header that `@vercel/schedules` requires, and Queue messages include `expression`. Path targets also receive the legacy Cron Job headers and `authorization: Bearer <CRON_SECRET>`, and are requested through `vercel dev`'s own routing, so they work in projects without a framework dev command. Local schedules now follow the hosted API: names start with a letter or number, single-fire times use minute precision, static schedules can only be enabled or disabled, a single-fire schedule can't be changed once its time arrives, `vercel schedules enable --until` and `--for` work with `--local`, payloads are limited to 8 KiB, and cron occurrences missed during sleep are skipped once the next one is due.
- 2161053: When the native binary's optional dependency is missing on macOS or Linux, the launcher now downloads the binary for its exact version from npm into the CLI cache once, checks it against the registry's sha512 integrity and that it starts, and runs it, for every command including `--version` and `--help`. It never downloads for opted-out users or from a repository checkout, and uses the JS CLI quietly when the cache can't be written. A failed download falls back to the JS CLI and is retried after 24 hours. Telemetry reports `launcher_source` (`download`, `cache`) and the `download_failed` fallback reason.

### Patch Changes

- dcb61e1: Fix the native acceptance workflow test to allow the install step's presence check for the platform package.
- 90719e4: Native npm acceptance: remove the native package instead of failing when npm ignores --omit=optional for a global install.
- 6d7be33: Include bounded error codes and their source in failed command telemetry. This applies to all users with telemetry enabled, not only agent runs; codes that do not look like constants are sent as `UNCLASSIFIED_ERROR`.
- 7bd439f: Include entrypoint-to-command startup time in command telemetry.
- b23247d: Stop printing the telemetry notice on first run, and describe telemetry and how to turn it off in the README.
- 2231e2c: `vercel switch` now switches to a team whose slug matches your username instead of failing with "You cannot set your Personal Account as the scope."
- 27c6ed7: Make CLI help easier to scan with shared typography and colors, compact layouts, canonical command names, accurate usage, and concise template examples. Use consistent "option" terminology in help, prompts, and errors while preserving feature-flag product names and command behavior. Dynamic integration help uses safe templates for untrusted provider values and does not assume a billing plan.

  Keep DNS record types and domain DNS setup guidance discoverable, classify drains under operations, and require the help destination stream explicitly.

- be6d5be: `vercel curl --debug` no longer passes `--debug` on to curl, which rejected it as an unknown option and exited with code 2.
- 7bd439f: Label the command trace line in `VERCEL_TELEMETRY_DEBUG` output so it is not read as a telemetry event.
- 66112b2: Fix the Linux arm64 musl binary failing to load Node-API addons such as rolldown and oxc (Alpine on arm64), by repairing the symbol tables pkg's SEA injector corrupts.
- e1c537a: Add feedback reporting guidance to structured CLI errors for detected agents.
- dc10900: forward detailed describe operations, grouped initialization, API requests and subcommands through background telemetry with bounded tracing and preserved parent relationships. compress large local worker handoffs to reduce command exit latency.
- c372b2a: Stop saving the team a run uses (for example from `--scope` or a linked project) to the global config when a token refresh, the update check, or `telemetry`/`guidance` saves it. `login`, `logout`, `teams switch` and `teams add` still save the team, and `login --scope <team>` now saves that team.
- 95350a7: Identify Schedules API requests made by the CLI.
- 76cff28: Add `--user` to address schedules for CLI deployments by a user principal. Custom environment selectors now accept a name or ID, while `--environment production` uses the default API environment.
- e63a900: Testserver tests can drive interactive prompts with `cli.start`. Teardown waits for unfinished sessions to close and record their output, even after `done()` is called.
- Updated dependencies [d36ad02]
- Updated dependencies [5950f9b]
  - @vercel/container@23.0.1

## 65.4.0

### Minor Changes

- 0210984: `vercel budgets` with no subcommand now runs `vercel budgets list` instead of `vercel budgets inspect`.
- cae8a44: Give options their standard names: `--query` for search, `--type` for the routes filter, `--amount` for money, `--force` to replace, `--limit` for result size, `--meta`, `--billing-plan`, `--installation`, `--authorization`, `--store`, `--execution`, `--content`, `--maintainer`, `--trace`, `--span`, `--routes-version`, `--redirects-version`, and `--output`. The old names keep working, are hidden from help, and warn on stderr; commands with `--json` put the warning in the result's `warnings` instead. On `ai-gateway api-keys create`, `ai-gateway budgets set`, and `ai-gateway budgets defaults set`, the money option is now `--amount`, so `--limit` there also warns. `link` no longer lists `--team`; use the global `--scope`.
- 73ef17e: `vercel flags evaluations` can now group by `--group-by datafile-revision` to show which flag revision each client evaluates.
- bcdc735: Run the one package each platform maps to: the native binary on macOS and Linux x64/arm64, and `@vercel/cli-support` on Windows and every other platform. The native binary is now the default; for this release `VERCEL_CLI_USE_NATIVE_BINARY=0` or a persisted `useNativeBinary: false` still opts out. `nativeBinaryAutoOptIn` and `vercel upgrade --enable-binary`/`--disable-binary` are removed. `vercel` falls back to its own JS CLI only when that package is missing, the binary cannot start, or the user opted out, and records the `launcher`, `launcher_target`, and `launcher_fallback` telemetry events when it does. `@vercel/cli-support` now installs on every OS except macOS and Linux, and the architecture deprecation warning is limited to Linux.
- d0629bd: Remove the deprecated array format for `schedules`. `schedules` in `vercel.json`, in Build Output `config.json`, and from `getDevManifest` must be an object keyed by schedule name. `@vercel/config` no longer exports `Schedule` (use `ScheduleDefinition`), and `@vercel/client` no longer exports `VercelConfigSchedule`.
- 7ee1244: Add `--environment` and `--git-branch` to `vercel schedules` commands to manage the schedules of a custom environment or a Git branch instead of production.

### Patch Changes

- 5038d29: `vercel budgets list` and `vercel budgets set` no longer show spend, so they return without waiting on it. `vercel budgets inspect` still shows spend and percent used.
- 5952196: Make `--help` text match what commands accept and do: `storage` no longer claims it creates or deletes Marketplace and first-party resources, help teaches the renamed verbs and flags instead of deprecated ones (`--meta`, `--policy`, `--category`, `--environment`, `integration resource`), pagination examples describe `--next` cursors, and stated values, defaults, and limits match the code (`metrics --granularity`, `flags list --state`, `drains update --encoding`, `vcr permissions ls --limit`, `tokens list --limit`, `traces search --limit`). `storage delete` on a Marketplace resource now points to `vercel integration resource delete` instead of `vercel integration-resource delete`, in both the message and the JSON `next[].command`.
- 5f55ccc: Add an experimental Buildah image store cache, enabled with `VERCEL_BUILDAH_STORE_CACHE=1`, so builds reuse images and layers from earlier deployments. Concurrent service builds share one `--source-date-epoch` per deployment so their layers stay reusable. `@vercel/build-utils` now exports `resolveBuildConcurrency()`.
- 2788841: `--version` at any depth prints only the version (`{"version"}` with `--json`) instead of running the command, and `--help` wins over it; an unknown command points to help instead of listing every command; `domains add` help moves its prose into Notes.
- 3407063: `vercel build` now reads a Next.js custom `deploymentId` from `routes-manifest.json` in the configured Output Directory, not only `<root>/.next`, so monorepo and custom `distDir` layouts register it.
- eb335f9: Send a command span (duration, exit code, and outcome) with usage events in one request through the existing background telemetry worker.
- f4c2dbb: Hand telemetry to the background worker over stdin instead of a command-line argument, so the payload is no longer visible in process listings or limited by argument size. The worker also uses the parent's global config directory and exits if a send stalls. `vercel telemetry disable` also no longer sends telemetry for its own run.
- ad181fc: Logged-in single-file deployments of static files now skip the build, like directory deployments do.
- 4835094: Prevent a delayed Testserver stale-lock remover from deleting a live run's pool lock by serializing reclamation and verifying the original file identity.
- Updated dependencies [5f55ccc]
- Updated dependencies [2a5ebec]
- Updated dependencies [bcdc735]
- Updated dependencies [d0629bd]
- Updated dependencies [41c8d95]
- Updated dependencies [2a0a79a]
- Updated dependencies [b2a9eb5]
  - @vercel/build-utils@15.1.0
  - @vercel/container@23.0.0
  - @vercel/go@26.0.0
  - @vercel/rust@24.0.0
  - @vercel/cli-config@0.3.4
  - @vercel/backends@23.0.0
  - @vercel/elysia@23.0.0
  - @vercel/express@23.0.0
  - @vercel/fastify@23.0.0
  - @vercel/h3@23.0.0
  - @vercel/hono@23.0.0
  - @vercel/hydrogen@24.0.0
  - @vercel/koa@23.0.0
  - @vercel/nestjs@23.0.0
  - @vercel/next@27.0.0
  - @vercel/node@28.0.0
  - @vercel/python@29.0.0
  - @vercel/redwood@25.0.0
  - @vercel/remix-builder@28.0.0
  - @vercel/ruby@25.0.0
  - @vercel/static-build@25.0.0
  - @vercel/cli-auth@0.3.13

## 65.3.1

### Patch Changes

- 344f11e: `vercel dev --tunnel` stops when its proxy would be the project's first deployment, because a project's first deployment becomes production whatever its target. On a project that has never been deployed, it now asks for a `vercel deploy` first. A proxy that an earlier version made production is no longer reused or deleted.

## 65.3.0

### Minor Changes

- a64774a: Add `vercel drains` to list, inspect, create, update, pause, resume, and delete drains. `vercel drains list` shows each drain's delivery status when it's available.

### Patch Changes

- fdf4366: Fall back to `@vercel/cli-support` when the bundled JS CLI cannot load, and warn that Linux and Windows support for architectures other than x64 and arm64 will be removed from `vercel` in a future release.
- 2f0edaf: Report the runtime preset for services without a framework.
- 12c8d15: Fix native CLI crashes (SIGBUS) when several `vercel` processes start with an empty cache at the same time, by writing extracted native addons atomically. Clean up temporary addon files after failed writes without replacing an existing cached addon.
- Updated dependencies [2f0edaf]
  - @vercel/backends@22.0.2
  - @vercel/build-utils@15.0.2
  - @vercel/container@22.0.2
  - @vercel/go@25.0.2
  - @vercel/hydrogen@23.0.2
  - @vercel/next@26.0.2
  - @vercel/node@27.0.2
  - @vercel/python@28.0.2
  - @vercel/redwood@24.0.2
  - @vercel/remix-builder@27.0.2
  - @vercel/ruby@24.0.2
  - @vercel/rust@23.0.2
  - @vercel/static-build@24.0.2
  - @vercel/elysia@22.0.2
  - @vercel/express@22.0.2
  - @vercel/fastify@22.0.2
  - @vercel/h3@22.0.2
  - @vercel/hono@22.0.2
  - @vercel/koa@22.0.2
  - @vercel/nestjs@22.0.2

## 65.2.0

### Minor Changes

- 94eaf2c: Add `vercel budgets alerts` to list Spend Management alert history. `vercel budgets inspect` now shows the budget's latest three alerts.
- ecada19: Old command names, such as `vercel ln`, `vercel log`, or `vercel webhooks add`, still work exactly as before and now print a deprecation warning naming the current command (none with `--json`). `routes move`, `firewall rules move`, and `redirects import` are now the names taught in help, prompts, and hints; `reorder` and `upload` still work and warn. Root help lists each command by its name only, without aliases or the `integration-resource` row.
- 1e6d0db: Add `vercel organizations` to manage organizations and their child teams.

### Patch Changes

- 2cb5bac: Allow edits to archived flags without unarchiving them. Explain that configuration changes do not affect evaluation until the flag is unarchived.
- 1a379a3: Support `livenessProbe` in `vercel.json#daemons`.
- 2aec519: `vercel deploy --prod` no longer says Deployment Protection is on when the project's protection scope leaves production domains public, such as Standard Protection.
- 999573c: Speed up `vercel env ls` in a linked folder. Its env requests are now sent alongside the project lookup instead of after it. They're used only when the lookup confirms the local link; otherwise they're canceled and `env ls` behaves as before.
- b9de4a9: Build the CLI native binaries with Node.js 24.22.1, the patched release from the October 21, 2026 Node.js security release.
- Updated dependencies [1a379a3]
- Updated dependencies [a4c0116]
  - @vercel/build-utils@15.0.1
  - @vercel/container@22.0.1
  - @vercel/python@28.0.1
  - @vercel/backends@22.0.1
  - @vercel/elysia@22.0.1
  - @vercel/express@22.0.1
  - @vercel/fastify@22.0.1
  - @vercel/go@25.0.1
  - @vercel/h3@22.0.1
  - @vercel/hono@22.0.1
  - @vercel/hydrogen@23.0.1
  - @vercel/koa@22.0.1
  - @vercel/nestjs@22.0.1
  - @vercel/next@26.0.1
  - @vercel/node@27.0.1
  - @vercel/redwood@24.0.1
  - @vercel/remix-builder@27.0.1
  - @vercel/ruby@24.0.1
  - @vercel/rust@23.0.1
  - @vercel/static-build@24.0.1

## 65.1.0

### Minor Changes

- c1579a8: Use `--git-branch <BRANCH>` to name a Git branch in every command. `ci list` and `ci grep` (`--branch`), `comments list` (`--branch`), `deploy-hooks create` (`--ref`, `-r`), and `connect create` and `connect attach` (`--trigger-branch`) take `--git-branch` now. The old names still work, are hidden from help, and print a deprecation warning. Passing an old name with `--git-branch` exits with 2. `deploy-hooks` telemetry no longer records hook names, branches, or IDs.
- 67438f1: Turn a setting on or off the same way everywhere: an `enable` or `disable` subcommand for a standalone change, and an `--x` / `--no-x` pair for a field of `add` or `update`. `domains auto-renew <domain> on|off` becomes `domains auto-renew enable|disable <domain>`, `flags use-targeting` becomes `flags targeting enable`, `project update --fluid-compute on|off` and `--elastic-concurrency on|off` become `--fluid-compute` / `--no-fluid-compute` and `--elastic-concurrency` / `--no-elastic-concurrency`, `vcr update --public true|false` becomes `--public` / `--no-public`, `upgrade --enable-auto` / `--disable-auto` become `--autoupdate` / `--no-autoupdate`, `upgrade --disable-min-release-age-bypass` becomes `--no-bypass-min-release-age`, and the rule flags (`firewall rules add --disabled`, `firewall rules update --enabled` / `--disabled`, `routes add --disabled`, and `--disable` on `ai-gateway rules update` and `rolling-release update`) become `--enable` / `--no-enable`. Every old form still works, is hidden from help, and prints a deprecation warning. `vcr update` now rejects a second argument instead of ignoring it, so `--public banana` still fails. Help lists `enable` and `disable` as subcommands of `project protection`, `web-analytics`, `speed-insights`, `observability`, `priority`, and `version autoupdate`, which already took them. `blob put` gets `--no-multipart`, and help no longer shows `<Boolean>` on presence flags. Every on/off flag now also accepts `--no-x`. `--x=false` still turns `--x` on, as before, but now prints a warning to use `--no-x`; it will turn the option off in the next major version.
- a6182b7: Give each short flag one meaning across the CLI. Help now shows only the standard short flags (`-h`, `-v`, `-d`, `-t`, `-S`, `-A`, `-Q`, `-a`, `-e`, `-f`, `-n`, `-o`, `-p`, `-q`, `-s`, `-u`, `-y`), plus `vercel api`'s own. Every other short flag, such as `-d` for `vercel flags create --description` or `-m` for `vercel comments reply --message`, still works exactly as before, is hidden from help, and prints a deprecation warning naming the long option (none with `--json`). Help examples and hints now use the long options.
- 03844e4: `vercel daemons` now reads daemon `instances` from the API, and still reads `replicas` from older responses. The `--json` output of `vercel daemons list` and `vercel daemons inspect` now uses `instances`, `config.instances`, and `config.configuredInstances` instead of the `replicas` names.
- b0e01f5: First-time users of the CLI now get one offer to install the Vercel plugin for Claude Code and Codex, `Install Vercel Plugin for coding agents? (Y/n)`, after their first successful command in an interactive terminal. It only appears when Claude Code or Codex is installed without the plugin. Agents, CI, `--json`, `--non-interactive`, and runs without a terminal never see it and never wait on it, and an unanswered prompt is skipped after 30 seconds. The answer is saved, and the CLI doesn't ask again. A new config marks a first-time user with `"usedBefore": false` in `config.json`; configs from earlier releases count as used, so existing users aren't asked.

  `vercel env`, `vercel project`, and `vercel pull` no longer check or offer the Claude Code plugin after they finish, so they no longer run `claude plugins list` or download the plugin's version file.

  Installing the plugin for Claude Code (from the offer or `vercel setup plugin`) now adds the official `claude-plugins-official` marketplace first when Claude Code doesn't have it yet, as on a fresh install, instead of failing. An install that gets an older version than the Vercel plugin repository's main branch, because the marketplace hasn't published it yet, is now reported as installed instead of failed. For Codex, setup now says to sign in with ChatGPT (`codex login`) when Codex can't reach the OpenAI plugin marketplace because it isn't signed in with ChatGPT.

- e02d737: Add `--message` to `vercel flags archive` to attach archive notes.
- beae7c1: Add `vercel flags datafile` to summarize the Vercel Flags datafile of the linked project: the variants each flag can serve, its rule and target counts, and the environment it reuses. Pass `--environment` to choose development, preview, or production. Preview and production use the CLI user token. Development requests a project OIDC token and uses the user token if no OIDC token is available. Pass `--sdk-key` to authenticate with an SDK key instead, read from stdin or a masked prompt so it never appears in argv. Pass `--json` for a JSON document.
- 0720042: Rename `vercel status-page` to `vercel health`. `vercel status-page` keeps working as an alias.

### Patch Changes

- 9e445b9: Start most commands faster. Commands outside `deploy`, `dev`, `env`, `build`, `list`, `link` and `project` now load from one of several smaller command groups instead of one bundle of every command, and `jose`, `zod`, `undici`, `@vercel/blob` and a few other dependencies are bundled instead of loaded file by file.
- acd9a67: Show whether a deployment's build saved its build cache in `vercel inspect`, and include `buildCacheSummary` in `vercel inspect --json` when the API returns it.
- 14d9fb4: Make `vercel curl` faster in a linked folder. It now fetches the linked project once instead of twice before it runs `curl`.
- d5c2ae9: `vercel dev --local-config` reads only the named file. It no longer compiles a `vercel.ts` beside it, whose config overrode the named file at startup and whose compile failures stopped every config reload, and it no longer offers to migrate the project's own config file. The project settings `vercel link` and `vercel deploy` take from config when they set up a new project also come from the `--local-config` file now, over a compiled `vercel.ts`.
- f350caf: `vercel dev --tunnel=<name>` names the tunnel's URL, `<name>` under the team's preview deployment suffix. The name is reserved with api-dev-tunnel while the tunnel is connected or serving, and for 24 hours after, and released on Ctrl-C. It refuses a name another developer's tunnel holds, or one pointing at anything but a tunnel, such as a branch preview, since taking it would move that URL to your dev server.
- a8113fa: `vercel dev --tunnel` keeps one URL per developer and project, `<project>-tunnel-<user>-<team>` under the team's preview deployment suffix (`vercel.app` by default). A route change still deploys a new proxy, but the alias moves to it, so the browser stays on the same page and keeps its logins.
- dbc5cae: `vercel env add` with `--value` no longer waits 500 ms on stdin, and uses the `--value` value when a value is also piped in. In non-interactive mode, it fetches the project's Environment Variables and custom environments once instead of twice.
- 950a437: Check the last 3 days of evaluations when archiving flags, matching the dashboard.
- 42369e5: `flags set`, `flags enable`, and `flags disable` help now point to `vercel flags targeting enable` instead of the deprecated `vercel flags use-targeting`.
- cdfdc2b: `vercel inspect <dpl_id>` now requests the deployment and its builds at the same time instead of one after the other.
  Piped input is now trimmed, so `echo <deployment> | vercel inspect` works.
- cd34e25: Speed up `vercel list` in a linked folder. The deployments request is now sent alongside the project lookup instead of after it. It's used only when the lookup confirms the local link; otherwise it's canceled and `list` behaves as before.
- 9b1b587: Allow explicitly selecting Node.js 26 for local builds without an environment variable.
- 5753ef4: Make `vercel project ls` faster. `vercel project` now loads from its own entry point instead of the bundle of all other commands, and `vercel project ls` no longer asks the API for each project's latest deployments, which it never shows.
- d123652: Accept a command argument array and `root` with Dockerfile and Containerfile schedule entrypoints. This adds configuration support; building and executing these schedules will follow separately.
- f85d9a8: [schedules] Remove the `completed` schedule state and explain the `schedule_single_at_passed` error when modifying a one-time schedule after its scheduled time
- Updated dependencies [b0e01f5]
- Updated dependencies [9b1b587]
- Updated dependencies [fec2df1]
- Updated dependencies [d123652]
- Updated dependencies [885a478]
  - @vercel/cli-config@0.3.3
  - @vercel/build-utils@15.0.0
  - @vercel/node@27.0.0
  - @vercel/go@25.0.0
  - @vercel/rust@23.0.0
  - @vercel/cli-auth@0.3.12
  - @vercel/static-build@24.0.0
  - @vercel/backends@22.0.0
  - @vercel/container@22.0.0
  - @vercel/elysia@22.0.0
  - @vercel/express@22.0.0
  - @vercel/fastify@22.0.0
  - @vercel/h3@22.0.0
  - @vercel/hono@22.0.0
  - @vercel/hydrogen@23.0.0
  - @vercel/koa@22.0.0
  - @vercel/nestjs@22.0.0
  - @vercel/next@26.0.0
  - @vercel/python@28.0.0
  - @vercel/redwood@24.0.0
  - @vercel/remix-builder@27.0.0
  - @vercel/ruby@24.0.0

## 65.0.0

### Major Changes

- 3a8c88a: BREAKING: `vercel traces inspect --json` now reports each span's `status.code` as its OpenTelemetry status name, the same values `vercel traces search --json` returns. Errors used to show as `1`, which means Ok in OpenTelemetry.

  - Error: `1` → `"Error"`
  - Ok: `0` → `"Ok"`
  - Unset: `0` → `"Unset"`

  To find errored spans, check `.status.code == "Error"` instead of `== 1`, for example `jq '.spans[] | select(.status.code == "Error")'`.

### Minor Changes

- 5b9a8cb: Add `teams`, `cliVersion`, and `linkedProject` to `vercel whoami --json`, add `vercel deploy --verify` to load the deployment URL once it's ready, and stop printing spinners when an agent runs the CLI.
- 6975f97: Use `--deployment <DEPLOYMENT>` everywhere a command points to one deployment. `--dpl` (`rolling-release`, `microfrontends pull`), `--id` (`build`, `env pull`, `deploy continue`, `deploy describe`), and `--deployment-id` (`traces search`) still work, are hidden from help, and print a deprecation warning. Passing both names, or an empty `--deployment`, is a usage error (exit 2). Help names deployment arguments `deployment`.
- 010a5ff: `vercel monitors` now calls the `/alerts/v3/monitors` API. Its JSON output uses `monitors`, `monitor` and `monitorTypes` instead of `rules`, `rule` and `ruleTypes`. Output that the CLI builds itself (`monitors remove --json` and the agent output of `monitors notifications`) uses `monitorId` instead of `ruleId`. The hidden `vercel alerts rules` alias still calls the `/alerts/v3/alert-rules` API and keeps the `rules`, `rule`, `ruleTypes` and `ruleId` keys.
- 787f498: Report proxy runtime mismatch before framework conflict.
- 5aa1b58: `schedules` in `vercel.json` can now be an object keyed by schedule name, like `"schedules": { "nightly": { "schedule": "0 0 * * *", "path": "/api/cron" } }`. `vercel build` writes `schedules` to Build Output `config.json` in the format it was given, and builders can return it from `getDevManifest`. The array of named schedules still works but is deprecated, and `vercel build` and `vercel dev` warn when it's used.
- 637c7b9: Add `vercel whoami --cached`, which prints your username from the last time the CLI looked up your account, without contacting Vercel, including when a scope is set with `--scope` or `vercel.json`. The CLI now saves the username in `auth.json` together with the user ID it belongs to, and only uses it while that ID is the logged-in user, so logging in with cli-go or another recent CLI version doesn't make it print the wrong account. When no username is saved for the current user, or the saved session has expired and can't be refreshed, `--cached` asks Vercel as before, and its `--json` output then includes `"cached": false`. The saved name can be out of date, so scripts that need to confirm the login still works should keep using `vercel whoami`.

  `vercel whoami` with piped output, which prints only the username, no longer looks up the current team, so it makes one request instead of two. It also no longer fails when the saved team was deleted or you lost access to it: it prints your username and exits `0`. Terminal and `--json` output still look up the team and report the error.

### Patch Changes

- 43af97f: Fix `vercel agent-runs list --next` repeating the first page for merged Workflow and OTEL lists. `--next` now takes the cursor printed by the previous page, or `pagination.next` with `--json`. The cursor keeps the first page's time range. A page number on a merged list is a usage error.
- 9abaa6d: Accept service bindings on daemons in `vercel.json`.
- 3a0d7e9: `vercel flags archive` now reports the flag's evaluations from the last 7 days before asking for confirmation, and warns when `--yes` archives a flag that is still evaluated. Help for `flags archive`, `remove`, `enable`, and `disable` gains notes on what each command changes.

  The evaluation check has a 5-second timeout. Recovery commands preserve project, team, and working-directory options. Requests with retries disabled no longer wait for `Retry-After`.

- 7b1cae3: Preserve the environment's fallthrough when `vercel flags set` selects a static value, matching `enable` and `disable`. `flags use-targeting` can then resume the saved default variant, split, or rollout.
- c3923b7: Write every default in help as `(default: VALUE)`, replacing `[VALUE]`, `(default VALUE)`, `(defaults to VALUE)`, and `Defaults to VALUE`. Only help text changes; options and their defaults behave the same.
- 6604f77: Add `vc dev --tunnel`, which runs the app as `vc dev` does and exposes it through a Vercel deployment that applies the project's routing
- 324d732: Fix `vc dev` in the native binary for Builders without a `startDevServer`: embed the `@vercel/fun` runtime launchers and make their cached copies executable.
- a4d7467: Update `@vercel/prepare-flags-definitions` to 0.6.1.
- d39dd61: Require `name` for `schedules` entries in `vercel.json` and Build Output `config.json`. Schedules without a `name` no longer get a derived default name, and `getScheduleName` and `defaultScheduleName` are removed from `@vercel/build-utils`.
- Updated dependencies [7fea9e0]
- Updated dependencies [148453b]
- Updated dependencies [9abaa6d]
- Updated dependencies [179d4ab]
- Updated dependencies [01fb583]
- Updated dependencies [d39dd61]
- Updated dependencies [5aa1b58]
- Updated dependencies [637c7b9]
  - @vercel/python-analysis@0.15.2
  - @vercel/container@21.0.0
  - @vercel/build-utils@14.23.0
  - @vercel/python@27.0.0
  - @vercel/cli-config@0.3.2
  - @vercel/backends@21.0.0
  - @vercel/elysia@21.0.0
  - @vercel/express@21.0.0
  - @vercel/fastify@21.0.0
  - @vercel/go@24.0.0
  - @vercel/h3@21.0.0
  - @vercel/hono@21.0.0
  - @vercel/hydrogen@22.0.0
  - @vercel/koa@21.0.0
  - @vercel/nestjs@21.0.0
  - @vercel/next@25.0.0
  - @vercel/node@26.0.0
  - @vercel/redwood@23.0.0
  - @vercel/remix-builder@26.0.0
  - @vercel/ruby@23.0.0
  - @vercel/rust@22.0.0
  - @vercel/static-build@23.0.0
  - @vercel/cli-auth@0.3.11

## 64.7.0

### Minor Changes

- be33b30: `--next <CURSOR>` is now the one way to get the next page of results:

  - Every list shows `--next <CURSOR>` in help. `activity`, `alias list`, `certs list`, `dns list`, `domains list`, `list`, `project list`, `project members`, `teams list`, `teams members`, `agent-runs list`, and `redirects list` used to show a timestamp or a page number. They still accept the same values and send the same request.
  - `-N` still works but no longer appears in help, and prints a deprecation warning. `--cursor` and `--page` print one too. The warnings are skipped with `--json`.
  - Every list prints its next page the same way, on stderr:

    ```
      Next page:
        vercel dns list --next <CURSOR>
    ```

  - `--json` adds `pagination.next` to `vcr ls`, `vcr image ls`, `vcr tag ls`, `vcr permissions ls`, `schedules list`, `schedules executions list`, `connect list`, and `comments list`. Their existing `nextCursor` and `cursor` fields are unchanged.
  - An invalid `--next` value exits `2` on `activity`, `alias list`, `certs list`, `dns list`, `domains list`, `list`, and `project list`, like other usage errors. `agent-runs list` and `redirects list`, which sent it to the API, now reject it the same way.
  - `project access-groups --next` sends the cursor from the previous page instead of `NaN`, and the command prints its next page, keeping `--scope` and `--cwd`.
  - Suggested commands never print the token: the next-page commands for `list` and `activity` no longer include `--token`, and commands built from the command line, like next-page and `--yes` commands, also drop a token passed in a group of short flags, like `-dt <token>`.
  - The next-page commands for `agent-runs list` and `redirects list` keep every filter, including `--environment`, `--since`, `--until`, `--search`, `--staging`, and `--version`.

### Patch Changes

- Updated dependencies [bdb4ecb]
  - @vercel/python-analysis@0.15.1
  - @vercel/python@26.0.1
  - @vercel/static-build@22.0.0

## 64.6.0

### Minor Changes

- a57da7d: Name commands that take something away `delete`, `remove`, or `revoke`, by what they take away, as the CLI design guidelines list them. The old names still work and print a deprecation warning. `rm` works on every `remove` and `delete` command, and `del` on every `delete` command.

  `tokens revoke`, `blob delete`, and `project delete` now ask before acting in a terminal, and accept `--yes`. `project delete` shows the team and asks you to type the project name; declining in a terminal now exits `130` instead of `0`. Without a terminal, `tokens revoke`, `blob delete`, and `project delete` keep working as before but warn that a future major version will require `--yes`. `project delete --yes` without a terminal also needs `--scope`, or a `VERCEL_ORG_ID` that matches the team, unless you belong to only one team. For agents and `--non-interactive` runs, `project delete` without `--yes` now fails with `confirmation_required` instead of waiting at a prompt. A failed `project delete` now reports the error and exits `1` instead of printing success.

- 84b0560: Choose an environment with `-e, --environment` everywhere. Old forms keep working and print a deprecation warning:

  - `deploy`, `build`, and `redeploy` take `--environment`; `--target` is a deprecated alias. `build` and `redeploy` also take `-e`.
  - `env add`, `env list`, `env remove`, and `env update` take `--environment` and `--git-branch`; the bare environment and Git branch arguments are deprecated. `env add` accepts a repeated `--environment`.
  - `traces config set` and `traces config rm` take `--environment`; the bare environment argument is deprecated.
  - `metrics` takes `--environment`; `metrics --prod`, `pull --prod`, and `list --prod` are deprecated aliases of `--environment production`. `deploy --prod` and `build --prod` are unchanged.
  - `pull`, `env pull`, `list`, `logs`, `agent-runs`, and `traces` accept `-e` for `--environment`.
  - `vercel environments` replaces `vercel target`; `target` and `targets` are deprecated aliases. Running `vercel environments` with no subcommand lists environments.
  - `deploy -e` and `-b` are deprecated short forms of `--env` and `--build-env`, because `-e` means `--environment` in every other command.
  - Help shows `<ENVIRONMENT>` for every environment option, and suggested commands use `--environment`.

- 8472a74: `vercel logs <deployment>` runs again as a deprecated alias of `vercel logs --deployment <deployment>`, with a deprecation warning that names the replacement.
- e8d5551: Resume many paused projects at once, and find them with `vercel project list --paused`.

  - `vercel project resume --all` resumes every paused project in the team, and `vercel project resume <project> <project> ...` resumes the projects you name. Before resuming more than one project (or anything with `--all`), they show what they'll resume and ask once. Without a terminal they need `--yes`, and `--all --yes` also needs the team named with `--scope` or `VERCEL_ORG_ID`. Otherwise they return `confirmation_required` or `missing_scope` (exit 2) with the command to run.
  - Projects that aren't paused are skipped. A failure doesn't stop the rest: the command reports each failed project, prints a retry command, and exits 1. `--json` prints `{ "results", "summary" }`.
  - `vercel project list --paused` shows only paused projects, and the table has a new `Status` column. `--json` output now includes `paused` for every project.

- aa9d33a: Rename `vercel alerts rules` (including `notifications`) to `vercel monitors`. `vercel alerts rules` continues to work as a hidden alias and prints a deprecation warning.
- f162fe6: Add `vercel setup plugin` and `vercel setup gateway` to run one setup step. `vercel setup gateway` also accepts the AI Gateway options `--all`, `--key`, `--reconfigure`, and `--no-session-migration`. `vercel setup --plugin` and `vercel setup --gateway` keep working but are deprecated and print a warning pointing to the new subcommands. `vercel setup` now exits with code 2 instead of 1 for unexpected arguments and unsupported `--agent` values, matching other usage errors.
- bb6699a: Add `vercel setup skills`, which writes the `vercel-cli` agent skill bundled with this CLI version to `~/.agents/skills/vercel-cli`, or to `--output <PATH>`. Run it again after upgrading to update the skill: an older `vercel-cli` skill is replaced, and a directory holding anything else is never touched. Use `--dry-run` to preview and `--json` for a machine-readable result.
- 339264d: Add `vercel status-page` to show the current Vercel platform status, active incidents, scheduled maintenance, and incidents resolved in the last 7 days from the public status page. Supports `--json`.

### Patch Changes

- 636a99a: `vercel alerts inspect <groupId>` now uses the current team scope in an unlinked directory instead of failing with `not_linked`. In a non-interactive run at a monorepo root, it uses the repository link's team. A 404 now includes a scope hint, and when the saved team can no longer be loaded, unlinked `alerts inspect` and `alerts rules` commands report a structured error.
- 76c6c54: A daemon `root` can now point above the project root directory, such as `../..` in a monorepo, when the files are in the build. Paths outside the repository are still rejected.
- 6730ad7: `vercel deploy --project <name>` can now create the project when it doesn't exist and deploy to it in the same command. In a terminal it's created after the usual setup questions. With `--yes`, in CI, or from an agent, add the new `--create-if-missing` flag; without it the command still fails with "Project was not found", now with a `Did you mean <project>?` suggestion when one project is a single edit away, and the exact command that creates it. The team comes from `--scope`, `VERCEL_ORG_ID`, `vercel.json`, or the only team, or is asked for in a terminal. Like an existing `--project`, nothing is written to `.vercel`, and the new project is not connected to the Git repository. A missing project ID still fails, a missing name that would be created while `VERCEL_PROJECT_ID` is set is a usage error (exit 2), and `--dry` creates nothing.
- 6211568: Add the proxy deployment `vc dev --tunnel` will expose the dev server through, built with the project's routing
- 2c6ac03: Query `vercel flags evaluations` through the Observability API so app tokens can read flag evaluation metrics
- a19979c: Use Vercel Flags project activation metadata to detect when to embed flag definitions, including builds without installed SDK packages. Preserve explicit embedding overrides and existing SDK detection for projects without activation metadata.
- 217ec13: Detect Homebrew cask installs: `vc version` reports `Managed by: Homebrew`, update prompts and `vc upgrade --dry-run` suggest `brew upgrade vercel`, and `vc upgrade` runs `brew upgrade vercel` instead of reporting an unsupported installation.
- f183a7b: Add a binary-only `--internal-eject <dir>` argument that copies the native CLI's embedded files to disk so a system Node can run them.
- e8d5551: `vercel project resume` restores production traffic without a confirmation prompt, in a terminal or not. Agents and scripts can now resume a paused project directly instead of receiving `confirmation_required`; non-interactive runs print `{ "id", "name", "paused": false }` as JSON. `vercel project pause` still requires interactive confirmation.
- 26c39a0: Removed the installer tip from `vercel version` output for package-manager installs.
- Updated dependencies [b11e94a]
- Updated dependencies [a19979c]
- Updated dependencies [a2e9f5d]
- Updated dependencies [c12c8e1]
  - @vercel/container@20.0.0
  - @vercel/build-utils@14.22.0
  - @vercel/node@25.0.0
  - @vercel/python@26.0.0
  - @vercel/backends@20.0.0
  - @vercel/elysia@20.0.0
  - @vercel/express@20.0.0
  - @vercel/fastify@20.0.0
  - @vercel/go@23.0.0
  - @vercel/h3@20.0.0
  - @vercel/hono@20.0.0
  - @vercel/hydrogen@21.0.0
  - @vercel/koa@20.0.0
  - @vercel/nestjs@20.0.0
  - @vercel/next@24.0.0
  - @vercel/redwood@22.0.0
  - @vercel/remix-builder@25.0.0
  - @vercel/ruby@22.0.0
  - @vercel/rust@21.0.0
  - @vercel/static-build@22.0.0

## 64.5.0

### Minor Changes

- b4904ae: Add `vercel feedback` to send feedback to the Vercel team.

## 64.4.2

### Patch Changes

- bb42e81: Display the edge middleware deprecation warning in yellow with a bold WARNING! prefix during builds and at `vercel dev` startup. Add an optional builder hook for detecting startup warnings without starting a development server.
- Updated dependencies [bb42e81]
  - @vercel/node@24.0.3
  - @vercel/build-utils@14.21.3
  - @vercel/elysia@19.0.3
  - @vercel/express@19.0.3
  - @vercel/fastify@19.0.3
  - @vercel/h3@19.0.3
  - @vercel/hono@19.0.3
  - @vercel/koa@19.0.3
  - @vercel/nestjs@19.0.3
  - @vercel/backends@19.0.3
  - @vercel/container@19.1.3
  - @vercel/go@22.0.3
  - @vercel/hydrogen@20.0.3
  - @vercel/next@23.0.3
  - @vercel/python@25.1.3
  - @vercel/redwood@21.0.3
  - @vercel/remix-builder@24.0.3
  - @vercel/ruby@21.0.3
  - @vercel/rust@20.0.3
  - @vercel/static-build@21.0.3

## 64.4.1

### Patch Changes

- f6eeb24: Publish `@vercel/vc-native-linux-x64-musl` and `@vercel/vc-native-linux-arm64-musl` so Alpine and other musl distros run the native binary instead of falling back to the JavaScript CLI.

## 64.4.0

### Minor Changes

- b6d7c15: Use `update` for commands that change an existing resource: `routes update`, `firewall rules update`, `comments update`, `rolling-release update`, `vcr update`, `ai-gateway rules update`, and `ai-gateway virtual-models update`. The old names (`edit`, `configure`, `config`) still work and print a deprecation warning. The hidden aliases `alerts rules patch`, `alerts rules notifications patch`, `budgets update`, and `project set` now print a deprecation warning too. `rolling-release update` supports `--json`. `rolling-release` commands now exit with code 2 for an unknown flag or a flag missing its value, and `rolling-release update` does too for invalid or missing settings.

### Patch Changes

- c2945e5: `vercel logs runtime --help` now says that quotes work only in field values and shows how to search several message words without them, such as `json AND (parse OR (unexpected AND token))`. The API rejects quoted bare text like `"unexpected token"`, which the previous wording did not make clear.
- 7543135: Support native AWS Lambda service outputs in `vercel deploy describe`, preserving service context, function aliases, and prerender configuration in continuation artifacts.

## 64.3.1

### Patch Changes

- a4d7e46: Add `vercel ci enable` to turn on Vercel CI for the current repository, with a Git remote picker and `--remote <NAME>` for non-interactive selection.
- 3b98919: Restrict the CLI extension API proxy to Vercel API paths and reject requests from browsers.
- Updated dependencies [b365ba2]
  - @vercel/python@25.1.2

## 64.3.0

### Minor Changes

- 1b09a42: Add `vercel daemons` to list and inspect daemons and their instances, override instance counts, and restart an instance.

### Patch Changes

- 2b07ba5: Moved the CLI `vc build` fixture tests out of `test-unit` and into a new CI-only `test-build-integration` lane. They still run in CI on the same runners and Node versions; run them locally with `pnpm test-build-integration`.
- Updated dependencies [cd68435]
  - @vercel/build-utils@14.21.2
  - @vercel/backends@19.0.2
  - @vercel/container@19.1.2
  - @vercel/elysia@19.0.2
  - @vercel/express@19.0.2
  - @vercel/fastify@19.0.2
  - @vercel/go@22.0.2
  - @vercel/h3@19.0.2
  - @vercel/hono@19.0.2
  - @vercel/hydrogen@20.0.2
  - @vercel/koa@19.0.2
  - @vercel/nestjs@19.0.2
  - @vercel/next@23.0.2
  - @vercel/node@24.0.2
  - @vercel/python@25.1.1
  - @vercel/redwood@21.0.2
  - @vercel/remix-builder@24.0.2
  - @vercel/ruby@21.0.2
  - @vercel/rust@20.0.2
  - @vercel/static-build@21.0.2

## 64.2.0

### Minor Changes

- 46c4442: `vercel ai-gateway api-keys list` now reads from the AI Gateway key directory, an indexed read model that answers team-scoped listings without scanning the key store, and falls back to `/v1/api-keys` when the directory is unavailable. It gains `-q, --query <TEXT>` (name or key-suffix substring; `--search` is accepted as an alias), `--creator <USER>` (email, username, user id, or `me`), `--state <STATE>` (`active`, `expired`, `deleted`, `any`), and `--sort <FIELD>` (`createdAt`, `lastActiveAt`, `name`, `expiresAt`, optionally `:asc`/`:desc`). Without those flags the listing keeps its previous order, except that expired keys are no longer listed by default (use `--state expired`); JSON output keeps the same shape, though keys served from the directory carry no `metadata`, so the Token Pass column reads as unknown for them. Set `VERCEL_AI_GATEWAY_DIRECTORY=0` to force the previous reader. `vercel ai-gateway budgets list` resolves API key names and member handles through the same directory in one batched call.
- 1228b87: `--json` is now the one way to ask for JSON output:

  - `--format json` and `-F json` still work but no longer appear in help or examples.
  - `--json` now works on `blob list`, `certs list`, `redirects list`, `redirects list-versions`, `routes list`, `routes list-versions`, `routes inspect`, `rolling-release inspect`, `version list`, `telemetry status`, `ai-gateway api-keys list`, `inspect`, and `remove`, `alerts rules schema`, and `vcr permissions`.
  - `traces search -j` still works but no longer appears in help.
  - `firewall rules add` and `firewall rules edit` take the rule payload with `--data`. `--json <payload>` still works there but prints a deprecation warning.

### Patch Changes

- 1b9004e: When an AI agent runs `vercel ai-gateway api-keys create`, suggest authenticating with OIDC instead of a long-lived API key.
- e3d6e88: Remove client-side fallbacks in `vercel ai-gateway virtual-models ls` and `budgets ls` for API versions that did not page. Archived virtual models and inherited budget rows are now filtered by the API, and budget "applied to" counts come from the API.
- 55335ec: `vercel project web-analytics enable` runs without a confirmation, `--yes`, or `--scope`, in a terminal or not. Disabling still asks for confirmation and now accepts `--yes`, so an approved disable can run without a terminal; without it, non-interactive runs return `confirmation_required` with the exact command to run, and a paid team project also needs `--scope` or `VERCEL_ORG_ID`. The command now acts on the project's own team, so a folder linked to a team other than the current one works, and a `--scope` or `VERCEL_ORG_ID` naming a different account is refused. The output names the project's team, with a warning before enabling when it isn't the current team.
- 55335ec: `vercel project observability enable` runs without a confirmation, `--yes`, or `--scope`, in a terminal or not, and acts on the project's own team. Plan availability is left to the API. Disabling still asks for confirmation and now accepts `--yes`, so an approved disable can run without a terminal; a team project also needs `--scope` or `VERCEL_ORG_ID`. The output names the project's team, with a warning before enabling when it isn't the current team. When the plan doesn't include Observability Plus, non-interactive runs return a `plan_limit` error.
- 68f3e0a: Limit Token Pass setup to fx, OpenCode, and Pi in the agent picker, automatic detection, `--all`, and explicit agent selection.

  Omit model selection and catalog guidance from Token Pass setup.

  Label the key as a Token Pass API Key when choosing its team during Token Pass setup.

## 64.1.0

### Minor Changes

- b9a830c: Add `vercel connect discover [query]` to search the services you can create a connector for, with `--category`, `--connection-method`, `--target`, `--supports-triggers`, `--limit`, and `--next`. Add `vercel connect categories` to list the category slugs.
- 52b9649: Match the CLI Design Guidelines for recent renames and exit codes:

  - `vercel alerts rules` uses `add` and `remove` again. `create` still works but prints a deprecation warning. `rm` and `delete` still work.
  - `vercel inspect --wait` now exits with code `1` instead of `124` when `--timeout` is reached while the deployment is still building.
  - `tokens add`, `teams add`, `kms add`, `vcr add`, `global-config add`, `project add`, and `flags sdk-keys add` still work but now print a deprecation warning that points to `create`.

- 3556f75: Add `--yes` to `integration accept-terms` to accept terms without a confirmation prompt. Only supported for the `neon` integration; other integrations still require interactive confirmation.

### Patch Changes

- 017979a: Add `--limit` and `--next` to `vercel ai-gateway budgets ls` so it returns one page of custom budgets (default 20, max 100) with a next-page hint. The budget defaults summary now reads its "applied to" counts from the API and only shows on the first page. `--defaults` rejects `--limit` and `--next`.

  JSON output change: `budgets ls --format json` now returns only custom budgets for the current page, with `pagination: { next }` and `defaultCoveredCounts`. Inherited (`source: "default"`) rows are no longer listed; use `defaultCoveredCounts` for how many scopes inherit each default.

- 47318c7: Paginate `vercel ai-gateway rules ls`: add `--limit` and `--next`, include `pagination.next` in JSON output, and print a next-page hint.
- eea8998: `vercel ai-gateway virtual-models ls` and `models ls --virtual` now fail with an error when the API repeats a pagination cursor, instead of showing a partial list.
- ace4323: Add `--limit` and `--next` pagination to `vercel ai-gateway virtual-models ls`, with the next cursor in JSON output as `pagination.next`. Once the API pages virtual models, `virtual-models ls --format json` returns one page (20 by default) instead of every virtual model; follow `pagination.next` for the rest.
- b32384d: Add `--default-variant <VARIANT>` and repeatable `--environment-variant <ENVIRONMENT=VARIANT>` to `vercel flags create` to choose the variant each environment serves at creation. Defaults are unchanged: boolean flags start Off in production and preview and On in development. `vercel flags create my-feature --default-variant false` creates a boolean flag that is Off everywhere.
- f264de8: Add `VERCEL_CLI_MANAGED_BUILDERS=1` so a JS install ejected from the native binary can load pinned Builders through vlt without enabling the rest of the native-binary behavior.
- dad675d: Warn when `vercel redeploy` targets a prebuilt deployment, since the redeploy reuses the prebuilt output and does not pick up the latest environment variables or project settings.
- 10e8acc: Show token pass metadata when listing and inspecting AI Gateway API keys.
- d7ffcb5: Add --token-pass flag to AI Gateway coding agent setup.
- 58e4f6e: Add `vercel token-pass` and `vercel tokenpass` shortcuts for setting up coding agents with Vercel Token Pass.
- 5f71e9e: Add `--token-pass` to AI Gateway API key creation to scope a key to the team's Token Pass credits and models.
- Updated dependencies [3d616ad]
- Updated dependencies [9716b20]
- Updated dependencies [1336097]
  - @vercel/python-analysis@0.15.0
  - @vercel/python@25.1.0
  - @vercel/build-utils@14.21.1
  - @vercel/backends@19.0.1
  - @vercel/container@19.1.1
  - @vercel/elysia@19.0.1
  - @vercel/express@19.0.1
  - @vercel/fastify@19.0.1
  - @vercel/go@22.0.1
  - @vercel/h3@19.0.1
  - @vercel/hono@19.0.1
  - @vercel/hydrogen@20.0.1
  - @vercel/koa@19.0.1
  - @vercel/nestjs@19.0.1
  - @vercel/next@23.0.1
  - @vercel/node@24.0.1
  - @vercel/redwood@21.0.1
  - @vercel/remix-builder@24.0.1
  - @vercel/ruby@21.0.1
  - @vercel/rust@20.0.1
  - @vercel/static-build@21.0.1

## 64.0.2

### Patch Changes

- b16fb13: Agents running without a terminal no longer use the team saved by `vercel switch` or login, or the account's default team. The team comes from `--scope` (or `scope` in `vercel.json`), `VERCEL_ORG_ID`, the directory's link, or the only team the credential can see; otherwise the CLI stops with `missing_scope` and asks the agent to check with the user. These runs can't run `vercel switch`, and their config writes keep the saved team. Humans, including agents attached to a terminal, are unchanged.
- 288baf4: Fail without prompting when a non-interactive deployment targets the home directory. Preserve the interactive confirmation requirement, including when `--yes` is supplied, and return an actionable error instead of waiting for input.
  - @vercel/node@24.0.0

## 64.0.1

### Patch Changes

- d0eee7a: `vc dev` keeps refreshing `VERCEL_OIDC_TOKEN` after the dev server starts, and restarts the Development Command with the new token
- d0eee7a: `vc dev`'s server can run the app without its router, on a pinned port
- 3394701: Promote the WebSocket upgrade API to `upgradeWebSocket()` and remove its experimental label.
- Updated dependencies [f4f3ff7]
  - @vercel/container@19.1.0
  - @vercel/node@24.0.0

## 64.0.0

### Major Changes

- 6b3d4e2: BREAKING: `vercel logs` now returns individual runtime log entries by default, and `vercel logs requests` returns CDN request records. Both come from the observability events API.

  - `-q, --query` now takes a KQL-inspired expression for the selected source, for example `vercel logs --query 'level:error AND timeout'` or `vercel logs requests --query 'httpStatus >= 500'`. The previous search syntax is no longer supported. `--environment` and `--deployment` are added to the query with `AND`.
  - The default window is the last 30 minutes. `--since` and `--until` accept ISO 8601, relative durations, or `now`, and are resolved once from when the command starts. Without `--since`, the window is the 30 minutes before `--until` (or before now). An empty or reversed range fails before any query is made.
  - `--limit` accepts up to 10,000 records; a larger value is clamped with a warning. The CLI fetches up to 1,000 records per page and prints each page as it arrives, newest first.
  - `--next <cursor>` continues a previous query with the same target, filter, and time window. The cursor carries the team, so it works from any directory. Human output prints a `Next page:` command when more records match.
  - `--json` emits typed JSON Lines: `{"type":"log"|"request","data":<event>}` per record with the API event unchanged, `warning` lines, and a final `summary` line with `recordsReturned`, `timeRange`, `pagination: { hasMore, next }`, and `excludedIntervals`. Read record fields under `.data` (for example `jq 'select(.type == "log") | .data.requestId'`). An empty result prints only a summary.
  - `--format json` selects the same output as `--json`, like other commands. The `-j` shorthand is removed; using it prints the replacement.
  - With `--json`, stderr stays empty on success; a failure writes one JSON error document there, and a failure after partial output includes a token that retries the failed page. `--non-interactive` (including a detected agent) implies `--json`.
  - A closed stdout pipe (for example `| head`) now exits `0` quietly.
  - The grouped Request Journey output is removed. Use filtered runtime entries, or `vercel traces inspect <requestId>` for request traces.
  - Select a deployment with `--deployment`. The positional deployment argument and the `-d` shorthand are removed, and `-d` is now always `--debug`.
  - `--search`, `--level`, `--source`, `--status-code`, `--request-id`, `--branch`, `--expand`, `--no-follow`, and `--no-branch` are removed. Using one prints its replacement. Runtime `source` values follow the API, for example `--query 'source:function'`; `vercel logs runtime --help` lists common values.
  - `--follow` is deprecated, prints a warning, and runs the bounded query instead of streaming.
  - Only team-owned projects are supported.

- d07f605: BREAKING: `vercel traces search --json` now emits typed JSON Lines, like `vercel logs`, and `--next` continues a search.

  - Each span is one `{"type":"span","data":<event>}` line with the API event unchanged. Read span fields under `.data`, for example `jq 'select(.type == "span") | .data.span.name'`.
  - The output ends with one `summary` line with `recordsReturned`, `timeRange`, `pagination: { hasMore, next }`, and `excludedIntervals`. An empty result prints only the summary.
  - `--next <cursor>` continues from the summary's `pagination.next`. The cursor keeps the team, project, filters, and time window of the first search, so filter options, `--project`, `--since`, and `--until` can't be combined with it. `--limit` can change.
  - When more spans match, human output prints a `Next page:` command on stderr instead of "More spans matched. Narrow the query or increase --limit."
  - `--limit` is the total number of spans: the CLI fetches more pages when the API returns fewer than requested.
  - If a later page fails, spans already printed stay in the output, and the error says how many were printed and how to retry the failed page. With `--json` or `--non-interactive`, stdout keeps only span lines and the error is one JSON document on stderr.

### Patch Changes

- 24a7e04: Accept `instances` for daemons in `vercel.json`. `replicas` is deprecated and ignored when `instances` is set. Daemon build output now writes `instances`.
- 7e396f7: Support `terminationGracePeriodSeconds` in `vercel.json#daemons`.
- 66b291c: Refresh expired login tokens before creating deployments so linked projects deploy successfully without needing to rerun the command.
- da51924: Add `detectDaemons`, which reads the daemons (name and entrypoint) in `vercel.json` or `vercel.toml`.
- 8845006: Accept Dockerfile and Containerfile names anywhere in the basename of explicit service and daemon entrypoints, such as `worker_Dockerfile`.
- a78de96: `vercel metrics` now sends metrics, aggregations, and `--order-by` values to the query API as given and surfaces its validation errors, instead of rejecting them locally based on metric discovery. Metrics omitted from discovery default to `count` for `vercel.*.count` IDs and `sum` otherwise.
- 69c1554: Use an OS-assigned port and the advertised readiness URL in the dev project-setup integration test to avoid fixed-port collisions in CI.
- da51924: List `vercel.json#daemons` alongside configured services when linking or deploying.
- Updated dependencies [24a7e04]
- Updated dependencies [7e396f7]
- Updated dependencies [f7da501]
- Updated dependencies [8845006]
  - @vercel/build-utils@14.21.0
  - @vercel/container@19.0.0
  - @vercel/detect-agent@1.2.7
  - @vercel/backends@19.0.0
  - @vercel/elysia@19.0.0
  - @vercel/express@19.0.0
  - @vercel/fastify@19.0.0
  - @vercel/go@22.0.0
  - @vercel/h3@19.0.0
  - @vercel/hono@19.0.0
  - @vercel/hydrogen@20.0.0
  - @vercel/koa@19.0.0
  - @vercel/nestjs@19.0.0
  - @vercel/next@23.0.0
  - @vercel/node@24.0.0
  - @vercel/python@25.0.0
  - @vercel/redwood@21.0.0
  - @vercel/remix-builder@24.0.0
  - @vercel/ruby@21.0.0
  - @vercel/rust@20.0.0
  - @vercel/static-build@21.0.0

## 63.1.2

### Patch Changes

- 8047a91: Preserve shared function aliases in `vercel deploy describe` continuations to avoid duplicate provisioning requests and BYOC deployment failures.

## 63.1.1

### Patch Changes

- 0d62534: Accept suffixed Dockerfile and Containerfile names in explicit service and daemon entrypoints.
- 7748f79: Add `--until` and `--for` to `vercel schedules enable` to enable a schedule only until a given time.
- 1ad539e: `vercel setup` now installs the Vercel plugin for OpenCode 2 with `opencode plugin add github:vercel/vercel-plugin`. Select it alone with `--agent opencode`.
- e288375: Publish the vercel package under canary, run the existing native acceptance suite through that exact package's launcher, and promote it to latest only after acceptance succeeds. Keep other package publishing and the existing test scenarios unchanged.
- Updated dependencies [0d62534]
- Updated dependencies [e35da01]
- Updated dependencies [42cc083]
  - @vercel/container@18.0.1
  - @vercel/detect-agent@1.2.6
  - @vercel/build-utils@14.20.1
  - @vercel/static-build@20.0.1
  - @vercel/backends@18.0.1
  - @vercel/elysia@18.0.1
  - @vercel/express@18.0.1
  - @vercel/fastify@18.0.1
  - @vercel/go@21.0.1
  - @vercel/h3@18.0.1
  - @vercel/hono@18.0.1
  - @vercel/hydrogen@19.0.1
  - @vercel/koa@18.0.1
  - @vercel/nestjs@18.0.1
  - @vercel/next@22.0.1
  - @vercel/node@23.0.1
  - @vercel/python@24.0.1
  - @vercel/redwood@20.0.1
  - @vercel/remix-builder@23.0.1
  - @vercel/ruby@20.0.1
  - @vercel/rust@19.0.1

## 63.1.0

### Minor Changes

- 2a4156d: `vercel domains buy` and `vercel domains renew` now work without a terminal, so agents and scripts can buy and renew domains. Without `--amount`, they charge nothing and return the price, the team that pays, the renewal terms, and the exact command to run once a person approves the price. Without a terminal, the team must be named with `--scope` or `VERCEL_ORG_ID`. A failed or unconfirmed charge returns a JSON error, and the charge request is never retried, so it can't go through twice. `domains buy` takes registrant details as options (`--first-name`, `--last-name`, `--email`, `--phone`, `--address`, `--city`, `--state`, `--zip`, `--country`, `--company`), and `--use-billing-details` fills the rest from the team's billing info. Without a terminal, `domains buy` also needs `--auto-renew` or `--no-auto-renew`: auto-renew has no default there, since it starts a recurring charge. `--json` prints the result as JSON.

## 63.0.2

### Patch Changes

- e324375: Speed up `vercel deploy describe` on large build outputs: check each mapped source file once instead of once per function that maps it, and run the build output checks concurrently.

## 63.0.1

### Patch Changes

- 3733132: Fix package-manager upgrades in the native CLI runtime. Read subprocess stdout through the callback API instead of relying on promisify metadata removed by the native packager. Pass mutable copies of the trusted startup environment to detection, metadata queries, and installation so the native subprocess wrapper can add its runtime variables without modifying the frozen snapshot.

## 63.0.0

### Major Changes

- 17637ac: Always detect and upgrade the `vercel` package for package-manager installations, regardless of whether the CLI runs in Node.js or its native runtime. Preserve the originating `vercel` launcher across the native handoff so npm, pnpm, Yarn, and Bun can identify the installation correctly.

  Package-manager upgrades no longer target the legacy `@vercel/vc-native` wrapper. Users who installed that package directly must remove it and install `vercel` with the same package manager. Vercel installer-managed updates are unchanged.

### Minor Changes

- f91d6d3: Require interactive confirmation before activating Password Protection because it can incur charges. Automation must hand first-time activation to a person using an interactive terminal or the Vercel dashboard. Updating an existing password, disabling protection, and other add-on flows retain their existing behavior.
- e041037: Add an optional `service` to function-target `schedules`, naming the service that owns `function`. `function` is then the path within that service. `vercel dev` does not run service-hosted schedule targets yet.

### Patch Changes

- 7431c35: Add stable diagnostics for uncoded build failures and report `vercel build` error codes in telemetry. Preserve existing upstream error codes and non-interactive output fields.
- ef7fdaf: Track the host libc (`glibc` or `musl`) on Linux in CLI telemetry, detected once and cached in `telemetry-device.json`.
- 76b6025: Retry transient upload and deployment status failures, improve network diagnostics, and clarify errors when a deployment outcome cannot be confirmed.
- 0fce17f: A firewall rule refused because the project is not a Priority project now says that rule requires a Priority project, names the project's team, and points at `vercel project priority enable --scope <team>` (or `vercel buy pro --scope <team>` on Hobby). That covers adding a rule (including interactive and `--ai`), editing, enabling, and listing. With `--json`, the failure is a structured error document. Metrics and firewall charts show that same command without the extra sentence around it. Disabling a rule in that state points at `vercel firewall rules remove` instead, because the API still validates the rule's conditions. That suggestion keeps `--team-level` and an explicit `--project`, and it does not pass `--yes`, so removal still asks for confirmation. Linked to https://github.com/vercel/api/pull/96886.
- bfde787: Update CLI command behavior.
- 552f87b: Mark the Linux native packages as glibc-only with `libc`, and look for a musl native package on musl hosts such as Alpine, which fall back to the JavaScript CLI until musl packages are published.
- 331b358: Add `vercel project priority enable` so a person can upgrade a project to Priority in a terminal. Confirmation names the project's team. Failures with `--json` are a structured error document. Hobby is sent to `buy pro` first while copy still names Priority. Firewall 402s follow the API product: Plus on Hobby is `buy pro`, Priority is interactive enable. Agents cannot confirm the Priority charge. A metrics 402 suggests the purchase for the team the query used, and uses that team's plan when it is already cached. Recovery that enables Observability Plus for a project leaves off `--non-interactive`, because that command needs a person to confirm.
- Updated dependencies [e041037]
  - @vercel/build-utils@14.20.0
  - @vercel/backends@18.0.0
  - @vercel/container@18.0.0
  - @vercel/elysia@18.0.0
  - @vercel/express@18.0.0
  - @vercel/fastify@18.0.0
  - @vercel/go@21.0.0
  - @vercel/h3@18.0.0
  - @vercel/hono@18.0.0
  - @vercel/hydrogen@19.0.0
  - @vercel/koa@18.0.0
  - @vercel/nestjs@18.0.0
  - @vercel/next@22.0.0
  - @vercel/node@23.0.0
  - @vercel/python@24.0.0
  - @vercel/redwood@20.0.0
  - @vercel/remix-builder@23.0.0
  - @vercel/ruby@20.0.0
  - @vercel/rust@19.0.0
  - @vercel/static-build@20.0.0

## 62.7.0

### Minor Changes

- 978350d: Add `--local` (`-L`) to Schedules management commands to connect to the running `vercel dev` broker for the current project directory without cloud login or linking. Discover the actual local endpoint, verify its session identity, and reject stale or ambiguous sessions without falling back to the cloud. Local execution history remains unsupported.

## 62.6.2

### Patch Changes

- 70ca9c7: Retry the CLI release with an extended macOS notarization wait.

## 62.6.1

### Patch Changes

- c06a380: Send an error code for every failed agent run. Errors are now recorded when commands print and return them instead of throwing, when agent JSON error payloads are written to stdout, when `vercel deploy` builds fail or are canceled, when the CLI crashes, and when a run exits early through `process.exit()`, which previously dropped the run's telemetry entirely.
- 22591c7: `vercel build` now includes `schedules` from a builder's own Build Output `config.json`, such as a framework that maps its scheduled tasks to Vercel Schedules, alongside `vercel.json` schedules. A schedule name defined in more than one place fails the build.
- c05a65f: Fix duplicate and missing log output when `vercel logs` fetches multiple pages.
- a77a026: Omit payment intent client secrets from `vercel integration installations --json` output.
- b701ed3: Remove the stale DNS recommendation from `domains inspect` and point users to `domains verify` for DNS guidance.

## 62.6.0

### Minor Changes

- 4a7a676: Add an internal `vercel deploy describe` subcommand to prepare deployment functions and a continuation for provisioning in an AWS account.

  Validate build artifact sources before local packaging and preserve distinct runtime layer identities.

  Wait for pending deployment integrations, show API errors, copy only top-level dependency manifests, and block Windows until vendored paths are normalized.

- e58b37a: Breaking (beta): the nested `expression`/`target` `schedules` format is no longer supported in `vercel.json` or Build Output. `schedules` entries use `schedule` plus exactly one of `path`, `function`, `topic`, or `entrypoint`, with optional `name`, `timezone`, and `jitter`. When `name` is omitted, it defaults to a hash of the target and cron expression, matching the name the API derives. `vercel build` leaves unnamed schedules unnamed in `config.json`, except entrypoint schedules, which keep the derived name their function dispatches on.

  `Schedule` now has the flat shape. Removed exports: `parseScheduleDefinition`, `formatBuildOutputSchedule`, `FlatBuildOutputSchedule`, `ScheduleExpression`, and `ScheduleTarget` from `@vercel/build-utils`; `FlatScheduleDefinition`, `LegacyScheduleDefinition`, and `ScheduleDefinition` from `@vercel/config`; and `VercelConfigFlatSchedule` from `@vercel/client`.

### Patch Changes

- af0edb3: `vercel inspect --wait` now exits with code 124 when `--timeout` is reached while the deployment is still building, instead of exiting 0 like a successful deploy. In non-interactive mode, `vercel deploy` build failures now use the structured agent payload (`status`, `reason: "build_failed"`, `next`), matching other deploy errors.
- Updated dependencies [e58b37a]
  - @vercel/build-utils@14.19.0
  - @vercel/backends@17.0.0
  - @vercel/container@17.0.0
  - @vercel/elysia@17.0.0
  - @vercel/express@17.0.0
  - @vercel/fastify@17.0.0
  - @vercel/go@20.0.0
  - @vercel/h3@17.0.0
  - @vercel/hono@17.0.0
  - @vercel/hydrogen@18.0.0
  - @vercel/koa@17.0.0
  - @vercel/nestjs@17.0.0
  - @vercel/next@21.0.0
  - @vercel/node@22.0.0
  - @vercel/python@23.0.0
  - @vercel/redwood@19.0.0
  - @vercel/remix-builder@22.0.0
  - @vercel/ruby@19.0.0
  - @vercel/rust@18.0.0
  - @vercel/static-build@19.0.0

## 62.5.0

### Minor Changes

- f954b92: Add `vercel pricing` to list Hobby, Pro, and Enterprise features from the public pricing table. Pin redirects to vercel.com, bound the response size, sanitize remote strings, and reject incomplete tables. Stop deploy event-stream retries after abort so CLI unit tests do not leak handles.
- aa84773: Add `--group-by` to `vercel flags evaluations` (`variant`, `flag`, `sdk-key`, `client`, `environment`, `reason`) and make the flag argument optional so evaluations can be queried across every flag in the project, for example to see which SDK keys and services still evaluate flags after a key rotation.
- 06e5c99: Add `vercel flags targets list|add|remove` to manage direct targets (entity values that always receive a fixed variant), matching the dashboard's direct targeting. `add` accepts `entity.attribute=value|label` to set the value's label in the same step.
- 368d3f6: `webhooks`, `schedules`, `storage`, `global-config`, `traces`, and `rolling-release` now use `inspect` as the subcommand name for showing one item, matching the rest of the CLI. `get` (and `fetch` for `rolling-release`) still works but prints a deprecation warning.
- 5937035: Time ranges now use `-s, --since <TIME>` and `-u, --until <TIME>` everywhere. `usage` and `schedules executions list` replace `--from` and `--to`, accept ISO 8601 or relative times (`7d`), and default `--until` to now. `--from` and `--to` still work but print a deprecation warning. `alerts`, `activity`, `logs`, `traces`, `firewall`, and `agent-runs` gain the `-s` and `-u` short flags, and every `--since` and `--until` describes its format and default the same way in help.

### Patch Changes

- c1d2298: Print JSON Lines responses from `vercel api` as text instead of failing to parse them as JSON.
- 121506c: Use the project-scoped tracing drain API for `vercel traces config ls`, `set`, and `rm` so commands manage Vercel tracing rather than derived external-drain rules. Disable tracing when its final sampling rule is removed.
- ea89cc4: Mark `vercel api`, `vercel curl`, and `vercel webhooks` as generally available. They no longer show a beta notice in the version banner or a `[beta]` tag in `vercel --help`.
- db6985f: The native build worker now accepts connections before it starts preloading, reports ready once the `vercel build` command has loaded while the vlt Builder imports keep preloading in the background, and runs that build without loading the rest of the CLI unless the invocation needs it. A build reuses the single vlt preload instead of starting another load. The worker reports its own timings (listen, build module loaded, ready, vlt preload, handoff), Node version, and compile cache entry counts with its `ready`, `preload`, and terminal messages. The `vc.cli` span records `directBuild` and, on fallback, `fallbackReason`. vlt Builder imports record the preload state and wait time, which Builders were freshly installed or reused, plus the time spent ensuring and loading them, on the `vc.importBuilders` span.

  Importing an already installed vlt Builder no longer loads the full embedded Builder graphs or the vlt installer. The native binary ships a small `builder-index.json` with each Builder's graph hash and version; an installed Builder is located from it and required directly. The graphs and `@vltpkg/*` are only loaded to install a Builder that is missing from the cache.

- Updated dependencies [d2ac1cc]
  - @vercel/next@20.0.1

## 62.4.0

### Minor Changes

- 94f6cea: Flat path `schedules` accept an optional `requestMethod` of `GET` or `POST`, defaulting to `POST`. `vercel build` writes it to Build Output, and `vercel dev` invokes path schedules with it.
- 1888ae0: Exit codes now follow one contract: `0` for success and help, `1` for an operational failure, and `2` for a usage error.

  - An unknown option, an option missing its value, a missing or invalid argument or flag value, and an unknown subcommand now exit with code 2 instead of 1, in both human and non-interactive output.
  - A command group run without a subcommand, such as `vercel env`, now prints its help to stdout and exits with code 0 instead of printing it to stderr and exiting with code 1 or 2. An unknown option on a bare group exits with code 2.
  - `vercel help <command>` now shows the same help as `vercel <command> --help` for hidden commands, instead of exiting with code 1.
  - Help for a command path that does not exist, such as `vercel env nope --help` or `vercel help nope`, now names the unknown command and exits with code 2, instead of showing the parent's help or the `deploy` help.
  - `vercel flags prepare` now rejects unknown options.
  - `vercel help help` shows root help. `vercel /absolute/dir --help` and `vercel help <dir>` show the `deploy` help, like a relative path does.

### Patch Changes

- ed0126f: Paginate `vercel ai-gateway api-keys ls`: add `--limit` and `--next`, include `pagination.next` in JSON output, and print a next-page hint. Key lookup by name now searches every key instead of the first page.
- 8455317: Write API endpoint listings to stdout so they can be piped and filtered.
- 8ac5320: Add an experimental workspace-scoped install path for Node builds to avoid installing unrelated monorepo workspaces.
- Updated dependencies [ad69711]
- Updated dependencies [8bece00]
- Updated dependencies [94f6cea]
- Updated dependencies [3eeaad5]
- Updated dependencies [59cbb00]
- Updated dependencies [8ac5320]
  - @vercel/container@16.0.0
  - @vercel/python@22.0.0
  - @vercel/build-utils@14.18.0
  - @vercel/backends@16.0.0
  - @vercel/node@21.0.0
  - @vercel/elysia@16.0.0
  - @vercel/express@16.0.0
  - @vercel/fastify@16.0.0
  - @vercel/go@19.0.0
  - @vercel/h3@16.0.0
  - @vercel/hono@16.0.0
  - @vercel/hydrogen@17.0.0
  - @vercel/koa@16.0.0
  - @vercel/nestjs@16.0.0
  - @vercel/next@20.0.0
  - @vercel/redwood@18.0.0
  - @vercel/remix-builder@21.0.0
  - @vercel/ruby@18.0.0
  - @vercel/rust@17.0.0
  - @vercel/static-build@18.0.0

## 62.3.0

### Minor Changes

- 28a7ab7: Build top-level `daemons` when `VERCEL_ENABLE_DAEMONS_BOA=1`: `vercel build` builds the project as usual, pushes each daemon's Dockerfile image, and writes a Build Output API descriptor to `daemons/<name>/.vc-config.json`.
- 9652209: Restore `vercel <file>` and `vercel deploy <file>` for single static files. Upload only the selected file through the existing deployment flow, using static settings independently of the linked project's framework and build configuration. Support `--dry` previews and temporary deployments of a single `.html` file; keep prebuilt and archived deployments directory-only. Refuse files excluded by `.vercelignore` or the default ignore list, and require confirmation before deploying a hidden file.

### Patch Changes

- 28a7ab7: Prevent static deployments from accidentally publishing daemon source files. Both static builders skip nested daemon roots with a warning and reject publishing a directory that is itself a daemon root. Build scripts can still deliberately publish files through a separate output directory.
- 98b033f: Fixed typos ("Telementry"/"Telemtry" → "Telemetry") in the CLI telemetry README, including a class name that didn't match the real `RootTelemetryClient`.
- Updated dependencies [28a7ab7]
- Updated dependencies [28a7ab7]
  - @vercel/build-utils@14.17.0
  - @vercel/container@15.0.0
  - @vercel/static-build@17.0.0
  - @vercel/backends@15.0.0
  - @vercel/elysia@15.0.0
  - @vercel/express@15.0.0
  - @vercel/fastify@15.0.0
  - @vercel/go@18.0.0
  - @vercel/h3@15.0.0
  - @vercel/hono@15.0.0
  - @vercel/hydrogen@16.0.0
  - @vercel/koa@15.0.0
  - @vercel/nestjs@15.0.0
  - @vercel/next@19.0.0
  - @vercel/node@20.0.0
  - @vercel/python@21.0.0
  - @vercel/redwood@17.0.0
  - @vercel/remix-builder@20.0.0
  - @vercel/ruby@17.0.0
  - @vercel/rust@16.0.0

## 62.2.1

### Patch Changes

- 20c5940: Make `name` optional for flat `schedules` entries. When omitted, the name defaults to a hash of the target and cron expression, matching the name the API derives. `vercel build` leaves unnamed schedules unnamed in `config.json`, except entrypoint schedules, which keep the derived name their function dispatches on.
- Updated dependencies [20c5940]
  - @vercel/build-utils@14.16.0
  - @vercel/backends@14.0.0
  - @vercel/container@14.0.0
  - @vercel/elysia@14.0.0
  - @vercel/express@14.0.0
  - @vercel/fastify@14.0.0
  - @vercel/go@17.0.0
  - @vercel/h3@14.0.0
  - @vercel/hono@14.0.0
  - @vercel/hydrogen@15.0.0
  - @vercel/koa@14.0.0
  - @vercel/nestjs@14.0.0
  - @vercel/next@18.0.0
  - @vercel/node@19.0.0
  - @vercel/python@20.0.0
  - @vercel/redwood@16.0.0
  - @vercel/remix-builder@19.0.0
  - @vercel/ruby@16.0.0
  - @vercel/rust@15.0.0
  - @vercel/static-build@16.0.0

## 62.2.0

### Minor Changes

- 8a2668d: Accept trace IDs or request IDs in `vercel traces get`.
- a7ef28c: Accept a top-level `daemons` field in `vercel.json`. `vercel dev` warns that it doesn't run daemons, and `vercel build` doesn't build them yet.

### Patch Changes

- eed4b48: Attach the originating invocation ID to every CLI telemetry event, including events sent through the detached flush process.
- 796be12: `tokens`, `teams`, `kms`, `vcr`, `global-config`, `project`, `flags sdk-keys`, and `alerts rules` now show `create` as the subcommand name in help and examples, since they create a new standalone resource. `add` still works as an alias.
- 1f558d0: `vercel dev` runs schedules that target an `entrypoint`. It plans them into the same functions `vercel build` does, such as `_vercel/schedules/default`, registers each one with the local scheduler, and builds it with the entrypoint's builder. Schedule functions are only invoked by the scheduler, never by a public URL. Projects with services still reject schedule entrypoints in `vercel dev`.
- 004d50b: [metrics] Warn that First Input Delay is sunset on November 1st when querying or inspecting `vercel.speed_insights.fid_ms`.
- Updated dependencies [a7ef28c]
- Updated dependencies [b0c985b]
- Updated dependencies [6434298]
- Updated dependencies [5772e9e]
- Updated dependencies [85cfdc3]
  - @vercel/build-utils@14.15.0
  - @vercel/container@13.0.0
  - @vercel/python@19.0.0
  - @vercel/cli-config@0.3.1
  - @vercel/backends@13.0.0
  - @vercel/elysia@13.0.0
  - @vercel/express@13.0.0
  - @vercel/fastify@13.0.0
  - @vercel/go@16.0.0
  - @vercel/h3@13.0.0
  - @vercel/hono@13.0.0
  - @vercel/hydrogen@14.0.0
  - @vercel/koa@13.0.0
  - @vercel/nestjs@13.0.0
  - @vercel/next@17.0.0
  - @vercel/node@18.0.0
  - @vercel/redwood@15.0.0
  - @vercel/remix-builder@18.0.0
  - @vercel/ruby@15.0.0
  - @vercel/rust@14.0.0
  - @vercel/static-build@15.0.0
  - @vercel/cli-auth@0.3.10

## 62.1.0

### Minor Changes

- 55b7402: Add `vercel ci grep` to search the task logs of recent Vercel CI runs for the current repository. It searches the last 20 runs on the current branch by default, and `--all-branches`, `--status`, `--runs`, and `--level` narrow the search. Each match shows its run, job, task, and execution locator. Safely quoted commands to open the full log are included only when the exact current execution is uniquely addressable; historical or ambiguous executions retain their locators without a misleading command.

  Count distinct runs across unfiltered pages and apply status filters only to each run's current attempt, so historical failures do not displace newer runs. Scans examine at most 100 pages and 100 distinct candidates. If a scan reaches either limit, search the runs already selected and report partial results instead of discarding them. JSON results include `selection.requestedRuns`, `selection.scannedRuns`, and `selection.limited`; `hasMore` continues to describe matching log-line truncation. Human output warns on stderr, and non-interactive messages identify partial results, including when no runs were selected.

  Distinguish missing collection endpoints from missing or inaccessible individual runs when reporting 404 responses. Keep terminal matches Unicode-safe and on one line, preserve raw JSON logs, and generate safely quoted task-log commands with the current team and directory context. Non-interactive empty and nonempty results consistently include `status`, `message`, and `next`.

- bd8d0ce: Add `--grep` to `vercel ci logs` to search the logs of every task in a Vercel CI run at once. Matching lines are prefixed with their task name, and the filter combines with `--failed`, `--task`, and `--level`. Sanitize terminal control sequences in human-readable search values, task labels, and matching task and setup logs while preserving raw values in JSON output. Highlight literal matches with Unicode-aware case-insensitive matching without changing the log text.
- 23ddb89: Add `vercel ci logs` to show task logs for a Vercel CI run. Filter with `--failed`, `--task`, and `--level`, stream a running task with `--follow`, and get setup logs when a run fails before any tasks start. Follow mode makes a final full-snapshot read without the stream's timestamp cursor when a task completes, reconnects healthy stream timeouts, handles JSON snapshot responses, respects stdout backpressure, preserves JSONL errors, and bounds interrupted or invalid response retries. Empty logs for completed retried tasks produce a stderr warning when no level filter is applied, without failing valid quiet, cached, or skipped tasks; JSON mode emits a structured stderr warning and keeps stdout reserved for log records. Human output sanitizes terminal control sequences and distinguishes runs without failures yet from completed runs; empty `--failed` JSON results include `run.finished`. Commands resolve the latest attempt from the attempts endpoint instead of trusting list-row ordering.

  Reconnects replay retained logs and deduplicate by timestamp, level, message, and occurrence count, preserving repeated identical lines and older late arrivals in append-only history. Replay stops explicitly at its 8 MiB estimated-state or 50,000 distinct-record limit instead of evicting records silently. The final snapshot recovers retained logs suppressed within the active stream. Without server record IDs, an ingestion cursor, and a completion watermark, logs ingested after the final snapshot cannot be guaranteed; the final read drains logs available at that point, not future ingestion.

- 9817262: Add `vercel ci rerun` to start a new attempt of a finished Vercel CI run. Preview the repository, branch, commit, and previous status, refresh the latest attempt before starting, and require an explicit run ID to rerun a succeeded or skipped HEAD run. Report unsupported sources and stale attempts accurately without retrying remote mutations. With `--wait`, retain the started attempt receipt and exact-attempt recovery on wait errors, and report a failed run with exit code `1` and a matching non-interactive error payload.
- deb48cd: Accept a flat `schedules` format in `vercel.json` that is aligned with `crons` (`schedule` plus one of `path`, `function`, `topic`, or `entrypoint`), and emit schedules in the flat format in Build Output API `config.json`. The nested `expression`/`target` format is still accepted.

### Patch Changes

- 7500aeb: Add shared cursor pagination helpers for list commands: a `--next` cursor option, `--limit` validation, a next-page hint, and a fetch-all-pages helper for internal lookups.
- f5d4be8: [cli] Skip the user and team lookups before commands that only show the team name, such as `vercel project ls`, `vercel domains ls`, and `vercel dns ls`. The team's name is saved in the global config when it is looked up, is looked up again after 24 hours, and is forgotten when a request to that team is refused.
- ccfc864: [connect] Read unlisted-URL discovery from the service discovery result, and send its server URL with `--data` credentials so the connector gets the discovered server config
- 308b09b: Use the native binary by default on macOS unless explicitly opted out.
- 6e22efc: Fix `vercel teams ls` crashing with an unhandled "Cannot read properties of undefined (reading 'value')" TypeError when the API returns no usable team data for the current credential (e.g. a personal-account-only OAuth grant with no visible team memberships). The command now prints a clear, actionable error and exits non-zero instead of throwing.
- Updated dependencies [deb48cd]
- Updated dependencies [f5ba1b7]
  - @vercel/build-utils@14.14.0
  - @vercel/next@16.0.0
  - @vercel/backends@12.0.0
  - @vercel/container@12.0.0
  - @vercel/elysia@12.0.0
  - @vercel/express@12.0.0
  - @vercel/fastify@12.0.0
  - @vercel/go@15.0.0
  - @vercel/h3@12.0.0
  - @vercel/hono@12.0.0
  - @vercel/hydrogen@13.0.0
  - @vercel/koa@12.0.0
  - @vercel/nestjs@12.0.0
  - @vercel/node@17.0.0
  - @vercel/python@18.0.0
  - @vercel/redwood@14.0.0
  - @vercel/remix-builder@17.0.0
  - @vercel/ruby@14.0.0
  - @vercel/rust@13.0.0
  - @vercel/static-build@14.0.0

## 62.0.0

### Major Changes

- 4b90488: Allow `vc traces search` to search spans across all projects in a team when no project is specified.

## 61.2.0

### Minor Changes

- fa1eaef: Add `vercel ci inspect` to show the jobs and tasks of a Vercel CI run. It defaults to the run for the current commit. `--wait` exits with `1` for failed runs and `0` for succeeded or intentionally skipped runs. Waiting stops after 10 minutes or 3 interrupted streams with a command to inspect the attempt; the remote run may continue. Non-interactive failed waits return an error payload. Suggested wait and status commands preserve the inspected attempt and safe global context. Completed runs do not suggest unavailable logs or rerun commands. Remote metadata is escaped in terminal output.
- bd509ce: Add `vercel ci ls` to list Vercel CI runs for the current GitHub repository, filtered by branch, commit, or status. Commit filters use the current or explicitly selected branch, and pagination commands preserve team and working-directory context with safely quoted arguments. Invalid arguments, including missing global flag values during CLI initialization, produce structured errors in non-interactive mode rather than empty output or startup stack traces.
- 40b803c: Add `--final-percentage` to feature flag rollouts and rollout rule outcomes. For example, `vercel flags rollout my-feature -e production --by user.userId --stage 5,6h --stage 25,12h --final-percentage 50` finishes at 50% indefinitely.

  The option accepts 0–100 with up to three decimal places. Existing final percentages are preserved when omitted, and new rollouts still default to 100%. Show the configured endpoint in rollout summaries, flag inspection, rule listings, and version diffs.

### Patch Changes

- c04bef8: Discover the owning team automatically when curling an explicit deployment URL or ID, including protected deployments outside the currently selected team.
- 0e148a2: `vercel --help` now lists every command from the command registry, using each command's own description, instead of a hand-written list that had drifted.

## 61.1.0

### Minor Changes

- 6074677: `--help` now prints to stdout and exits with code 0 for every command. Previously most commands printed help to stderr and exited with code 2. `vercel git connect --help` and `vercel git disconnect --help` now show their own help, and `vercel builders preinstall --help` shows help instead of running.

### Patch Changes

- ac72831: Allow strict function affinity to be configured outside a service.
- c4acfea: [cli] Speed up `--scope` resolution: look the team up directly by slug instead of fetching the full team list, and persist resolved scopes in the global config so repeated invocations skip the user and teams lookups.
- e211dcd: Cleanup of the Firewall Overview OWASP call to action.
- f6485cb: Help examples use each command's canonical name instead of an alias (for example `ls`, `rm`, or `integration-resource`) and no longer reference legacy `zeit.rocks` domains.
- ddb2f0e: Show the full command path on the first line of every help page, e.g. `vercel firewall rules add` instead of `vercel firewall add`.
- ac53485: Hide native installer track and slot from user-facing installer and `vc version` output.
- 20c4706: Add an optional `--ready-file` to the internal build worker so callers can observe preload readiness without connecting.
- 86268cb: List up to 100 `.vercelignore` violations needed by prebuilt functions, including each path's effective matching rule and line number, before truncating the deployment warning.
- a54fb30: Fix `vercel pull` and `vercel env pull` with project-scoped tokens by resolving the project without requiring access to its owning user or team.

## 61.0.0

### Major Changes

- 1efc1ae: Require Node.js 20 or later to run Vercel CLI. Node.js 18 is no longer supported; upgrade Node.js before installing this release.

  Update `@vercel/fun` to 1.3.6 to remove the deprecated `stream-to-promise` and `tar@7.5.7` dependencies. Check fresh npm and pnpm installs of the packed CLI for deprecated dependencies, unsupported Node.js engines, and CLI startup failures before release.

### Patch Changes

- ef66cd6: `vercel api` now prints single-line JSON when output is piped or captured, the same as `--raw`, so `grep` and other tools work without extra flags. Interactive output is unchanged.
- 04555cc: Group AI Gateway coding-agent instructions, mark required Cursor setup, and remove the duplicate backup receipt.
- 33df1f9: Require each CLI command and declared subcommand to expose a Boolean `--json` output flag or be listed as a known gap in the option-uniformity test.
- febcbe7: Support `vc upgrade` for CLIs installed with the curl installer. `vc upgrade` and `vc version use <version|latest>` now share one install path for installer-managed CLIs, and `--dry-run`/`--json` report `installationType: "installer"`. The update notification now links to the release notes at https://vercel.com/docs/cli/release-notes instead of a GitHub release page that no longer exists.
- 58f2658: `vercel deploy --prod` now points its "check the response" next step at the assigned production address and adds `productionUrl` to JSON and agent output. It stays `null` when no production address was assigned.
- b9c3cc1: `vercel deploy` now says when Deployment Protection is on for the project and points to `vercel curl` to access it. JSON and agent output include a `deploymentProtection` list.
- 77e75ab: `vercel integration add` now explains why browser setup is needed and prints the setup URL. Agents and non-interactive runs get an `action_required` result with the URL instead of a browser opening.
- febcbe7: Fix `vc build` hiding the real error behind `Converting circular structure to JSON` when a failure's `cause` contains circular objects. Errors written to `builds.json` are now always JSON-safe. Preview Builder tarballs are also served as `application/gzip` so edge compression no longer breaks their integrity checks in native builds.
- 882c16f: Check worker socket permissions before connecting to avoid racing listener cleanup in tests.
- d675fc0: Recommend `vercel setup` in the `signup` success output.
- c84f007: `vercel integration resource connect` now asks for `--yes` before any lookups when there is no terminal, and prints the exact command to rerun.
- 882c16f: Upgrade the bundled sandbox CLI to 4.4.0, which includes usage telemetry that respects the Vercel CLI telemetry preference. Pass the CLI invocation ID to the bundled sandbox CLI so sandbox telemetry can be linked to the parent Vercel CLI invocation.
- ae52682: Explain when a temporary deployment cannot be used for the current attempt before falling back to login.
- 882c16f: fix delivery type narrowing in the schedule broker test.
- febcbe7: Fix native `vc build` and `vc dev` failing with `ENOTEMPTY` while installing Builders. The vlt package-info cache is now removed only after its pending background writes finish, with retries, and a cleanup failure no longer fails the install.
- Updated dependencies [ff3d2f7]
  - @vercel/build-utils@14.13.2
  - @vercel/static-build@13.0.2
  - @vercel/backends@11.0.2
  - @vercel/elysia@11.0.2
  - @vercel/express@11.0.2
  - @vercel/fastify@11.0.2
  - @vercel/h3@11.0.2
  - @vercel/hono@11.0.2
  - @vercel/hydrogen@12.0.2
  - @vercel/koa@11.0.2
  - @vercel/nestjs@11.0.2
  - @vercel/node@16.0.2
  - @vercel/redwood@13.0.2
  - @vercel/remix-builder@16.0.2
  - @vercel/container@11.0.2
  - @vercel/go@14.0.2
  - @vercel/next@15.0.2
  - @vercel/python@17.0.2
  - @vercel/ruby@13.0.2
  - @vercel/rust@12.0.2

## 60.1.3

### Patch Changes

- 5082546: Build Python schedule entrypoints. A `.py` entrypoint such as `jobs/nightly.py` runs as a script once per firing in a private function under `_vercel/schedules/`. Entrypoints with the same `functions` config share one function, which runs the script for the dispatched schedule name, so the project's dependencies are bundled once per distinct config instead of once per script. Entrypoints without `functions` config share `_vercel/schedules/default`; the others' function is named after the `functions` patterns their config came from, such as `_vercel/schedules/jobs/report`. Schedule names must be unique within a shared function.

  Declared schedule entrypoints are not served as static files, but other files follow the normal static rules. When a project with Python schedule entrypoints publishes other `.py` files from its root, through the zero-config static fallback or `outputDirectory: "."`, `vercel build` now warns and lists them.

  Add `findMatchingFunction` to `@vercel/build-utils`, which returns the `functions` entry that applies to a function.

- Updated dependencies [5082546]
  - @vercel/build-utils@14.13.1
  - @vercel/python@17.0.1
  - @vercel/backends@11.0.1
  - @vercel/container@11.0.1
  - @vercel/elysia@11.0.1
  - @vercel/express@11.0.1
  - @vercel/fastify@11.0.1
  - @vercel/go@14.0.1
  - @vercel/h3@11.0.1
  - @vercel/hono@11.0.1
  - @vercel/hydrogen@12.0.1
  - @vercel/koa@11.0.1
  - @vercel/nestjs@11.0.1
  - @vercel/next@15.0.1
  - @vercel/node@16.0.1
  - @vercel/redwood@13.0.1
  - @vercel/remix-builder@16.0.1
  - @vercel/ruby@13.0.1
  - @vercel/rust@12.0.1
  - @vercel/static-build@13.0.1

## 60.1.2

### Patch Changes

- 99752f1: Align schedule execution output and API error handling with the current Vercel Schedules API.
- 289cae3: Resolve unpublished Builder integrity from npm metadata during first materialization.

## 60.1.1

### Patch Changes

- 80d02cb: Read Builder package manifests without relying on platform-specific tar command options.
- ce781dc: Match hosted schedule and execution IDs in local development. Generate ULID-based schedule IDs and deterministic execution IDs from the schedule ID and nominal timestamp, while continuing to dispatch repeated manual invocations at the same millisecond.
  - @vercel/python@17.0.0

## 60.1.0

### Minor Changes

- bb2a7ae: Add `traces search` command to find spans for your Vercel projects.

### Patch Changes

- 34b2c8e: Support `afterCacheBypass` rules in Build Output API `config.json`, preserving request and cached response header conditions through builds and deserialization.
- 9e4fe96: Keep temporary tarballs available until all embedded vlt Builder graph operations settle, and prevent graph generation from substituting a different version of the same package.
- 9aa5916: Add `vercel teams members invite` and a confirmation-protected `vercel teams members remove` command that hands off the current invoice recipient before removal.
- Updated dependencies [34b2c8e]
  - @vercel/build-utils@14.13.0
  - @vercel/backends@11.0.0
  - @vercel/container@11.0.0
  - @vercel/elysia@11.0.0
  - @vercel/express@11.0.0
  - @vercel/fastify@11.0.0
  - @vercel/go@14.0.0
  - @vercel/h3@11.0.0
  - @vercel/hono@11.0.0
  - @vercel/hydrogen@12.0.0
  - @vercel/koa@11.0.0
  - @vercel/nestjs@11.0.0
  - @vercel/next@15.0.0
  - @vercel/node@16.0.0
  - @vercel/python@17.0.0
  - @vercel/redwood@13.0.0
  - @vercel/remix-builder@16.0.0
  - @vercel/ruby@13.0.0
  - @vercel/rust@12.0.0
  - @vercel/static-build@13.0.0

## 60.0.1

### Patch Changes

- 693a289: Accept `BLOCKED` in `vercel list --status`, show blocked deployments as `Blocked` instead of `UNKNOWN` in `vercel list` and `vercel inspect`, and include `readyStateReason` in `vercel inspect` output when the API provides it.
- e3cd2cb: Align schedule states, queue topic validation, and API errors with vss-server.
- 6bf3ba4: Use installed CLI help for command discovery, consolidate overlapping skill references, and route retained setup, targeting, and workflow guidance by task. Check rendered help instead of requiring duplicate command catalogs in skill references.
- 3481854: Report partial domain reassignment before suggesting recovery, preserve project and environment context in optional storage refresh commands, and retain the client setup and authentication handoff after MCP configuration.
- 2b3c086: Add `vercel schedules executions list <name>` to list schedule execution history with pagination, time-range filtering, and JSON output.
- c7a92e3: Run authored and builder-native static schedules in local development. Validate complete snapshots before publishing function and queue registrations and preserve the last valid snapshot on invalid reloads. Static definitions reject `payload`; function callbacks receive only schedule metadata through bodyless events using `ce-id` and `ce-vssscheduledat`. Queue deliveries include `executionId` and `scheduledAt` and retain API-managed payloads. Local schedules and management state are in memory and reset on a full dev-server restart.

  The combined authored and native schedule definitions form one full source snapshot. Changing any schedule definition reapplies all static definitions, as a deployment would, while preserving retained schedules' IDs, disabled state, and API-managed payloads. Unchanged source snapshots and unrelated code or environment reloads preserve API edits, deletions, and same-name dynamic replacements without revalidating core timing or ownership. A changed source snapshot that conflicts with a dynamic schedule is rejected without replacing the accepted registries.

- abe00bb: Show the active team plan in `vercel whoami` output.
- Updated dependencies [42b7d4e]
  - @vercel/container@10.1.0

## 60.0.0

### Major Changes

- 1cfef7b: `vercel usage` now matches the Usage page in the Vercel dashboard. It defaults to your current billing cycle, shows each product's usage in its own units, labels usage included in your plan, separates subscription seats from infrastructure usage, and reports costs in your account's billing unit.

  BREAKING: `vercel usage --json` has a new output format. The fields `pricingQuantity`, `pricingUnit`, `billedCost`, `effectiveCost`, and `chargeCount` have been removed. Read costs from `cost` and `costUnit`, and product usage from the new `quantity` and `unit` fields. Note that the old `pricingQuantity` was a cost amount, not a usage quantity, so scripts that used it should read `cost`.

### Minor Changes

- 62d909b: Host an authenticated local Schedules API in `vercel dev`, with dynamic schedule management, Queue delivery, and a `--schedules-port` option.

  Validate Queue topics on create and update, preserve existing schedules on invalid updates, and dispatch bodyless function events while retaining dynamic Queue payloads. Queue envelopes use `executionId` and `scheduledAt`; function events use `ce-id` and `ce-vssscheduledat` without the legacy `ce-time` or `ce-vssscheduleexecutionid` headers.

- 53767ce: Add `vercel project dangerously-delete-immutable-static-asset` command for permanently deleting an immutable static asset from storage (interactive-only, typed-path confirmation)

### Patch Changes

- 1cfef7b: Add the existing optional `planIteration` and subscription-period fields to the billing type.
- d8f388e: Clarify command help for project link precedence, Blob credentials, environment file destinations and readable values, routing publication, domain reassignment, storage previews, integration disconnection, comment attachments, cache operations, deploy hook URLs, and CLI upgrades.
- 97f2ca3: [flags] Timestamp attributes only accept the comparison operators `gt`, `gte`, `lt`, and `lte` (also spelled `after`, `at-or-after`, `before`, and `at-or-before`), matching the operators the dashboard supports. `on-or-after` and `on-or-before` keep working as aliases.
- 57aeab5: Add an explicitly started, project-scoped local Schedules broker with timezone-aware timers and an isolated dispatch boundary.
- 62d909b: Match production schedule name and namespace validation by allowing leading periods, underscores, and hyphens. Preserve the 1-256 character limit and rejection of slashes. This parity fix accompanies local Schedules API hosting without changing scheduler behavior.
- 6e68e60: Add `onMiss` to `Prerender`.

  ```ts
  onMiss?: 'sync' | 'dynamic';
  ```

  Declares how a request is served when no prerendered output is available for
  it yet. Absent means `sync`: block the response on rendering it. `dynamic`
  serves the request dynamically while the static shell is regenerated in the
  background. The value is carried unvalidated so an unknown mode cannot fail
  a deploy.

- 2e24d25: Distinguish unavailable storage variable names from known empty changes in human connection previews and results. Identify rolling release requests and their deployment without claiming traffic has finished moving.
- Updated dependencies [6e68e60]
- Updated dependencies [a12aba1]
  - @vercel/build-utils@14.12.0
  - @vercel/python@16.0.0
  - @vercel/backends@10.0.0
  - @vercel/container@10.0.0
  - @vercel/elysia@10.0.0
  - @vercel/express@10.0.0
  - @vercel/fastify@10.0.0
  - @vercel/go@13.0.0
  - @vercel/h3@10.0.0
  - @vercel/hono@10.0.0
  - @vercel/hydrogen@11.0.0
  - @vercel/koa@10.0.0
  - @vercel/nestjs@10.0.0
  - @vercel/next@14.0.0
  - @vercel/node@15.0.0
  - @vercel/redwood@12.0.0
  - @vercel/remix-builder@15.0.0
  - @vercel/ruby@12.0.0
  - @vercel/rust@11.0.0
  - @vercel/static-build@12.0.0

## 59.26.0

### Minor Changes

- 2a134f6: Accept Python module:attr proxy entrypoints.

### Patch Changes

- 2989dec: Add Critical-only delivery settings for alert rule notification destinations.
- 4a83ab3: Fix an intermittent test failure where `withDirectoryLock` could strand the native update cache lock: a single transient owner-file read error during release (common on Windows due to antivirus/indexer file-sharing violations) was indistinguishable from "another owner now holds this lock", so release was silently skipped. The release check now retries briefly and defaults to releasing the lock we hold, since a live lock can never be legitimately reassigned out from under its owner. Also give each `native-auto-update.test.ts` test its own cache directory so concurrent-write sub-tests can never contend with locks left over from another test case.
- 52b3923: Discover development functions through builder getDevManifest hooks and conventional per-entrypoint builds. Keep an output-path registry for direct invocation, derive Queue subscriptions from normalized triggers, and retain optional Schedule metadata without scheduling it. Deliver Queue events directly to the selected runtime without public rewrites, while preserving delivery state across configuration reloads.

  Defer entrypoint delivery during watcher reconciliation, validate Queue tuning bounds, and select variable-version builder outputs using their effective result version.

- a6fee9a: Accept minute-precision `--at` values for one-time schedules. Omitted seconds are stored as `:00`; any other seconds value is rejected.
- 7eb63c0: Accept runtime-specific schedule entrypoints and provide build plumbing for lowering dedicated entrypoints to function targets. All schedule entrypoints must use one runtime, including for static frameworks and `framework: null`. Entrypoints must also match the runtime of frameworks that own one (Next.js, FastAPI, Express). The builder contract still supports multiple entrypoints per function for future runtimes.
- 14f7a0b: Expose the running CLI version as `VERCEL_CLI_VERSION` to framework dev commands started by `vercel dev`, including multi-service projects.
- Updated dependencies [888f59e]
- Updated dependencies [fad00b1]
- Updated dependencies [c6a6ad5]
- Updated dependencies [41d2343]
- Updated dependencies [7eb63c0]
  - @vercel/build-utils@14.11.0
  - @vercel/next@13.0.0
  - @vercel/python@15.0.0
  - @vercel/backends@9.0.0
  - @vercel/container@9.0.0
  - @vercel/elysia@9.0.0
  - @vercel/express@9.0.0
  - @vercel/fastify@9.0.0
  - @vercel/go@12.0.0
  - @vercel/h3@9.0.0
  - @vercel/hono@9.0.0
  - @vercel/hydrogen@10.0.0
  - @vercel/koa@9.0.0
  - @vercel/nestjs@9.0.0
  - @vercel/node@14.0.0
  - @vercel/redwood@11.0.0
  - @vercel/remix-builder@14.0.0
  - @vercel/ruby@11.0.0
  - @vercel/rust@10.0.0
  - @vercel/static-build@11.0.0

## 59.25.4

### Patch Changes

- Updated dependencies [1cd2cfa]
  - @vercel/container@8.4.0

## 59.25.3

### Patch Changes

- acffb20: Preserve deployment API alias warnings and errors in deploy JSON output.
- cffc7da: Make native Builder installation resilient to transient cleanup and registry cache failures.
  - @vercel/static-build@10.0.2

## 59.25.2

### Patch Changes

- Updated dependencies [aaf949a]
  - @vercel/next@12.0.5

## 59.25.1

### Patch Changes

- bd200cd: Add an internal native build worker for build-container prewarming.
- 53a6086: Remove `payload` from static schedule configuration in `vercel.json`. Static schedules no longer accept or expose a payload field; use dynamic schedules for payload support.
- Updated dependencies [53a6086]
- Updated dependencies [ab7bc75]
  - @vercel/build-utils@14.10.2
  - @vercel/next@12.0.4
  - @vercel/backends@8.0.2
  - @vercel/container@8.3.1
  - @vercel/elysia@8.0.2
  - @vercel/express@8.0.2
  - @vercel/fastify@8.0.2
  - @vercel/go@11.0.2
  - @vercel/h3@8.0.2
  - @vercel/hono@8.0.2
  - @vercel/hydrogen@9.0.2
  - @vercel/koa@8.0.2
  - @vercel/nestjs@8.0.2
  - @vercel/node@13.0.2
  - @vercel/python@14.2.1
  - @vercel/redwood@10.0.2
  - @vercel/remix-builder@13.0.2
  - @vercel/ruby@10.0.2
  - @vercel/rust@9.0.2
  - @vercel/static-build@10.0.2

## 59.25.0

### Minor Changes

- c610f14: Restore automatic native CLI enrollment for Vercel team members, keeping automatic enrollment separate from explicit preferences. Preserve explicit opt-outs and allow npm-installed CLI users to disable native execution even when the native binary cannot start.

### Patch Changes

- e71d1cf: Fix Windows service dev commands to resolve port placeholders, and resolve the matching nested esbuild executable in native snapshots.
- ca4bb81: Allow `vercel domains check`, `vercel domains price`, and `vercel domains search` without logging in.
- Updated dependencies [c610f14]
  - @vercel/cli-config@0.3.0
  - @vercel/cli-auth@0.3.9
  - @vercel/node@13.0.1

## 59.24.0

### Minor Changes

- 6887089: Add `vercel signup --email <email>` to create a Vercel account and sign in from the CLI. It opens the signup page with the email prefilled and, once the account is created, completes the device authorization so the CLI is signed in.
- 360ffab: Re-add @vercel-internals/runtimes as a dev dep to fs-detectors.

### Patch Changes

- 09789a9: Set `ENABLE_TOOL_SEARCH=true` in the Claude Code settings written by `vercel ai-gateway coding-agents setup`. Claude Code disables tool search when `ANTHROPIC_BASE_URL` points at a non-first-party host, so every MCP tool schema was loaded into context on every turn through the AI Gateway. The gateway forwards `tool_reference` blocks, so tool search can stay on.
- 6885004: Align schedule validation, delete receipts, and API error output with vss-server.
- 3a40061: [connect] Stop polling and exit when a browser-based `vercel connect create` is canceled instead of waiting for the timeout
- 250d956: Report cached, bounded CLI installation context and rollout preferences from the detached telemetry flush process.
- 95fed29: Revert the authentication recovery changes from #949, restoring the temporary deployment guidance for logged-out users.
- Updated dependencies [4060042]
  - @vercel/container@8.3.0
  - @vercel/static-build@10.0.1

## 59.23.2

### Patch Changes

- 512045c: Restore native CLI self-spawn behavior for embedded JavaScript helpers, including VLT cleanup processes.

## 59.23.1

### Patch Changes

- ad8483e: Show authoritative build duration, billing usage, and machine assignment details in `vercel inspect`.
- Updated dependencies [98b7677]
- Updated dependencies [9fb771e]
  - @vercel/container@8.2.2
  - @vercel/python@14.2.0

## 59.23.0

### Minor Changes

- e22e20f: Add a migration assistant for `experimentalServices` which converts a legacy `experimentalServices` config into `services` with top-level service rewrites. Available under `vercel dev`, `vercel link` and `vercel deploy`.
- d70474b: Add `vercel budgets` to show and manage Spend Management for on-demand charges after included credit.

### Patch Changes

- 46d8636: Show the model's actual providers in the virtual-model create prompts
- Updated dependencies [29601cf]
  - @vercel/next@12.0.3
  - @vercel/static-build@10.0.1

## 59.22.0

### Minor Changes

- a953d36: Serve Vercel Queues and Runtime Cache from dedicated local ports in `vercel dev`, including projects without configured queue services. Poll-mode consumers can create consumer groups on first receive and read retained messages from the beginning of a topic. Every service, sidecar, function, and framework dev command receives the direct local endpoints, while container services use authenticated `/_svc` routes as container-reachable proxy aliases. The ports can be pinned with `--queue-port` and `--runtime-cache-port`; otherwise occupied defaults are incremented automatically. A `RUNTIME_CACHE_ENDPOINT` you set yourself still takes precedence.
- dedd060: Introduce `nostics` error codes for `vercel dev` to replace raw error strings with stable errors

### Patch Changes

- 38f1f48: Add `vercel setup`, a single command that installs the Vercel plugin for Claude Code and Codex and connects local coding agents to the AI Gateway. Use `--plugin` or `--gateway` to run one step, repeatable `--agent` flags to select agents, `--dry-run` to preview, and `--yes` to skip prompts.

  Report failed plugin migrations and missing confirmation with a nonzero exit code, emit actionable JSON for non-interactive plugin setup, and distinguish canceled or delegated Gateway setup from completed configuration.

  Reject unexpected setup arguments before applying changes, emit JSON for setup errors in non-interactive mode, and report missing plugin files or skipped Gateway updates without claiming completion.

  Install and enable the native Codex marketplace plugin through the Codex CLI, verify the installed state, surface pending account connections, and include per-agent plugin results in non-interactive output. Preserve agent selection in confirmation retries and forward it to Gateway setup.

- Updated dependencies [a953d36]
  - @vercel/container@8.2.1
  - @vercel/static-build@10.0.1

## 59.21.0

### Minor Changes

- a7f3be3: Add `vercel schedules create`, `update`, `enable`, `disable`, `invoke`, and `delete` commands.

### Patch Changes

- 3652db1: Add JSON output to DNS record listings.
- 53b13fe: Include resolved build machine details in deploy JSON output.
- 9d137e2: Allow integration resource connection, removal, and disconnection by the stable IDs returned by `integration list`.
- d01401e: Preserve action-required next commands when non-scope choices are returned.
- 8d92b22: Expand native npm release acceptance coverage for authentication, VLT cache validation, host Node execution, TypeScript configuration, and cross-runtime services.
- 11ae984: Show billing plans in `vercel teams list` table and JSON output.
- 7d483dd: Add a manual cross-platform acceptance workflow for native CLI npm releases, including persisted opt-in, authentication, shared smoke coverage, and cold/warm Builder cache validation.
- Updated dependencies [8d92b22]
  - @vercel/python@14.1.1

## 59.20.0

### Minor Changes

- 05755a8: Add `vercel schedules get` and `vercel schedules list` for inspecting schedules in a linked project.

### Patch Changes

- 8b2e178: [cli] List virtual models in `ai-gateway models list` with a `--virtual` filter
- 5389ba4: [cli] Add `vercel ai-gateway virtual-models create`
- 8913ad9: [cli] Add `vercel ai-gateway virtual-models edit`
- 70dc3b2: [cli] Add `vercel ai-gateway virtual-models inspect`
- 1e47cca: [cli] Add `vercel ai-gateway virtual-models list`
- a4a42fb: [cli] Add `vercel ai-gateway virtual-models remove` and `restore`
- ed30b0f: [cli] Guide the `virtual-models create` wizard: searchable model catalog, pick-then-prompt fields, validated entries
- 1b48ec4: Bound detached native update checks and telemetry flushes with abortable deadlines, and record native update timing and outcomes.
- 491c6d9: Preserve sibling environment targets when removing a variable from one environment.
- 526dd68: Show deployment build machine resource configuration in `vercel inspect` output.

## 59.19.1

### Patch Changes

- 0504db6: Publish native Vercel CLI binaries for Windows x64 and ARM64.
- bd74093: Expose encoded trace pagination tokens in JSON output so scripts can request the next or previous page.

## 59.19.0

### Minor Changes

- 1a9e230: Support Custom Environments when installing, connecting, and disconnecting Marketplace resources.
- 5e24681: Add a `--turbo` option to `vercel deploy` for using a Turbo build machine.

### Patch Changes

- e01b1b2: Add opaque pagination cursors for Agent Run trace streams.
- c0f723b: Explain authentication failures with a concise login instruction and credential-specific recovery. Return structured authentication errors for agents, including the credential source, retry guidance, and required user action. Keep team access failures distinct from rejected credentials in `vercel whoami`.
- ff6d318: Add JSON output support to `domains inspect`.
- a7f03ea: Support enabling CLI debug output with `VERCEL_CLI_DEBUG=1`.
- 1531b21: Release native update cache locks reliably on Windows.
- 888f7b9: Make unavailable billing-cost responses identify the requested usage period without silently changing the query.

## 59.18.0

### Minor Changes

- a7e7bdc: Add `vercel experiments` commands, currently available in limited preview.

### Patch Changes

- 122b7f2: Explain permission and billing failures to agents, preserve recovery guidance in JSON, and avoid unrelated project suggestions. Suggest unambiguous command and option corrections using the installed CLI's accepted names. Record safe error categories and command outcomes by invocation for agent recovery analysis.
- e9df442: Add bounded production and PR tracks with A/B slots for curl-installed native CLIs. Enable native automatic updates by default, check for releases once per day in a dedicated detached process, retry interrupted staging, and add `vc version check` to select production after its background update completes.
- a88afa0: Route Ruby services and zero-config Ruby projects (Rails and Rack) to the
  experimental Ruby buildpack container builder behind
  `VERCEL_EXPERIMENTAL_BUILDPACK_RUBY=1`. The buildpack is selected only when a
  `Gemfile` sits at the build root and no file `entrypoint` narrows the build;
  services with an explicit `.rb`/`.ru` entrypoint keep building with
  `@vercel/ruby`. `vercel dev` reports that Ruby projects and services are not
  supported yet.
- a52dbfb: Use a configured VLT Builder cache when running the native CLI and add a hidden command to preinstall its embedded Builder graphs.
- ac5134e: Use connector default scopes when requesting a Connect token unless `--no-default-scopes` is specified.
- c4c4f3f: Install the exact latest Vercel CLI version during foreground upgrades, while automatic upgrades leave `@latest` unpinned so package managers apply minimum release-age settings without prompting, bypassing policy, or downgrading. Support explicit version targets, and offer a choice between installing the newest release allowed by package manager settings or persisting minimum release-age bypass consent for npm and pnpm. Explain the configured minimum release age, including pnpm 11+'s implicit 24-hour default, in interactive and non-interactive failures. Resolve metadata using the detected global installation configuration for npm, pnpm, Yarn, and Bun; use the environment and temporary directory captured at startup so project dotenv values cannot alter update executables or working directories; and reject local, unknown, and vlt-managed installations with actionable guidance instead of assuming global npm. Keep dry-run and JSON previews free of settings mutations, and save explicit bypass consent even when already up to date. Preserve the completed command's exit code if optional update notifications or automatic updates throw. Handle npm 12's JSON metadata arrays and verify real global installation, detection, upgrade, release-age rejection, and bypass using the preview CLI with pinned npm and pnpm versions, while covering Yarn and Bun command construction and detection deterministically.
- Updated dependencies [a88afa0]
- Updated dependencies [c4c4f3f]
- Updated dependencies [5438961]
  - @vercel/container@8.2.0
  - @vercel/cli-config@0.2.7
  - @vercel/next@12.0.2
  - @vercel/static-build@10.0.1
  - @vercel/cli-auth@0.3.8
  - @vercel/node@13.0.1

## 59.17.0

### Minor Changes

- 66d10da: Add `vercel firewall bot-management` and treat Bot Protection, AI Bots, and BotID as reserved managed rules in `rules list`, `inspect`, and `edit`.
- 66d10da: `vercel firewall bot-management` now lists top unknown bot traffic (by category) alongside the managed rules, matching the dashboard's bot-management card.
- 5697600: Add attribute value label management with `vercel flags labels`, including paginated list discovery and positional attribute targets.
- adbe28a: Add `vercel storage list|create|get|delete` for managing storage resources across store types.

  `create` takes `--type` (`blob` or `global-config`) plus the product's own flags (`--access`/`--region` for Blob, `--items` for Global Config), `list` and `get` work for every store type behind the storage surface, and `delete` resolves the type from the store itself. `get` and `delete` accept `--type` to pick between a Blob store and a Global Config that share a name. Support for each product lives in one provider entry, so adding another store type is a single registration. `delete` cannot be undone and drops every project connection, so it always requires interactive confirmation and returns an `action_required` payload in non-interactive contexts.

### Patch Changes

- 757f284: Prevent best-effort telemetry user attribution from refreshing expired sessions or starting an interactive login.
- f523f6d: Prevent excluded files from being published by static builds with a configured output directory.
- 66d10da: `vercel firewall traffic list` now reads verified bots from `vercel.firewall_action.count` (non-empty `botName`) so the panel works without Observability Plus, and groups Top AS Names by `asnName` and `asnId`.
- b1377e9: Report whether an auto-provisioned integration resource connected to its project in JSON output.
- b0e7c57: Accept `now` as the end time for `vercel logs --until`.
- 66e443e: Fix native CLI build/dev worker dispatch, preserve the system Node executable for shell commands, resolve project analytics versions outside the binary snapshot, pair dynamically installed builders with compatible build-utils versions, and lazily materialize the packaged esbuild executable for JavaScript and TypeScript configuration files.
- 66e443e: Run the existing CLI integration suite against Linux x64 PR binaries after upload, reporting failures in an optional merge check.
- e096a14: Preserve the selected project and environment in non-interactive build recovery commands so retrieving missing settings does not accidentally enter project creation.
- Updated dependencies [f9d0e90]
- Updated dependencies [8a277e4]
- Updated dependencies [99eef31]
- Updated dependencies [66e443e]
- Updated dependencies [4d6b3e5]
- Updated dependencies [7b375d2]
- Updated dependencies [08b0be2]
- Updated dependencies [074d76d]
- Updated dependencies [9ce46da]
- Updated dependencies [3647e4f]
- Updated dependencies [08ee268]
  - @vercel/container@8.1.0
  - @vercel/build-utils@14.10.1
  - @vercel/next@12.0.1
  - @vercel/python@14.1.0
  - @vercel/backends@8.0.1
  - @vercel/elysia@8.0.1
  - @vercel/express@8.0.1
  - @vercel/fastify@8.0.1
  - @vercel/go@11.0.1
  - @vercel/h3@8.0.1
  - @vercel/hono@8.0.1
  - @vercel/hydrogen@9.0.1
  - @vercel/koa@8.0.1
  - @vercel/nestjs@8.0.1
  - @vercel/node@13.0.1
  - @vercel/redwood@10.0.1
  - @vercel/remix-builder@13.0.1
  - @vercel/ruby@10.0.1
  - @vercel/rust@9.0.1
  - @vercel/static-build@10.0.1

## 59.16.0

### Minor Changes

- 0239c8e: `vercel firewall traffic list`, `traffic inspect`, `overview` and `persistent-actions inspect` now read traffic from the Observability API — the ClickHouse query engine `vercel metrics` uses — instead of the older `/v2/observability/query` service. `--filter` takes KQL rather than OData (an OData expression is still passed to the API, with a deprecation notice), and the dimension names it accepts are the schema's camelCase ones: `clientIp`, `wafAction`, `wafRuleId`, `requestHostname`, `requestPath`, `botVerified`. Run `vercel metrics schema vercel.firewall_action.count` for the full list.
- 0239c8e: Add `vercel firewall traffic list` / `inspect` for exploring firewall traffic: requests by action over a window, top lists per dimension, and one dimension value in detail with a breakdown by another.
- 156e3ce: Add `--json` to `vercel flags inspect` to output the flag definition on stdout.
- 54a6d73: Require schedule jitter to be an integer from 1 to 15 minutes in vercel.json and Build Output API config, matching the maximum SQS message delay. Duration strings are no longer accepted.
- 3d16792: Add an optional IANA `timezone` to schedules in `vercel.json` and Build Output API config. Omitted timezones use UTC. Validate configured timezones before building.

### Patch Changes

- 0b68fd0: Add alert rule notification destination commands for listing linked destinations and linking or unlinking Slack installations and account webhooks.
- 348e6f1: Bump `@vercel/microfrontends` from 1.2.2 to 2.4.0 so `@vercel/client` uses patched `path-to-regexp@6.3.0` (GHSA-9wv6-86v2-598j).

  This is the request-time matcher, unlike the CLI's vendored compile-only copy. 2.x signatures: `findConfig` takes `customConfigFilename`, and `inferMicrofrontendsLocation` takes `applicationContext` instead of `applicationName`. Passing `undefined` for `customConfigFilename` keeps the old search for `microfrontends.json` / `microfrontends.jsonc`.

- 0239c8e: The firewall commands now name `vercel buy addon observability-plus` when a traffic, alerts or persistent-actions query is refused for want of an Observability Plus subscription, rather than reporting only what is missing. `vercel metrics` offers it for that refusal alone, where it previously offered it for any `402` — including a spent query quota and Web Analytics gates, neither of which the purchase clears.
- 0239c8e: `vercel firewall persistent-actions` no longer presents what a plan withholds as real data. The API silently trims the start of the search window to 24 hours (7 days on Enterprise), so a wider `--since` came back trimmed while the header still claimed the window that was asked for; `list` now trims it itself, says so, reports `requestedStartTime` in `--json`, and fails with that reason when the whole window is older than the retention. On the same plans the API replaces an older row's hostname, IP and rule with `***`, which was read as a Custom Rule, counted as a distinct blocked address, and could be charted as though `***` were a client; those rows now report as hidden, stay out of the address counts, and are footnoted in the table.
- 2a57243: More robust Next.js framework version detection
- 62bec4e: Deduplicate dependency installation across development services that resolve to the same package root.
- 0239c8e: `vercel metrics` now names `vercel buy addon observability-plus` when a query is rejected for want of an Observability Plus subscription, rather than pointing only at the billing dashboard. JSON output is unchanged.
- 7f1e9ff: Stop advertising custom alerts in static CLI help until their availability can be determined for the current user.
- Updated dependencies [2a57243]
- Updated dependencies [d2c8e05]
- Updated dependencies [54a6d73]
- Updated dependencies [3d16792]
  - @vercel/build-utils@14.10.0
  - @vercel/next@12.0.0
  - @vercel/python@14.0.0
  - @vercel/backends@8.0.0
  - @vercel/container@8.0.0
  - @vercel/elysia@8.0.0
  - @vercel/express@8.0.0
  - @vercel/fastify@8.0.0
  - @vercel/go@11.0.0
  - @vercel/h3@8.0.0
  - @vercel/hono@8.0.0
  - @vercel/hydrogen@9.0.0
  - @vercel/koa@8.0.0
  - @vercel/nestjs@8.0.0
  - @vercel/node@13.0.0
  - @vercel/redwood@10.0.0
  - @vercel/remix-builder@13.0.0
  - @vercel/ruby@10.0.0
  - @vercel/rust@9.0.0
  - @vercel/static-build@10.0.0

## 59.15.1

### Patch Changes

- bf9ade1: Warn on `--prebuilt` deploys when a `filePathMap` entry is excluded by `.vercelignore`. An upcoming release will fail closed instead of uploading without those files. Default-ignored dependency directories (`node_modules`, `.next`, etc.) are still kept. The CLI records telemetry when a deploy would fail closed.
- Updated dependencies [b5ca4f0]
  - @vercel/python@13.0.4

## 59.15.0

### Minor Changes

- ffbc04b: Emit manifest for static builds.

### Patch Changes

- 55e8d1e: Reduce CLI startup and deployment preparation time through lazy shared dependencies, smaller bundles, parallel Git metadata and file collection, and native executable startup caching. Allow deployment options to resolve asynchronously while the client collects local files.

  Keep startup regression tests compatible with asynchronous prompts and Windows Git paths, and allow the NestJS build fixture sufficient time for cold dependency installation.

- 38ab4a2: Use services returned by programmatic Vercel configuration when running `vercel dev`.
- Updated dependencies [55e8d1e]
- Updated dependencies [0f64eff]
  - @vercel/build-utils@14.9.3
  - @vercel/cli-config@0.2.6
  - @vercel/backends@7.0.4
  - @vercel/python@13.0.3
  - @vercel/container@7.0.3
  - @vercel/elysia@7.0.3
  - @vercel/express@7.0.4
  - @vercel/fastify@7.0.3
  - @vercel/go@10.1.1
  - @vercel/h3@7.0.3
  - @vercel/hono@7.0.3
  - @vercel/hydrogen@8.0.3
  - @vercel/koa@7.0.3
  - @vercel/nestjs@7.0.3
  - @vercel/next@11.0.4
  - @vercel/node@12.0.3
  - @vercel/redwood@9.0.3
  - @vercel/remix-builder@12.0.3
  - @vercel/ruby@9.0.3
  - @vercel/rust@8.0.3
  - @vercel/static-build@9.0.3
  - @vercel/cli-auth@0.3.7

## 59.14.0

### Minor Changes

- a2ad023: Add `vercel flags entities create` to create entities and attributes with schema validation.
- 4766ac4: Add `vercel flags entities ls` to list the entity schema used for flag targeting, including JSON output and setup guidance for projects that do not yet use Flags.
- 98b4ea3: Add `vercel flags entities rm` with confirmation and reference checks across active and archived flags and segments.
- e6f1378: Add `vercel flags entities update` to edit entity labels and attributes. Removing or retyping an attribute is blocked while flags or segments still reference it.

### Patch Changes

- 7f78bd1: Prevent lazily generated service configuration from duplicating framework root routes during build output assembly.

## 59.13.1

### Patch Changes

- 664c7b7: Clarify rolling-release errors when no linked project is found by documenting the `--project` alternative.

## 59.13.0

### Minor Changes

- e28f9b6: Reshape `vercel ai-gateway budgets` defaults management around a `--default` flag, and deprecate the nested `budgets defaults` group:

  - `vercel ai-gateway budgets set <scope> --default --limit <amount>` sets the scope's default budget (applied to project/api-key/user resources without their own budget), replacing `budgets defaults set <scope>`. `budgets rm <scope> --default` and `budgets inspect <scope> --default` likewise replace `budgets defaults remove` and the defaults inspection gap.
  - `vercel ai-gateway budgets ls --scope-type <scope>` filters the list to one budget scope (team, project, user, or api-key), and `budgets ls --defaults` lists the team's default budget policy. `--scope-type` composes with `--defaults`.
  - `vercel ai-gateway budgets defaults ...` keeps working but is hidden from help and prints a deprecation warning pointing at the replacement flags.
  - `vercel ai-gateway api-keys create` now prefers `--limit` for the key's budget; `--budget` is deprecated but still accepted.

  Two behavior notes: removing a default that does not exist now errors (`No user budget default set.`) instead of reporting success, and setting a default without `--refresh-period` omits the field so the server preserves the scope's existing cadence (a new scope still defaults to monthly).

- 80f7cd1: Add JSON output to `vercel project inspect`.

### Patch Changes

- 2019325: `vercel ai-gateway setup` is the new canonical name for coding-agent setup. `vercel ai-gateway coding-agents setup` continues to work as an alias, and existing managed shell blocks written under the old name are still recognized as configured.
- 2019325: Add Aider support to `vercel ai-gateway setup`. Writes the gateway base URL and an `openai/`-prefixed default model to `~/.aider.conf.yml`, plus model metadata/settings generated from the gateway catalogue so prefixed ids resolve with real context windows and diff edits. The key stays in the shell environment as the aider-specific `AIDER_OPENAI_API_KEY`.
- 2019325: Add a "use existing key" option to the `vercel ai-gateway setup` interview, so an existing AI Gateway API key can be pasted interactively instead of passing `--key`
- 2019325: `ai-gateway setup` now sources the models it writes from the AI Gateway leaderboard instead of a hardcoded snapshot. OpenClaw's provider gets the current top 10 by spend, and OpenClaw, Cline, and Hermes default to the top-ranked model. Models you added to OpenClaw's list by hand are preserved, and setup falls back to the built-in list if the lookup fails.
- 2019325: Add Continue CLI support to `vercel ai-gateway setup`. Writes a shortlist of the gateway's most-used models (leaderboard spend order, so `cn` launches on the current leader) into `~/.continue/config.yaml`, with the key referenced through Continue's secrets syntax, and stamps the onboarding marker so an interactive `cn` does not rewrite the config.
- 2019325: Add GitHub Copilot CLI support to `vercel ai-gateway setup`. Copilot's BYOK mode is configured entirely through the shell environment: `COPILOT_PROVIDER_BASE_URL` points at the gateway, `COPILOT_PROVIDER_API_KEY` carries the key, and `COPILOT_MODEL` selects the default gateway model. No config file is written.
- 2019325: Add Crush support to `vercel ai-gateway setup`. Writes `providers.vercel` into `~/.config/crush/crush.json` with an `$AI_GATEWAY_API_KEY` reference Crush resolves itself, so the key stays out of the file, and pins the large/small model roles to gateway models.
- 2019325: Add Deep Agents CLI support to `vercel ai-gateway setup`. Writes a `vercel-ai-gateway` provider into `~/.deepagents/config.toml` with `api_key_env` naming `AI_GATEWAY_API_KEY`, a /model switcher shortlist in leaderboard spend order (the leader becomes the default), and per-model profile tables carrying display names and token limits.
- 2019325: Add DeepSeek Harness support to `vercel ai-gateway setup`. Writes an `llm-pi-ai` section to `$DSH_HOME/settings.yaml` naming `AI_GATEWAY_API_KEY` as the key env var, plus a model shortlist that leads with the newest DeepSeek models and follows with the gateway leaderboard's most-used models, replacing pi-ai's full catalogue as the picker.
- 2019325: Add Factory Droid support to `vercel ai-gateway setup`. Writes BYOK `customModels` entries into `~/.factory/settings.json` referencing `AI_GATEWAY_API_KEY` through Droid's env-reference syntax. The picker is a shortlist of the top gateway models ranked by leaderboard spend, capped at 10.
- 2019325: Add ZCode to `vercel ai-gateway setup`
- 2019325: Add ForgeCode support to `vercel ai-gateway setup`. Writes a gateway `[[providers]]` entry and `[session]` defaults into `~/.forge/.forge.toml`, and stores the key in the sibling `.credentials.json` created `0600` — the only key source Forge 2.13+ reads — with `api_key_vars` kept for older releases.
- 2019325: Add fx support to `vercel ai-gateway setup`. Exports the AI Gateway key as `AI_GATEWAY_API_KEY` so it stays out of the profile, and pins `credential_source` in `~/.fx/settings.json` to that key so it is used ahead of a stored `fx login` session.
- 2019325: Add Goose support to `vercel ai-gateway setup`. Writes a declarative provider JSON into `~/.config/goose/custom_providers/` that shadows Goose's built-in vercel_ai_gateway definition, pointing it at the gateway with the key resolved from `AI_GATEWAY_API_KEY`, and sets the default provider/model in `config.yaml`. Model entries carry context sizes from the gateway catalogue.
- 2019325: Add gptme support to `vercel ai-gateway setup`. Upserts a `vercel-ai-gateway` entry into the `[[providers]]` array of `~/.config/gptme/config.toml` with `api_key_env` naming `AI_GATEWAY_API_KEY`, so the key stays in the shell environment, and points `[models].default` at the gateway default model.
- 2019325: Add Grok Build support to `vercel ai-gateway setup`. Writes `~/.grok/config.toml` (honoring `$GROK_HOME`) with `endpoints.models_base_url` pointed at the gateway and a default model entry whose `env_key` references `AI_GATEWAY_API_KEY`, so the key stays in the shell environment.
- 2019325: Add Junie CLI support to `vercel ai-gateway setup`. Writes a stable `vercel-ai-gateway` profile pinned to the leaderboard's top model, plus one profile per shortlisted gateway model (leaderboard spend order), into `$JUNIE_HOME/models/` (default `~/.junie`), each with an env reference to `AI_GATEWAY_API_KEY` resolved when the profile loads.
- 2019325: Add Kimi CLI support to `vercel ai-gateway setup`. Writes a gateway provider and a `[models]` shortlist into `$KIMI_SHARE_DIR/config.toml` (default `~/.kimi`, created `0600` since Kimi requires a literal `api_key`): Moonshot's newest models first, then the gateway leaderboard's most-used, with `default_model` preferring `moonshotai/kimi-k3`.
- 2019325: Add omp agent to `vercel ai-gateway setup` via its native vercel-ai-gateway provider
- 2019325: Add OpenHands support to `vercel ai-gateway setup`. Writes a minimal `llm` block into `~/.openhands/agent_settings.json` pointing at the gateway with an `openai/`-prefixed model id, repoints an existing condenser LLM the same way, and fills the per-token cost fields for the pinned model from the gateway catalogue.
- 2019325: Add Qwen Code support to `vercel ai-gateway setup`. Writes `modelProviders.openai` entries in `~/.qwen/settings.json`, each with an `envKey` reference to `AI_GATEWAY_API_KEY` so the key never lands in the file. The entries are a shortlist: the newest Qwen models first, then the gateway's most-used models from the leaderboard.
- 2019325: Add Mistral Vibe support to `vercel ai-gateway setup`. Writes the gateway provider and an unaliased `[[models]]` shortlist into `$VIBE_HOME/config.toml` (default `~/.vibe`) — Mistral's top models first, then the leaderboard's most-used — with `api_key_env_var` keeping the key in the shell environment and `active_model` pinned to the leading Mistral model.
- 2019325: Add Zed support to `vercel ai-gateway setup`. Configures Zed's first-party `vercel_ai_gateway` provider in its JSONC `settings.json` (comment-preserving merge), points it at the gateway's coding-agent endpoint, sets the Agent Panel default model, and exports `VERCEL_AI_GATEWAY_API_KEY` from the shell so the key stays out of the settings file.

## 59.12.1

### Patch Changes

- e0249a5: Replace the computed inherited-budgets notice on `vc ai-gateway api-keys create` with static text, removing the post-create budget-list requests that could hang key creation on large teams.

## 59.12.0

### Minor Changes

- 1ec44db: Add `vercel firewall alerts list` / `inspect` and `vercel firewall persistent-actions list` / `inspect` for DDoS episodes and persistent WAF actions against client IPs.
- 1bc42b6: `vercel firewall overview` now reports the last day of activity beneath the configuration block: traffic by action, the busiest rules, and alerts raised in the same window. Accounts without Observability Plus continue to get the configuration block on its own.
- 1bc42b6: `vercel firewall status --json` now reports the request pipeline as data: `requestFlow`, the stages a request passes through in order, matching the dashboard's firewall diagram — including its grouping, its per-stage descriptions, and the routing stages a request reaches when nothing blocks it — and `bypasses`, giving the system and custom bypass kinds with the stages each one skips.

  Each stage separates static topology (`order`, `group`, `label`, `description`, `configurable`, `skippableBy`) from this project's configuration (`state`, `count`, `action`, `rulesets`, `skippedBy`), so `skippedBy` reports what a project's bypasses actually skip rather than what could skip the stage. A system bypass the plan cannot read is reported as `state: "unknown"` with no count, instead of being indistinguishable from no bypasses at all.

  `overview --json` gains `activityUnavailable`, which names a plan-gated activity window that previously appeared only as null fields. Its traffic rows move from `rules` to `topRules`, so the key does not collide with the rule counts `status --json` reports under `rules`, and each entry in `series` drops the `total` that `stats` already reports for the same action.

- 1bc42b6: Add `vercel firewall status`, showing firewall configuration in execution order — bypass, system mitigations, attack mode, IP blocks, rules, and managed rulesets. `--json` additionally reports the pipeline as ordered data and a `bypassUnavailable` field explaining why `bypass` is `null`. `firewall overview` now renders the same block, so it reports managed rulesets too, and its rows use the shared aligned-label layout.
- e1fb368: Add `vercel storage` — a provider-neutral surface for connecting storage resources to projects.

  `vercel storage connect|status|update|disconnect <store>` takes the same resource identifier (store name or ID) for Vercel Blob, Marketplace resources, and the other first-party stores. `--auth oidc` is the default, so the CLI opts in to the OIDC credential path instead of leaving it behind an undocumented request header; static credentials require an explicit `--add-rw-token`. Every mutating subcommand prints the exact environment-variable change set before it applies anything, in text or JSON, and `--dry-run` stops there. `disconnect` removes environment variables from the project, so it has no `--yes` and always requires interactive confirmation; non-interactive contexts (CI, scripts, or agents) get an `action_required` payload with reason `interactive_confirmation_required` and can only `--dry-run`.

- 38a4acd: Use a vlt-based importer for release-pinned Builders in native CLI installations, storing materialized installations in the platform cache directory.

### Patch Changes

- a919cc2: Fetch traces through the Observability Query Engine.
- 7411247: Move `vercel alerts rules` to the public alert-rules API and add scope, schema, pagination, and output support.
- ef5c9f7: Use the new Observability metrics API by default, surface its rate limits without retrying, and add `FF_LEGACY_METRICS=1` to restore the legacy metrics behavior.
- b174f14: Raise the client-side `maxDuration` validation limit to 3600 seconds.
- 1bc42b6: `vercel firewall overview` now scopes its alerts request to the window it reports, instead of taking the newest 100 alert groups and silently dropping the rest — on a project with frequent bot alerts that could push mitigated attacks out of the summary entirely. It also lists an attack that began before the window and is still running, which was counted but not shown.
- 1bc42b6: `vercel firewall overview` now reports permission denials and timeouts distinctly instead of as generic API failures, matching `firewall status`, and only suggests re-running when a retry could succeed.
- 1bc42b6: `vercel firewall` now recognises Security+ enabled on a single project, not just team-wide. Projects carrying it themselves were told OWASP required an upgrade they had already bought, and `firewall status --json` reported `requiresUpgrade` for them.

  `firewall overview` also counts a DDoS episode reported only by the alerts API, which is where Security+ accounts receive them.

- 38a4acd: Flip the PR binary `current-sha` pointer after the first platform uploads, report the installed Git commit separately from the binary checksum, and tell `vercel version use pr/N` when this SHA exists but this platform is not ready yet.
- 2d541b2: Close unconsumed WebSocket upgrade connections in Next.js local development.
- Updated dependencies [b174f14]
- Updated dependencies [1df8ab8]
- Updated dependencies [38a4acd]
  - @vercel/build-utils@14.9.2
  - @vercel/go@10.1.0
  - @vercel/cli-config@0.2.5
  - @vercel/static-build@9.0.2
  - @vercel/backends@7.0.3
  - @vercel/container@7.0.2
  - @vercel/elysia@7.0.2
  - @vercel/express@7.0.3
  - @vercel/fastify@7.0.2
  - @vercel/h3@7.0.2
  - @vercel/hono@7.0.2
  - @vercel/hydrogen@8.0.2
  - @vercel/koa@7.0.2
  - @vercel/nestjs@7.0.2
  - @vercel/next@11.0.3
  - @vercel/node@12.0.2
  - @vercel/python@13.0.2
  - @vercel/redwood@9.0.2
  - @vercel/remix-builder@12.0.2
  - @vercel/ruby@9.0.2
  - @vercel/rust@8.0.2
  - @vercel/cli-auth@0.3.6

## 59.11.7

### Patch Changes

- 1109c9e: Update CLI command behavior.

## 59.11.6

### Patch Changes

- f5fd254: Stage native binary dependencies with `pnpm deploy --frozen-lockfile` (hoisted layout) and prune the tree to what the CLI's non-builder runtime dependencies can reach, instead of a handwritten, flattened allowlist. The binary now ships exactly the versions in `pnpm-lock.yaml`, nested dependency versions are preserved (fixes `vercel sandbox` loading `lru-cache@6` instead of `lru-cache@10`), and platform-specific optional dependencies are resolved for the `--target` platform. Staging happens outside the repository so pkg cannot follow stray requires into workspace `node_modules`, and dependency test files are excluded from the snapshot. The binary smoke test accepts the usage exit code `2` that most `--help` commands return.
- e492148: Correct metrics help examples for the v1 catalog and use a rolling pageview time range.
- f5fd254: On non-native CLI, resolve URL-pinned builders from CLI dependencies when a cached `.vercel/builders` copy does not match the pin, instead of npm-installing the preview tarball. Publish preview tarballs at flat filenames (e.g. `vercel-node.tgz`) so yarn 1 and pnpm 8 can both install them. Preview pack also hoists nested registry deps of those tarball pins onto the parent (e.g. `js-yaml` from `@vercel/python-analysis`) because yarn 1 does not install them.

## 59.11.5

### Patch Changes

- ffe0cab: Fix `vercel flags split` and `vercel flags rules add` help examples to use `false`/`true` variant values, and treat `flags` / `@flags-sdk/vercel` as notable dependencies in `vercel skills`.

## 59.11.4

### Patch Changes

- a3c4302: Clarify `--trigger-branch` help on `vercel connect create` and `vercel connect attach`. The flag targets a git branch's preview deployment; production is selected by omitting the flag, not by passing `production` as a branch name.
- 2c5ed83: Fix `firewall overview` failing on plans without IP Bypass. The command no longer errors when the bypass endpoint is unavailable, and reports system mitigation status from the project rather than the plan-gated bypass API. With `--json`, a `bypassUnavailable` field now explains why `bypass` is `null`.
- aae0a62: Reduce `vercel deploy` startup time by lazy-loading modules that are only needed for first-time project setup, `--dry` output, and experimental services detection (`@vercel/frameworks`, `@vercel/fs-detectors`, the `vercel.json` schema validator, and `vercel env pull`).

## 59.11.3

### Patch Changes

- 36a6a4e: Only list internal trace sampling rules with `vercel traces config ls`.
- Updated dependencies [1817491]
  - @vercel/build-utils@14.9.1
  - @vercel/backends@7.0.2
  - @vercel/container@7.0.1
  - @vercel/elysia@7.0.1
  - @vercel/express@7.0.2
  - @vercel/fastify@7.0.1
  - @vercel/go@10.0.1
  - @vercel/h3@7.0.1
  - @vercel/hono@7.0.1
  - @vercel/hydrogen@8.0.1
  - @vercel/koa@7.0.1
  - @vercel/nestjs@7.0.1
  - @vercel/next@11.0.2
  - @vercel/node@12.0.1
  - @vercel/python@13.0.1
  - @vercel/redwood@9.0.1
  - @vercel/remix-builder@12.0.1
  - @vercel/ruby@9.0.1
  - @vercel/rust@8.0.1
  - @vercel/static-build@9.0.1

## 59.11.2

### Patch Changes

- ac6a489: Fix `vercel build` on Windows for nested static App Router routes (`NEXT_MISSING_LAMBDA`). Lambda keys from `getServerlessPages` now use posix separators so routes like `/a/b` look up correctly.
- 5a11891: Skip the "Did you mean to deploy the subdirectory" warning when the current directory is already linked via `.vercel/project.json` or a matching project in `.vercel/repo.json`, so commands like `vc ai-gateway` are not flagged just because a matching folder exists.
- Updated dependencies [1453e3a]
- Updated dependencies [ac6a489]
  - @vercel/backends@7.0.1
  - @vercel/next@11.0.1
  - @vercel/static-build@9.0.0
  - @vercel/express@7.0.1

## 59.11.1

### Patch Changes

- 66ecd0e: Prefix each build-output line with a service tag during multi-service builds. Because each service now builds in its own forked worker with piped stdout/stderr, the CLI reads and tags every line the build produces — including output from subprocesses the builder spawns (e.g. `next build`) — with `[vc:service:<name>]`. The Vercel build-container strips this tag and uses it to attribute each build log line to a service. Single-project builds are unaffected.
- Updated dependencies [392c759]
  - @vercel/build-utils@14.9.0
  - @vercel/static-build@9.0.0
  - @vercel/backends@7.0.0
  - @vercel/container@7.0.0
  - @vercel/elysia@7.0.0
  - @vercel/express@7.0.0
  - @vercel/fastify@7.0.0
  - @vercel/go@10.0.0
  - @vercel/h3@7.0.0
  - @vercel/hono@7.0.0
  - @vercel/hydrogen@8.0.0
  - @vercel/koa@7.0.0
  - @vercel/nestjs@7.0.0
  - @vercel/next@11.0.0
  - @vercel/node@12.0.0
  - @vercel/python@13.0.0
  - @vercel/redwood@9.0.0
  - @vercel/remix-builder@12.0.0
  - @vercel/ruby@9.0.0
  - @vercel/rust@8.0.0

## 59.11.0

### Minor Changes

- a652a99: Propagate top-level `schedules` from vercel.json into the Build Output API `config.json` during `vercel build`, and validate the property against the schedules schema

### Patch Changes

- daf77cd: Resolve `--scope` for teams that the user can access without a direct membership.
- Updated dependencies [45738e7]
- Updated dependencies [a652a99]
- Updated dependencies [8b2cdbb]
  - @vercel/next@10.0.0
  - @vercel/build-utils@14.8.0
  - @vercel/backends@6.0.0
  - @vercel/container@6.0.0
  - @vercel/elysia@6.0.0
  - @vercel/express@6.0.0
  - @vercel/fastify@6.0.0
  - @vercel/go@9.0.0
  - @vercel/h3@6.0.0
  - @vercel/hono@6.0.0
  - @vercel/hydrogen@7.0.0
  - @vercel/koa@6.0.0
  - @vercel/nestjs@6.0.0
  - @vercel/node@11.0.0
  - @vercel/python@12.0.0
  - @vercel/redwood@8.0.0
  - @vercel/remix-builder@11.0.0
  - @vercel/ruby@8.0.0
  - @vercel/rust@7.0.0
  - @vercel/static-build@8.0.0

## 59.10.0

### Minor Changes

- 1758dcc: Run multi-service builds in parallel behind `VERCEL_EXPERIMENTAL_BUILD_CONCURRENCY`. The default of 1 preserves fully-sequential behavior; values above 1 (an integer, a percentage of available parallelism, or `auto`) run fork-eligible service builds concurrently, grouped by install scope so package-manager installs never race.

### Patch Changes

- b107e95: Add `vercel connect contacts add` to register phone contacts for Connect connectors.
- 5434ad6: Accept ISO 8601 date/time input in `vercel flags rules` and segment rules for Timestamp attributes. Input needs a full date and time; without a timezone, the machine's timezone applies.
- 9f6868e: Add `flags use-targeting` to enable rules, keeping the current fallthrough unless `--default-variant` replaces it.
- 0d356fa: Centralize CLI version and install context so `vc version` describes installer, native, and package-manager installs with the same language. When the package manager is unknown, `vc version` says npm is assumed. `vc upgrade --disable-binary` now fails on the native CLI instead of writing a no-op config change.
- Updated dependencies [1e2ac0d]
- Updated dependencies [26b891e]
- Updated dependencies [37ff9da]
  - @vercel/next@9.0.0
  - @vercel/build-utils@14.7.0
  - @vercel/backends@5.0.0
  - @vercel/container@5.0.0
  - @vercel/elysia@5.0.0
  - @vercel/express@5.0.0
  - @vercel/fastify@5.0.0
  - @vercel/go@8.0.0
  - @vercel/h3@5.0.0
  - @vercel/hono@5.0.0
  - @vercel/hydrogen@6.0.0
  - @vercel/koa@5.0.0
  - @vercel/nestjs@5.0.0
  - @vercel/node@10.0.0
  - @vercel/python@11.0.0
  - @vercel/redwood@7.0.0
  - @vercel/remix-builder@10.0.0
  - @vercel/ruby@7.0.0
  - @vercel/rust@6.0.0
  - @vercel/static-build@7.0.0

## 59.9.1

### Patch Changes

- aad9541: Run on-disk JavaScript workers with a lazily resolved system Node.js executable in native CLI installations, and install the matching Build Utils preview tarball for dynamically installed Builders.
- be09801: Added the Vercel Connect guide to `vercel connect --help` and its subcommands.
- Updated dependencies [aad9541]
  - @vercel/backends@4.0.1
  - @vercel/build-utils@14.6.1
  - @vercel/node@9.0.1
  - @vercel/container@4.0.1
  - @vercel/elysia@4.0.1
  - @vercel/express@4.0.1
  - @vercel/fastify@4.0.1
  - @vercel/go@7.0.1
  - @vercel/h3@4.0.1
  - @vercel/hono@4.0.1
  - @vercel/hydrogen@5.0.1
  - @vercel/koa@4.0.1
  - @vercel/nestjs@4.0.1
  - @vercel/next@8.0.1
  - @vercel/python@10.0.1
  - @vercel/redwood@6.0.1
  - @vercel/remix-builder@9.0.1
  - @vercel/ruby@6.0.1
  - @vercel/rust@5.0.1
  - @vercel/static-build@6.0.1

## 59.9.0

### Minor Changes

- 932dc46: Upgrade the bundled Sandbox CLI from 4.0.0 to 4.1.0, adding multi-region support (`--region`/`--failover-regions`) to `vercel sandbox`.

## 59.8.0

### Minor Changes

- e82de48: Add strict function affinity configuration and serialize it into function outputs.

### Patch Changes

- 3f8b380: Embed stock Node in the native CLI binary instead of the pruned custom runtime, which could segfault (for example `vercel sandbox ls`).
- 92f56d0: Remove stale OAuth app command references from CLI help and agent skill documentation.
- Updated dependencies [e82de48]
  - @vercel/build-utils@14.6.0
  - @vercel/static-build@6.0.0
  - @vercel/backends@4.0.0
  - @vercel/container@4.0.0
  - @vercel/elysia@4.0.0
  - @vercel/express@4.0.0
  - @vercel/fastify@4.0.0
  - @vercel/go@7.0.0
  - @vercel/h3@4.0.0
  - @vercel/hono@4.0.0
  - @vercel/hydrogen@5.0.0
  - @vercel/koa@4.0.0
  - @vercel/nestjs@4.0.0
  - @vercel/next@8.0.0
  - @vercel/node@9.0.0
  - @vercel/python@10.0.0
  - @vercel/redwood@6.0.0
  - @vercel/remix-builder@9.0.0
  - @vercel/ruby@6.0.0
  - @vercel/rust@5.0.0

## 59.7.0

### Minor Changes

- f42a78a: Serve a shared Runtime Cache from `vercel dev`. Every service, sidecar, function, and framework dev command is pointed at one in-memory store owned by the dev server, so a value written by one process is readable by the others the way it is in a deployment. Previously each process fell back to its own in-process cache and cross-service reads always missed. A `RUNTIME_CACHE_ENDPOINT` you set yourself still takes precedence.
- b9339d3: Derive monorepo-aware default build commands for services

  Projects that define `services` in `vercel.json` took a build path that bypassed
  monorepo default settings entirely, so a service in a Turborepo/Nx workspace fell
  through to its leaf `package.json` `build` script instead of running through the
  monorepo task graph and build cache — unlike the equivalent non-services project.

  Each configured service without an explicit `buildCommand` now gets a default
  derived from its own `root` (e.g. `turbo run build`). Explicit
  `services.<name>.buildCommand` values, service roots with a `vercel-build`
  script, services on a non-JavaScript runtime (Python, Go, Rust, Ruby,
  container), and repos without a detected monorepo manager are all left
  untouched. Gated behind `VERCEL_BUILD_MONOREPO_SUPPORT`.

### Patch Changes

- b612eaa: `connect create <server-url>` auto-picks the connection method the API resolved for that URL instead of re-asking through the target and method choosers.
- Updated dependencies [f42a78a]
- Updated dependencies [a4a3c28]
  - @vercel/container@3.0.2
  - @vercel/python@9.2.0
  - @vercel/backends@3.0.3
  - @vercel/elysia@3.0.3
  - @vercel/express@3.0.3
  - @vercel/fastify@3.0.3
  - @vercel/h3@3.0.3
  - @vercel/hono@3.0.3
  - @vercel/hydrogen@4.0.3
  - @vercel/koa@3.0.3
  - @vercel/nestjs@3.0.3
  - @vercel/node@8.1.2
  - @vercel/redwood@5.0.3
  - @vercel/remix-builder@8.0.3
  - @vercel/static-build@5.0.3

## 59.6.4

### Patch Changes

- Updated dependencies [d9dca36]
- Updated dependencies [697834c]
  - @vercel/python@9.1.0

## 59.6.3

### Patch Changes

- Updated dependencies [a443e57]
  - @vercel/build-utils@14.5.1
  - @vercel/backends@3.0.2
  - @vercel/container@3.0.1
  - @vercel/elysia@3.0.2
  - @vercel/express@3.0.2
  - @vercel/fastify@3.0.2
  - @vercel/go@6.0.1
  - @vercel/h3@3.0.2
  - @vercel/hono@3.0.2
  - @vercel/hydrogen@4.0.2
  - @vercel/koa@3.0.2
  - @vercel/nestjs@3.0.2
  - @vercel/next@7.0.1
  - @vercel/node@8.1.1
  - @vercel/python@9.0.1
  - @vercel/redwood@5.0.2
  - @vercel/remix-builder@8.0.2
  - @vercel/ruby@5.0.1
  - @vercel/rust@4.0.1
  - @vercel/static-build@5.0.2

## 59.6.2

### Patch Changes

- 7ab8f26: Split flag evaluation bucket variants into `variantId` and `variantValue`, and label evaluations that used the code default as `Default in Code`.
- 44be84d: Default `middleware.[jt]s` to the Node.js runtime for projects created on or after 2026-09-01, and warn that the edge runtime is deprecated.

  Outside of `vercel dev` the new default also requires `VERCEL_MIDDLEWARE_DEFAULT_RUNTIME_NODEJS=1`, which the platform sets during rollout. An explicit `export const config = { runtime: 'edge' }` keeps the edge runtime.

- 1240946: Recover `vcr login` from a stale macOS keychain entry ("The specified item already exists in the keychain. (-25299)") by logging out of the registry and retrying the login once.
- Updated dependencies [44be84d]
- Updated dependencies [2c363fd]
  - @vercel/node@8.1.0
  - @vercel/hydrogen@4.0.1
  - @vercel/redwood@5.0.1
  - @vercel/remix-builder@8.0.1
  - @vercel/static-build@5.0.1
  - @vercel/elysia@3.0.1
  - @vercel/express@3.0.1
  - @vercel/fastify@3.0.1
  - @vercel/h3@3.0.1
  - @vercel/hono@3.0.1
  - @vercel/koa@3.0.1
  - @vercel/nestjs@3.0.1
  - @vercel/python@9.0.0
  - @vercel/backends@3.0.1

## 59.6.1

### Patch Changes

- 90afd71: Expose the resolved rewrite destination as the request path observed by Node backend framework applications (express, hono, h3, koa, nestjs, fastify, elysia) and the unified backends builder, and warn affected backend projects about the behavior change.
- Updated dependencies [90afd71]
  - @vercel/build-utils@14.5.0
  - @vercel/backends@3.0.0
  - @vercel/express@3.0.0
  - @vercel/hono@3.0.0
  - @vercel/h3@3.0.0
  - @vercel/koa@3.0.0
  - @vercel/nestjs@3.0.0
  - @vercel/fastify@3.0.0
  - @vercel/elysia@3.0.0
  - @vercel/container@3.0.0
  - @vercel/go@6.0.0
  - @vercel/hydrogen@4.0.0
  - @vercel/next@7.0.0
  - @vercel/node@8.0.0
  - @vercel/python@9.0.0
  - @vercel/redwood@5.0.0
  - @vercel/remix-builder@8.0.0
  - @vercel/ruby@5.0.0
  - @vercel/rust@4.0.0
  - @vercel/static-build@5.0.0

## 59.6.0

### Minor Changes

- 12f795e: Add Config and Secret type controls, always send the resolved visibility, and provide target-aware storage guidance and credential-safety checks for Environment Variable commands.
- 512f13c: Apply `bulkRedirectsPath` redirects in `vercel dev`.

### Patch Changes

- 8fa3082: Extend `vercel ai-gateway budgets` to every budget scope: `set|remove` accept `user <email|username|id>` and `api-key <name|id>` alongside `team` and `project` (api-key writes go through the api-keys quota endpoint; `remove` archives the key's quota), `budgets inspect <scope> [name]` shows a single budget (including default-inherited ones), and `budgets list` shows member handles and API key names instead of raw scope ids. Default budgets are surfaced during CRUD: `budgets remove` names what takes over (the scope's default, or no spend cap), `budgets defaults set|remove` state which resources they affect, and `api-keys create` without `--budget` lists the caps a new key still counts toward. Also fixes `budgets defaults set` resetting the refresh period when re-run with only `--limit`, and requires `--yes` for removals when stdin is not a TTY.
- 8fa3082: Surface the AI Gateway user budget default in the CLI: `budgets defaults set|list|remove` accept the `user` scope (a per-member spend limit applied to every team member without their own budget), the `budgets ls` footer names an active user default, and `api-keys create` counts it among the caps a new key inherits.
- c779cf9: Recommend connecting Git after deploying an unlinked Project from a supported local repository, without hiding other useful next actions.
- bb1c04f: Print full Markdown for recent and searched changelog entries.
- 06d6b8c: `vc build` output validation now understands the `services/<name>/` layout. A services-only build no longer false-warns about missing `functions`/`static` output, and each service's `config.json` and deployable output are validated the same way as the top-level Build Output API directory.
- 5ba8c6c: Run e2e services tests against vc dev also
- 48841e1: Fix framework detection and persistence for temporary deployments.
- e5b0363: Run each builder's `build()` in a forked child process during `vercel build`. This isolates each build's stdout/stderr and environment, so build output can be captured (and later attributed per service), and lays the groundwork for parallel builds. Builders that can't cross a process boundary — the built-in `@vercel/static`, and builds that register a build callback — continue to run in-process.
- 109b908: Add shared detection, validation, and fatal-output foundations for Config and Secret Environment Variables.
- c8cdaf1: Add compute and functions flags to `vercel project update`: `--fluid-compute`, `--function-cpu`, `--sandbox-region`, `--build-machine`, `--elastic-concurrency`, and `--node-version`. Paid-plan settings are checked against the resolved project only when their value changes. Lower-risk updates support `--yes` in TTY and non-TTY modes, while settings that may affect charges always require interactive confirmation. Resource configuration updates send only changed fields so the API can preserve or normalize related settings, and elastic build machine selection is detected and reported correctly.
- b4ada76: Remove the post-deploy Claude plugin tip, which spawned `claude plugins list` and fetched the latest plugin version over the network after every deploy, adding ~200ms
- 359a57c: Mark the Rust framework as stable. Detection stays keyed on `src/main.rs` so `api/**/*.rs` function projects (which declare a `[[bin]]` per handler) remain framework-less and build zero-config; `[[bin]]`-only servers and cargo workspaces are supported by setting the Rust preset manually. Projects with an explicit output directory (e.g. wasm frontends built with Trunk) keep the static-build path instead of the Rust runtime, while preserving `api/**/*.rs` functions, and committed prebuilt output is served directly when no build command is configured.
- 2e6e65a: Clarify target-aware Config and Secret behavior across Environment Variable list, pull, remove, and run commands.
- Updated dependencies [f880ce2]
- Updated dependencies [1c3e6e9]
- Updated dependencies [a341730]
- Updated dependencies [359a57c]
- Updated dependencies [e5b0363]
  - @vercel/go@5.0.1
  - @vercel/node@7.0.1
  - @vercel/python@8.1.0
  - @vercel/rust@3.0.1
  - @vercel/build-utils@14.4.1
  - @vercel/static-build@4.0.1
  - @vercel/elysia@2.0.1
  - @vercel/express@2.0.1
  - @vercel/fastify@2.0.1
  - @vercel/h3@2.0.1
  - @vercel/hono@2.0.1
  - @vercel/koa@2.0.1
  - @vercel/nestjs@2.0.1
  - @vercel/backends@2.0.1
  - @vercel/container@2.0.1
  - @vercel/hydrogen@3.0.1
  - @vercel/next@6.0.1
  - @vercel/redwood@4.0.1
  - @vercel/remix-builder@7.0.1
  - @vercel/ruby@4.0.1

## 59.5.0

### Minor Changes

- 4b50862: Add `vercel traces config ls`, which lists the trace sampling rules for a project as a table of environment, path prefix, and percentage rate, along with the count against the ten-rule limit. A project with no rules prints an empty state and the command that adds one. `--json` prints the bare rows in the same vocabulary the command line uses, and non-interactive runs print an agent envelope with the project, a message, and suggested next commands. A bare `vercel traces config` prints the group help. The project comes from the linked directory, or from `--project` looked up in the scope `--scope` selects; both are resolved to ids before the request, so a team slug cannot silently read a same-named project in the personal account. A `--scope` that disagrees with the linked project is reported instead of applied. When the API refuses the request, a non-interactive run reports it on stdout with a machine-readable reason.
- 5ee0eac: Add `vercel traces config rm <environment> [requestPath]`, which removes trace sampling rules. A path prefix removes the one rule that carries it, `--default` removes only the rule that covers all paths, and neither removes every rule for that environment. `rm any` removes only the rules that apply to every environment, not every rule in the project. The command lists every rule it is about to remove and asks once to confirm. That answer is the only consent it takes: no flag stands in for it, so a session that cannot prompt — `--non-interactive`, an agent, or a caller with no TTY — is refused rather than left waiting. It fails without writing and reports which rules were at risk, along with the command to run by hand. The path prefix in that command is quoted, so a prefix carrying shell metacharacters cannot run as a second command when it is pasted into a shell. When nothing matches, the command fails and makes no write. Drain domains and ignore paths are read and written back untouched.
- d65e137: Add `vercel traces config set <environment> <rate> [requestPath]`, which adds or replaces one trace sampling rule without a confirmation prompt. The environment is `any`, `preview`, or `production`, and the rate is a whole percentage from 1 to 100; both are checked before the command calls the API. A rule is identified by its environment and path prefix, so running `set` again on the same pair replaces the rate and the success line reports the old rate, the new rate, and the rule count. Drain domains and ignore paths are read and written back untouched, as is every rule the command was not asked to change: only the rule being written is rebuilt from the command line, so a rate the CLI cannot spell — the API accepts any fraction, the command line whole percentages — is not rounded by an edit to a different rule. An eleventh rule is refused with an error that names the ten-rule limit.

### Patch Changes

- b83c139: Remove the beta wording from `vercel connect` ahead of general availability.
- f8add0a: Replace `prerenderClassification` on `Prerender` with `initialMetadata`.

  The platform consumes only the request-time compute mode and the HTML shell
  size, so the flattened four-field taxonomy (`routeType`, `response`,
  `compute`, `htmlSize`) is reduced to a single grouped field:

  ```ts
  initialMetadata?: {
    compute: 'blocking' | 'resuming' | 'static';
    htmlSize?: number;
  }
  ```

  The group is named `initialMetadata` because the values describe the
  deployment as it was built: revalidation can regenerate a route's output over
  the deployment's lifetime, so readers must treat them as initial values, not
  live state. `@vercel/next` reads `compute` and `htmlSize` off the v4
  prerender-manifest taxonomy and deliberately ignores `routeType` and
  `response`; the values are still carried unvalidated so a compute mode added
  by a future framework release cannot hard-fail a deploy, and they are still
  set only on the primary output of each prerender group. `htmlSize: 0` is a
  real size (a shell that postponed everything); `htmlSize` is absent when
  there is no HTML shell to measure (route handlers, Pages Router). Absence of
  the whole group remains legitimate (`notFoundRoutes`, Pages Router
  `fallback: false`, older frameworks).

- 803da2a: Restrict anonymous deployment credentials to the current user.
- Updated dependencies [90543c2]
- Updated dependencies [f8add0a]
  - @vercel/go@5.0.0
  - @vercel/build-utils@14.4.0
  - @vercel/next@6.0.0
  - @vercel/backends@2.0.0
  - @vercel/container@2.0.0
  - @vercel/elysia@2.0.0
  - @vercel/express@2.0.0
  - @vercel/fastify@2.0.0
  - @vercel/h3@2.0.0
  - @vercel/hono@2.0.0
  - @vercel/hydrogen@3.0.0
  - @vercel/koa@2.0.0
  - @vercel/nestjs@2.0.0
  - @vercel/node@7.0.0
  - @vercel/python@8.0.0
  - @vercel/redwood@4.0.0
  - @vercel/remix-builder@7.0.0
  - @vercel/ruby@4.0.0
  - @vercel/rust@3.0.0
  - @vercel/static-build@4.0.0

## 59.4.0

### Minor Changes

- ef9297e: Remove `--yes` from `vercel blob delete-store`. Deleting a Blob store cannot be undone, so it now always requires interactive confirmation and can no longer be run non-interactively (CI, scripts, or agents).
- c016930: Add SRV record support to `vercel dns update` via `--srv-priority`, `--srv-weight`, `--srv-port`, and `--srv-target`
- ddd4e85: Add project-level sandbox region support. `vercel project update` accepts `--sandbox-region` and `--sandbox-failover-regions`, and `vercel project inspect` prints a Sandbox section with the configured regions.
- 6eb5539: Add `vercel project resume` to restore production traffic for a paused project

### Patch Changes

- 0cefeea: Accept npm-selected Builders when a tarball (preview pack) pin fails to install. The fallback install already reported the version drift as allowed, but the tarball-pin check ignored that and failed the build with `preview-pack-mismatch`, so a recoverable install error became fatal.
- f31661a: Detect frameworks for unlinked zero-config projects when running `vercel dev --local`.
- 0b08df6: Canonicalized internal service contract ownership.
- 19c9259: Moved service topology detection to a private internal package. Service APIs previously exported by `@vercel/fs-detectors` are no longer available.
- bddd317: Fix the `vercel dev` file watcher ignoring anchored ignore patterns. Absolute paths from the watcher were passed to a filter that expects paths relative to the project root, so any pattern with a leading slash never matched. This left the default `/target` rule inert for Cargo projects, causing `vercel dev` to recursively watch the entire build directory, and silently ignored anchored entries such as `/dist` in a `.vercelignore`.
- 814e456: Add family-level `--help` examples for recently added commands: `dns update` and `dns inspect` in `vercel dns --help`, `domains renew` and `domains auto-renew` in `vercel domains --help`, and `project pause`, `project resume`, `project members add/remove`, `project observability`, `project web-analytics`, and `project speed-insights` in `vercel project --help`
- eea89b5: `vercel dns update` now confirms before overwriting a record and handles non-interactive/agent mode. Interactive runs prompt for confirmation (no `--yes` flag); when a prompt isn't possible (non-interactive, agent, or no TTY) the command refuses to act and emits a structured `agent-output` payload (`interactive_confirmation_required`) telling the caller a human must re-run it in a terminal. Local validation errors are likewise surfaced as parseable JSON in non-interactive mode instead of stderr-only text.
- 96448a9: Add `vercel domains auto-renew <domain> on|off` for registrar-managed domains, with structured JSON output (`--json`/`--format`) and structured errors when run in non-interactive/agentic mode
- fbc9a07: Add `vercel domains renew <domain>` for registrar-managed domains
- 8b48533: Add `vercel project members add` to add a member to a project by email, username, or user id with a role. The add requires interactive confirmation and is refused for agents and non-TTY pipes with a structured `confirmation_required` payload. Invalid team/project role combinations are translated into actionable guidance listing which project roles each team role can hold.
- 91d676b: Add `vercel project members remove` to remove a member from a project (resolves email/username/uid via the project members listing, with `--yes` to skip confirmation)
- f1a8015: Add `vercel project observability enable` and `vercel project observability disable` to toggle Observability Plus for a project. Both actions ask for confirmation first and emit an `action_required` payload in non-interactive or agent contexts.
- 3e60cd4: Always send config/secret `visibility` from `vercel env add` and `vercel env update`. Remove the `VERCEL_ENV_VAR_CONFIG_SECRET_UI` opt-in. Allow secrets in Development.
- b923215: Moved service-aware builder coordination to the internal CLI builder integration package.
- f57bde1: Add `vercel project speed-insights disable` to turn off Speed Insights. Disabling asks for confirmation and emits an `action_required` payload in non-interactive or agent contexts.
- 3946cae: Add `vercel project web-analytics disable` to turn off Web Analytics for a project. Enabling now asks for confirmation first; in non-interactive or agent contexts it emits an `action_required` payload instead of enabling silently. On Hobby the confirmation explains that Web Analytics is free with the limits documented at https://vercel.com/docs/analytics/limits-and-pricing, while Pro and Enterprise keep the paid-feature charges warning. Disabling also asks for confirmation and emits an `action_required` payload in non-interactive or agent contexts.
- Updated dependencies [0b08df6]
- Updated dependencies [cd6b038]
- Updated dependencies [d7b6ff5]
- Updated dependencies [0d71a61]
- Updated dependencies [96444ba]
  - @vercel/build-utils@14.3.0
  - @vercel/backends@1.0.0
  - @vercel/hydrogen@2.0.0
  - @vercel/next@5.0.0
  - @vercel/node@6.0.0
  - @vercel/python@7.0.0
  - @vercel/redwood@3.0.0
  - @vercel/remix-builder@6.0.0
  - @vercel/static-build@3.0.0
  - @vercel/container@1.0.0
  - @vercel/elysia@1.0.0
  - @vercel/express@1.0.0
  - @vercel/fastify@1.0.0
  - @vercel/go@4.0.0
  - @vercel/h3@1.0.0
  - @vercel/hono@1.0.0
  - @vercel/koa@1.0.0
  - @vercel/nestjs@1.0.0
  - @vercel/ruby@3.0.0
  - @vercel/rust@2.0.0

## 59.3.0

### Minor Changes

- ebc8fa4: Add `--bypass-all-settings` to `vercel ai-gateway api-keys create`. When passed, the key is created with the `bypassAll` metadata fact exempting it from all of the team's restrictions (ZDR-only models, the provider/model allowlist, and the HIPAA and disallow-prompt-training filters); the API only accepts it from team owners. Adds telemetry tracking for the new flag and surfaces it in `api-keys inspect`.
- 404207d: Add commands to view and search the Vercel changelog.

### Patch Changes

- aa64b5c: Fix domain order error code mapping: the registrar order API returns hyphenated error codes (`payment-failed` / `unexpected-error`), but the CLI compared underscored literals, making the "Your card was declined." branch unreachable for `domains buy` and `domains transfer-in`
- Updated dependencies [e340c58]
  - @vercel/build-utils@14.2.0
  - @vercel/node@5.10.2
  - @vercel/backends@0.8.39
  - @vercel/container@0.2.0
  - @vercel/elysia@0.1.116
  - @vercel/express@0.1.130
  - @vercel/fastify@0.1.119
  - @vercel/go@3.11.0
  - @vercel/h3@0.1.125
  - @vercel/hono@0.2.119
  - @vercel/hydrogen@1.4.2
  - @vercel/koa@0.1.99
  - @vercel/nestjs@0.2.120
  - @vercel/next@4.21.7
  - @vercel/python@6.58.0
  - @vercel/redwood@2.5.2
  - @vercel/remix-builder@5.9.5
  - @vercel/ruby@2.5.1
  - @vercel/rust@1.5.0
  - @vercel/static-build@2.12.8

## 59.2.1

### Patch Changes

- f497896: Keep `--prebuilt` `filePathMap` entries under default-ignored dependency/output directories (`node_modules`, `.next`, Yarn PnP, Python venv, Rust `target`) even when those paths are also listed in `.vercelignore`. Other ignore rules, including `.env*` secrets, are still applied.

## 59.2.0

### Minor Changes

- c2b4241: Add `vercel dns inspect <id>` to show a single DNS record in full
- cd7eb26: Add `vercel dns update <id>` to edit an existing DNS record in place
- 3e66683: Add an opt-in environment flag for routing metrics catalog and query requests through the Observability v1 API, announce the upcoming KQL-only filter syntax, and omit backend execution statistics from JSON output.
- 36cca20: Add `vercel project pause` to pause production traffic for a project
- 2ada476: Upgrade the bundled Sandbox CLI from 3.4.0 to 4.0.0, catching up 10 stable releases. Behavior changes that reach `vercel sandbox` users:

  - **`fork` now copies the source sandbox's environment variables.** 3.4.0 documented the opposite ("env vars are NOT copied and must be re-supplied via `--env`"); `Sandbox.fork()` now calls `POST /v2/sandboxes/:name/fork`, which copies env and image server-side (SDK 2.9.0, vercel/sandbox#259). Anything secret in a source sandbox propagates into forks by default. Flags passed to `fork` override the copied values.
  - **The default base image changes.** Sandboxes created without `--image` or `--runtime` previously used the `node24` runtime on Amazon Linux 2023; they now use `vercel/sandbox/universal`, based on Ubuntu with Node.js 24, Bun, Python 3.14, coding agents, and common development and debugging tools. `--runtime` is deprecated in favor of `--image` and existing `--runtime` calls keep working through the legacy v2 API. Pass `--image vercel/sandbox/node:24` for an Ubuntu-based equivalent of the old default.
  - **`sandbox list` renames the `RUNTIME` column to `RUNTIME/IMAGE`**, falling back to the image reference for image-based sandboxes (3.5.0, vercel/sandbox#253). This breaks anything parsing that output.
  - **`sandbox sh` is no longer deprecated** (3.4.1, vercel/sandbox#241).
  - **Default API call retries are reduced** (SDK 2.7.1, vercel/sandbox#254).
  - Transient authorization failures are retried after refreshing a stored access token (3.4.3, vercel/sandbox#247).
  - Help examples use the invoked app name, so `vercel sandbox --help` shows `vercel sandbox ...` rather than the standalone `sandbox ...` form that is not on PATH for Vercel CLI users (vercel/sandbox#269).

  The pin had been frozen at 3.4.0 since 2026-07-03 because the `update-sandbox` workflow that bumps it has never run, so `vercel sandbox` and a current standalone `sandbox` install booted different operating systems from an identical command.

### Patch Changes

- f5c1f28: Resolve comment projects and branches from local monorepo metadata.
- 7a3a2ef: Store native CLI versions and executable shims in the platform application-data directory instead of `~/.vercel`.
- 8dfabf1: Allow Next.js `after()` callbacks registered from WebSocket close handlers to run during `vc dev`.
- Updated dependencies [ac3120d]
- Updated dependencies [bd5f1a7]
- Updated dependencies [7a3a2ef]
- Updated dependencies [ed9797e]
  - @vercel/python-analysis@0.14.0
  - @vercel/python@6.58.0
  - @vercel/rust@1.5.0
  - @vercel/cli-config@0.2.4
  - @vercel/next@4.21.7
  - @vercel/static-build@2.12.7
  - @vercel/cli-auth@0.3.5
  - @vercel/node@5.10.1

## 59.1.4

### Patch Changes

- b8d7cd8: Fix `vercel comments` crashing in the native binary when rendering comment previews.

## 59.1.3

### Patch Changes

- 69955f8: Accept the npm-selected Builder version when a CLI-pinned version is unavailable.
- Updated dependencies [596868c]
  - @vercel/python@6.57.1

## 59.1.2

### Patch Changes

- 7e9fd02: Fixed `vc dev` failing with `ENOENT ... copyfile '/snapshot/...'` in the native binary when the devCommand triggers the Next.js dev WebSocket shim. The shim is now extracted from the SEA virtual filesystem with a read+write instead of `copyFileSync`, which does not support copying across the VFS boundary.
- 157cffa: Require `--temporary` for deployments without credentials.
- 7e9fd02: Organize files materialized for external processes through a declarative, versioned runtime asset manifest.

## 59.1.1

### Patch Changes

- e1aa02b: Native binary builds now embed a pinned `builders` manifest in the staged package.json. Previously the binary shipped without any `builders` pins, so `importBuilders` installed builders from npm `latest` instead of the versions the CLI was released with.

  The native binary now resolves Builders exclusively from the Builders directory (no fallback to CLI-bundled dependencies), and the directory is configurable via `VERCEL_BUILDERS_DIR` (default: `.vercel/builders` in the project). Builder installs respect project and user npm settings, including minimum release age. If npm rejects a CLI-pinned Builder version, the CLI warns and retries the original bare Builder spec so npm can select an allowed version.

- 20f1ba4: `vc security check --findings` lists every stored finding by paging the findings endpoint, instead of the first 100 samples.
- 36dead1: Publish PR binaries and workspace tarballs under immutable commit-scoped Blob paths.
- Updated dependencies [bded29c]
- Updated dependencies [a684b77]
  - @vercel/next@4.21.6
  - @vercel/python@6.57.0

## 59.1.0

### Minor Changes

- 90124c0: Add `vercel kms` (beta) for managing KMS issuers, signing keys, and project grants. Issuers can be listed, inspected, created, imported, renamed, and deleted; signing keys can be added, imported, activated, and revoked; and project grants can be added, updated, and removed.
- aad793c: List custom metrics and their observed attributes from the Observability API catalog and query them through the `/metrics/v1` API proxy, while preserving the existing schema and query paths for `vercel.*` metrics.

### Patch Changes

- c43803d: Use unit-aware default aggregations for custom metrics and human-readable values for all metrics.

## 59.0.1

### Patch Changes

- d5bac31: Standardize list pagination on `--limit` and `--next` while preserving existing pagination flags as compatibility aliases.
- 4f83283: Fix `vercel dev` failing with `PROXY_AND_BUILDS` for any project that configures `proxy` in `vercel.json`. The dev server synthesizes the proxy build into its in-memory config and then re-ran the authored-config validator over that derived plan, which rejected the pairing it had just created itself.
- 6673559: Offer to link the project inline when `vercel env pull` runs in an unlinked directory, then continue pulling environment variables in the same invocation.
- 98941c0: Move anonymous deployment orchestration out of the deploy command entrypoint.
- b4f09c1: Support selecting Bun 1.4.x as an explicit runtime and build-time package manager, including local Bun servers.
- Updated dependencies [de992e6]
- Updated dependencies [b4f09c1]
  - @vercel/python@6.57.0
  - @vercel/build-utils@14.1.1
  - @vercel/backends@0.8.38
  - @vercel/hydrogen@1.4.2
  - @vercel/next@4.21.5
  - @vercel/node@5.10.1
  - @vercel/redwood@2.5.2
  - @vercel/remix-builder@5.9.5
  - @vercel/static-build@2.12.7
  - @vercel/container@0.2.0
  - @vercel/elysia@0.1.115
  - @vercel/express@0.1.129
  - @vercel/fastify@0.1.118
  - @vercel/go@3.11.0
  - @vercel/h3@0.1.124
  - @vercel/hono@0.2.118
  - @vercel/koa@0.1.98
  - @vercel/nestjs@0.2.119
  - @vercel/ruby@2.5.1
  - @vercel/rust@1.4.2

## 59.0.0

### Major Changes

- d7760a7: Removed CLI purchase support for the deprecated SIEM add-on.

### Minor Changes

- d87479d: Advertise kebab-case names for the Custom Environment and Observability Plus add-ons while continuing to accept their camelCase aliases.
- a44c461: Add support for purchasing Observability Plus with `vercel buy addon observabilityPlus`.

### Patch Changes

- 466716e: Remove duplicate Blob command tests.
- 466716e: Remove duplicate and mutation-insensitive CLI command tests.
- 466716e: Remove ineffective and obsolete CLI integration test code.
- 9980fab: Remove duplicate CLI utility test equivalence classes.
- Updated dependencies [7ddf258]
- Updated dependencies [852e1a0]
- Updated dependencies [b517588]
  - @vercel/next@4.21.4
  - @vercel/build-utils@14.1.0
  - @vercel/node@5.10.0
  - @vercel/redwood@2.5.1
  - @vercel/rust@1.4.2
  - @vercel/static-build@2.12.6
  - @vercel/backends@0.8.37
  - @vercel/container@0.2.0
  - @vercel/elysia@0.1.114
  - @vercel/express@0.1.128
  - @vercel/fastify@0.1.117
  - @vercel/go@3.11.0
  - @vercel/h3@0.1.123
  - @vercel/hono@0.2.117
  - @vercel/hydrogen@1.4.1
  - @vercel/koa@0.1.97
  - @vercel/nestjs@0.2.118
  - @vercel/python@6.56.2
  - @vercel/remix-builder@5.9.4
  - @vercel/ruby@2.5.1

## 58.11.0

### Minor Changes

- 299d5cd: `vercel deploy` without credentials can create a temporary anonymous project and deploy prebuilt output to it, running `vercel build` locally first when needed. Interactive users confirm before the first deployment, while `--yes` skips the prompt and non-interactive use requires it until `.vercel/anonymous.json` records the temporary project. The anonymous credential is reused until it expires, and each deploy prints a claim URL to keep the deployment by signing in. When anonymous deployments are unavailable, the previous login behavior applies.
- 9daa87d: Add `vc security check` for reading the team security report from the terminal.

### Patch Changes

- 65ba1e0: Start linked deployments before project lookups finish without sending the repository root marker as the Root Directory.
- 1b8d228: Fix duplicated route tables for services built through the Build Output API.

## 58.10.0

### Minor Changes

- 3df8e01: Add `vercel blob put-image <file-or-url>`. The command runs an image through Vercel Image Optimization and stores only the optimized output in the Blob store, printing the resulting blob URL (or the full result with `--json`). It accepts a local file or a public http(s) URL as the source, with `--width` (required), `--quality` (default 75), and `--format` (jpeg/png/webp/avif, original preserved when omitted) controlling the transformation and `--pathname` (required) setting where the result is stored. The command warns when the optimizer kept the original image because the optimized output would have been larger. Requires OIDC credentials (`--oidc-token` + `--store-id`, or `VERCEL_OIDC_TOKEN` + `BLOB_STORE_ID`). Uses the new `putImage` method from `@vercel/blob` 2.8.0; the stored content type always comes from the optimizer output, so there is no `--content-type` flag.
- da6b94c: Support multiple middlewares in vc dev.

### Patch Changes

- e570d3c: Remove duplicate Blob command tests.
- cb76527: Remove ineffective and obsolete CLI integration test code.
- 7d1c33b: `vercel ai-gateway coding-agents setup` no longer treats Cline, Cursor, Hermes, Kilo Code, and OpenClaw as experimental. They now appear in the interactive agent picker, are pre-selected when detected, and are included by `--all` and by the detected-agents default, alongside Claude Code, Codex, OpenCode, and Pi. Selecting them explicitly with `--agent <id>` already worked and is unchanged.
- 4cc87f8: Emit `connect` as the telemetry command name for `vercel connect`, and track the previously-missing `create` service argument, `--name` and `--format`, plus all `token` arguments and options.
- 59d5225: The Cursor guidance in `ai-gateway coding-agents setup` points at the dedicated `/cursor/v1` gateway endpoint. Cursor's request format is rejected by the generic `/coding-agent/v1` surface; the dedicated endpoint normalizes it.
- Updated dependencies [7846a8c]
- Updated dependencies [962d043]
- Updated dependencies [15e0a8e]
  - @vercel/python@6.56.2
  - @vercel/rust@1.4.2

## 58.9.5

### Patch Changes

- 28a2dd0: Expose the resolved rewrite destination as the request path observed by containers, and warn affected container projects about the behavior change.
- 2fa7e02: Revert the linked deploy optimization that can send an invalid root directory.
- Updated dependencies [28a2dd0]
  - @vercel/container@0.2.0

## 58.9.4

### Patch Changes

- a7fc7e8: Expose the resolved rewrite destination as the request path observed by standalone Go servers, and warn affected Go projects about the behavior change.
- 22ce405: Do not prompt for a Git remote while gathering project link suggestions; offer "Switch Git remote" in the project picker instead when multiple remotes exist. Ask about connecting a detected Git repository before creating the project (default No).
- Updated dependencies [a7fc7e8]
- Updated dependencies [1b62f2c]
  - @vercel/go@3.11.0
  - @vercel/remix-builder@5.9.4
  - @vercel/static-build@2.12.5

## 58.9.3

### Patch Changes

- 4b22527: Improved `vercel upgrade` for native binary installs: the suggested update command now targets the correct install method instead of assuming a package manager, and self-updates are resilient to `/tmp` being on a different filesystem than the install directory.
- e62af7f: Point native binary installer and PR binary downloads at the production domain (api-frameworks.vercel.sh) instead of a branch preview URL.

## 58.9.2

### Patch Changes

- 33cdc9e: Remove CLI tests that do not execute production behavior.
- b971158: Materialize the Next.js `vc dev` WebSocket preload shim to `~/.vercel/runtime/<version>/` so child Node processes can `--require` it (including native SEA installs whose `/snapshot` paths are not visible to external Node).
- Updated dependencies [2da7809]
- Updated dependencies [a8fee66]
  - @vercel/backends@0.8.36
  - @vercel/build-utils@14.0.5
  - @vercel/cli-auth@0.3.4
  - @vercel/detect-agent@1.2.5
  - @vercel/go@3.10.5
  - @vercel/node@5.9.9
  - @vercel/remix-builder@5.9.3
  - @vercel/static-build@2.12.5
  - @vercel/python@6.56.1
  - @vercel/container@0.1.1
  - @vercel/elysia@0.1.113
  - @vercel/express@0.1.127
  - @vercel/fastify@0.1.116
  - @vercel/h3@0.1.122
  - @vercel/hono@0.2.116
  - @vercel/hydrogen@1.4.1
  - @vercel/koa@0.1.96
  - @vercel/nestjs@0.2.117
  - @vercel/next@4.21.3
  - @vercel/redwood@2.5.1
  - @vercel/ruby@2.5.1
  - @vercel/rust@1.4.1

## 58.9.1

### Patch Changes

- 73b3efd: Support app principal tokens in scope resolution via token introspection
- ce81015: Document and regression-test horizontal option uniformity across the Vercel CLI.
- 337f9ed: `vercel ai-gateway coding-agents setup` now points Cursor, Hermes, Kilo Code,
  and OpenClaw at the gateway's generic coding-agent surface,
  `https://ai-gateway.vercel.sh/coding-agent/v1`, instead of the generic
  `/v1` base URL. Claude Code and Codex keep their dedicated compatibility
  endpoints, and Cline, OpenCode, and Pi are unaffected because they use their
  native gateway providers rather than a base URL. This also fixes Cursor, whose
  previous base URL `https://ai-gateway.vercel.sh/v1/cursor` is not a route the
  gateway serves and returned a 404.
- 03b264b: Migrate domains REST API calls off `/v4/domains` to the current documented versions: `GET /v5/domains/:domain` (get domain), `GET /v5/domains/:domain/records` (list DNS records), `POST /v7/domains` (add domain), and `GET /v6/domains/:domain/config` (domain config). `vercel domains add` now sends `zone: true` explicitly, preserving the DNS-zone creation that the API only defaults on for v4 and below.
- Updated dependencies [13f81ac]
- Updated dependencies [0dd2105]
- Updated dependencies [4a1b21c]
- Updated dependencies [92dfd87]
- Updated dependencies [e829b31]
  - @vercel/build-utils@14.0.4
  - @vercel/next@4.21.3
  - @vercel/cli-config@0.2.3
  - @vercel/node@5.9.8
  - @vercel/backends@0.8.35
  - @vercel/container@0.1.1
  - @vercel/elysia@0.1.112
  - @vercel/express@0.1.126
  - @vercel/fastify@0.1.115
  - @vercel/go@3.10.4
  - @vercel/h3@0.1.121
  - @vercel/hono@0.2.115
  - @vercel/hydrogen@1.4.1
  - @vercel/koa@0.1.95
  - @vercel/nestjs@0.2.116
  - @vercel/python@6.56.0
  - @vercel/redwood@2.5.1
  - @vercel/remix-builder@5.9.2
  - @vercel/ruby@2.5.1
  - @vercel/rust@1.4.1
  - @vercel/static-build@2.12.4
  - @vercel/cli-auth@0.3.3

## 58.9.0

### Minor Changes

- f4c7bc0: Preserve existing Claude Desktop sessions when configuring the Vercel AI Gateway.
- 9508026: Preserve existing Codex Desktop sessions when configuring the Vercel AI Gateway.

### Patch Changes

- 6989e14: Add an experimental Cline agent to `vercel ai-gateway coding-agents setup`. Writes Cline's first-party `vercel-ai-gateway` provider entry in `~/.cline/data/settings/providers.json` (the same 0600 file `cline auth` manages), preserving any existing schema version and provider entries. Select it explicitly with `--agent cline`.
- a29784e: Add the Codex Desktop session-migration engine: a deterministic, atomic copy of Codex rollout sessions into the Vercel AI Gateway provider (UUIDv5 destinations, no-clobber writes, originals never modified). This is the internal capability; it is wired into `ai-gateway coding-agents setup` in a follow-up.
- 20629d5: Add experimental Cursor support to `vercel ai-gateway coding-agents setup`. Cursor stores its BYOK settings in its own account-synced store, so setup provisions the AI Gateway key into the shell environment and walks through the manual steps in Cursor's Models settings (base URL override, adding gateway model ids), instead of writing config files. Select it explicitly with `--agent cursor`.
- 823940c: Stage the UUID dependency in native binaries and validate binaries after CLI source changes.
- eaf633f: Add an experimental Hermes agent to `vercel ai-gateway coding-agents setup`. Writes a gateway provider to `~/.hermes/config.yaml` using `key_env` (the key stays in the shell environment) with model auto-discovery enabled. Select it explicitly with `--agent hermes`.
- 4e93b80: Add an experimental Kilo Code agent to `vercel ai-gateway coding-agents setup`. Writes an `openai-compatible` provider to `~/.config/kilo/kilo.json` using Kilo's `{env:AI_GATEWAY_API_KEY}` substitution so the key never lands in the file; the model picker auto-populates from the gateway's `/v1/models`. Select it explicitly with `--agent kilo`.
- edd4e56: Add an experimental OpenClaw agent to `vercel ai-gateway coding-agents setup`. Writes a `models.providers` entry to `~/.openclaw/openclaw.json` with a `${AI_GATEWAY_API_KEY}` reference OpenClaw resolves itself, plus a starter model list. Select it explicitly with `--agent openclaw`.
- 9508026: `vercel ai-gateway coding-agents setup` no longer drops env exports that other agents previously wrote into the managed shell block. A codex-only rerun used to rewrite the block with just its own exports, wiping claude-code's `ANTHROPIC_AUTH_TOKEN` — which silently disabled gateway model discovery in Claude Code.
- Updated dependencies [4e2c621]
- Updated dependencies [d72826e]
- Updated dependencies [eee4afc]
- Updated dependencies [d0f5927]
- Updated dependencies [bacf4ff]
  - @vercel/python@6.56.0
  - @vercel/build-utils@14.0.3
  - @vercel/next@4.21.2
  - @vercel/backends@0.8.34
  - @vercel/container@0.1.1
  - @vercel/elysia@0.1.111
  - @vercel/express@0.1.125
  - @vercel/fastify@0.1.114
  - @vercel/go@3.10.4
  - @vercel/h3@0.1.120
  - @vercel/hono@0.2.114
  - @vercel/hydrogen@1.4.1
  - @vercel/koa@0.1.94
  - @vercel/nestjs@0.2.115
  - @vercel/node@5.9.7
  - @vercel/redwood@2.5.1
  - @vercel/remix-builder@5.9.2
  - @vercel/ruby@2.5.1
  - @vercel/rust@1.4.1
  - @vercel/static-build@2.12.3

## 58.8.0

### Minor Changes

- fa93c8f: Add `--trigger-project`, `--trigger-path`, `--trigger-branch`, and `--trigger-environment` to `vercel connect create` so trigger-enabled connectors can atomically register full destination routing, defaulting to the linked project.
- c5caaf8: Add `vercel vcr config <repository> --public <true|false>` to configure a container registry repository's visibility.

### Patch Changes

- 19c6a71: Skip owner and project lookups before deploying a linked project.
- b7ec19b: Scope the pre-compilation install's `VERCEL_INSTALL_COMPLETED` marker to the `package.json` it installed. Previously, a `vercel.toml`/`vercel.ts` config caused `vc build` to install at the repo root and then silently skip every later default install, so services whose install root is a different workspace (its own `package.json`/lockfile) built without dependencies.
- Updated dependencies [a61bdfc]
- Updated dependencies [b7ec19b]
  - @vercel/python@6.55.3
  - @vercel/build-utils@14.0.2
  - @vercel/node@5.9.6
  - @vercel/static-build@2.12.2
  - @vercel/backends@0.8.33
  - @vercel/container@0.1.1
  - @vercel/elysia@0.1.110
  - @vercel/express@0.1.124
  - @vercel/fastify@0.1.113
  - @vercel/go@3.10.4
  - @vercel/h3@0.1.119
  - @vercel/hono@0.2.113
  - @vercel/hydrogen@1.4.1
  - @vercel/koa@0.1.93
  - @vercel/nestjs@0.2.114
  - @vercel/next@4.21.1
  - @vercel/redwood@2.5.1
  - @vercel/remix-builder@5.9.2
  - @vercel/ruby@2.5.1
  - @vercel/rust@1.4.1

## 58.7.1

### Patch Changes

- e089b31: Suppress version/beta banner and deploy-subdirectory warnings for `vercel api` and `--json` / `--format json` so agents can parse machine-readable output.

## 58.7.0

### Minor Changes

- f054187: Add `--team-level` flag to `vercel firewall` rules, ip-blocks, diff, publish, and discard commands for managing the team-level firewall configuration, which applies to every project in the team. Requires an Enterprise plan and team owner role; no linked project is needed.

## 58.6.0

### Minor Changes

- cf8672c: Add `--zdr-exempt` to `vercel ai-gateway api-keys create`. When passed, the key is created with the `zdr` metadata fact exempting it from the team's ZDR-only model restriction; the API only accepts it from team owners. Adds telemetry tracking for the new flag.
- f10dac6: Teach `vercel connect create` the connection methods a service publishes.

  When a service describes how it can be connected to, the command asks which product to connect to and how, shows the provider's setup steps, prompts for the credentials that method needs, and lets the server resolve the endpoints and connector type.

  Adds `--connection-method`, `--target`, `--param KEY=VALUE`, and `--yes` for scripted use, and adds `service`, `connectionMethod`, and `target` to `--json` output. The positional argument is now documented as `<service>`; it was called `type`, which read as a synonym for the unrelated `--connector-type` flag.

  Services that publish no connection methods, and `--data` on its own, keep their existing behavior.

- 360ea93: Describe a service's connection methods in `vercel connect create <service> --help`.

  Help for a specific service now lists the products it exposes, each connection method with the credentials and template params it needs, and a runnable example per method. The generic flag reference stays on `vercel connect create --help`, which the service-specific output points to.

  Falls back to static help when the service is unknown or the API is unreachable, so `--help` never depends on a working connection.

- fff07a8: Stop setting VERCEL_DEPLOYMENT_ID=dpl_dev when running vc dev. Workflows interpreted that as running on a real deployment.

### Patch Changes

- f5d7860: Allow secrets in Development when `VERCEL_ENV_VAR_CONFIG_SECRET_UI` is enabled.
- 7fa6f6a: Show readable non-sensitive values and sensitivity types in `vercel env ls`, and support `--git-branch` in `vercel env add`.
- 58d84ee: Keep builders out of the native binary SEA snapshot and load them exclusively through `importBuilders`:

  - detect-entrypoint loads builder `detectEntrypoint` helpers via `importBuilders` instead of static builder imports, and the binary build refuses to stage any `package.json#builders` package.
  - Treat SEA `ENOENT` like `MODULE_NOT_FOUND` when resolving builders so the install fallback runs for VFS ghost paths.
  - Enforce exact `builders` manifest pins for bare builder specs (exact-version pins only — range-shaped pins cannot force reinstalls), reinstalling into `.vercel/builders` on mismatch, including CLI-local resolves.
  - `utils/pack.ts` rewrites `builders` entries to preview tarball URLs; `importBuilders` installs bare specs from those URL pins and revalidates cached URL-pinned builders against the CLI's preview pack suffix (`-${sha}`), reinstalling when the cache came from a different preview deployment.
  - Tag `vc.installBuilders` spans with `pinned` / `pinnedPackages` when installs use pinned versions.

  Also fixes affected unit-test CI steps to invoke global turbo@2.10.8 instead of workspace pnpm turbo 2.5.0, which rejects combining `--affected` with `--filter`.

- 75db948: Build the linux native CLI Node runtime on manylinux_2_28 so the published binary stays at glibc ≤ 2.28 (runs on Amazon Linux 2023 / Vercel Sandboxes).
- Updated dependencies [c446421]
  - @vercel/python@6.55.2

## 58.5.1

### Patch Changes

- 6d7fbfa: Bump all workspace packages to trigger a full publish from vercel-internal.
- Updated dependencies [6d7fbfa]
  - @vercel/backends@0.8.32
  - @vercel/build-utils@14.0.1
  - @vercel/cli-auth@0.3.2
  - @vercel/cli-config@0.2.2
  - @vercel/container@0.1.1
  - @vercel/detect-agent@1.2.4
  - @vercel/elysia@0.1.109
  - @vercel/express@0.1.123
  - @vercel/fastify@0.1.112
  - @vercel/go@3.10.4
  - @vercel/h3@0.1.118
  - @vercel/hono@0.2.112
  - @vercel/hydrogen@1.4.1
  - @vercel/koa@0.1.92
  - @vercel/nestjs@0.2.113
  - @vercel/next@4.21.1
  - @vercel/node@5.9.5
  - @vercel/python@6.55.1
  - @vercel/redwood@2.5.1
  - @vercel/remix-builder@5.9.2
  - @vercel/ruby@2.5.2
  - @vercel/rust@1.4.1
  - @vercel/static-build@2.12.1

## 58.5.0

### Minor Changes

- 4f8bda4: Add --root-directory support to project update.

  Allows setting or resetting the project root directory via `vercel project update --root-directory <dir>` and `--auto-detect root-directory`. Adds telemetry tracking for the new option.

- 3e71ed3: `vc logs` now displays request logs from all branches by default. Use `--branch <name>` to filter by branch. To preserve the previous behavior, pass the current branch name explicitly.

  `vc logs --follow` now streams the latest READY production deployment by default. If none exists, it falls back to your latest READY deployment. Use `--environment preview`, `--branch <name>`, or a deployment URL or ID to select another deployment.

  With `--follow`, `--branch` and `--environment` filter the deployment together. If no READY deployment matches both filters, the command returns an error instead of falling back to another branch or environment.

  The deprecated `--no-branch` flag remains accepted as a no-op.

- 5619873: Fix api dir builds receiving incorrect framework or runtime.

### Patch Changes

- e40fa39: Resolve the active production deployment when following production logs.
- 5ec7cae: Add `vc alerts rules schema` and rule creation examples for built-in and custom alert rules. Use an explicit `--project` as the built-in rule target, and include complete custom alert project metadata for dashboard editing.
- 8df62d7: Apply service-level rewrites in `vercel dev`.
- 17d9eba: Include the deploy path relative to the detected git repository root in `gitMetadata.rootDirectory`.
- c04d60d: Allow selecting webhook events when creating Linear connectors.
- b747ab4: Replace the inferred PPR fields on `Prerender` with the Next.js prerender taxonomy.

  `hasPostponed`, `hasFallback`, `isDynamicRoute` and `htmlSize` were derived by
  `@vercel/next` from build artifacts (the `.meta` postponed state, which manifest
  section a route came from, and a `statSync` of the `.html` shell). Next.js
  `>= 16.3.0-canary.96` publishes its own classification in the prerender
  manifest, so those four fields are removed in favour of a single optional
  `prerenderClassification` on `Prerender` / `PrerenderOptions`:

  - `routeType` — `'route' | 'page' | 'shell' | 'fallback'`
  - `response` — `'empty' | 'initial' | 'complete'`
  - `compute` — `'blocking' | 'resuming' | 'static'`
  - `htmlSize` — byte size of the prerendered HTML shell, when the entry has one

  The values are carried through unvalidated so a taxonomy value added by a future
  Next.js release cannot hard-fail a deploy. `@vercel/next` sets the field only
  when Next.js supplied the complete group — absence is legitimate for
  `notFoundRoutes` and Pages Router `fallback: false` templates — and only on the
  primary output of each prerender group, so a route is classified exactly once.

- 830e091: Prevent Vercel plugin-install prompts after successful non-interactive commands.
- 7d57d1f: Add a `vercel flags unarchive` command for unarchiving feature flags.

  Examples:

  - `vercel flags unarchive my-feature-flag`
  - `vercel flags unarchive my-feature-flag --yes`
  - `vercel flags unarchive my-feature-flag --project my-project --yes`

- Updated dependencies [ce2eba4]
- Updated dependencies [5c33351]
- Updated dependencies [ce2eba4]
- Updated dependencies [b747ab4]
- Updated dependencies [08a2618]
- Updated dependencies [5c33351]
- Updated dependencies [5619873]
- Updated dependencies [3586b18]
  - @vercel/backends@0.8.31
  - @vercel/go@3.10.3
  - @vercel/build-utils@14.0.0
  - @vercel/next@4.21.0
  - @vercel/python@6.55.0
  - @vercel/static-build@2.12.0
  - @vercel/container@0.1.0
  - @vercel/elysia@0.1.108
  - @vercel/express@0.1.122
  - @vercel/fastify@0.1.111
  - @vercel/h3@0.1.117
  - @vercel/hono@0.2.111
  - @vercel/hydrogen@1.4.0
  - @vercel/koa@0.1.91
  - @vercel/nestjs@0.2.112
  - @vercel/node@5.9.4
  - @vercel/redwood@2.5.0
  - @vercel/remix-builder@5.9.1
  - @vercel/ruby@2.5.1
  - @vercel/rust@1.4.0

## 58.4.4

### Patch Changes

- dcadcad: Trigger a new release to publish versions that were skipped by the failed release run.

## 58.4.3

### Patch Changes

- 5f49021: Add `--protection-password` to `vercel project protection enable` so deployment protection passwords can be set from the CLI when used with `--password`.
- 230fe53: Made non-interactive project inspection fail instead of linking when project context is unresolved, and corrected Vercel CLI skill guidance for project resolution, pull outputs, and browser authentication flows.

## 58.4.2

### Patch Changes

- a69c714: Propagate per-function `maxConcurrency` configuration into build outputs and keep every configured Next.js route in its own Lambda group, including routes with the same limit.
- 2d84055: Skip legacy Sensitive Environment Variables Policy in `vercel env add` and `vercel env update` when `VERCEL_ENV_VAR_CONFIG_SECRET_UI` is set, and send `visibility` (`config`/`secret`) on create and update requests when not explicitly set via `--visibility` (omitted for public-prefixed keys that cannot use secret visibility). Development still disallows secrets.
- 682bf8b: Fix login device-flow unit tests under CI: clear `CI` when asserting browser open, and read already-flushed stderr via `getFullOutput`.
- c006a5f: Fix pagination for the `vercel teams members` command.
- 654e898: Type shared function settings in container image build outputs.
- ae08009: Remove auto-opt-in of `vercel` team members to the native CLI binary.
- 8b8a729: Added support for adding and removing variants with `vercel flags update`.
  For example, use
  `vercel flags update checkout-flow --add-variant treatment="Treatment"` to add
  a variant, or
  `vercel flags update checkout-flow --remove-variant legacy --yes` to remove
  one.
- Updated dependencies [a69c714]
- Updated dependencies [654e898]
  - @vercel/build-utils@13.36.3
  - @vercel/next@4.20.5
  - @vercel/static-build@2.11.13
  - @vercel/backends@0.8.30
  - @vercel/container@0.1.0
  - @vercel/elysia@0.1.107
  - @vercel/express@0.1.121
  - @vercel/fastify@0.1.110
  - @vercel/go@3.10.2
  - @vercel/h3@0.1.116
  - @vercel/hono@0.2.110
  - @vercel/hydrogen@1.4.0
  - @vercel/koa@0.1.90
  - @vercel/nestjs@0.2.111
  - @vercel/node@5.9.3
  - @vercel/python@6.54.1
  - @vercel/redwood@2.5.0
  - @vercel/remix-builder@5.9.1
  - @vercel/ruby@2.5.1
  - @vercel/rust@1.4.0

## 58.4.1

### Patch Changes

- Updated dependencies [5858c35]
  - @vercel/python@6.54.1

## 58.4.0

### Minor Changes

- a928d5a: Add `vercel ai-gateway budgets defaults` (list/set/remove) to manage per-scope AI Gateway budget defaults (project and api-key), each with its own limit and refresh period

### Patch Changes

- Updated dependencies [2c75803]
- Updated dependencies [57dec92]
  - @vercel/build-utils@13.36.2
  - @vercel/backends@0.8.29
  - @vercel/container@0.1.0
  - @vercel/elysia@0.1.106
  - @vercel/express@0.1.120
  - @vercel/fastify@0.1.109
  - @vercel/go@3.10.2
  - @vercel/h3@0.1.115
  - @vercel/hono@0.2.109
  - @vercel/hydrogen@1.4.0
  - @vercel/koa@0.1.89
  - @vercel/nestjs@0.2.110
  - @vercel/next@4.20.4
  - @vercel/node@5.9.2
  - @vercel/python@6.54.0
  - @vercel/redwood@2.5.0
  - @vercel/remix-builder@5.9.1
  - @vercel/ruby@2.5.1
  - @vercel/rust@1.4.0
  - @vercel/static-build@2.11.12

## 58.3.0

### Minor Changes

- 0f04613: Add `vercel vcr permissions` subcommands for managing which teams can pull images from a VCR repository: `vcr permissions <repository> ls` lists teams with access (by team slug), `add` and `rm` grant or revoke access for one or more teams (comma-separated team ids or slugs), and `clear` removes access for every team.
- 17ee736: Replace the vercel-workers integration for Python queue subscribers and workflows with the new vercel-queue SDK:

  - `[[tool.vercel.subscribers]]` entrypoints are introspected at build time via `vercel.queue.get_subscriptions()` and served through generated `vercel.queue.asgi_app()` handler modules, with `queue/v2beta` triggers carrying the SDK-registered consumer groups and per-subscription tuning.
  - Celery and Dramatiq projects get the matching `vercel-celery`/`vercel-dramatiq` integration package injected automatically (bundled variant unless `vercel-queue` is an explicit dependency), in builds and in `vercel dev`.
  - `[[tool.vercel.workflows]]` entrypoints follow the SDK generation: projects on `vercel` >= 0.8.0 are served through vercel-queue like subscribers; older or undeterminable versions keep the legacy vercel-workers serving (worker env markers, injected pinned `vercel-workers`).
  - Projects that depend on `vercel-workers` directly keep the legacy integration wholesale: legacy subscriber schema, direct entrypoint serving, worker env markers.
  - `vercel dev` serves queue sidecars through `vercel.queue.asgi_app()` for new-SDK projects, and its queue broker delivers with the SDK-registered consumer groups introspected at sidecar startup (matching production trigger behavior); legacy projects keep the vercel-workers bootstrap.
  - The CLI no longer injects `config.hasWorkerServices`; the Python builder makes all queue-serving decisions from project metadata.

- 5fc4930: Rename the `vc edge-config` command to `vc global-config`, keeping `edge-config` working as an alias for backwards compatibility.

### Patch Changes

- a12044c: Resolve explicit `--deployment` targets without linking the current directory, reuse existing protection bypass tokens without creating them on cross-project targets, and prevent `--scope` and `--team` from leaking into curl arguments.
- Updated dependencies [17ee736]
  - @vercel/python@6.54.0
  - @vercel/build-utils@13.36.1
  - @vercel/backends@0.8.28
  - @vercel/container@0.1.0
  - @vercel/elysia@0.1.105
  - @vercel/express@0.1.119
  - @vercel/fastify@0.1.108
  - @vercel/go@3.10.2
  - @vercel/h3@0.1.114
  - @vercel/hono@0.2.108
  - @vercel/hydrogen@1.4.0
  - @vercel/koa@0.1.88
  - @vercel/nestjs@0.2.109
  - @vercel/next@4.20.4
  - @vercel/node@5.9.1
  - @vercel/redwood@2.5.0
  - @vercel/remix-builder@5.9.1
  - @vercel/ruby@2.5.1
  - @vercel/rust@1.4.0
  - @vercel/static-build@2.11.11

## 58.2.0

### Minor Changes

- ce19aa5: Fix `vercel buy addon customEnvironment <packs>` to purchase per-project custom environment capacity via `/v1/projects/custom-environments/settings` instead of `/v1/billing/buy`. Supports `--project` for non-linked directories, accepts common name aliases, validates pack ranges client-side, and shows clearer errors for Hobby teams (`upgrade_required`), feature-flag blocks, and over-limit requests.

### Patch Changes

- b9cbe9c: Support binary versions, gated behind an opt-in flag (`vc upgrade --binary`)
- 611ecbe: Test the corrected binary release detection in the Release workflow.
- 18585bc: Restore `--format` in command help output while keeping `--json` available.

## 58.1.0

### Minor Changes

- be40159: Extend `vercel ai-gateway api-keys create` with `--expiration` and `--alert-thresholds` flags for parity with the create endpoint.
- 4631896: Add `vercel ai-gateway api-keys` list, inspect, and remove subcommands so API keys can be listed, inspected, and deleted from the CLI.
- 3b6b1e9: Add `vercel ai-gateway leaderboard models`, exposing the AI Gateway models usage leaderboard from the CLI. Supports `--modality`, `--metric`, and `--date`, a pretty table in interactive terminals with JSON by default when piped, `--format table|json|csv`, and `--out` to write the payload to a file.
- 2b31684: Add `vercel ai-gateway leaderboard labs`, `apps`, and `providers`, completing CLI parity with the AI Gateway leaderboard export endpoint. `labs` mirrors the `models` time series (`--modality`/`--metric`/`--date`); `apps` and `providers` render the ranked top lists. All support `--format table|json|csv` and `--out`.
- c6ed10a: Make `--json` the documented flag for commands that emit JSON while continuing to support `--format json` for backward compatibility.
- 6322f45: Add `vercel vcr build` and `vercel vcr push` to build and push container images to the Vercel Container Registry using your local engine (docker/podman/buildah). Both default the repository to the project name and the tag to `latest`, assemble the full registry reference for you, and forward any arguments after `--` to the engine. `vcr build --push` builds and pushes in one step with zstd compression enabled by default (Docker via Buildx, Podman/Buildah on push), and standalone `vcr push` compresses with zstd on Podman and Buildah.

### Patch Changes

- f196f2e: Internal: add the AI Gateway leaderboard export client (`util/ai-gateway/leaderboard.ts`) and the shared CLI rendering engine (fetch, format resolution, table rendering, file output) used by the forthcoming `ai-gateway leaderboard` subcommands. No user-facing change yet.
- 5b6256c: Replace the Builder `peerDependencies` with a `builders` manifest in package.json, pinned to exact workspace versions at pack time and used for Builder version resolution. Builders remain in `dependencies`.
- eef1ae9: Remove the advanced settings prompt when creating a project.
- a75c3ff: Help agents discover `vercel curl` when verifying deployments protected by Deployment Protection.
- f2adf27: Add a `--base-url` flag to `vercel ai-gateway coding-agents setup` to point Codex and Claude Code at a different AI Gateway base URL (e.g. a preview deployment). When set, the value is written verbatim into each agent's config, so you own correctness when mixing API styles in one run.

  Codex and Claude Code now default to their gateway compatibility endpoints — `https://ai-gateway.vercel.sh/codex/v1` and `https://ai-gateway.vercel.sh/claude-code` (Anthropic style, no `/v1`) — instead of the generic gateway URLs. Claude Code's settings also set `CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1` so it discovers the gateway's model catalog. OpenCode and Pi are unaffected — they use their native gateway providers.

- d05a16a: Decouple first-deployment framework detection from `VERCEL_FRAMEWORK_DETECTION`. First-deployment detection (auto-detecting the framework for a project's first deployment when none is configured) is now driven solely by `VERCEL_FIRST_DEPLOYMENT`; `VERCEL_FRAMEWORK_DETECTION` continues to gate only the end-of-build framework cross-check.

  Also adds a curl-based CLI e2e test (`packages/cli/test/e2e-curl-deploy.test.ts`) that uploads a zipped Node project to `/v2/files`, creates a deployment via `/v13/deployments`, waits for it to be READY, probes `/` for the expected response, and deletes the created project.

## 58.0.0

### Minor Changes

- 843bb99: Support attaching Connect connectors to project custom environments by slug or stable ID.
- d277bd9: Add custom-environment targeting for Connex trigger destinations.
- 4502520: Support Node.js Routing Middleware entrypoints through `proxy.entrypoint`, with optional path matching through `proxy.matcher`. The matcher may be configured in the entrypoint source or `vercel.json`, but not both.
- 506487b: Removed the `VERCEL_TOML_CONFIG_ENABLED` feature flag. `vercel.toml` configuration file support is now always enabled.

### Patch Changes

- c71e6f9: Recover interactive commands from stale stored login sessions by starting a fresh device login, and retry Environment Variable reads after legacy authentication challenges.
- Updated dependencies [4502520]
- Updated dependencies [6aa29e5]
  - @vercel/build-utils@13.36.0
  - @vercel/node@5.9.0
  - @vercel/python@6.53.0
  - @vercel/backends@0.8.27
  - @vercel/container@0.1.0
  - @vercel/elysia@0.1.104
  - @vercel/express@0.1.118
  - @vercel/fastify@0.1.107
  - @vercel/go@3.10.2
  - @vercel/h3@0.1.113
  - @vercel/hono@0.2.107
  - @vercel/hydrogen@1.4.0
  - @vercel/koa@0.1.87
  - @vercel/nestjs@0.2.108
  - @vercel/next@4.20.4
  - @vercel/redwood@2.5.0
  - @vercel/remix-builder@5.9.1
  - @vercel/ruby@2.5.1
  - @vercel/rust@1.4.0
  - @vercel/static-build@2.11.10

## 57.0.0

### Minor Changes

- 7dd4301: Make service bindings type optional.

### Patch Changes

- 3a066fe: Add a `resolved` attribute to the `vc.importBuilders` trace span recording each Builder's resolved version and source directory
- b40db5b: Improve `vc alerts` and `vc alerts rules` output for custom alerts, including readable inspect views, custom alert rule filtering, compact rule tables, and normalized alert timestamps.
- fca6de2: Added a notice when a project's first `vercel deploy` (without `--prod`) is assigned to production by the API. The notice explains that this is expected behavior for the first deployment and that future deployments will be preview deployments unless `--prod` is used. In non-interactive mode, the hint is included in the JSON payload and the "Promote to production" next command is omitted since the deployment is already production.
- 6e29745: Gate the native CLI binary trampoline behind an explicit opt-in. The native `@vercel/vc-native-*` binary is only spawned when the user opts in via `vercel upgrade --enable-binary` (or the `useNativeBinary` global config flag); members of the `vercel` team are auto-opted-in when their teams are already loaded. Adds a zod-free `@vercel/cli-config/paths` subpath so the opt-in flag can be read on the CLI startup hot path without loading zod.
- e4a7a58: Fix the native trampoline resolving the native binary through `NODE_PATH`: `require.resolve()` consults `NODE_PATH` and the global folders even when `paths` is given, so the native package is now located with an explicit walk up this install's own `node_modules` tree
- a5439da: Expose `pprState` in `vc logs` output, alongside the existing cache status and reason, so users can see how a PPR page was served (`fully_static` / `partially_dynamic` / `fully_dynamic`).
- 3540322: Preserve the selected team scope across re-authentication. `vercel login` no longer resets `currentTeam` to the default team when re-authenticating: the previous selection is kept when the authenticated user is still a member of that team, and only falls back to the default scope (with a warning) otherwise. `vercel teams switch` no longer hard-fails when the persisted team is stale (deleted or membership revoked), so it can always be used to switch away.
- ae12b01: Expose the resolved rewrite destination as the request path observed by Python framework applications, and warn affected Python projects about the behavior change.
- Updated dependencies [7dd4301]
- Updated dependencies [bfa1873]
- Updated dependencies [9a4f1e7]
- Updated dependencies [6e29745]
- Updated dependencies [ae12b01]
- Updated dependencies [67d02cb]
  - @vercel/build-utils@13.35.0
  - @vercel/python@6.52.0
  - @vercel/cli-config@0.2.1
  - @vercel/container@0.1.0
  - @vercel/backends@0.8.26
  - @vercel/elysia@0.1.103
  - @vercel/express@0.1.117
  - @vercel/fastify@0.1.106
  - @vercel/go@3.10.2
  - @vercel/h3@0.1.112
  - @vercel/hono@0.2.106
  - @vercel/hydrogen@1.4.0
  - @vercel/koa@0.1.86
  - @vercel/nestjs@0.2.107
  - @vercel/next@4.20.4
  - @vercel/node@5.8.27
  - @vercel/redwood@2.5.0
  - @vercel/remix-builder@5.9.1
  - @vercel/ruby@2.5.1
  - @vercel/rust@1.4.0
  - @vercel/static-build@2.11.9
  - @vercel/cli-auth@0.3.1

## 56.5.0

### Minor Changes

- ab9c775: Add `vercel ai-gateway budgets` set/list/remove commands

### Patch Changes

- 83c72a4: Recover from sensitive Environment Variable step-up challenges in every command that fetches Environment Variables (`vercel dev`, `vercel pull`, `vercel env run`, `vercel build`, `vercel link`, OIDC token refresh), not just `vercel env pull`. The device-code re-authentication flow now lives at the shared env-records layer, so any `challenge_required` response triggers it when running interactively.
- 4e9df75: Add `vercel comments` — a project-aware inbox for Vercel Toolbar comments. List unresolved comments for the linked project (focused on the current Git branch), inspect full threads, reply, resolve/reopen (optionally with a closing reply via `-m`), and edit/delete messages. Supports `--format json` with a stable envelope for scripting and agents.
- b789421: Precompile `vercel.json` validation to improve CLI startup performance.
- Updated dependencies [393645b]
- Updated dependencies [41a3f2f]
  - @vercel/python@6.51.1

## 56.4.1

### Patch Changes

- c973e6b: Declare builders as optional `peerDependencies` and use the declared versions to pin dynamic Builder installs: bare specs install the version this CLI release was published with instead of `latest`, stale `.vercel/builders` copies are reinstalled, `@vercel/build-utils` is pinned to the CLI's own version, and post-install resolution failures now report a per-Builder reason instead of "Something went wrong!". Explicit Builder version pins are unchanged and always win. Builders remain in `dependencies`.
- 604de7c: Do not emit curl request body flags for generated GET API requests.
- 4486556: Suppress DEP0169 `url.parse()` deprecation warnings in the native binary
- 48e840d: Fix an infinite launcher loop when `vercel` and `@vercel/vc-native` are both installed globally. The launcher no longer resolves a native binary when already running inside one (`VERCEL_VC_NATIVE=1`), and only resolves the native package from its own install tree, ignoring `NODE_PATH`.
- 09f2642: Persist the rotated refresh token after the `vc env pull` step-up authentication. The step-up rotates the token pair server-side and revokes the previous refresh token, so keeping the old one caused subsequent step-ups to fail with `Device authorization request failed` and eventually forced a re-login.
- 02c3933: Remove alias for flag evaluations

## 56.4.0

### Minor Changes

- ed28e18: Add `vercel flags evaluations` for viewing compact, per-variant evaluation charts and bucket-level JSON data with truncation metadata.

  Examples:

  ```bash
  vercel flags evaluations my-feature
  vercel flags evaluations my-feature --since 24h --granularity 1h
  vercel flags evaluations my-feature --since 24h --json
  ```

### Patch Changes

- 37a95cd: Include cron jobs emitted by services in the project build output so deployments register them.

## 56.3.2

### Patch Changes

- 145eb34: Improve `vercel ai-gateway coding-agents setup` prompts: use the searchable team picker, keep the multiselect key legend visible after the first selection, and narrow the prompt lines by moving context off the question line.

  The apply step now offers a coding-agent handoff: when the key is stored in the macOS Keychain it asks whether to write the files or "Copy a prompt for my agent" (which creates the key, stores it in the Keychain, and copies agent-ready setup instructions — with no plaintext key — to the clipboard); without the Keychain it stays a plain yes/no confirm. A new `--apply <edit|prompt>` flag drives this non-interactively — `--apply prompt` writes the prompt to stdout so it can be piped into an agent (`… --apply prompt --yes | claude -p`), and in machine mode it rides along as a `prompt` JSON field.

## 56.3.1

### Patch Changes

- b08b736: Support linked-project deploys with project-scoped tokens that cannot fetch owner user/team resources.

## 56.3.0

### Minor Changes

- 238543c: Support Python services that declare their web app and development workflow sidecars through a `pyproject.toml` entrypoint in `vercel dev`.

### Patch Changes

- d5751d6: Allow Env, Target, Flags rules, Routes, Redirects, Firewall, and Git commands to select a project explicitly with `--project`, including from an unlinked directory.
- 1d8e0ee: Extract project-link validation shared by routes, redirects, and firewall commands.
- b0aa678: Consolidate suggested-command and subcommand-argument helpers while preserving explicit project context and required-argument validation.
- c06b596: Fix `vercel domains add` sending the alias mutation under a stale ambient team scope. When run inside a directory linked to a project in another team, the command now resolves the local project link (like `vercel domains ls`) and scopes the domain/alias request to the linked team, so a same-name project in the ambient team can no longer be targeted by mistake.
- a39869e: Fix `vercel dev` returning 404 for `api/` functions using the rust, python, ruby, or go runtimes when the project has a framework dev command (e.g. Next.js). These runtimes are registered by backend framework presets, which caused the dev server to misclassify `api/` functions as the frontend build and skip building them.
- a55e7df: Replace user-facing `experimentalServices` references with `services` in error/warning messages and rename error codes (`NO_EXPERIMENTAL_SERVICES_CONFIGURED` → `NO_SERVICES_CONFIGURED`, `MISSING_EXPERIMENTAL_SERVICES` → `MISSING_SERVICES`). The deprecated v1 config key should no longer appear in guidance shown to users.
- e4866e9: Skip the Rust `target/` directory by default for Rust projects.

  Rust projects produce a `target/` directory of build artifacts that can be
  hundreds of MB. It's rebuilt on Vercel during the deployment (and cached
  server-side), so uploading it only slows deployments down. When a root
  `Cargo.toml` is detected, `target/` is now ignored by default during
  `vercel deploy` and `vercel dev`. Users can opt back in with `!/target` in
  their `.vercelignore`.

  Also hardened the local file scanner used by `vercel dev` so that a directory
  removed mid-scan (a common race with `cargo build` churning `target/`) is
  skipped instead of crashing the process.

- 7ea6c7a: Preserve buildCommand and combine preDeployCommand when writing inferred services config to vercel.json in V2 format.
- 4cce813: Write `[SENSITIVE]` placeholder instead of an empty string when `vercel env pull` encounters sensitive environment variables whose values cannot be read, so an unset value is distinguishable from a redacted one
- Updated dependencies [b0ed8e5]
- Updated dependencies [c555d3a]
- Updated dependencies [238543c]
- Updated dependencies [f97e2e0]
  - @vercel/python@6.51.0
  - @vercel/build-utils@13.34.0
  - @vercel/static-build@2.11.8
  - @vercel/backends@0.8.25
  - @vercel/container@0.0.5
  - @vercel/elysia@0.1.102
  - @vercel/express@0.1.116
  - @vercel/fastify@0.1.105
  - @vercel/go@3.10.2
  - @vercel/h3@0.1.111
  - @vercel/hono@0.2.105
  - @vercel/hydrogen@1.4.0
  - @vercel/koa@0.1.85
  - @vercel/nestjs@0.2.106
  - @vercel/next@4.20.4
  - @vercel/node@5.8.26
  - @vercel/redwood@2.5.0
  - @vercel/remix-builder@5.9.1
  - @vercel/ruby@2.5.1
  - @vercel/rust@1.4.0

## 56.2.1

### Patch Changes

- ce094f1: Show a specific error message when purchasing v0 credits without a paid v0 plan, instead of the generic unexpected-error fallback.
- 3e0e6a8: Refactor linked project resolution to use named options.
- 877c1ba: Allow `vercel env ls` to target a project explicitly without linking the current directory.
- 81360cf: Use `/v5/certs` instead of legacy `/v5/now/certs` when listing custom certs for a domain.
- a6af051: Add `vercel flags versions <flag>` and `vercel flags versions diff <flag> --revision <number>` to inspect feature flag version history and changes.

  Examples:

  ```bash
  vercel flags versions my-flag
  vercel flags versions my-flag --environment production
  vercel flags versions diff my-flag --revision 4
  ```

- 51c7c32: `vercel logs --follow` now resolves a deployment automatically instead of erroring. When no deployment is specified it follows, in order: the latest deployment on the current git branch (using the provider-agnostic `branch` filter, which also matches deployments from unrecognized git remotes), your latest deployment, then the latest production deployment. `--environment production` streams the latest production deployment directly, and `--environment preview` restricts resolution to preview deployments.
- 51c7c32: `vercel logs` now defaults to `--expand` output when stderr is not a TTY (agents, pipes, CI), printing every log message in full instead of truncating messages to a fixed-width table column.
- def07fc: Migrate `@vercel/client` and `@vercel/build-utils` from `node-fetch` to native `fetch`. This removes the last `url.parse()` usage from the CLI bundle, which triggered a `DEP0169` DeprecationWarning on Node 24 (visible in the standalone binary during `vercel deploy`).

  BREAKING CHANGE (`@vercel/client`): the `agent?: http.Agent` option was replaced with `dispatcher?: FetchDispatcher` (an undici dispatcher, e.g. `undici.ProxyAgent`), since native `fetch` does not support Node.js HTTP agents. The CLI now threads its proxy-aware dispatcher through automatically, so `HTTP_PROXY`/`HTTPS_PROXY` behavior is unchanged for CLI users.

- 75342cb: Resolve an explicit scope before looking up a project for local builds.
- b16a9a2: Standardize explicit project resolution across existing project-aware commands.
- 075dc0c: Respect explicit project and scope selection when resolving project context.
- Updated dependencies [def07fc]
  - @vercel/build-utils@13.33.1
  - @vercel/backends@0.8.24
  - @vercel/container@0.0.5
  - @vercel/elysia@0.1.101
  - @vercel/express@0.1.115
  - @vercel/fastify@0.1.104
  - @vercel/go@3.10.2
  - @vercel/h3@0.1.110
  - @vercel/hono@0.2.104
  - @vercel/hydrogen@1.4.0
  - @vercel/koa@0.1.84
  - @vercel/nestjs@0.2.105
  - @vercel/next@4.20.4
  - @vercel/node@5.8.25
  - @vercel/python@6.50.0
  - @vercel/redwood@2.5.0
  - @vercel/remix-builder@5.9.1
  - @vercel/ruby@2.5.1
  - @vercel/rust@1.4.0
  - @vercel/static-build@2.11.7

## 56.2.0

### Minor Changes

- 997d319: `vercel env add` now accepts a comma-separated list of environments to create a single Environment Variable entry spanning multiple targets, e.g. `vercel env add API_URL production,preview,development`. Invalid environment names fail locally with a clear error (`invalid_environment` in non-interactive mode), custom Environment slugs are resolved to ids, and a Git branch is rejected unless Preview is the only target. Non-interactive `missing_environment`, `missing_requirements`, and sensitivity-conflict payloads now suggest the multi-target command form.

### Patch Changes

- e6b11f0: Add finer-grained `vc.doBuild` spans (`vc.readConfigInputs`, `vc.prepareFlagsDefinitions`, `vc.getFiles`, `vc.populateFilesMap`, and `vc.setMonorepoDefaultSettings`) so build-container traces can attribute previously unaccounted CLI orchestration time.
- 383c0a0: Fix native-trampoline test hardcoding 55.0.0 that broke after version bump to 56.1.0.

  The test now reads the version from packages/cli/package.json and strips
  NODE_PATH/VITEST env vars so require.resolve inside the temp install does
  not leak the repo's pnpm store. Also fixes VERCEL_VC_NATIVE leak on
  ENOENT/EACCES fallback (JS fallback was mislabeled as "(native)") and
  updates the stale Part-1 comment in src/vc.js.

- 351a9b6: Exclude `vercel.ts` config file variants from static file serving

## 56.1.0

### Minor Changes

- fac79dc: Make the CLI bin native-aware: resolve and spawn a `@vercel/vc-native-*`
  binary when present, otherwise no-op into the existing JS CLI. Part 1 of 2;
  no optionalDependencies are wired yet, so this release is a no-op that
  confirms the JS path is unaffected. Part 2 wires the release flow to
  publish natives before vercel.

### Patch Changes

- e01c1d2: Harden filesystem trust boundaries: `vercel init` no longer materializes symlink or hardlink entries from downloaded example archives (blocking tar link-following path traversal, CVE-2024-12905 / CVE-2025-48387, and upgrading `tar-fs` to 1.16.5), the deploy root-directory check now normalizes paths before the containment test so a sibling directory sharing the project's path prefix can no longer be selected, and `ai-gateway coding-agents setup` now flags in its plan when a target config path is a symlink so the approval prompt reflects the file the write actually lands on.

## 56.0.0

### Major Changes

- 4998ec8: `vercel routes export` now uses `--output` (`-o`) instead of `--format` to select the output file format (`json` or `ts`, dotted forms like `.ts` also accepted). This frees `--format` to align with the standard output-format convention used by other commands. Update any scripts from `routes export --format ts` to `routes export --output ts`.

### Minor Changes

- 5ae15fa: Add `vercel ai-gateway coding-agents setup` to connect Claude Code to the AI Gateway from an existing API key (`--key`): it sets the gateway base URL and authentication in `~/.claude/settings.json` (honoring `CLAUDE_CONFIG_DIR`), never pins a default model, is idempotent, masks the key in output, skips unparseable configs instead of clobbering them, edits existing config files in place so your own keys and formatting are untouched, and emits a structured JSON result in non-interactive mode.
- 24c2b3c: Automatically install a marketplace product's declared agent skills after `vercel integration add` provisions it, replacing the interactive confirmation prompt. The transcript ends with an install summary linking to the product's marketplace page, and failed installs fall back to printing the manual `npx skills add` command.
- 607f0ef: Add service information to deploy-manifest.
- 8642a47: Remove the `vercel oauth-apps` sub-command, reverting the OAuth / connected apps parity scope.
- 57e2091: `vercel env pull` now keeps variables that only exist in the local env file instead of deleting them. Kept variables are listed in the command output. CLI-managed variables (`VERCEL_OIDC_TOKEN` and analytics IDs) are still removed when they no longer exist upstream.

### Patch Changes

- 2a403e2: Add Codex support to `vercel ai-gateway coding-agents setup`. It writes a `vercel` model provider to `~/.codex/config.toml` (OpenAI-compatible base URL, `responses` wire API) without pinning a default model, and exports the gateway API key via your shell rc (honoring `CODEX_HOME` and fish/`ZDOTDIR`). Merging into an existing `config.toml` edits assignments in place, preserving your comments and formatting.
- 683f013: `ai-gateway coding-agents setup` can now **provision a key** for you: run it without `--key` and it creates an AI Gateway API key (prompting for the owning team and a name, or using `--name`/`--scope` and the current scope with `--yes`), then writes that key into the agent configs.

  Re-running when everything is already set up is no longer a dead end: it prompts to **rotate the key or switch team**, and `--reconfigure` does the same non-interactively (useful for a rotated or expired key, or a different org). A plain re-run stays a no-op.

- e64b222: `ai-gateway coding-agents setup` now detects the Codex desktop app and asks for consent before configuring Codex, since the desktop app cannot use custom model providers and stops working when one is set (the Codex CLI keeps working). Non-interactive and `--yes` runs configure Codex only when it is explicitly requested with `--agent`/`--all`; JSON output gains a `warnings` array and a `requires_consent` skip reason, and a run refused for lack of consent exits 1 with a self-contained `requires_consent` error payload (structured warnings, skip entries, and a runnable `next[]` command). A declined agent's configuration is left untouched.
- 7190684: `ai-gateway coding-agents setup` now configures only the agents detected on the machine when run non-interactively without `--agent`/`--all`, exits with code 1 (without creating an API key) when no agent configuration can be written, and on Windows reports the environment variable to set instead of writing a shell file that is never loaded (unless `--shell-rc` is passed explicitly). Non-interactive re-runs with `--key` on an already-configured macOS Keychain setup now refresh the stored key instead of silently keeping the old one.
- 097395b: `ai-gateway coding-agents setup` can now put **limits** on a key it creates: a spend cap (`--budget` with `--refresh-period` / `--include-byok`) and an expiry (`--expiration` `7d|30d|60d|90d|1y|none`). Interactively it asks whether to set each. The limits are sent only when creating a key; reusing one with `--key` is unaffected.
- fcdf5cd: Store the `coding-agents setup` API key in the macOS login Keychain instead of writing it into plaintext config files. When available it's used automatically: env-based agents resolve the key from the shell at runtime (a managed shell-rc block runs `security find-generic-password`), so the secret never lands in a config file. Pass `--no-keychain`, or run off macOS, to embed the key directly; it also falls back to embedding if the Keychain write fails.
- c66bae3: Add OpenCode support to `vercel ai-gateway coding-agents setup`. It supplies the gateway API key to OpenCode's native `vercel` provider in `~/.config/opencode/opencode.json` (honoring `XDG_CONFIG_HOME`) without pinning a default model. With the macOS Keychain in use, the key is kept out of the config and resolved from `AI_GATEWAY_API_KEY` (exported from the shell rc) at runtime instead.
- 2ffbf59: Add Pi support to `vercel ai-gateway coding-agents setup`. It writes the gateway credential to Pi's native `vercel-ai-gateway` auth entry in `~/.pi/agent/auth.json` (created `0600`, honoring `PI_CODING_AGENT_DIR`) without pinning a default model.
- bb16ec9: `ai-gateway coding-agents setup` now previews before it writes. `--dry-run` and the pre-apply summary show the planned per-file changes as a masked diff, the resolved key/quota/expiry, and the `.bak` backups it would create (suppressed with `--no-backup`), then ask for confirmation before applying. For non-standard setups, `--agent-config <id>=<path>` overrides an agent's config-file location and `--shell-rc <path>` the shell rc; interactively it offers a custom path when an agent isn't found at its default location.
- 35fba40: Attribute marketplace agent-skill auto-installs in the skills CLI's install telemetry by passing `--metadata` (origin, flow, integration and product slugs) to the `npx skills add` invocation. Older skills versions (< 1.5.16) ignore the flag and install unchanged.
- fd8e544: Preserve an environment's serving mode when feature flag rules are added,
  updated, moved, or removed. When the environment is serving a fixed variant,
  the CLI identifies that variant and warns that rule changes will not affect flag
  evaluation until the environment uses targeting again.
- Updated dependencies [607f0ef]
- Updated dependencies [7bbfd48]
- Updated dependencies [9637ae6]
- Updated dependencies [f11c4c4]
  - @vercel/build-utils@13.33.0
  - @vercel/python@6.50.0
  - @vercel/backends@0.8.23
  - @vercel/container@0.0.5
  - @vercel/elysia@0.1.100
  - @vercel/express@0.1.114
  - @vercel/fastify@0.1.103
  - @vercel/go@3.10.2
  - @vercel/h3@0.1.109
  - @vercel/hono@0.2.103
  - @vercel/hydrogen@1.4.0
  - @vercel/koa@0.1.83
  - @vercel/nestjs@0.2.104
  - @vercel/next@4.20.4
  - @vercel/node@5.8.24
  - @vercel/redwood@2.5.0
  - @vercel/remix-builder@5.9.1
  - @vercel/ruby@2.5.1
  - @vercel/rust@1.4.0
  - @vercel/static-build@2.11.6

## 55.0.0

### Major Changes

- 8f10c0b: Require an explicit team signal when linking without a TTY. In non-interactive
  mode or without a terminal, `vercel link` (and other commands that set up a
  link) no longer fall back to the globally selected team from `vc switch` or the
  login default, and `--yes` no longer guesses a team. The team now resolves only
  from `--scope`/`--team`, the `scope` property in `vercel.json`,
  `VERCEL_ORG_ID`, or a single available team; otherwise the command fails with
  `action_required: missing_scope` (JSON in non-interactive mode) before any
  project discovery runs, before a new project is created, and before the
  existing `.vercel/project.json` is deleted. This also removes the slow
  all-teams project search from non-interactive `vercel link` runs.
- 8f10c0b: Every command that establishes a link — `vercel deploy`, `vercel pull`,
  `vercel dev`, `vercel git connect`, and `vercel link` itself — now uses the
  same flow: resolve the team first (explicit `--scope`/`--team`,
  `vercel.json` `scope`, `VERCEL_ORG_ID`, a single available team, or the
  searchable team picker), then offer project suggestions scoped to that team,
  preferring projects linked to the local Git repository (which produce a
  repo-style `.vercel/repo.json` link) over folder-name matches. The
  cross-team project sweep and its SSO fallback prompt are removed entirely;
  project discovery never queries teams other than the one that was resolved.
  An explicit project name (`--project`, `--name`, or `vercel.json` `name`)
  skips the suggestions and resolves directly within the team. An explicit
  team signal now also skips the team prompt in every command, not just
  `vercel link`.
- 8f10c0b: `--yes` no longer selects a team on its own. It answers confirmations, not
  data questions: when the account has multiple teams and no explicit signal
  (`--scope`/`--team`, `vercel.json` `scope`, `VERCEL_ORG_ID`), an interactive
  terminal now asks `Which team?` once and continues auto-confirmed, instead of
  silently using the globally selected team from `vc switch` or the login
  default. This also removes the all-teams project sweep from `vercel link
--yes`; matches are resolved within the chosen team, and a single Git-linked
  root-directory match still links automatically.

### Minor Changes

- 0922f27: Add `vercel integration resource inspect <resource>` (alias `status`) to show a marketplace resource's details and live status fetched fresh from the provider, rather than the cached status shown by `vercel integration list`. Supports `--format=json`.
- 8f10c0b: `vercel link` now honors `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID` as an
  explicit project-owner pair: when both are set, the command resolves and
  confirms exactly that pair without prompting and without `--yes`, and leaves
  local link files untouched. An unresolvable pair errors instead of falling
  back to prompts. The new-project `Name?` prompt also suggests a creatable
  default: when the folder name is already a project in the selected team, it
  suggests `<folder-name>-<short suffix>` instead of a name that can only fail
  "Project already exists" validation.
- 176d939: Add `vercel vcr login [engine]` to authenticate docker, podman, or buildah with the Vercel Container Registry using an OIDC token.

### Patch Changes

- 2522d0a: [ai-gateway] add `models ls` and `models endpoints` commands
- 8e93bc1: Fix `vc build` behavior in an unlinked directory. The link flow now runs before the "Run `vercel pull`?" prompt instead of firing as a side effect of the pull, and the freshly-established link is picked up on the same run — previously the first build computed a wrong work path (e.g. `apps/api/apps/api`) that only corrected itself on a subsequent run.
- 6b93f07: Add per-Builder install reasons to the `vc.installBuilders` trace span, distinguishing Builders that are not installed from ones whose entrypoint fails to load and from explicit version or range mismatches
- 8f10c0b: Ask interactive `vercel link` users to choose a team before project discovery,
  add searchable team and existing-project pickers, and allow Escape to cancel
  prompts cleanly. After team selection, the project picker prioritizes projects
  linked to the local Git repository with the matching Root Directory, then falls
  back to an exact folder-name match before offering full project search or
  project creation. Git matches persist the repository mapping in
  `.vercel/repo.json`. The project-name prompt allows Up to return to the picker,
  and project selection and search provide choices for returning to the previous
  step. Explicit `--scope` and `--team` values skip the team prompt and restrict
  project lookup to that team.
- f03f001: Stopped showing the "Update available … Would you like to upgrade now?" prompt immediately after running `vercel upgrade`. The running process still holds the pre-upgrade version in memory, so the notifier would ask the user to upgrade again right after a successful upgrade.
- f03f001: `vercel upgrade` no longer classifies the installation as local without positive evidence (a lockfile found above the CLI's install location). Previously, when the installation layout was not recognized, the upgrade defaulted to running `npm i vercel@latest` in the current working directory — silently adding `vercel` to whatever project (or home directory) the user happened to be standing in. Unrecognized layouts now degrade to a global npm upgrade, which runs from a temporary directory and cannot modify the current project.
- f03f001: Fixed `vercel upgrade` misdetecting pnpm 11 global installs as local npm installs. pnpm 11 moved global packages to isolated directories under `PNPM_HOME/global/v11/` backed by the global virtual store, which the previous detection did not recognize — causing the upgrade to run `npm i vercel@latest` in the current working directory (creating a stray `node_modules`) while reporting success without upgrading the real installation. Detection now recognizes installs running from inside `PNPM_HOME`, and no longer crashes when the entrypoint path cannot be resolved on disk.
- 8d25cea: Apply `functions` configuration (`memory`, `maxDuration`, `architecture`, `regions`, `functionFailoverRegions`, `experimentalTriggers`, `supportsCancellation`) to container runtime outputs. The `@vercel/container` builder now resolves matching `vercel.json` / per-service `functions` entries at build time, and the CLI writes those settings into the container `.vc-config.json`.
- 067a068: Finish CLI deployments from alias-assigned build stream events while retaining deployment polling as a fallback.
- 456d388: Add CLI support for managing conditional feature flag rules.

  Example command runs:

  ```bash
  vercel flags rules ls my-feature --environment production
  vercel flags rules ls my-feature --environment production --json
  vercel flags rules add my-feature --environment production --condition user.plan:eq:pro --variant on
  vercel flags rules add my-feature --environment production --condition segment:eq:seg_beta123 --variant on
  vercel flags rules add my-feature --environment production --condition user.plan:eq:pro --by user.userId --weight off=90 --weight on=10 --position 1
  vercel flags rules update my-feature rule_123 --environment production --condition user.plan:eq:enterprise
  vercel flags rules update my-feature rule_123 --environment production --variant off
  vercel flags rules move my-feature rule_123 --environment production --position 1
  vercel flags rules remove my-feature rule_123 --environment production
  ```

- d213d27: Include build logs in `vercel inspect --logs --format json` output.
- 3b98912: Add `--limit` support to additional paginated CLI list commands and preserve next-page hints when custom limits are used.
- 8f10c0b: Skip the `Which team?` prompt when the account has exactly one team choice
  (for example a token scoped to a single team). The resolved team is shown as
  an aligned `Team` row instead, and the project picker hides
  `Choose a different team` when there is no other team to choose. Team picker
  labels now match `vc switch`: `Name (slug)`, a bold `(current)` marker, and a
  lock for teams that require SSO.
- 5b29d19: Forward alert rule scope and format flags to nested subcommands.
- 7b30856: Add `vercel dev` support for Python queue subscribers defined in `pyproject.toml`.
- c556d0d: Fix `vercel upgrade` on pnpm installs: pnpm v10+ requires approval to run dependency build scripts (e.g. esbuild's postinstall) and would prompt or skip them during the upgrade. Global pnpm upgrade commands now pre-approve the required build script via `--allow-build`, which applies to that single install only and persists no policy.
- Updated dependencies [8d25cea]
- Updated dependencies [6b2cfc6]
- Updated dependencies [0f67a94]
- Updated dependencies [dbefe95]
- Updated dependencies [89ef74f]
- Updated dependencies [8b36776]
- Updated dependencies [e12b1bd]
- Updated dependencies [7b30856]
  - @vercel/container@0.0.5
  - @vercel/static-build@2.11.5
  - @vercel/next@4.20.4
  - @vercel/python@6.49.0
  - @vercel/build-utils@13.32.3
  - @vercel/backends@0.8.22
  - @vercel/elysia@0.1.99
  - @vercel/express@0.1.113
  - @vercel/fastify@0.1.102
  - @vercel/go@3.10.2
  - @vercel/h3@0.1.108
  - @vercel/hono@0.2.102
  - @vercel/hydrogen@1.4.0
  - @vercel/koa@0.1.82
  - @vercel/nestjs@0.2.103
  - @vercel/node@5.8.23
  - @vercel/redwood@2.5.0
  - @vercel/remix-builder@5.9.1
  - @vercel/ruby@2.5.1
  - @vercel/rust@1.4.0

## 54.21.1

### Patch Changes

- 1e774e8: Preserve generated service routes when Build Output services are merged from framework output into a custom build output directory.
- c9c9edb: Add `--project` support to project-scoped flags, cache, crons, and rolling-release commands.
  - @vercel/static-build@2.11.4

## 54.21.0

### Minor Changes

- cc74129: Enable monorepo subdirectory build fixes by default (previously gated behind `VERCEL_RESOLVE_ROOT_DIRECTORY=1`), scoped to directories the workspace actually claims.

  When a project is linked in place (`apps/api/.vercel/project.json`) and `vc build` is run from that directory, the build now re-anchors to the workspace root and expresses the project as its path relative to that root — so builders trace correctly, hoisted dependencies are packaged, and `--standalone` output preserves package-manager symlinks so dependencies resolve at runtime.

  Re-anchoring only happens when an ancestor workspace manifest (`pnpm-workspace.yaml` or `package.json#workspaces`) actually declares the linked directory as a member package. Membership is decided by matching the directory's path against the manifest's declared patterns (including negations like `!apps/legacy`) plus a `package.json` existence check — pure string matching with no filesystem traversal, so large repositories and recursive patterns like `**` cost nothing. A project that merely sits inside an unrelated repository — a vendored folder, a fixture, a scratch project in a company monorepo, or a plain git repo with no workspace — is left untouched and builds from its own directory exactly as before.

  The `rootDirectory` setting is interpreted relative to the link's location and honored when it points at a folder that exists; otherwise (e.g. a redundant `apps/api` setting on a link at `apps/api`, which previously crashed with `ENOENT .../apps/api/apps/api/...`) it is ignored in favor of the link's own location and a warning is emitted.

  To restore the previous behavior, pin an earlier CLI version.

### Patch Changes

- 001a879: Do not duplicate global flags (e.g. `--scope`) in agent-output `next[]` command suggestions when the command template already carries the flag
- d15f17c: Resolve projects for `domains inspect` and `domains rm` from the domain's project-domains instead of scanning every project in the account
- 3190211: Show list help instead of transfer-in help for `vercel domains ls --help`
- 85c897e: Run framework detection during `vc build` (opt-in via `VERCEL_FRAMEWORK_DETECTION=1`): detect the framework on a project's first deployment (`VERCEL_FIRST_DEPLOYMENT=1`) when none is configured and record it as `detectedFramework` in `builds.json`, cross-check the configured framework against the source code in the background without slowing the build, and validate the build output after it is written. Adds a `detectionConfidence` annotation to framework definitions for detections that are commonly incidental (e.g. Storybook as a devDependency) so they are never suggested as a framework override.
- 3f3ca56: [cli] `integration add` now installs a product's declared agent skills after provisioning. It reads the product's `agentSkills` (public GitHub `SKILL.md` links) and runs `npx skills add` for each — prompting first in an interactive terminal (default yes), or auto-installing for non-interactive callers (agents, CI). `--format=json` stays read-only: it surfaces a `skills` array instead of installing. Non-GitHub or unparseable links are skipped.
- 3aa331b: Emit structured agent-output JSON (`project_not_found` with runnable `next` suggestions) when `vercel list <project>` does not resolve in non-interactive mode
- 24b012c: Update the CLI's `sandbox` dependency from `3.1.2` to `3.4.0`.
- d8307a7: Add a project update command for changing framework and build settings.
- Updated dependencies [6dbc280]
- Updated dependencies [4097a62]
  - @vercel/next@4.20.3
  - @vercel/python@6.48.0
  - @vercel/static-build@2.11.4

## 54.20.1

### Patch Changes

- 4b1306c: List `vercel agent-runs` in the root CLI help output.
- 0b64f51: Add missing commands to the root `vercel --help` list: `ai-gateway`, `edge-config`, `oauth-apps`, `sandbox`, and `tokens`

## 54.20.0

### Minor Changes

- b9e4f06: Add a `vercel agent-runs` command for Agent Runs observability: `list` lists Agent Runs for a project, `inspect <runId>` shows run metadata, events, usage, and subagents, `trace <runId>` shows the full trace (turns, messages, reasoning, and tool calls), and `projects` lists projects in the team with Agent Runs activity. All subcommands support `--json` for machine-readable output.

## 54.19.0

### Minor Changes

- 2c87793: Add `vercel vcr` commands to manage Vercel Container Registry repositories and images.

### Patch Changes

- 84c01ff: Add `install` as an alias for `vercel integration add`.
- 08d234f: Merge routes from generated Build Output config with builder routes when nesting Services V2 output, so framework routes and generated service or custom routes are all preserved.
- 6e004b1: Accept all marketplace integration legal documents (addendum, privacy policy, terms of service) with a single confirmation instead of one prompt each. The links are now listed together, each on its own line, before asking.

## 54.18.7

### Patch Changes

- 4d9394b: Bridge WebSocket close to response close
- c4667d3: Fix `vc build` run from a monorepo subdirectory (gated behind `VERCEL_RESOLVE_ROOT_DIRECTORY=1`).

  When a project is linked in place (`apps/api/.vercel/project.json`) and `vc build` is run from that directory, the build previously treated the linked subdirectory as the repository root. Because the project's dependencies are typically hoisted to the monorepo root above it, this broke builds in several ways that share one root cause:

  - A `rootDirectory` setting that restates the link's own location (e.g. `apps/api` for a link at `apps/api`) double-appended into `apps/api/apps/api`, failing with `ENOENT … /apps/api/apps/api/.next/package.json`.
  - With `--standalone`, the package-manager symlink that makes a dependency resolvable (`apps/api/node_modules/hono` → `../../node_modules/.pnpm/.../hono`) was skipped because its target pointed outside the subdirectory, so the deployed function failed at runtime with `Cannot find module 'hono'` even though the dependency's files were packaged.
  - Builders traced from the wrong root, so Next.js set an incorrect `outputFileTracingRoot`/`turbopack.root` (Turbopack errors; Webpack `.nft.json` omits hoisted dependencies).

  With the flag enabled, a per-directory link is resolved like a repository-level link: the repository root is detected (workspace markers, then git) and the project is expressed as its path relative to that root, so the build is anchored correctly regardless of which directory the command is run from. The `rootDirectory` setting is interpreted relative to the link's location and honored when it points at a folder that exists; otherwise (e.g. the redundant `apps/api/apps/api` case) it is ignored in favor of the link's own location and a warning is emitted. Standalone builds additionally preserve the package-manager symlinks (rather than skipping them) so dependencies resolve at runtime. Behavior is unchanged when the flag is not set.

- Updated dependencies [69892ba]
  - @vercel/rust@1.4.0
  - @vercel/node@5.8.22

## 54.18.6

### Patch Changes

- e833330: Point rolling release start at the dedicated rolling-release start API endpoint.
- Updated dependencies [cbf22bf]
  - @vercel/backends@0.8.21
  - @vercel/express@0.1.112

## 54.18.5

### Patch Changes

- 0eea3d6: Expose `cacheReason` in `vc logs` output, alongside the existing cache status, so users can see why a request was a cache MISS/BYPASS/STALE.
  - @vercel/static-build@2.11.4

## 54.18.4

### Patch Changes

- 16cf8f6: Surface the builds rate-limit upgrade hint on `vercel deploy`. The hint previously never printed (the error was dropped before conversion) and pointed at the CLI self-updater; it now renders the backend's plan-appropriate call to action (`ctaLabel`/`ctaUrl`, or legacy `action`/`link`) from the error, falling back to a plan-agnostic nudge.
- 56875d2: Remove the non-functional `vercel buy v0` subcommand; use `vercel buy credits v0` to purchase v0 credits.
- 6c5aa14: Support lazily generated Build Output `services` configs during `vc build`.

## 54.18.3

### Patch Changes

- 262e935: Fixed `vercel dev` for the `container` framework when used as a top-level build (outside of `services`).

  - The dev server now maps the container preset's `<detect>` sentinel to a discovered Dockerfile (`Dockerfile.vercel`, `Containerfile.vercel`, `Dockerfile`, or `Containerfile`), so the build is recognized instead of warning that it "did not match any source files".
  - The `@vercel/container` `build()` path no longer throws `` `vercel dev` cannot build container images from a Dockerfile `` during dev. Containers are always built from a Dockerfile/Containerfile (there is no prebuilt-image input); in dev the image is built and run locally by `startDevServer`, so `build()` returns a stable local tag without pushing to a registry.
  - The dev server no longer treats a container build output (an OCI image reference, `runtime: "container"`) as a zip-based function. It previously failed with `output.createZip is not a function` while trying to spin the image up under `fun`; container outputs are now skipped there and served by the builder's `startDevServer` instead.
  - The dev path (`startDevServer`) now discovers the `Dockerfile.vercel` / `Containerfile.vercel` opt-in markers when the container entrypoint is the `<detect>` sentinel, matching the build path. Previously it only looked for a bare `Dockerfile`, so a project using a `.vercel` marker failed with "Container service must specify an entrypoint…" even though deploys worked. The discovery helper is now shared between the build and dev paths.
  - `vercel dev` now fails fast with a clear message when the Docker daemon isn't running ("Could not connect to the Docker daemon. Start Docker…") instead of a cryptic `Container "undefined" exited (code 125) before becoming ready.`. Container start failures also now name the actual container and include the underlying Docker error output.
  - The container dev server is now reused across requests. Previously the image was rebuilt and a fresh container started on every HTTP request (the result was missing the `persistent` flag); now a live container is kept and reused for the same service, matching how other persistent builders behave.

- 9e3f9cd: [services] service name validation
- 9e3f9cd: Align `services` and `experimentalServicesV2` service-name validation with the platform schema.
- Updated dependencies [262e935]
- Updated dependencies [e05ed3c]
  - @vercel/container@0.0.4
  - @vercel/next@4.20.2
  - @vercel/static-build@2.11.4

## 54.18.2

### Patch Changes

- 1a1c745: [services] fix bare static service builds, allow services with only 'root' to resolve at @vercel/static
  - @vercel/static-build@2.11.4

## 54.18.1

### Patch Changes

- 6b49a17: Apply per-service `functions` config when building experimental V2 services. Previously, function configuration declared under `services.<name>.functions` in `vercel.json` (`experimentalTriggers`, `maxDuration`, `memory`, `architecture`, `regions`, `functionFailoverRegions`, `supportsCancellation`) was dropped at build time — only the top-level `functions` map was honored. The build now feeds each service's `functions` to its lambdas for both single-lambda builders (`@vercel/node`, etc., via `writeBuildResultV3`) and framework builders that read `config.functions` (e.g. `@vercel/next`, via the builder config). Derived `queue/v2beta` consumer groups are now scoped by the owning service name so two services that declare the same function path + topic no longer collide.
- Updated dependencies [6b49a17]
  - @vercel/build-utils@13.32.2
  - @vercel/backends@0.8.20
  - @vercel/container@0.0.3
  - @vercel/elysia@0.1.98
  - @vercel/express@0.1.111
  - @vercel/fastify@0.1.101
  - @vercel/go@3.10.2
  - @vercel/h3@0.1.107
  - @vercel/hono@0.2.101
  - @vercel/hydrogen@1.4.0
  - @vercel/koa@0.1.81
  - @vercel/nestjs@0.2.102
  - @vercel/next@4.20.1
  - @vercel/node@5.8.22
  - @vercel/python@6.47.3
  - @vercel/redwood@2.5.0
  - @vercel/remix-builder@5.9.1
  - @vercel/ruby@2.5.1
  - @vercel/rust@1.3.0
  - @vercel/static-build@2.11.4

## 54.18.0

### Minor Changes

- 4f8b5b1: - Migrate service auto-detection to V2 format.
  - Layout auto-detect now resolves via the V2 resolver and generates top-level service-targeted rewrites and per-service path transform routes.
  - CLI build and dev server merge auto-detected rewrites into the route table.

### Patch Changes

- 50276e7: Show the `flags` command in the top-level CLI help output.
- 6881d74: Use Node.js native fetch for the CLI API client, removing legacy URL parser deprecation warnings from standalone binaries while preserving proxy routing and local middleware behavior.
- 6514009: Fix CLI update notification showing a stale or incorrect version number. The update prompt now performs a fresh registry lookup before displaying the target version, and the upgrade success message reports the actually installed version instead of the prompted version.
- 69f15ee: `vercel flags ls` now uses the v2 flag list endpoint and supports filtering by `--tag`, `--created-by`, and `--maintainer-id`, plus cursor pagination via `--limit` (page size) and `--next` (resume cursor).
- c1641e4: Update integration error and warning hints to suggest the canonical `vercel integration resource` form instead of the legacy `vercel integration-resource` alias
- ee389a1: Support WebSockets for WSGI apps (e.g. Flask via `flask-sock`). The runtime now
  exposes the raw connection socket in the WSGI `environ` as `werkzeug.socket` /
  `gunicorn.socket` for WebSocket upgrade requests, and ends the request lifecycle
  once the `101` handshake is written so the platform can begin bidirectional
  streaming — matching the ASGI `websocket.accept` behavior.
- 62a884e: Simplify isolated `services` and `experimentalServicesV2` runtime outputs by emitting their function at `index` instead of `_svc/<service-name>/index`.
- Updated dependencies [66be3e0]
- Updated dependencies [62a884e]
  - @vercel/container@0.0.3
  - @vercel/backends@0.8.19
  - @vercel/go@3.10.2
  - @vercel/python@6.47.3
  - @vercel/static-build@2.11.3
  - @vercel/express@0.1.110
  - @vercel/node@5.8.21

## 54.17.3

### Patch Changes

- f76b357: Improve `vercel domains add`: skip project/deployment configuration guidance when no project is provided, return a specific error explaining only apex domains can be added without a project, treat a domain already assigned to the requested project as a success instead of failing with an "assigned to another project" error, and point users to `vercel domains verify <domain>` for DNS configuration instead of printing hardcoded DNS records.
- Updated dependencies [4b90a10]
- Updated dependencies [34b2c4c]
  - @vercel/go@3.10.1
  - @vercel/python@6.47.2
  - @vercel/static-build@2.11.3

## 54.17.2

### Patch Changes

- 6eb572e: Add `vercel edge-config backups` for listing, inspecting, and restoring Edge Config backups.

  Examples:

  - `vercel edge-config backups my-store`
  - `vercel edge-config backups my-store --backup-version <backup-version-id> --format json`
  - `vercel edge-config backups my-store --restore <backup-version-id> --yes`

- 7cecf55: Make hand-written service-targeted route/rewrite `destination` config less repetitive and verbose by making the `type` discriminator optional.

  ```diff
   {
     "rewrites": [{
  -    "type": "service",
       "service": "my_backend",
       "path": "/api/$1"
     }]
   }
  ```

  The explicit `{ "type": "service", "service": NAME }` format continues to
  validate. Normalized route output continues to include `"type": "service"`, so
  machine-facing config remains canonical.

- 5d37c78: Handle deployments containing very large files without crashing. Files larger than Node's `fs.readFile` limit (~2 GiB) are now hashed and uploaded by streaming instead of being read into a single Buffer (which threw `ERR_FS_FILE_TOO_LARGE` — "File size ... is greater than 2 GiB"), and the CLI upload progress no longer assumes every file is held in memory. When a file still exceeds the server's per-request upload limit (HTTP 413), the CLI now suggests `--archive=tgz`, which uploads the deployment in smaller chunks.
  - @vercel/build-utils@13.32.1
  - @vercel/next@4.20.1
  - @vercel/redwood@2.5.0
  - @vercel/rust@1.3.0
  - @vercel/static-build@2.11.3

## 54.17.1

### Patch Changes

- 2f85145: Expose ordering controls, returned ordering metadata, and a `--prod` shortcut for metrics queries, and update Speed Insights metric examples.
- aeb8bf1: `vc build` now writes `experimentalServicesV2` services into the Build Output API `config.json` `services` array (previously only `experimentalServices` were included), so V2 services are recorded on the deployment.
- Updated dependencies [d538795]
  - @vercel/next@4.20.1

## 54.17.0

### Minor Changes

- 222d43b: Fix websocket upgrade events for services V2.

### Patch Changes

- 96e9513: Add `vercel deploy --dry` to inspect the detected framework preset and local deployment file set without uploading or creating a deployment, with complete JSON output for non-TTY consumers.
- 801b8e2: [vc dev] Remove the trailing slash from service binding URL env vars injected by `vercel dev`.
- 82bda7d: Fix the deploy size-limit warning so it prints the skipped file and plan upgrade link instead of crashing.
- 3f0488d: Surface the `action`/`link` (and newer `ctaLabel`/`ctaUrl`) fields on `repo_links_exceeded_limit` errors from `vercel git connect` instead of dropping them, so users hitting the projects-per-repository limit see the relevant next step and URL.
- 8dc4702: Fix `vercel dev` for standalone Node servers, including projects without a `package.json`, and reuse the server process between requests.
- Updated dependencies [09743c6]
- Updated dependencies [03fbb1c]
- Updated dependencies [8dc4702]
  - @vercel/container@0.0.2
  - @vercel/backends@0.8.18
  - @vercel/build-utils@13.32.1
  - @vercel/static-build@2.11.3
  - @vercel/elysia@0.1.97
  - @vercel/express@0.1.109
  - @vercel/fastify@0.1.100
  - @vercel/go@3.10.0
  - @vercel/h3@0.1.106
  - @vercel/hono@0.2.100
  - @vercel/hydrogen@1.4.0
  - @vercel/koa@0.1.80
  - @vercel/nestjs@0.2.101
  - @vercel/next@4.20.0
  - @vercel/node@5.8.21
  - @vercel/python@6.47.1
  - @vercel/redwood@2.5.0
  - @vercel/remix-builder@5.9.1
  - @vercel/ruby@2.5.1
  - @vercel/rust@1.3.0

## 54.16.0

### Minor Changes

- 9fb2976: Add `services` as the canonical multi-service project configuration and keep `experimentalServicesV2` as a deprecated backwards-compatible alias.
- 260b0be: Support the VQS idempotency key header in the local development server.

### Patch Changes

- 6a43bf2: Adding 2 additional headers to Vercel API calls
- 186014d: Fix `vc dev` erroring with "Project framework is set to 'services', but no
  services are declared" for `experimentalServicesV2` (`services`) projects. When
  the dev server already has resolved services, it now skips zero-config builder
  detection and lets the services orchestrator build and run them. Previously
  `detectBuilders` ran with the remote `framework: "services"` setting but no
  service config threaded in, which failed even though detection had succeeded.
- 186014d: Add an experimental container service runtime. A service with
  `runtime: "container"` either builds its `Dockerfile`/`Containerfile` and pushes
  the resulting OCI image to the Vercel Container Registry (VCR), or passes a
  prebuilt image reference through as build output.

  - **`@vercel/container`** (new builder): authenticates to VCR with the project's
    `VERCEL_OIDC_TOKEN`, ensures the repository exists, builds and pushes the
    image, and emits a digest-pinned reference in `handler` (container functions
    are `type: "Lambda"` with `runtime: "container"`; the platform surfaces
    `handler` as the image downstream). Uses `docker` on developer machines and
    `buildah` (daemonless) in the Vercel build container behind a shared
    `ContainerEngine` interface. Supports `vc dev` via `startDevServer` (local
    build/run, env parity, log forwarding) and `prepareCache` for buildah layer
    reuse between builds. Build flow is instrumented with tracing spans
    (non-secret diagnostics) and debug logging gated on `BUILDER_DEBUG`.
  - **`@vercel/build-utils`**: add the `ContainerImage` build-output type.
  - **`@vercel/fs-detectors`**: resolve container services from `vercel.json`
    (the `services` config and its deprecated `experimentalServices` /
    `experimentalServicesV2` aliases). A `Dockerfile`, `Containerfile`, or
    `*.dockerfile` entrypoint triggers a build; any other entrypoint is treated as
    a prebuilt OCI image reference.
  - **`vercel`**: wire container output into `vercel build` result writing and
    config validation.

  Buildah specifics in the build container: host networking for `RUN` steps,
  native `overlay` storage on the XFS `/vercel` volume (deferring to the image's
  `storage.conf`), zstd push compression, and registry credentials read from the
  provisioned auth file when present. Several knobs are available for debugging:
  `VERCEL_CONTAINER_ENGINE`, `VERCEL_VCR_STRICT_STORAGE`,
  `VERCEL_VCR_DISABLE_LAYER_CACHE`, and `VERCEL_VCR_FORCE_LOGIN`.

- 007af8f: Deduplicate the team billing settings URL into a shared `getTeamBillingUrl` helper.
- edb7256: [vc dev] Apply route `transforms` under `vercel dev`.
- 1c5d3b3: Fixed scope resolution for Northstar accounts whose username collides with the slug of their default team.

  - Commands now scope API requests to the Northstar default team on every invocation, not just at login. Previously the default team was resolved for display (`vc whoami` showing "Active team: my-user") while requests were sent with no `teamId`, silently scoping to the resource-less personal account. This caused commands like `vc projects ls` to report "No projects found" even though the team has projects.
  - `--scope <name>` now resolves against the user's teams before falling back to personal-account handling. A team whose slug matches the user's username (e.g. a Northstar default team) can now be selected by name instead of being rejected with "You cannot set your Personal Account as the scope."

- ded2d92: Refresh `VERCEL_OIDC_TOKEN` after `vercel link` without overwriting other
  variables or formatting in an existing `.env.local` file.
- Updated dependencies [fdb6121]
- Updated dependencies [9fb2976]
- Updated dependencies [186014d]
- Updated dependencies [186014d]
- Updated dependencies [186014d]
- Updated dependencies [e6759d0]
- Updated dependencies [68ed45c]
- Updated dependencies [cb0988f]
  - @vercel/backends@0.8.17
  - @vercel/build-utils@13.32.0
  - @vercel/container@0.0.1
  - @vercel/go@3.10.0
  - @vercel/next@4.20.0
  - @vercel/elysia@0.1.96
  - @vercel/express@0.1.108
  - @vercel/fastify@0.1.99
  - @vercel/h3@0.1.105
  - @vercel/hono@0.2.99
  - @vercel/hydrogen@1.4.0
  - @vercel/koa@0.1.79
  - @vercel/nestjs@0.2.100
  - @vercel/node@5.8.20
  - @vercel/python@6.47.1
  - @vercel/redwood@2.5.0
  - @vercel/remix-builder@5.9.1
  - @vercel/ruby@2.5.1
  - @vercel/rust@1.3.0
  - @vercel/static-build@2.11.2

## 54.15.1

### Patch Changes

- b14be80: `vercel inspect` now supports Vercel dashboard URLs and deployment IDs without prefixes.
- 2158ab6: [vc dev] Add support to `experimentalServicesV2` for bindings in `vc dev`
- Updated dependencies [2158ab6]
  - @vercel/build-utils@13.31.1
  - @vercel/node@5.8.19
  - @vercel/go@3.9.2
  - @vercel/ruby@2.5.1
  - @vercel/backends@0.8.16
  - @vercel/elysia@0.1.95
  - @vercel/express@0.1.107
  - @vercel/fastify@0.1.98
  - @vercel/h3@0.1.104
  - @vercel/hono@0.2.98
  - @vercel/hydrogen@1.4.0
  - @vercel/koa@0.1.78
  - @vercel/nestjs@0.2.99
  - @vercel/next@4.19.1
  - @vercel/python@6.47.1
  - @vercel/redwood@2.5.0
  - @vercel/remix-builder@5.9.1
  - @vercel/rust@1.3.0
  - @vercel/static-build@2.11.1

## 54.15.0

### Minor Changes

- 8dec9ea: Add deploy-manifest as an extension of project manifest.
- d99dbf8: Add `vercel domains verify <domain>` for DNS misconfiguration feedback. The command checks the domain's DNS configuration, reports dashboard-aligned configuration and project-verification states, triggers a verification re-check when needed, and lists actionable fixes: recommended A/CNAME records, Vercel nameservers, conflicting records, DNSSEC guidance, and the TXT ownership challenge. Domains eligible for automatic configuration also receive a Domain Connect URL, with manual DNS guidance as a fallback. Supports `--project`, `--strict`, and `--format json`; non-interactive runs emit structured status, simultaneous issue details, automatic-configuration metadata, and shell-safe, context-preserving next commands. Human and structured output share one diagnosis so status, remediation, and exit behavior stay consistent. The command exits non-zero when action is required so scripts and agents can gate on it.
- a5245fd: Add `vercel flags segments` commands for listing, inspecting, creating, updating, and deleting feature flag segments.

  Examples:

  ```bash
  vercel flags segments ls
  vercel flags segments inspect beta-users --json
  vercel flags segments create beta-users --label "Beta users" --add include:user.id=user_123 --add include:user.id=user_456
  vercel flags segments create enterprise-users --label "Enterprise users" --add rule:user.plan:eq:enterprise
  vercel flags segments update beta-users --add include:user.id=user_789 --remove include:user.id=user_123
  vercel flags segments update enterprise-users --add rule:user.email:ends-with:@company.com --remove rule:user.plan:eq:pro
  vercel flags segments update enterprise-users --data '{"rules":[],"include":{"user":{"email":[{"value":"me@company.com"}]}},"exclude":{}}'
  vercel flags segments rm beta-users --yes
  ```

### Patch Changes

- 970b82b: Fix Windows standalone binary builds with the custom Node.js 24 small-ICU runtime and a compatible Windows toolchain.
- c4afec8: [routing-utils] support `request.path` transforms on routes and high-level rewrites, lowering path-to-regexp parameters such as `/:path*` to low-level capture references such as `/$1`
  [config] support request path transforms in the router builder
  [cli] preserve request path transform syntax and environment metadata across AI/manual route edits
- 300af0d: Increase Connex setup polling timeout to 115 minutes.
- 4253eaa: Avoid applying the current Git branch to explicitly selected projects in `vc logs`, and follow the latest READY production deployment when using `--project --follow`.
- a19feac: Rename the `gantt` value for `vercel traces get --view` to `waterfall`.
- Updated dependencies [8dec9ea]
- Updated dependencies [95d8879]
- Updated dependencies [82b3c3c]
- Updated dependencies [3afdb18]
- Updated dependencies [96e3137]
- Updated dependencies [f5fe588]
- Updated dependencies [04f830c]
- Updated dependencies [f076559]
  - @vercel/build-utils@13.31.0
  - @vercel/python@6.47.1
  - @vercel/static-build@2.11.0
  - @vercel/ruby@2.5.0
  - @vercel/backends@0.8.15
  - @vercel/elysia@0.1.94
  - @vercel/express@0.1.106
  - @vercel/fastify@0.1.97
  - @vercel/go@3.9.1
  - @vercel/h3@0.1.103
  - @vercel/hono@0.2.97
  - @vercel/hydrogen@1.4.0
  - @vercel/koa@0.1.77
  - @vercel/nestjs@0.2.98
  - @vercel/next@4.19.1
  - @vercel/node@5.8.18
  - @vercel/redwood@2.5.0
  - @vercel/remix-builder@5.9.1
  - @vercel/rust@1.3.0

## 54.14.5

### Patch Changes

- d1e1d69: Stop prompting to install the Vercel plugin after login and link commands.
- 7aa52be: Show bounded progress while upgrading native and package-installed CLIs, and
  report when no newer version is available without running the installer.
- e2043e6: Build standalone Vercel CLI binaries with Node.js 24.14.1.
- Updated dependencies [94671a4]
- Updated dependencies [d4547af]
- Updated dependencies [bc6f22f]
- Updated dependencies [f530cd5]
  - @vercel/go@3.9.1
  - @vercel/next@4.19.1
  - @vercel/python@6.47.0

## 54.14.4

### Patch Changes

- 4e11013: Keep Build Output API output at the root when generated `experimentalServicesV2` config identifies an already-built entrypoint as a service, and disable immutable static asset env flags for service-specific builds.
- Updated dependencies [480ee7c]
  - @vercel/python@6.46.1
  - @vercel/static-build@2.10.3

## 54.14.3

### Patch Changes

- efc1811: Add `vercel blob signed-token` and `vercel blob presign` commands, and allow `blob presign` to accept explicit delegation/client-signing tokens or issue them automatically when omitted.
- 7d29e22: Fix the `vercel metrics` function duration example to use the supported metric name.
- 9afe46d: Unhide the `flags` command in CLI help output.
- fe6d98b: Add WebSocket support for Python ASGI applications via vendored wsproto
- Updated dependencies [e84cf48]
- Updated dependencies [0d9bc23]
  - @vercel/python@6.46.0
  - @vercel/node@5.8.17

## 54.14.2

### Patch Changes

- 8e56ad5: Add experimental shim to enable Next.js WebSocket upgrade support in `vc dev`.
- 07d3fe2: [cli] Add `traces create` as an alias for `curl --trace`

## 54.14.1

### Patch Changes

- 3d6f057: [cli] Make `vercel blob` store commands work non-interactively for agents
- 28dda45: Update Claude Code Vercel plugin prompts and remember accepted plugin updates for future automatic updates.
- d55310f: Add CLI UX guidance and improve CLI output consistency.
- b341a19: Improve CLI version output: the native binary now prints `Vercel CLI <version>` without the Node.js suffix, and `vercel upgrade` reports the version it upgraded to and says "No upgrade available" when already on the latest version.
- 7f5f0f2: Fix telemetry flushing when running the CLI as a native binary.
- 7866d3d: Allow `vercel buy addon customEnvironment <quantity>` by adding `customEnvironment` to the CLI add-on allowlist and help examples.
- b7fbaec: Improve `vc metrics`: source groupable dimensions from the metric schema instead of a hardcoded list, preserve the requested time bounds so the query endpoint owns bucket rounding, and add an optional `--bucket-timezone` flag for calendar bucket alignment (it only affects bucket boundaries, not the `--since`/`--until` range or output timestamps).
- e9aa6f5: Remove hidden `--functions-beta` / `--no-functions-beta` deploy flags and the size-limit hint messaging
- fd26487: Remove deprecated `public` from deployment test fixtures and helpers, and stop the CLI from sending the removed `public` field on deploy (including the `--public` flag).
- 5ed337e: Allow `vercel metrics` to combine repeated `--filter`/`-f` values with OData `and`.
- aeea9f2: Render the ▲ gutter once per deploy summary: on the Aliased row, falling back to the Production row when no Aliased row will print (`--no-wait`, `--skip-domain`)
- Updated dependencies [e9aa6f5]
  - @vercel/python@6.45.1

## 54.14.0

### Minor Changes

- 210748e: [cli] Add `vercel ai-gateway rules` add/list/edit/remove commands

### Patch Changes

- Updated dependencies [d712d41]
- Updated dependencies [dbb31fc]
- Updated dependencies [f7f0003]
  - @vercel/python@6.45.0

## 54.13.0

### Minor Changes

- 128ad88: Add `--category` / `-c` filter to `vercel integration discover` and a new `vercel integration categories` subcommand. The filter scopes marketplace integrations to a single category (e.g. `storage`, `ai`, `monitoring`) — filtering happens server-side. The new `categories` subcommand lists the valid slugs (`Slug | Title` table or `--json` for scripts/agents).

### Patch Changes

- Updated dependencies [c453e66]
  - @vercel/backends@0.8.14
  - @vercel/static-build@2.10.3
  - @vercel/express@0.1.105

## 54.12.2

### Patch Changes

- Updated dependencies [4421ad9]
  - @vercel/backends@0.8.13
  - @vercel/static-build@2.10.3
  - @vercel/express@0.1.104

## 54.12.1

### Patch Changes

- 800286e: `vercel connect create --data` now accepts `@<path>` to read the JSON from a file and `@-` to read it from stdin, so non-managed connector credentials (e.g. client secrets) no longer have to be passed inline where they leak into shell history and process listings. Inline `--data` still works but now warns when it looks like it contains a secret.
- 800286e: Strip ANSI escape sequences from team-controlled connector names, UIDs, and project names in all `vercel connect` command output (`attach`, `detach`, `remove`, `revoke-tokens`, and the `list` table's type/projects cells), not just the `list` UID/name cells. Prevents terminal escape injection from maliciously-named connectors visible across a team.
- 1e64d1f: Added `vc api --spec-url <url>` for loading endpoints from a custom OpenAPI spec instead of the default public Vercel spec. Custom specs are fetched fresh, can use the current CLI token to pass Vercel deployment protection via the SSO handshake, and replace the public spec entirely for listing, interactive selection, and tag/operation resolution.
- Updated dependencies [52f005f]
- Updated dependencies [2d2aad9]
- Updated dependencies [01e18e8]
  - @vercel/backends@0.8.12
  - @vercel/build-utils@13.30.0
  - @vercel/next@4.19.0
  - @vercel/elysia@0.1.93
  - @vercel/express@0.1.103
  - @vercel/fastify@0.1.96
  - @vercel/go@3.9.0
  - @vercel/h3@0.1.102
  - @vercel/hono@0.2.96
  - @vercel/hydrogen@1.4.0
  - @vercel/koa@0.1.76
  - @vercel/nestjs@0.2.97
  - @vercel/node@5.8.17
  - @vercel/python@6.44.1
  - @vercel/redwood@2.5.0
  - @vercel/remix-builder@5.9.1
  - @vercel/ruby@2.4.0
  - @vercel/rust@1.3.0
  - @vercel/static-build@2.10.3

## 54.12.0

### Minor Changes

- 5757bca: [services] add support to `vc dev` for `experimentalServicesV2`.

### Patch Changes

- 663307f: Fix CLI self-upgrade failing with `EUNSUPPORTEDPROTOCOL` inside pnpm/yarn workspaces
- 32a730e: Elevate maximum maxDuration to 1800s
- Updated dependencies [4637f0a]
- Updated dependencies [32a730e]
- Updated dependencies [c5d53d7]
- Updated dependencies [a5034c1]
- Updated dependencies [0c4ea01]
  - @vercel/python@6.44.1
  - @vercel/build-utils@13.29.1
  - @vercel/remix-builder@5.9.1
  - @vercel/go@3.9.0
  - @vercel/node@5.8.16
  - @vercel/static-build@2.10.2
  - @vercel/backends@0.8.11
  - @vercel/elysia@0.1.92
  - @vercel/express@0.1.102
  - @vercel/fastify@0.1.95
  - @vercel/h3@0.1.101
  - @vercel/hono@0.2.95
  - @vercel/hydrogen@1.4.0
  - @vercel/koa@0.1.75
  - @vercel/nestjs@0.2.96
  - @vercel/next@4.18.0
  - @vercel/redwood@2.5.0
  - @vercel/ruby@2.4.0
  - @vercel/rust@1.3.0

## 54.11.1

### Patch Changes

- 8d8e871: Evaluate the `maxDuration` upper bound at validation time so `VERCEL_CLI_SKIP_MAX_DURATION_LIMIT` works regardless of import order.

  The gate was read when `@vercel/build-utils`' `functionsSchema` was constructed and when the CLI compiled its `vercel.json` validator — both at module load. Any process that imports these modules before setting the env var baked in the default 900-second maximum and ignored the flag, failing with `Invalid vercel.json - functions[...].maxDuration should be <= 900`.

  `@vercel/build-utils` now exposes `getFunctionsSchema()`, which reads the limit at call time (the existing `functionsSchema` const is kept but deprecated). The CLI builds and compiles its config validator lazily, caching one validator per resolved limit, so setting the variable after import takes effect. Default behavior is unchanged — the 900s maximum, the lower bound, and the integer check are all still enforced when the variable is unset.

- Updated dependencies [8d8e871]
  - @vercel/build-utils@13.29.0
  - @vercel/backends@0.8.10
  - @vercel/elysia@0.1.91
  - @vercel/express@0.1.101
  - @vercel/fastify@0.1.94
  - @vercel/go@3.8.0
  - @vercel/h3@0.1.100
  - @vercel/hono@0.2.94
  - @vercel/hydrogen@1.4.0
  - @vercel/koa@0.1.74
  - @vercel/nestjs@0.2.95
  - @vercel/next@4.18.0
  - @vercel/node@5.8.15
  - @vercel/python@6.44.0
  - @vercel/redwood@2.5.0
  - @vercel/remix-builder@5.9.0
  - @vercel/ruby@2.4.0
  - @vercel/rust@1.3.0
  - @vercel/static-build@2.10.1

## 54.11.0

### Minor Changes

- fc7b557: Ensure project manifest includes framework for non-service builds.

### Patch Changes

- bc8dc95: Fix the darwin-arm64 native CLI binary crashing with SIGSEGV on most commands. The custom Node
  runtime was stripped with bare `strip`, which removes the exported `napi_*` symbols that native
  addons (`@napi-rs/keyring`) bind against at dlopen time. The runtime is now stripped with
  `strip -SXx`, which keeps exported symbols. Also makes the `@vercel/vc-native` bin shim launch
  the platform binary directly when the postinstall script did not run (pnpm blocks dependency
  build scripts by default), instead of always failing.
- bc8dc95: Fix `vercel upgrade` crashing with `ENOENT: no such file or directory, realpath '…/.pkg-staging/pkg.js'`
  in the native binary. The command tried to `realpath` `process.argv[1]`, which points into the binary's
  virtual filesystem snapshot. Native installs now detect the package manager (npm, pnpm, or yarn) from
  the binary's real install location and suggest the matching global upgrade command.

## 54.10.3

### Patch Changes

- 4f82914: Bump the embedded `sandbox` CLI to 3.1.2 (`@vercel/sandbox` 2.1.1) to fix `vc sandbox` commands crashing with a segmentation fault.
  - @vercel/node@5.8.14

## 54.10.2

### Patch Changes

- 0f7844c: Fix the native CLI binary crashing on auth commands (`login`, `whoami`, `logout`, and any
  command that reads config) with `ERR_MODULE_NOT_FOUND: '@vercel/cli-auth'`. The package is now
  staged into the binary. The binary release is also hardened with a real command smoke test and a
  build-time check that every statically-imported dependency is bundled, so a binary missing a
  required package can no longer be released.
- Updated dependencies [78e5d4f]
  - @vercel/static-build@2.10.0
  - @vercel/hydrogen@1.4.0
  - @vercel/redwood@2.5.0
  - @vercel/remix-builder@5.9.0
  - @vercel/next@4.18.0

## 54.10.1

### Patch Changes

- Updated dependencies [4e849dd]
  - @vercel/build-utils@13.28.0
  - @vercel/next@4.17.6
  - @vercel/backends@0.8.9
  - @vercel/elysia@0.1.90
  - @vercel/express@0.1.100
  - @vercel/fastify@0.1.93
  - @vercel/go@3.8.0
  - @vercel/h3@0.1.99
  - @vercel/hono@0.2.93
  - @vercel/hydrogen@1.3.8
  - @vercel/koa@0.1.73
  - @vercel/nestjs@0.2.94
  - @vercel/node@5.8.14
  - @vercel/python@6.44.0
  - @vercel/redwood@2.4.15
  - @vercel/remix-builder@5.8.6
  - @vercel/ruby@2.4.0
  - @vercel/rust@1.3.0
  - @vercel/static-build@2.9.39

## 54.10.0

### Minor Changes

- 0774460: Bump @vercel/prepare-flags-definitions

### Patch Changes

- f6a6e55: Only offer the Claude Code plugin in projects that have actually been used with Claude Code. Previously the prompt could appear in any directory as long as a `~/.claude` directory existed on disk. The CLI now checks whether the current project (walking up from the working directory) appears in Claude Code's per-project history before offering the plugin.
- a4f7dc9: CLI help and command-schema cleanups from the docs audit:

  - `blob`: remove orphan `addStoreSubcommand`, `removeStoreSubcommand`, and `getStoreSubcommand` exports that duplicated the wired `create-store` / `delete-store` / `get-store` specs. Handlers and telemetry now import the actual wired subcommand definitions.
  - `dns list`: the `<domain>` argument is now declared `required: false` to match the runtime, which already supports listing every domain's records when no argument is given.
  - `routes delete`: declare the `<name-or-id>` argument as `multiple: true` so the help synopsis and schema match the variadic behavior already supported by the handler and shown in the existing examples.
  - `init`: fix the "Initialize example project into specified directory" help example, which was missing the `init` literal (`vercel <example> <dir>` → `vercel init <example> <dir>`).
  - `promote status` and `rollback status`: declare `--timeout` on the `status` subcommand options so `--help` matches the examples (`promote status --timeout 30s`, `rollback status --timeout 30s`). The flag is also kept on the parent command, where parsing actually happens.

- 33efa25: Added non-managed Connex connector creation with `--data` and optional `--connector-type`.
- 3a2d61e: Add `vercel domains search <query>` for client-side Domain Discovery with fast bulk availability and registrar pricing, renewal pricing, `--available` and exact TLD filters, ordering, candidate windows of up to 200 domains, and JSON output.
- c5eeb30: Gate the client-side 900-second `maxDuration` upper bound behind the `VERCEL_CLI_SKIP_MAX_DURATION_LIMIT` environment variable. The limit is now owned by a single helper in `@vercel/build-utils` instead of being hardcoded in multiple validators. When the variable is set to `1`, the client-side maximum is skipped and validation defers to the server. Default behavior is unchanged — the maximum, the lower bound, and the integer check are all still enforced when the variable is unset.
- 9f9eed3: Nest Build Output API files for `experimentalServicesV2` under `.vercel/output/services/<name>`.
- fb30b76: Strip ANSI escape sequences from connector UID and name cells in `connect list` table output.
- Updated dependencies [c5eeb30]
- Updated dependencies [09c39af]
  - @vercel/build-utils@13.27.2
  - @vercel/static-build@2.9.38
  - @vercel/backends@0.8.8
  - @vercel/elysia@0.1.89
  - @vercel/express@0.1.99
  - @vercel/fastify@0.1.92
  - @vercel/go@3.8.0
  - @vercel/h3@0.1.98
  - @vercel/hono@0.2.92
  - @vercel/hydrogen@1.3.8
  - @vercel/koa@0.1.72
  - @vercel/nestjs@0.2.93
  - @vercel/next@4.17.5
  - @vercel/node@5.8.13
  - @vercel/python@6.44.0
  - @vercel/redwood@2.4.15
  - @vercel/remix-builder@5.8.6
  - @vercel/ruby@2.4.0
  - @vercel/rust@1.3.0

## 54.9.1

### Patch Changes

- f5ab607: [evals] Shrink eval result uploads and fix run discovery

  The eval ingest transform (`transform-agent-eval-to-canonical.js`) now excludes raw transcripts (`transcript-raw.jsonl`) from the `--upload-artifacts all` path, roughly halving each ingest payload. The parsed `transcript.json` is still uploaded and still read for `resolvedModels` metadata.

  It also normalizes provider-prefixed model paths before upload. Models that resolve to `provider/model` (e.g. `openai/gpt-5.5-pro`) write results one directory deeper, pushing the timestamp past the `experiment/model/timestamp` shape the ingest endpoint discovers runs from, which previously failed with `Could not discover any experiment/model/timestamp runs`. The model is now collapsed to a single segment (`openai-gpt-5.5-pro`) so discovery succeeds.

- 2b31813: Fix `vc build --standalone` failing to zip Lambdas when run from a monorepo
  subdirectory. When dependencies are hoisted to the monorepo root (e.g. pnpm's
  `node_modules/.pnpm/...`), the recorded function file paths could escape the
  function root (`../../node_modules/...`), which later caused zipping to fail
  with `invalid relative path: ../../node_modules/...`. These paths are now
  re-anchored inside the function so the standalone output is self-contained.
- 252c6eb: [cli] Show `claim` in `vercel integration resource --help`

  The `claim` subcommand was missing from `resourceSubcommand.subcommands`, so `vercel integration resource --help` only listed `connect`, `disconnect`, `remove`, and `create-threshold`. The legacy `vercel integration-resource --help` and the dispatcher's runtime resolution both already included `claim` — this was purely a help/discoverability gap on the canonical nested path. Adds `claimSubcommand` to the subcommand list and updates the parent description accordingly.

- 0a170fd: [services] wire `experimentalServicesV2` into `fs-detectors`.
- Updated dependencies [aeb5bfa]
- Updated dependencies [0a170fd]
  - @vercel/backends@0.8.7
  - @vercel/build-utils@13.27.1
  - @vercel/static-build@2.9.37
  - @vercel/elysia@0.1.88
  - @vercel/express@0.1.98
  - @vercel/fastify@0.1.91
  - @vercel/go@3.8.0
  - @vercel/h3@0.1.97
  - @vercel/hono@0.2.91
  - @vercel/hydrogen@1.3.8
  - @vercel/koa@0.1.71
  - @vercel/nestjs@0.2.92
  - @vercel/next@4.17.5
  - @vercel/node@5.8.12
  - @vercel/python@6.44.0
  - @vercel/redwood@2.4.15
  - @vercel/remix-builder@5.8.6
  - @vercel/ruby@2.4.0
  - @vercel/rust@1.3.0

## 54.9.0

### Minor Changes

- fb4fb2d: Add support for claiming sandbox marketplace resources (Stripe, Shopify) from the CLI. `integration list` shows a new `Claim` column, `integration-resource claim <name>` opens the provider claim URL in the browser and polls until completion, and `integration add` offers to claim sandbox resources after provisioning with new `--claim` / `--no-claim` flags.

### Patch Changes

- 338cc35: Add isPackageInstalled util for detecting dependencies during build.
  Fix Vercel Flags dependency detection for emitting datafiles during builds with OIDC tokens.
- Updated dependencies [338cc35]
  - @vercel/build-utils@13.27.0
  - @vercel/backends@0.8.6
  - @vercel/elysia@0.1.87
  - @vercel/express@0.1.97
  - @vercel/fastify@0.1.90
  - @vercel/go@3.8.0
  - @vercel/h3@0.1.96
  - @vercel/hono@0.2.90
  - @vercel/hydrogen@1.3.8
  - @vercel/koa@0.1.70
  - @vercel/nestjs@0.2.91
  - @vercel/next@4.17.5
  - @vercel/node@5.8.11
  - @vercel/python@6.44.0
  - @vercel/redwood@2.4.15
  - @vercel/remix-builder@5.8.6
  - @vercel/ruby@2.4.0
  - @vercel/rust@1.3.0
  - @vercel/static-build@2.9.36

## 54.8.0

### Minor Changes

- fddeb55: Add configurable credentials storage handling across the CLI auth stack. Storage of credentials can be configured by the new `credStorage` key in global `config.json` or the new `VERCEL_TOKEN_STORAGE` environment variable. The environment variable takes precedence over the configuration key. Accepted values are `file` (store credentials in `auth.json`), `keyring` (store credentials in system keyring, e.g macOS Keychain or Secrets Service on Linux), and `auto` (try storing in keyring if available, fall back to `file` if keyring is not available).

  `@vercel/oidc` supports keyring-stored authentication credentials by delegating the OIDC minting to the CLI executable via `@vercel/cli-exec`.

### Patch Changes

- a869874: [connect] Rename user-facing "client" references to "connector"

  Updates the `vercel connect` CLI commands to use the official "connector" terminology in all user-facing surfaces: help text argument names (remove/attach/detach), usage strings in error messages, and the `--format=json` output key (`clients` → `connectors`) for `vercel connect list`.

- 200aa3b: [connect] Forward `--scopes` and `--installation-id` into the authorize/install recovery URL

  When `vercel connect token` hits an action-required error (`user_authorization_required` or `client_installation_required`), the CLI builds an authorize/install URL for the user to complete consent in the browser. Previously this URL carried only `teamId` and `request_code`, dropping the `--scopes` and `--installation-id` the user supplied. As a result the consent flow fell back to provider defaults (e.g. Slack's `users.profile:read`), and the post-authorization token retry mismatched the requested scopes. The CLI now forwards `scopes` (comma-joined) and `installationId` as query params, which the authorize and install endpoints already accept.

- 3019788: [services] Remove the `services` field from `vercel.json` and the `VERCEL_USE_SERVICES` gate.
- fe893ec: [services] Add `experimentalServicesV2` field to `vercel.json` implementing the new schema for services.
- d22d812: [cli] Nest `integration-resource` under `integration resource` and add `integration resource connect`

  The marketplace resource subcommands (`disconnect`, `remove`, `create-threshold`) are now discoverable under `vercel integration resource <sub>`. The standalone `vercel integration-resource` and `vc ir` forms still work as hidden aliases — no scripts or tests break.

  Adds a new `vercel integration resource connect <resource> [project]` command (the inverse of `disconnect`). Accepts `--environment` (repeatable, defaults to all three), `--prefix` for env var namespacing, `--yes`, and `--format=json`. Defaults to the project linked in the current directory when `<project>` is omitted.

  Tightens `disconnect` to error (exit 1) when the specified project is not connected to the resource, instead of exiting 0 with a "not found" message.

  Both commands emit a structured `outputAgentError` payload with `reason: confirmation_required` and a `next: [{command}]` retry hint when run in non-interactive / agent mode without `--yes`. When `connect` fails because an env var with the same name already exists on the target project, the error names the conflicting variable and suggests `--prefix` or `vercel env rm` as remediation.

- Updated dependencies [3019788]
- Updated dependencies [fe893ec]
- Updated dependencies [fddeb55]
  - @vercel/build-utils@13.26.6
  - @vercel/cli-auth@0.3.0
  - @vercel/cli-config@0.2.0
  - @vercel/backends@0.8.5
  - @vercel/elysia@0.1.86
  - @vercel/express@0.1.96
  - @vercel/fastify@0.1.89
  - @vercel/go@3.8.0
  - @vercel/h3@0.1.95
  - @vercel/hono@0.2.89
  - @vercel/hydrogen@1.3.8
  - @vercel/koa@0.1.69
  - @vercel/nestjs@0.2.90
  - @vercel/next@4.17.5
  - @vercel/node@5.8.10
  - @vercel/python@6.44.0
  - @vercel/redwood@2.4.15
  - @vercel/remix-builder@5.8.6
  - @vercel/ruby@2.4.0
  - @vercel/rust@1.3.0
  - @vercel/static-build@2.9.35

## 54.7.1

### Patch Changes

- 1180675: Revert "[flags] fix dep detection for build embedding (#16242)"
- Updated dependencies [1180675]
  - @vercel/build-utils@13.26.5
  - @vercel/backends@0.8.4
  - @vercel/elysia@0.1.85
  - @vercel/express@0.1.95
  - @vercel/fastify@0.1.88
  - @vercel/go@3.8.0
  - @vercel/h3@0.1.94
  - @vercel/hono@0.2.88
  - @vercel/hydrogen@1.3.8
  - @vercel/koa@0.1.68
  - @vercel/nestjs@0.2.89
  - @vercel/next@4.17.5
  - @vercel/node@5.8.9
  - @vercel/python@6.44.0
  - @vercel/redwood@2.4.15
  - @vercel/remix-builder@5.8.5
  - @vercel/ruby@2.4.0
  - @vercel/rust@1.3.0
  - @vercel/static-build@2.9.34

## 54.7.0

### Minor Changes

- 0b4e1ef: Add `vercel connect revoke-tokens` subcommand to revoke tokens issued from a connector.

### Patch Changes

- ba6e7c6: Internal: fix `_deploy` eval grader passing `--token ""` in the Docker sandbox where `VERCEL_TOKEN` isn't in process env. Only pass `--token` when set; CLI falls back to `auth.json` otherwise.
- 92988c2: Handle sensitive Environment Variable pull challenges in the CLI.
- 3986bb0: Stop retrying intentionally aborted requests so the CLI exits promptly after a deployment is ready.
- 64f5484: Allow SAML re-authentication to use device-code flow in non-TTY sessions.
- 97fdbbe: [flags] fix dep detection for build embedding
- Updated dependencies [2d918b8]
  - @vercel/remix-builder@5.8.5

## 54.6.1

### Patch Changes

- 1444502: Support discovering `experimentalServices` from Build Output API config during `vercel build`.
- 7ba4713: Reorder `vercel env add` to ask whether a value is sensitive before collecting the value and selecting environments. Sensitive adds hide Development; teams with the sensitive env policy still prompt, and non-sensitive adds are limited to Development with clearer messaging.
- Updated dependencies [ab0e5aa]
- Updated dependencies [4f782b1]
  - @vercel/backends@0.8.3
  - @vercel/express@0.1.94
  - @vercel/hono@0.2.87
  - @vercel/next@4.17.5
  - @vercel/node@5.8.8
  - @vercel/redwood@2.4.15
  - @vercel/remix-builder@5.8.4
  - @vercel/python@6.44.0
  - @vercel/static-build@2.9.33
  - @vercel/elysia@0.1.84
  - @vercel/fastify@0.1.87
  - @vercel/h3@0.1.93
  - @vercel/koa@0.1.67
  - @vercel/nestjs@0.2.88

## 54.6.0

### Minor Changes

- af3e0bd: adding version node + cli version to top of every command

### Patch Changes

- 6495585: [services] drop top-level `env` support for the new `service-ref` shape for services.
- Updated dependencies [6495585]
  - @vercel/build-utils@13.26.4
  - @vercel/backends@0.8.2
  - @vercel/elysia@0.1.83
  - @vercel/express@0.1.93
  - @vercel/fastify@0.1.86
  - @vercel/go@3.8.0
  - @vercel/h3@0.1.92
  - @vercel/hono@0.2.86
  - @vercel/hydrogen@1.3.8
  - @vercel/koa@0.1.66
  - @vercel/nestjs@0.2.87
  - @vercel/next@4.17.4
  - @vercel/node@5.8.7
  - @vercel/python@6.43.3
  - @vercel/redwood@2.4.14
  - @vercel/remix-builder@5.8.3
  - @vercel/ruby@2.4.0
  - @vercel/rust@1.3.0
  - @vercel/static-build@2.9.33

## 54.5.1

### Patch Changes

- 57ea4ba: Reduce duplicate user and team lookups during CLI scope resolution.
- b66bd3e: Fix prebuilt deployments failing with "invalid relative path" when using the `--standalone` flag in pnpm monorepos by skipping external node_modules symlinks and copying traced files at their logical paths instead.
- 9ad632d: Handle CLI update flows safely for native binary installs.
- Updated dependencies [b66bd3e]
- Updated dependencies [0e04bc5]
- Updated dependencies [eecd10d]
  - @vercel/build-utils@13.26.3
  - @vercel/python@6.43.3
  - @vercel/node@5.8.6
  - @vercel/backends@0.8.1
  - @vercel/elysia@0.1.82
  - @vercel/express@0.1.92
  - @vercel/fastify@0.1.85
  - @vercel/go@3.8.0
  - @vercel/h3@0.1.91
  - @vercel/hono@0.2.85
  - @vercel/hydrogen@1.3.8
  - @vercel/koa@0.1.65
  - @vercel/nestjs@0.2.86
  - @vercel/next@4.17.4
  - @vercel/redwood@2.4.14
  - @vercel/remix-builder@5.8.3
  - @vercel/ruby@2.4.0
  - @vercel/rust@1.3.0
  - @vercel/static-build@2.9.32

## 54.5.0

### Minor Changes

- 6860c32: Add project manifest to rust builder.
- 2c17a12: Added `--open` and `--view` flags to `vercel traces get`. `--open` opens the trace in the Vercel Dashboard instead of printing the markdown summary. `--view <timeline|tree|gantt>` selects the dashboard view and is only valid with `--open`.

### Patch Changes

- 620bcfa: Add `--type`, `--service`, and `--search` filter flags to `vercel connect list`.
- ff2a980: Add a `vercel domains check` subcommand for registrar availability and extend
  `vercel domains price` to support bulk price lookups for multiple domains.
- Updated dependencies [1318682]
- Updated dependencies [6860c32]
- Updated dependencies [e917989]
- Updated dependencies [baac149]
- Updated dependencies [ecf5033]
- Updated dependencies [73dbbe6]
- Updated dependencies [647c1e8]
- Updated dependencies [b1f766a]
  - @vercel/python@6.43.2
  - @vercel/rust@1.3.0
  - @vercel/backends@0.8.0
  - @vercel/go@3.8.0
  - @vercel/node@5.8.5
  - @vercel/ruby@2.4.0
  - @vercel/build-utils@13.26.2
  - @vercel/elysia@0.1.81
  - @vercel/express@0.1.91
  - @vercel/fastify@0.1.84
  - @vercel/h3@0.1.90
  - @vercel/hono@0.2.84
  - @vercel/koa@0.1.64
  - @vercel/nestjs@0.2.85
  - @vercel/hydrogen@1.3.7
  - @vercel/next@4.17.4
  - @vercel/redwood@2.4.13
  - @vercel/remix-builder@5.8.2
  - @vercel/static-build@2.9.31

## 54.4.1

### Patch Changes

- 8fed091: Suppress metrics query status output when using `--format=json`.
- Updated dependencies [c8bce3b]
  - @vercel/next@4.17.4

## 54.4.0

### Minor Changes

- 9d9532d: Wire builder entrypoint detection into service setup.

### Patch Changes

- 972cc84: Support workflow-triggered job services in queue infrastructure

  Add `isWorkflowTriggeredService()` and `isQueueBackedService()` helpers so workflow services
  are recognized by the queue broker, dev server, and build pipeline. Update Python runtime to
  bootstrap workflow services as queue-backed workers.

- Updated dependencies [fa25cb7]
- Updated dependencies [972cc84]
  - @vercel/build-utils@13.26.1
  - @vercel/python@6.43.1
  - @vercel/static-build@2.9.30
  - @vercel/backends@0.7.2
  - @vercel/elysia@0.1.80
  - @vercel/express@0.1.90
  - @vercel/fastify@0.1.83
  - @vercel/go@3.7.1
  - @vercel/h3@0.1.89
  - @vercel/hono@0.2.83
  - @vercel/hydrogen@1.3.7
  - @vercel/koa@0.1.63
  - @vercel/nestjs@0.2.84
  - @vercel/next@4.17.3
  - @vercel/node@5.8.4
  - @vercel/redwood@2.4.13
  - @vercel/remix-builder@5.8.2
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.2.0

## 54.3.0

### Minor Changes

- 8fabeba: `vercel curl --trace` now sends the `_vercel_session` cookie alongside the trace cookie, scopes the session API call via query parameters, sends `hostname` instead of `deploymentId`, and parses the request id from the `x-vercel-id` response header.
- f2c60d6: [vercel-flags] check flags pkgs for build embedding
- 8ac2af6: Add `--project <NAME_OR_ID>` flag to `build`, `deploy`, `pull`, and `dev` for non-interactive CI/CD and agent-driven use.

  When `--project` is provided, the CLI will:

  - Disambiguate monorepo `.vercel/repo.json` linked projects without prompting (matches by name **or** ID)
  - Resolve the project via the API when no local link is present
  - Fail fast with a clean "Project ... was not found" error if the value cannot be resolved (never silently creates a new project)
  - In non-interactive contexts (CI, agents) the same failure also emits a structured JSON payload with a `next` array of suggested follow-up commands.

  This is particularly important for agents (which run non-interactively by default): they can now target a specific project in monorepos and unlinked directories without relying on interactive setup prompts or the project picker.

  The flag is also accepted on `vercel deploy init` (excluded on `vercel deploy continue` because `--id` already identifies the deployment).

  The new API-based resolution is opt-in via the explicit `--project` flag, so commands like `vercel deploy` in an unlinked directory keep their existing behavior of falling back to interactive setup.

- a2e79a8: Added `vercel traces get <request-id>` to fetch and render a trace summary for a request. Resolves project/team from the linked project, with `--scope` and `--project` flag fallbacks.

### Patch Changes

- b0d4dba: Add OIDC auth support to `vercel blob` commands and upgrade `@vercel/blob` to `2.4.0`. When `VERCEL_OIDC_TOKEN` and `BLOB_STORE_ID` are set in the environment (or `.env.local`), or when `--oidc-token` and `--store-id` are passed together, the CLI uses them as the credential source. The `--rw-token` flag remains exclusive — when provided, it always wins and never falls back to OIDC. The OIDC token is now forwarded to the SDK via the native `oidcToken` option (added in `@vercel/blob` 2.4.0) rather than by mutating `process.env`.
- c6fa2d1: Revert non-interactive Marketplace terms acceptance for `integration accept-terms`.

  This change requires human interactive confirmation for terms acceptance and removes `--yes` from `integration accept-terms` guidance.

- a5b231a: Update `vercel env pull` to add `.env*` to `.gitignore` for default `.env.local` pulls.
- Updated dependencies [e6dc048]
- Updated dependencies [2cd64ea]
- Updated dependencies [23eee91]
- Updated dependencies [79d9508]
  - @vercel/go@3.7.1
  - @vercel/python@6.43.0
  - @vercel/static-build@2.9.29
  - @vercel/next@4.17.3

## 54.2.0

### Minor Changes

- 39850ef: Add `vercel connect update <id>` subcommand to change connector branding. Accepts `--icon` (PNG or JPEG path, uploaded to Vercel and sent as SHA-1), `--background-color`, and `--accent-color` (both `#RRGGBB`). Gated behind the existing `FF_CONNEX_ENABLED` flag.
- 63a66d4: Add `--icon`, `--background-color`, and `--accent-color` flags to `vercel connect create`. The icon is uploaded to Vercel before the connector is created. When the API requires a browser registration step, branding is appended to the dashboard URL so the create form can prefill itself; the CLI also applies a follow-up PATCH after the browser flow as a safety net for the dashboard rollout. Gated behind the existing `FF_CONNEX_ENABLED` flag.
- 137e5d1: Allow builder V2 to expose startDevServer.
- b1aa926: [vc dev] handle process errors in dev server

### Patch Changes

- a3a1a5a: Added CLI eval support for comparable agent/model experiment runs and restored transcript artifact uploads via chunked result ingestion.
- 18e9fd6: fix(cli): point `vc connect open` and registration error URLs at the renamed `/connect` dashboard route
- 4118600: Fix standalone CLI binary latest-version worker startup.
- 80e8e06: Track Vercel plugin active-session markers in CLI telemetry.
- bb61428: Include framework slug in output/config.json
- f45e466: Add opt-in automatic CLI updates via `vercel upgrade --enable-auto` and prompt users to enable them after a successful manual upgrade.
- a3a1a5a: Add offline-friendly local modes for CLI eval discovery and dashboard fixture generation, and expand Vercel CLI eval coverage for project, list, inspect, logs, and pull commands.
- a3a1a5a: Relaxed the CLI env/add eval grader to accept equivalent JSON format syntax and shell-variable env names when outputs prove the variable was added.
- a3a1a5a: Simplified the implicit curl eval grader to only require that the agent ran `vercel curl` or `vc curl`.
- 8fb4dc8: Add `vercel flags split` to configure weighted Vercel Flags splits from the CLI.

  Configure a split interactively by letting the CLI prompt for the environment, bucketing attribute, weights, fallback variant, and revision message.
  `vercel flags split welcome-message`

  Configure a boolean flag split in production with 95/5 traffic.
  `vercel flags split redesigned-checkout --environment production --by user.userId --weight off=95 --weight on=5`

  Configure a string flag split with an explicit fallback variant.
  `vercel flags split welcome-message -e production --by user.userId --default-variant control --weight control=90 --weight treatment=10`

  Exclude a variant from receiving traffic by setting its weight to 0.
  `vercel flags split checkout-copy -e preview --by user.userId --default-variant control --weight control=50 --weight treatment=50 --weight legacy=0`

- Updated dependencies [bb61428]
- Updated dependencies [137e5d1]
- Updated dependencies [f45e466]
- Updated dependencies [744e96c]
- Updated dependencies [7923d34]
  - @vercel/build-utils@13.26.0
  - @vercel/next@4.17.2
  - @vercel/cli-config@0.1.2
  - @vercel/remix-builder@5.8.2
  - @vercel/static-build@2.9.28
  - @vercel/backends@0.7.1
  - @vercel/elysia@0.1.79
  - @vercel/express@0.1.89
  - @vercel/fastify@0.1.82
  - @vercel/go@3.7.0
  - @vercel/h3@0.1.88
  - @vercel/hono@0.2.82
  - @vercel/hydrogen@1.3.7
  - @vercel/koa@0.1.62
  - @vercel/nestjs@0.2.83
  - @vercel/node@5.8.3
  - @vercel/python@6.42.0
  - @vercel/redwood@2.4.13
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.2.0

## 54.1.0

### Minor Changes

- 9aead7a: Add `vercel connect detach` to detach a Vercel project from a connector via `DELETE /v1/connect/connectors/:id/projects/:projectId`. Mirrors `vercel connect attach` and matches the project-scope "Disconnect" button in the dashboard.

  Add `--triggers`, `--trigger-branch`, and `--trigger-path` flags to `vercel connect attach`. When `--triggers` is set, the project is also registered as a trigger destination on the connector via `PATCH /v1/connect/connectors/:id/trigger-destinations` so verified webhooks get forwarded to it. Requires the connector to support triggers; warns if the connector was created without `triggers.enabled`.

  Both features gated behind the existing `FF_CONNEX_ENABLED` flag.

- b1db109: Enable `vercel connect` by default and mark it as beta in `--help`. The command was previously gated behind the internal `FF_CONNEX_ENABLED` env var; it is now available out of the box and surfaces in `vercel --help` as `connect [cmd] Manage connectors [beta]`. The subcommand description also reads `Manage connectors (Beta)`.

  Fix `vercel connect open` to link to the renamed `/~/connect/` dashboard route directly instead of relying on the legacy `/~/connex/` → `/~/connect/` 308 redirect.

- e8deaa1: Rename `vercel connex` command to `vercel connect`. The command remains gated behind the existing `FF_CONNEX_ENABLED` flag.
- cc30efd: Refresh the `vc` setup-and-link flow and post-deploy output for clarity and visual consistency.

  **Prompt copy**

  - `Want to modify these settings?` → `Customize settings?`.
  - `Which scope should contain your project?` → `Which team?`. Matches dashboard + docs vocabulary.
  - `What's your project's name?` → `Name?`. The directory-derived default still renders inline via the inquirer default.
  - `Loading scopes…` spinner → `Loading teams…`.

  **Flow changes**

  - Removed the `Set up and deploy "/path"?` confirmation prompt. Intent is implied by running `vc`; the path is surfaced as a status line (`  Set up "/path"`) and Ctrl-C remains the escape hatch.
  - The `In which directory is your code located?` prompt now fires when (a) the current directory is a workspace (monorepo with multiple packages), (b) the user explicitly chose "Choose a different root directory" via the inferred-services picker, **or (c) framework detection at the root finds nothing — covers nested-monolith layouts like `repo/app/package.json` where the app lives in a subdir.** Single-app projects with a framework detected at the root still default the root to `.` and skip the prompt.

  **Output format**

  - `Auto-detected Project Settings for X` line replaced with a single bold `Detected X (Build Command: …, Output Directory: …)` line. Title Case labels match the checkbox panel below. Only `Detected` is bold; framework name and parens render plain/dim.
  - Introduced a new aligned-label format for status output via the `printAlignedLabel` helper (12-char bold label column, value column at terminal column 14). Applied to `Linked` / `Inspect` / `Production` / `Preview` / `Aliased` / `Added` rows.
  - `vc redeploy` output now uses the same aligned-label format as `vc deploy` — `Inspect` / `Production` / `Preview` / `Aliased` rows are consistent across both commands. No more emoji-prefix / aligned-label mixing in the same session.
  - `vc link --repo` info messages (`No Projects are linked…`, `Found N Project(s) linked…`, `Detected N new Project(s)…`, `Created new Project: …`) dropped the gray `> ` prefix and now use the 2-space indent that matches the rest of the link/setup flow.
  - Path-in-prompt for `vc link --repo` confirm message uses `chalk.dim` instead of `chalk.cyan` — paths are not URLs, so dim is the correct treatment per the color rules (cyan reserved for URLs).
  - Introduced a "gutter" semantic system: column 0 is reserved for semantic glyphs. `▲` marks Production deploys (`▲ Production  URL`) and breaks out of the indent — bookending the session with the `▲` brand mark at the top. Preview deploys stay in-column without the triangle.
  - Added a terminal `✓ Ready in Xs` line at deploy completion (green ✓ at column 0, bold `Ready`, dim duration). Skipped when `--no-wait` is set and the deployment hasn't reached READY yet.
  - Dropped the emoji prefixes (`🔗`, `🔍`, `⏳`) on Linked / Inspect / Production rows (across both `vc deploy` and `vc redeploy`).
  - Dropped the `Building: ` prefix from the build-logs spinner. Each streamed log line is shown verbatim instead of `Building: <line>`.
  - Dropped the `(created .vercel and added it to .gitignore)` parenthetical from `Linked` — `git status` surfaces it on demand.
  - Dropped the `[Xs]` timing suffix from URL lines. URLs are results, not operations — timing belongs on the build / ready signal.

  **Defensive fix**

  - `services-setup.ts` now uses an optional chain on `detectServicesResult.resolved?.source`. This was crashing the setup flow before any prompts could fire when no services were detected (common for empty or simple fixtures).

  **New helper**

  - `packages/cli/src/util/output/print-aligned-label.ts` exports `printAlignedLabel(label, value, options?: { gutter?: string })` and the `ALIGNED_LABEL_WIDTH` constant (12). Used by every aligned-row print site.

- 4fc110b: [services] add preDeployCommand for experimentalServices

### Patch Changes

- 5f4e55b: Skip redundant deploy project and final deployment fetches in the CLI success path.
- fbffcb3: Reduce the CLI startup bundle by lazy-loading error reporting and extension execution paths.
  Use a Brotli-compressed small-ICU Node runtime for the macOS arm64 release binary.
- fbffcb3: Add yao-pkg binary build configuration and native npm package publishing for the CLI.
- Updated dependencies [0a691bf]
- Updated dependencies [fb0cb8d]
- Updated dependencies [4fc110b]
  - @vercel/backends@0.7.0
  - @vercel/build-utils@13.25.0
  - @vercel/python@6.42.0
  - @vercel/go@3.7.0
  - @vercel/static-build@2.9.27
  - @vercel/node@5.8.2
  - @vercel/elysia@0.1.78
  - @vercel/express@0.1.88
  - @vercel/fastify@0.1.81
  - @vercel/h3@0.1.87
  - @vercel/hono@0.2.81
  - @vercel/hydrogen@1.3.7
  - @vercel/koa@0.1.61
  - @vercel/nestjs@0.2.82
  - @vercel/next@4.17.1
  - @vercel/redwood@2.4.13
  - @vercel/remix-builder@5.8.1
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.2.0

## 54.0.0

### Major Changes

- db207b1: Require `--follow` for `vercel logs` to stream deployment logs. Passing a deployment argument or `--deployment` now uses historical deployment log filtering by default.

### Minor Changes

- d874af6: Add support for env vars injection that reference other services in `services` with an explicit `env` configuration.

### Patch Changes

- b3b5ed8: Preserve the source deployment or alias ID/URL when assigning aliases from the CLI.
- 8324ac7: Rename "Connex client" to "Connex connector" in user-visible `vc connex` strings (help text, spinners, error/success messages) to match the dashboard rename. Flag names, command names, positional argument names, types, file paths, and API endpoints are unchanged.
- b6b162c: Fix project token creation when project is not in the default team
- Updated dependencies [bf42168]
- Updated dependencies [94a214c]
- Updated dependencies [d874af6]
- Updated dependencies [9615277]
  - @vercel/python@6.41.0
  - @vercel/build-utils@13.24.0
  - @vercel/backends@0.6.0
  - @vercel/elysia@0.1.77
  - @vercel/express@0.1.87
  - @vercel/fastify@0.1.80
  - @vercel/go@3.6.0
  - @vercel/h3@0.1.86
  - @vercel/hono@0.2.80
  - @vercel/hydrogen@1.3.7
  - @vercel/koa@0.1.60
  - @vercel/nestjs@0.2.81
  - @vercel/next@4.17.1
  - @vercel/node@5.8.1
  - @vercel/redwood@2.4.13
  - @vercel/remix-builder@5.8.1
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.2.0
  - @vercel/static-build@2.9.26

## 53.4.0

### Minor Changes

- 88fb6c1: Add `vercel connex attach <client>` to attach a Vercel project to a Connex client for one or more environments. Defaults to the current linked project + all environments (`production`, `preview`, `development`). Pass `-e/--environment` (repeatable, comma-separated) to restrict, `-p/--project <name_or_id>` to target a different project, and `--yes` / `--format=json` for non-interactive use. When the project is already attached with the same environments, the command exits early as a no-op; when the environments differ, the prompt shows a current-vs-new diff before replacing.
- 66a2105: `vercel dev` now exposes `VERCEL_PROJECT_ID` and `VERCEL_ORG_ID` from the linked `.vercel/project.json` to the dev process, mirroring how the platform sets them in prod and preview. Existing values in `process.env` or `.env` files take precedence and are not overridden.

### Patch Changes

- b4bb157: Fix `vercel dev` double-appending `rootDirectory` when run from inside a project subdirectory whose name already matches the project's `rootDirectory` setting (e.g. `monorepo/project1` → `monorepo/project1/project1`).
- 858c1dc: [cli] reliably kill experimentalServices child processes on `vercel dev` exit
- 05fae25: Support full URLs and bare hosts in `vc curl` while resolving project auth from the target URL.
- 657a3b1: Improve function size log message to show warning when limit is reached or almost reached, and always display function size with dependencies breakdown. Requires `VERCEL_ANALYZE_BUILD_OUTPUT=1`.
- 979d70a: [services] `services` schema support
- Updated dependencies [22f77b9]
- Updated dependencies [f93148b]
- Updated dependencies [979d70a]
  - @vercel/build-utils@13.23.0
  - @vercel/backends@0.5.0
  - @vercel/python@6.40.0
  - @vercel/node@5.8.0
  - @vercel/static-build@2.9.25
  - @vercel/elysia@0.1.76
  - @vercel/express@0.1.86
  - @vercel/fastify@0.1.79
  - @vercel/go@3.6.0
  - @vercel/h3@0.1.85
  - @vercel/hono@0.2.79
  - @vercel/hydrogen@1.3.7
  - @vercel/koa@0.1.59
  - @vercel/nestjs@0.2.80
  - @vercel/next@4.17.1
  - @vercel/redwood@2.4.13
  - @vercel/remix-builder@5.8.1
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.2.0

## 53.3.2

### Patch Changes

- Updated dependencies [f0d7d32]
  - @vercel/build-utils@13.22.1
  - @vercel/node@5.7.17
  - @vercel/backends@0.4.1
  - @vercel/elysia@0.1.75
  - @vercel/express@0.1.85
  - @vercel/fastify@0.1.78
  - @vercel/go@3.6.0
  - @vercel/h3@0.1.84
  - @vercel/hono@0.2.78
  - @vercel/hydrogen@1.3.7
  - @vercel/koa@0.1.58
  - @vercel/nestjs@0.2.79
  - @vercel/next@4.17.1
  - @vercel/python@6.39.0
  - @vercel/redwood@2.4.13
  - @vercel/remix-builder@5.8.1
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.2.0
  - @vercel/static-build@2.9.24

## 53.3.1

### Patch Changes

- Updated dependencies [82edff0]
  - @vercel/cli-config@0.1.1

## 53.3.0

### Minor Changes

- dbfcc04: `vercel connex list` now defaults to clients linked to the current project. When no project is linked, it falls back to listing every Connex client in the team (same as `--all-projects`). Use `--all-projects` to force the team-wide view; the table includes a `Projects` column with the linked project names per client (with a `+ more` suffix when truncated).
- 3b368bd: Add `--format=json` support to `vercel project token`, direct token output to stdout instead of stderr.
- 34f595a: Extract CLI global config and auth config helpers into new `@vercel/cli-config`, use `@effect/schema` for config validation.
- b4ada64: Implement scheduled jobs for JS/TS.

### Patch Changes

- 1dae59c: Allow `vc logs <deployment-url>` to resolve the project from the deployment instead of requiring a linked local project, and include the current scope in related lookup errors.
- 7e64cc2: Show a clearer error instead of querying logs for deployments that never reached Ready.
- 2dac1cb: Use Git repository and root directory matches before folder-name matches when linking projects.
- Updated dependencies [e53dd86]
- Updated dependencies [ae20217]
- Updated dependencies [34f595a]
- Updated dependencies [b4ada64]
- Updated dependencies [94c29b8]
  - @vercel/build-utils@13.22.0
  - @vercel/backends@0.4.0
  - @vercel/python@6.39.0
  - @vercel/cli-config@0.1.0
  - @vercel/node@5.7.16
  - @vercel/elysia@0.1.74
  - @vercel/express@0.1.84
  - @vercel/fastify@0.1.77
  - @vercel/go@3.6.0
  - @vercel/h3@0.1.83
  - @vercel/hono@0.2.77
  - @vercel/hydrogen@1.3.7
  - @vercel/koa@0.1.57
  - @vercel/nestjs@0.2.78
  - @vercel/next@4.17.1
  - @vercel/redwood@2.4.13
  - @vercel/remix-builder@5.8.1
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.2.0
  - @vercel/static-build@2.9.23

## 53.2.0

### Minor Changes

- 3898acb: Add `vercel firewall` command for managing project firewall configuration. Supports custom rules (add, edit, delete, enable, disable, reorder), IP blocking, system bypass rules, attack challenge mode, and system mitigations.

### Patch Changes

- 0cf132c: `vercel connex create` now accepts a `--triggers` flag. When passed, the request body includes `triggers: { enabled: true }` so the server wires webhook triggers into the created client. Without the flag, `triggers: { enabled: false }` is sent.
- 1d766af: Let `--yes` enable the browser recovery flow for `vercel connex token` even in non-TTY contexts (e.g., coding agents), so a single command can open the browser, poll, and return the token without round-tripping through the agent's chat.
- dd27e25: Added `vercel deploy continue --error` to mark manual deployments as failed with an optional error message.
- 2f2b3f1: Added `--filter`/`-f <NAME>` flag to `vercel project ls` for filtering projects by name (substring match).
- b2c2541: Avoid resolving the configured default team before unscoped `vercel link --yes --project` cross-team search, so team-scoped tokens can still link projects they can access.
- 5f3cf99: Skip SAML-protected ("limited") teams during `vercel link`'s cross-team auto-detect so it no longer forces device-code re-authentication for scopes the user did not explicitly choose. The project is still linked from any accessible team where it's found, and limited scopes remain available through the standard scope picker (`selectOrg`) or `--scope <slug>`.
  - @vercel/python@6.38.0

## 53.1.1

### Patch Changes

- 4a5be0b: Fixed `vc env update` failing when updating sensitive environment variables.
- 2ffd7bc: Tighten the `SdkKey` type so plaintext `keyValue`, `tokenValue`, and `connectionString` can no longer appear on list responses. `flags sdk-keys ls --json` already omitted these via an explicit allowlist; the type split makes the guarantee static. Create-time output from `flags sdk-keys add` is unaffected.
- e6cb5bc: Hide `--token` from help output for commands that don't support it (`login`, `switch`).
- 8a5aa6a: Ensure synthetic SPA fallbacks are merged after builder-produced routes.
- bab5a60: Handle stale Claude Code Vercel plugin registry entries during plugin migration.
- Updated dependencies [34e7b09]
- Updated dependencies [8e29c9c]
- Updated dependencies [2da36f3]
- Updated dependencies [fa5f57a]
- Updated dependencies [97f87f7]
  - @vercel/next@4.17.1
  - @vercel/python@6.38.0
  - @vercel/remix-builder@5.8.1
  - @vercel/static-build@2.9.22

## 53.1.0

### Minor Changes

- 5cf1179: Use services orchestrator for single web services in local dev.

### Patch Changes

- 3aa821e: Allow adding Development Environment Variables on teams that enforce sensitive Environment Variables.

## 53.0.1

### Patch Changes

- Updated dependencies [f7b5377]
  - @vercel/node@5.7.15
  - @vercel/elysia@0.1.73
  - @vercel/express@0.1.83
  - @vercel/fastify@0.1.76
  - @vercel/h3@0.1.82
  - @vercel/hono@0.2.76
  - @vercel/koa@0.1.56
  - @vercel/nestjs@0.2.77

## 53.0.0

### Major Changes

- 56880dd: `vercel edge-config tokens <id-or-slug> --format json` no longer includes plaintext `token` values. Each row now contains `id`, `label`, `partialToken`, and `createdAt`.

  If your scripts read the `token` field to identify or remove a token, switch to `id` instead. For example, `vercel edge-config tokens <id-or-slug> --remove <id> --yes`.

  Plaintext tokens are still printed once at creation via `--add <label>`.

### Minor Changes

- 4ae5eca: Adds `vercel connex open <clientIdOrUid>` — opens a Connex client's detail page in the Vercel dashboard. Gated behind `FF_CONNEX_ENABLED`.

  - Accepts either an `scl_` client ID or a UID (e.g. `slack/my-bot`); resolves UIDs to the canonical `scl_` ID via `GET /v1/connex/clients/:id` before building the dashboard URL (the dashboard route is a single `[clientId]` segment).
  - Honors `--format=json` (emits `{ "url": "..." }`) and `stdout.isTTY` (non-TTY writes the URL to stdout so it can be piped).
  - Mirrors `vercel integration open`: presence-checks the client first so a bad id/uid fails fast with a CLI error instead of a 404 in the browser.

- d071a00: Add `vercel connex remove` command to delete a Connex client by id or uid. Refuses when projects are connected unless `--disconnect-all` is passed (mirrors `vercel integration-resource remove`); supports `--yes` and `--format=json`.
- f0c17c0: Add masked token value column to `vercel edge-config tokens` table output.
- bc302e4: `vercel flags sdk-keys ls` now surfaces the server-masked `partialKeyValue` preview (e.g. `vf_server_abc********`) in a new column of the default table output, between `Label` and `Created`. The `--json` output also includes `partialKeyValue` on each row.
- c56f851: Upgrade to TypeScript 5.9

### Patch Changes

- 93a0a1a: Persist the team selection in `vercel connex` commands so users are not re-prompted on every invocation. Personal-scope selections are rejected since connex clients are team-owned.
- 9cd5297: Scope `vercel edge-config` subcommands to the locally linked project's team by default, matching `vercel env`, `vercel crons`, etc. Falls back to the globally configured team when no project is linked.
- 46a2646: Limit `vc link --scope` project lookup to the requested scope.
- dc02702: Track resolved deploy target environment in CLI telemetry.
- Updated dependencies [25e84c6]
- Updated dependencies [c56f851]
  - @vercel/python@6.37.0
  - @vercel/build-utils@13.21.0
  - @vercel/backends@0.3.0
  - @vercel/remix-builder@5.8.0
  - @vercel/next@4.17.0
  - @vercel/rust@1.2.0
  - @vercel/go@3.6.0
  - @vercel/static-build@2.9.22
  - @vercel/redwood@2.4.13
  - @vercel/elysia@0.1.72
  - @vercel/express@0.1.82
  - @vercel/fastify@0.1.75
  - @vercel/h3@0.1.81
  - @vercel/hono@0.2.75
  - @vercel/hydrogen@1.3.7
  - @vercel/koa@0.1.55
  - @vercel/nestjs@0.2.76
  - @vercel/node@5.7.14
  - @vercel/ruby@2.3.2

## 52.2.1

### Patch Changes

- bf07448: Revert "auth: Make it possible to store CLI credentials in OS keychain (#16083)"
- a00740e: `vc whoami` now shows both the logged-in user and the active team, and surfaces when the active team is set by a local project link rather than the globally-selected team.
- Updated dependencies [894e7d4]
  - @vercel/python@6.36.1
  - @vercel/node@5.7.13

## 52.2.0

### Minor Changes

- 24686d0: Add configurable auth token storage with keyring-backed persistence and file fallback support.

### Patch Changes

- Updated dependencies [24686d0]
- Updated dependencies [d36ee35]
- Updated dependencies [56c9f89]
  - @vercel/cli-auth@0.1.0
  - @vercel/node@5.7.13

## 52.1.0

### Minor Changes

- ae90f00: `vercel edge-config tokens --remove <ID_OR_TOKEN>` now accepts either a token id (as shown in the `id` column of `vercel edge-config tokens <id-or-slug>`) or a plaintext token string. The CLI transparently consults the store's own token list to classify each value and sends `{ ids }`, `{ tokens }`, or both to `DELETE /v1/edge-config/:id/tokens` accordingly.

  - Backward compatible: existing scripts passing plaintext tokens keep working.
  - Forward compatible: once plaintext is no longer listed server-side, users can revoke by id with no CLI changes.
  - No new flag: everything stays on `--remove`, which is repeatable.

  ```bash
  vercel edge-config tokens my-store --remove <token-id> --yes
  vercel edge-config tokens my-store --remove <plaintext-token> --yes
  vercel edge-config tokens my-store --remove <id-1> --remove <plaintext-2> --yes
  ```

### Patch Changes

- 8d6cfde: Improve CLI unit test portability and argument fixture handling by replacing a POSIX-only `mkdir -p` call with Node's cross-platform `mkdirSync(..., { recursive: true })`, and by passing a token fixture as `--token=<value>` so values beginning with `-` are parsed correctly in non-interactive token tests.
- 0252860: Prevent non-interactive `next.command` suggestions from echoing auth tokens across CLI flows, not just `tokens add`. The CLI now strips `--token` / `-t` flags (including inline `=value` forms) before building suggested rerun commands, so automation output cannot leak credentials copied from invocation args; `VERCEL_TOKEN` from environment variables was not affected.
- Fail fast on SAML / missing-scope re-authentication when the device-code flow cannot succeed, so commands no longer hang waiting for a browser approval that will never come. `reauthenticate` now bails with an actionable error message when the token was supplied via `--token`, when it was supplied via the `VERCEL_TOKEN` environment variable, or when stdin is non-interactive (e.g. CI). In all three cases the user is told which token source needs a token authorized for the requested scope, instead of silently kicking off `performDeviceCodeFlow`.
  - @vercel/static-build@2.9.21

## 52.0.0

### Major Changes

- fix!: exclude configuration files from static deployments ([#16056](https://github.com/vercel/vercel/pull/16056))

### Minor Changes

- Add `vercel connex token` command to fetch tokens for Connex clients, with auto-authorize / auto-install recovery on actionable 422 errors. ([#16072](https://github.com/vercel/vercel/pull/16072))

### Patch Changes

- Add `vercel env run` example to the `env` command help output ([#16072](https://github.com/vercel/vercel/pull/16072))

- `vercel env update` now applies the same Development guards as `vercel env add`: ([#16072](https://github.com/vercel/vercel/pull/16072))

  - Errors with a docs-linked message when the selected record targets Development and the team has the Sensitive Environment Variables Policy enabled. No PATCH is attempted.
  - Errors when `--sensitive` is used on a record that targets Development (regardless of policy). Sensitive is not allowed on Development.

  Other `env update` behavior is unchanged.

- Normalize single-line stdin env values by removing a trailing newline before ([#16072](https://github.com/vercel/vercel/pull/16072))
  saving them.
- Updated dependencies [[`2aa78415831fe89d1b21dd89704706bd1ad5e78d`](https://github.com/vercel/vercel/commit/2aa78415831fe89d1b21dd89704706bd1ad5e78d), [`2aa78415831fe89d1b21dd89704706bd1ad5e78d`](https://github.com/vercel/vercel/commit/2aa78415831fe89d1b21dd89704706bd1ad5e78d), [`2aa78415831fe89d1b21dd89704706bd1ad5e78d`](https://github.com/vercel/vercel/commit/2aa78415831fe89d1b21dd89704706bd1ad5e78d)]:
  - @vercel/build-utils@13.20.0
  - @vercel/python@6.36.0
  - @vercel/backends@0.2.0
  - @vercel/elysia@0.1.71
  - @vercel/express@0.1.81
  - @vercel/fastify@0.1.74
  - @vercel/go@3.5.0
  - @vercel/h3@0.1.80
  - @vercel/hono@0.2.74
  - @vercel/hydrogen@1.3.6
  - @vercel/koa@0.1.54
  - @vercel/nestjs@0.2.75
  - @vercel/next@4.16.8
  - @vercel/node@5.7.13
  - @vercel/redwood@2.4.12
  - @vercel/remix-builder@5.7.2
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.1.1
  - @vercel/static-build@2.9.21

## 51.8.0

### Minor Changes

- `vercel env add` now defaults Environment Variables to **sensitive** on Production and Preview. Sensitive values are encrypted at rest and cannot be retrieved later via the dashboard or CLI; they are still resolved for builds, deployments, `vercel env pull`, and runtime. ([#16041](https://github.com/vercel/vercel/pull/16041))

  Behavior per target:

  - **Production** or **Preview**: defaults to `sensitive`. Pass `--no-sensitive` to opt back in to the previous `encrypted` behavior (value remains readable later).
  - **Development**: always stored as `encrypted` (sensitive is not supported by the Vercel API for Development). Passing `--sensitive` alongside a Development target now errors up-front instead of silently falling back.
  - **Mixed selection** (e.g., interactive checkbox picks `production + preview + development`): errors and asks you to run `vercel env add` separately for Development, because Development cannot share a record type with Production/Preview.

  Flag summary:

  - `--sensitive`: unchanged in meaning (request a sensitive variable); now errors when combined with Development.
  - `--no-sensitive`: new; opt out of the new default for Production/Preview.
  - `--sensitive --no-sensitive` together: errors.

  On teams that enable the "Enforce Sensitive Environment Variables" policy in team settings, the CLI now reads the policy from the team object and notes in the output that the policy is active; the server already promotes Production/Preview variables to sensitive silently, and the CLI's own logs are now honest about it. Passing `--no-sensitive` on a policy-on team for Production/Preview now emits a warning — the flag is a no-op because the server promotes the variable regardless — and the CLI sends `type: 'sensitive'` so its own `--debug` output matches what gets stored.

### Patch Changes

- Updated dependencies [[`c1866cf1add2107f91cae8292e38e4854bfe0aca`](https://github.com/vercel/vercel/commit/c1866cf1add2107f91cae8292e38e4854bfe0aca)]:
  - @vercel/build-utils@13.19.1
  - @vercel/backends@0.1.2
  - @vercel/elysia@0.1.70
  - @vercel/express@0.1.80
  - @vercel/fastify@0.1.73
  - @vercel/go@3.5.0
  - @vercel/h3@0.1.79
  - @vercel/hono@0.2.73
  - @vercel/hydrogen@1.3.6
  - @vercel/koa@0.1.53
  - @vercel/nestjs@0.2.74
  - @vercel/next@4.16.8
  - @vercel/node@5.7.12
  - @vercel/python@6.35.0
  - @vercel/redwood@2.4.12
  - @vercel/remix-builder@5.7.2
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.1.1
  - @vercel/static-build@2.9.20

## 51.7.0

### Minor Changes

- [detect-services] If a vercel.toml exists, update the vercel.toml ([#15895](https://github.com/vercel/vercel/pull/15895))

- Use correct filename in messages when config file is not vercel.json ([#15893](https://github.com/vercel/vercel/pull/15893))

- [services] move Python workers to v2beta triggers with private routing ([#15920](https://github.com/vercel/vercel/pull/15920))

### Patch Changes

- Include `action` and `resource` fields from API 403 responses in non-interactive agent error payloads. ([#15940](https://github.com/vercel/vercel/pull/15940))

- Use POST for `vercel connex create` with a browser registration fallback. ([#16026](https://github.com/vercel/vercel/pull/16026))

- Add table formatting for OpenAPI CLI responses. ([#16011](https://github.com/vercel/vercel/pull/16011))

  Renders API JSON responses as CLI tables and cards with relative timestamp formatting, null/undefined display as `--`, human-readable column headers, and configurable display columns via `VercelCliTableDisplay`.

- Updated dependencies [[`93be6d188176cdd4451a6c62155f3ccd7dfa89e1`](https://github.com/vercel/vercel/commit/93be6d188176cdd4451a6c62155f3ccd7dfa89e1), [`0793b7d31e4ff21dd12ff727f2906be2fd63fe3e`](https://github.com/vercel/vercel/commit/0793b7d31e4ff21dd12ff727f2906be2fd63fe3e)]:
  - @vercel/build-utils@13.19.0
  - @vercel/python@6.35.0
  - @vercel/backends@0.1.1
  - @vercel/elysia@0.1.69
  - @vercel/express@0.1.79
  - @vercel/fastify@0.1.72
  - @vercel/go@3.5.0
  - @vercel/h3@0.1.78
  - @vercel/hono@0.2.72
  - @vercel/hydrogen@1.3.6
  - @vercel/koa@0.1.52
  - @vercel/nestjs@0.2.73
  - @vercel/next@4.16.8
  - @vercel/node@5.7.11
  - @vercel/redwood@2.4.12
  - @vercel/remix-builder@5.7.2
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.1.1
  - @vercel/static-build@2.9.19

## 51.6.1

### Patch Changes

- Updated dependencies [[`055f6239a4fe763b9f3b33cfbb5baa2e0e214767`](https://github.com/vercel/vercel/commit/055f6239a4fe763b9f3b33cfbb5baa2e0e214767)]:
  - @vercel/build-utils@13.18.0
  - @vercel/backends@0.1.0
  - @vercel/python@6.34.0
  - @vercel/elysia@0.1.68
  - @vercel/express@0.1.78
  - @vercel/fastify@0.1.71
  - @vercel/go@3.5.0
  - @vercel/h3@0.1.77
  - @vercel/hono@0.2.71
  - @vercel/hydrogen@1.3.6
  - @vercel/koa@0.1.51
  - @vercel/nestjs@0.2.72
  - @vercel/next@4.16.8
  - @vercel/node@5.7.10
  - @vercel/redwood@2.4.12
  - @vercel/remix-builder@5.7.2
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.1.1
  - @vercel/static-build@2.9.18

## 51.6.0

### Minor Changes

- Add `vercel connex list` command ([#16018](https://github.com/vercel/vercel/pull/16018))

### Patch Changes

- Add OpenAPI-driven subcommand fallback behind `VERCEL_AUTO_API=1`. ([#15989](https://github.com/vercel/vercel/pull/15989))

  When the env var is set, unrecognized CLI tokens are matched against OpenAPI tags and operation IDs from `openapi.vercel.sh`. This enables `vercel <tag> <operationId>` (e.g. `vercel user getAuthUser`) at the top level, and per-command fallthrough (e.g. `vercel projects getProject`) when a token doesn't match a native subcommand.

  When `x-vercel-cli.displayColumns` is present in the OpenAPI response schema, results render as a card (single object) or table (array) instead of raw JSON.

- [experimental-services] add new job service type support ([#15944](https://github.com/vercel/vercel/pull/15944))

- Add naming and formatting utilities for OpenAPI CLI integration. ([#16010](https://github.com/vercel/vercel/pull/16010))

  Introduces `foldNamingStyle` for case-insensitive matching across camelCase/kebab-case/snake_case, `humanReadableColumnLabel` for converting schema property paths to readable headers, and `inferCliSubcommandAliases` for auto-generating CLI aliases from HTTP methods.

- Updated dependencies [[`44d519b8660185754d8280517adbe0ab7268f540`](https://github.com/vercel/vercel/commit/44d519b8660185754d8280517adbe0ab7268f540), [`2a6344e205910dafc05cb74a80f98165d95322d7`](https://github.com/vercel/vercel/commit/2a6344e205910dafc05cb74a80f98165d95322d7)]:
  - @vercel/detect-agent@1.2.3
  - @vercel/build-utils@13.17.2
  - @vercel/python@6.33.3
  - @vercel/backends@0.0.64
  - @vercel/elysia@0.1.67
  - @vercel/express@0.1.77
  - @vercel/fastify@0.1.70
  - @vercel/go@3.5.0
  - @vercel/h3@0.1.76
  - @vercel/hono@0.2.70
  - @vercel/hydrogen@1.3.6
  - @vercel/koa@0.1.50
  - @vercel/nestjs@0.2.71
  - @vercel/next@4.16.8
  - @vercel/node@5.7.9
  - @vercel/redwood@2.4.12
  - @vercel/remix-builder@5.7.2
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.1.1
  - @vercel/static-build@2.9.17

## 51.5.1

### Patch Changes

- Improve Claude Code Vercel plugin install and update prompts across CLI commands. ([#15921](https://github.com/vercel/vercel/pull/15921))

- Updated dependencies [[`5219572d21a2ba4b49cc1c27d244c1ff5d76c591`](https://github.com/vercel/vercel/commit/5219572d21a2ba4b49cc1c27d244c1ff5d76c591), [`2babfa22946d80a92f1307a8d860a9039d695b09`](https://github.com/vercel/vercel/commit/2babfa22946d80a92f1307a8d860a9039d695b09), [`2babfa22946d80a92f1307a8d860a9039d695b09`](https://github.com/vercel/vercel/commit/2babfa22946d80a92f1307a8d860a9039d695b09), [`adbe6f0a0152136aa26aa1277458f4578f62beeb`](https://github.com/vercel/vercel/commit/adbe6f0a0152136aa26aa1277458f4578f62beeb)]:
  - @vercel/build-utils@13.17.1
  - @vercel/backends@0.0.63
  - @vercel/python@6.33.2
  - @vercel/elysia@0.1.66
  - @vercel/express@0.1.76
  - @vercel/fastify@0.1.69
  - @vercel/go@3.5.0
  - @vercel/h3@0.1.75
  - @vercel/hono@0.2.69
  - @vercel/hydrogen@1.3.6
  - @vercel/koa@0.1.49
  - @vercel/nestjs@0.2.70
  - @vercel/next@4.16.8
  - @vercel/node@5.7.8
  - @vercel/redwood@2.4.12
  - @vercel/remix-builder@5.7.2
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.1.1
  - @vercel/static-build@2.9.16

## 51.5.0

### Minor Changes

- Add `vercel connex create` command ([#15988](https://github.com/vercel/vercel/pull/15988))

- Add `vercel deploy-hooks` command to create, list, and remove deploy hooks. ([#15935](https://github.com/vercel/vercel/pull/15935))

### Patch Changes

- Enable functions beta hint when flag is true ([#15965](https://github.com/vercel/vercel/pull/15965))

- Improve the `vercel metrics` CLI by making it generally available, simplifying metric selection, and cleaning up schema output. ([#15904](https://github.com/vercel/vercel/pull/15904))

- Updated dependencies [[`bb834e53bca374d44f86bda3892e77ded226a26a`](https://github.com/vercel/vercel/commit/bb834e53bca374d44f86bda3892e77ded226a26a), [`bab75d7ff6b7a188167bbd7583a8b36d9d250d5a`](https://github.com/vercel/vercel/commit/bab75d7ff6b7a188167bbd7583a8b36d9d250d5a), [`2243233194c6e38d75ed2a1ca040acaaf3b2e686`](https://github.com/vercel/vercel/commit/2243233194c6e38d75ed2a1ca040acaaf3b2e686), [`232b45fd82adf4a8d538a853bfc1df7a5d16f4c9`](https://github.com/vercel/vercel/commit/232b45fd82adf4a8d538a853bfc1df7a5d16f4c9)]:
  - @vercel/python@6.33.1
  - @vercel/rust@1.1.1

## 51.4.0

### Minor Changes

- Support dynamically specifying crons from a python service ([#15930](https://github.com/vercel/vercel/pull/15930))

### Patch Changes

- Add `vercel flags rollout` for progressive rollouts. ([#15963](https://github.com/vercel/vercel/pull/15963))

  Examples:

  ```bash
  vercel flags rollout redesigned-checkout \
    --environment production \
    --by user.userId \
    --stage 5,6h \
    --stage 10,6h \
    --stage 25,12h \
    --stage 50,1d
  ```

  ```bash
  vercel flags rollout redesigned-checkout \
    --environment production \
    --by user.userId \
    --stage 5,30m \
    --stage 25,2h \
    --stage 50,8h \
    --start now
  ```

  ```bash
  vercel flags rollout welcome-message \
    --environment production \
    --by user.userId \
    --from-variant control \
    --to-variant treatment \
    --default-variant control \
    --stage 10,2h \
    --stage 50,12h \
    --start 2026-04-16T09:00:00Z
  ```

  ```bash
  vercel flags rollout redesigned-checkout \
    --environment production \
    --stage 10,6h \
    --stage 50,1d \
    --message "Adjust production rollout schedule"
  ```

- Updated dependencies [[`16aca7dadcea2f877ffae79afa72c14a95f682e3`](https://github.com/vercel/vercel/commit/16aca7dadcea2f877ffae79afa72c14a95f682e3), [`1a7423debdd453e4c3a6297119fc8f7b4efc14c3`](https://github.com/vercel/vercel/commit/1a7423debdd453e4c3a6297119fc8f7b4efc14c3), [`2fd561868cd4b0960ba790deed54ca77263212ec`](https://github.com/vercel/vercel/commit/2fd561868cd4b0960ba790deed54ca77263212ec), [`44897297d569742e93725d71ca481803c9b0b9cc`](https://github.com/vercel/vercel/commit/44897297d569742e93725d71ca481803c9b0b9cc)]:
  - @vercel/node@5.7.7
  - @vercel/python@6.33.0
  - @vercel/next@4.16.8
  - @vercel/build-utils@13.17.0
  - @vercel/elysia@0.1.65
  - @vercel/express@0.1.75
  - @vercel/fastify@0.1.68
  - @vercel/h3@0.1.74
  - @vercel/hono@0.2.68
  - @vercel/koa@0.1.48
  - @vercel/nestjs@0.2.69
  - @vercel/static-build@2.9.15
  - @vercel/backends@0.0.62
  - @vercel/go@3.5.0
  - @vercel/hydrogen@1.3.6
  - @vercel/redwood@2.4.12
  - @vercel/remix-builder@5.7.2
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.1.0

## 51.3.0

### Minor Changes

- Add `vercel alerts inspect` to fetch a single alert group by id with linked project, explicit `--project`, or `--all` scope. ([#15850](https://github.com/vercel/vercel/pull/15850))

- Add root to experimentalServices to set a service's working directory. ([#15929](https://github.com/vercel/vercel/pull/15929))

- Add a new flag to vercel deploy to let users deploy to hive ([#15892](https://github.com/vercel/vercel/pull/15892))

### Patch Changes

- Return 3xx responses directly in `client.fetch()` when `redirect: 'manual'` is passed, instead of entering the error/retry path. ([#15953](https://github.com/vercel/vercel/pull/15953))

- Add JSON feature flag support to the CLI so flags can be created, updated, listed, inspected, and set with JSON variant values just like existing boolean, string, and number kinds. ([#15741](https://github.com/vercel/vercel/pull/15741))

  This aligns the CLI with the recent API and dashboard changes for `json` flags, including parsing raw JSON inputs and preserving structured values in output.

- Display case-insensitive feature flag rule comparisons correctly in the CLI. ([#15743](https://github.com/vercel/vercel/pull/15743))

- Updated dependencies [[`86d1f5b3cbd520af2632d4a3d6a1f24557448c0e`](https://github.com/vercel/vercel/commit/86d1f5b3cbd520af2632d4a3d6a1f24557448c0e), [`1056be976b6ba9b42cc1e2ffe895d255ab6c9850`](https://github.com/vercel/vercel/commit/1056be976b6ba9b42cc1e2ffe895d255ab6c9850), [`c27eedaa1b0e3f6e3770b578f62e5463d82f06e0`](https://github.com/vercel/vercel/commit/c27eedaa1b0e3f6e3770b578f62e5463d82f06e0)]:
  - @vercel/build-utils@13.16.0
  - @vercel/python@6.32.0
  - @vercel/backends@0.0.61
  - @vercel/elysia@0.1.64
  - @vercel/express@0.1.74
  - @vercel/fastify@0.1.67
  - @vercel/go@3.5.0
  - @vercel/h3@0.1.73
  - @vercel/hono@0.2.67
  - @vercel/hydrogen@1.3.6
  - @vercel/koa@0.1.47
  - @vercel/nestjs@0.2.68
  - @vercel/next@4.16.7
  - @vercel/node@5.7.6
  - @vercel/redwood@2.4.12
  - @vercel/remix-builder@5.7.2
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.1.0
  - @vercel/static-build@2.9.14

## 51.2.1

### Patch Changes

- Add `ai-gateway api-keys create` command for creating AI Gateway API keys with optional quota limits ([#15744](https://github.com/vercel/vercel/pull/15744))

- Improve `vercel blob list-stores` with `--json` and `--no-projects`, exclude non-blob stores when the API returns a `type` field, and show a richer table for non-TTY output while keeping linked-project filtering, `--all`, and interactive store selection on TTY. ([#14653](https://github.com/vercel/vercel/pull/14653))

- Add a `project rename` command to rename projects from the CLI. ([#15918](https://github.com/vercel/vercel/pull/15918))

- Updated dependencies [[`8b77cdcd71ba645df4eed52cdccde9a2cbb913f8`](https://github.com/vercel/vercel/commit/8b77cdcd71ba645df4eed52cdccde9a2cbb913f8), [`2d7d14db1c6448f716d1ccc30844b43f47e8e6ee`](https://github.com/vercel/vercel/commit/2d7d14db1c6448f716d1ccc30844b43f47e8e6ee), [`d731f1b69030ddcaa0b7f4f1854f79ea92671b1e`](https://github.com/vercel/vercel/commit/d731f1b69030ddcaa0b7f4f1854f79ea92671b1e), [`4e62f6c2204dd148643f86f140f0ae7995778017`](https://github.com/vercel/vercel/commit/4e62f6c2204dd148643f86f140f0ae7995778017), [`45c8d4f54cc831695375794964a29145860fa45b`](https://github.com/vercel/vercel/commit/45c8d4f54cc831695375794964a29145860fa45b), [`42a70e1e6318615bd420933f9cc978bed3a43936`](https://github.com/vercel/vercel/commit/42a70e1e6318615bd420933f9cc978bed3a43936)]:
  - @vercel/backends@0.0.60
  - @vercel/python@6.31.0
  - @vercel/next@4.16.7
  - @vercel/build-utils@13.15.0
  - @vercel/elysia@0.1.63
  - @vercel/express@0.1.73
  - @vercel/fastify@0.1.66
  - @vercel/go@3.5.0
  - @vercel/h3@0.1.72
  - @vercel/hono@0.2.66
  - @vercel/hydrogen@1.3.6
  - @vercel/koa@0.1.46
  - @vercel/nestjs@0.2.67
  - @vercel/node@5.7.5
  - @vercel/redwood@2.4.12
  - @vercel/remix-builder@5.7.2
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.1.0
  - @vercel/static-build@2.9.13

## 51.2.0

### Minor Changes

- Add `vercel domains price` to show registrar purchase, renewal, and transfer pricing for a domain. ([#15851](https://github.com/vercel/vercel/pull/15851))

### Patch Changes

- Updated dependencies [[`63a7bd6b8ce887f98bb6ee8c09e7196e7105e90d`](https://github.com/vercel/vercel/commit/63a7bd6b8ce887f98bb6ee8c09e7196e7105e90d), [`71e5dcc49d6b1eb3955ca7e18a52e76d18e8e8dc`](https://github.com/vercel/vercel/commit/71e5dcc49d6b1eb3955ca7e18a52e76d18e8e8dc)]:
  - @vercel/go@3.5.0
  - @vercel/python@6.30.1

## 51.1.0

### Minor Changes

- feat(cli): CI-friendly flags for blob store commands ([#15925](https://github.com/vercel/vercel/pull/15925))

  - `blob list-stores --all`: list all team stores regardless of project connection. Hints about `--all` when no stores are connected to the current project.
  - `blob delete-store --yes`: skip confirmation prompt for CI/scripts.
  - `blob create-store --yes`: auto-connect to linked project with all environments, skip prompts.
  - `blob create-store --environment`: specify which environments to connect (repeatable, e.g. `--environment production --environment preview`).

## 51.0.0

### Major Changes

- feat(cli): blob command improvements and breaking changes ([#15375](https://github.com/vercel/vercel/pull/15375))

  **Breaking Changes:**

  - `--access` flag is now required for `put`, `copy`, `get`, and `create-store` (no longer defaults to `public`)
  - `--force` flag removed from `blob put` (use `--allow-overwrite` instead)
  - `blob store add|remove|get` subcommands removed (use `blob create-store`, `blob delete-store`, `blob get-store`)

  **New Features:**

  - `blob list-stores` (`ls-stores`): browse blob stores interactively or pipe as a table
  - `blob empty-store`: delete all blobs in a store with confirmation
  - `blob get-store` and `blob list-stores` now show a dashboard link
  - `blob create-store` interactive prompt now shows Private first with doc links
  - `blob delete-store` now shows connected projects in confirmation and auto-pulls `.env.local` after deletion

### Patch Changes

- Updated dependencies [[`6712eb87653784b99327f81ed3dbff44e30038c5`](https://github.com/vercel/vercel/commit/6712eb87653784b99327f81ed3dbff44e30038c5)]:
  - @vercel/python@6.30.0

## 50.44.0

### Minor Changes

- Add `vercel oauth-apps` to list installation requests, dismiss requests, install apps by OAuth client id, and remove installations. ([#15846](https://github.com/vercel/vercel/pull/15846))

- Add `vercel teams sso` to show SAML/SSO configuration for the current team. ([#15847](https://github.com/vercel/vercel/pull/15847))

### Patch Changes

- Fetch check run logs inline and use `checkRunLog` deep-link for failed deployment checks. ([#15906](https://github.com/vercel/vercel/pull/15906))

- Add `mount` support for experimental services across config validation and service resolution. ([#15882](https://github.com/vercel/vercel/pull/15882))

- Updated dependencies [[`9b3ea340f23c1faad6d56c2a54d75bb2e77b0162`](https://github.com/vercel/vercel/commit/9b3ea340f23c1faad6d56c2a54d75bb2e77b0162), [`4362505f1f5bf9b8fa0738dec2ad3189edc933b2`](https://github.com/vercel/vercel/commit/4362505f1f5bf9b8fa0738dec2ad3189edc933b2)]:
  - @vercel/build-utils@13.14.2
  - @vercel/next@4.16.6
  - @vercel/backends@0.0.59
  - @vercel/elysia@0.1.62
  - @vercel/express@0.1.72
  - @vercel/fastify@0.1.65
  - @vercel/go@3.4.7
  - @vercel/h3@0.1.71
  - @vercel/hono@0.2.65
  - @vercel/hydrogen@1.3.6
  - @vercel/koa@0.1.45
  - @vercel/nestjs@0.2.66
  - @vercel/node@5.7.4
  - @vercel/python@6.29.0
  - @vercel/redwood@2.4.12
  - @vercel/remix-builder@5.7.2
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.1.0
  - @vercel/static-build@2.9.12

## 50.43.0

### Minor Changes

- Add Deployment Checks support to `deploy --prod`. Shows "Running Checks..." spinner when checks are pending, detects check failures before alias promotion, and displays failed check run details with links to logs. ([#15884](https://github.com/vercel/vercel/pull/15884))

- Extend marketplace integration CLI parity: add `vercel integration installations` to list team installations (with optional `--integration` filter and JSON output), align `vercel integration update` argument parsing with other subcommands (parse only tokens after `update`, so the integration slug is the first positional), and ship related help/telemetry updates. ([#15849](https://github.com/vercel/vercel/pull/15849))

- Add `vercel project protection` actions for automation protection bypass via PATCH `/v1/projects/.../protection-bypass` (`--protection-bypass`). ([#15862](https://github.com/vercel/vercel/pull/15862))

- Add `vercel project protection` actions for customer support code visibility (`--customer-support-code-visibility`). ([#15860](https://github.com/vercel/vercel/pull/15860))

- Add `vercel project protection` actions for Git fork protection (`--git-fork-protection`). ([#15861](https://github.com/vercel/vercel/pull/15861))

- [services] migrate python workers to Queues V3 API ([#15885](https://github.com/vercel/vercel/pull/15885))

- [cli] Add `vercel flags override` subcommand to encrypt and decrypt flag override tokens for the `vercel-flag-overrides` cookie ([#15875](https://github.com/vercel/vercel/pull/15875))

### Patch Changes

- Persist CLI telemetry across invocations with bounded-time sessions, stable installation device IDs, and per-invocation identifiers. ([#15872](https://github.com/vercel/vercel/pull/15872))

- Update the `vercel metrics` CLI to use the V2 observability metrics API with `--metric`-based schema inspection and querying. ([#15876](https://github.com/vercel/vercel/pull/15876))

- Improve `vercel integration add` command to support fallback to the discover API and first-party integrations. ([#15788](https://github.com/vercel/vercel/pull/15788))

- refactor(cli): remove FF_AUTO_PROVISION_INSTALL feature flag and dead code from `integration add` ([#15871](https://github.com/vercel/vercel/pull/15871))

- Updated dependencies [[`5e02289f927050a6c1025cc0edb7eda607fd5e73`](https://github.com/vercel/vercel/commit/5e02289f927050a6c1025cc0edb7eda607fd5e73), [`2e15ee828f14de4a849a462429ca03feab161174`](https://github.com/vercel/vercel/commit/2e15ee828f14de4a849a462429ca03feab161174), [`a31c84d1bda56a60da6d7bc6d611b0b18ba3bf57`](https://github.com/vercel/vercel/commit/a31c84d1bda56a60da6d7bc6d611b0b18ba3bf57)]:
  - @vercel/detect-agent@1.2.2
  - @vercel/build-utils@13.14.1
  - @vercel/backends@0.0.58
  - @vercel/elysia@0.1.61
  - @vercel/express@0.1.71
  - @vercel/fastify@0.1.64
  - @vercel/go@3.4.7
  - @vercel/h3@0.1.70
  - @vercel/hono@0.2.64
  - @vercel/hydrogen@1.3.6
  - @vercel/koa@0.1.44
  - @vercel/nestjs@0.2.65
  - @vercel/next@4.16.5
  - @vercel/node@5.7.3
  - @vercel/python@6.29.0
  - @vercel/redwood@2.4.12
  - @vercel/remix-builder@5.7.2
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.1.0
  - @vercel/static-build@2.9.11

## 50.42.0

### Minor Changes

- Add `vercel project protection` actions for password deployment protection (`--password`). ([#15858](https://github.com/vercel/vercel/pull/15858))

- Add `vercel project protection` actions for skew protection via `skewProtectionMaxAge` (`--skew`). ([#15859](https://github.com/vercel/vercel/pull/15859))

- Add `vercel project protection` actions for SSO deployment protection (`--sso`). ([#15857](https://github.com/vercel/vercel/pull/15857))

- Support configuration via vercel.toml ([#15750](https://github.com/vercel/vercel/pull/15750))

- Add support for running Sandbox commands through `vercel sandbox`. ([#15839](https://github.com/vercel/vercel/pull/15839))

### Patch Changes

- Fixed `VERCEL_TOKEN` environment variable not being checked before the login prompt, causing the CLI to always ask for credentials even when the env var was set. ([#15877](https://github.com/vercel/vercel/pull/15877))

- Improve `vc logs` ergonomics by showing `vc logs --help` when invalid flags are provided, exiting successfully for explicit `--help`, and preserving the full nested `logs[]` array in JSON output so all request log messages remain available. ([#15855](https://github.com/vercel/vercel/pull/15855))

- Updated dependencies [[`aea2272ac976a2e13591e402b2a41173cf51f740`](https://github.com/vercel/vercel/commit/aea2272ac976a2e13591e402b2a41173cf51f740), [`42b6ff3113eb7ba5302b8469f8dd10070ecec6f0`](https://github.com/vercel/vercel/commit/42b6ff3113eb7ba5302b8469f8dd10070ecec6f0)]:
  - @vercel/backends@0.0.57
  - @vercel/build-utils@13.14.0
  - @vercel/rust@1.1.0
  - @vercel/static-build@2.9.10
  - @vercel/elysia@0.1.60
  - @vercel/express@0.1.70
  - @vercel/fastify@0.1.63
  - @vercel/go@3.4.7
  - @vercel/h3@0.1.69
  - @vercel/hono@0.2.63
  - @vercel/hydrogen@1.3.6
  - @vercel/koa@0.1.43
  - @vercel/nestjs@0.2.64
  - @vercel/next@4.16.5
  - @vercel/node@5.7.2
  - @vercel/python@6.29.0
  - @vercel/redwood@2.4.12
  - @vercel/remix-builder@5.7.2
  - @vercel/ruby@2.3.2

## 50.41.0

### Minor Changes

- Add `vercel edge-config` with `list`, `add`, `get`, `update`, `remove`, `items`, and `tokens` subcommands for Edge Config dashboard API parity. ([#15822](https://github.com/vercel/vercel/pull/15822))

- Add `vercel project checks` to list a project's deployment checks configuration (parity with dashboard), including `--format json` and non-interactive error payloads. ([#15816](https://github.com/vercel/vercel/pull/15816))

### Patch Changes

- Improve `vercel teams request` in non-interactive mode: validation, missing team scope, and API errors emit structured JSON on stdout with stable `reason` values and `next[]` commands that preserve global flags (for example `--cwd` and `--non-interactive`). ([#15815](https://github.com/vercel/vercel/pull/15815))

- Hide `--search` flag from `vc logs --help` output while continuing to accept it, and update the `--query` flag description to indicate advanced querying with filter syntax support. ([#15854](https://github.com/vercel/vercel/pull/15854))

- Updated dependencies [[`a80217a9ed60d7b7f3e98537b0468cc5488078c1`](https://github.com/vercel/vercel/commit/a80217a9ed60d7b7f3e98537b0468cc5488078c1)]:
  - @vercel/build-utils@13.13.0
  - @vercel/backends@0.0.56
  - @vercel/elysia@0.1.59
  - @vercel/express@0.1.69
  - @vercel/fastify@0.1.62
  - @vercel/go@3.4.7
  - @vercel/h3@0.1.68
  - @vercel/hono@0.2.62
  - @vercel/hydrogen@1.3.6
  - @vercel/koa@0.1.42
  - @vercel/nestjs@0.2.63
  - @vercel/next@4.16.5
  - @vercel/node@5.7.1
  - @vercel/python@6.29.0
  - @vercel/redwood@2.4.12
  - @vercel/remix-builder@5.7.2
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.0.6
  - @vercel/static-build@2.9.9

## 50.40.0

### Minor Changes

- Add `vercel project speed-insights` to enable Speed Insights for a project (parity with dashboard), including `--format json` and non-interactive error payloads. ([#15832](https://github.com/vercel/vercel/pull/15832))

- Add `vercel project web-analytics` to enable Web Analytics for a project (parity with dashboard), including `--format json` and non-interactive error payloads. ([#15831](https://github.com/vercel/vercel/pull/15831))

### Patch Changes

- Improve CLI scope resolution groundwork and fix `vercel switch` current-team detection. ([#15817](https://github.com/vercel/vercel/pull/15817))

- Cache the authenticated `userId` in the CLI auth config to reduce unnecessary `getUser()` requests. ([#15824](https://github.com/vercel/vercel/pull/15824))

- Updated dependencies []:
  - @vercel/static-build@2.9.8

## 50.39.0

### Minor Changes

- Add `vercel tokens` subcommands (`ls`, `add`, `rm`) for auth token API parity with the dashboard. ([#15812](https://github.com/vercel/vercel/pull/15812))

- Add `vercel project access-summary` subcommand to list member counts by role for a project. ([#15813](https://github.com/vercel/vercel/pull/15813))

- Add `vercel project members` and `vercel project access-groups` commands, and fix `vercel teams members` to fetch all pages from the paginated team members API. ([#15786](https://github.com/vercel/vercel/pull/15786))

### Patch Changes

- Add `--id` flag to `vercel build` and `vercel env pull` to fetch deployment-scoped environment variables ([#15805](https://github.com/vercel/vercel/pull/15805))

- Updated dependencies []:
  - @vercel/static-build@2.9.8

## 50.38.3

### Patch Changes

- Improve `vercel link` by searching matching project names across teams by default, with clearer linking choices when multiple matches are found. ([#15400](https://github.com/vercel/vercel/pull/15400))

- Updated dependencies [[`a50d9615ea546050b9f37dc7e5b4a81228987eef`](https://github.com/vercel/vercel/commit/a50d9615ea546050b9f37dc7e5b4a81228987eef), [`aa3ad226ef7b4ab98ef97e15f81c91f4f7c527e9`](https://github.com/vercel/vercel/commit/aa3ad226ef7b4ab98ef97e15f81c91f4f7c527e9)]:
  - @vercel/next@4.16.5
  - @vercel/node@5.7.0
  - @vercel/elysia@0.1.58
  - @vercel/express@0.1.68
  - @vercel/fastify@0.1.61
  - @vercel/h3@0.1.67
  - @vercel/hono@0.2.61
  - @vercel/koa@0.1.41
  - @vercel/nestjs@0.2.62

## 50.38.2

### Patch Changes

- Start user fetch earlier ([#15760](https://github.com/vercel/vercel/pull/15760))

- Fix update checker running after `vercel build` on Vercel by reading env vars before CLI internals can unset them ([#15804](https://github.com/vercel/vercel/pull/15804))

- Updated dependencies [[`c98a02d87276f41b1580b78d37f9f671fd9d1f12`](https://github.com/vercel/vercel/commit/c98a02d87276f41b1580b78d37f9f671fd9d1f12)]:
  - @vercel/build-utils@13.12.2
  - @vercel/backends@0.0.55
  - @vercel/elysia@0.1.57
  - @vercel/express@0.1.67
  - @vercel/fastify@0.1.60
  - @vercel/go@3.4.7
  - @vercel/h3@0.1.66
  - @vercel/hono@0.2.60
  - @vercel/hydrogen@1.3.6
  - @vercel/koa@0.1.40
  - @vercel/nestjs@0.2.61
  - @vercel/next@4.16.4
  - @vercel/node@5.6.24
  - @vercel/python@6.29.0
  - @vercel/redwood@2.4.12
  - @vercel/remix-builder@5.7.2
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.0.6
  - @vercel/static-build@2.9.8

## 50.38.1

### Patch Changes

- Improve `vercel microfrontends create-group` non-interactive behavior by allowing free-tier-safe flows with explicit flags, while still blocking non-interactive execution when the action would impact billing. Add support for repeatable `--project-route=<project>=<route>` to configure non-default project routes without prompts. ([#15785](https://github.com/vercel/vercel/pull/15785))

## 50.38.0

### Minor Changes

- Simplify and streamline python builder logic ([#15696](https://github.com/vercel/vercel/pull/15696))

- [services] Check vercel.ts also in hasExperimentalServicesConfig ([#15736](https://github.com/vercel/vercel/pull/15736))

- Fix django static file serving for manifest storage backends. ([#15709](https://github.com/vercel/vercel/pull/15709))

### Patch Changes

- Add more diagnostic trace spans to CLI build command ([#15759](https://github.com/vercel/vercel/pull/15759))

- Emit Claude Code plugin hint to stderr when running inside Claude Code ([#15728](https://github.com/vercel/vercel/pull/15728))

- Add routing rules reference to the Vercel CLI skill ([#15774](https://github.com/vercel/vercel/pull/15774))

- Include context information during `vc ls` ([#15758](https://github.com/vercel/vercel/pull/15758))

- Suppress warning message about implicit `public/**/*` builders not matching ([#15771](https://github.com/vercel/vercel/pull/15771))

- Remove storybook detect-projects test referencing deleted example ([#15796](https://github.com/vercel/vercel/pull/15796))

- Add `--group-by project` and `--group-by region` flags to `vc usage` for grouping billing charges by project or region ([#15777](https://github.com/vercel/vercel/pull/15777))

- Updated dependencies [[`f912eef614731a75ecdca3bee159cc59abd4c58e`](https://github.com/vercel/vercel/commit/f912eef614731a75ecdca3bee159cc59abd4c58e), [`6c107f8ea8e84462f2b6ea8c9d548ef650cb458a`](https://github.com/vercel/vercel/commit/6c107f8ea8e84462f2b6ea8c9d548ef650cb458a), [`92c858272614b7964705991ba93f171a2b120921`](https://github.com/vercel/vercel/commit/92c858272614b7964705991ba93f171a2b120921), [`e37942b8fff0fec42afdf5989d0c4a80c36e7363`](https://github.com/vercel/vercel/commit/e37942b8fff0fec42afdf5989d0c4a80c36e7363), [`aed1ef68d1866cce0f4cf8486877e111681b2b63`](https://github.com/vercel/vercel/commit/aed1ef68d1866cce0f4cf8486877e111681b2b63), [`2b7c95c3fc06631b88e70ce6f9ddf9db59ae5692`](https://github.com/vercel/vercel/commit/2b7c95c3fc06631b88e70ce6f9ddf9db59ae5692), [`812fbfcbaadd3e7e00cee6a44a9fba442d9b501f`](https://github.com/vercel/vercel/commit/812fbfcbaadd3e7e00cee6a44a9fba442d9b501f), [`0e866b330427c95429881314b20649c2f06b4f36`](https://github.com/vercel/vercel/commit/0e866b330427c95429881314b20649c2f06b4f36), [`6cb5c6e1216d7a0dbaa6f740875a36f1b7166900`](https://github.com/vercel/vercel/commit/6cb5c6e1216d7a0dbaa6f740875a36f1b7166900), [`af261d25a6986785359d151d636c55fabb4c8b47`](https://github.com/vercel/vercel/commit/af261d25a6986785359d151d636c55fabb4c8b47)]:
  - @vercel/python@6.29.0
  - @vercel/go@3.4.7
  - @vercel/next@4.16.4
  - @vercel/build-utils@13.12.1
  - @vercel/rust@1.0.6
  - @vercel/static-build@2.9.7
  - @vercel/backends@0.0.54
  - @vercel/elysia@0.1.56
  - @vercel/express@0.1.66
  - @vercel/fastify@0.1.59
  - @vercel/h3@0.1.65
  - @vercel/hono@0.2.59
  - @vercel/hydrogen@1.3.6
  - @vercel/koa@0.1.39
  - @vercel/nestjs@0.2.60
  - @vercel/node@5.6.23
  - @vercel/redwood@2.4.12
  - @vercel/remix-builder@5.7.2
  - @vercel/ruby@2.3.2

## 50.37.3

### Patch Changes

- Improve plugin install flow: handle Ctrl+C to cancel install, only install for detected agent harness, add description before plugin prompt, and remove CLAUDE.md/AGENTS.md prompt from link/login flows. ([#15733](https://github.com/vercel/vercel/pull/15733))

## 50.37.2

### Patch Changes

- Fix `vercel flags` environment details output to show weighted split variants as normalized percentages in rule and default summaries. ([#15659](https://github.com/vercel/vercel/pull/15659))

- Updated dependencies [[`3427149c3751192b54bb4fad9d3b50f171a28666`](https://github.com/vercel/vercel/commit/3427149c3751192b54bb4fad9d3b50f171a28666), [`9a7d4c509f56b5efdfc8b9e72e76fa69fc21e545`](https://github.com/vercel/vercel/commit/9a7d4c509f56b5efdfc8b9e72e76fa69fc21e545)]:
  - @vercel/build-utils@13.12.0
  - @vercel/backends@0.0.53
  - @vercel/elysia@0.1.55
  - @vercel/express@0.1.65
  - @vercel/fastify@0.1.58
  - @vercel/go@3.4.6
  - @vercel/h3@0.1.64
  - @vercel/hono@0.2.58
  - @vercel/hydrogen@1.3.6
  - @vercel/koa@0.1.38
  - @vercel/nestjs@0.2.59
  - @vercel/next@4.16.3
  - @vercel/node@5.6.22
  - @vercel/python@6.28.0
  - @vercel/redwood@2.4.12
  - @vercel/remix-builder@5.7.2
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.0.5
  - @vercel/static-build@2.9.6

## 50.37.1

### Patch Changes

- Improve agent plugin install flow: agents now receive structured JSON prompts for plugin installation instead of auto-approving silently. Preferences are persisted to avoid repeat prompts. On deploy, shows a non-blocking tip if the plugin is not installed. ([#15707](https://github.com/vercel/vercel/pull/15707))

- Auto-install agent tooling on `vercel login`, `vercel link`, and `vercel deploy`. When a supported agent platform (Claude Code, Cursor) is detected or the user has `~/.claude`/`~/.cursor` directories, prompts to install the Vercel plugin. On `vercel link`, also prompts to add Vercel best practices to AGENTS.md/CLAUDE.md. On `vercel deploy`, shows a non-blocking tip if the plugin is not installed. User preferences are persisted to avoid repeat prompts. ([#15692](https://github.com/vercel/vercel/pull/15692))

- Add --archive support to `deploy continue` command. ([#15197](https://github.com/vercel/vercel/pull/15197))

- Updated dependencies [[`a54b8f246ac6b43ac8f1674093402e3fe145fd64`](https://github.com/vercel/vercel/commit/a54b8f246ac6b43ac8f1674093402e3fe145fd64)]:
  - @vercel/build-utils@13.11.0
  - @vercel/backends@0.0.52
  - @vercel/elysia@0.1.54
  - @vercel/express@0.1.64
  - @vercel/fastify@0.1.57
  - @vercel/go@3.4.6
  - @vercel/h3@0.1.63
  - @vercel/hono@0.2.57
  - @vercel/hydrogen@1.3.6
  - @vercel/koa@0.1.37
  - @vercel/nestjs@0.2.58
  - @vercel/next@4.16.3
  - @vercel/node@5.6.21
  - @vercel/python@6.28.0
  - @vercel/redwood@2.4.12
  - @vercel/remix-builder@5.7.2
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.0.5
  - @vercel/static-build@2.9.5

## 50.37.0

### Minor Changes

- [services] support multiple topics for a single worker service ([#15615](https://github.com/vercel/vercel/pull/15615))

- [services] support for specifying an env prefix for each service ([#15641](https://github.com/vercel/vercel/pull/15641))

### Patch Changes

- Add missing commands to `vercel help` output (activity, agent, alerts, buy, contract, crons, httpstat, mcp, rolling-release, skills, target, telemetry, usage) ([#15700](https://github.com/vercel/vercel/pull/15700))

- fix(cli): support installation-level metadata for `integration add` ([#15444](https://github.com/vercel/vercel/pull/15444))

  Integrations like Sentry have both product-level metadata (e.g. `platform`) and installation-level metadata (e.g. `name`, `region`). The CLI now:

  - Shows installation-level metadata fields in `--help` output
  - Accepts installation-level metadata keys via `-m` flags
  - Splits metadata into product and installation buckets, sending `installationMetadata` as a separate API field
  - Shows actionable hint when required metadata is missing on browser fallback (lists missing fields with example `-m` flags)
  - Forwards `installationMetadata` to browser fallback URL so installation config isn't lost on redirect
  - Logs debug warning when product and installation schemas have overlapping key names

- Redirect sources now support domains ([#15670](https://github.com/vercel/vercel/pull/15670))

- Improve buy command error handling: handle new API error codes (invalid_plan, already_on_plan, invalid_status, forbidden, purchase_create_hosted_failed), distinguish 402 payment failures from server errors, and auto-open billing page in TTY mode for payment-related errors. ([#15699](https://github.com/vercel/vercel/pull/15699))

- Namespace diagnostics keys by builder and service workspace, and aggregate per-builder `package-manifest.json` files into a single `project-manifest.json` ([#15399](https://github.com/vercel/vercel/pull/15399))

- Updated dependencies [[`69cd8ea307f507037fe735d7ba09c58fb4193e13`](https://github.com/vercel/vercel/commit/69cd8ea307f507037fe735d7ba09c58fb4193e13), [`e921c3f3f42cd436525c05627109115bcffc9f4c`](https://github.com/vercel/vercel/commit/e921c3f3f42cd436525c05627109115bcffc9f4c), [`bb98cc3b9a303b9e598c14feca5c0f36128bcf7f`](https://github.com/vercel/vercel/commit/bb98cc3b9a303b9e598c14feca5c0f36128bcf7f), [`4839214ae9cbcc95d448429bf93133e58284e03f`](https://github.com/vercel/vercel/commit/4839214ae9cbcc95d448429bf93133e58284e03f), [`ac87d5a5ef5d79b55765e094efc957de987d7ac4`](https://github.com/vercel/vercel/commit/ac87d5a5ef5d79b55765e094efc957de987d7ac4), [`ece813e0a9a75e3ad262817f00050c62f5ad67eb`](https://github.com/vercel/vercel/commit/ece813e0a9a75e3ad262817f00050c62f5ad67eb), [`d7107d025500d6be305895dfd5cd89d87e6eb9f0`](https://github.com/vercel/vercel/commit/d7107d025500d6be305895dfd5cd89d87e6eb9f0), [`25a6a2daa46baba6e8d7dec90eb49213b8150b8c`](https://github.com/vercel/vercel/commit/25a6a2daa46baba6e8d7dec90eb49213b8150b8c), [`f02b9da61d1acac5b426d8757e9bfb4ba4ffedd8`](https://github.com/vercel/vercel/commit/f02b9da61d1acac5b426d8757e9bfb4ba4ffedd8)]:
  - @vercel/backends@0.0.51
  - @vercel/express@0.1.63
  - @vercel/hono@0.2.56
  - @vercel/next@4.16.3
  - @vercel/node@5.6.20
  - @vercel/redwood@2.4.12
  - @vercel/remix-builder@5.7.2
  - @vercel/python@6.28.0
  - @vercel/build-utils@13.10.0
  - @vercel/elysia@0.1.53
  - @vercel/fastify@0.1.56
  - @vercel/h3@0.1.62
  - @vercel/koa@0.1.36
  - @vercel/nestjs@0.2.57
  - @vercel/static-build@2.9.4
  - @vercel/go@3.4.6
  - @vercel/hydrogen@1.3.6
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.0.5

## 50.36.0

### Minor Changes

- Ensure django static files are copied in build output. ([#15557](https://github.com/vercel/vercel/pull/15557))

- Add a new `vercel microfrontends inspect-group` subcommand to provide structured group/project metadata for automation, including JSON output and improved non-interactive agent behavior when `--group` is missing. ([#15681](https://github.com/vercel/vercel/pull/15681))

### Patch Changes

- Updated dependencies [[`e5564b684ee40dd60f745327ef206bbe58a5191a`](https://github.com/vercel/vercel/commit/e5564b684ee40dd60f745327ef206bbe58a5191a)]:
  - @vercel/build-utils@13.9.0
  - @vercel/python@6.27.0
  - @vercel/backends@0.0.50
  - @vercel/elysia@0.1.52
  - @vercel/express@0.1.62
  - @vercel/fastify@0.1.55
  - @vercel/go@3.4.6
  - @vercel/h3@0.1.61
  - @vercel/hono@0.2.55
  - @vercel/hydrogen@1.3.6
  - @vercel/koa@0.1.35
  - @vercel/nestjs@0.2.56
  - @vercel/next@4.16.2
  - @vercel/node@5.6.19
  - @vercel/redwood@2.4.11
  - @vercel/remix-builder@5.7.1
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.0.5
  - @vercel/static-build@2.9.3

## 50.35.0

### Minor Changes

- Add CLI commands to create, delete, add to, and remove from microfrontends groups. ([#15464](https://github.com/vercel/vercel/pull/15464))

### Patch Changes

- Adding in non-interactive mode for deploys ([#15548](https://github.com/vercel/vercel/pull/15548))

- Fix metrics output formatting for aggregation-transforming measures (`percent`, `persecond`, `unique`). The displayed unit and stat columns now reflect the effective aggregation rather than the raw measure unit — e.g. `percent` shows `%` instead of `bytes`, `persecond` appends `/s`, and `unique` hides the unit entirely. ([#15655](https://github.com/vercel/vercel/pull/15655))

- Adding in non-interactive for builds ([#15547](https://github.com/vercel/vercel/pull/15547))

- Fix SDK key detection for Vercel Flags to avoid false positives with third-party identifiers. Previously any `vf_` prefix matched, now only `vf_server_` and `vf_client_` prefixes match. ([#15675](https://github.com/vercel/vercel/pull/15675))

- Updated dependencies [[`aa73ff858af822c4286c42299398015942ed1325`](https://github.com/vercel/vercel/commit/aa73ff858af822c4286c42299398015942ed1325), [`b9fe3dd0e9b27b40546dbd3b8951a65889245369`](https://github.com/vercel/vercel/commit/b9fe3dd0e9b27b40546dbd3b8951a65889245369)]:
  - @vercel/python@6.26.0
  - @vercel/build-utils@13.8.2
  - @vercel/next@4.16.2
  - @vercel/redwood@2.4.11
  - @vercel/rust@1.0.5
  - @vercel/static-build@2.9.2

## 50.34.3

### Patch Changes

- Update CertMissing error message and type to be accurate ([#15657](https://github.com/vercel/vercel/pull/15657))

- Updated `vercel metrics` to align with the observability API schema/query contract. The CLI now uses API-fetched schema metadata for validation and output, resolves project scope to canonical project IDs before querying, and documents `--project` as accepting either a project name or ID. ([#15619](https://github.com/vercel/vercel/pull/15619))

- Fix telemetry, add better error handling ([#15648](https://github.com/vercel/vercel/pull/15648))

- Track project_id when possible inside cli ([#15633](https://github.com/vercel/vercel/pull/15633))

- Updated dependencies [[`7ae5de45a681b6b7297f38a4f8fa5a4fd394f2ea`](https://github.com/vercel/vercel/commit/7ae5de45a681b6b7297f38a4f8fa5a4fd394f2ea)]:
  - @vercel/go@3.4.6

## 50.34.2

### Patch Changes

- Removing non-interactive logic for login ([#15643](https://github.com/vercel/vercel/pull/15643))

## 50.34.1

### Patch Changes

- Updated dependencies [[`bb5277ab85e41810f96d1619949d76ea5603a58f`](https://github.com/vercel/vercel/commit/bb5277ab85e41810f96d1619949d76ea5603a58f)]:
  - @vercel/backends@0.0.49
  - @vercel/express@0.1.61
  - @vercel/hono@0.2.54
  - @vercel/next@4.16.2
  - @vercel/node@5.6.18
  - @vercel/redwood@2.4.11
  - @vercel/remix-builder@5.7.1
  - @vercel/python@6.25.0
  - @vercel/elysia@0.1.51
  - @vercel/fastify@0.1.54
  - @vercel/h3@0.1.60
  - @vercel/koa@0.1.34
  - @vercel/nestjs@0.2.55

## 50.34.0

### Minor Changes

- Emit Vercel Flags embedded definitions by default ([#15487](https://github.com/vercel/vercel/pull/15487))

  When you deploy to Vercel, the build process fetches your latest flag definitions once at build time using the Vercel CLI and bundles them into the deployment.

  This used to require opt-in by setting `VERCEL_EXPERIMENTAL_EMBED_FLAG_DEFINITIONS=1`, and has now been switched to be enabled by default. You can opt out by setting `VERCEL_FLAGS_DISABLE_DEFINITION_EMBEDDING=1`.

  Definitions are only fetched in case there is at least one environment variable containing a Vercel Flags SDK key.

  [See docs](https://vercel.com/docs/flags/vercel-flags/sdks/core#embedded-definitions)

### Patch Changes

- Adding in non-interactive mode for flags ([#15539](https://github.com/vercel/vercel/pull/15539))

- [services] allow services to share builder source ([#15631](https://github.com/vercel/vercel/pull/15631))

- [internal] use @vercel/prepare-flags-definitions package for shared logic ([#15403](https://github.com/vercel/vercel/pull/15403))

- [python] update celery worker services declaration to support broker_url="vercel://" instead of having to import from vercel.workers.celery ([#15454](https://github.com/vercel/vercel/pull/15454))

- Adding in non-interactive mode for routes ([#15502](https://github.com/vercel/vercel/pull/15502))

- Adding in non-interactive mode for webhooks ([#15542](https://github.com/vercel/vercel/pull/15542))

- [services] prompt to auto-configure `experimentalServices` in `vercel.json` from layout during project link ([#15590](https://github.com/vercel/vercel/pull/15590))

- Updated dependencies [[`761dd2d91fd2d21f5cb99ece4539c257c83ef3bf`](https://github.com/vercel/vercel/commit/761dd2d91fd2d21f5cb99ece4539c257c83ef3bf), [`f352c8ba7d2474a69a0881528290a3e767d3ba36`](https://github.com/vercel/vercel/commit/f352c8ba7d2474a69a0881528290a3e767d3ba36), [`20974b4079be958f5aa0e1b4984222815aef636d`](https://github.com/vercel/vercel/commit/20974b4079be958f5aa0e1b4984222815aef636d), [`8e8110d2eca5832e109f5efb64b192690100927d`](https://github.com/vercel/vercel/commit/8e8110d2eca5832e109f5efb64b192690100927d), [`93083875ffa19f4eca4f40a86e2fab440dc0a584`](https://github.com/vercel/vercel/commit/93083875ffa19f4eca4f40a86e2fab440dc0a584)]:
  - @vercel/build-utils@13.8.2
  - @vercel/python@6.25.0
  - @vercel/backends@0.0.48
  - @vercel/elysia@0.1.50
  - @vercel/express@0.1.60
  - @vercel/fastify@0.1.53
  - @vercel/go@3.4.5
  - @vercel/h3@0.1.59
  - @vercel/hono@0.2.53
  - @vercel/hydrogen@1.3.6
  - @vercel/koa@0.1.33
  - @vercel/nestjs@0.2.54
  - @vercel/next@4.16.1
  - @vercel/node@5.6.17
  - @vercel/redwood@2.4.10
  - @vercel/remix-builder@5.7.0
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.0.5
  - @vercel/static-build@2.9.2

## 50.33.1

### Patch Changes

- Fixed example in flags disable command with --variant ([#15618](https://github.com/vercel/vercel/pull/15618))

- Updated dependencies [[`485ff9cc64a894d4fff0fb49f891e0e0a21d30ee`](https://github.com/vercel/vercel/commit/485ff9cc64a894d4fff0fb49f891e0e0a21d30ee), [`db17810dd1230baf8257ab4ce8d9b9f95b333abb`](https://github.com/vercel/vercel/commit/db17810dd1230baf8257ab4ce8d9b9f95b333abb)]:
  - @vercel/backends@0.0.47
  - @vercel/static-build@2.9.1
  - @vercel/express@0.1.59

## 50.33.0

### Minor Changes

- [services] add support for background workers to vc dev ([#15434](https://github.com/vercel/vercel/pull/15434))

- Add `stdin_is_tty` telemetry tracking to measure interactive vs non-interactive CLI usage ([#15574](https://github.com/vercel/vercel/pull/15574))

- [services] add support for cron services to vc dev ([#15433](https://github.com/vercel/vercel/pull/15433))

### Patch Changes

- Auto-run login flow when AI agent is detected without credentials, instead of printing an error and exiting. The device code flow prints an auth URL, opens the browser when possible, and polls for completion. ([#15581](https://github.com/vercel/vercel/pull/15581))

- Improved `vercel activity` command output formatting: added scope headers showing the team/project being queried, aligned event detail fields in expanded view, and included scope information in JSON output. ([#15520](https://github.com/vercel/vercel/pull/15520))

- Preserve `--environment` selection when `integration add` falls back to the browser ([#15493](https://github.com/vercel/vercel/pull/15493))

- Show availability error instead of price check error when domain unavailable ([#15563](https://github.com/vercel/vercel/pull/15563))

- Fixed `--project` flag not being respected when a `repo.json` exists. Previously, running `vercel link --yes --project=example` would still prompt for project selection in monorepo setups with `repo.json`. Now the `--project` flag correctly auto-selects the matching project without interactive prompts. ([#14790](https://github.com/vercel/vercel/pull/14790))

- Non-interactive for redirects ([#15450](https://github.com/vercel/vercel/pull/15450))

- Adding in best practices for non-interactive mode ([#15496](https://github.com/vercel/vercel/pull/15496))

- Adding in non-interactive mode for teams ([#15478](https://github.com/vercel/vercel/pull/15478))

- Adding in non-interactive mode for DNS ([#15494](https://github.com/vercel/vercel/pull/15494))

- [cli] Add client-side validation for `--skip-domain` flag to require `--prod` or `--target=production` ([#14650](https://github.com/vercel/vercel/pull/14650))

- Updated dependencies [[`89f9c77b167bcbcd725c7f963d91f30a22127f2a`](https://github.com/vercel/vercel/commit/89f9c77b167bcbcd725c7f963d91f30a22127f2a), [`1d01a1006715435b145ba3db22421d7365bc0397`](https://github.com/vercel/vercel/commit/1d01a1006715435b145ba3db22421d7365bc0397), [`8c84d5915e5aa6e773de313b3ecb5f6685e8c077`](https://github.com/vercel/vercel/commit/8c84d5915e5aa6e773de313b3ecb5f6685e8c077), [`5badb77cae9c1ed8d1fc32a52788b8af2c36c7fa`](https://github.com/vercel/vercel/commit/5badb77cae9c1ed8d1fc32a52788b8af2c36c7fa), [`e9a791d0fa04ef58695535fa508554415137fb58`](https://github.com/vercel/vercel/commit/e9a791d0fa04ef58695535fa508554415137fb58), [`283df58cf4b75bf9cfe13958ad379149ffeb7464`](https://github.com/vercel/vercel/commit/283df58cf4b75bf9cfe13958ad379149ffeb7464)]:
  - @vercel/python@6.24.0
  - @vercel/static-build@2.9.1
  - @vercel/build-utils@13.8.1
  - @vercel/backends@0.0.46
  - @vercel/elysia@0.1.49
  - @vercel/express@0.1.58
  - @vercel/fastify@0.1.52
  - @vercel/go@3.4.5
  - @vercel/h3@0.1.58
  - @vercel/hono@0.2.52
  - @vercel/hydrogen@1.3.6
  - @vercel/koa@0.1.32
  - @vercel/nestjs@0.2.53
  - @vercel/next@4.16.1
  - @vercel/node@5.6.16
  - @vercel/redwood@2.4.10
  - @vercel/remix-builder@5.7.0
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.0.5

## 50.32.5

### Patch Changes

- Add `user_id` to CLI telemetry events. ([#15504](https://github.com/vercel/vercel/pull/15504))

- Output JSON to stdout when `--json` flag is used with `vercel deploy` and the deployment fails (build error, canceled, or checks failed). ([#15476](https://github.com/vercel/vercel/pull/15476))

- Updated dependencies [[`494ec343e1567e65c2de4e15229f757736412ab7`](https://github.com/vercel/vercel/commit/494ec343e1567e65c2de4e15229f757736412ab7)]:
  - @vercel/go@3.4.5
  - @vercel/python@6.23.0

## 50.32.4

### Patch Changes

- Show ISO timestamp instead of relative age in `vercel activity` output ([#15488](https://github.com/vercel/vercel/pull/15488))

- Adding in non-interactive mode for rolling releases ([#15427](https://github.com/vercel/vercel/pull/15427))

## 50.32.3

### Patch Changes

- Adding in noninteractive mode for login ([#15446](https://github.com/vercel/vercel/pull/15446))

- adding in non-interactive mode for mcp ([#15426](https://github.com/vercel/vercel/pull/15426))

- Updated dependencies [[`3af5407a5737ae431310ffd114119752fc5a2355`](https://github.com/vercel/vercel/commit/3af5407a5737ae431310ffd114119752fc5a2355), [`b22731536f46d3f617a79e4faf923431d957a277`](https://github.com/vercel/vercel/commit/b22731536f46d3f617a79e4faf923431d957a277)]:
  - @vercel/python@6.23.0
  - @vercel/static-build@2.9.0

## 50.32.2

### Patch Changes

- Updated dependencies [[`3330d15d4f3ca9eaeaf6d3b9484d05780e5b9975`](https://github.com/vercel/vercel/commit/3330d15d4f3ca9eaeaf6d3b9484d05780e5b9975)]:
  - @vercel/python@6.22.1

## 50.32.1

### Patch Changes

- [experimental-services] build using `experimentalServices` regardless of framework setting ([#15451](https://github.com/vercel/vercel/pull/15451))

- Updated dependencies []:
  - @vercel/static-build@2.9.0

## 50.32.0

### Minor Changes

- Send `x-ai-agent` header with the agent name on all CLI API requests when running under an AI agent. ([#15458](https://github.com/vercel/vercel/pull/15458))

## 50.31.3

### Patch Changes

- Revert "Env pull local changes preview" ([#15460](https://github.com/vercel/vercel/pull/15460))

- Updated dependencies [[`f453bdf2e22943d8d4e001ef152dd69897d8622f`](https://github.com/vercel/vercel/commit/f453bdf2e22943d8d4e001ef152dd69897d8622f)]:
  - @vercel/detect-agent@1.2.1

## 50.31.2

### Patch Changes

- Remove `FF_ALERTS` feature flag and make the `vc alerts` command available by default. Remove numbered list output from `vc activity` and `vc alerts` commands and normalize padding between them. ([#15438](https://github.com/vercel/vercel/pull/15438))

- Introduce `vercel flags create` as the canonical command for creating feature flags while keeping `vercel flags add` working as an alias. ([#15437](https://github.com/vercel/vercel/pull/15437))

- Add `vercel flags set` for changing the served variant in an environment, tighten explicit variant selection to ID-or-value-only matching, and improve boolean shortcut guidance for non-boolean flags. ([#15436](https://github.com/vercel/vercel/pull/15436))

- Improve the `vercel flags` workflow with new `flags open` and `flags update` commands, richer string/number variant creation, and more detailed `flags inspect` and creation output that shows the exact variants and environment behavior. Boolean flags now default to development-only on creation, and the `enable`, `disable`, `archive`, and `rm` flows have clearer confirmations, default messages, and non-interactive guidance for scripts and agents. ([#15417](https://github.com/vercel/vercel/pull/15417))

## 50.31.1

### Patch Changes

- [cli] Add missing help snapshot test for `integration remove` subcommand ([#15447](https://github.com/vercel/vercel/pull/15447))

- Improve `vercel env pull` so local-only environment variables are preserved and planned changes are previewed before confirmation. ([#15420](https://github.com/vercel/vercel/pull/15420))

- Add cleanup and new marketplace evals: resource cleanup via afterAll hooks, simplified experiment config, and three new evals (find-postgres-integration, multi-product-install, metadata-discovery) ([#15425](https://github.com/vercel/vercel/pull/15425))

- Updated dependencies [[`5be46133da69676de8ae9fda71948767b945cdfc`](https://github.com/vercel/vercel/commit/5be46133da69676de8ae9fda71948767b945cdfc), [`57258b16ce76eac2b595c1bc249863feaa4587da`](https://github.com/vercel/vercel/commit/57258b16ce76eac2b595c1bc249863feaa4587da)]:
  - @vercel/detect-agent@1.2.0
  - @vercel/next@4.16.1
  - @vercel/static-build@2.9.0

## 50.31.0

### Minor Changes

- Support `maxDuration: 'max'` to allow the backend to resolve the maximum duration based on account plan type ([#15217](https://github.com/vercel/vercel/pull/15217))

### Patch Changes

- Updated dependencies [[`b5542a65e3f1b0e1d1a4b93b89ef7b14d1abfab6`](https://github.com/vercel/vercel/commit/b5542a65e3f1b0e1d1a4b93b89ef7b14d1abfab6), [`8a3558f680d592b4ea47ac7e48c99145d6368941`](https://github.com/vercel/vercel/commit/8a3558f680d592b4ea47ac7e48c99145d6368941)]:
  - @vercel/build-utils@13.8.0
  - @vercel/next@4.16.0
  - @vercel/remix-builder@5.7.0
  - @vercel/static-build@2.9.0
  - @vercel/backends@0.0.45
  - @vercel/elysia@0.1.48
  - @vercel/express@0.1.57
  - @vercel/fastify@0.1.51
  - @vercel/go@3.4.4
  - @vercel/h3@0.1.57
  - @vercel/hono@0.2.51
  - @vercel/hydrogen@1.3.6
  - @vercel/koa@0.1.31
  - @vercel/nestjs@0.2.52
  - @vercel/node@5.6.15
  - @vercel/python@6.22.0
  - @vercel/redwood@2.4.10
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.0.5

## 50.30.1

### Patch Changes

- Detect Claude Code in `vercel agent init` and write to CLAUDE.md instead of AGENTS.md; update best practices content ([#15423](https://github.com/vercel/vercel/pull/15423))

- Add a new `vc alerts` command behind `FF_ALERTS` to list observability alerts from the vercel-alerts API. ([#15389](https://github.com/vercel/vercel/pull/15389))

- Updated dependencies [[`25843696c2813a62a424516b96e5977897ad2ab1`](https://github.com/vercel/vercel/commit/25843696c2813a62a424516b96e5977897ad2ab1), [`b4b3de24d2999d88944a1c5d16f9d54887ef5929`](https://github.com/vercel/vercel/commit/b4b3de24d2999d88944a1c5d16f9d54887ef5929)]:
  - @vercel/python@6.22.0
  - @vercel/go@3.4.4
  - @vercel/build-utils@13.7.2
  - @vercel/backends@0.0.44
  - @vercel/elysia@0.1.47
  - @vercel/express@0.1.56
  - @vercel/fastify@0.1.50
  - @vercel/h3@0.1.56
  - @vercel/hono@0.2.50
  - @vercel/hydrogen@1.3.5
  - @vercel/koa@0.1.30
  - @vercel/nestjs@0.2.51
  - @vercel/next@4.15.42
  - @vercel/node@5.6.14
  - @vercel/redwood@2.4.9
  - @vercel/remix-builder@5.6.0
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.0.5
  - @vercel/static-build@2.8.48

## 50.30.0

### Minor Changes

- Add `vercel crons` command with `ls`, `run`, and `add` subcommands for managing cron jobs ([#15408](https://github.com/vercel/vercel/pull/15408))

### Patch Changes

- Add `vercel skills` command with auto-detection and search ([#15357](https://github.com/vercel/vercel/pull/15357))

- [services] adds support for subdomai configuration in experimentalServices ([#15401](https://github.com/vercel/vercel/pull/15401))

- Updated dependencies [[`768300b7bfb247613908984d8d86974434ee5473`](https://github.com/vercel/vercel/commit/768300b7bfb247613908984d8d86974434ee5473)]:
  - @vercel/build-utils@13.7.1
  - @vercel/backends@0.0.43
  - @vercel/elysia@0.1.46
  - @vercel/express@0.1.55
  - @vercel/fastify@0.1.49
  - @vercel/go@3.4.3
  - @vercel/h3@0.1.55
  - @vercel/hono@0.2.49
  - @vercel/hydrogen@1.3.5
  - @vercel/koa@0.1.29
  - @vercel/nestjs@0.2.50
  - @vercel/next@4.15.42
  - @vercel/node@5.6.13
  - @vercel/python@6.21.0
  - @vercel/redwood@2.4.9
  - @vercel/remix-builder@5.6.0
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.0.5
  - @vercel/static-build@2.8.47

## 50.29.0

### Minor Changes

- Add interactive mode to `webhooks create` and change warning prefix from `WARN!` to `WARNING!` ([#15406](https://github.com/vercel/vercel/pull/15406))

### Patch Changes

- Updated dependencies [[`32e8ba5f593fdeddeb63d241d7806d6c12fffe76`](https://github.com/vercel/vercel/commit/32e8ba5f593fdeddeb63d241d7806d6c12fffe76), [`83e804013528fc54de31082960ae31f58339bd71`](https://github.com/vercel/vercel/commit/83e804013528fc54de31082960ae31f58339bd71), [`0f1fa86770a35d0192d64d36cb46d932e1d2a12a`](https://github.com/vercel/vercel/commit/0f1fa86770a35d0192d64d36cb46d932e1d2a12a), [`813f3d324404237e3806530b465625ea33816370`](https://github.com/vercel/vercel/commit/813f3d324404237e3806530b465625ea33816370), [`0a78892b1e155eb4b587a8b84c4e6814f750697f`](https://github.com/vercel/vercel/commit/0a78892b1e155eb4b587a8b84c4e6814f750697f), [`9a973a704b7350e19d0c3ac8e110ce55eea795b2`](https://github.com/vercel/vercel/commit/9a973a704b7350e19d0c3ac8e110ce55eea795b2), [`c6f5ac6c11fb7f431b5fb634a7fb321b10c829af`](https://github.com/vercel/vercel/commit/c6f5ac6c11fb7f431b5fb634a7fb321b10c829af), [`921314f958c4ec85adb09e020310a5becb7f866c`](https://github.com/vercel/vercel/commit/921314f958c4ec85adb09e020310a5becb7f866c)]:
  - @vercel/next@4.15.42
  - @vercel/build-utils@13.7.0
  - @vercel/python@6.21.0
  - @vercel/detect-agent@1.1.1
  - @vercel/static-build@2.8.46
  - @vercel/backends@0.0.42
  - @vercel/elysia@0.1.45
  - @vercel/express@0.1.54
  - @vercel/fastify@0.1.48
  - @vercel/go@3.4.3
  - @vercel/h3@0.1.54
  - @vercel/hono@0.2.48
  - @vercel/hydrogen@1.3.5
  - @vercel/koa@0.1.28
  - @vercel/nestjs@0.2.49
  - @vercel/node@5.6.12
  - @vercel/redwood@2.4.9
  - @vercel/remix-builder@5.6.0
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.0.5

## 50.28.0

### Minor Changes

- Add --json flag to `vc deploy init` for machine-readable output ([#15390](https://github.com/vercel/vercel/pull/15390))

- Add `vercel routes` command for managing project-level routing rules. Supports creating, editing, deleting, enabling/disabling, reordering, and publishing routes with rewrites, redirects, status codes, response headers, and request transforms. Includes AI-powered route generation via `--ai` flag. ([#15349](https://github.com/vercel/vercel/pull/15349))

### Patch Changes

- Enable execution of `vercel flags prepare` without requiring authentication ([#15300](https://github.com/vercel/vercel/pull/15300))

- [services] adds support for python cron worker services ([#15175](https://github.com/vercel/vercel/pull/15175))

- Updated dependencies [[`d1c4d7052033aaf7b3f2044aa24484cb143b9348`](https://github.com/vercel/vercel/commit/d1c4d7052033aaf7b3f2044aa24484cb143b9348)]:
  - @vercel/python@6.20.2
  - @vercel/build-utils@13.6.3
  - @vercel/static-build@2.8.45
  - @vercel/backends@0.0.41
  - @vercel/elysia@0.1.44
  - @vercel/express@0.1.53
  - @vercel/fastify@0.1.47
  - @vercel/go@3.4.3
  - @vercel/h3@0.1.53
  - @vercel/hono@0.2.47
  - @vercel/hydrogen@1.3.5
  - @vercel/koa@0.1.27
  - @vercel/nestjs@0.2.48
  - @vercel/next@4.15.41
  - @vercel/node@5.6.11
  - @vercel/redwood@2.4.9
  - @vercel/remix-builder@5.6.0
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.0.5

## 50.27.1

### Patch Changes

- Updated dependencies [[`3ab1ffcd41f7359f3955954abb59a9c157df0b07`](https://github.com/vercel/vercel/commit/3ab1ffcd41f7359f3955954abb59a9c157df0b07)]:
  - @vercel/next@4.15.41

## 50.27.0

### Minor Changes

- Add `vercel agent init` command that generates an AGENTS.md file with Vercel deployment best practices ([#15356](https://github.com/vercel/vercel/pull/15356))

### Patch Changes

- print vercel CLI version on VERCEL=1 ([#15359](https://github.com/vercel/vercel/pull/15359))

- Updated dependencies [[`62700e88d527e3a3be2b317b805f778f3bf97f86`](https://github.com/vercel/vercel/commit/62700e88d527e3a3be2b317b805f778f3bf97f86)]:
  - @vercel/next@4.15.40

## 50.26.1

### Patch Changes

- Fix `vc deploy --json` to output only valid JSON to stdout when piped ([#15363](https://github.com/vercel/vercel/pull/15363))

- [fs-detectors] skip auto-detection for root-only projects ([#15364](https://github.com/vercel/vercel/pull/15364))

- Add background worker service support for Python (Dramatiq/Celery) and propagate vercel headers context to worker handlers. ([#15361](https://github.com/vercel/vercel/pull/15361))

- Updated dependencies [[`6d7057b5d55915ee0317355d7a6e022bce57d314`](https://github.com/vercel/vercel/commit/6d7057b5d55915ee0317355d7a6e022bce57d314), [`456ebe9189077b7ac3fb599f348f6d04eea654b7`](https://github.com/vercel/vercel/commit/456ebe9189077b7ac3fb599f348f6d04eea654b7)]:
  - @vercel/next@4.15.39
  - @vercel/python@6.20.1
  - @vercel/static-build@2.8.44

## 50.26.0

### Minor Changes

- feat(cli): add `activity` command to list activity events ([#15307](https://github.com/vercel/vercel/pull/15307))

  - New `vercel activity` command to list user/team activity events from the Events API
  - Supports filtering by event type (`--type`), time range (`--since`/`--until`), and project (`--project`)
  - `activity types` subcommand to list available event types
  - Auto-scopes to linked project; `--all` for team-wide events
  - Pagination via `--limit`/`--next` and JSON output via `--format json`

- Add --json flag to `vc deploy` for machine-readable output ([#15355](https://github.com/vercel/vercel/pull/15355))

### Patch Changes

- evals for auth ([#15310](https://github.com/vercel/vercel/pull/15310))

- Updated dependencies [[`5a29c7d82b8db011197381c14e430cb9a91ed1b1`](https://github.com/vercel/vercel/commit/5a29c7d82b8db011197381c14e430cb9a91ed1b1), [`2bff98408f54b33f9acd849370d676cde0042096`](https://github.com/vercel/vercel/commit/2bff98408f54b33f9acd849370d676cde0042096), [`c596221d9e0828ba96d598232bb59235f7576568`](https://github.com/vercel/vercel/commit/c596221d9e0828ba96d598232bb59235f7576568), [`200cd3840b3ef953941cfffd4969a3fd44178938`](https://github.com/vercel/vercel/commit/200cd3840b3ef953941cfffd4969a3fd44178938)]:
  - @vercel/next@4.15.38
  - @vercel/python@6.20.0
  - @vercel/static-build@2.8.44
  - @vercel/build-utils@13.6.2
  - @vercel/redwood@2.4.9
  - @vercel/rust@1.0.5

## 50.25.6

### Patch Changes

- Updated dependencies [[`9721f4948a72d273f792c54f5393aa50ac279209`](https://github.com/vercel/vercel/commit/9721f4948a72d273f792c54f5393aa50ac279209)]:
  - @vercel/build-utils@13.6.2
  - @vercel/next@4.15.37
  - @vercel/backends@0.0.40
  - @vercel/elysia@0.1.43
  - @vercel/express@0.1.52
  - @vercel/fastify@0.1.46
  - @vercel/go@3.4.3
  - @vercel/h3@0.1.52
  - @vercel/hono@0.2.46
  - @vercel/hydrogen@1.3.5
  - @vercel/koa@0.1.26
  - @vercel/nestjs@0.2.47
  - @vercel/node@5.6.10
  - @vercel/python@6.19.0
  - @vercel/redwood@2.4.9
  - @vercel/remix-builder@5.6.0
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.0.5
  - @vercel/static-build@2.8.44

## 50.25.5

### Patch Changes

- Add a `--search` option to `vc logs` that passes the raw query through to the request logs API, while preserving existing `--query` behavior. ([#15302](https://github.com/vercel/vercel/pull/15302))

- Updated dependencies []:
  - @vercel/static-build@2.8.43

## 50.25.4

### Patch Changes

- feat(cli): add optional search query to `vercel integration discover` ([#15320](https://github.com/vercel/vercel/pull/15320))

- [python] setup logging in `vc_init_dev` to route records with level <= `WARNING` to `stdout` and with level >= `ERROR` to `stderr`. ([#15328](https://github.com/vercel/vercel/pull/15328))

- Enable service route-prefix auto stripping for explicitly configured ([#15327](https://github.com/vercel/vercel/pull/15327))
  multi-service `vercel.json` setups across runtimes, matching generated-prefix
  behavior during build and dev orchestration.

- [services] fix multiple route-owning builders writing to build output API ([#15323](https://github.com/vercel/vercel/pull/15323))

  Fix `vc build` services route merging when multiple builders return `buildOutputPath`.
  Instead of reusing a single merged `.vercel/output/config.json` for the first matching build, `vc build` now reads each builder's own `config.json`,
  scopes those routes to service ownership, and merges routes/overrides per builder. This prevents sibling service routes from being dropped and restores expected app-level 404 behavior.

- Updated dependencies [[`b5483654e4c8a6c1128d2afd0eca2e081ff70403`](https://github.com/vercel/vercel/commit/b5483654e4c8a6c1128d2afd0eca2e081ff70403)]:
  - @vercel/python@6.19.0

## 50.25.3

### Patch Changes

- feat(cli): skip inline terms for integrations requiring browser install ([#15308](https://github.com/vercel/vercel/pull/15308))

- evals outputs ([#15312](https://github.com/vercel/vercel/pull/15312))

- Updated dependencies [[`61104b4d6f28ac8b84a237a2dfd4c16b9cc1fcac`](https://github.com/vercel/vercel/commit/61104b4d6f28ac8b84a237a2dfd4c16b9cc1fcac)]:
  - @vercel/python@6.18.1

## 50.25.2

### Patch Changes

- cli(metrics): align schema with query engine and rename incomingRequest to edgeRequest ([#15301](https://github.com/vercel/vercel/pull/15301))

  - Remove `tokens` unit type (now `count`), drop `unique` aggregation, add `p50`
  - Remove unsupported events: `analyticsEvent`, `analyticsPageview`, `blobStoreState`, `dataCacheState`
  - Update dimensions, measures, and `filterOnly` flags across all events
  - Rename `incomingRequest` to `edgeRequest` with query engine aliasing for agent understanding

- Adding in skills matrix for evals ([#15280](https://github.com/vercel/vercel/pull/15280))

- Ellipsize long group values in `metrics` text output to prevent excessively wide tables. Values exceeding 60 characters are truncated by keeping equal start/end portions with `…` in the middle. ([#15279](https://github.com/vercel/vercel/pull/15279))

- fix(cli): stop showing region as required in help since server handles region selection ([#15194](https://github.com/vercel/vercel/pull/15194))

- Remove `--order-by` flag from `metrics query` command; ordering is handled server-side. ([#15281](https://github.com/vercel/vercel/pull/15281))

- fix: dev server OOM issues for large functions ([#15260](https://github.com/vercel/vercel/pull/15260))

- Updated dependencies []:
  - @vercel/build-utils@13.6.1
  - @vercel/next@4.15.36
  - @vercel/redwood@2.4.9
  - @vercel/rust@1.0.5
  - @vercel/static-build@2.8.43

## 50.25.1

### Patch Changes

- Add `buy` command for purchasing Vercel products (credits, addons, pro, v0, domains) ([#15038](https://github.com/vercel/vercel/pull/15038))

- Suggest `vercel integration guide` after successful provisioning, use deeplink format for dashboard URL, and mention `integration discover` in `integration guide` help ([#15293](https://github.com/vercel/vercel/pull/15293))

- Support add-on purchasing in `vercel buy` CLI ([#15172](https://github.com/vercel/vercel/pull/15172))

- Add `vercel buy pro` subcommand for purchasing Pro plan ([#15221](https://github.com/vercel/vercel/pull/15221))

- fix(cli): improve agent discoverability of integration-resource commands ([#15275](https://github.com/vercel/vercel/pull/15275))

  - Add `integration-resource` cross-references in `integration --help` and `integration remove --help`
  - Emit structured JSON with resource names and next commands when `integration remove --format=json --yes` fails because resources still exist

- Updated dependencies [[`3880e1028840aae6883211b79a1a30c7432580f3`](https://github.com/vercel/vercel/commit/3880e1028840aae6883211b79a1a30c7432580f3), [`90238372d2bd0df7b9c0b31331106c242179d526`](https://github.com/vercel/vercel/commit/90238372d2bd0df7b9c0b31331106c242179d526), [`0d4117901cfc24e19e4f81a860d7565f6aecafa6`](https://github.com/vercel/vercel/commit/0d4117901cfc24e19e4f81a860d7565f6aecafa6)]:
  - @vercel/python@6.18.0
  - @vercel/next@4.15.36
  - @vercel/build-utils@13.6.1
  - @vercel/backends@0.0.39
  - @vercel/elysia@0.1.42
  - @vercel/express@0.1.51
  - @vercel/fastify@0.1.45
  - @vercel/go@3.4.3
  - @vercel/h3@0.1.51
  - @vercel/hono@0.2.45
  - @vercel/hydrogen@1.3.5
  - @vercel/koa@0.1.25
  - @vercel/nestjs@0.2.46
  - @vercel/node@5.6.9
  - @vercel/redwood@2.4.9
  - @vercel/remix-builder@5.6.0
  - @vercel/ruby@2.3.2
  - @vercel/rust@1.0.5
  - @vercel/static-build@2.8.43

## 50.25.0

### Minor Changes

- Launch auto-provision flow as default for `vercel integration add` and `vercel install`. The `FF_AUTO_PROVISION_INSTALL` flag is now a kill-switch (`=0` to revert) instead of opt-in. ([#15265](https://github.com/vercel/vercel/pull/15265))

- [services] make the `experimentalServices` config the primary marker for the services flow ([#15246](https://github.com/vercel/vercel/pull/15246))

- Added command to fetch a development OIDC token ([#14785](https://github.com/vercel/vercel/pull/14785))

### Patch Changes

- Rename fetch to nodeFetch when importing from node-fetch ([#15232](https://github.com/vercel/vercel/pull/15232))

- Add setup/destroy hooks and context handling to the CLI eval runner. ([#15247](https://github.com/vercel/vercel/pull/15247))

- [services] fix dev server hang when FastAPI CLI is used ([#15274](https://github.com/vercel/vercel/pull/15274))

- Fix `--help` flag to return exit code 0 instead of 2 for the `metrics` command, aligning with standard CLI conventions. ([#15259](https://github.com/vercel/vercel/pull/15259))

- Rename fetch to nodeFetch in cases where it is an import from node-fetch ([#15234](https://github.com/vercel/vercel/pull/15234))

- Change `vercel metrics` default query output from CSV to rich text with metadata, summary tables, sparklines, and optional raw values via `--raw-values`. ([#15178](https://github.com/vercel/vercel/pull/15178))

- Removes the legacy SSO redirect flow code. ([#15228](https://github.com/vercel/vercel/pull/15228))

- Updated dependencies [[`ad86425c3e0a1d1738cef8464dd767dd1d9a0e9a`](https://github.com/vercel/vercel/commit/ad86425c3e0a1d1738cef8464dd767dd1d9a0e9a), [`3d872692c601abeec98743d2af3a3ea19587e799`](https://github.com/vercel/vercel/commit/3d872692c601abeec98743d2af3a3ea19587e799), [`d9e3a570a9c6ee47afa3446ec611b6a9e4b4feec`](https://github.com/vercel/vercel/commit/d9e3a570a9c6ee47afa3446ec611b6a9e4b4feec), [`2db57840669ca2fa8dadf492bd38c21bf9e3cfeb`](https://github.com/vercel/vercel/commit/2db57840669ca2fa8dadf492bd38c21bf9e3cfeb), [`0d42acfd22e51e51cb0e4a5aea7c19f3886ed496`](https://github.com/vercel/vercel/commit/0d42acfd22e51e51cb0e4a5aea7c19f3886ed496), [`8404a7315260851495d708f1c7c6e870d7ffa007`](https://github.com/vercel/vercel/commit/8404a7315260851495d708f1c7c6e870d7ffa007), [`fbf649223e6fa8b509295a85784347dcebd4a0b0`](https://github.com/vercel/vercel/commit/fbf649223e6fa8b509295a85784347dcebd4a0b0), [`b3a96cc4f276ce8d16c695eabd499d3a17e73aa8`](https://github.com/vercel/vercel/commit/b3a96cc4f276ce8d16c695eabd499d3a17e73aa8), [`9a6358529f0737415110cf03d626dc9ee8e99126`](https://github.com/vercel/vercel/commit/9a6358529f0737415110cf03d626dc9ee8e99126)]:
  - @vercel/remix-builder@5.6.0
  - @vercel/python@6.17.0
  - @vercel/next@4.15.35
  - @vercel/node@5.6.8
  - @vercel/static-build@2.8.42
  - @vercel/build-utils@13.6.0
  - @vercel/go@3.4.3
  - @vercel/backends@0.0.38
  - @vercel/elysia@0.1.41
  - @vercel/express@0.1.50
  - @vercel/fastify@0.1.44
  - @vercel/h3@0.1.50
  - @vercel/hono@0.2.44
  - @vercel/koa@0.1.24
  - @vercel/nestjs@0.2.45
  - @vercel/redwood@2.4.9
  - @vercel/rust@1.0.5
  - @vercel/hydrogen@1.3.5
  - @vercel/ruby@2.3.2

## 50.24.0

### Minor Changes

- [dev] skip project setup for `vc dev` if `--local` or `-L` flag is passed. ([#15239](https://github.com/vercel/vercel/pull/15239))

### Patch Changes

- feat(cli): add --format=json support to `integration add` (auto-provision) ([#15250](https://github.com/vercel/vercel/pull/15250))

- Updated dependencies []:
  - @vercel/build-utils@13.5.0
  - @vercel/next@4.15.34
  - @vercel/redwood@2.4.9
  - @vercel/rust@1.0.5
  - @vercel/static-build@2.8.41

## 50.23.2

### Patch Changes

- feat(cli): open browser for terms acceptance in non-interactive environments ([#15220](https://github.com/vercel/vercel/pull/15220))

- Updated dependencies [[`bd1d00198ef056743ea0d90d53a37f597b950836`](https://github.com/vercel/vercel/commit/bd1d00198ef056743ea0d90d53a37f597b950836), [`392771190fae24857baf0035b2814a2d8ab84130`](https://github.com/vercel/vercel/commit/392771190fae24857baf0035b2814a2d8ab84130)]:
  - @vercel/python@6.16.1
  - @vercel/next@4.15.34

## 50.23.1

### Patch Changes

- feat(cli): add `--installation-id` flag for `integration add` / `install` to handle multiple installations ([#15200](https://github.com/vercel/vercel/pull/15200))

- Updated dependencies [[`e5492c2de9d5381f1feb185c26b37061f26519d5`](https://github.com/vercel/vercel/commit/e5492c2de9d5381f1feb185c26b37061f26519d5)]:
  - @vercel/next@4.15.33

## 50.23.0

### Minor Changes

- [dev] allow to skip authentication and project linking for `vc dev` by setting `VERCEL_EXPERIMENTAL_DEV_SKIP_LINK` env var. ([#15122](https://github.com/vercel/vercel/pull/15122))

- [services] detect project root to prevent accidental setup of a service as a standalone project. ([#15187](https://github.com/vercel/vercel/pull/15187))

### Patch Changes

- Fix re-authentication for teams with missing scope to use the device code flow instead of the deprecated SSO redirect flow. ([#15074](https://github.com/vercel/vercel/pull/15074))

- Add CLI eval for vc env command ([#15118](https://github.com/vercel/vercel/pull/15118))

- Updated dependencies []:
  - @vercel/node@5.6.7

## 50.22.3

### Patch Changes

- feat(cli): add `--prefix` flag to `integration add` for env var namespacing ([#15192](https://github.com/vercel/vercel/pull/15192))

- Pass v0 meta to project creation ([#15098](https://github.com/vercel/vercel/pull/15098))

## 50.22.2

### Patch Changes

- fix(cli): add `integration-resource` command to `vc --help` output ([#15191](https://github.com/vercel/vercel/pull/15191))

- feat(cli): add marketplace funnel telemetry to integration add command ([#15065](https://github.com/vercel/vercel/pull/15065))

- fix(cli): send bare array for installation threshold batch endpoint ([#15154](https://github.com/vercel/vercel/pull/15154))

- fix(cli): filter empty strings from trailing commas in array metadata ([#15163](https://github.com/vercel/vercel/pull/15163))

- fix(cli): add non-TTY guards and fix exit codes in marketplace commands ([#15158](https://github.com/vercel/vercel/pull/15158))

- fix(cli): show actionable error when removing integration with existing resources ([#15164](https://github.com/vercel/vercel/pull/15164))

- fix(cli): fix create-threshold help example, decimal parsing, exit code, error message, and balance mapping ([#15154](https://github.com/vercel/vercel/pull/15154))

- Adding in a non-interactive flag for env command ([#14912](https://github.com/vercel/vercel/pull/14912))

- fix(cli): unify teamId scoping for all marketplace integration commands ([#15183](https://github.com/vercel/vercel/pull/15183))

- Updated dependencies [[`7d2603c0bf55d61dbde8a35c62ea12c598b1a7ec`](https://github.com/vercel/vercel/commit/7d2603c0bf55d61dbde8a35c62ea12c598b1a7ec), [`3c4aff4acbfa603705556d145236b8a9ef106331`](https://github.com/vercel/vercel/commit/3c4aff4acbfa603705556d145236b8a9ef106331), [`984d44875f959058f5d13fea27373785b1d66b6f`](https://github.com/vercel/vercel/commit/984d44875f959058f5d13fea27373785b1d66b6f), [`88817b1ca96e2c04c0a965cc226d47a58b5cab6b`](https://github.com/vercel/vercel/commit/88817b1ca96e2c04c0a965cc226d47a58b5cab6b), [`cb79f6f8080fddd3673a8911566085e0265b060b`](https://github.com/vercel/vercel/commit/cb79f6f8080fddd3673a8911566085e0265b060b)]:
  - @vercel/go@3.4.2
  - @vercel/next@4.15.32
  - @vercel/python@6.16.0
  - @vercel/ruby@2.3.2
  - @vercel/build-utils@13.5.0
  - @vercel/static-build@2.8.41
  - @vercel/backends@0.0.37
  - @vercel/elysia@0.1.40
  - @vercel/express@0.1.49
  - @vercel/fastify@0.1.43
  - @vercel/h3@0.1.49
  - @vercel/hono@0.2.43
  - @vercel/hydrogen@1.3.5
  - @vercel/koa@0.1.23
  - @vercel/nestjs@0.2.44
  - @vercel/node@5.6.7
  - @vercel/redwood@2.4.9
  - @vercel/remix-builder@5.5.10
  - @vercel/rust@1.0.5

## 50.22.1

### Patch Changes

- fix(cli): use --format=json instead of deprecated --json in discover example ([#15159](https://github.com/vercel/vercel/pull/15159))

- fix(cli): make `install --help` show same dynamic help as `integration add --help` ([#15130](https://github.com/vercel/vercel/pull/15130))

- fix(cli): add missing open mock in login/future test ([#15156](https://github.com/vercel/vercel/pull/15156))

- Add `--format=json` support to `integration balance`, `integration remove`, `integration-resource remove`, and `integration-resource disconnect` commands ([#15056](https://github.com/vercel/vercel/pull/15056))

- feat(cli): `integration open` now supports opening resource dashboards and JSON output via `--format=json` ([#15128](https://github.com/vercel/vercel/pull/15128))

- Updated dependencies [[`5825a06900224835c4beb010b01977354cad0dc3`](https://github.com/vercel/vercel/commit/5825a06900224835c4beb010b01977354cad0dc3)]:
  - @vercel/python@6.15.1

## 50.22.0

### Minor Changes

- feat(cli): add `vercel integration guide` command ([#15108](https://github.com/vercel/vercel/pull/15108))

  Adds a new `vercel integration guide` subcommand that displays getting started guides,
  code snippets, and resource links for marketplace integrations directly in the terminal.

  Supports single-product and multi-product integrations with interactive product and
  framework selection. Includes `--framework` flag for non-interactive framework
  selection (useful for CI/agents). Output is raw markdown written to stdout for easy
  piping to files or other tools.

### Patch Changes

- fix(cli): fix missing planId in non-subscription plan web fallback ([#15152](https://github.com/vercel/vercel/pull/15152))

- [services] ([#15093](https://github.com/vercel/vercel/pull/15093))
  - consolidate `workspace` and `entrypoint` from `experimentalServices` `vercel.json` schema
  - make `framework` config in service optional -- infer framework from service workspace when not explicitly provided
- Updated dependencies [[`09b3540742ac86b768de9775929fef1ef36db412`](https://github.com/vercel/vercel/commit/09b3540742ac86b768de9775929fef1ef36db412), [`fc56fb91b4dafabe0f68f86efeabbaf98b2642bc`](https://github.com/vercel/vercel/commit/fc56fb91b4dafabe0f68f86efeabbaf98b2642bc)]:
  - @vercel/build-utils@13.4.3
  - @vercel/python@6.15.0
  - @vercel/backends@0.0.36
  - @vercel/elysia@0.1.39
  - @vercel/express@0.1.48
  - @vercel/fastify@0.1.42
  - @vercel/go@3.4.1
  - @vercel/h3@0.1.48
  - @vercel/hono@0.2.42
  - @vercel/hydrogen@1.3.5
  - @vercel/koa@0.1.22
  - @vercel/nestjs@0.2.43
  - @vercel/next@4.15.31
  - @vercel/node@5.6.6
  - @vercel/redwood@2.4.9
  - @vercel/remix-builder@5.5.10
  - @vercel/ruby@2.3.1
  - @vercel/rust@1.0.5
  - @vercel/static-build@2.8.40

## 50.21.0

### Minor Changes

- Add `--all` flag to `vercel ls` command and improve behavior when not linked to a project ([#15143](https://github.com/vercel/vercel/pull/15143))

  - `vercel ls` no longer requires a linked project. When not linked, it now lists all deployments across all projects in the current scope
  - Added `--all` flag to explicitly list deployments across all projects, even when linked to a specific project
  - Added "Project" column to the deployment table output to show which project each deployment belongs to
  - JSON output (`--format json`) is unchanged and continues to include the `name` field for project name

### Patch Changes

- fix(cli): Handle SIGINT during upgrade prompt without showing a stacktrace ([#15105](https://github.com/vercel/vercel/pull/15105))

- Use formatted tables for `metrics schema` output, matching the convention used by other list commands ([#15138](https://github.com/vercel/vercel/pull/15138))

- Updated dependencies [[`5d1f55af04d0fdba7e7ac86f9eeda44316f54f5b`](https://github.com/vercel/vercel/commit/5d1f55af04d0fdba7e7ac86f9eeda44316f54f5b)]:
  - @vercel/next@4.15.31

## 50.20.0

### Minor Changes

- Add private Blob storage support: ([#15075](https://github.com/vercel/vercel/pull/15075))

  - Create private stores: `vercel blob create-store my-store --access private`
  - Upload to private stores: `vercel blob put file.txt --access private`
  - Download blobs with the new `blob get` command: `vercel blob get file.txt --access private` (works with both public and private stores)
  - Copy blobs: `vercel blob copy source.txt dest.txt --access private`
  - Display access type (Public/Private) in `vercel blob store get` output

  The `--access` flag defaults to `public` for backward compatibility.

  Flatten blob store commands: `blob create-store`, `blob delete-store`, `blob get-store`.
  Rename `--force` to `--allow-overwrite`.
  Add conditional headers: `--if-match` for put/del/copy, `--if-none-match` for get.
  Old commands and options are deprecated but still work.

### Patch Changes

- Remove metrics schema entries not supported by the query engine ([#15110](https://github.com/vercel/vercel/pull/15110))

  Removes events (`prReview`, `prReviewModelUsage`, `reviewedPrComplete`), a measure (`coldStartDurationMs` from `functionExecution`), and several dimensions (`originHostname`, `originPath`, `originRoute` from `functionExecution`; `requestHostname` from `aiGatewayRequest`, `blobDataTransfer`, `imageTransformation`, `imageTransformationFailure`; `environment` and `projectId` from `blobDataTransfer` and `blobOperation`) that the observability query engine rejects.

- Patches the experimental embedding of flag definitions. ([#15027](https://github.com/vercel/vercel/pull/15027))

  The changed functionality is only enabled when the `VERCEL_EXPERIMENTAL_EMBED_FLAG_DEFINITIONS` environment variable is set. The existing `@vercel/flags-core` library is already forwards-compatible with the new format.

  Adds a new `vercel flags prepare` command to prepare flag definitions for embedding. It is not necessary to run this command manually, as it is automatically invoked during the build process on Vercel. Only call this if you are building outside of Vercel.

  See [https://vercel.com/docs/flags/vercel-flags/sdks/core#embedded-definitions](https://vercel.com/docs/flags/vercel-flags/sdks/core#embedded-definitions).

- Updated dependencies [[`2cfc724e76a54a1b5e090266c412e7c8e353fc4a`](https://github.com/vercel/vercel/commit/2cfc724e76a54a1b5e090266c412e7c8e353fc4a), [`2cfc724e76a54a1b5e090266c412e7c8e353fc4a`](https://github.com/vercel/vercel/commit/2cfc724e76a54a1b5e090266c412e7c8e353fc4a)]:
  - @vercel/next@4.15.30

## 50.19.1

### Patch Changes

- Prompt for Marketplace terms inline and install before provisioning in `integration add` ([#15030](https://github.com/vercel/vercel/pull/15030))

## 50.19.0

### Minor Changes

- Add `--environment` repeatable flag to `vercel integration add` ([#15053](https://github.com/vercel/vercel/pull/15053))

  Allows specifying which environments to connect a resource to (e.g., `--environment production --environment preview`). Defaults to all three environments (production, preview, development) when not specified, preserving backward compatibility.

### Patch Changes

- [cli][feature-flagged] Add `metrics` command to query observability metrics for your Vercel project or team ([#15073](https://github.com/vercel/vercel/pull/15073))

- Fix `vercel install` (alias `vercel i`) to forward all flags (`--name`, `--metadata`, `--plan`, `--no-connect`, `--no-env-pull`) to `integration add` and propagate the exit code ([#15049](https://github.com/vercel/vercel/pull/15049))

- Refactor import-builders tests to use public API and mock install; stop exporting resolveBuilders. ([#15085](https://github.com/vercel/vercel/pull/15085))

- adding an eval for non-interactive mode ([#15092](https://github.com/vercel/vercel/pull/15092))

- [services] inject `VERCEL_SERVICE_ROUTE_PREFIX` env vars ([#15096](https://github.com/vercel/vercel/pull/15096))

- Fix headless login browser error ([#15107](https://github.com/vercel/vercel/pull/15107))

- Adding in eval for vc build ([#15112](https://github.com/vercel/vercel/pull/15112))

- Updated dependencies [[`700f047501fe7b896f2af8ff2e6dcea0e014a00e`](https://github.com/vercel/vercel/commit/700f047501fe7b896f2af8ff2e6dcea0e014a00e), [`88353afe588b95709af20ba2b82ba83d8a60f90c`](https://github.com/vercel/vercel/commit/88353afe588b95709af20ba2b82ba83d8a60f90c)]:
  - @vercel/python@6.14.1
  - @vercel/build-utils@13.4.2
  - @vercel/backends@0.0.35
  - @vercel/elysia@0.1.38
  - @vercel/express@0.1.47
  - @vercel/fastify@0.1.41
  - @vercel/go@3.4.1
  - @vercel/h3@0.1.47
  - @vercel/hono@0.2.41
  - @vercel/hydrogen@1.3.5
  - @vercel/koa@0.1.21
  - @vercel/nestjs@0.2.42
  - @vercel/next@4.15.29
  - @vercel/node@5.6.5
  - @vercel/redwood@2.4.9
  - @vercel/remix-builder@5.5.10
  - @vercel/ruby@2.3.1
  - @vercel/rust@1.0.5
  - @vercel/static-build@2.8.39

## 50.18.2

### Patch Changes

- Fix `integration add` auto-provision to exit 1 when browser fallback is triggered instead of falsely reporting success. Add `.catch()` to all `open()` calls to prevent unhandled promise rejections in headless/CI environments. ([#15048](https://github.com/vercel/vercel/pull/15048))

- fix(cli): validate auto-generated resource names against product-specific rules ([#15052](https://github.com/vercel/vercel/pull/15052))

- Add support for `functions[*].functionFailoverRegions` in `vercel.json` and build output config generation. ([#14969](https://github.com/vercel/vercel/pull/14969))

  This enables per-function failover region configuration instead of only top-level defaults for all functions.

- Creating an evals directory to start adding in ai evals ([#15086](https://github.com/vercel/vercel/pull/15086))

- Updated dependencies [[`55f0afe883f44c25eab02a9334b2b17b6130c140`](https://github.com/vercel/vercel/commit/55f0afe883f44c25eab02a9334b2b17b6130c140), [`e7685ebeba19b30ae6549860aa8fcd07ba49a6d0`](https://github.com/vercel/vercel/commit/e7685ebeba19b30ae6549860aa8fcd07ba49a6d0), [`1a42226920e36b035b0bd19717c5691103f61199`](https://github.com/vercel/vercel/commit/1a42226920e36b035b0bd19717c5691103f61199)]:
  - @vercel/next@4.15.29
  - @vercel/build-utils@13.4.1
  - @vercel/static-build@2.8.38
  - @vercel/python@6.14.0
  - @vercel/backends@0.0.34
  - @vercel/elysia@0.1.37
  - @vercel/express@0.1.46
  - @vercel/fastify@0.1.40
  - @vercel/go@3.4.1
  - @vercel/h3@0.1.46
  - @vercel/hono@0.2.40
  - @vercel/hydrogen@1.3.5
  - @vercel/koa@0.1.20
  - @vercel/nestjs@0.2.41
  - @vercel/node@5.6.4
  - @vercel/redwood@2.4.9
  - @vercel/remix-builder@5.5.10
  - @vercel/ruby@2.3.1
  - @vercel/rust@1.0.5

## 50.18.1

### Patch Changes

- Add more precise errors and debug messages for auth issues ([#14992](https://github.com/vercel/vercel/pull/14992))

- Add tracing when installing builders ([#15071](https://github.com/vercel/vercel/pull/15071))

- Use namespaced vc.builder span attributes (builder.name, builder.version, builder.dynamicallyInstalled) so they appear correctly in Datadog and don't conflict with reserved `version` tag ([#15078](https://github.com/vercel/vercel/pull/15078))

- non-interactive mode should allow scope argument ([#15077](https://github.com/vercel/vercel/pull/15077))

## 50.18.0

### Minor Changes

- Support easier auth from cursor / claude ([#15050](https://github.com/vercel/vercel/pull/15050))

### Patch Changes

- non-interactive mode for link ([#14884](https://github.com/vercel/vercel/pull/14884))

- Add experimental manual deployment support ([#14857](https://github.com/vercel/vercel/pull/14857))

- Fix `integration remove`, `integration balance`, and `integration open` commands failing to find integrations by explicitly passing `teamId` to the configurations API ([#15054](https://github.com/vercel/vercel/pull/15054))

- Require slash syntax for multi-product integrations in non-TTY mode, keep interactive product selector for TTY ([#15047](https://github.com/vercel/vercel/pull/15047))

- Move builders back into bundle ([#15059](https://github.com/vercel/vercel/pull/15059))

- Updated dependencies [[`463395162462988e7d3276781d2fdff0685e225b`](https://github.com/vercel/vercel/commit/463395162462988e7d3276781d2fdff0685e225b), [`6e58410ff849c281735c6acae59b3b0e86136f15`](https://github.com/vercel/vercel/commit/6e58410ff849c281735c6acae59b3b0e86136f15)]:
  - @vercel/go@3.4.1
  - @vercel/ruby@2.3.1
  - @vercel/python@6.13.0
  - @vercel/static-build@2.8.37

## 50.17.1

### Patch Changes

- Fix proxy-agent dependency issue ([#15044](https://github.com/vercel/vercel/pull/15044))

## 50.17.0

### Minor Changes

- Install builder packages on demand ([#15023](https://github.com/vercel/vercel/pull/15023))

- Display functions exceeding 250MB uncompressed size limit with total size and breakdown of largest dependencies (requires environment variable VERCEL_ANALYZE_BUILD_OUTPUT=1). ([#14067](https://github.com/vercel/vercel/pull/14067))

### Patch Changes

- Add `--format=json` option to `vercel integration list` and show project name in table header when results are scoped to a project ([#15007](https://github.com/vercel/vercel/pull/15007))

- Fix builder import resolution from pre-installed depenencies ([#15041](https://github.com/vercel/vercel/pull/15041))

- Services routing improvements: ([#15018](https://github.com/vercel/vercel/pull/15018))

  - Fix route ownership scoping so parent service catch-alls (e.g. Vite SPA fallback) don't capture sibling service prefixes
  - Move shared ownership-guard helpers (`getOwnershipGuard`, `scopeRouteSourceToOwnership`) to `@vercel/routing-utils`
  - Place runtime service function outputs under internal `/_svc/<service>/index` namespace to prevent filesystem path leakage
  - Block `/_svc` as a reserved routePrefix in service validation
  - Scope all builder-emitted routes (not just route-owning builders) to their service ownership before merging

- Updated dependencies []:
  - @vercel/static-build@2.8.37
  - @vercel/build-utils@13.4.0
  - @vercel/next@4.15.28
  - @vercel/redwood@2.4.9
  - @vercel/rust@1.0.5

## 50.16.0

### Minor Changes

- [services] synchronize dependencies in dev mode for JS/TS and Python services ([#14987](https://github.com/vercel/vercel/pull/14987))

- Add `contract` cli cmd for checking contract commitments ([#14735](https://github.com/vercel/vercel/pull/14735))

- [services] inject service URLs into web services as local paths ([#15024](https://github.com/vercel/vercel/pull/15024))

- Add `usage` command to check billing and usage information ([#14733](https://github.com/vercel/vercel/pull/14733))

### Patch Changes

- Add `--plan` flag to `vercel integration add` for specifying a billing plan ID ([#14965](https://github.com/vercel/vercel/pull/14965))

- Include the current Vercel CLI version in `.vercel/output/builds.json` generated by `vercel build`. ([#14999](https://github.com/vercel/vercel/pull/14999))

- Fix `vc link` sometimes prompting to select a repo-linked Project twice and ensure `env pull` uses the newly linked `.vercel/project.json` instead of falling back to `.vercel/repo.json`. ([#15017](https://github.com/vercel/vercel/pull/15017))

- non-interactive mode for link - ensureLink ([#15004](https://github.com/vercel/vercel/pull/15004))

- Fixed deployment rate limit error message displaying incorrect retry time ([#14947](https://github.com/vercel/vercel/pull/14947))

- [services] services dev server orchestrator framework fallback fix ([#14985](https://github.com/vercel/vercel/pull/14985))

- Add new expirementalTrigger format for queues v2beta ([#14970](https://github.com/vercel/vercel/pull/14970))

- non-interactive mode for link - selectOrg ([#15003](https://github.com/vercel/vercel/pull/15003))

- non-interactive mode for link ([#15001](https://github.com/vercel/vercel/pull/15001))

- Remove tags column from `integration discover` table and compact terminal views to reduce width on small screens. Tags remain available in JSON output. ([#15000](https://github.com/vercel/vercel/pull/15000))

- non-interactive mode for link - enable for agents ([#15002](https://github.com/vercel/vercel/pull/15002))

- Add `--breakdown` option to `vercel usage` for viewing usage broken down by period ([#14741](https://github.com/vercel/vercel/pull/14741))

- Updated dependencies [[`8f2c79045858cd41fa89522ee13f2ce5d6c81be1`](https://github.com/vercel/vercel/commit/8f2c79045858cd41fa89522ee13f2ce5d6c81be1), [`2686071de8e17161babea397fcd12226de8ecce9`](https://github.com/vercel/vercel/commit/2686071de8e17161babea397fcd12226de8ecce9), [`2b9147bd5678dd9c6b4710aa5c1e8388f993898c`](https://github.com/vercel/vercel/commit/2b9147bd5678dd9c6b4710aa5c1e8388f993898c), [`a960cf23a42ff1a570c808ee9567670c24422f98`](https://github.com/vercel/vercel/commit/a960cf23a42ff1a570c808ee9567670c24422f98)]:
  - @vercel/build-utils@13.4.0
  - @vercel/python@6.12.0
  - @vercel/backends@0.0.33
  - @vercel/elysia@0.1.36
  - @vercel/express@0.1.45
  - @vercel/fastify@0.1.39
  - @vercel/go@3.4.0
  - @vercel/h3@0.1.45
  - @vercel/hono@0.2.39
  - @vercel/hydrogen@1.3.5
  - @vercel/koa@0.1.19
  - @vercel/nestjs@0.2.40
  - @vercel/next@4.15.28
  - @vercel/node@5.6.3
  - @vercel/redwood@2.4.9
  - @vercel/remix-builder@5.5.10
  - @vercel/ruby@2.3.0
  - @vercel/rust@1.0.5
  - @vercel/static-build@2.8.37

## 50.15.1

### Patch Changes

- Updated dependencies [[`52e1397166d4912079afe92fd8bf91664e59f43c`](https://github.com/vercel/vercel/commit/52e1397166d4912079afe92fd8bf91664e59f43c)]:
  - @vercel/python@6.11.1

## 50.15.0

### Minor Changes

- Add `vercel flags` command to manage feature flags from the CLI. This includes subcommands for listing, inspecting, creating, deleting, archiving, enabling, and disabling feature flags, as well as managing SDK keys for flag evaluation. ([#14710](https://github.com/vercel/vercel/pull/14710))

  New commands:

  - `vercel flags ls` - List all feature flags
  - `vercel flags inspect <flag>` - Display detailed information about a feature flag, including its variants
  - `vercel flags add <slug>` - Create a new feature flag
  - `vercel flags rm <flag>` - Delete a feature flag (must be archived first)
  - `vercel flags archive <flag>` - Archive a feature flag
  - `vercel flags disable <flag>` - Disable a flag in an environment
  - `vercel flags enable <flag>` - Enable a flag in an environment
  - `vercel flags sdk-keys ls` - List SDK keys
  - `vercel flags sdk-keys add` - Create a new SDK key
  - `vercel flags sdk-keys rm <key>` - Delete an SDK key

- Add `--metadata` / `-m` flag to `vercel integration add` for non-interactive provisioning ([#14871](https://github.com/vercel/vercel/pull/14871))

- Add `vc link add` subcommand to append projects to existing repo.json ([#14968](https://github.com/vercel/vercel/pull/14968))

- [services] detect and manage virtual environments for Python services ([#14952](https://github.com/vercel/vercel/pull/14952))

- Improved startup time 1.2-1.5x for CLI commands by implementing a different bundling & lazy loading strategy ([#14930](https://github.com/vercel/vercel/pull/14930))

  Specifically, speedup the following subcommands: deploy, env, list, link, build, dev (informed by telemetry end-user usage data). The rest of the commands also became faster due to reduced amount of code they need to load.

### Patch Changes

- Add `vercel integration discover` with human-readable and JSON output for installable marketplace integrations and products. ([#14948](https://github.com/vercel/vercel/pull/14948))

- Add service configuration to BuildOptions ([#14918](https://github.com/vercel/vercel/pull/14918))

- [cli] `integration add`: auto-connect resources to all environments and auto-run `env pull` after provisioning. Add `--no-connect` and `--no-env-pull` opt-out flags. Print resource dashboard URL on success. ([#14964](https://github.com/vercel/vercel/pull/14964))

- Write `repo.json` "orgId" field on a per-project basis ([#14967](https://github.com/vercel/vercel/pull/14967))

- - Fix services routing for runtime entrypoints by using extensionless function destinations, disabling framework `defaultRoutes` injection during services builds, and ensuring deterministic route merging precedence for services. ([#14946](https://github.com/vercel/vercel/pull/14946))
  - Scope route-owning builder routes to their owning service prefixes in services mode, preventing cross-service route leakage
- Updated dependencies [[`012a8e410d09d9a5dcf060b30b4b24b08500823d`](https://github.com/vercel/vercel/commit/012a8e410d09d9a5dcf060b30b4b24b08500823d), [`9b8f974bbb64fb857b068428b0c2fdccee6ad83c`](https://github.com/vercel/vercel/commit/9b8f974bbb64fb857b068428b0c2fdccee6ad83c), [`96310842f34741ccced49eb9bd392631c2de4d14`](https://github.com/vercel/vercel/commit/96310842f34741ccced49eb9bd392631c2de4d14)]:
  - @vercel/build-utils@13.3.5
  - @vercel/python@6.11.0
  - @vercel/backends@0.0.32
  - @vercel/elysia@0.1.35
  - @vercel/express@0.1.44
  - @vercel/fastify@0.1.38
  - @vercel/go@3.4.0
  - @vercel/h3@0.1.44
  - @vercel/hono@0.2.38
  - @vercel/hydrogen@1.3.5
  - @vercel/koa@0.1.18
  - @vercel/nestjs@0.2.39
  - @vercel/next@4.15.28
  - @vercel/node@5.6.2
  - @vercel/redwood@2.4.9
  - @vercel/remix-builder@5.5.10
  - @vercel/ruby@2.3.0
  - @vercel/rust@1.0.5
  - @vercel/static-build@2.8.36

## 50.14.1

### Patch Changes

- Add support for `regions` in `vercel.json` function-level configuration. ([#14963](https://github.com/vercel/vercel/pull/14963))

  Matching function `regions` are now parsed from `functions` config, written into lambda output config, and documented in config types so they override top-level deployment regions for that function.

- Remove `customErrorPage` configuration support from `vercel.json` ([#14832](https://github.com/vercel/vercel/pull/14832))

- Updated dependencies [[`45963f54f26a3e54df58a3b6a30e383de4094dd1`](https://github.com/vercel/vercel/commit/45963f54f26a3e54df58a3b6a30e383de4094dd1), [`2c09a1d3486e905d6b1a9c6280739d81e9958cec`](https://github.com/vercel/vercel/commit/2c09a1d3486e905d6b1a9c6280739d81e9958cec), [`2c09a1d3486e905d6b1a9c6280739d81e9958cec`](https://github.com/vercel/vercel/commit/2c09a1d3486e905d6b1a9c6280739d81e9958cec), [`7a78b1b4144602550a3be48cd9a976e5e2934a51`](https://github.com/vercel/vercel/commit/7a78b1b4144602550a3be48cd9a976e5e2934a51), [`87ff85b1277d84021bc83aec6fc97021d3fdab9d`](https://github.com/vercel/vercel/commit/87ff85b1277d84021bc83aec6fc97021d3fdab9d)]:
  - @vercel/build-utils@13.3.4
  - @vercel/backends@0.0.31
  - @vercel/python@6.10.0
  - @vercel/elysia@0.1.34
  - @vercel/express@0.1.43
  - @vercel/fastify@0.1.37
  - @vercel/go@3.4.0
  - @vercel/h3@0.1.43
  - @vercel/hono@0.2.37
  - @vercel/hydrogen@1.3.5
  - @vercel/koa@0.1.17
  - @vercel/nestjs@0.2.38
  - @vercel/next@4.15.28
  - @vercel/node@5.6.1
  - @vercel/redwood@2.4.9
  - @vercel/remix-builder@5.5.10
  - @vercel/ruby@2.3.0
  - @vercel/rust@1.0.5
  - @vercel/static-build@2.8.35

## 50.14.0

### Minor Changes

- Add `--name` flag to `vercel integration add` command to specify custom resource names. When not provided, resource names are auto-generated using the pattern `{productSlug}-{color}-{noun}` to match the web checkout flow. ([#14863](https://github.com/vercel/vercel/pull/14863))

- [services] add a dev lock for `vercel dev` to prevent launching multiple `vercel dev` processes for a multi-service projects. ([#14897](https://github.com/vercel/vercel/pull/14897))

### Patch Changes

- Pass detected agent name as `actor` in deployment request body ([#14955](https://github.com/vercel/vercel/pull/14955))

- cli: load local .env files in `vercel env run` ([#14870](https://github.com/vercel/vercel/pull/14870))

- Add `integration add <integration>/<product>` slash syntax to skip product selection prompt, and dynamic help listing available products for multi-product integrations ([#14898](https://github.com/vercel/vercel/pull/14898))

- Add interactive and flag based configuration of rolling releases ([#14942](https://github.com/vercel/vercel/pull/14942))

- Surface hidden marketplace CLI commands (`balance` and `create-threshold`) in `--help` output ([#14844](https://github.com/vercel/vercel/pull/14844))

- Track deployment ID in telemetry after successful deployment creation. ([#14954](https://github.com/vercel/vercel/pull/14954))

- Updated dependencies [[`2edb2843d99bdfa4bf4697826a5f6eeedccdef78`](https://github.com/vercel/vercel/commit/2edb2843d99bdfa4bf4697826a5f6eeedccdef78), [`ec03f4df820531ff2fc891f62ab865db15786f17`](https://github.com/vercel/vercel/commit/ec03f4df820531ff2fc891f62ab865db15786f17)]:
  - @vercel/python@6.9.0
  - @vercel/node@5.6.0
  - @vercel/ruby@2.3.0
  - @vercel/next@4.15.28
  - @vercel/elysia@0.1.33
  - @vercel/express@0.1.42
  - @vercel/fastify@0.1.36
  - @vercel/h3@0.1.42
  - @vercel/hono@0.2.36
  - @vercel/koa@0.1.16
  - @vercel/nestjs@0.2.37

## 50.13.2

### Patch Changes

- [services] add service name validation ([#14907](https://github.com/vercel/vercel/pull/14907))

- fix(cli): correct permissive issues ([#14881](https://github.com/vercel/vercel/pull/14881))

- Fix environment variable auto-pull during project linking to not interfere with explicit environment targeting. ([#14818](https://github.com/vercel/vercel/pull/14818))

  - `vercel pull --environment=X` no longer auto-pulls development env vars during linking
  - Skip env pull prompt in non-TTY environments (CI) during `vercel link`

- Adding non-interactive mode for agents ([#14880](https://github.com/vercel/vercel/pull/14880))

- Updated dependencies [[`d887f6cba4db5caf1cb320d94d6118da678c4bd3`](https://github.com/vercel/vercel/commit/d887f6cba4db5caf1cb320d94d6118da678c4bd3), [`12b2f08c4271133c784f276bc933592b28204af2`](https://github.com/vercel/vercel/commit/12b2f08c4271133c784f276bc933592b28204af2), [`2d61173cd73860fedc23edc0552c86d0e21fccd3`](https://github.com/vercel/vercel/commit/2d61173cd73860fedc23edc0552c86d0e21fccd3), [`f708ca65bccf6942bcd8501f34101e659aa256d6`](https://github.com/vercel/vercel/commit/f708ca65bccf6942bcd8501f34101e659aa256d6), [`9bf27beab1fe4f1f6d6126679f2687c209594027`](https://github.com/vercel/vercel/commit/9bf27beab1fe4f1f6d6126679f2687c209594027)]:
  - @vercel/next@4.15.27
  - @vercel/python@6.8.0
  - @vercel/node@5.5.33
  - @vercel/backends@0.0.30
  - @vercel/static-build@2.8.34
  - @vercel/build-utils@13.3.3
  - @vercel/elysia@0.1.32
  - @vercel/express@0.1.41
  - @vercel/fastify@0.1.35
  - @vercel/h3@0.1.41
  - @vercel/hono@0.2.35
  - @vercel/koa@0.1.15
  - @vercel/nestjs@0.2.36
  - @vercel/go@3.4.0
  - @vercel/hydrogen@1.3.5
  - @vercel/redwood@2.4.9
  - @vercel/remix-builder@5.5.10
  - @vercel/ruby@2.2.5
  - @vercel/rust@1.0.5

## 50.13.1

### Patch Changes

- Updated dependencies [[`6a4c0798c2240d2df2b166177fe19cc296ba31bb`](https://github.com/vercel/vercel/commit/6a4c0798c2240d2df2b166177fe19cc296ba31bb), [`8520612eb01131be823819e5bb72c120e6edfd9f`](https://github.com/vercel/vercel/commit/8520612eb01131be823819e5bb72c120e6edfd9f)]:
  - @vercel/next@4.15.26

## 50.13.0

### Minor Changes

- Adds experimental support for embedding Vercel Flags definitions during build. ([#14838](https://github.com/vercel/vercel/pull/14838))

  When `VERCEL_EXPERIMENTAL_EMBED_FLAG_DEFINITIONS=1` is set, the CLI scans environment variables for Vercel Flags SDK keys (prefixed with `vf_`) and fetches their flag definitions. The definitions are written to a synthetic `@vercel/flags-definitions` module in `node_modules` that can be imported at runtime.

### Patch Changes

- Updated dependencies [[`a172b3c68ba75bf8f9e517fe476cebe2e32bdb8c`](https://github.com/vercel/vercel/commit/a172b3c68ba75bf8f9e517fe476cebe2e32bdb8c), [`d59e76b47c3a491afe5dff6ee76224ed77ac8d74`](https://github.com/vercel/vercel/commit/d59e76b47c3a491afe5dff6ee76224ed77ac8d74)]:
  - @vercel/next@4.15.25

## 50.12.3

### Patch Changes

- Updated dependencies [[`9561dbff50f66222cbc99d2a00042338ec692b4f`](https://github.com/vercel/vercel/commit/9561dbff50f66222cbc99d2a00042338ec692b4f), [`299527554c6dc1b94b08e89c677231409005cc75`](https://github.com/vercel/vercel/commit/299527554c6dc1b94b08e89c677231409005cc75)]:
  - @vercel/next@4.15.24
  - @vercel/python@6.7.0

## 50.12.2

### Patch Changes

- Add source and defaultResourceName query params to legacy integration add web UI path ([#14868](https://github.com/vercel/vercel/pull/14868))

- [services] build time service url env vars ([#14893](https://github.com/vercel/vercel/pull/14893))

- Updated dependencies [[`fc357e11cb4b00ab8ec413a0ea3586a87e733f0e`](https://github.com/vercel/vercel/commit/fc357e11cb4b00ab8ec413a0ea3586a87e733f0e), [`84f121190813b2840a6a16279dcaa75dcb2872cd`](https://github.com/vercel/vercel/commit/84f121190813b2840a6a16279dcaa75dcb2872cd), [`ff320caa5c8a0857aad0b989699207a6a703256f`](https://github.com/vercel/vercel/commit/ff320caa5c8a0857aad0b989699207a6a703256f)]:
  - @vercel/build-utils@13.3.2
  - @vercel/go@3.4.0
  - @vercel/backends@0.0.29
  - @vercel/elysia@0.1.31
  - @vercel/express@0.1.40
  - @vercel/fastify@0.1.34
  - @vercel/h3@0.1.40
  - @vercel/hono@0.2.34
  - @vercel/hydrogen@1.3.5
  - @vercel/koa@0.1.14
  - @vercel/nestjs@0.2.35
  - @vercel/next@4.15.23
  - @vercel/node@5.5.32
  - @vercel/python@6.6.0
  - @vercel/redwood@2.4.9
  - @vercel/remix-builder@5.5.10
  - @vercel/ruby@2.2.5
  - @vercel/rust@1.0.5
  - @vercel/static-build@2.8.33

## 50.12.1

### Patch Changes

- Add support for `VERCEL_TOKEN` environment variable ([#14831](https://github.com/vercel/vercel/pull/14831))

  The CLI now reads the `VERCEL_TOKEN` environment variable as an alternative to the `--token` flag. This allows for easier scripting and CI/CD integration without needing to pass the token as a command-line argument.

  The `--token` flag takes precedence over the environment variable when both are provided.

- Fix `vc link --repo` in git worktree ([#14867](https://github.com/vercel/vercel/pull/14867))

- Simplify CLI update prompt to yes/no confirmation with changelog link in body ([#14885](https://github.com/vercel/vercel/pull/14885))

- Updated dependencies [[`df1d02d5257e33dc10640b20eea1c1e59c5842cf`](https://github.com/vercel/vercel/commit/df1d02d5257e33dc10640b20eea1c1e59c5842cf), [`e558a1657f5aa43048cde0f3b97bead7c9bf1070`](https://github.com/vercel/vercel/commit/e558a1657f5aa43048cde0f3b97bead7c9bf1070)]:
  - @vercel/next@4.15.23

## 50.12.0

### Minor Changes

- Add project-wide log querying to the logs command with filtering by level, environment, source, status code, and time range. Auto-detects current git branch to filter logs. Streams live logs when a deployment is specified. ([#14808](https://github.com/vercel/vercel/pull/14808))

### Patch Changes

- Update deprecated tar package ([#14877](https://github.com/vercel/vercel/pull/14877))

- Update help command for API ([#14883](https://github.com/vercel/vercel/pull/14883))

- [services] `vercel dev` will add the known framework prefix to env vars for services ([#14866](https://github.com/vercel/vercel/pull/14866))

- Fix typos in CLI help examples for marketplace integration commands ([#14841](https://github.com/vercel/vercel/pull/14841))

- Fix malformed teamId query parameter in prepayment balance API ([#14859](https://github.com/vercel/vercel/pull/14859))

- Updated dependencies [[`87a745eb501d3a94542b84f4e02ceca0a7359da0`](https://github.com/vercel/vercel/commit/87a745eb501d3a94542b84f4e02ceca0a7359da0), [`f45189244c2ca28083b0077532be4e2d9945faf0`](https://github.com/vercel/vercel/commit/f45189244c2ca28083b0077532be4e2d9945faf0), [`62cc6882af96db938f36f64e7c220516d1741150`](https://github.com/vercel/vercel/commit/62cc6882af96db938f36f64e7c220516d1741150)]:
  - @vercel/go@3.3.5
  - @vercel/build-utils@13.3.1
  - @vercel/backends@0.0.28
  - @vercel/elysia@0.1.30
  - @vercel/express@0.1.39
  - @vercel/fastify@0.1.33
  - @vercel/h3@0.1.39
  - @vercel/hono@0.2.33
  - @vercel/hydrogen@1.3.5
  - @vercel/koa@0.1.13
  - @vercel/nestjs@0.2.34
  - @vercel/next@4.15.22
  - @vercel/node@5.5.31
  - @vercel/python@6.6.0
  - @vercel/redwood@2.4.9
  - @vercel/remix-builder@5.5.10
  - @vercel/ruby@2.2.5
  - @vercel/rust@1.0.5
  - @vercel/static-build@2.8.32

## 50.11.0

### Minor Changes

- Add multi-service support for `vercel dev`. When `VERCEL_USE_EXPERIMENTAL_SERVICES=1` is set, the CLI auto-detects different multi-service layouts and orchestrates dev servers for each service through a single proxy server. ([#14805](https://github.com/vercel/vercel/pull/14805))

### Patch Changes

- [services] add `services` to `config.json` ([#14847](https://github.com/vercel/vercel/pull/14847))

- Updated dependencies [[`3ee91bd6782888e626486c706dcba65fd51ba0e5`](https://github.com/vercel/vercel/commit/3ee91bd6782888e626486c706dcba65fd51ba0e5), [`81383be63cb499db3c2f1e3ef39153d6e5f1f5cf`](https://github.com/vercel/vercel/commit/81383be63cb499db3c2f1e3ef39153d6e5f1f5cf), [`2a6e1f5d55080e205e55481fa096b043650b382a`](https://github.com/vercel/vercel/commit/2a6e1f5d55080e205e55481fa096b043650b382a), [`ce9208286ed6d29d6764ea4d290680ad98e65d22`](https://github.com/vercel/vercel/commit/ce9208286ed6d29d6764ea4d290680ad98e65d22)]:
  - @vercel/build-utils@13.3.0
  - @vercel/python@6.6.0
  - @vercel/next@4.15.22
  - @vercel/backends@0.0.27
  - @vercel/elysia@0.1.29
  - @vercel/express@0.1.38
  - @vercel/fastify@0.1.32
  - @vercel/go@3.3.4
  - @vercel/h3@0.1.38
  - @vercel/hono@0.2.32
  - @vercel/hydrogen@1.3.5
  - @vercel/koa@0.1.12
  - @vercel/nestjs@0.2.33
  - @vercel/node@5.5.30
  - @vercel/redwood@2.4.9
  - @vercel/remix-builder@5.5.10
  - @vercel/ruby@2.2.5
  - @vercel/rust@1.0.5
  - @vercel/static-build@2.8.31

## 50.10.2

### Patch Changes

- Updated dependencies [[`45da221a89eae3b63137317dbbd9a5532c3a40c3`](https://github.com/vercel/vercel/commit/45da221a89eae3b63137317dbbd9a5532c3a40c3), [`349ac92f9a2e74fe372843b2753c129d7cd8d948`](https://github.com/vercel/vercel/commit/349ac92f9a2e74fe372843b2753c129d7cd8d948)]:
  - @vercel/static-build@2.8.30
  - @vercel/python@6.5.1

## 50.10.1

### Patch Changes

- Move backends builder detection to detectBuilders phase ([#14830](https://github.com/vercel/vercel/pull/14830))

- Updated dependencies [[`4500f1f482cdc19e0904be3b0e5922ceffc6de62`](https://github.com/vercel/vercel/commit/4500f1f482cdc19e0904be3b0e5922ceffc6de62), [`6d87d02723d4385ed1d08bb855fcc43f9466a984`](https://github.com/vercel/vercel/commit/6d87d02723d4385ed1d08bb855fcc43f9466a984)]:
  - @vercel/build-utils@13.2.17
  - @vercel/backends@0.0.26
  - @vercel/elysia@0.1.28
  - @vercel/express@0.1.37
  - @vercel/fastify@0.1.31
  - @vercel/go@3.3.4
  - @vercel/h3@0.1.37
  - @vercel/hono@0.2.31
  - @vercel/hydrogen@1.3.5
  - @vercel/koa@0.1.11
  - @vercel/nestjs@0.2.32
  - @vercel/next@4.15.21
  - @vercel/node@5.5.29
  - @vercel/python@6.5.0
  - @vercel/redwood@2.4.9
  - @vercel/remix-builder@5.5.10
  - @vercel/ruby@2.2.5
  - @vercel/rust@1.0.5
  - @vercel/static-build@2.8.29

## 50.10.0

### Minor Changes

- feat(cli): Add webhooks command for managing webhooks ([#14789](https://github.com/vercel/vercel/pull/14789))

  Adds a new `webhooks` command to the Vercel CLI with the following subcommands:

  - `webhooks ls` - List all webhooks with optional `--format json` output
  - `webhooks get <id>` - Get details of a specific webhook with optional `--format json` output
  - `webhooks create <url> --event <event>` - Create a new webhook with specified events
  - `webhooks rm <id>` - Remove a webhook with `--yes` flag to skip confirmation

  Webhook event types are fetched dynamically from the OpenAPI spec to stay in sync with the API.

- Added experimental services support in the CLI new project flow. When `VERCEL_USE_EXPERIMENTAL_SERVICES=1` is set and a project's `vercel.json` contains `experimentalServices`, the CLI will detect and display the configured services during project setup, automatically selecting the "services" framework preset. ([#14776](https://github.com/vercel/vercel/pull/14776))

### Patch Changes

- Improve logsv2 command output format with compact single-line display, text-based level labels, dynamic column widths, and smart date display ([#14767](https://github.com/vercel/vercel/pull/14767))

- Skip update check when running on Vercel to prevent unnecessary worker spawning in build container ([#14794](https://github.com/vercel/vercel/pull/14794))

- fix --help exit codes for marketplace commands ([#14834](https://github.com/vercel/vercel/pull/14834))

- Updated dependencies [[`687f73cebb6ae1cdd7c7feb0910967de99a17ad6`](https://github.com/vercel/vercel/commit/687f73cebb6ae1cdd7c7feb0910967de99a17ad6), [`e7c5d5fd41e124ef7314978b351696d130e89917`](https://github.com/vercel/vercel/commit/e7c5d5fd41e124ef7314978b351696d130e89917), [`c3104a1ae9dbf9048e08bb2fa85605a95b254876`](https://github.com/vercel/vercel/commit/c3104a1ae9dbf9048e08bb2fa85605a95b254876), [`b029736b4be8dac135bef77283f47e1450faf0a9`](https://github.com/vercel/vercel/commit/b029736b4be8dac135bef77283f47e1450faf0a9), [`d36c1ad3ddaf9303041e61a0a41d973b02007988`](https://github.com/vercel/vercel/commit/d36c1ad3ddaf9303041e61a0a41d973b02007988), [`5b31b133970539986ff9e98013d2c364536bd0b5`](https://github.com/vercel/vercel/commit/5b31b133970539986ff9e98013d2c364536bd0b5)]:
  - @vercel/next@4.15.21
  - @vercel/python@6.5.0
  - @vercel/remix-builder@5.5.10
  - @vercel/backends@0.0.25
  - @vercel/static-build@2.8.28
  - @vercel/node@5.5.28
  - @vercel/express@0.1.36

## 50.9.6

### Patch Changes

- Updated dependencies [[`4af9fb938b453e5473e08abf76fd992cd3962979`](https://github.com/vercel/vercel/commit/4af9fb938b453e5473e08abf76fd992cd3962979), [`2f40a42174ed49e9aed98fab5b5ca4e2b2dacf8e`](https://github.com/vercel/vercel/commit/2f40a42174ed49e9aed98fab5b5ca4e2b2dacf8e), [`3df0f7787542be38aa74f3ccfa744a724a6dde80`](https://github.com/vercel/vercel/commit/3df0f7787542be38aa74f3ccfa744a724a6dde80)]:
  - @vercel/python@6.4.2
  - @vercel/next@4.15.20
  - @vercel/backends@0.0.24
  - @vercel/express@0.1.35

## 50.9.5

### Patch Changes

- Updated dependencies [[`26f1f5190c881ea0362157ac3622a3b49bdcba8d`](https://github.com/vercel/vercel/commit/26f1f5190c881ea0362157ac3622a3b49bdcba8d)]:
  - @vercel/python@6.4.1

## 50.9.4

### Patch Changes

- Updated dependencies [[`c0a87e350e67b67e1b8a3610cde16a7d86f931fd`](https://github.com/vercel/vercel/commit/c0a87e350e67b67e1b8a3610cde16a7d86f931fd), [`1bc969a200180c5828212c43861c7548dbd3e51c`](https://github.com/vercel/vercel/commit/1bc969a200180c5828212c43861c7548dbd3e51c)]:
  - @vercel/next@4.15.19

## 50.9.3

### Patch Changes

- Updated dependencies [[`eb74394228153cf3fd6728bc0a4cc3e80f3e6e8c`](https://github.com/vercel/vercel/commit/eb74394228153cf3fd6728bc0a4cc3e80f3e6e8c)]:
  - @vercel/python@6.4.0

## 50.9.2

### Patch Changes

- fix(cli): Scope DELETE confirmation prompt to `vercel api` command only ([#14787](https://github.com/vercel/vercel/pull/14787))

  This fixes a regression from #14769 where the DELETE confirmation prompt was incorrectly applied to all DELETE operations (e.g., `vercel env rm`, `vercel alias rm`) instead of only the `vercel api` command. Commands like `env rm` and `alias rm` have their own `--yes` flags for confirmation and should not be affected.

- experimental rust runtime framework preset ([#14765](https://github.com/vercel/vercel/pull/14765))

- Add redirects command to top level help message. ([#14772](https://github.com/vercel/vercel/pull/14772))

- Updated dependencies []:
  - @vercel/static-build@2.8.28

## 50.9.1

### Patch Changes

- Updated dependencies [[`cce5b52a24a5ca0471334d13482d2a6b3bfc7910`](https://github.com/vercel/vercel/commit/cce5b52a24a5ca0471334d13482d2a6b3bfc7910)]:
  - @vercel/next@4.15.18

## 50.9.0

### Minor Changes

- Add confirmation prompt for DELETE API operations and agent mode warning ([#14769](https://github.com/vercel/vercel/pull/14769))

  - DELETE operations now require user confirmation before proceeding
  - When running under an AI agent with `--dangerously-skip-permissions`, a warning is displayed to stderr
  - In non-TTY mode, DELETE operations fail unless `--dangerously-skip-permissions` is used

### Patch Changes

- Add auto-provision flow for integration resources (behind feature flag) ([#14734](https://github.com/vercel/vercel/pull/14734))

- Revert "[cli] Use promote flow when targeting production alias" ([#14771](https://github.com/vercel/vercel/pull/14771))

- Improved curl generation with auth header placeholder ([#14752](https://github.com/vercel/vercel/pull/14752))

## 50.8.1

### Patch Changes

- Updated dependencies [[`31afeb2546b316a2e9553ee937d9771b86898e0e`](https://github.com/vercel/vercel/commit/31afeb2546b316a2e9553ee937d9771b86898e0e)]:
  - @vercel/ruby@2.2.5
  - @vercel/static-build@2.8.28

## 50.8.0

### Minor Changes

- Updated `vercel alias` command to use the promote flow when aliasing to a production alias. When the target alias matches one of the project's configured production domains, the command now calls the promote API instead of directly assigning the alias, ensuring proper production deployment handling. ([#14755](https://github.com/vercel/vercel/pull/14755))

### Patch Changes

- [experimental] Adds support for building multiple services when framework mode is set to "services" ([#14739](https://github.com/vercel/vercel/pull/14739))

- Updated dependencies []:
  - @vercel/static-build@2.8.28

## 50.7.1

### Patch Changes

- Prebuilt Bulk Redirects ([#14627](https://github.com/vercel/vercel/pull/14627))

- Updated dependencies []:
  - @vercel/node@5.5.28

## 50.7.0

### Minor Changes

- Add improved styling to vercel api interactive mode ([#14746](https://github.com/vercel/vercel/pull/14746))

### Patch Changes

- Update styling for beta commands ([#14750](https://github.com/vercel/vercel/pull/14750))

## 50.6.2

### Patch Changes

- Add positional deployment argument to logsv2 command for backwards-compatible logs replacement ([#14717](https://github.com/vercel/vercel/pull/14717))

## 50.6.1

### Patch Changes

- Add up to 30 seconds of random skew to APIs returning `Retry-After` headers to prevent thundering herds fighting over a single rate limit token. ([#14737](https://github.com/vercel/vercel/pull/14737))

## 50.6.0

### Minor Changes

- Use condensed prompt for upgrade when on TTY ([#14736](https://github.com/vercel/vercel/pull/14736))

### Patch Changes

- Updated dependencies [[`ca38c18d1c442d193560620d4b15e73b7b6ea753`](https://github.com/vercel/vercel/commit/ca38c18d1c442d193560620d4b15e73b7b6ea753)]:
  - @vercel/next@4.15.17

## 50.5.2

### Patch Changes

- Add maxConcurrency to experimentalTriggers ([#14725](https://github.com/vercel/vercel/pull/14725))

- Updated dependencies [[`556d9b418d411e74bd59f682264a31dc71163026`](https://github.com/vercel/vercel/commit/556d9b418d411e74bd59f682264a31dc71163026), [`c213ff76bbce37a0e933078e9a07d2c8c73952c4`](https://github.com/vercel/vercel/commit/c213ff76bbce37a0e933078e9a07d2c8c73952c4), [`556d9b418d411e74bd59f682264a31dc71163026`](https://github.com/vercel/vercel/commit/556d9b418d411e74bd59f682264a31dc71163026)]:
  - @vercel/build-utils@13.2.16
  - @vercel/python@6.3.2
  - @vercel/backends@0.0.23
  - @vercel/elysia@0.1.27
  - @vercel/express@0.1.34
  - @vercel/fastify@0.1.30
  - @vercel/go@3.3.4
  - @vercel/h3@0.1.36
  - @vercel/hono@0.2.30
  - @vercel/hydrogen@1.3.5
  - @vercel/koa@0.1.10
  - @vercel/nestjs@0.2.31
  - @vercel/next@4.15.16
  - @vercel/node@5.5.28
  - @vercel/redwood@2.4.9
  - @vercel/remix-builder@5.5.9
  - @vercel/ruby@2.2.4
  - @vercel/rust@1.0.5
  - @vercel/static-build@2.8.28

## 50.5.1

### Patch Changes

- Mild refactor of compile-vercel-config ([#14707](https://github.com/vercel/vercel/pull/14707))

- Throw explicit error when vercel.ts routes compilation creates a conflict ([#14709](https://github.com/vercel/vercel/pull/14709))

- vercel.ts: normalize items in `routes` array to routes format ([#14705](https://github.com/vercel/vercel/pull/14705))

- Improvements to vercel api command. Better ls, and help output ([#14720](https://github.com/vercel/vercel/pull/14720))

- Updated dependencies [[`e0e7e3cdd180eb1e07e2ebaba809a2486b546b5d`](https://github.com/vercel/vercel/commit/e0e7e3cdd180eb1e07e2ebaba809a2486b546b5d)]:
  - @vercel/rust@1.0.5

## 50.5.0

### Minor Changes

- New, consistent --format command for machine readable output ([#14609](https://github.com/vercel/vercel/pull/14609))

- api command ([#14715](https://github.com/vercel/vercel/pull/14715))

- Detect Augment and OpenCode agents ([#14635](https://github.com/vercel/vercel/pull/14635))

### Patch Changes

- Track CLI as source for marketplace integration installations ([#14713](https://github.com/vercel/vercel/pull/14713))

- Do not show default project settings when framework is detected ([#14608](https://github.com/vercel/vercel/pull/14608))

- Fix flakey link tests caused by Inquirer type-ahead search ([#14716](https://github.com/vercel/vercel/pull/14716))

- Updated dependencies [[`64b4577b6d702335478af47c8395bf36daf4f311`](https://github.com/vercel/vercel/commit/64b4577b6d702335478af47c8395bf36daf4f311), [`1ba97e3af1c1240703df3297fbbf7af0f809dd56`](https://github.com/vercel/vercel/commit/1ba97e3af1c1240703df3297fbbf7af0f809dd56)]:
  - @vercel/python@6.3.1
  - @vercel/detect-agent@1.1.0

## 50.4.11

### Patch Changes

- Add hidden `logsv2` command with request-logs API support ([#14656](https://github.com/vercel/vercel/pull/14656))

## 50.4.10

### Patch Changes

- Add warning when adding/updating env vars ([#14696](https://github.com/vercel/vercel/pull/14696))

  1. When keys have prefixes that expose values to the client
  2. The value has whitespace
  3. The values are exposed and the key matches a pattern for a sensitive value like a password

- removing error ([#14704](https://github.com/vercel/vercel/pull/14704))

- Updated dependencies [[`ee4463453cfe0711bf46491c080f97b196bdaa5a`](https://github.com/vercel/vercel/commit/ee4463453cfe0711bf46491c080f97b196bdaa5a), [`583c0521046dde3574afa506eb4fa7b9c150394f`](https://github.com/vercel/vercel/commit/583c0521046dde3574afa506eb4fa7b9c150394f), [`3eff9995d2f7703475bf67f99f15f08f1f693dd5`](https://github.com/vercel/vercel/commit/3eff9995d2f7703475bf67f99f15f08f1f693dd5)]:
  - @vercel/build-utils@13.2.15
  - @vercel/next@4.15.16
  - @vercel/backends@0.0.23
  - @vercel/elysia@0.1.26
  - @vercel/express@0.1.33
  - @vercel/fastify@0.1.29
  - @vercel/go@3.3.4
  - @vercel/h3@0.1.35
  - @vercel/hono@0.2.29
  - @vercel/hydrogen@1.3.5
  - @vercel/koa@0.1.9
  - @vercel/nestjs@0.2.30
  - @vercel/node@5.5.27
  - @vercel/python@6.3.0
  - @vercel/redwood@2.4.9
  - @vercel/remix-builder@5.5.9
  - @vercel/ruby@2.2.4
  - @vercel/rust@1.0.4
  - @vercel/static-build@2.8.27

## 50.4.9

### Patch Changes

- Add `experimentalServices` to `vercel.json` ([#14612](https://github.com/vercel/vercel/pull/14612))

- Add syncpack to enforce @types/node version consistency across the monorepo. ([#14665](https://github.com/vercel/vercel/pull/14665))

  Update @types/node to 20.11.0 and fix type compatibility issues.

- Updated dependencies [[`62219fc149835b98a98e03272fd8c965489ee43f`](https://github.com/vercel/vercel/commit/62219fc149835b98a98e03272fd8c965489ee43f), [`c8dbba4d310cbdd0733e6552aa969dc706b1076e`](https://github.com/vercel/vercel/commit/c8dbba4d310cbdd0733e6552aa969dc706b1076e), [`c762e424822819ba1bd8dd0f1fe6496741f7b586`](https://github.com/vercel/vercel/commit/c762e424822819ba1bd8dd0f1fe6496741f7b586), [`8e4b946e795ae36f7b9984edbc5d8cd4887e6fc4`](https://github.com/vercel/vercel/commit/8e4b946e795ae36f7b9984edbc5d8cd4887e6fc4), [`7719d28c3ec368a236d149118025a049b110d9f4`](https://github.com/vercel/vercel/commit/7719d28c3ec368a236d149118025a049b110d9f4)]:
  - @vercel/python@6.3.0
  - @vercel/static-build@2.8.26
  - @vercel/build-utils@13.2.14
  - @vercel/go@3.3.4
  - @vercel/backends@0.0.23
  - @vercel/elysia@0.1.25
  - @vercel/express@0.1.32
  - @vercel/fastify@0.1.28
  - @vercel/h3@0.1.34
  - @vercel/hono@0.2.28
  - @vercel/hydrogen@1.3.5
  - @vercel/koa@0.1.8
  - @vercel/nestjs@0.2.29
  - @vercel/next@4.15.15
  - @vercel/node@5.5.26
  - @vercel/redwood@2.4.9
  - @vercel/remix-builder@5.5.9
  - @vercel/ruby@2.2.4
  - @vercel/rust@1.0.4

## 50.4.8

### Patch Changes

- [python] experimental python runtime framework preset ([#14646](https://github.com/vercel/vercel/pull/14646))

- Updated dependencies [[`5f085b86b26310e027de5b757a4aac3ff88a9c02`](https://github.com/vercel/vercel/commit/5f085b86b26310e027de5b757a4aac3ff88a9c02), [`687e433a0230123108906876c4b9ea16e617f594`](https://github.com/vercel/vercel/commit/687e433a0230123108906876c4b9ea16e617f594)]:
  - @vercel/build-utils@13.2.13
  - @vercel/python@6.2.1
  - @vercel/static-build@2.8.25
  - @vercel/backends@0.0.22
  - @vercel/elysia@0.1.24
  - @vercel/express@0.1.31
  - @vercel/fastify@0.1.27
  - @vercel/go@3.3.3
  - @vercel/h3@0.1.33
  - @vercel/hono@0.2.27
  - @vercel/hydrogen@1.3.5
  - @vercel/koa@0.1.7
  - @vercel/nestjs@0.2.28
  - @vercel/next@4.15.15
  - @vercel/node@5.5.25
  - @vercel/redwood@2.4.9
  - @vercel/remix-builder@5.5.9
  - @vercel/ruby@2.2.4
  - @vercel/rust@1.0.4

## 50.4.7

### Patch Changes

- Updated dependencies [[`0869e01a9b2012b8a3f07d35b92829a8e1f8b3b5`](https://github.com/vercel/vercel/commit/0869e01a9b2012b8a3f07d35b92829a8e1f8b3b5)]:
  - @vercel/python@6.2.0

## 50.4.6

### Patch Changes

- Updated dependencies [[`186967277069593406948c0e3099477ba43e181a`](https://github.com/vercel/vercel/commit/186967277069593406948c0e3099477ba43e181a), [`b6767ac1736e308146399d675b53fef68b99fad3`](https://github.com/vercel/vercel/commit/b6767ac1736e308146399d675b53fef68b99fad3)]:
  - @vercel/build-utils@13.2.12
  - @vercel/go@3.3.3
  - @vercel/backends@0.0.22
  - @vercel/elysia@0.1.23
  - @vercel/express@0.1.30
  - @vercel/fastify@0.1.26
  - @vercel/h3@0.1.32
  - @vercel/hono@0.2.26
  - @vercel/hydrogen@1.3.5
  - @vercel/koa@0.1.6
  - @vercel/nestjs@0.2.27
  - @vercel/next@4.15.15
  - @vercel/node@5.5.24
  - @vercel/python@6.1.6
  - @vercel/redwood@2.4.9
  - @vercel/remix-builder@5.5.9
  - @vercel/ruby@2.2.4
  - @vercel/rust@1.0.4
  - @vercel/static-build@2.8.24

## 50.4.5

### Patch Changes

- Updated dependencies [[`06bf941478bf7bfe479193ca77cfe3b00ff1a85e`](https://github.com/vercel/vercel/commit/06bf941478bf7bfe479193ca77cfe3b00ff1a85e), [`06bf941478bf7bfe479193ca77cfe3b00ff1a85e`](https://github.com/vercel/vercel/commit/06bf941478bf7bfe479193ca77cfe3b00ff1a85e)]:
  - @vercel/build-utils@13.2.11
  - @vercel/go@3.3.2
  - @vercel/backends@0.0.22
  - @vercel/elysia@0.1.22
  - @vercel/express@0.1.29
  - @vercel/fastify@0.1.25
  - @vercel/h3@0.1.31
  - @vercel/hono@0.2.25
  - @vercel/hydrogen@1.3.5
  - @vercel/koa@0.1.5
  - @vercel/nestjs@0.2.26
  - @vercel/next@4.15.15
  - @vercel/node@5.5.23
  - @vercel/python@6.1.6
  - @vercel/redwood@2.4.9
  - @vercel/remix-builder@5.5.9
  - @vercel/ruby@2.2.4
  - @vercel/rust@1.0.4
  - @vercel/static-build@2.8.23

## 50.4.4

### Patch Changes

- Adjust `vc blob --help` wording for the `store` subcommand ([#14631](https://github.com/vercel/vercel/pull/14631))

- Updated dependencies []:
  - @vercel/static-build@2.8.22

## 50.4.3

### Patch Changes

- Updated dependencies [[`1b6adc44482303dd8b7c25faca36ce37733b847a`](https://github.com/vercel/vercel/commit/1b6adc44482303dd8b7c25faca36ce37733b847a)]:
  - @vercel/go@3.3.1

## 50.4.2

### Patch Changes

- Updated dependencies [[`f46cab88668c148f2ff9728dd8cafc4f4ea6dda6`](https://github.com/vercel/vercel/commit/f46cab88668c148f2ff9728dd8cafc4f4ea6dda6)]:
  - @vercel/build-utils@13.2.10
  - @vercel/backends@0.0.22
  - @vercel/elysia@0.1.21
  - @vercel/express@0.1.28
  - @vercel/fastify@0.1.24
  - @vercel/go@3.3.0
  - @vercel/h3@0.1.30
  - @vercel/hono@0.2.24
  - @vercel/hydrogen@1.3.5
  - @vercel/koa@0.1.4
  - @vercel/nestjs@0.2.25
  - @vercel/next@4.15.15
  - @vercel/node@5.5.22
  - @vercel/python@6.1.6
  - @vercel/redwood@2.4.9
  - @vercel/remix-builder@5.5.9
  - @vercel/ruby@2.2.4
  - @vercel/rust@1.0.4
  - @vercel/static-build@2.8.21

## 50.4.1

### Patch Changes

- Updated dependencies [[`74a6b49c53a5cee731c89437b06fc875731c0a87`](https://github.com/vercel/vercel/commit/74a6b49c53a5cee731c89437b06fc875731c0a87)]:
  - @vercel/build-utils@13.2.9
  - @vercel/next@4.15.15
  - @vercel/node@5.5.21
  - @vercel/redwood@2.4.9
  - @vercel/remix-builder@5.5.9
  - @vercel/static-build@2.8.20
  - @vercel/backends@0.0.22
  - @vercel/elysia@0.1.20
  - @vercel/express@0.1.27
  - @vercel/fastify@0.1.23
  - @vercel/go@3.3.0
  - @vercel/h3@0.1.29
  - @vercel/hono@0.2.23
  - @vercel/hydrogen@1.3.5
  - @vercel/koa@0.1.3
  - @vercel/nestjs@0.2.24
  - @vercel/python@6.1.6
  - @vercel/ruby@2.2.4
  - @vercel/rust@1.0.4

## 50.4.0

### Minor Changes

- Defer sentry init until needed ([#14610](https://github.com/vercel/vercel/pull/14610))

### Patch Changes

- Updated dependencies [[`2763c6ce1c5e0181eb97817bb79d793c7ad13a19`](https://github.com/vercel/vercel/commit/2763c6ce1c5e0181eb97817bb79d793c7ad13a19)]:
  - @vercel/backends@0.0.22

## 50.3.3

### Patch Changes

- Updating validation for custom deployment ids ([#14594](https://github.com/vercel/vercel/pull/14594))

- [cli] Add validation for CRON_SECRET environment variable during build to detect invalid HTTP header characters ([#14576](https://github.com/vercel/vercel/pull/14576))

- Updated dependencies [[`92fe2dfd81c617fb733fec95a2547024d120a408`](https://github.com/vercel/vercel/commit/92fe2dfd81c617fb733fec95a2547024d120a408)]:
  - @vercel/build-utils@13.2.8
  - @vercel/static-build@2.8.19
  - @vercel/backends@0.0.21
  - @vercel/hydrogen@1.3.5
  - @vercel/redwood@2.4.8
  - @vercel/remix-builder@5.5.8
  - @vercel/next@4.15.14
  - @vercel/node@5.5.20
  - @vercel/elysia@0.1.19
  - @vercel/express@0.1.26
  - @vercel/fastify@0.1.22
  - @vercel/go@3.3.0
  - @vercel/h3@0.1.28
  - @vercel/hono@0.2.22
  - @vercel/koa@0.1.2
  - @vercel/nestjs@0.2.23
  - @vercel/python@6.1.6
  - @vercel/ruby@2.2.4
  - @vercel/rust@1.0.4

## 50.3.2

### Patch Changes

- Fix issue with experimental backends builder that didn't respect api functions output ([#14606](https://github.com/vercel/vercel/pull/14606))

- Updated dependencies [[`b7fe57260459697e7bb16fabde80f4caf147aec4`](https://github.com/vercel/vercel/commit/b7fe57260459697e7bb16fabde80f4caf147aec4), [`460443ef814240f03bb385f95f22431bf496b5fa`](https://github.com/vercel/vercel/commit/460443ef814240f03bb385f95f22431bf496b5fa)]:
  - @vercel/build-utils@13.2.7
  - @vercel/node@5.5.19
  - @vercel/static-build@2.8.18
  - @vercel/next@4.15.13
  - @vercel/remix-builder@5.5.7
  - @vercel/redwood@2.4.7
  - @vercel/hydrogen@1.3.4
  - @vercel/backends@0.0.20
  - @vercel/koa@0.1.1
  - @vercel/elysia@0.1.18
  - @vercel/express@0.1.25
  - @vercel/fastify@0.1.21
  - @vercel/go@3.3.0
  - @vercel/h3@0.1.27
  - @vercel/hono@0.2.21
  - @vercel/nestjs@0.2.22
  - @vercel/python@6.1.6
  - @vercel/ruby@2.2.4
  - @vercel/rust@1.0.4

## 50.3.1

### Patch Changes

- Exit early in `vc bisect` if good and bad URLs are the same ([#14590](https://github.com/vercel/vercel/pull/14590))

- Update missing command error message ([#14603](https://github.com/vercel/vercel/pull/14603))

- Ensure internal build step runs if a build script is missing ([#14564](https://github.com/vercel/vercel/pull/14564))

- Updated dependencies [[`984164ff5f148fb6fd397902d16db780e9b98e6c`](https://github.com/vercel/vercel/commit/984164ff5f148fb6fd397902d16db780e9b98e6c), [`6d3c5b66324221f33290022897674af54461333e`](https://github.com/vercel/vercel/commit/6d3c5b66324221f33290022897674af54461333e), [`540fb3594de35206b0a50d894d28a7d4d788b44b`](https://github.com/vercel/vercel/commit/540fb3594de35206b0a50d894d28a7d4d788b44b), [`239b4181e311b43cdd705376c27e83466295be2f`](https://github.com/vercel/vercel/commit/239b4181e311b43cdd705376c27e83466295be2f), [`6d3c5b66324221f33290022897674af54461333e`](https://github.com/vercel/vercel/commit/6d3c5b66324221f33290022897674af54461333e)]:
  - @vercel/build-utils@13.2.6
  - @vercel/backends@0.0.19
  - @vercel/express@0.1.24
  - @vercel/hono@0.2.20
  - @vercel/next@4.15.12
  - @vercel/node@5.5.18
  - @vercel/elysia@0.1.17
  - @vercel/fastify@0.1.20
  - @vercel/go@3.3.0
  - @vercel/h3@0.1.26
  - @vercel/hydrogen@1.3.3
  - @vercel/nestjs@0.2.21
  - @vercel/python@6.1.6
  - @vercel/redwood@2.4.6
  - @vercel/remix-builder@5.5.6
  - @vercel/ruby@2.2.4
  - @vercel/rust@1.0.4
  - @vercel/static-build@2.8.17

## 50.3.0

### Minor Changes

- Add upgrade command ([#14584](https://github.com/vercel/vercel/pull/14584))

- Support typo detection for commands as well as frameworks ([#14586](https://github.com/vercel/vercel/pull/14586))

### Patch Changes

- Migrate CLI build output from CommonJS to ESM ([#14566](https://github.com/vercel/vercel/pull/14566))

  - Change CLI package to use ESM format (`"type": "module"`)
  - Add ESM shim banner for CommonJS compatibility (`require`, `__filename`, `__dirname`)
  - Rename worker files to `.cjs` extension for explicit CommonJS handling
  - Fix `getPackageJSON` to handle ESM `file://` URLs from stack traces
  - Convert `scripts/start.js` to use dynamic import

## 50.2.0

### Minor Changes

- Add `vercel env run` command to run commands with environment variables from the linked Vercel project without writing them to the filesystem ([#14582](https://github.com/vercel/vercel/pull/14582))

- Merge computed rewrites/redirects to routes in Vercel config ([#14518](https://github.com/vercel/vercel/pull/14518))

### Patch Changes

- Adding in user configured deploymentId to build output type ([#14497](https://github.com/vercel/vercel/pull/14497))

- skip secondary installation for vercel.ts ([#14471](https://github.com/vercel/vercel/pull/14471))

- Updated dependencies [[`2eb1b7678bece13e442f8404d519bd07891eb500`](https://github.com/vercel/vercel/commit/2eb1b7678bece13e442f8404d519bd07891eb500), [`39c95ff6b643a63509571818e67a792df09fd71f`](https://github.com/vercel/vercel/commit/39c95ff6b643a63509571818e67a792df09fd71f), [`d63084dac296ccb2077ed742bc2ade0264da851d`](https://github.com/vercel/vercel/commit/d63084dac296ccb2077ed742bc2ade0264da851d)]:
  - @vercel/next@4.15.11
  - @vercel/build-utils@13.2.5
  - @vercel/redwood@2.4.6
  - @vercel/rust@1.0.4
  - @vercel/static-build@2.8.16
  - @vercel/backends@0.0.18
  - @vercel/elysia@0.1.16
  - @vercel/express@0.1.23
  - @vercel/fastify@0.1.19
  - @vercel/go@3.3.0
  - @vercel/h3@0.1.25
  - @vercel/hono@0.2.19
  - @vercel/hydrogen@1.3.3
  - @vercel/nestjs@0.2.20
  - @vercel/node@5.5.17
  - @vercel/python@6.1.6
  - @vercel/remix-builder@5.5.6
  - @vercel/ruby@2.2.4

## 50.1.6

### Patch Changes

- Don't allow prefix of `dpl_` for prebuilt IDs ([#14496](https://github.com/vercel/vercel/pull/14496))

- Updated dependencies []:
  - @vercel/backends@0.0.18
  - @vercel/express@0.1.22

## 50.1.5

### Patch Changes

- Disable Sentry session tracking ([#14539](https://github.com/vercel/vercel/pull/14539))

## 50.1.4

### Patch Changes

- Use more accurate config file name in errors ([#14482](https://github.com/vercel/vercel/pull/14482))

- Fix issue when VERCEL_BACKENDS_BUILDS was enabled where non-backend projects wrote v2 outputs ([#14469](https://github.com/vercel/vercel/pull/14469))

- Updated dependencies [[`ccfb9debe22cc8a75685df7d6e99ba180b2438f3`](https://github.com/vercel/vercel/commit/ccfb9debe22cc8a75685df7d6e99ba180b2438f3), [`d4490e7ffbf47a6efb87fe3b66b6368fb0ac9d3b`](https://github.com/vercel/vercel/commit/d4490e7ffbf47a6efb87fe3b66b6368fb0ac9d3b), [`dcd9ee12bc21e68b4fcf1b89455bc4c3dc34b5cd`](https://github.com/vercel/vercel/commit/dcd9ee12bc21e68b4fcf1b89455bc4c3dc34b5cd)]:
  - @vercel/next@4.15.10
  - @vercel/go@3.3.0
  - @vercel/python@6.1.6
  - @vercel/node@5.5.16

## 50.1.3

### Patch Changes

- Run install command earlier for vercel.ts ([#14504](https://github.com/vercel/vercel/pull/14504))

- [python] only create api builders for `.py` files that export an app or handler ([#14493](https://github.com/vercel/vercel/pull/14493))

- Remove vercel.ts feature flag ([#14501](https://github.com/vercel/vercel/pull/14501))

- Updated dependencies [[`f8e79cd385e3635a5d8227cb357af381b883d053`](https://github.com/vercel/vercel/commit/f8e79cd385e3635a5d8227cb357af381b883d053), [`c55475f865ecf22f27b8b17f6fc98b9e1455ab5d`](https://github.com/vercel/vercel/commit/c55475f865ecf22f27b8b17f6fc98b9e1455ab5d)]:
  - @vercel/ruby@2.2.4
  - @vercel/build-utils@13.2.4
  - @vercel/python@6.1.5
  - @vercel/backends@0.0.17
  - @vercel/elysia@0.1.15
  - @vercel/express@0.1.21
  - @vercel/fastify@0.1.18
  - @vercel/go@3.2.4
  - @vercel/h3@0.1.24
  - @vercel/hono@0.2.18
  - @vercel/hydrogen@1.3.3
  - @vercel/nestjs@0.2.19
  - @vercel/next@4.15.9
  - @vercel/node@5.5.16
  - @vercel/redwood@2.4.6
  - @vercel/remix-builder@5.5.6
  - @vercel/rust@1.0.4
  - @vercel/static-build@2.8.15

## 50.1.2

### Patch Changes

- Remove `content-encoding` response header for CLI extensions proxy ([#14489](https://github.com/vercel/vercel/pull/14489))

## 50.1.1

### Patch Changes

- Revert env pull conditional quoting changes ([#14485](https://github.com/vercel/vercel/pull/14485))

## 50.1.0

### Minor Changes

- Bugfix: handle json values with newlines when pulling environment variables ([#14479](https://github.com/vercel/vercel/pull/14479))

- Add out to deploy command for aliasing production domains ([#14458](https://github.com/vercel/vercel/pull/14458))

### Patch Changes

- Add support for `customErrorPage` configuration in `vercel.json` to customize pages for platform errors. ([#14466](https://github.com/vercel/vercel/pull/14466))

- Add a vercel redirects upload command to bulk upload redirects from CSV or JSON files. ([#14459](https://github.com/vercel/vercel/pull/14459))

- Updated dependencies [[`2fdee16711f0c87c7eb23f722d0b289a0d6ca5fc`](https://github.com/vercel/vercel/commit/2fdee16711f0c87c7eb23f722d0b289a0d6ca5fc), [`e8641664b82dbc5f924ee571f9d7b3842a8a6b2b`](https://github.com/vercel/vercel/commit/e8641664b82dbc5f924ee571f9d7b3842a8a6b2b), [`1f85d5a78d3cf1bae22d801596c6c10d83e1bafe`](https://github.com/vercel/vercel/commit/1f85d5a78d3cf1bae22d801596c6c10d83e1bafe)]:
  - @vercel/python@6.1.4
  - @vercel/next@4.15.9

## 50.0.1

### Patch Changes

- Run install command earlier if using vercel.ts ([#14462](https://github.com/vercel/vercel/pull/14462))

- Better error handling for vercel config parsing ([#14453](https://github.com/vercel/vercel/pull/14453))

## 50.0.0

### Major Changes

- Fix env pull incorrectly escaping JSON environment variables ([#14456](https://github.com/vercel/vercel/pull/14456))

### Minor Changes

- Add json flag to inspect command ([#14435](https://github.com/vercel/vercel/pull/14435))

### Patch Changes

- Updated dependencies [[`3524f74fcf81fffd29f5012d4c860b2fda2ceeb9`](https://github.com/vercel/vercel/commit/3524f74fcf81fffd29f5012d4c860b2fda2ceeb9), [`c00a2756a8b63e775a451c4d8c11dd93a5e6b5c1`](https://github.com/vercel/vercel/commit/c00a2756a8b63e775a451c4d8c11dd93a5e6b5c1), [`e3b66ffaf709ccd1b851593231eb1f5b893bff27`](https://github.com/vercel/vercel/commit/e3b66ffaf709ccd1b851593231eb1f5b893bff27)]:
  - @vercel/python@6.1.3
  - @vercel/express@0.1.20
  - @vercel/fastify@0.1.17
  - @vercel/elysia@0.1.14
  - @vercel/nestjs@0.2.18
  - @vercel/hono@0.2.17
  - @vercel/h3@0.1.23
  - @vercel/build-utils@13.2.3
  - @vercel/next@4.15.8
  - @vercel/redwood@2.4.6
  - @vercel/rust@1.0.4
  - @vercel/static-build@2.8.14

## 49.2.0

### Minor Changes

- Improves `env pull` with conditional quoting of environment variables ([#14402](https://github.com/vercel/vercel/pull/14402))

### Patch Changes

- Improve handling of 429 error codes and Retry-After headers ([#14443](https://github.com/vercel/vercel/pull/14443))

- Add options to vercel redirects commands to specify status code, case sensitivity, and preserving query params when adding redirects. Rename --staged flag to --staging and show diffs when listing redirects for the staging version. ([#14437](https://github.com/vercel/vercel/pull/14437))

- Updated dependencies [[`bc36a99aac6d9400ad158890e54a4e9f7a49d91d`](https://github.com/vercel/vercel/commit/bc36a99aac6d9400ad158890e54a4e9f7a49d91d), [`059be0adac65649f861335c1a86f4e600d69155a`](https://github.com/vercel/vercel/commit/059be0adac65649f861335c1a86f4e600d69155a)]:
  - @vercel/backends@0.0.17
  - @vercel/python@6.1.2
  - @vercel/express@0.1.19

## 49.1.2

### Patch Changes

- Updated dependencies []:
  - @vercel/backends@0.0.16

## 49.1.1

### Patch Changes

- Fix example API url ([#14417](https://github.com/vercel/vercel/pull/14417))

- Fix vc build not respecting .vercelignore ([#14399](https://github.com/vercel/vercel/pull/14399))

## 49.1.0

### Minor Changes

- Add new CLI commands for upcoming bulk redirects feature. ([#14393](https://github.com/vercel/vercel/pull/14393))

## 49.0.0

### Major Changes

- Standardize ls argument errors ([#14360](https://github.com/vercel/vercel/pull/14360))

### Patch Changes

- Use `workspace:*` for workspace dependencies ([#14396](https://github.com/vercel/vercel/pull/14396))

- add config path compilation util ([#14312](https://github.com/vercel/vercel/pull/14312))

- Improve messaging for vc pull ([#14351](https://github.com/vercel/vercel/pull/14351))

- Don't prompt to env pull when linking to a newly created project ([#14392](https://github.com/vercel/vercel/pull/14392))

- support for alternative vercel config files in build, dev, and deploy commands ([#14314](https://github.com/vercel/vercel/pull/14314))

- Updated dependencies [[`6bdbf9e170507a973a53bd881c8c7ecbaa3a930c`](https://github.com/vercel/vercel/commit/6bdbf9e170507a973a53bd881c8c7ecbaa3a930c)]:
  - @vercel/backends@0.0.15
  - @vercel/build-utils@13.2.3
  - @vercel/elysia@0.1.13
  - @vercel/express@0.1.18
  - @vercel/fastify@0.1.16
  - @vercel/go@3.2.4
  - @vercel/h3@0.1.22
  - @vercel/hono@0.2.16
  - @vercel/hydrogen@1.3.3
  - @vercel/nestjs@0.2.17
  - @vercel/next@4.15.8
  - @vercel/node@5.5.15
  - @vercel/python@6.1.1
  - @vercel/redwood@2.4.6
  - @vercel/remix-builder@5.5.6
  - @vercel/ruby@2.2.3
  - @vercel/rust@1.0.4
  - @vercel/static-build@2.8.14

## 48.12.1

### Patch Changes

- Updated dependencies [[`f9b8fb23d1d2f873c5c3a0534b12d1e463689bb6`](https://github.com/vercel/vercel/commit/f9b8fb23d1d2f873c5c3a0534b12d1e463689bb6)]:
  - @vercel/build-utils@13.2.2
  - @vercel/backends@0.0.14
  - @vercel/express@0.1.17
  - @vercel/redwood@2.4.5
  - @vercel/remix-builder@5.5.5
  - @vercel/hono@0.2.15
  - @vercel/next@4.15.7
  - @vercel/node@5.5.14
  - @vercel/elysia@0.1.12
  - @vercel/fastify@0.1.15
  - @vercel/h3@0.1.21
  - @vercel/nestjs@0.2.16
  - @vercel/static-build@2.8.13

## 48.12.0

### Minor Changes

- Install nestjs builder in cli ([#14377](https://github.com/vercel/vercel/pull/14377))

## 48.11.1

### Patch Changes

- Prompts if environment vairables should be sensitive. Masks value when inputting new environment variable. ([#14326](https://github.com/vercel/vercel/pull/14326))

- Updated dependencies [[`d5586f84dc67740626011cebd18625e993d9e2b2`](https://github.com/vercel/vercel/commit/d5586f84dc67740626011cebd18625e993d9e2b2), [`99ead3d90328874b0f42d338e1e397b9f9d2c2bf`](https://github.com/vercel/vercel/commit/99ead3d90328874b0f42d338e1e397b9f9d2c2bf), [`2ac2f0ea5597a9cd242707fba3ed28a521a75da3`](https://github.com/vercel/vercel/commit/2ac2f0ea5597a9cd242707fba3ed28a521a75da3)]:
  - @vercel/python@6.1.0
  - @vercel/next@4.15.6
  - @vercel/static-build@2.8.12
  - @vercel/build-utils@13.2.1
  - @vercel/backends@0.0.13
  - @vercel/redwood@2.4.4
  - @vercel/remix-builder@5.5.4
  - @vercel/node@5.5.13
  - @vercel/elysia@0.1.11
  - @vercel/express@0.1.16
  - @vercel/fastify@0.1.14
  - @vercel/h3@0.1.20
  - @vercel/hono@0.2.14

## 48.11.0

### Minor Changes

- Prompt to pull environment variables after successful project linking ([#13697](https://github.com/vercel/vercel/pull/13697))

### Patch Changes

- Enable `@vercel/rust` cli fs detection ([#14330](https://github.com/vercel/vercel/pull/14330))

## 48.10.14

### Patch Changes

- Updated dependencies [[`e2b3a0b0a939f09d8fdefc8d493733defac4997a`](https://github.com/vercel/vercel/commit/e2b3a0b0a939f09d8fdefc8d493733defac4997a)]:
  - @vercel/backends@0.0.12
  - @vercel/express@0.1.15
  - @vercel/redwood@2.4.3
  - @vercel/remix-builder@5.5.3
  - @vercel/hono@0.2.13
  - @vercel/next@4.15.5
  - @vercel/node@5.5.12
  - @vercel/elysia@0.1.10
  - @vercel/fastify@0.1.13
  - @vercel/h3@0.1.19

## 48.10.13

### Patch Changes

- Updated dependencies [[`611b2432b600381d5bebb4245765d411e62895b3`](https://github.com/vercel/vercel/commit/611b2432b600381d5bebb4245765d411e62895b3)]:
  - @vercel/next@4.15.4

## 48.10.12

### Patch Changes

- Fix project naming with vc link --repo ([#14335](https://github.com/vercel/vercel/pull/14335))

- Updated dependencies [[`2beb1222fbdde06e8a153521871c0a3b33228045`](https://github.com/vercel/vercel/commit/2beb1222fbdde06e8a153521871c0a3b33228045)]:
  - @vercel/build-utils@13.2.0
  - @vercel/node@5.5.11
  - @vercel/backends@0.0.11
  - @vercel/elysia@0.1.9
  - @vercel/express@0.1.14
  - @vercel/fastify@0.1.12
  - @vercel/h3@0.1.18
  - @vercel/hono@0.2.12
  - @vercel/static-build@2.8.11

## 48.10.11

### Patch Changes

- Updated dependencies [[`fb70f3eef445879bcb28962a86c5691bff618f73`](https://github.com/vercel/vercel/commit/fb70f3eef445879bcb28962a86c5691bff618f73)]:
  - @vercel/build-utils@13.1.2
  - @vercel/backends@0.0.11
  - @vercel/elysia@0.1.8
  - @vercel/express@0.1.13
  - @vercel/fastify@0.1.11
  - @vercel/h3@0.1.17
  - @vercel/hono@0.2.11
  - @vercel/node@5.5.10
  - @vercel/static-build@2.8.10

## 48.10.10

### Patch Changes

- Updated dependencies [[`e9566780378abc94828a6e00320add54c95bdc0c`](https://github.com/vercel/vercel/commit/e9566780378abc94828a6e00320add54c95bdc0c)]:
  - @vercel/python@6.0.8

## 48.10.9

### Patch Changes

- Updated dependencies [[`ac51c0e5a0258cf8c5547984ab488cd61ab4c944`](https://github.com/vercel/vercel/commit/ac51c0e5a0258cf8c5547984ab488cd61ab4c944), [`a9340f6f5022eed96d1e42344b5bb67f1239ca41`](https://github.com/vercel/vercel/commit/a9340f6f5022eed96d1e42344b5bb67f1239ca41)]:
  - @vercel/python@6.0.7
  - @vercel/build-utils@13.1.1
  - @vercel/backends@0.0.11
  - @vercel/elysia@0.1.7
  - @vercel/express@0.1.12
  - @vercel/fastify@0.1.10
  - @vercel/h3@0.1.16
  - @vercel/hono@0.2.10
  - @vercel/node@5.5.9
  - @vercel/static-build@2.8.9

## 48.10.8

### Patch Changes

- Updated dependencies [[`10de9d8d6ebdef57f4b0ca7dabc277651b317d7c`](https://github.com/vercel/vercel/commit/10de9d8d6ebdef57f4b0ca7dabc277651b317d7c)]:
  - @vercel/backends@0.0.10
  - @vercel/express@0.1.11

## 48.10.7

### Patch Changes

- Support python builder for manual routes ([#14319](https://github.com/vercel/vercel/pull/14319))

- prefer the first production alias for `vercel curl` when no deployment is provided ([#14307](https://github.com/vercel/vercel/pull/14307))

## 48.10.6

### Patch Changes

- Bugfix: stop streaming logs after successful deploy ([#14321](https://github.com/vercel/vercel/pull/14321))

## 48.10.5

### Patch Changes

- Shows more descriptive log message while building ([#14301](https://github.com/vercel/vercel/pull/14301))

- Bump @vercel/fun to support executable runtimes ([#14305](https://github.com/vercel/vercel/pull/14305))

- Updated dependencies [[`0a1db0d2f42aa5c6f80541d6cadf3904d6131a80`](https://github.com/vercel/vercel/commit/0a1db0d2f42aa5c6f80541d6cadf3904d6131a80), [`e20394a5a76207267966393edf0e66e4e9a1d213`](https://github.com/vercel/vercel/commit/e20394a5a76207267966393edf0e66e4e9a1d213)]:
  - @vercel/build-utils@13.1.0
  - @vercel/python@6.0.6
  - @vercel/backends@0.0.9
  - @vercel/elysia@0.1.6
  - @vercel/express@0.1.10
  - @vercel/fastify@0.1.9
  - @vercel/h3@0.1.15
  - @vercel/hono@0.2.9
  - @vercel/node@5.5.8
  - @vercel/static-build@2.8.8

## 48.10.4

### Patch Changes

- adds support for missing protocol when using the `--deployment` flag of `vercel curl` ([#14297](https://github.com/vercel/vercel/pull/14297))

- Update deployment status emoji to show loading indicator (⏳) initially, then change to success (✅) when deployment is ready. This provides better visual feedback during the deployment process. ([#14278](https://github.com/vercel/vercel/pull/14278))

- Updated dependencies [[`2329dff0836e8699922eed7e70326511f93dd9f8`](https://github.com/vercel/vercel/commit/2329dff0836e8699922eed7e70326511f93dd9f8)]:
  - @vercel/build-utils@13.0.2
  - @vercel/node@5.5.7
  - @vercel/backends@0.0.9
  - @vercel/elysia@0.1.5
  - @vercel/express@0.1.9
  - @vercel/fastify@0.1.8
  - @vercel/h3@0.1.14
  - @vercel/hono@0.2.8
  - @vercel/static-build@2.8.7

## 48.10.3

### Patch Changes

- Updated http-proxy dependency to http-proxy-node16 ([#14251](https://github.com/vercel/vercel/pull/14251))

- Updated dependencies [[`cf1183cb80e407238af2dd2a8d5e605f621c5d91`](https://github.com/vercel/vercel/commit/cf1183cb80e407238af2dd2a8d5e605f621c5d91)]:
  - @vercel/backends@0.0.8
  - @vercel/express@0.1.8

## 48.10.2

### Patch Changes

- Fix issue where manual routes was checking wrong path for routes.json ([#14266](https://github.com/vercel/vercel/pull/14266))

## 48.10.1

### Patch Changes

- Updated dependencies [[`6c9fdcc6632b6572e662fb15f5ede7ccdad9c23d`](https://github.com/vercel/vercel/commit/6c9fdcc6632b6572e662fb15f5ede7ccdad9c23d)]:
  - @vercel/python@6.0.5

## 48.10.0

### Minor Changes

- Adding in command vc open, to open project in browser ([#14237](https://github.com/vercel/vercel/pull/14237))

## 48.9.2

### Patch Changes

- Updated dependencies [[`69f56e68bf56677a2c97dcd2cc83388a9cde0f08`](https://github.com/vercel/vercel/commit/69f56e68bf56677a2c97dcd2cc83388a9cde0f08), [`e77b39019d09be29896298cb992423f4f23f61e1`](https://github.com/vercel/vercel/commit/e77b39019d09be29896298cb992423f4f23f61e1), [`6221d3c49375450891d4bb1bba9e9702132f671b`](https://github.com/vercel/vercel/commit/6221d3c49375450891d4bb1bba9e9702132f671b), [`9727b014cfe8f1d79af8d489c532e1ec0a9c9d51`](https://github.com/vercel/vercel/commit/9727b014cfe8f1d79af8d489c532e1ec0a9c9d51), [`4e8d707ea94feb5fed1775fa2db7e276447e70cb`](https://github.com/vercel/vercel/commit/4e8d707ea94feb5fed1775fa2db7e276447e70cb), [`51e6515580668731b47d4ae7c75b2f5df4caf8d3`](https://github.com/vercel/vercel/commit/51e6515580668731b47d4ae7c75b2f5df4caf8d3), [`4c310f1e747d4e3281b279a42ea5601aa6efe6c2`](https://github.com/vercel/vercel/commit/4c310f1e747d4e3281b279a42ea5601aa6efe6c2)]:
  - @vercel/next@4.15.3
  - @vercel/ruby@2.2.2
  - @vercel/static-build@2.8.6
  - @vercel/build-utils@13.0.1
  - @vercel/backends@0.0.7
  - @vercel/hydrogen@1.3.2
  - @vercel/redwood@2.4.2
  - @vercel/remix-builder@5.5.2
  - @vercel/node@5.5.6
  - @vercel/python@6.0.4
  - @vercel/elysia@0.1.4
  - @vercel/express@0.1.7
  - @vercel/fastify@0.1.7
  - @vercel/h3@0.1.13
  - @vercel/hono@0.2.7

## 48.9.1

### Patch Changes

- Include account info in curl requests ([#14221](https://github.com/vercel/vercel/pull/14221))

- feat: [vercel curl & vercel httpstat] validation for full url ([#14209](https://github.com/vercel/vercel/pull/14209))

- Updated dependencies [[`3dbaa57ed7061d40c82a70d48e57f0d3ca38f32d`](https://github.com/vercel/vercel/commit/3dbaa57ed7061d40c82a70d48e57f0d3ca38f32d), [`62651e302de8c2913b658b5cfd5c9e1dd192a03c`](https://github.com/vercel/vercel/commit/62651e302de8c2913b658b5cfd5c9e1dd192a03c), [`d485db0fe0ceaeddea8993f6d6d81348df0762ea`](https://github.com/vercel/vercel/commit/d485db0fe0ceaeddea8993f6d6d81348df0762ea), [`fd83a14365e529930c77fd03358a1d4e42c125f0`](https://github.com/vercel/vercel/commit/fd83a14365e529930c77fd03358a1d4e42c125f0), [`b2f517bcf1b9af299d9b381cf329a24e86dc2686`](https://github.com/vercel/vercel/commit/b2f517bcf1b9af299d9b381cf329a24e86dc2686)]:
  - @vercel/python@6.0.3
  - @vercel/backends@0.0.6

## 48.9.0

### Minor Changes

- Add `vercel httpstat` command for HTTP timing visualization. This new command provides beautiful timing statistics for Vercel deployments, wrapping the httpstat tool with automatic deployment URL resolution and protection bypass handling. ([#14195](https://github.com/vercel/vercel/pull/14195))

### Patch Changes

- Add elysia dep to the CLI ([#14218](https://github.com/vercel/vercel/pull/14218))

- Updated dependencies [[`0391e5b3e4087af0337cb782f27b4c59c8c15735`](https://github.com/vercel/vercel/commit/0391e5b3e4087af0337cb782f27b4c59c8c15735), [`bbf0c2c05454530a994781dc5a2ebc9e94c068df`](https://github.com/vercel/vercel/commit/bbf0c2c05454530a994781dc5a2ebc9e94c068df), [`6430affe714b17b7314223fb835d452de214a695`](https://github.com/vercel/vercel/commit/6430affe714b17b7314223fb835d452de214a695), [`314a62920d965765c71b198ca672ff44242fd1fd`](https://github.com/vercel/vercel/commit/314a62920d965765c71b198ca672ff44242fd1fd)]:
  - @vercel/python@6.0.2
  - @vercel/next@4.15.2
  - @vercel/build-utils@13.0.0
  - @vercel/static-build@2.8.5
  - @vercel/backends@0.0.5
  - @vercel/hydrogen@1.3.1
  - @vercel/redwood@2.4.1
  - @vercel/remix-builder@5.5.1
  - @vercel/node@5.5.5
  - @vercel/elysia@0.1.3
  - @vercel/express@0.1.6
  - @vercel/fastify@0.1.6
  - @vercel/h3@0.1.12
  - @vercel/hono@0.2.6

## 48.8.2

### Patch Changes

- Add fastify as a direct dependency ([#14202](https://github.com/vercel/vercel/pull/14202))

## 48.8.1

### Patch Changes

- [python] allow arbitrary entrypoints in pyproject.toml ([#14181](https://github.com/vercel/vercel/pull/14181))

- Add helper for detecting backend builders ([#14182](https://github.com/vercel/vercel/pull/14182))

- Remove env var guard for experimental manual routes ([#14182](https://github.com/vercel/vercel/pull/14182))

- Updated dependencies [[`1e8a3a874ec2c837dff062728866ed7ac498e57e`](https://github.com/vercel/vercel/commit/1e8a3a874ec2c837dff062728866ed7ac498e57e), [`21214ebaf1077f1a9d1d7d4046bffe79db0196d2`](https://github.com/vercel/vercel/commit/21214ebaf1077f1a9d1d7d4046bffe79db0196d2), [`de6c3f8d9d2b43c6b83cd97dd54ca1427a71fbab`](https://github.com/vercel/vercel/commit/de6c3f8d9d2b43c6b83cd97dd54ca1427a71fbab), [`ed0d8875a077731cba5515830afc14c616b0eedd`](https://github.com/vercel/vercel/commit/ed0d8875a077731cba5515830afc14c616b0eedd), [`06a8810b86134b7f3f800f0be82835198ea84a75`](https://github.com/vercel/vercel/commit/06a8810b86134b7f3f800f0be82835198ea84a75)]:
  - @vercel/python@6.0.1
  - @vercel/build-utils@12.2.4
  - @vercel/next@4.15.1
  - @vercel/backends@0.0.4
  - @vercel/express@0.1.5
  - @vercel/h3@0.1.11
  - @vercel/hono@0.2.5
  - @vercel/node@5.5.4
  - @vercel/static-build@2.8.4

## 48.8.0

### Minor Changes

- Add TanStack Start framework preset ([#14188](https://github.com/vercel/vercel/pull/14188))

- [cli] adds `vc curl` beta command ([#14170](https://github.com/vercel/vercel/pull/14170))

### Patch Changes

- Updated dependencies [[`00c960f0c187650152580f14ab17770cec46dfc2`](https://github.com/vercel/vercel/commit/00c960f0c187650152580f14ab17770cec46dfc2)]:
  - @vercel/next@4.15.0

## 48.7.1

### Patch Changes

- Re-enable experimental backends support ([#14163](https://github.com/vercel/vercel/pull/14163))

- Updated dependencies [[`055f9cd9f560085cabe243e2d213b62dbdb5160c`](https://github.com/vercel/vercel/commit/055f9cd9f560085cabe243e2d213b62dbdb5160c), [`55a1f7691ab944e133a43fc859fb8f373c5982c0`](https://github.com/vercel/vercel/commit/55a1f7691ab944e133a43fc859fb8f373c5982c0)]:
  - @vercel/python@6.0.0
  - @vercel/build-utils@12.2.3
  - @vercel/node@5.5.3
  - @vercel/backends@0.0.4
  - @vercel/express@0.1.4
  - @vercel/h3@0.1.10
  - @vercel/hono@0.2.4
  - @vercel/static-build@2.8.3

## 48.7.0

### Minor Changes

- [cli] add new commands `vercel cache invalidate --srcimg` ([#14169](https://github.com/vercel/vercel/pull/14169))

## 48.6.7

### Patch Changes

- Updated dependencies [[`f843e147b71ce44af214647c78eab4a6109db98b`](https://github.com/vercel/vercel/commit/f843e147b71ce44af214647c78eab4a6109db98b), [`2de7ca658769b3d4d3c38c5194bb75a63bd895a4`](https://github.com/vercel/vercel/commit/2de7ca658769b3d4d3c38c5194bb75a63bd895a4)]:
  - @vercel/build-utils@12.2.2
  - @vercel/backends@0.0.4
  - @vercel/express@0.1.3
  - @vercel/h3@0.1.9
  - @vercel/hono@0.2.3
  - @vercel/node@5.5.2
  - @vercel/static-build@2.8.2

## 48.6.6

### Patch Changes

- Fix regression on node 20.17 and earlier ([#14158](https://github.com/vercel/vercel/pull/14158))

## 48.6.5

### Patch Changes

- Enable experimental backends mode ([#14155](https://github.com/vercel/vercel/pull/14155))

## 48.6.4

### Patch Changes

- Updated dependencies [[`0e63b0b007dd5705434ff594e7576c86dda939bc`](https://github.com/vercel/vercel/commit/0e63b0b007dd5705434ff594e7576c86dda939bc)]:
  - @vercel/build-utils@12.2.1
  - @vercel/backends@0.0.3
  - @vercel/express@0.1.2
  - @vercel/h3@0.1.8
  - @vercel/hono@0.2.2
  - @vercel/node@5.5.1
  - @vercel/static-build@2.8.1

## 48.6.3

### Patch Changes

- Fix vc build regression ([#14149](https://github.com/vercel/vercel/pull/14149))

## 48.6.2

### Patch Changes

- Add experimental support for routes.json ([#14138](https://github.com/vercel/vercel/pull/14138))

- Updated dependencies [[`2f586d89e744ee905626080de5f49b140739dde7`](https://github.com/vercel/vercel/commit/2f586d89e744ee905626080de5f49b140739dde7), [`2f586d89e744ee905626080de5f49b140739dde7`](https://github.com/vercel/vercel/commit/2f586d89e744ee905626080de5f49b140739dde7)]:
  - @vercel/backends@0.0.3

## 48.6.1

### Patch Changes

- Replace experimental builders for Express and Hono with a @vercel/backends package ([#14065](https://github.com/vercel/vercel/pull/14065))

- Updated dependencies [[`c40a0e7c53755cf5bed642256498da3d3102d8ac`](https://github.com/vercel/vercel/commit/c40a0e7c53755cf5bed642256498da3d3102d8ac), [`c6cf33d7db28f858d7e34d08ec871a28423ded2a`](https://github.com/vercel/vercel/commit/c6cf33d7db28f858d7e34d08ec871a28423ded2a), [`c6cf33d7db28f858d7e34d08ec871a28423ded2a`](https://github.com/vercel/vercel/commit/c6cf33d7db28f858d7e34d08ec871a28423ded2a)]:
  - @vercel/next@4.14.1
  - @vercel/express@0.1.1
  - @vercel/backends@0.0.2
  - @vercel/hono@0.2.1

## 48.6.0

### Minor Changes

- Add support for Bun through a vercel.json property ([#14130](https://github.com/vercel/vercel/pull/14130))

### Patch Changes

- Updated dependencies [[`970781cb50ebdb0379056abe1700bba4a53fcf7c`](https://github.com/vercel/vercel/commit/970781cb50ebdb0379056abe1700bba4a53fcf7c)]:
  - @vercel/static-build@2.8.0
  - @vercel/build-utils@12.2.0
  - @vercel/hydrogen@1.3.0
  - @vercel/express@0.1.0
  - @vercel/redwood@2.4.0
  - @vercel/remix-builder@5.5.0
  - @vercel/hono@0.2.0
  - @vercel/next@4.14.0
  - @vercel/node@5.5.0
  - @vercel/h3@0.1.7

## 48.5.0

### Minor Changes

- Add zero-config support for Fastify ([#14120](https://github.com/vercel/vercel/pull/14120))

### Patch Changes

- Fix bug that was over-showing the local settings override log ([#14118](https://github.com/vercel/vercel/pull/14118))

## 48.4.1

### Patch Changes

- Updated dependencies [[`ff370d874863bb2a00a19de4bdef3a707296b9f2`](https://github.com/vercel/vercel/commit/ff370d874863bb2a00a19de4bdef3a707296b9f2)]:
  - @vercel/node@5.4.1
  - @vercel/express@0.0.26
  - @vercel/h3@0.1.6
  - @vercel/hono@0.1.7

## 48.4.0

### Minor Changes

- Add nestjs example ([#14063](https://github.com/vercel/vercel/pull/14063))

### Patch Changes

- Collect contact information when purchasing domains ([#14106](https://github.com/vercel/vercel/pull/14106))

- Updated dependencies [[`71b1f42168ea4a9fdd9b312d76b9ec79e3155e91`](https://github.com/vercel/vercel/commit/71b1f42168ea4a9fdd9b312d76b9ec79e3155e91)]:
  - @vercel/next@4.13.4

## 48.3.0

### Minor Changes

- Add vc dev support for NestJS ([#14103](https://github.com/vercel/vercel/pull/14103))

### Patch Changes

- Fix vc init express ([#14103](https://github.com/vercel/vercel/pull/14103))

- Updated dependencies [[`bcf9c18da437d9566eeff1fdaedb11abb00c080c`](https://github.com/vercel/vercel/commit/bcf9c18da437d9566eeff1fdaedb11abb00c080c), [`bcf9c18da437d9566eeff1fdaedb11abb00c080c`](https://github.com/vercel/vercel/commit/bcf9c18da437d9566eeff1fdaedb11abb00c080c), [`bcf9c18da437d9566eeff1fdaedb11abb00c080c`](https://github.com/vercel/vercel/commit/bcf9c18da437d9566eeff1fdaedb11abb00c080c), [`bcf9c18da437d9566eeff1fdaedb11abb00c080c`](https://github.com/vercel/vercel/commit/bcf9c18da437d9566eeff1fdaedb11abb00c080c)]:
  - @vercel/python@5.0.10
  - @vercel/build-utils@12.1.3
  - @vercel/node@5.4.0
  - @vercel/express@0.0.25
  - @vercel/h3@0.1.5
  - @vercel/hono@0.1.6
  - @vercel/static-build@2.7.26

## 48.2.9

### Patch Changes

- Updated dependencies [[`42c79ea5c3b19d7a117930ddb94b5374350be8ad`](https://github.com/vercel/vercel/commit/42c79ea5c3b19d7a117930ddb94b5374350be8ad)]:
  - @vercel/python@5.0.9

## 48.2.8

### Patch Changes

- Update domains commands to use the new domains APIs ([#14061](https://github.com/vercel/vercel/pull/14061))

## 48.2.7

### Patch Changes

- Updated dependencies [[`164f315092324dafdb5be3b3dd0437e6d11c92c9`](https://github.com/vercel/vercel/commit/164f315092324dafdb5be3b3dd0437e6d11c92c9)]:
  - @vercel/next@4.13.3

## 48.2.6

### Patch Changes

- Updated dependencies [[`0beba3d232717612203a04d7523dcb0dab06be38`](https://github.com/vercel/vercel/commit/0beba3d232717612203a04d7523dcb0dab06be38), [`60b7697ccd433859dc922ab1780b95304f76c5fc`](https://github.com/vercel/vercel/commit/60b7697ccd433859dc922ab1780b95304f76c5fc)]:
  - @vercel/python@5.0.8

## 48.2.5

### Patch Changes

- Updated dependencies [[`df38583152228b40060a5b11ef63c6a33cb12249`](https://github.com/vercel/vercel/commit/df38583152228b40060a5b11ef63c6a33cb12249)]:
  - @vercel/build-utils@12.1.2
  - @vercel/h3@0.1.4
  - @vercel/node@5.3.26
  - @vercel/express@0.0.24
  - @vercel/hono@0.1.5
  - @vercel/static-build@2.7.25

## 48.2.4

### Patch Changes

- Updated dependencies [[`0fd2477a7510c7856c6d7e6622c72b712c285fe7`](https://github.com/vercel/vercel/commit/0fd2477a7510c7856c6d7e6622c72b712c285fe7)]:
  - @vercel/build-utils@12.1.1
  - @vercel/express@0.0.23
  - @vercel/h3@0.1.3
  - @vercel/hono@0.1.4
  - @vercel/node@5.3.25
  - @vercel/static-build@2.7.24

## 48.2.3

### Patch Changes

- Introduce --standalone flag, allowing build artifacts to be fully contained within the .vercel folder. ([#14049](https://github.com/vercel/vercel/pull/14049))

## 48.2.2

### Patch Changes

- Updated dependencies [[`9f72ec949fb0bb62f6780a6641cc1828a618e2d7`](https://github.com/vercel/vercel/commit/9f72ec949fb0bb62f6780a6641cc1828a618e2d7), [`be090db4f0504cea4258eec835e00efe3cd31d91`](https://github.com/vercel/vercel/commit/be090db4f0504cea4258eec835e00efe3cd31d91)]:
  - @vercel/next@4.13.2
  - @vercel/remix-builder@5.4.13

## 48.2.1

### Patch Changes

- Updated dependencies [[`629b79e4a92d24c773ec6b3928e3f3274fb4dc8b`](https://github.com/vercel/vercel/commit/629b79e4a92d24c773ec6b3928e3f3274fb4dc8b), [`dfb057d11dadbf394258ece1aae823d327165a40`](https://github.com/vercel/vercel/commit/dfb057d11dadbf394258ece1aae823d327165a40)]:
  - @vercel/next@4.13.1
  - @vercel/hono@0.1.3

## 48.2.0

### Minor Changes

- Add --status flag to list command for deployment filtering ([#13993](https://github.com/vercel/vercel/pull/13993))

  The `vercel list` command now supports filtering deployments by their status using the `--status` or `-s` flag. This feature allows users to filter deployments by one or more status values.

  Features:

  - Filter by single status: `vercel list --status READY`
  - Filter by multiple statuses: `vercel list --status READY,BUILDING`
  - Support for all deployment statuses: BUILDING, ERROR, INITIALIZING, QUEUED, READY, CANCELED
  - Input validation with clear error messages
  - Compatible with existing filters (environment, meta, etc.)
  - Comprehensive test coverage and telemetry tracking

### Patch Changes

- Updated dependencies [[`2eebd3a0029d20070811c9fc8dd37f6edb947f26`](https://github.com/vercel/vercel/commit/2eebd3a0029d20070811c9fc8dd37f6edb947f26), [`4f0ff3381b6ff2dec417413993ea749577441586`](https://github.com/vercel/vercel/commit/4f0ff3381b6ff2dec417413993ea749577441586)]:
  - @vercel/python@5.0.7

## 48.1.7

### Patch Changes

- [python] Use static builder for /public for FastAPI ([#14027](https://github.com/vercel/vercel/pull/14027))

- Updated dependencies [[`da6ca6d80915221b7f60cd711e4fada41a828e4c`](https://github.com/vercel/vercel/commit/da6ca6d80915221b7f60cd711e4fada41a828e4c), [`ede42e5bd507996632b0b0630cfd757ddcc8a9f1`](https://github.com/vercel/vercel/commit/ede42e5bd507996632b0b0630cfd757ddcc8a9f1), [`a96e57b68cf1344a147862c957024a9c48330aae`](https://github.com/vercel/vercel/commit/a96e57b68cf1344a147862c957024a9c48330aae), [`da6ca6d80915221b7f60cd711e4fada41a828e4c`](https://github.com/vercel/vercel/commit/da6ca6d80915221b7f60cd711e4fada41a828e4c)]:
  - @vercel/python@5.0.6

## 48.1.6

### Patch Changes

- Updated dependencies [[`9997fe264bb50c0f9dc610a276a0fa4049b8c72e`](https://github.com/vercel/vercel/commit/9997fe264bb50c0f9dc610a276a0fa4049b8c72e)]:
  - @vercel/express@0.0.22

## 48.1.5

### Patch Changes

- Updated dependencies [[`1327110e0e866b44c6012069442ca2b16a6706b2`](https://github.com/vercel/vercel/commit/1327110e0e866b44c6012069442ca2b16a6706b2), [`057a44929ceeafd6848ade9ac5cc47ec0d357496`](https://github.com/vercel/vercel/commit/057a44929ceeafd6848ade9ac5cc47ec0d357496)]:
  - @vercel/next@4.13.0
  - @vercel/express@0.0.21

## 48.1.4

### Patch Changes

- Updated dependencies [[`ec3a2a8a334976d94d3cc79e1b134e11f75cd78f`](https://github.com/vercel/vercel/commit/ec3a2a8a334976d94d3cc79e1b134e11f75cd78f)]:
  - @vercel/express@0.0.20

## 48.1.3

### Patch Changes

- Add experimental o11y support for express when `VERCEL_EXPERIMENTAL_EXPRESS_BUILD=1` ([#13963](https://github.com/vercel/vercel/pull/13963))

- Updated dependencies [[`353eca54fe2a892ca04fa66a1665d89d7a722a7a`](https://github.com/vercel/vercel/commit/353eca54fe2a892ca04fa66a1665d89d7a722a7a)]:
  - @vercel/express@0.0.19

## 48.1.2

### Patch Changes

- Fix relative path for experimental standalone mode ([#13973](https://github.com/vercel/vercel/pull/13973))

## 48.1.1

### Patch Changes

- Add support for VERCEL_EXPERIMENTAL_STANDALONE_BUILD build env ([#13948](https://github.com/vercel/vercel/pull/13948))

- Updated dependencies [[`c10395ad9dfd874f9a0f1d4a77748c67e4084339`](https://github.com/vercel/vercel/commit/c10395ad9dfd874f9a0f1d4a77748c67e4084339), [`5eac17d9c045d3c9582d8a69fc1a6ec30fdaa0b0`](https://github.com/vercel/vercel/commit/5eac17d9c045d3c9582d8a69fc1a6ec30fdaa0b0), [`6142e863d187c54af7f774f72412f33ca93ed967`](https://github.com/vercel/vercel/commit/6142e863d187c54af7f774f72412f33ca93ed967)]:
  - @vercel/h3@0.1.2
  - @vercel/node@5.3.24
  - @vercel/detect-agent@1.0.0
  - @vercel/express@0.0.18
  - @vercel/hono@0.1.2

## 48.1.0

### Minor Changes

- Add `env update` command to update an environment variable. ([#13894](https://github.com/vercel/vercel/pull/13894))

  Previously it was required to remove and re-add the environment variable to update it.

### Patch Changes

- Updated dependencies [[`07d80bc46919ed8d0ad9dc5938848d39224d7db2`](https://github.com/vercel/vercel/commit/07d80bc46919ed8d0ad9dc5938848d39224d7db2), [`7e4b04b4f110142b5fd09ba4567b79ac3aa432c5`](https://github.com/vercel/vercel/commit/7e4b04b4f110142b5fd09ba4567b79ac3aa432c5), [`20849c717da6d26d3487c414bee1560d0dd78909`](https://github.com/vercel/vercel/commit/20849c717da6d26d3487c414bee1560d0dd78909), [`aaddc91799f5b26a626dd1a7c0e070f334d09be5`](https://github.com/vercel/vercel/commit/aaddc91799f5b26a626dd1a7c0e070f334d09be5)]:
  - @vercel/python@5.0.5
  - @vercel/next@4.12.6
  - @vercel/node@5.3.23
  - @vercel/express@0.0.17
  - @vercel/h3@0.1.1
  - @vercel/hono@0.1.1

## 48.0.3

### Patch Changes

- fix(cli): handle triggering re-auth with legacy token + flags ([#13955](https://github.com/vercel/vercel/pull/13955))

  If the CLI was using a legacy token (ie, was signed in on a version previous to 48.0.0) and did not have a SAML authorization for a team resource, commands with flags unknown to vc login failed to initiate the SAML re-authentication flow as we were parsing all arguments. This change ensures that the user is prompted to log in again in such cases.

- Updated dependencies [[`426aca07b47590a0f1b7631e92c8776d5f8d661d`](https://github.com/vercel/vercel/commit/426aca07b47590a0f1b7631e92c8776d5f8d661d)]:
  - @vercel/hono@0.1.0
  - @vercel/h3@0.1.0

## 48.0.2

### Patch Changes

- Updated dependencies [[`d0fd9e7b4ad98a490921945641da5b5d8d6a69b7`](https://github.com/vercel/vercel/commit/d0fd9e7b4ad98a490921945641da5b5d8d6a69b7)]:
  - @vercel/hono@0.0.25

## 48.0.1

### Patch Changes

- Updated dependencies [[`0186beb2f677e2527042ab0d9ba293aedf54d734`](https://github.com/vercel/vercel/commit/0186beb2f677e2527042ab0d9ba293aedf54d734), [`742c2501986f03b79ce954f85d0a35e62ef32b62`](https://github.com/vercel/vercel/commit/742c2501986f03b79ce954f85d0a35e62ef32b62), [`7d66bd96c96cfcfe6d8b996a968701b974e32fa8`](https://github.com/vercel/vercel/commit/7d66bd96c96cfcfe6d8b996a968701b974e32fa8), [`1afa175f4e36c4f16d9db7d278816d9938932f34`](https://github.com/vercel/vercel/commit/1afa175f4e36c4f16d9db7d278816d9938932f34)]:
  - @vercel/next@4.12.5
  - @vercel/express@0.0.16
  - @vercel/hono@0.0.24

## 48.0.0

### Major Changes

- The `vercel login` command has been overhauled, see below for how to use the new flow. ([#13802](https://github.com/vercel/vercel/pull/13802))

  ## Breaking changes

  The following are now obsolete:

  - Passing the `email` argument or `--github`, `--gitlab`, `--bitbucket` flags. Run the command without any options:

  ```diff
  - $ vercel login your@email.com
  - $ vercel login --github
  - $ vercel login --gitlab
  - $ vercel login --bitbucket
  + $ vercel login
  ```

  Choose your preferred authentication method in the browser instead.

  - Passing the `teamId`/`teamSlug` argument. Run the command without any options:

  ```diff
  - $ vercel login team
  + $ vercel login
  ```

  After signing in with any of the non-SAML methods, you will be prompted to authorize individual teams.

  - `--oob`: Visit [vercel.com/device](https://vercel.com/device) on any browser-capable device and enter the code shown in the terminal. This flag is now obsolete.

  > [!TIP]
  > Hit <kbd>Enter</kbd> to open the link automatically, if you are signing in from a browser-capable device.

  > [!IMPORTANT]
  > Read the instructions carefully to match your location, IP, and request time when approving the device, as you will be granting access to your Vercel account.

  ## Resources

  - [`vercel login` Documentation](https://vercel.com/docs/cli/login)
  - `vercel login --help`

  **Good to know:** The new login experience is built on top of the [OAuth 2.0 Device Flow](https://datatracker.ietf.org/doc/html/rfc8628) specification.

### Minor Changes

- [cli] add new commands `vercel cache invalidate --tag` and `vercel cache dangerously-delete --tag` ([#13898](https://github.com/vercel/vercel/pull/13898))

### Patch Changes

- Updated dependencies [[`d7c8d4a1d5ef2298a50726e66f6afe354c389ea6`](https://github.com/vercel/vercel/commit/d7c8d4a1d5ef2298a50726e66f6afe354c389ea6)]:
  - @vercel/python@5.0.4

## 47.1.4

### Patch Changes

- Updated dependencies [[`5d7922f15f0c969b347dabc15c52972f1e482a38`](https://github.com/vercel/vercel/commit/5d7922f15f0c969b347dabc15c52972f1e482a38)]:
  - @vercel/python@5.0.3

## 47.1.3

### Patch Changes

- Updated dependencies [[`4f294cd5a5c73b33b41250f47216966a5158cf16`](https://github.com/vercel/vercel/commit/4f294cd5a5c73b33b41250f47216966a5158cf16)]:
  - @vercel/python@5.0.2

## 47.1.2

### Patch Changes

- Updated dependencies [[`e0c7af044a7039b641317eeee21cdc7fa1dc1b0b`](https://github.com/vercel/vercel/commit/e0c7af044a7039b641317eeee21cdc7fa1dc1b0b)]:
  - @vercel/python@5.0.1

## 47.1.1

### Patch Changes

- Updated dependencies [[`d39fd1e138b96509af6b8ebf9cc634f44d1ed38f`](https://github.com/vercel/vercel/commit/d39fd1e138b96509af6b8ebf9cc634f44d1ed38f)]:
  - @vercel/node@5.3.22
  - @vercel/express@0.0.15
  - @vercel/hono@0.0.23

## 47.1.0

### Minor Changes

- Add guidance flag for deploy and env commands ([#13900](https://github.com/vercel/vercel/pull/13900))

## 47.0.7

### Patch Changes

- Fix build errored deployments to always show full build logs ([#13901](https://github.com/vercel/vercel/pull/13901))

## 47.0.6

### Patch Changes

- chore(cli): telemetry on login state ([#13886](https://github.com/vercel/vercel/pull/13886))

- fix(cli): correct access token expiry check during token refresh ([#13888](https://github.com/vercel/vercel/pull/13888))

- Updated dependencies [[`d06a3611ba68177287df9cb01343be4d88148a16`](https://github.com/vercel/vercel/commit/d06a3611ba68177287df9cb01343be4d88148a16)]:
  - @vercel/static-build@2.7.23

## 47.0.5

### Patch Changes

- Updated dependencies [[`db47f7031bacfe0d07e5a657788e1e74c134bf81`](https://github.com/vercel/vercel/commit/db47f7031bacfe0d07e5a657788e1e74c134bf81)]:
  - @vercel/node@5.3.21
  - @vercel/express@0.0.14
  - @vercel/hono@0.0.22

## 47.0.4

### Patch Changes

- Reverts a regression in `vercel login --future` introduced in [#13855](https://github.com/vercel/vercel/pull/13855) ([#13872](https://github.com/vercel/vercel/pull/13872))

## 47.0.3

### Patch Changes

- Undo change that set min node version to node 20 since Vercel CLI still needs to work on Node 18 for upgrade paths. ([#13865](https://github.com/vercel/vercel/pull/13865))

## 47.0.2

### Patch Changes

- feat(cli): telemetry on login state ([#13855](https://github.com/vercel/vercel/pull/13855))

- Updated dependencies [[`fa9310f879f9e4c72c64bbf542e1e242914f800f`](https://github.com/vercel/vercel/commit/fa9310f879f9e4c72c64bbf542e1e242914f800f), [`c93f5e6c8563cef8e1f6b6caa6afbe2a43a8af61`](https://github.com/vercel/vercel/commit/c93f5e6c8563cef8e1f6b6caa6afbe2a43a8af61), [`c93f5e6c8563cef8e1f6b6caa6afbe2a43a8af61`](https://github.com/vercel/vercel/commit/c93f5e6c8563cef8e1f6b6caa6afbe2a43a8af61)]:
  - @vercel/build-utils@12.1.0
  - @vercel/express@0.0.13
  - @vercel/hono@0.0.21
  - @vercel/node@5.3.20
  - @vercel/static-build@2.7.22

## 47.0.1

### Patch Changes

- Updated dependencies [[`17f3c91aa96ce272d265d809f3b765a12a1f38b3`](https://github.com/vercel/vercel/commit/17f3c91aa96ce272d265d809f3b765a12a1f38b3), [`fea94eea32f9df7c72d9ea95434d84c44f4ef082`](https://github.com/vercel/vercel/commit/fea94eea32f9df7c72d9ea95434d84c44f4ef082)]:
  - @vercel/next@4.12.4
  - @vercel/hono@0.0.20
  - @vercel/node@5.3.19
  - @vercel/express@0.0.12

## 47.0.0

### Major Changes

- Drop Node.js 18, bump minimum to Node.js 20 ([#13856](https://github.com/vercel/vercel/pull/13856))

### Patch Changes

- Updated dependencies [[`d1ca3ed3ac1b9830403dc9dc3520e963ef8bec8e`](https://github.com/vercel/vercel/commit/d1ca3ed3ac1b9830403dc9dc3520e963ef8bec8e)]:
  - @vercel/build-utils@12.0.0
  - @vercel/express@0.0.11
  - @vercel/hono@0.0.19
  - @vercel/node@5.3.18
  - @vercel/static-build@2.7.21

## 46.1.1

### Patch Changes

- Updated dependencies [[`11f71c3813b0e43fdc8923c2da3c0438893c18b5`](https://github.com/vercel/vercel/commit/11f71c3813b0e43fdc8923c2da3c0438893c18b5)]:
  - @vercel/next@4.12.3

## 46.1.0

### Minor Changes

- MCP command clean-up ([#13788](https://github.com/vercel/vercel/pull/13788))

### Patch Changes

- Fix runtime link ([#13833](https://github.com/vercel/vercel/pull/13833))

- Updated dependencies [[`2f9a6e68f845ff06c60c7cdab15bb4f4321ac8ed`](https://github.com/vercel/vercel/commit/2f9a6e68f845ff06c60c7cdab15bb4f4321ac8ed), [`dc0dedda5d8c5657ae03d3a69b855e02abba5797`](https://github.com/vercel/vercel/commit/dc0dedda5d8c5657ae03d3a69b855e02abba5797), [`a6ac37a8f1f12bb94725fafbeb09e3a58fea6603`](https://github.com/vercel/vercel/commit/a6ac37a8f1f12bb94725fafbeb09e3a58fea6603), [`f450c6a5b625a0cdd0e77b688a002e9871c784d5`](https://github.com/vercel/vercel/commit/f450c6a5b625a0cdd0e77b688a002e9871c784d5), [`2f9a6e68f845ff06c60c7cdab15bb4f4321ac8ed`](https://github.com/vercel/vercel/commit/2f9a6e68f845ff06c60c7cdab15bb4f4321ac8ed)]:
  - @vercel/express@0.0.10
  - @vercel/hono@0.0.18
  - @vercel/node@5.3.17
  - @vercel/next@4.12.2

## 46.0.5

### Patch Changes

- Change `vc teams ls` command header to "Team name" ([#13705](https://github.com/vercel/vercel/pull/13705))

- Updated dependencies []:
  - @vercel/express@0.0.9
  - @vercel/hono@0.0.17
  - @vercel/hydrogen@1.2.4
  - @vercel/node@5.3.16
  - @vercel/redwood@2.3.6
  - @vercel/remix-builder@5.4.12
  - @vercel/static-build@2.7.20

## 46.0.4

### Patch Changes

- Updated dependencies [[`9cc5e3a04f4158545e55a9c0c66c13ac51db1ce1`](https://github.com/vercel/vercel/commit/9cc5e3a04f4158545e55a9c0c66c13ac51db1ce1), [`0985931965d9ba8f2a0198f34a4a4838c341769a`](https://github.com/vercel/vercel/commit/0985931965d9ba8f2a0198f34a4a4838c341769a)]:
  - @vercel/express@0.0.8
  - @vercel/hono@0.0.16
  - @vercel/node@5.3.15
  - @vercel/next@4.12.1
  - @vercel/redwood@2.3.5
  - @vercel/remix-builder@5.4.11

## 46.0.3

### Patch Changes

- Add support for the supportsCancellation function flag ([#13807](https://github.com/vercel/vercel/pull/13807))

- Updated dependencies [[`28a41c6fddc7a3bc92fa54279063428b329e3104`](https://github.com/vercel/vercel/commit/28a41c6fddc7a3bc92fa54279063428b329e3104), [`2876dace493b97f4cae7f3839484ee36ed8ac363`](https://github.com/vercel/vercel/commit/2876dace493b97f4cae7f3839484ee36ed8ac363), [`f63fbb7853cc9991716c0fc57fd5f480b2706964`](https://github.com/vercel/vercel/commit/f63fbb7853cc9991716c0fc57fd5f480b2706964), [`ba284f86454412ab209e0a972c14ed218401c6cc`](https://github.com/vercel/vercel/commit/ba284f86454412ab209e0a972c14ed218401c6cc)]:
  - @vercel/build-utils@11.0.2
  - @vercel/express@0.0.7
  - @vercel/hono@0.0.15
  - @vercel/next@4.12.0
  - @vercel/node@5.3.14
  - @vercel/static-build@2.7.19

## 46.0.2

### Patch Changes

- feat(cli): add SSO re-authorization support to --future ([#13771](https://github.com/vercel/vercel/pull/13771))

- Return the correct exit code in the Vercel command ([#13780](https://github.com/vercel/vercel/pull/13780))

- Updated dependencies [[`fcf7791f1dae2967c09c09b78aedf00be5d25303`](https://github.com/vercel/vercel/commit/fcf7791f1dae2967c09c09b78aedf00be5d25303), [`b9e399c69ebeb71d9150e8aa994294b0c2be8c9f`](https://github.com/vercel/vercel/commit/b9e399c69ebeb71d9150e8aa994294b0c2be8c9f)]:
  - @vercel/next@4.11.3

## 46.0.1

### Patch Changes

- Remove deprecation warning ([#13717](https://github.com/vercel/vercel/pull/13717))

## 46.0.0

### Major Changes

- Adding in mcp command to connect to supported clients ([#13751](https://github.com/vercel/vercel/pull/13751))

## 45.0.10

### Patch Changes

- Use @vercel/detect-agent for agent detection ([#13760](https://github.com/vercel/vercel/pull/13760))

- Updated dependencies [[`bebaf76f5df3e640c96d913049588c7ab741719b`](https://github.com/vercel/vercel/commit/bebaf76f5df3e640c96d913049588c7ab741719b)]:
  - @vercel/node@5.3.13
  - @vercel/express@0.0.6
  - @vercel/hono@0.0.14

## 45.0.9

### Patch Changes

- Update framework dependencies ([#13757](https://github.com/vercel/vercel/pull/13757))

## 45.0.8

### Patch Changes

- Updated dependencies [[`7a88b3c2dc0b10d624c1d59d1013efb4a5a4a365`](https://github.com/vercel/vercel/commit/7a88b3c2dc0b10d624c1d59d1013efb4a5a4a365)]:
  - @vercel/hono@0.0.13

## 45.0.7

### Patch Changes

- Updated dependencies [[`0c95aeb94d885b0ca8145282fc77bdaa6585c681`](https://github.com/vercel/vercel/commit/0c95aeb94d885b0ca8145282fc77bdaa6585c681)]:
  - @vercel/express@0.0.5

## 45.0.6

### Patch Changes

- Migrate to agent detect package in steps ([#13746](https://github.com/vercel/vercel/pull/13746))

## 45.0.5

### Patch Changes

- Move agent detection logic to its own package ([#13736](https://github.com/vercel/vercel/pull/13736))

- Update dependencies for CLI ([#13743](https://github.com/vercel/vercel/pull/13743))

## 45.0.4

### Patch Changes

- Updated dependencies [[`8dc72da59da50e666b6dd174d8f2f7d045405bb2`](https://github.com/vercel/vercel/commit/8dc72da59da50e666b6dd174d8f2f7d045405bb2)]:
  - @vercel/express@0.0.4
  - @vercel/hono@0.0.12

## 45.0.3

### Patch Changes

- Updated dependencies [[`23eb3cc7efbb0f86b5d930178c15039b02641c99`](https://github.com/vercel/vercel/commit/23eb3cc7efbb0f86b5d930178c15039b02641c99), [`d06771715244e21f6b705a9d3ac7227206bdff42`](https://github.com/vercel/vercel/commit/d06771715244e21f6b705a9d3ac7227206bdff42)]:
  - @vercel/next@4.11.2
  - @vercel/hono@0.0.11

## 45.0.2

### Patch Changes

- Updated dependencies [[`ba961065f808d3cb756729caea70677ec00b51bc`](https://github.com/vercel/vercel/commit/ba961065f808d3cb756729caea70677ec00b51bc)]:
  - @vercel/next@4.11.1

## 45.0.1

### Patch Changes

- Add `@vercel/express` framework builder ([#13714](https://github.com/vercel/vercel/pull/13714))

- Updated dependencies [[`f5eb9eee45deb0e8f32846ee629c3a6a0ea6759d`](https://github.com/vercel/vercel/commit/f5eb9eee45deb0e8f32846ee629c3a6a0ea6759d)]:
  - @vercel/express@0.0.3

## 45.0.0

### Major Changes

- Disable logs by default on vercel build and show them on error ([#13695](https://github.com/vercel/vercel/pull/13695))

### Minor Changes

- Add project settings option on link ([#13685](https://github.com/vercel/vercel/pull/13685))

### Patch Changes

- Fix 404 status for /api routes when using Hono with the vercel dev server ([#13706](https://github.com/vercel/vercel/pull/13706))

- `vc login --future` no longer parses `teamId` out of the access token ([#13690](https://github.com/vercel/vercel/pull/13690))

- Fix blob token in error message ([#13703](https://github.com/vercel/vercel/pull/13703))

- Integration test fixes ([#13694](https://github.com/vercel/vercel/pull/13694))

- Updated dependencies [[`8a020e07c2116833bbe39ee43f62efad9f7de0de`](https://github.com/vercel/vercel/commit/8a020e07c2116833bbe39ee43f62efad9f7de0de), [`5eb982e20d82ca22f7e79ea60c288b876fa661e9`](https://github.com/vercel/vercel/commit/5eb982e20d82ca22f7e79ea60c288b876fa661e9), [`ce8eec3bbaca1909abc9f054b7f6e92aed5a343e`](https://github.com/vercel/vercel/commit/ce8eec3bbaca1909abc9f054b7f6e92aed5a343e)]:
  - @vercel/build-utils@11.0.1
  - @vercel/hono@0.0.10
  - @vercel/node@5.3.12
  - @vercel/static-build@2.7.18

## 44.7.3

### Patch Changes

- Updated dependencies [[`60772fe5e76463d8ff8208e5dd6ffdfcedb9c565`](https://github.com/vercel/vercel/commit/60772fe5e76463d8ff8208e5dd6ffdfcedb9c565)]:
  - @vercel/go@3.2.3

## 44.7.2

### Patch Changes

- Remove duplicate teamId param when fetching stores ([#13674](https://github.com/vercel/vercel/pull/13674))

## 44.7.1

### Patch Changes

- Updated dependencies [[`a4e72c3c53ddbfccfb31c483ab1e745c68282371`](https://github.com/vercel/vercel/commit/a4e72c3c53ddbfccfb31c483ab1e745c68282371)]:
  - @vercel/hono@0.0.9
  - @vercel/node@5.3.11

## 44.7.0

### Minor Changes

- Make framework detection text prettier ([#13654](https://github.com/vercel/vercel/pull/13654))

### Patch Changes

- Improve non-debug error log for user fetch ([#13657](https://github.com/vercel/vercel/pull/13657))

- Updated dependencies [[`e9ef3b82c7093ac750173fc2a2d2747ba25f6c78`](https://github.com/vercel/vercel/commit/e9ef3b82c7093ac750173fc2a2d2747ba25f6c78), [`b1993ee3af72d12859bbc621744b687fbc968a1b`](https://github.com/vercel/vercel/commit/b1993ee3af72d12859bbc621744b687fbc968a1b)]:
  - @vercel/next@4.11.0
  - @vercel/hono@0.0.8
  - @vercel/node@5.3.10

## 44.6.7

### Patch Changes

- Updated dependencies [[`8e3912d2510a13b484567fee4ee9e985df922780`](https://github.com/vercel/vercel/commit/8e3912d2510a13b484567fee4ee9e985df922780), [`a78f91c2e36e20f3725d758021691fc06a90f0b4`](https://github.com/vercel/vercel/commit/a78f91c2e36e20f3725d758021691fc06a90f0b4)]:
  - @vercel/next@4.10.11
  - @vercel/node@5.3.9
  - @vercel/hono@0.0.7

## 44.6.6

### Patch Changes

- Updated dependencies [[`24f47647b272c18c38187f32130bfd58a04d9d97`](https://github.com/vercel/vercel/commit/24f47647b272c18c38187f32130bfd58a04d9d97), [`df172a801b3da2515afa0e228461e61a45a7c64a`](https://github.com/vercel/vercel/commit/df172a801b3da2515afa0e228461e61a45a7c64a), [`99ec6718b0ddffac67a8a66608c718fce99bf542`](https://github.com/vercel/vercel/commit/99ec6718b0ddffac67a8a66608c718fce99bf542), [`003343e128ccb3848a3c966f1f16f0d19df012e8`](https://github.com/vercel/vercel/commit/003343e128ccb3848a3c966f1f16f0d19df012e8)]:
  - @vercel/next@4.10.10
  - @vercel/hono@0.0.6
  - @vercel/node@5.3.8

## 44.6.5

### Patch Changes

- Support `vc dev` for hono framework ([#13637](https://github.com/vercel/vercel/pull/13637))

- Save projectName in project.json when linking a Project. ([#13611](https://github.com/vercel/vercel/pull/13611))

- Updated dependencies [[`52e212359509cbb36da786f6cbaf48b9e930d423`](https://github.com/vercel/vercel/commit/52e212359509cbb36da786f6cbaf48b9e930d423), [`21afa1623f72ee81439d1f34028f921cd66b5589`](https://github.com/vercel/vercel/commit/21afa1623f72ee81439d1f34028f921cd66b5589)]:
  - @vercel/hono@0.0.5
  - @vercel/next@4.10.9

## 44.6.4

### Patch Changes

- Updated dependencies [[`68e194575272fd8a24b7e88057475397b3492196`](https://github.com/vercel/vercel/commit/68e194575272fd8a24b7e88057475397b3492196)]:
  - @vercel/python@5.0.0

## 44.6.3

### Patch Changes

- Updated dependencies [[`04ab34baac9c5c3b5b4c7c4092ca9f739c533454`](https://github.com/vercel/vercel/commit/04ab34baac9c5c3b5b4c7c4092ca9f739c533454)]:
  - @vercel/hono@0.0.4

## 44.6.2

### Patch Changes

- Updated dependencies [[`f816c405a7cbda4ff8c4231741f90c0608412ba6`](https://github.com/vercel/vercel/commit/f816c405a7cbda4ff8c4231741f90c0608412ba6)]:
  - @vercel/hono@0.0.3

## 44.6.1

### Patch Changes

- Updated dependencies [[`a646bee5f8f1fe7ac9451605e81f15b2e275d5b0`](https://github.com/vercel/vercel/commit/a646bee5f8f1fe7ac9451605e81f15b2e275d5b0)]:
  - @vercel/next@4.10.8

## 44.6.0

### Minor Changes

- Add --json flag to projects list ([#13578](https://github.com/vercel/vercel/pull/13578))

- Adds framework detection and an associated builder for Hono. ([#13594](https://github.com/vercel/vercel/pull/13594))

### Patch Changes

- Updated dependencies [[`4e1731ead55caeb5e51b45b4dab3a6c9bb1d63e9`](https://github.com/vercel/vercel/commit/4e1731ead55caeb5e51b45b4dab3a6c9bb1d63e9), [`b79db72d870a8d2e98e36a7413c656ae80fed01f`](https://github.com/vercel/vercel/commit/b79db72d870a8d2e98e36a7413c656ae80fed01f)]:
  - @vercel/node@5.3.7
  - @vercel/hono@0.0.2
  - @vercel/build-utils@11.0.0
  - @vercel/static-build@2.7.17

## 44.5.5

### Patch Changes

- Updated dependencies [[`ad18ebf61438332fca31d2960b2c35ca609a45fa`](https://github.com/vercel/vercel/commit/ad18ebf61438332fca31d2960b2c35ca609a45fa)]:
  - @vercel/next@4.10.7

## 44.5.4

### Patch Changes

- Updated dependencies [[`e6fd638c1b54474e2f73c37c24156fead1f60722`](https://github.com/vercel/vercel/commit/e6fd638c1b54474e2f73c37c24156fead1f60722)]:
  - @vercel/next@4.10.6

## 44.5.3

### Patch Changes

- Updated dependencies [[`501d4da4f3be995111eafe6d6197000365a5a377`](https://github.com/vercel/vercel/commit/501d4da4f3be995111eafe6d6197000365a5a377)]:
  - @vercel/next@4.10.5

## 44.5.2

### Patch Changes

- Updated dependencies [[`861d4723b91dabd697215ae214b95a7cbba5e6a7`](https://github.com/vercel/vercel/commit/861d4723b91dabd697215ae214b95a7cbba5e6a7), [`205cba1c42ecaa2aec92a9839d2162557f44662e`](https://github.com/vercel/vercel/commit/205cba1c42ecaa2aec92a9839d2162557f44662e)]:
  - @vercel/next@4.10.4
  - @vercel/python@4.8.0

## 44.5.1

### Patch Changes

- Updated dependencies [[`a4601064d0c0e8d63b5ad9fe6afff5f6677dfe1d`](https://github.com/vercel/vercel/commit/a4601064d0c0e8d63b5ad9fe6afff5f6677dfe1d), [`be124640b352749684e2cb7f455bc5ad3cb5852f`](https://github.com/vercel/vercel/commit/be124640b352749684e2cb7f455bc5ad3cb5852f)]:
  - @vercel/next@4.10.3

## 44.5.0

### Minor Changes

- Add Google login functionality ([#13489](https://github.com/vercel/vercel/pull/13489))

- Add support to create a project with Vercel Auth disabled. ([#13528](https://github.com/vercel/vercel/pull/13528))

  The default for Vercel Auth is Standard Protection. Add a prompt so that Vercel Auth can be disabled when creating a new project.

### Patch Changes

- Updated dependencies [[`b0fa60d216ca9b3ff6b13d507f8b656169f88df1`](https://github.com/vercel/vercel/commit/b0fa60d216ca9b3ff6b13d507f8b656169f88df1)]:
  - @vercel/next@4.10.2

## 44.4.3

### Patch Changes

- Updated dependencies [[`56e154e2a3c4cdb7c1fd1d4e7c529fb1653f4eb5`](https://github.com/vercel/vercel/commit/56e154e2a3c4cdb7c1fd1d4e7c529fb1653f4eb5)]:
  - @vercel/python@4.7.4

## 44.4.2

### Patch Changes

- Reverting support for `preferredRegion` ([#13566](https://github.com/vercel/vercel/pull/13566))

- Updated dependencies [[`bae121f5ba238a7e98ac6159bc4cf36e23c33142`](https://github.com/vercel/vercel/commit/bae121f5ba238a7e98ac6159bc4cf36e23c33142)]:
  - @vercel/static-build@2.7.16
  - @vercel/build-utils@10.6.7
  - @vercel/hydrogen@1.2.3
  - @vercel/redwood@2.3.4
  - @vercel/python@4.7.3
  - @vercel/remix-builder@5.4.10
  - @vercel/next@4.10.1
  - @vercel/node@5.3.6
  - @vercel/ruby@2.2.1
  - @vercel/go@3.2.2

## 44.4.1

### Patch Changes

- Updated dependencies [[`f37cd4e2eb35764a658f617643e2ab228191e7e2`](https://github.com/vercel/vercel/commit/f37cd4e2eb35764a658f617643e2ab228191e7e2)]:
  - @vercel/build-utils@10.6.6
  - @vercel/node@5.3.5
  - @vercel/static-build@2.7.15

## 44.4.0

### Minor Changes

- Adds support for user configured `preferredRegion` for Node.js Functions ([#13546](https://github.com/vercel/vercel/pull/13546))

### Patch Changes

- Updated dependencies [[`7aa34eca64cbe70a9662bfcde82d23ab0eca527d`](https://github.com/vercel/vercel/commit/7aa34eca64cbe70a9662bfcde82d23ab0eca527d)]:
  - @vercel/next@4.10.0

## 44.3.0

### Minor Changes

- Add stdin and pipe support to `vc blob put` command. ([#13524](https://github.com/vercel/vercel/pull/13524))

  Usage:

  ```sh
  cat file.txt | vc blob put --pathname file-from-stdin.txt
  ```

- Add region support to `vc blob store add` ([#13525](https://github.com/vercel/vercel/pull/13525))

  You can now create Vercel Blob stores in any of the 19 Vercel Edge Regions:
  https://vercel.com/docs/edge-network/regions.

  Usage:

  ```sh
  vc blob store add --region cdg1
  ```

  Will create a Vercel Blob store in France 🇫.

### Patch Changes

- Change how files are uploaded for the `blob` commands. Before we were reading ([#13523](https://github.com/vercel/vercel/pull/13523))
  files fully in memory and then sending them to the Vercel Blob API. We will now
  stream files from disk to the Vercel Blob API, avoiding the need to read them
  all in memory and making the upload more efficient.

## 44.2.13

### Patch Changes

- rename experimental maxAttempts to maxDeliveries ([#13534](https://github.com/vercel/vercel/pull/13534))

- Updated dependencies [[`ed2d1c1ea934e803c5e656b1663034176aef2f27`](https://github.com/vercel/vercel/commit/ed2d1c1ea934e803c5e656b1663034176aef2f27)]:
  - @vercel/build-utils@10.6.5
  - @vercel/node@5.3.4
  - @vercel/static-build@2.7.14

## 44.2.12

### Patch Changes

- simplify experimental triggers ([#13527](https://github.com/vercel/vercel/pull/13527))

- Updated dependencies [[`dc424e1b09230e35f4953e2c4d1ccdab18f57d8c`](https://github.com/vercel/vercel/commit/dc424e1b09230e35f4953e2c4d1ccdab18f57d8c)]:
  - @vercel/build-utils@10.6.4
  - @vercel/next@4.9.5
  - @vercel/node@5.3.3
  - @vercel/static-build@2.7.13

## 44.2.11

### Patch Changes

- [cli] Send `commitAuthorEmail` with the git meta ([#13508](https://github.com/vercel/vercel/pull/13508))

## 44.2.10

### Patch Changes

- make POST method required ([#13518](https://github.com/vercel/vercel/pull/13518))

- Updated dependencies [[`612f2af54c05ed758243122fe9ef2743c8ebd4c8`](https://github.com/vercel/vercel/commit/612f2af54c05ed758243122fe9ef2743c8ebd4c8), [`abf657ed5d52caa8965dcd3147174e940cca72b1`](https://github.com/vercel/vercel/commit/abf657ed5d52caa8965dcd3147174e940cca72b1)]:
  - @vercel/build-utils@10.6.3
  - @vercel/next@4.9.4
  - @vercel/node@5.3.2
  - @vercel/static-build@2.7.12

## 44.2.9

### Patch Changes

- Add CloudEventTrigger support for Lambda functions ([#13503](https://github.com/vercel/vercel/pull/13503))

- Updated dependencies [[`7103cde0b7e0468773d1c596e223105233260e40`](https://github.com/vercel/vercel/commit/7103cde0b7e0468773d1c596e223105233260e40)]:
  - @vercel/build-utils@10.6.2
  - @vercel/next@4.9.3
  - @vercel/static-build@2.7.11
  - @vercel/node@5.3.1

## 44.2.8

### Patch Changes

- [cli] Report detected agent to CLI telemetry ([#13506](https://github.com/vercel/vercel/pull/13506))

## 44.2.7

### Patch Changes

- [cli] correct log checking suggestion for failed `deploy` runs ([#13500](https://github.com/vercel/vercel/pull/13500))

- [rr] fix rate limits for undefined project name fetches ([#13497](https://github.com/vercel/vercel/pull/13497))

- [cli][feature-flagged] adds stub `vercel guidance` command ([#13484](https://github.com/vercel/vercel/pull/13484))

- Updated dependencies [[`83bccbfac19dbd63ff290ded3a7b96c5a1fad092`](https://github.com/vercel/vercel/commit/83bccbfac19dbd63ff290ded3a7b96c5a1fad092)]:
  - @vercel/next@4.9.2

## 44.2.6

### Patch Changes

- Revert "[rr] fix rate limits for undefined project name fetches" ([#13495](https://github.com/vercel/vercel/pull/13495))

## 44.2.5

### Patch Changes

- [rr] fix rate limits for undefined project name fetches ([#13491](https://github.com/vercel/vercel/pull/13491))

## 44.2.4

### Patch Changes

- Revert "[rr] fix timeout" ([#13493](https://github.com/vercel/vercel/pull/13493))

- Revert "[cli] avoid fetching a deployment's project in a loop" ([#13490](https://github.com/vercel/vercel/pull/13490))

## 44.2.3

### Patch Changes

- [cli] avoid fetching a deployment's project in a loop ([#13487](https://github.com/vercel/vercel/pull/13487))

## 44.2.2

### Patch Changes

- [cli] Prefer fetching the microfrontends json using the project ID unless deployment ID is specified. ([#13485](https://github.com/vercel/vercel/pull/13485))

## 44.2.1

### Patch Changes

- [rr] fix timeout ([#13482](https://github.com/vercel/vercel/pull/13482))

## 44.2.0

### Minor Changes

- [cli] add new command `vercel cache purge` ([#13477](https://github.com/vercel/vercel/pull/13477))

### Patch Changes

- Updated dependencies [[`c992c13a1f326ad1e8ebbc7bfe69e608a43377e5`](https://github.com/vercel/vercel/commit/c992c13a1f326ad1e8ebbc7bfe69e608a43377e5)]:
  - @vercel/next@4.9.1

## 44.1.0

### Minor Changes

- Introduces the `vercel microfrontends pull` command to pull your Vercel Microfrontends configuration from your default application and run your `@vercel/microfrontends` local proxy when using a polyrepo setup ([#13450](https://github.com/vercel/vercel/pull/13450))

## 44.0.0

### Major Changes

- [cli] make `--logs` the default behavior for `vercel deploy` ([#13458](https://github.com/vercel/vercel/pull/13458))

## 43.3.0

### Minor Changes

- Allow to set Node.js runtime for middleware ([#13461](https://github.com/vercel/vercel/pull/13461))

### Patch Changes

- feat(cli): add blob token option and env variable ([#13462](https://github.com/vercel/vercel/pull/13462))

- Updated dependencies [[`98d5c72ecb11251acd0eede3ddfdf0aa948a3c1f`](https://github.com/vercel/vercel/commit/98d5c72ecb11251acd0eede3ddfdf0aa948a3c1f)]:
  - @vercel/node@5.3.0

## 43.2.0

### Minor Changes

- fix(cli): allow custom 403 error message ([#13443](https://github.com/vercel/vercel/pull/13443))

## 43.1.0

### Minor Changes

- Add blob subcommand ([#13364](https://github.com/vercel/vercel/pull/13364))

  These are the new API's:
  `vc blob store add mystore` - creates a new blob store, asks to connect store to project and suggests pulling the new env var
  `vc blob store rm store_mystoreid` - delete a blob store

  All of the following commands will try to read the `BLOB_READ_WRITE_TOKEN` from the next `.env.local` file:
  `vc blob put file.txt` - uploads the file from the path to the blob store
  `vc blob ls` - list blobs in the store
  `vc blob del path/ path2/` - delete blobs from the store
  `vc blob copy fromUrl toPathname` - copies a file within the store

### Patch Changes

- Fix bug where `vercel dev` would not exit on error ([#13438](https://github.com/vercel/vercel/pull/13438))

## 43.0.0

### Major Changes

- Rolling Release command clean up ([#13420](https://github.com/vercel/vercel/pull/13420))

### Patch Changes

- fix(cli): do not require `--future` for `logout` ([#13366](https://github.com/vercel/vercel/pull/13366))

- [cli] add try/catch around login prompt attempts ([#13399](https://github.com/vercel/vercel/pull/13399))

- Updated dependencies [[`826539f0236c5532c473e2490da6ea797d363423`](https://github.com/vercel/vercel/commit/826539f0236c5532c473e2490da6ea797d363423), [`3c6cc512cf74439053b3614f95fcdf211c2d8a6d`](https://github.com/vercel/vercel/commit/3c6cc512cf74439053b3614f95fcdf211c2d8a6d), [`ff37e3c80d945d98696c05071b3b3c95fe78212f`](https://github.com/vercel/vercel/commit/ff37e3c80d945d98696c05071b3b3c95fe78212f), [`57d0de67f6ddd0dbf16a7790f39ccd75a60acf60`](https://github.com/vercel/vercel/commit/57d0de67f6ddd0dbf16a7790f39ccd75a60acf60)]:
  - @vercel/build-utils@10.6.1
  - @vercel/next@4.9.0
  - @vercel/node@5.2.2
  - @vercel/static-build@2.7.10

## 42.3.0

### Minor Changes

- Version bump to respect dependency updates ([#13390](https://github.com/vercel/vercel/pull/13390))

- Adding support for rolling-releases ([#13387](https://github.com/vercel/vercel/pull/13387))

### Patch Changes

- Updated dependencies [[`6c8e763ab63c79e12c7d5455fd79cf158f43cc77`](https://github.com/vercel/vercel/commit/6c8e763ab63c79e12c7d5455fd79cf158f43cc77)]:
  - @vercel/node@5.2.1
  - @vercel/redwood@2.3.3
  - @vercel/static-build@2.7.9
  - @vercel/hydrogen@1.2.2
  - @vercel/remix-builder@5.4.9

## 42.2.0

### Minor Changes

- Warn when system environment variables are not available ([#13357](https://github.com/vercel/vercel/pull/13357))

- Allow configuring functions `architecture` via the `vercel.json` configuration ([#13344](https://github.com/vercel/vercel/pull/13344))

### Patch Changes

- Updated dependencies [[`36cd6a44bf4daf429babb430c7f1e3f7130d30ee`](https://github.com/vercel/vercel/commit/36cd6a44bf4daf429babb430c7f1e3f7130d30ee), [`3bfdaa067780bfb4dfc4190a8e2a736a02d8d403`](https://github.com/vercel/vercel/commit/3bfdaa067780bfb4dfc4190a8e2a736a02d8d403), [`0d86d9c3fa61ae91f0ed4ffe4c0c97655411468f`](https://github.com/vercel/vercel/commit/0d86d9c3fa61ae91f0ed4ffe4c0c97655411468f)]:
  - @vercel/build-utils@10.6.0
  - @vercel/next@4.8.0
  - @vercel/node@5.2.0
  - @vercel/hydrogen@1.2.1
  - @vercel/redwood@2.3.2
  - @vercel/remix-builder@5.4.8
  - @vercel/static-build@2.7.8

## 42.1.1

### Patch Changes

- Updated dependencies [[`53496486606e7159a9267b923ff5f6dd2446a953`](https://github.com/vercel/vercel/commit/53496486606e7159a9267b923ff5f6dd2446a953)]:
  - @vercel/remix-builder@5.4.7

## 42.1.0

### Minor Changes

- Implement token refresh ([#13317](https://github.com/vercel/vercel/pull/13317))

## 42.0.0

### Major Changes

- [cli] Move to v3 of `/env/pull` ([#13343](https://github.com/vercel/vercel/pull/13343))

### Patch Changes

- Silence the "Refreshing VERCEL_OIDC_TOKEN" log message by default (moves it to debug) ([#13350](https://github.com/vercel/vercel/pull/13350))

- Ensure that traces are always flushed during build commands ([#13352](https://github.com/vercel/vercel/pull/13352))

## 41.7.8

### Patch Changes

- fix(auth): tweak --future telemetry #13318 #13340 ([#13340](https://github.com/vercel/vercel/pull/13340))

## 41.7.7

### Patch Changes

- Updated dependencies [[`7df2e61025bbca6bd1a0f261135e0269ec30c628`](https://github.com/vercel/vercel/commit/7df2e61025bbca6bd1a0f261135e0269ec30c628)]:
  - @vercel/remix-builder@5.4.6

## 41.7.6

### Patch Changes

- [cli] Bump @vercel/fun to remove deprecated package warning ([#13330](https://github.com/vercel/vercel/pull/13330))

## 41.7.5

### Patch Changes

- Updated dependencies [[`048e73278c1649924f076449dcb14eacd7961483`](https://github.com/vercel/vercel/commit/048e73278c1649924f076449dcb14eacd7961483)]:
  - @vercel/remix-builder@5.4.5

## 41.7.4

### Patch Changes

- add `--future` auth telemetry ([#13318](https://github.com/vercel/vercel/pull/13318))

- feat(vas): add hostname to the device auth user agent ([#13301](https://github.com/vercel/vercel/pull/13301))

- Updated dependencies [[`70df3e80ce0a975852105bd6f58d1307fe302f10`](https://github.com/vercel/vercel/commit/70df3e80ce0a975852105bd6f58d1307fe302f10)]:
  - @vercel/next@4.7.11
  - @vercel/node@5.1.16
  - @vercel/redwood@2.3.1
  - @vercel/remix-builder@5.4.4

## 41.7.3

### Patch Changes

- [cli] Remove `glob` as a dev dependency ([#13304](https://github.com/vercel/vercel/pull/13304))

## 41.7.2

### Patch Changes

- Fix linking GitLab repositories that belong to subgroups ([#13295](https://github.com/vercel/vercel/pull/13295))

## 41.7.1

### Patch Changes

- Updated dependencies [[`12672c836741e24efbe0c02043be0064af2f09ac`](https://github.com/vercel/vercel/commit/12672c836741e24efbe0c02043be0064af2f09ac)]:
  - @vercel/next@4.7.10

## 41.7.0

### Minor Changes

- Infer microfrontends.json and microfrontends.jsonc if rootDirectory not specified ([#13263](https://github.com/vercel/vercel/pull/13263))

- Adds instrumentation detection to the `build` command ([#13271](https://github.com/vercel/vercel/pull/13271))

### Patch Changes

- Use dot directly for Vercel CLI build ([#13267](https://github.com/vercel/vercel/pull/13267))

- Fix segment prefetching for PPR-disabled static routes ([#13275](https://github.com/vercel/vercel/pull/13275))

- Updated dependencies [[`1569176380cf3953051254d535a9f295ae328372`](https://github.com/vercel/vercel/commit/1569176380cf3953051254d535a9f295ae328372), [`a060ae3cbef9fc271b768d9b2f4220c062c7a520`](https://github.com/vercel/vercel/commit/a060ae3cbef9fc271b768d9b2f4220c062c7a520), [`f5b99cc80ce1d15522349b159ea0a0d78533dcc7`](https://github.com/vercel/vercel/commit/f5b99cc80ce1d15522349b159ea0a0d78533dcc7)]:
  - @vercel/node@5.1.15
  - @vercel/next@4.7.9
  - @vercel/static-build@2.7.7

## 41.6.2

### Patch Changes

- Updated dependencies [[`4322c2015018da34a466e0b4cf593e538e9fd190`](https://github.com/vercel/vercel/commit/4322c2015018da34a466e0b4cf593e538e9fd190)]:
  - @vercel/next@4.7.8

## 41.6.1

### Patch Changes

- fix(cli): address feedback ([#13238](https://github.com/vercel/vercel/pull/13238))

## 41.6.0

### Minor Changes

- `vercel dev` will now automatically refresh the `VERCEL_OIDC_TOKEN` environment ([#13226](https://github.com/vercel/vercel/pull/13226))
  variable and restart the development server before it expires.

### Patch Changes

- fix(auth): fix rendering fallback verification link ([#13232](https://github.com/vercel/vercel/pull/13232))

- Updated dependencies [[`b696b2dc8e6a2bb6c9dc1c6ce99cddf375b61559`](https://github.com/vercel/vercel/commit/b696b2dc8e6a2bb6c9dc1c6ce99cddf375b61559), [`a640944c6e2c69afab5b7f03080d8363ef4bcf5b`](https://github.com/vercel/vercel/commit/a640944c6e2c69afab5b7f03080d8363ef4bcf5b), [`f0730d4b77f158c75b119544ee8756a609f22fdf`](https://github.com/vercel/vercel/commit/f0730d4b77f158c75b119544ee8756a609f22fdf)]:
  - @vercel/next@4.7.7

## 41.5.0

### Minor Changes

- Add simple balance subcommand to review balances & thresholds on a given installation ([#13204](https://github.com/vercel/vercel/pull/13204))

- Add new subcommand `create-threshold` to `integration-resource` command for creating & overwriting automated purchase triggers on prepayment-based integration installations ([#13218](https://github.com/vercel/vercel/pull/13218))

### Patch Changes

- Allow all integration categories for resource provision, send to dashboard on non-subscription plan selection ([#13220](https://github.com/vercel/vercel/pull/13220))

- Updated dependencies [[`4678db252cb14ae3745ed9b691ac2c98fbf6349f`](https://github.com/vercel/vercel/commit/4678db252cb14ae3745ed9b691ac2c98fbf6349f)]:
  - @vercel/next@4.7.6

## 41.4.2

### Patch Changes

- Add authorization step to cli integration resource creation ([#13192](https://github.com/vercel/vercel/pull/13192))
  Include default value of hidden metadata properties during resource provisioning
- Updated dependencies [[`c8d301f78192c33d5a573920059809aade607c2a`](https://github.com/vercel/vercel/commit/c8d301f78192c33d5a573920059809aade607c2a), [`839fb38a007b91b4c5e197fa4bdb2cabb616357d`](https://github.com/vercel/vercel/commit/839fb38a007b91b4c5e197fa4bdb2cabb616357d)]:
  - @vercel/python@4.7.2
  - @vercel/next@4.7.5

## 41.4.1

### Patch Changes

- [build-utils] increase max memory limit ([#13162](https://github.com/vercel/vercel/pull/13162))

- Formatting tweaks to `vc target ls` ([#13161](https://github.com/vercel/vercel/pull/13161))

- Updated dependencies [[`19cbb5e2702da8d43fc48a22ea5bc7262118894f`](https://github.com/vercel/vercel/commit/19cbb5e2702da8d43fc48a22ea5bc7262118894f), [`9c5bcad83a8e8b75bd7371649d1287890f33bb47`](https://github.com/vercel/vercel/commit/9c5bcad83a8e8b75bd7371649d1287890f33bb47), [`6ada3b30626582e9bad11a450a6b79bb387d6d49`](https://github.com/vercel/vercel/commit/6ada3b30626582e9bad11a450a6b79bb387d6d49), [`9caea7ad77fab8b6be9ebae0710d835a79e26eed`](https://github.com/vercel/vercel/commit/9caea7ad77fab8b6be9ebae0710d835a79e26eed)]:
  - @vercel/next@4.7.4
  - @vercel/build-utils@10.5.1
  - @vercel/remix-builder@5.4.3
  - @vercel/node@5.1.14
  - @vercel/static-build@2.7.6

## 41.4.0

### Minor Changes

- Update `vercel target ls` to more closely match the Vercel dashboard UI ([#13150](https://github.com/vercel/vercel/pull/13150))

- Add `vercel project inspect` subcommand ([#13149](https://github.com/vercel/vercel/pull/13149))

### Patch Changes

- Force all integration resource creation to use web UI for authorization flow ([#13154](https://github.com/vercel/vercel/pull/13154))

- Updated dependencies [[`a559b72ef9d62ac87b38f11d756b58e8d4f4e7a6`](https://github.com/vercel/vercel/commit/a559b72ef9d62ac87b38f11d756b58e8d4f4e7a6), [`ac8efbbd20e6d006dfd050c452cf3ef28f7bb9a7`](https://github.com/vercel/vercel/commit/ac8efbbd20e6d006dfd050c452cf3ef28f7bb9a7)]:
  - @vercel/node@5.1.13
  - @vercel/build-utils@10.5.0
  - @vercel/static-build@2.7.5

## 41.3.2

### Patch Changes

- Fix `vc domain inspect` when there is no "production" target alias ([#13134](https://github.com/vercel/vercel/pull/13134))

- fix(oauth): improve unexpected error handling #13138 ([#13138](https://github.com/vercel/vercel/pull/13138))

  This is a follow-up on #12098

  In case of an unexpected server response, we will now gracefully exit and log the error response for the user.

- Updated dependencies [[`47e5335cadc62398600c456c09120582adb25c88`](https://github.com/vercel/vercel/commit/47e5335cadc62398600c456c09120582adb25c88)]:
  - @vercel/build-utils@10.4.0
  - @vercel/node@5.1.12
  - @vercel/static-build@2.7.4

## 41.3.1

### Patch Changes

- Updated dependencies [[`9f715de0aab615e5fb506a3a905a8076134e9f95`](https://github.com/vercel/vercel/commit/9f715de0aab615e5fb506a3a905a8076134e9f95), [`3a6d55cb74133246b6c2277912340e7e3d0b90d5`](https://github.com/vercel/vercel/commit/3a6d55cb74133246b6c2277912340e7e3d0b90d5), [`ae369a7b89bd328504b1c0a5fe83d4affb13e71f`](https://github.com/vercel/vercel/commit/ae369a7b89bd328504b1c0a5fe83d4affb13e71f)]:
  - @vercel/build-utils@10.3.2
  - @vercel/next@4.7.3
  - @vercel/node@5.1.11
  - @vercel/static-build@2.7.3

## 41.3.0

### Minor Changes

- feat(auth): `vercel login --future` and `vercel logout --future` via OAuth Device Authorization flow ([#12098](https://github.com/vercel/vercel/pull/12098))

### Patch Changes

- [errors] improve 'not found' error messaging to include scope ([#13111](https://github.com/vercel/vercel/pull/13111))

- Updated dependencies [[`55008433b9ed9fe565142285f548f6d84cc021cc`](https://github.com/vercel/vercel/commit/55008433b9ed9fe565142285f548f6d84cc021cc), [`5155a42d1c193b0aba412c8d6be74782d40057ac`](https://github.com/vercel/vercel/commit/5155a42d1c193b0aba412c8d6be74782d40057ac), [`7f67b3cd40b3deff5f1736e44ae2ecba78fc5be2`](https://github.com/vercel/vercel/commit/7f67b3cd40b3deff5f1736e44ae2ecba78fc5be2), [`70bec851b77ec3093723da2fbadfd82ea7ffd5f3`](https://github.com/vercel/vercel/commit/70bec851b77ec3093723da2fbadfd82ea7ffd5f3), [`75775324f92672ccf152353400aebbe8f15b5ff2`](https://github.com/vercel/vercel/commit/75775324f92672ccf152353400aebbe8f15b5ff2)]:
  - @vercel/build-utils@10.3.1
  - @vercel/next@4.7.2
  - @vercel/remix-builder@5.4.2
  - @vercel/node@5.1.10
  - @vercel/static-build@2.7.2

## 41.2.2

### Patch Changes

- Updated dependencies [[`5211cd0493b9ec7e352860d1fd238d7fae1e9a5b`](https://github.com/vercel/vercel/commit/5211cd0493b9ec7e352860d1fd238d7fae1e9a5b), [`d61dbd42ef115a01e3da072a25051e4439ba44b6`](https://github.com/vercel/vercel/commit/d61dbd42ef115a01e3da072a25051e4439ba44b6), [`9143b8ccecbc7d3427a5534acfb00a0493e92fb2`](https://github.com/vercel/vercel/commit/9143b8ccecbc7d3427a5534acfb00a0493e92fb2)]:
  - @vercel/build-utils@10.3.0
  - @vercel/remix-builder@5.4.1
  - @vercel/node@5.1.9
  - @vercel/static-build@2.7.1

## 41.2.1

### Patch Changes

- Updated dependencies [[`797dc354c371842a433430056614260e80336826`](https://github.com/vercel/vercel/commit/797dc354c371842a433430056614260e80336826)]:
  - @vercel/next@4.7.1

## 41.2.0

### Minor Changes

- Detect v9 pnpm lock files as pnpm 10 for new projects ([#13072](https://github.com/vercel/vercel/pull/13072))

### Patch Changes

- [cli] bump `@vercel/fun` to v1.1.5 ([#13070](https://github.com/vercel/vercel/pull/13070))

- Updated dependencies [[`adb1f80db1337f10c6310e3d05bbabb7bac3f05d`](https://github.com/vercel/vercel/commit/adb1f80db1337f10c6310e3d05bbabb7bac3f05d), [`00c622d4497d37932d17571854c19bd2340d5c36`](https://github.com/vercel/vercel/commit/00c622d4497d37932d17571854c19bd2340d5c36), [`ef75bcc0ef2400f4f704f500b09a0f20e1f0d0a0`](https://github.com/vercel/vercel/commit/ef75bcc0ef2400f4f704f500b09a0f20e1f0d0a0), [`1b5c53642abca43ce6223f1f58d1586ee2fd87b1`](https://github.com/vercel/vercel/commit/1b5c53642abca43ce6223f1f58d1586ee2fd87b1)]:
  - @vercel/build-utils@10.2.0
  - @vercel/static-build@2.7.0
  - @vercel/hydrogen@1.2.0
  - @vercel/redwood@2.3.0
  - @vercel/remix-builder@5.4.0
  - @vercel/next@4.7.0
  - @vercel/node@5.1.8

## 41.1.4

### Patch Changes

- Updated dependencies [[`09c9c9fb0bb1ca4c23a7f1547c4d51b05f4eae24`](https://github.com/vercel/vercel/commit/09c9c9fb0bb1ca4c23a7f1547c4d51b05f4eae24), [`cc5320cf19fb5ede870672da1eec5591f7493965`](https://github.com/vercel/vercel/commit/cc5320cf19fb5ede870672da1eec5591f7493965)]:
  - @vercel/build-utils@10.1.0
  - @vercel/remix-builder@5.3.3
  - @vercel/node@5.1.7
  - @vercel/static-build@2.6.6

## 41.1.3

### Patch Changes

- Updated dependencies [[`5f8cc837c400ee7b493caa03931310637193ed24`](https://github.com/vercel/vercel/commit/5f8cc837c400ee7b493caa03931310637193ed24), [`f25215c31d972cacb29ad254e768f993445e2a07`](https://github.com/vercel/vercel/commit/f25215c31d972cacb29ad254e768f993445e2a07), [`892c9ef08b8dfa462b4f0f1a6a299065f788c98a`](https://github.com/vercel/vercel/commit/892c9ef08b8dfa462b4f0f1a6a299065f788c98a), [`244c4101e68edcc82c920e713172a7d109916f03`](https://github.com/vercel/vercel/commit/244c4101e68edcc82c920e713172a7d109916f03), [`c98677c379b92654b6e9d03bef5f7ec1173cb93d`](https://github.com/vercel/vercel/commit/c98677c379b92654b6e9d03bef5f7ec1173cb93d), [`28e366b9d1b3938635fc0cc40fc838161f018f97`](https://github.com/vercel/vercel/commit/28e366b9d1b3938635fc0cc40fc838161f018f97)]:
  - @vercel/build-utils@10.0.1
  - @vercel/next@4.6.2
  - @vercel/remix-builder@5.3.2
  - @vercel/node@5.1.6
  - @vercel/static-build@2.6.5

## 41.1.2

### Patch Changes

- Updated dependencies [[`e4972fa9adbecd19687aff71ec22b46ce0f3a4fb`](https://github.com/vercel/vercel/commit/e4972fa9adbecd19687aff71ec22b46ce0f3a4fb)]:
  - @vercel/build-utils@10.0.0
  - @vercel/node@5.1.5
  - @vercel/static-build@2.6.4

## 41.1.1

### Patch Changes

- Fix duplicate trace names generated from builders ([#13051](https://github.com/vercel/vercel/pull/13051))

- Updated dependencies [[`a8c3efa2f907ff53e751b40121e9d4b986d7bd91`](https://github.com/vercel/vercel/commit/a8c3efa2f907ff53e751b40121e9d4b986d7bd91), [`3688e7b3206f69f2456a9963c9e30077cab3fbd4`](https://github.com/vercel/vercel/commit/3688e7b3206f69f2456a9963c9e30077cab3fbd4), [`d523fd6a92b36c2841b41e55c742099561555bc9`](https://github.com/vercel/vercel/commit/d523fd6a92b36c2841b41e55c742099561555bc9), [`65a501582d22c48f75044eac4c13f1be5bcd2c79`](https://github.com/vercel/vercel/commit/65a501582d22c48f75044eac4c13f1be5bcd2c79), [`c93dbecb641890d2936547395d7744a5c197800a`](https://github.com/vercel/vercel/commit/c93dbecb641890d2936547395d7744a5c197800a)]:
  - @vercel/next@4.6.1
  - @vercel/build-utils@9.3.1
  - @vercel/remix-builder@5.3.1
  - @vercel/node@5.1.4
  - @vercel/static-build@2.6.3

## 41.1.0

### Minor Changes

- Support process tracing ([#12894](https://github.com/vercel/vercel/pull/12894))

### Patch Changes

- Fixed bug where rewrites would be applied twice in some cases ([#13040](https://github.com/vercel/vercel/pull/13040))

- Updated dependencies [[`cc0b7194b119f72f59f77f9fba7e7a1188dac03c`](https://github.com/vercel/vercel/commit/cc0b7194b119f72f59f77f9fba7e7a1188dac03c), [`7e1ee69be35db77d7692c07f5eab255ce24399de`](https://github.com/vercel/vercel/commit/7e1ee69be35db77d7692c07f5eab255ce24399de), [`1f1186f26c6189c36098c76e3acda69ccb1790e0`](https://github.com/vercel/vercel/commit/1f1186f26c6189c36098c76e3acda69ccb1790e0), [`6a4c779704d777e11370a19df5bcba168dd6dd48`](https://github.com/vercel/vercel/commit/6a4c779704d777e11370a19df5bcba168dd6dd48)]:
  - @vercel/build-utils@9.3.0
  - @vercel/next@4.6.0
  - @vercel/remix-builder@5.3.0
  - @vercel/node@5.1.3
  - @vercel/static-build@2.6.2

## 41.0.3

### Patch Changes

- Added new prefetch segments feature for Next.js ([#12897](https://github.com/vercel/vercel/pull/12897))

- Updated dependencies [[`8c4bcda423836afa051765d6832c57ec7b6d9f6b`](https://github.com/vercel/vercel/commit/8c4bcda423836afa051765d6832c57ec7b6d9f6b), [`1bfe8e56146877a209c7d67e924ef0b0e3b7d030`](https://github.com/vercel/vercel/commit/1bfe8e56146877a209c7d67e924ef0b0e3b7d030)]:
  - @vercel/next@4.5.2
  - @vercel/remix-builder@5.2.4

## 41.0.2

### Patch Changes

- Updated dependencies [[`5c404c56702ff8685628ffe0db8a90e8cb87568a`](https://github.com/vercel/vercel/commit/5c404c56702ff8685628ffe0db8a90e8cb87568a), [`9eb8f5646dd8079398b7a32cd4a9e8ed6cb240dd`](https://github.com/vercel/vercel/commit/9eb8f5646dd8079398b7a32cd4a9e8ed6cb240dd)]:
  - @vercel/build-utils@9.2.1
  - @vercel/remix-builder@5.2.3
  - @vercel/node@5.1.2
  - @vercel/static-build@2.6.1

## 41.0.1

### Patch Changes

- [cli] remove warning `projects lists --update-required` about deprecated node versions ([#13016](https://github.com/vercel/vercel/pull/13016))

- [cli] updat vercel/fun to 1.1.4 ([#13018](https://github.com/vercel/vercel/pull/13018))

- Updated dependencies [[`38758561c2cfe9ebae2b1d2af506b585639a2b84`](https://github.com/vercel/vercel/commit/38758561c2cfe9ebae2b1d2af506b585639a2b84), [`150990344d7195c72bb336614153c77d8cefb78c`](https://github.com/vercel/vercel/commit/150990344d7195c72bb336614153c77d8cefb78c)]:
  - @vercel/next@4.5.1
  - @vercel/node@5.1.1
  - @vercel/remix-builder@5.2.2

## 41.0.0

### Major Changes

- [cli] Remove support for node@16 ([#12857](https://github.com/vercel/vercel/pull/12857))

### Patch Changes

- Updated dependencies [[`e6284c54132c4e0ec06e93331e79328a86a8b735`](https://github.com/vercel/vercel/commit/e6284c54132c4e0ec06e93331e79328a86a8b735), [`322044b064a346cd4c25c12e725906ffbf445c0c`](https://github.com/vercel/vercel/commit/322044b064a346cd4c25c12e725906ffbf445c0c)]:
  - @vercel/remix-builder@5.2.1

## 40.1.0

### Minor Changes

- Add "react-router" framework entry ([#12932](https://github.com/vercel/vercel/pull/12932))

### Patch Changes

- Updated dependencies [[`5c696af2b40f0fc368e84cafa6d82b2ce998fc19`](https://github.com/vercel/vercel/commit/5c696af2b40f0fc368e84cafa6d82b2ce998fc19)]:
  - @vercel/static-build@2.6.0
  - @vercel/build-utils@9.2.0
  - @vercel/hydrogen@1.1.0
  - @vercel/redwood@2.2.0
  - @vercel/remix-builder@5.2.0
  - @vercel/next@4.5.0
  - @vercel/node@5.1.0

## 40.0.0

### Major Changes

- Make split-tgz the default for archive deployments ([#12943](https://github.com/vercel/vercel/pull/12943))

### Patch Changes

- Updated dependencies [[`a9f2138035befec646d01c23203dba66790ea323`](https://github.com/vercel/vercel/commit/a9f2138035befec646d01c23203dba66790ea323), [`e9acda308cefc4e12784d742968a6816e1f1072b`](https://github.com/vercel/vercel/commit/e9acda308cefc4e12784d742968a6816e1f1072b), [`bfbe07e2b5a87b07da464a6504566f29a76a9e8b`](https://github.com/vercel/vercel/commit/bfbe07e2b5a87b07da464a6504566f29a76a9e8b), [`d07466a32f9026109f333fe653d1ff02a012756f`](https://github.com/vercel/vercel/commit/d07466a32f9026109f333fe653d1ff02a012756f), [`96c7a3ab6041efeb1eda9aab97d0a75c61e17bbe`](https://github.com/vercel/vercel/commit/96c7a3ab6041efeb1eda9aab97d0a75c61e17bbe), [`b52b7e3a8cd775d56149683cb809b7ad9c77a514`](https://github.com/vercel/vercel/commit/b52b7e3a8cd775d56149683cb809b7ad9c77a514), [`9cfe0ec1439c6d3b038ab21f125cfe0223ad62c8`](https://github.com/vercel/vercel/commit/9cfe0ec1439c6d3b038ab21f125cfe0223ad62c8)]:
  - @vercel/remix-builder@5.1.2
  - @vercel/next@4.4.5
  - @vercel/build-utils@9.1.1
  - @vercel/node@5.0.5
  - @vercel/redwood@2.1.14
  - @vercel/static-build@2.5.44

## 39.4.2

### Patch Changes

- Updated dependencies [[`16b38a92574695f9961c7cc00cf631fe434c26c8`](https://github.com/vercel/vercel/commit/16b38a92574695f9961c7cc00cf631fe434c26c8)]:
  - @vercel/node@5.0.4
  - @vercel/remix-builder@5.1.1
  - @vercel/redwood@2.1.13
  - @vercel/static-build@2.5.43

## 39.4.1

### Patch Changes

- Updated dependencies [[`f3d60336f560b6458bc639047efb80c804ea1fbb`](https://github.com/vercel/vercel/commit/f3d60336f560b6458bc639047efb80c804ea1fbb)]:
  - @vercel/next@4.4.4

## 39.4.0

### Minor Changes

- [cli] add Node Version to project list output table ([#12895](https://github.com/vercel/vercel/pull/12895))

### Patch Changes

- Enable executable bit for `src/vc.js` script ([#12863](https://github.com/vercel/vercel/pull/12863))

- Add video integration category to the integration install CLI ([#12870](https://github.com/vercel/vercel/pull/12870))

- [cli] update warning in ls --update-required for clarity ([#12864](https://github.com/vercel/vercel/pull/12864))

- Added headers for user-supplied rewrites ([#12847](https://github.com/vercel/vercel/pull/12847))

- [cli] refactor confirm component to use `client.input.confirm` interface ([#12846](https://github.com/vercel/vercel/pull/12846))

- [build-utils] convert NodeVersion to class and add state getter ([#12883](https://github.com/vercel/vercel/pull/12883))
  [ruby] convert RubyVersion to class and add state getter
- Updated dependencies [[`56f72ffefb828c3001f7c82259ed0f71db4f629e`](https://github.com/vercel/vercel/commit/56f72ffefb828c3001f7c82259ed0f71db4f629e), [`745404610a836fa6c2068c5c192d2f3e8b86918f`](https://github.com/vercel/vercel/commit/745404610a836fa6c2068c5c192d2f3e8b86918f), [`b6bb709370d2565121808340d43d0a9d90b53de1`](https://github.com/vercel/vercel/commit/b6bb709370d2565121808340d43d0a9d90b53de1), [`85a64db8d9b6a6e9f7c6a019d51777930a806584`](https://github.com/vercel/vercel/commit/85a64db8d9b6a6e9f7c6a019d51777930a806584), [`ac6a62eff7db3b3e2713adc1f5bd6a1331d838ce`](https://github.com/vercel/vercel/commit/ac6a62eff7db3b3e2713adc1f5bd6a1331d838ce), [`f65ea2245382dd2449c96f695ed692d419a83868`](https://github.com/vercel/vercel/commit/f65ea2245382dd2449c96f695ed692d419a83868), [`7af40c1e9d9916cbe8287359662fc940f1d24fce`](https://github.com/vercel/vercel/commit/7af40c1e9d9916cbe8287359662fc940f1d24fce), [`06307180c20ca07b65f7cb5e93b65c977b9ccd70`](https://github.com/vercel/vercel/commit/06307180c20ca07b65f7cb5e93b65c977b9ccd70), [`3a5507fd1459c77b4491f1c9c3a64ad42e4ff009`](https://github.com/vercel/vercel/commit/3a5507fd1459c77b4491f1c9c3a64ad42e4ff009), [`cefda60a603d60cc35e4697c36e751cca411e6bb`](https://github.com/vercel/vercel/commit/cefda60a603d60cc35e4697c36e751cca411e6bb), [`003866c4c93e893edb7a5e89b519fc8879b370c0`](https://github.com/vercel/vercel/commit/003866c4c93e893edb7a5e89b519fc8879b370c0)]:
  - @vercel/remix-builder@5.1.0
  - @vercel/build-utils@9.1.0
  - @vercel/node@5.0.3
  - @vercel/python@4.7.1
  - @vercel/next@4.4.3
  - @vercel/ruby@2.2.0
  - @vercel/static-build@2.5.42

## 39.3.0

### Minor Changes

- [cli] add compile cache to improve startup performance ([#12783](https://github.com/vercel/vercel/pull/12783))

### Patch Changes

- [cli] standardizes uses of confirm on confirm.ts ([#12834](https://github.com/vercel/vercel/pull/12834))

- [cli] sort imports in build/index.ts ([#12833](https://github.com/vercel/vercel/pull/12833))

- Updated dependencies [[`5fea2c49103adf6f7153f04378bff6f571375b0e`](https://github.com/vercel/vercel/commit/5fea2c49103adf6f7153f04378bff6f571375b0e)]:
  - @vercel/python@4.7.0

## 39.2.6

### Patch Changes

- [cli] centralize printError import location ([#12823](https://github.com/vercel/vercel/pull/12823))

- [cli] remove double export of printError by moving printError to error.ts ([#12824](https://github.com/vercel/vercel/pull/12824))

- [cli] consolidate error constructors ([#12825](https://github.com/vercel/vercel/pull/12825))

- [cli] rename handleError to printError and remove default ([#12821](https://github.com/vercel/vercel/pull/12821))

## 39.2.5

### Patch Changes

- [cli] update handleError to use output utilities ([#12817](https://github.com/vercel/vercel/pull/12817))

- Fix bug where when page doesn't postpone it still generates a correct fallback ([#12811](https://github.com/vercel/vercel/pull/12811))

- Updated dependencies [[`4cb6143887f36060e9e4fa5866aa97a6af25b6ae`](https://github.com/vercel/vercel/commit/4cb6143887f36060e9e4fa5866aa97a6af25b6ae), [`e570a1660c2b18a41d8c3985e645a175a44a5ea4`](https://github.com/vercel/vercel/commit/e570a1660c2b18a41d8c3985e645a175a44a5ea4), [`2a59669c70b65fd01f755c8fd646e08619ebee3d`](https://github.com/vercel/vercel/commit/2a59669c70b65fd01f755c8fd646e08619ebee3d), [`9d6fb57d5659f1b8d38fea5ff3d54f8efb8bc5f4`](https://github.com/vercel/vercel/commit/9d6fb57d5659f1b8d38fea5ff3d54f8efb8bc5f4)]:
  - @vercel/redwood@2.1.12
  - @vercel/remix-builder@5.0.2
  - @vercel/next@4.4.2
  - @vercel/node@5.0.2
  - @vercel/static-build@2.5.41
  - @vercel/build-utils@9.0.1
  - @vercel/hydrogen@1.0.11

## 39.2.4

### Patch Changes

- Added root params support for pages powered by partial prerendering ([#12813](https://github.com/vercel/vercel/pull/12813))

- Update `@vercel/fun` to v1.1.2 ([#12813](https://github.com/vercel/vercel/pull/12813))

- Update "follow-redirects" to v1.15.9 to avoid security vulnerability report ([#12813](https://github.com/vercel/vercel/pull/12813))

- [deploy] make deploy --target case sensitive ([#12813](https://github.com/vercel/vercel/pull/12813))

- add support for `images.qualities` ([#12813](https://github.com/vercel/vercel/pull/12813))

- Updated dependencies [[`e6b0343585cc3cdf02467fd3264b1f57b2ffb0da`](https://github.com/vercel/vercel/commit/e6b0343585cc3cdf02467fd3264b1f57b2ffb0da), [`e6b0343585cc3cdf02467fd3264b1f57b2ffb0da`](https://github.com/vercel/vercel/commit/e6b0343585cc3cdf02467fd3264b1f57b2ffb0da), [`e6b0343585cc3cdf02467fd3264b1f57b2ffb0da`](https://github.com/vercel/vercel/commit/e6b0343585cc3cdf02467fd3264b1f57b2ffb0da), [`e6b0343585cc3cdf02467fd3264b1f57b2ffb0da`](https://github.com/vercel/vercel/commit/e6b0343585cc3cdf02467fd3264b1f57b2ffb0da), [`e6b0343585cc3cdf02467fd3264b1f57b2ffb0da`](https://github.com/vercel/vercel/commit/e6b0343585cc3cdf02467fd3264b1f57b2ffb0da), [`e6b0343585cc3cdf02467fd3264b1f57b2ffb0da`](https://github.com/vercel/vercel/commit/e6b0343585cc3cdf02467fd3264b1f57b2ffb0da), [`e6b0343585cc3cdf02467fd3264b1f57b2ffb0da`](https://github.com/vercel/vercel/commit/e6b0343585cc3cdf02467fd3264b1f57b2ffb0da)]:
  - @vercel/next@4.4.1
  - @vercel/static-build@2.5.40
  - @vercel/build-utils@9.0.0
  - @vercel/hydrogen@1.0.10
  - @vercel/redwood@2.1.11
  - @vercel/remix-builder@5.0.1
  - @vercel/python@4.6.0
  - @vercel/node@5.0.1

## 39.2.3

### Patch Changes

- Updated dependencies [[`c077e05d5e6591c553e53c047a981e97ecc1c30b`](https://github.com/vercel/vercel/commit/c077e05d5e6591c553e53c047a981e97ecc1c30b)]:
  - @vercel/remix-builder@5.0.0

## 39.2.2

### Patch Changes

- Updated dependencies [[`f031084df97745754da800a8c23a29ae2d58e1e8`](https://github.com/vercel/vercel/commit/f031084df97745754da800a8c23a29ae2d58e1e8)]:
  - @vercel/node@5.0.0
  - @vercel/remix-builder@4.0.0
  - @vercel/redwood@2.1.10
  - @vercel/static-build@2.5.39

## 39.2.1

### Patch Changes

- Fix hanging command when `spawn()` fails during CLI extension invocation ([#12735](https://github.com/vercel/vercel/pull/12735))

- Update to v2 endpoints for fetching integrations and installations ([#12721](https://github.com/vercel/vercel/pull/12721))

- Bug fix: new integrations using protocols for storage category can be created via the CLI wizard ([#12733](https://github.com/vercel/vercel/pull/12733))

- [cli] expand cache boundary ([#12726](https://github.com/vercel/vercel/pull/12726))

- bump cookie and sentry/node ([#12739](https://github.com/vercel/vercel/pull/12739))

- Updated dependencies [[`7c3114ff8a1bdf0933c008a83e46c3d8f6dfcf7d`](https://github.com/vercel/vercel/commit/7c3114ff8a1bdf0933c008a83e46c3d8f6dfcf7d), [`0c4ce9cfbf0c6d3108656584d56fa501e3efe15e`](https://github.com/vercel/vercel/commit/0c4ce9cfbf0c6d3108656584d56fa501e3efe15e), [`bcb9fbe059a017cf78ed2d7b15991d704beb4cf8`](https://github.com/vercel/vercel/commit/bcb9fbe059a017cf78ed2d7b15991d704beb4cf8)]:
  - @vercel/build-utils@8.8.0
  - @vercel/node@4.0.0
  - @vercel/remix-builder@3.0.0
  - @vercel/static-build@2.5.38
  - @vercel/redwood@2.1.9

## 39.2.0

### Minor Changes

- Prefer --archive=tgz-split over VERCEL_SPLIT_ARCHIVE ([#12718](https://github.com/vercel/vercel/pull/12718))

### Patch Changes

- update express even more ([#12703](https://github.com/vercel/vercel/pull/12703))

- Updated dependencies [[`318b5dc77157fa0f6942296407e97251197467fa`](https://github.com/vercel/vercel/commit/318b5dc77157fa0f6942296407e97251197467fa), [`a35f77e5dddc4faa6c4492b2b3c6971e7200749e`](https://github.com/vercel/vercel/commit/a35f77e5dddc4faa6c4492b2b3c6971e7200749e)]:
  - @vercel/node@3.2.29
  - @vercel/build-utils@8.7.0
  - @vercel/static-build@2.5.37

## 39.1.3

### Patch Changes

- Normalize POSIX paths in `filePathMap` for `vc build` ([#12666](https://github.com/vercel/vercel/pull/12666))

- [cli] add eslint prefer-const rule and fixes ([#12654](https://github.com/vercel/vercel/pull/12654))

- update "ip" to resolve vulnerability report ([#12687](https://github.com/vercel/vercel/pull/12687))

- [cli] bump express version ([#12689](https://github.com/vercel/vercel/pull/12689))

- Updated dependencies [[`37a806737cf030befd2eaefcf11d573a133ff9dc`](https://github.com/vercel/vercel/commit/37a806737cf030befd2eaefcf11d573a133ff9dc)]:
  - @vercel/node@3.2.28

## 39.1.2

### Patch Changes

- Use `client.stdout` when printing table for `vc cert issue` ([#12655](https://github.com/vercel/vercel/pull/12655))

- [cli] Explicitly route to `vercel set` subcommand ([#12641](https://github.com/vercel/vercel/pull/12641))

- [cli] refactor `vercel git` to use getSubcommand() utility function ([#12642](https://github.com/vercel/vercel/pull/12642))

- Suggest archive flag during specific failed deployment errors ([#12636](https://github.com/vercel/vercel/pull/12636))

- Ensure `teamId` metric is sent when `--token` option is used ([#12663](https://github.com/vercel/vercel/pull/12663))

- Updated dependencies [[`d5474ec05886abfb2fc5dd69c54072a7c34498b5`](https://github.com/vercel/vercel/commit/d5474ec05886abfb2fc5dd69c54072a7c34498b5), [`ef2a4aa0c1c62299d059f9abc2d56e94ac0158a2`](https://github.com/vercel/vercel/commit/ef2a4aa0c1c62299d059f9abc2d56e94ac0158a2)]:
  - @vercel/build-utils@8.6.0
  - @vercel/next@4.4.0
  - @vercel/node@3.2.27
  - @vercel/static-build@2.5.36

## 39.1.1

### Patch Changes

- Remove unused error handling code ([#12619](https://github.com/vercel/vercel/pull/12619))

- Gracefully report error in `vercel link --repo` when a new Project fails to be created ([#12616](https://github.com/vercel/vercel/pull/12616))

- Updated dependencies [[`a97f3f13ea3f27fd143e7692544bbd4919771a7a`](https://github.com/vercel/vercel/commit/a97f3f13ea3f27fd143e7692544bbd4919771a7a)]:
  - @vercel/build-utils@8.5.0
  - @vercel/node@3.2.26
  - @vercel/static-build@2.5.35

## 39.1.0

### Minor Changes

- Run framework detection locally when setting up a new Project ([#12609](https://github.com/vercel/vercel/pull/12609))

- [cli] Swap out custom CI code for `ci-info` package ([#12569](https://github.com/vercel/vercel/pull/12569))

### Patch Changes

- [cli] bump chokidar to v4 ([#12613](https://github.com/vercel/vercel/pull/12613))

- Updated dependencies [[`27eaa58a73634c6d8a2602e10b6109349d36bc89`](https://github.com/vercel/vercel/commit/27eaa58a73634c6d8a2602e10b6109349d36bc89)]:
  - @vercel/next@4.3.21

## 39.0.5

### Patch Changes

- Updated dependencies [[`3c69318aa97864752b3019ce63393904d76f6855`](https://github.com/vercel/vercel/commit/3c69318aa97864752b3019ce63393904d76f6855)]:
  - @vercel/python@4.5.1

## 39.0.4

### Patch Changes

- Fix file uploading in `vc deploy` when `sourceFilesOutsideRootDirectory` setting is `false` ([#12608](https://github.com/vercel/vercel/pull/12608))

- Updated dependencies [[`56f525724428856f717b4f3fb12fd45b98f7f561`](https://github.com/vercel/vercel/commit/56f525724428856f717b4f3fb12fd45b98f7f561)]:
  - @vercel/go@3.2.1
  - @vercel/node@3.2.25
  - @vercel/remix-builder@2.2.14

## 39.0.3

### Patch Changes

- [cli] fix minor issues vercel promote ([#12593](https://github.com/vercel/vercel/pull/12593))

- [cli] fix minor issues vercel list ([#12595](https://github.com/vercel/vercel/pull/12595))

- Prevent confirmation prompt for `vercel disconnect --yes` ([#12589](https://github.com/vercel/vercel/pull/12589))

- Ensure --debug mode doesn't cause telemetry send process to hang ([#12602](https://github.com/vercel/vercel/pull/12602))

- [cli] fix minor issues vercel help ([#12597](https://github.com/vercel/vercel/pull/12597))

- [cli] fix minor issues vercel remove ([#12588](https://github.com/vercel/vercel/pull/12588))

- [cli] fix minor issues vercel init ([#12596](https://github.com/vercel/vercel/pull/12596))

- Fix framework detection for `vc deploy` when using `--archive` and/or ([#12598](https://github.com/vercel/vercel/pull/12598))
  `--prebuilt`

- Invoke the telemetry flush command with telemetry disabled ([#12583](https://github.com/vercel/vercel/pull/12583))

- [cli] fix minor issues vercel logout ([#12594](https://github.com/vercel/vercel/pull/12594))

- Updated dependencies [[`b5f4b14d5a5784dd63a0a640e7ec97bd4c09eb63`](https://github.com/vercel/vercel/commit/b5f4b14d5a5784dd63a0a640e7ec97bd4c09eb63), [`da13575953486d6dabecec3c81eae12b03d595ec`](https://github.com/vercel/vercel/commit/da13575953486d6dabecec3c81eae12b03d595ec)]:
  - @vercel/python@4.5.0
  - @vercel/next@4.3.20

## 39.0.2

### Patch Changes

- [cli] disable telemetry first run message if VERCEL_TELEMETRY_DISABLED is set ([#12584](https://github.com/vercel/vercel/pull/12584))

- [cli] use string literal in telemetry status ([#12582](https://github.com/vercel/vercel/pull/12582))

## 39.0.1

### Patch Changes

- Updated dependencies [[`0b531f711bac986053bf7ad9b5c316375f1c9bf3`](https://github.com/vercel/vercel/commit/0b531f711bac986053bf7ad9b5c316375f1c9bf3)]:
  - @vercel/python@4.4.1

## 39.0.0

### Major Changes

- Vercel CLI now Collects Telemetry Data ([#12555](https://github.com/vercel/vercel/pull/12555))

  The Vercel CLI collects telemetry data about general usage.

  Telemetry allows Vercel to accurately gauge Vercel CLI feature usage, pain points, and customization across all customers. This data enables us to better tailor the Vercel CLI to our customers’ needs, support its continued growth relevance, and optimal developer experience, as well as verify if improvements are enhancing the baseline performance of all applications.

  Participation in this program is optional, and you may opt-out if you would prefer not to share any telemetry information with Vercel.

  Learn more about Vercel CLI Telemetry at https://vercel.com/docs/cli/about-telemetry.

### Patch Changes

- Make tests type-checked ([#12525](https://github.com/vercel/vercel/pull/12525))

- Consistency fixes for subcommand `--help` output ([#12573](https://github.com/vercel/vercel/pull/12573))

## 38.0.0

### Major Changes

- Migrate `vercel certs` subcommands to their own command specifications ([#12463](https://github.com/vercel/vercel/pull/12463))

- Migrate `vercel dns` subcommands to their own command specifications ([#12464](https://github.com/vercel/vercel/pull/12464))

- Migrate `vercel alias` subcommands to their own command specifications ([#12458](https://github.com/vercel/vercel/pull/12458))

- Migrate `vercel projects` subcommands to their own command specifications ([#12518](https://github.com/vercel/vercel/pull/12518))

- Migrate `vercel env` subcommands to their own command specifications ([#12476](https://github.com/vercel/vercel/pull/12476))

- Migrate `vercel domains` subcommands to their own command specifications ([#12526](https://github.com/vercel/vercel/pull/12526))

- Migrate `vercel git` subcommands to their own command specifications ([#12524](https://github.com/vercel/vercel/pull/12524))

- Migrate `vercel teams` subcommands to their own command specifications ([#12496](https://github.com/vercel/vercel/pull/12496))

### Minor Changes

- Migrate `vercel promote` subcommands to their own command specifications ([#12480](https://github.com/vercel/vercel/pull/12480))

- [cli] add telemetry for `vercel teams switch` ([#12493](https://github.com/vercel/vercel/pull/12493))

- Support `multiple: true` for variadic arguments in Command spec ([#12515](https://github.com/vercel/vercel/pull/12515))

- Migrate `vercel rollback` subcommands to their own command specifications ([#12519](https://github.com/vercel/vercel/pull/12519))

- [cli] add telemetry for --help flag ([#12430](https://github.com/vercel/vercel/pull/12430))

- Adds "--target" as a new option for the "redeploy" command. ([#12523](https://github.com/vercel/vercel/pull/12523))

- Add strongly typed `subcommands` for Telemetry methods based on command specification ([#12446](https://github.com/vercel/vercel/pull/12446))

- Migrate `vercel telemetry` subcommands to their own command specifications ([#12460](https://github.com/vercel/vercel/pull/12460))

- Migrate `vercel target` subcommands to their own command specifications ([#12477](https://github.com/vercel/vercel/pull/12477))

- [cli] standardize `vercel teams` subcommand routing ([#12473](https://github.com/vercel/vercel/pull/12473))

### Patch Changes

- Don't print empty "Options" section in `--help` output (after filtering) ([#12479](https://github.com/vercel/vercel/pull/12479))

- [cli] integration resource was always redacted simplify method ([#12547](https://github.com/vercel/vercel/pull/12547))

- [cli] minor fixes in vercel target ([#12510](https://github.com/vercel/vercel/pull/12510))

- Show `vercel telemetry` subcommand help output ([#12487](https://github.com/vercel/vercel/pull/12487))

- [cli] tidy up command config structure `vercel alias` ([#12438](https://github.com/vercel/vercel/pull/12438))

- [cli] Use `getAliases` helper in `vercel certs` ([#12489](https://github.com/vercel/vercel/pull/12489))

- [cli] separately track integration-resource command ([#12543](https://github.com/vercel/vercel/pull/12543))

- [cli] use getAliases helper in vercel env ([#12491](https://github.com/vercel/vercel/pull/12491))

- Don't print empty "Examples" section in `--help` output ([#12475](https://github.com/vercel/vercel/pull/12475))

- [cli] create standard method for redacted targets ([#12544](https://github.com/vercel/vercel/pull/12544))

- [cli] redacting regions until we determine method to get list ([#12553](https://github.com/vercel/vercel/pull/12553))

- [cli] use getAliases helper in vercel integration-resource ([#12505](https://github.com/vercel/vercel/pull/12505))

- [cli] redact dns records outside allowed types ([#12548](https://github.com/vercel/vercel/pull/12548))

- [cli] remove trackCommandError method - unused ([#12546](https://github.com/vercel/vercel/pull/12546))

- [cli] derive `vercel alias` subcommand config from subcommand structs ([#12474](https://github.com/vercel/vercel/pull/12474))

- [cli] use getAliases in vercel telemetry ([#12509](https://github.com/vercel/vercel/pull/12509))

- [cli] use getAliases helper in vercel integration ([#12504](https://github.com/vercel/vercel/pull/12504))

- [cli] fix minor issues vercel pull ([#12512](https://github.com/vercel/vercel/pull/12512))

- [cli] use getAliases in vercel target ([#12508](https://github.com/vercel/vercel/pull/12508))

- Stabilize Chained Prerenders ([#12507](https://github.com/vercel/vercel/pull/12507))

- [cli] use subcommandOriginal in telemetry ([#12549](https://github.com/vercel/vercel/pull/12549))

- [cli] fix minor issues vercel project ([#12528](https://github.com/vercel/vercel/pull/12528))

- Add telemetry to teams list options ([#12440](https://github.com/vercel/vercel/pull/12440))

- Misc adjustments for `vercel bisect --help` ([#12478](https://github.com/vercel/vercel/pull/12478))

- [cli] redact Extensions ([#12542](https://github.com/vercel/vercel/pull/12542))

- fix small issues in telemetry and whoami ([#12468](https://github.com/vercel/vercel/pull/12468))

- Make `command` be an implied argument when `subcommands` array is defined ([#12456](https://github.com/vercel/vercel/pull/12456))

- [cli] derive Map of aliases from Command structs ([#12472](https://github.com/vercel/vercel/pull/12472))

- [cli] Add aliases field to Command ([#12462](https://github.com/vercel/vercel/pull/12462))

- Include "integration" command name in synopsis line in `vercel integration <subcommand> --help` output ([#12470](https://github.com/vercel/vercel/pull/12470))

- Consistent help output for `--next` option ([#12481](https://github.com/vercel/vercel/pull/12481))

- Fix `vercel integration-resource` subcommand help ([#12531](https://github.com/vercel/vercel/pull/12531))

- Consistent help output for `--limit` option ([#12482](https://github.com/vercel/vercel/pull/12482))

- [cli] rename getAliases helper to nonconflicting name ([#12516](https://github.com/vercel/vercel/pull/12516))

- [cli] redact unknown archive formats ([#12550](https://github.com/vercel/vercel/pull/12550))

- [cli] use getAliases helper in vercel dns ([#12490](https://github.com/vercel/vercel/pull/12490))

- [cli] move scope fetching closer to where its used in `vc bisect` ([#12439](https://github.com/vercel/vercel/pull/12439))

- [cli] redact output mode in telemetry method ([#12545](https://github.com/vercel/vercel/pull/12545))

- [cli] use subcommandOriginal for help telemetry ([#12552](https://github.com/vercel/vercel/pull/12552))

- [cli] fix minor issues vercel alias ([#12539](https://github.com/vercel/vercel/pull/12539))

- Fix certs issue to allow domain without subdomain ([#12532](https://github.com/vercel/vercel/pull/12532))

- Updated dependencies [[`03f02e4ae9d3e9c198584acba4231e763d9eb353`](https://github.com/vercel/vercel/commit/03f02e4ae9d3e9c198584acba4231e763d9eb353), [`736f322093ebbb31d576609467d80d89ba9dc250`](https://github.com/vercel/vercel/commit/736f322093ebbb31d576609467d80d89ba9dc250), [`80c8ec3634170c1566a5ce62acf560a9d1926d60`](https://github.com/vercel/vercel/commit/80c8ec3634170c1566a5ce62acf560a9d1926d60)]:
  - @vercel/next@4.3.19
  - @vercel/python@4.4.0

## 37.14.0

### Minor Changes

- Strongly type `TelemetryClient` subclasses against command specification ([#12426](https://github.com/vercel/vercel/pull/12426))

- Adds `vercel integration remove` to uninstall Marketplace integrations from the current team ([#12291](https://github.com/vercel/vercel/pull/12291))
  Adds `vercel integration-resource disconnect` to disconnect Marketplace integration resources from projects
  Adds `vercel integration-resource remove` to delete Marketplace integration resources

### Patch Changes

- [cli] Make all metrics tracking methods on the store require arguments ([#12422](https://github.com/vercel/vercel/pull/12422))

- Support allowHeader from Next.js for filtering request headers during revalidation ([#12420](https://github.com/vercel/vercel/pull/12420))

- [cli] don't track unreachable condition ([#12419](https://github.com/vercel/vercel/pull/12419))

- Updated dependencies [[`5a6605bbd99c3b4c3f06fc315dd3978fe7801d00`](https://github.com/vercel/vercel/commit/5a6605bbd99c3b4c3f06fc315dd3978fe7801d00)]:
  - @vercel/build-utils@8.4.12
  - @vercel/next@4.3.18
  - @vercel/node@3.2.24
  - @vercel/static-build@2.5.34

## 37.13.0

### Minor Changes

- Add telemetry for `vercel logs` ([#12386](https://github.com/vercel/vercel/pull/12386))

- Add telemetry for `vercel env pull` ([#12368](https://github.com/vercel/vercel/pull/12368))

- add telemetry for `vercel env rm` ([#12384](https://github.com/vercel/vercel/pull/12384))

- [cli] add subcommand tracking for `dns` group ([#12375](https://github.com/vercel/vercel/pull/12375))

- [cli] add telemetry for `vercel certs ls` ([#12383](https://github.com/vercel/vercel/pull/12383))

- [cli] add telemetry tracking to vercel inspect ([#12367](https://github.com/vercel/vercel/pull/12367))

- Add telemetry for `vercel certs remove` ([#12394](https://github.com/vercel/vercel/pull/12394))

- Add telemetry for `vercel integration list` ([#12404](https://github.com/vercel/vercel/pull/12404))

- add telemetry tracking to `env add` ([#12357](https://github.com/vercel/vercel/pull/12357))

- track standard environments in `vc env add` ([#12385](https://github.com/vercel/vercel/pull/12385))

- [cli] add telemetry for `vercel target ls` ([#12352](https://github.com/vercel/vercel/pull/12352))

- [cli] add telemetry tracking for `vercel domains ls` ([#12400](https://github.com/vercel/vercel/pull/12400))

- [cli] add `VERCEL_ENV` and `VERCEL` to process to simulate runtime ([#12358](https://github.com/vercel/vercel/pull/12358))

- Add telemetry for `vercel domains move` ([#12411](https://github.com/vercel/vercel/pull/12411))

- [cli] add telemetry tracking to `git connect` and `git disconnect` ([#12373](https://github.com/vercel/vercel/pull/12373))

- Add telemetry to `vercel domains buy` ([#12413](https://github.com/vercel/vercel/pull/12413))

- [cli] add telemetry tracking to `project list` ([#12339](https://github.com/vercel/vercel/pull/12339))

- Add telemetry for `vercel domains add` ([#12409](https://github.com/vercel/vercel/pull/12409))

- Add telemetry to `vercel domains rm` ([#12410](https://github.com/vercel/vercel/pull/12410))

- Add telemetry for `vercel list` ([#12364](https://github.com/vercel/vercel/pull/12364))

- [cli] add subcommand tracking for `integration` group ([#12377](https://github.com/vercel/vercel/pull/12377))

- Add telemetry for `vercel certs add` ([#12391](https://github.com/vercel/vercel/pull/12391))

- [cli] add subcommand tracking for `domains` group ([#12374](https://github.com/vercel/vercel/pull/12374))

- [cli] add telemetry tracking to `project add` ([#12340](https://github.com/vercel/vercel/pull/12340))

- Add telemetry for `vercel integration open` ([#12408](https://github.com/vercel/vercel/pull/12408))

- Add telemetry for `vercel init` ([#12371](https://github.com/vercel/vercel/pull/12371))

- [cli] add subcommand tracking for `integration` group ([#12377](https://github.com/vercel/vercel/pull/12377))

- [cli] add telemetry tracking for `vercel dns import` ([#12379](https://github.com/vercel/vercel/pull/12379))

- [cli] add telemetry for `vercel dns ls` ([#12380](https://github.com/vercel/vercel/pull/12380))

- Add telemetry for `vercel env ls` ([#12392](https://github.com/vercel/vercel/pull/12392))

- Add telemetry for `vercel bisect` ([#12362](https://github.com/vercel/vercel/pull/12362))

- [cli] add telemetry for `vercel dns remove` ([#12381](https://github.com/vercel/vercel/pull/12381))

- Add telemetry for `vercel integration add` ([#12406](https://github.com/vercel/vercel/pull/12406))

- [cli] add telemetry tracking for vercel dev invocations ([#12349](https://github.com/vercel/vercel/pull/12349))

- [cli] add subcommand tracking for `certs` group ([#12376](https://github.com/vercel/vercel/pull/12376))

- [cli] add telemetry for `vercel redeploy` ([#12353](https://github.com/vercel/vercel/pull/12353))

- [cli] add telemetry for `vercel domains inspect` ([#12407](https://github.com/vercel/vercel/pull/12407))

- Add telemetry for `vercel certs issue` ([#12401](https://github.com/vercel/vercel/pull/12401))

- Add telemetry for `vercel link` ([#12360](https://github.com/vercel/vercel/pull/12360))

### Patch Changes

- Remove stray file ([#12363](https://github.com/vercel/vercel/pull/12363))

- add metrics to dns add ([#12414](https://github.com/vercel/vercel/pull/12414))

- Add telemetry to the `teams` subcommands. Telemetry collection is not currently enabled and when it is, will be a major version bump for the CLI. ([#12346](https://github.com/vercel/vercel/pull/12346))

- add telemetry to `vc pull` ([#12387](https://github.com/vercel/vercel/pull/12387))

- [cli] refactor Output usage ([#12305](https://github.com/vercel/vercel/pull/12305))

- extract pull invocation from build ([#12372](https://github.com/vercel/vercel/pull/12372))

- extract vc pull logic from entrypoint ([#12378](https://github.com/vercel/vercel/pull/12378))

- Updated dependencies [[`13bb443f2b0791c7bd402447fcb540cffd0b6eae`](https://github.com/vercel/vercel/commit/13bb443f2b0791c7bd402447fcb540cffd0b6eae)]:
  - @vercel/remix-builder@2.2.13

## 37.12.1

### Patch Changes

- - Appropriately handle hidden properties in `vercel install` flows ([#12336](https://github.com/vercel/vercel/pull/12336))
  - Treat complex expressions during `vercel install` flows as unsupported

## 37.12.0

### Minor Changes

- [cli] track team id ([#12312](https://github.com/vercel/vercel/pull/12312))

- [cli] add telemetry tracking to `project rm` ([#12326](https://github.com/vercel/vercel/pull/12326))

### Patch Changes

- [cli] add telemetry tracking to `alias rm` ([#12320](https://github.com/vercel/vercel/pull/12320))

- [cli] add telemetry to "remove" command ([#12315](https://github.com/vercel/vercel/pull/12315))

- Fix caching issue with prerenders while Partial Prerendering is enabled ([#12325](https://github.com/vercel/vercel/pull/12325))

- Revert disabling generation of route shells ([#12323](https://github.com/vercel/vercel/pull/12323))

- Silence `punycode` deprecation warning ([#12306](https://github.com/vercel/vercel/pull/12306))

- [cli] fix typo ([#12317](https://github.com/vercel/vercel/pull/12317))

- Updated dependencies [[`b0728d1f6a378f15d32a5416a4a09ad0301f06f5`](https://github.com/vercel/vercel/commit/b0728d1f6a378f15d32a5416a4a09ad0301f06f5), [`78e60bf3acd17c446486059f15a99cca99f1c4dc`](https://github.com/vercel/vercel/commit/78e60bf3acd17c446486059f15a99cca99f1c4dc)]:
  - @vercel/next@4.3.17

## 37.11.0

### Minor Changes

- [cli] Add default team id for logged out users ([#12310](https://github.com/vercel/vercel/pull/12310))

- [cli] add telemetry for `vercel promote` ([#12304](https://github.com/vercel/vercel/pull/12304))

- [cli] add remaining root command tracking ([#12301](https://github.com/vercel/vercel/pull/12301))

### Patch Changes

- [cli] Add tracking for cli extensions ([#12302](https://github.com/vercel/vercel/pull/12302))

- [cli] remove duplicate global option ([#12303](https://github.com/vercel/vercel/pull/12303))

- [cli] separately track if deploy is done by default ([#12296](https://github.com/vercel/vercel/pull/12296))

- [cli] Add tracking for most global flags and options ([#12300](https://github.com/vercel/vercel/pull/12300))

- [cli] update option tracking to be prefixed appropriately ([#12288](https://github.com/vercel/vercel/pull/12288))

## 37.10.0

### Minor Changes

- Add telemetry for `vercel alias set` ([#12292](https://github.com/vercel/vercel/pull/12292))

### Patch Changes

- Collect telemetry for `vc telemetry status` and `vc telemetry enable`. Telemetry collection is not currently enabled and when it is, will be a major version bump for the CLI. ([#12273](https://github.com/vercel/vercel/pull/12273))

- [cli] Use centralized value for [REDACTED] ([#12295](https://github.com/vercel/vercel/pull/12295))

- Add telemetry to the build command. Telemetry collection is not currently enabled and when it is, will be a major version bump for the CLI. ([#12293](https://github.com/vercel/vercel/pull/12293))

## 37.9.0

### Minor Changes

- [cli] Add telemetry for `vercel logout` ([#12289](https://github.com/vercel/vercel/pull/12289))

- [cli] add telemetry for vercel rollback ([#12287](https://github.com/vercel/vercel/pull/12287))

### Patch Changes

- [cli] Add telemetry for `vercel teams invite email1, email2` ([#12276](https://github.com/vercel/vercel/pull/12276))

- Collect telemetry for `vc whoami`. Telemetry collection is not currently enabled and when it is, will be a major version bump for the CLI. ([#12271](https://github.com/vercel/vercel/pull/12271))

- Partial Prerendering Fallback Shells now respect the revalidate config and now do not produce route shells on-demand. ([#12268](https://github.com/vercel/vercel/pull/12268))

- Add telemetry to the deploy command. Telemetry collection is not currently enabled and when it is, will be a major version bump for the CLI. ([#12269](https://github.com/vercel/vercel/pull/12269))

- Updated dependencies [[`b4aa388c78d6b682c0f1dff38a2a48258e56ff50`](https://github.com/vercel/vercel/commit/b4aa388c78d6b682c0f1dff38a2a48258e56ff50), [`9f797261eabd45d492fdfc198dfd4be33e397582`](https://github.com/vercel/vercel/commit/9f797261eabd45d492fdfc198dfd4be33e397582)]:
  - @vercel/next@4.3.16

## 37.8.0

### Minor Changes

- Enable viewing a list of team's Marketplace resources via the `vc integration list` command (with the alternative alias `vc integration ls` and basic filtering `--current-project` and `--integration [integration-slug]`) ([#12251](https://github.com/vercel/vercel/pull/12251))

### Patch Changes

- Updated dependencies [[`d01c6b98d6f5f2718b69edec71b4aec40822bfe6`](https://github.com/vercel/vercel/commit/d01c6b98d6f5f2718b69edec71b4aec40822bfe6), [`3a2c2529c642cc2efc11d08a18f2da2ff423b15f`](https://github.com/vercel/vercel/commit/3a2c2529c642cc2efc11d08a18f2da2ff423b15f)]:
  - @vercel/build-utils@8.4.11
  - @vercel/static-build@2.5.33
  - @vercel/hydrogen@1.0.9
  - @vercel/redwood@2.1.8
  - @vercel/remix-builder@2.2.12
  - @vercel/next@4.3.15
  - @vercel/node@3.2.23

## 37.7.1

### Patch Changes

- [cli] remove extraneous `--yes` option from docs ([#12256](https://github.com/vercel/vercel/pull/12256))

- Updated dependencies [[`6bc94805af7550967ca675194b5b956284da8797`](https://github.com/vercel/vercel/commit/6bc94805af7550967ca675194b5b956284da8797), [`fac89652a412d21b70c015db0863bc89cb45c453`](https://github.com/vercel/vercel/commit/fac89652a412d21b70c015db0863bc89cb45c453)]:
  - @vercel/build-utils@8.4.10
  - @vercel/go@3.2.0
  - @vercel/node@3.2.22
  - @vercel/static-build@2.5.32

## 37.7.0

### Minor Changes

- Enable direct access to marketplace integration dashboards via `vc integration open [integration]` command ([#12233](https://github.com/vercel/vercel/pull/12233))

- [cli] remove deprecated `certs renew` command ([#12248](https://github.com/vercel/vercel/pull/12248))

### Patch Changes

- [cli] track invocation of `vercel alias *` ([#12250](https://github.com/vercel/vercel/pull/12250))

- [tests] skip flakey gatsby test ([#12244](https://github.com/vercel/vercel/pull/12244))

- Updated dependencies [[`dfad4af5c65a565e0afe28731d3918d03d5085b2`](https://github.com/vercel/vercel/commit/dfad4af5c65a565e0afe28731d3918d03d5085b2)]:
  - @vercel/build-utils@8.4.9
  - @vercel/node@3.2.21
  - @vercel/static-build@2.5.31

## 37.6.3

### Patch Changes

- Updated dependencies [[`226028a8f205a4f795ce8dfdeffc0265cca8d9e2`](https://github.com/vercel/vercel/commit/226028a8f205a4f795ce8dfdeffc0265cca8d9e2)]:
  - @vercel/build-utils@8.4.8
  - @vercel/hydrogen@1.0.8
  - @vercel/next@4.3.14
  - @vercel/redwood@2.1.7
  - @vercel/remix-builder@2.2.11
  - @vercel/static-build@2.5.30
  - @vercel/node@3.2.20

## 37.6.2

### Patch Changes

- [cli] Remove documented `--next` option from `target ls` ([#12221](https://github.com/vercel/vercel/pull/12221))

- [cli] Add tracking event for Vercel CLI version ([#12212](https://github.com/vercel/vercel/pull/12212))

- [cli] Don't send telemetry if debugging ([#12228](https://github.com/vercel/vercel/pull/12228))

- [cli] set telemetry enabled to false with VERCEL_TELEMETRY_DISABLED ([#12229](https://github.com/vercel/vercel/pull/12229))

- [cli] use `ms` for timeout values ([#12220](https://github.com/vercel/vercel/pull/12220))

- Add tracking events for platform, arch, and cpu_count. ([#12190](https://github.com/vercel/vercel/pull/12190))

- Add support for telemetry debugging via VERCEL_TELEMETRY_DEBUG. Telemetry collection is not currently enabled and when it is, will be a major version bump for the CLI. ([#12209](https://github.com/vercel/vercel/pull/12209))

- [cli] Remove incorrect --output docs for `vercel certs` ([#12230](https://github.com/vercel/vercel/pull/12230))

- Updated dependencies [[`a6227a56d7feec77b5355d2cd5fc07f151021d73`](https://github.com/vercel/vercel/commit/a6227a56d7feec77b5355d2cd5fc07f151021d73), [`e312d610177b28cf1592b18ca85b8d4e088ffc05`](https://github.com/vercel/vercel/commit/e312d610177b28cf1592b18ca85b8d4e088ffc05)]:
  - @vercel/static-build@2.5.29
  - @vercel/build-utils@8.4.7
  - @vercel/hydrogen@1.0.7
  - @vercel/redwood@2.1.6
  - @vercel/remix-builder@2.2.10
  - @vercel/next@4.3.13
  - @vercel/node@3.2.19

## 37.6.1

### Patch Changes

- Add a command for enabling and disabling telemetry. Telemetry collection is not currently enabled and when it is, will be a major version bump for the CLI. ([#12207](https://github.com/vercel/vercel/pull/12207))

- [cli] Remove incorrect `--json` flag on `vercel alias` ([#12198](https://github.com/vercel/vercel/pull/12198))

- Standardize most error output through `output.error` ([#12012](https://github.com/vercel/vercel/pull/12012))

- Replace `psl` with `tldts` for domain parsing ([#12174](https://github.com/vercel/vercel/pull/12174))

- add support for `images.localPatterns` ([#12195](https://github.com/vercel/vercel/pull/12195))

- [cli] add telemetry tracking to `alias ls` ([#12194](https://github.com/vercel/vercel/pull/12194))

- Add support for tracking Continuous Integration vendors with telemetry ([#12180](https://github.com/vercel/vercel/pull/12180))

- Add session id to events ([#12179](https://github.com/vercel/vercel/pull/12179))

- Updated dependencies [[`5431ffd5de6a572f247e63f737576b4a04884f7b`](https://github.com/vercel/vercel/commit/5431ffd5de6a572f247e63f737576b4a04884f7b)]:
  - @vercel/build-utils@8.4.6
  - @vercel/next@4.3.12
  - @vercel/node@3.2.18
  - @vercel/static-build@2.5.28

## 37.6.0

### Minor Changes

- [cli] remove `textInput` in favor of `input.text` ([#12168](https://github.com/vercel/vercel/pull/12168))

- Add stub telemetry behavior in preparation for use tracking ([#12173](https://github.com/vercel/vercel/pull/12173))

### Patch Changes

- Introduce new chain configuration for Partial Prerendering ([#12117](https://github.com/vercel/vercel/pull/12117))

- [cli] correctly call to create new deployment when promoting preview deployment ([#12178](https://github.com/vercel/vercel/pull/12178))

- Updated dependencies [[`42ae831561365b8254e62cf57f41caca03af4c31`](https://github.com/vercel/vercel/commit/42ae831561365b8254e62cf57f41caca03af4c31), [`62f434a79fe25009e63fcaefda0abe283c590f58`](https://github.com/vercel/vercel/commit/62f434a79fe25009e63fcaefda0abe283c590f58), [`37ec6fa7f5ff313bfdb22570fb33f8b7eff280e6`](https://github.com/vercel/vercel/commit/37ec6fa7f5ff313bfdb22570fb33f8b7eff280e6)]:
  - @vercel/next@4.3.11
  - @vercel/build-utils@8.4.5
  - @vercel/node@3.2.17
  - @vercel/static-build@2.5.27

## 37.5.4

### Patch Changes

- Change error printing to use standard Output methods ([#12010](https://github.com/vercel/vercel/pull/12010))

- Updated dependencies [[`2dab096e952c25521bac2537039ed7ca15675095`](https://github.com/vercel/vercel/commit/2dab096e952c25521bac2537039ed7ca15675095)]:
  - @vercel/build-utils@8.4.4
  - @vercel/node@3.2.16
  - @vercel/static-build@2.5.26

## 37.5.3

### Patch Changes

- Updated dependencies [[`f1904566e5c24919425fc2b6c8c84f25f3478e74`](https://github.com/vercel/vercel/commit/f1904566e5c24919425fc2b6c8c84f25f3478e74)]:
  - @vercel/build-utils@8.4.3
  - @vercel/node@3.2.15
  - @vercel/static-build@2.5.25

## 37.5.2

### Patch Changes

- [cli] Add note about epipebomb ([#12144](https://github.com/vercel/vercel/pull/12144))

## 37.5.1

### Patch Changes

- Updated dependencies [[`f396f72b6bab0acf45522d25ee08c9899afdad40`](https://github.com/vercel/vercel/commit/f396f72b6bab0acf45522d25ee08c9899afdad40)]:
  - @vercel/go@3.1.3

## 37.5.0

### Minor Changes

- Support installing products from Vercel Marketplace via `vc install` ([#12127](https://github.com/vercel/vercel/pull/12127))

### Patch Changes

- [logs] tiny idomatic fixup ([#12094](https://github.com/vercel/vercel/pull/12094))

- [cli] refactor getSubcommand to return original user input ([#12137](https://github.com/vercel/vercel/pull/12137))

- Updated dependencies [[`67839368e71f27c93ca9aa664810ef64de4d4d9c`](https://github.com/vercel/vercel/commit/67839368e71f27c93ca9aa664810ef64de4d4d9c)]:
  - @vercel/remix-builder@2.2.9

## 37.4.2

### Patch Changes

- Updated dependencies [[`8e90f4156`](https://github.com/vercel/vercel/commit/8e90f415663226411ee6f294e30331a95806e53e)]:
  - @vercel/build-utils@8.4.2
  - @vercel/hydrogen@1.0.6
  - @vercel/next@4.3.10
  - @vercel/redwood@2.1.5
  - @vercel/remix-builder@2.2.8
  - @vercel/static-build@2.5.24
  - @vercel/node@3.2.14

## 37.4.1

### Patch Changes

- Fix gitBranch parameter for `vc env add` command ([#12085](https://github.com/vercel/vercel/pull/12085))

- Updated dependencies [[`04e15410f`](https://github.com/vercel/vercel/commit/04e15410f09453c528c133d1432fd8b183c5097c)]:
  - @vercel/build-utils@8.4.1
  - @vercel/hydrogen@1.0.5
  - @vercel/next@4.3.9
  - @vercel/redwood@2.1.4
  - @vercel/remix-builder@2.2.7
  - @vercel/static-build@2.5.23
  - @vercel/node@3.2.13

## 37.4.0

### Minor Changes

- introduce using level to highlight build logs ([#12044](https://github.com/vercel/vercel/pull/12044))

### Patch Changes

- Combine Partial Prerendering lambdas for revalidation and dynamic resumes. ([#12064](https://github.com/vercel/vercel/pull/12064))

- Added support for Partial Fallback Prerendering ([#12036](https://github.com/vercel/vercel/pull/12036))

- Updated dependencies [[`b3540096a`](https://github.com/vercel/vercel/commit/b3540096a39dd8b24b250aa5ad808c8445b5f484), [`49c95b77a`](https://github.com/vercel/vercel/commit/49c95b77a2cea23c6f98c5e084dbe35d081b40bc), [`e7016f9b0`](https://github.com/vercel/vercel/commit/e7016f9b033e88a33a89bf90ae655069f687c72f)]:
  - @vercel/next@4.3.8
  - @vercel/build-utils@8.4.0
  - @vercel/node@3.2.12
  - @vercel/static-build@2.5.22

## 37.3.0

### Minor Changes

- Support custom environments in `vc env rm` ([#12009](https://github.com/vercel/vercel/pull/12009))

### Patch Changes

- Add error for `vc deploy --env` with no value ([#12002](https://github.com/vercel/vercel/pull/12002))

- Updated dependencies [[`40b7ee0d2`](https://github.com/vercel/vercel/commit/40b7ee0d297c212961279639d9c73d4fed2312f8), [`5ab983009`](https://github.com/vercel/vercel/commit/5ab98300958538fac5e154034eacd9267a79dc26), [`78a3be23e`](https://github.com/vercel/vercel/commit/78a3be23edff1e59a09a75a8adc2013a5a53fb1d)]:
  - @vercel/build-utils@8.3.9
  - @vercel/go@3.1.2
  - @vercel/node@3.2.11
  - @vercel/static-build@2.5.21

## 37.2.1

### Patch Changes

- Fixes integration not found error when using `vercel install` ([#12035](https://github.com/vercel/vercel/pull/12035))

## 37.2.0

### Minor Changes

- Add `vc install` and `vc integration add` commands ([#12033](https://github.com/vercel/vercel/pull/12033))

### Patch Changes

- [cli] Remove existing metrics gathering behavior ([#12026](https://github.com/vercel/vercel/pull/12026))

- Remove redundant formatting on a few lines of output ([#12011](https://github.com/vercel/vercel/pull/12011))

- Updated dependencies [[`06337ed0b`](https://github.com/vercel/vercel/commit/06337ed0bb1ab4becd1554642c162c75bdcc91c2), [`2fc9e6d81`](https://github.com/vercel/vercel/commit/2fc9e6d8104a3d6308873ef8dafa27c32f0b97be)]:
  - @vercel/build-utils@8.3.8
  - @vercel/node@3.2.10
  - @vercel/static-build@2.5.20

## 37.1.2

### Patch Changes

- Fix incorrect type for certs challenge-only flag ([#12018](https://github.com/vercel/vercel/pull/12018))

- [vc help] add build command to help/--help ([#12016](https://github.com/vercel/vercel/pull/12016))

## 37.1.1

### Patch Changes

- Updated dependencies [[`c6d469595`](https://github.com/vercel/vercel/commit/c6d469595372d53398c3f2eb35b644a22c56e4f6), [`49aaea41f`](https://github.com/vercel/vercel/commit/49aaea41f1501dec6aa262f04368df5e0c1475b6)]:
  - @vercel/build-utils@8.3.7
  - @vercel/next@4.3.7
  - @vercel/node@3.2.9
  - @vercel/static-build@2.5.19

## 37.1.0

### Minor Changes

- Support Custom Environments in `vercel env add [target]` ([#11994](https://github.com/vercel/vercel/pull/11994))

## 37.0.0

### Major Changes

- Refactor / modernize the `vercel list` command ([#11956](https://github.com/vercel/vercel/pull/11956))

### Minor Changes

- Print the custom environment name in `vc list` ([#11965](https://github.com/vercel/vercel/pull/11965))

- Allow filtering in `vc env ls` with custom environment ([#11984](https://github.com/vercel/vercel/pull/11984))

- Display Deployment Retention Policies in vc ls [project] ([#11676](https://github.com/vercel/vercel/pull/11676))

### Patch Changes

- Prefactor middleware tests to make changes easier ([#11934](https://github.com/vercel/vercel/pull/11934))

- Updated dependencies [[`763db23a3`](https://github.com/vercel/vercel/commit/763db23a3acf1c290f0d45c2501a2c924cbd609d)]:
  - @vercel/remix-builder@2.2.6

## 36.0.0

### Major Changes

- Remove defunct `secrets` command ([#11659](https://github.com/vercel/vercel/pull/11659))

### Patch Changes

- Updated dependencies [[`5680ff988`](https://github.com/vercel/vercel/commit/5680ff98801dec47152f21534ddc15bab6d6ddd7)]:
  - @vercel/remix-builder@2.2.5

## 35.2.4

### Patch Changes

- Some subcommand flags now show correct short flag in help ([#11931](https://github.com/vercel/vercel/pull/11931))

- Display custom environments in `vc env ls` ([#11912](https://github.com/vercel/vercel/pull/11912))

- [cli] alias `dev` pnpm command as `vc` and `vercel` as well ([#11933](https://github.com/vercel/vercel/pull/11933))

- Updated dependencies [[`d77d0919b`](https://github.com/vercel/vercel/commit/d77d0919b45eb3e8d27a9b75c0994727c926ccb0)]:
  - @vercel/remix-builder@2.2.4

## 35.2.3

### Patch Changes

- Updated dependencies [[`bec80e76a`](https://github.com/vercel/vercel/commit/bec80e76afe546072d4138f3ed3d6eda56d3f370), [`680a3af28`](https://github.com/vercel/vercel/commit/680a3af28e5d6caf51aa56f80fe77ad1091cd542)]:
  - @vercel/build-utils@8.3.6
  - @vercel/remix-builder@2.2.3
  - @vercel/node@3.2.8
  - @vercel/static-build@2.5.18

## 35.2.2

### Patch Changes

- Fix issue where builder output was treating an api endpoint as a frontend route ([#11907](https://github.com/vercel/vercel/pull/11907))

- Updated dependencies [[`0efb4795c`](https://github.com/vercel/vercel/commit/0efb4795cb06edf2561b69d7e2512b8e0cf912ca), [`5d1965832`](https://github.com/vercel/vercel/commit/5d1965832f02595c91409b4e7d863725669e6ccb)]:
  - @vercel/remix-builder@2.2.2

## 35.2.1

### Patch Changes

- Allow custom environments in `vc pull --environment` ([#11897](https://github.com/vercel/vercel/pull/11897))

- `vc target` now prompts to link projects ([#11895](https://github.com/vercel/vercel/pull/11895))

- Updated dependencies [[`6c2398713`](https://github.com/vercel/vercel/commit/6c2398713cd7ea2f1511d56ce1c5120d9f8e3a98)]:
  - @vercel/python@4.3.1

## 35.2.0

### Minor Changes

- Apply framework "defaultRoutes" in `vc build` ([#11889](https://github.com/vercel/vercel/pull/11889))

### Patch Changes

- fix(cli): wrong log line colors for deploy and inspect commands ([#11891](https://github.com/vercel/vercel/pull/11891))

- Standardize target parsing between commands ([#11890](https://github.com/vercel/vercel/pull/11890))

## 35.1.0

### Minor Changes

- Add target flag to vc build ([#11858](https://github.com/vercel/vercel/pull/11858))

### Patch Changes

- Better error message when calling logs command without a deployment url ([#11877](https://github.com/vercel/vercel/pull/11877))

- Updated dependencies [[`9d9b2fee6`](https://github.com/vercel/vercel/commit/9d9b2fee64b5638a313366ccb3eb2e0b337b4750)]:
  - @vercel/build-utils@8.3.5
  - @vercel/node@3.2.7
  - @vercel/static-build@2.5.17

## 35.0.3

### Patch Changes

- Updated dependencies [[`ae2bdab65`](https://github.com/vercel/vercel/commit/ae2bdab6544d76687785b40eded0a40e3ea477ff)]:
  - @vercel/build-utils@8.3.4
  - @vercel/hydrogen@1.0.4
  - @vercel/next@4.3.6
  - @vercel/redwood@2.1.3
  - @vercel/remix-builder@2.2.1
  - @vercel/static-build@2.5.16
  - @vercel/node@3.2.6

## 35.0.2

### Patch Changes

- Updated dependencies [[`a95c4c43a`](https://github.com/vercel/vercel/commit/a95c4c43a660386e5fd4921851e952438fa84b0a)]:
  - @vercel/next@4.3.5

## 35.0.1

### Patch Changes

- Updated dependencies [[`cfaa83cc9`](https://github.com/vercel/vercel/commit/cfaa83cc9059c598ff3ff8e7f081b483a3ead715), [`db8452770`](https://github.com/vercel/vercel/commit/db8452770e81da216dfd66270473264160ea96d5), [`9290c57b8`](https://github.com/vercel/vercel/commit/9290c57b83cc45a428e4ce96dd4402f97ec7f821)]:
  - @vercel/next@4.3.4
  - @vercel/remix-builder@2.2.0
  - @vercel/static-build@2.5.15
  - @vercel/build-utils@8.3.3
  - @vercel/hydrogen@1.0.3
  - @vercel/redwood@2.1.2
  - @vercel/node@3.2.5

## 35.0.0

### Major Changes

- [breaking] `vc logs` now returns runtime logs. Use `vc inspect --logs` and `vc deploy --logs` to get build logs ([#11788](https://github.com/vercel/vercel/pull/11788))

### Patch Changes

- Add download of diagnostics ([#11859](https://github.com/vercel/vercel/pull/11859))

- Updated dependencies [[`4c892f040`](https://github.com/vercel/vercel/commit/4c892f04014cf7b7bc662740296cae93fa93a3df), [`11e22746a`](https://github.com/vercel/vercel/commit/11e22746a54a3a17d860bfe32b7a9e885bd8e925)]:
  - @vercel/next@4.3.3
  - @vercel/redwood@2.1.1
  - @vercel/remix-builder@2.1.11
  - @vercel/node@3.2.4

## 34.4.0

### Minor Changes

- Add target output to `vc inspect` ([#11821](https://github.com/vercel/vercel/pull/11821))

- Send `customEnvironmentSlugOrId` to the create deployment endpoint ([#11789](https://github.com/vercel/vercel/pull/11789))

- Add `vc target ls` command ([#11790](https://github.com/vercel/vercel/pull/11790))

### Patch Changes

- Various improvements to vc target ls ([#11840](https://github.com/vercel/vercel/pull/11840))

- Updated dependencies [[`3eb40c8c2`](https://github.com/vercel/vercel/commit/3eb40c8c2d205ff3c237774eb0b63135c9298d5d), [`d0fe663af`](https://github.com/vercel/vercel/commit/d0fe663afc9c1a699f4195f0e8c97982f47193cf), [`b1e4a4011`](https://github.com/vercel/vercel/commit/b1e4a401102c94742d3b347875313d387d9a57b9), [`55ab52512`](https://github.com/vercel/vercel/commit/55ab52512c1966369fcd9ac60114356c8dfc0271)]:
  - @vercel/build-utils@8.3.2
  - @vercel/static-build@2.5.14
  - @vercel/next@4.3.2
  - @vercel/remix-builder@2.1.10
  - @vercel/node@3.2.3

## 34.3.1

### Patch Changes

- Updated dependencies [[`07a12706e`](https://github.com/vercel/vercel/commit/07a12706ebb7fd0599884f62d89ef97e33c7232f), [`3c9876e3d`](https://github.com/vercel/vercel/commit/3c9876e3d92fdbc2ad403eef0cb3469070ce0ecf), [`c7e339397`](https://github.com/vercel/vercel/commit/c7e33939725a6c9c155956a24245121a1416ddb8), [`fc82c3dac`](https://github.com/vercel/vercel/commit/fc82c3dac762c38ee74d6586c9bfe2f402b3fe57), [`21bf60218`](https://github.com/vercel/vercel/commit/21bf60218eee553ce60e6239fdc116505e2add55), [`9c5362b3d`](https://github.com/vercel/vercel/commit/9c5362b3d4ad29dcd56f0e7b6c31d02bf6a3f6f3)]:
  - @vercel/next@4.3.1
  - @vercel/build-utils@8.3.1
  - @vercel/node@3.2.2
  - @vercel/static-build@2.5.13

## 34.3.0

### Minor Changes

- introduce --logs flag for deploy and inspect command to display build logs ([#11672](https://github.com/vercel/vercel/pull/11672))

- Adds the ability for builders to define a `diagnostics` step that is called after the build operation is done. ([#11653](https://github.com/vercel/vercel/pull/11653))
  Implements the diagnostics step in the `next` builder.

### Patch Changes

- Updated dependencies [[`394eddb2a`](https://github.com/vercel/vercel/commit/394eddb2a9f4d9096315fe53f8d27a5401900e5f), [`b9d18c583`](https://github.com/vercel/vercel/commit/b9d18c5835ff16316fafb854eb6447df9c841b98), [`77836e3c3`](https://github.com/vercel/vercel/commit/77836e3c33837a7c85957733cad5c433e86aa8a2), [`11d0a32d8`](https://github.com/vercel/vercel/commit/11d0a32d854948e2df24c48ab6afdf5255d50632)]:
  - @vercel/build-utils@8.3.0
  - @vercel/next@4.3.0
  - @vercel/remix-builder@2.1.9
  - @vercel/redwood@2.1.0
  - @vercel/node@3.2.1
  - @vercel/static-build@2.5.12

## 34.2.8

### Patch Changes

- Updated dependencies [[`fd069f184`](https://github.com/vercel/vercel/commit/fd069f184d94a41cfcc427e8249418e122a4bf71), [`8ae40d096`](https://github.com/vercel/vercel/commit/8ae40d096eac5667a9d6b75fbb3f34565c841f90), [`f0d6acaa0`](https://github.com/vercel/vercel/commit/f0d6acaa03f20b47dbaf9ff501d009e02901db86), [`e33756494`](https://github.com/vercel/vercel/commit/e337564941a13ea9d2b3a1646e9f5a570ab0c7c5), [`dcb7fa5f9`](https://github.com/vercel/vercel/commit/dcb7fa5f9ca7f2acc913f5cc2c775425f2d7a580)]:
  - @vercel/node@3.2.0
  - @vercel/next@4.2.18
  - @vercel/remix-builder@2.1.8

## 34.2.7

### Patch Changes

- Updated dependencies [[`84b744541`](https://github.com/vercel/vercel/commit/84b744541b58524bd91e3b3f0628b675e772660f)]:
  - @vercel/next@4.2.17

## 34.2.6

### Patch Changes

- [built-utils] Handle case of not having lockfile when corepack is enabled ([#11697](https://github.com/vercel/vercel/pull/11697))

- Updated dependencies [[`5c12ed695`](https://github.com/vercel/vercel/commit/5c12ed69500ceff6a9dc544eab0acd7af64c044a), [`21444a38e`](https://github.com/vercel/vercel/commit/21444a38e50ed680c91b0e3955f15e378eeda64b), [`fa9789a93`](https://github.com/vercel/vercel/commit/fa9789a93ebe64c4246f441590cb695d296af336), [`c925dc4a1`](https://github.com/vercel/vercel/commit/c925dc4a1bf3a47b684b5f7fd788ddd24ba1ed1e), [`06d2d860e`](https://github.com/vercel/vercel/commit/06d2d860e47aed792247bf929805b180ed6e2dab), [`b735f37fd`](https://github.com/vercel/vercel/commit/b735f37fd92c707040e72084b0fdb4f8fd01dd51)]:
  - @vercel/build-utils@8.2.2
  - @vercel/next@4.2.16
  - @vercel/redwood@2.0.10
  - @vercel/remix-builder@2.1.7
  - @vercel/node@3.1.7
  - @vercel/static-build@2.5.11

## 34.2.5

### Patch Changes

- Adds a route for the `.rsc` pathname as well when app has ppr enabled but not all routes. ([#11681](https://github.com/vercel/vercel/pull/11681))

- Updated dependencies [[`7457767a7`](https://github.com/vercel/vercel/commit/7457767a77b03662c103a658273a46cf78359068), [`4337ea065`](https://github.com/vercel/vercel/commit/4337ea0654c4ee2c91c4464540f879d43da6696f)]:
  - @vercel/next@4.2.15

## 34.2.4

### Patch Changes

- Updated dependencies [[`3eb9d8c89`](https://github.com/vercel/vercel/commit/3eb9d8c8929592960d88e0395e2a2443f7304d6b), [`83741a0eb`](https://github.com/vercel/vercel/commit/83741a0eb9e44457b083e8790a11eb89984e6357)]:
  - @vercel/python@4.3.0
  - @vercel/build-utils@8.2.1
  - @vercel/node@3.1.6
  - @vercel/static-build@2.5.10

## 34.2.3

### Patch Changes

- Don't create streaming lambdas for pages router routes ([#11660](https://github.com/vercel/vercel/pull/11660))

- Updated dependencies [[`c9d53d4e3`](https://github.com/vercel/vercel/commit/c9d53d4e3e4591b9b6bde86100564c9ee4c6d1d4), [`5f561f8cf`](https://github.com/vercel/vercel/commit/5f561f8cfa4720801a5cf4598f193ab34539abb9)]:
  - @vercel/next@4.2.14

## 34.2.2

### Patch Changes

- Fix related to erroring when a prefetch route is not provided but the route is PPR enabled ([#11638](https://github.com/vercel/vercel/pull/11638))

- Updated dependencies [[`8e44ef5b9`](https://github.com/vercel/vercel/commit/8e44ef5b9d2cdbe743c7f1e3534f182465fed9bf), [`61e6af374`](https://github.com/vercel/vercel/commit/61e6af3740296c11015d0c3da84ee205020b0ea6)]:
  - @vercel/next@4.2.13

## 34.2.1

### Patch Changes

- Support incremental PPR for large applications ([#11625](https://github.com/vercel/vercel/pull/11625))

- Updated dependencies [[`73e558913`](https://github.com/vercel/vercel/commit/73e558913ab30ba097d7536a12fa8a7c967479f0)]:
  - @vercel/next@4.2.12

## 34.2.0

### Minor Changes

- Stop sending system environment variables in dev ([#11526](https://github.com/vercel/vercel/pull/11526))

### Patch Changes

- Updated dependencies [[`d3c1267e2`](https://github.com/vercel/vercel/commit/d3c1267e24082789ea6382cf6af81dd40df288ff), [`ccd7eb1fb`](https://github.com/vercel/vercel/commit/ccd7eb1fb78f7ac9effdbe1935de3bda82c97fe3)]:
  - @vercel/build-utils@8.2.0
  - @vercel/node@3.1.5
  - @vercel/static-build@2.5.9

## 34.1.14

### Patch Changes

- Updated dependencies [[`ad6945435`](https://github.com/vercel/vercel/commit/ad69454352b519b2b0ed326f245c779530554bf2)]:
  - @vercel/build-utils@8.1.3
  - @vercel/node@3.1.4
  - @vercel/static-build@2.5.8

## 34.1.13

### Patch Changes

- Updated dependencies [[`1682ad43d`](https://github.com/vercel/vercel/commit/1682ad43d0064b22b1248a7e946746b838f00076)]:
  - @vercel/build-utils@8.1.2
  - @vercel/node@3.1.3
  - @vercel/static-build@2.5.7

## 34.1.12

### Patch Changes

- Updated dependencies [[`67afc2608`](https://github.com/vercel/vercel/commit/67afc26085e2ebdaa33a8cbce112afec4cb1c4f5), [`2f7a6ed5f`](https://github.com/vercel/vercel/commit/2f7a6ed5f92d454000f92247d3b6548e2064f4e6)]:
  - @vercel/next@4.2.11
  - @vercel/build-utils@8.1.1
  - @vercel/node@3.1.2
  - @vercel/static-build@2.5.6

## 34.1.11

### Patch Changes

- Updated dependencies [[`5014b1e82`](https://github.com/vercel/vercel/commit/5014b1e82a46181baeb727ffe6d14000b6a4b1d7), [`18d1703d5`](https://github.com/vercel/vercel/commit/18d1703d5b4f2adc61fd56011f874c393fa57d0d), [`e87d4c14d`](https://github.com/vercel/vercel/commit/e87d4c14d0e718281f9ba91c9ec1cc6e142d383d), [`bc5fd4115`](https://github.com/vercel/vercel/commit/bc5fd41158ec9f36e5db1fe749589adcbaec6950)]:
  - @vercel/build-utils@8.1.0
  - @vercel/next@4.2.10
  - @vercel/redwood@2.0.9
  - @vercel/remix-builder@2.1.6
  - @vercel/node@3.1.1
  - @vercel/static-build@2.5.5

## 34.1.10

### Patch Changes

- Updated dependencies [[`119f80e96`](https://github.com/vercel/vercel/commit/119f80e9611a7a5a755aa689502dcdab323194aa), [`11584b0e9`](https://github.com/vercel/vercel/commit/11584b0e9b55f312f34d0d6467ab498e472ac9df), [`3023122d4`](https://github.com/vercel/vercel/commit/3023122d4e0dd292340d9e9e61ef232baf6e610d), [`0e774b6be`](https://github.com/vercel/vercel/commit/0e774b6be0c832213a64124e1f4fc6d150e87d9f)]:
  - @vercel/next@4.2.9
  - @vercel/static-build@2.5.4

## 34.1.9

### Patch Changes

- Updated dependencies [[`5a532a5b9`](https://github.com/vercel/vercel/commit/5a532a5b948994ba04783ac560357eed9f94a3f3), [`50fc27ba5`](https://github.com/vercel/vercel/commit/50fc27ba5773870956300bbbaffbe387d549bc12), [`c1d852295`](https://github.com/vercel/vercel/commit/c1d85229509dd319a1f11beb940a759113564d33), [`a5ea04154`](https://github.com/vercel/vercel/commit/a5ea04154ba26ee4e635d8953aa4f0d9d82d3a96)]:
  - @vercel/next@4.2.8
  - @vercel/node@3.1.0

## 34.1.8

### Patch Changes

- Updated dependencies [[`52e435aa5`](https://github.com/vercel/vercel/commit/52e435aa5d7b4014d19477969ad5cbfbe94aa76f), [`124846a3e`](https://github.com/vercel/vercel/commit/124846a3e65a3bf1ae82327fd4ba2b132674fb39), [`dc974b679`](https://github.com/vercel/vercel/commit/dc974b6797de0b6e90373c92e1f2bbdafcfc6687), [`58c6755e0`](https://github.com/vercel/vercel/commit/58c6755e0c12cae2ce55978b7bf8722133151196)]:
  - @vercel/next@4.2.7
  - @vercel/static-build@2.5.3

## 34.1.7

### Patch Changes

- Updated dependencies [[`3420ba015`](https://github.com/vercel/vercel/commit/3420ba0153dcabffef7114ba2361fb0f3c43a7b3)]:
  - @vercel/next@4.2.6

## 34.1.6

### Patch Changes

- Updated dependencies [[`b1adaf76e`](https://github.com/vercel/vercel/commit/b1adaf76ec17d1bbfe30a2bf65405bd886fa9bcf), [`3fb97d1d2`](https://github.com/vercel/vercel/commit/3fb97d1d270e835ce34a687bd234ea53dfe446a2)]:
  - @vercel/next@4.2.5
  - @vercel/static-build@2.5.2

## 34.1.5

### Patch Changes

- Updated dependencies [[`763a6d107`](https://github.com/vercel/vercel/commit/763a6d10709ca40405634d41863c2e524917ebe1), [`15475c8a2`](https://github.com/vercel/vercel/commit/15475c8a2c303a1dd189ba24044fac750280dd2e), [`21f5e7375`](https://github.com/vercel/vercel/commit/21f5e7375e4cb4ceed98ab56486d09a85fa3894d)]:
  - @vercel/ruby@2.1.0
  - @vercel/build-utils@8.0.0
  - @vercel/node@3.0.28
  - @vercel/static-build@2.5.1

## 34.1.4

### Patch Changes

- Updated dependencies [[`5b7960337`](https://github.com/vercel/vercel/commit/5b79603378a50fd04d5be1c3a3e5cd605b61478f)]:
  - @vercel/next@4.2.4

## 34.1.3

### Patch Changes

- Updated dependencies [[`5758838d0`](https://github.com/vercel/vercel/commit/5758838d090b9789ca6821e1122781352021109f)]:
  - @vercel/next@4.2.3

## 34.1.2

### Patch Changes

- Updated dependencies [[`64bd6dd05`](https://github.com/vercel/vercel/commit/64bd6dd0578d82f210b942b88baaa0673218d8b0), [`532885148`](https://github.com/vercel/vercel/commit/532885148b583700df5a120350c620af6ad34cd7), [`adcfc365a`](https://github.com/vercel/vercel/commit/adcfc365a7d375d7a70d434669e4472031693489)]:
  - @vercel/next@4.2.2
  - @vercel/python@4.2.0

## 34.1.1

### Patch Changes

- Updated dependencies [[`f4c181a2c`](https://github.com/vercel/vercel/commit/f4c181a2c26b11afadf78e68baf1246a27240755), [`2826563ff`](https://github.com/vercel/vercel/commit/2826563ffab7ab01d3c85def2cad8c4041cd88b1)]:
  - @vercel/static-build@2.5.0
  - @vercel/build-utils@7.12.0
  - @vercel/node@3.0.27

## 34.1.0

### Minor Changes

- Don't propagate legacy env VERCEL_ANALYTICS_ID if @vercel/speed-insights package is detected ([#11305](https://github.com/vercel/vercel/pull/11305))

### Patch Changes

- Replace console.log that communicates to user with client.output methods ([#11353](https://github.com/vercel/vercel/pull/11353))

- [cli] Do not pipe git stderr to user during successful `vc dev` run ([#11450](https://github.com/vercel/vercel/pull/11450))

- fix: Sort default team to the top of the selection list ([#11451](https://github.com/vercel/vercel/pull/11451))

- Updated dependencies [[`993a60ef7`](https://github.com/vercel/vercel/commit/993a60ef71d137955052255066bfc096e53630a1), [`949d84ad1`](https://github.com/vercel/vercel/commit/949d84ad1cdcd4f9ea44f8a165a193a488cb1a31), [`5bb96ea07`](https://github.com/vercel/vercel/commit/5bb96ea07289e7db66d28d08b372cf949f3d7e88), [`fd8031874`](https://github.com/vercel/vercel/commit/fd8031874300552b877329ec3f0798ec6706b630)]:
  - @vercel/next@4.2.1

## 34.0.0

### Major Changes

- Disables promotion of preview deployments ([#11411](https://github.com/vercel/vercel/pull/11411))

### Patch Changes

- Always set `projectSettings.nodeVersion` in `vc deploy` ([#11351](https://github.com/vercel/vercel/pull/11351))

- [cli] optional override of existing environment variables with --force ([#11348](https://github.com/vercel/vercel/pull/11348))

## 33.7.1

### Patch Changes

- fix flickering during interactive UI rerendering ([#11392](https://github.com/vercel/vercel/pull/11392))

- fix `vc ls` message to be `vc projects ls` ([#11400](https://github.com/vercel/vercel/pull/11400))

- Updated dependencies [[`2461b571a`](https://github.com/vercel/vercel/commit/2461b571af037fbfdf92299a272010a5a8f4898b)]:
  - @vercel/next@4.2.0

## 33.7.0

### Minor Changes

- improve UX for text input validation ([#11388](https://github.com/vercel/vercel/pull/11388))

- Replace the implementation of the yes/no prompt in several areas to be consistent with the rest of the CLI. ([#11279](https://github.com/vercel/vercel/pull/11279))

### Patch Changes

- [cli] Fix how we determine the GIT_CONFIG_PATH to support git worktrees and git submodules ([#11283](https://github.com/vercel/vercel/pull/11283))

- avoid printing errors when user does ctrl+c ([#11377](https://github.com/vercel/vercel/pull/11377))

- Warn that promoting preview deploys is deprecated ([#11376](https://github.com/vercel/vercel/pull/11376))

- Updated dependencies [[`a3fb7e6ab`](https://github.com/vercel/vercel/commit/a3fb7e6abe9bb619a653850decd739728b1af225)]:
  - @vercel/go@3.1.1

## 33.6.3

### Patch Changes

- Handle `--repo` linked in `vc deploy --prebuilt` ([#11309](https://github.com/vercel/vercel/pull/11309))

- Revert "[cli] extract `isZeroConfigBuild` into utility function (#11316)" ([#11350](https://github.com/vercel/vercel/pull/11350))

- Replace `inquirer` with `@inquirer/prompts` ([#11321](https://github.com/vercel/vercel/pull/11321))

- Updated dependencies [[`73b112b1f`](https://github.com/vercel/vercel/commit/73b112b1f74480e1bb941e1b754105fc7dace401), [`346e665bb`](https://github.com/vercel/vercel/commit/346e665bb021e6034bc70c82ef336485622595fe), [`73b112b1f`](https://github.com/vercel/vercel/commit/73b112b1f74480e1bb941e1b754105fc7dace401), [`548afd371`](https://github.com/vercel/vercel/commit/548afd371aa7a9dd3a7f4c60f7f94a7084d8023e)]:
  - @vercel/go@3.1.0
  - @vercel/node@3.0.26
  - @vercel/build-utils@7.11.0
  - @vercel/static-build@2.4.6

## 33.6.2

### Patch Changes

- Added sunset warning to secrets command. ([#11333](https://github.com/vercel/vercel/pull/11333))

- Swap jest for vitest in CLI unit tests ([#11302](https://github.com/vercel/vercel/pull/11302))

- Updated dependencies [[`988f7b75a`](https://github.com/vercel/vercel/commit/988f7b75a27387e84fce541b844f984d2c151980), [`1825b58df`](https://github.com/vercel/vercel/commit/1825b58df8d783e79f0addf262618f422246f4b3)]:
  - @vercel/remix-builder@2.1.5
  - @vercel/build-utils@7.10.0
  - @vercel/node@3.0.25
  - @vercel/static-build@2.4.5

## 33.6.1

### Patch Changes

- Don't send `projectSettings.nodeVersion` for unsupported versions ([#11277](https://github.com/vercel/vercel/pull/11277))

- Updated dependencies [[`4bca0c6d0`](https://github.com/vercel/vercel/commit/4bca0c6d0bc25052b95bd02b12a0b891c86c4b49), [`a67ad4b5a`](https://github.com/vercel/vercel/commit/a67ad4b5a130bf0e56e18111b3f9ddad69cec0e1), [`11218a179`](https://github.com/vercel/vercel/commit/11218a179870a5420c5a6ff720cd4aec4f7e1c5e), [`64b97bf4b`](https://github.com/vercel/vercel/commit/64b97bf4b5203ecf9a95f63ce26a5c3360208966)]:
  - @vercel/next@4.1.6
  - @vercel/remix-builder@2.1.4
  - @vercel/build-utils@7.9.1
  - @vercel/static-build@2.4.4
  - @vercel/node@3.0.24

## 33.6.0

### Minor Changes

- Set `projectSettings.nodeVersion` in `vc deploy` based on "engines.node" field ([#11261](https://github.com/vercel/vercel/pull/11261))

### Patch Changes

- Stops warning about legacy Speed Insights for Next.js apps ([#11268](https://github.com/vercel/vercel/pull/11268))

- Fix framework version detection in monorepos ([#11212](https://github.com/vercel/vercel/pull/11212))

- Updated dependencies [[`8ea93839c`](https://github.com/vercel/vercel/commit/8ea93839ccc70816f3ece9d7cfdb857aa7a4b015), [`58ef91bfe`](https://github.com/vercel/vercel/commit/58ef91bfe8c2e7176e8783cc4eb91ee8580c70dc)]:
  - @vercel/build-utils@7.9.0
  - @vercel/remix-builder@2.1.3
  - @vercel/node@3.0.23
  - @vercel/static-build@2.4.3

## 33.5.5

### Patch Changes

- Rename variants to flags and remove legacy flags ([#11121](https://github.com/vercel/vercel/pull/11121))

- fix vc with root dir issues ([#11243](https://github.com/vercel/vercel/pull/11243))

- Updated dependencies [[`908e7837d`](https://github.com/vercel/vercel/commit/908e7837d55bc02e708f402c700e00208415e954), [`5e3656ec1`](https://github.com/vercel/vercel/commit/5e3656ec1b3f0561091636582715ba09ddd8cb2d), [`a53d1b0d3`](https://github.com/vercel/vercel/commit/a53d1b0d38efa9637f8b8f81a70898add87530e3)]:
  - @vercel/build-utils@7.8.0
  - @vercel/next@4.1.5
  - @vercel/remix-builder@2.1.2
  - @vercel/node@3.0.22
  - @vercel/static-build@2.4.2

## 33.5.4

### Patch Changes

- [build-utils] increase max memory limit ([#11209](https://github.com/vercel/vercel/pull/11209))

- Updated dependencies [[`b1d8b83ab`](https://github.com/vercel/vercel/commit/b1d8b83abbf23a3485aedb490992d0a3bf44573f), [`37b193c84`](https://github.com/vercel/vercel/commit/37b193c845d8b63d93bb0017fbc1a6a35306ef1f), [`20237d4f7`](https://github.com/vercel/vercel/commit/20237d4f7b55b0697b57db15636c11204cb0dc39), [`f8fab639b`](https://github.com/vercel/vercel/commit/f8fab639bf49a60389b8d0b7b265a737c17b4ae1), [`6ed0fe6fb`](https://github.com/vercel/vercel/commit/6ed0fe6fb1e487545a790ff5b9fc691cf625f005)]:
  - @vercel/next@4.1.4
  - @vercel/build-utils@7.7.1
  - @vercel/remix-builder@2.1.1
  - @vercel/static-build@2.4.1
  - @vercel/node@3.0.21

## 33.5.3

### Patch Changes

- Updated dependencies [[`c2d99855e`](https://github.com/vercel/vercel/commit/c2d99855ea6132380434ed29643120680f95fad7), [`1333071a3`](https://github.com/vercel/vercel/commit/1333071a3a2d324679327bfdd4e872f8fd3521c6)]:
  - @vercel/next@4.1.3
  - @vercel/remix-builder@2.1.0

## 33.5.2

### Patch Changes

- Updated dependencies [[`e109e3325`](https://github.com/vercel/vercel/commit/e109e3325ab5299da0903034175fabe72d486a4e), [`d17abf463`](https://github.com/vercel/vercel/commit/d17abf463acabf9e1e43b91200f18efd34e91f62), [`644721a90`](https://github.com/vercel/vercel/commit/644721a90da8cf98414d272be9da0a821a2ce217), [`ea0e9aeae`](https://github.com/vercel/vercel/commit/ea0e9aeaec8ddddb5a726be0d252df9cdbd84808), [`e318a0eea`](https://github.com/vercel/vercel/commit/e318a0eea55c9b8536b0874f66cfd03aca6f0adf), [`1fee87e76`](https://github.com/vercel/vercel/commit/1fee87e76f18d2f5e5524247cfce615fa1832e49), [`bfc01fd98`](https://github.com/vercel/vercel/commit/bfc01fd98f760a008d0d2e6c52b5216503b44b75), [`7910f2f30`](https://github.com/vercel/vercel/commit/7910f2f3070ff69742e845e795d4db77d598c181), [`440ef3ba9`](https://github.com/vercel/vercel/commit/440ef3ba98af8f05e7714c86c67c36dbda11e85c)]:
  - @vercel/remix-builder@2.0.20
  - @vercel/next@4.1.2
  - @vercel/node@3.0.20
  - @vercel/redwood@2.0.8

## 33.5.1

### Patch Changes

- build: upgrade edge-runtime ([#11148](https://github.com/vercel/vercel/pull/11148))

- Updated dependencies [[`24c3dd282`](https://github.com/vercel/vercel/commit/24c3dd282d7714cd63d2b94fb94745c45fdc79ab), [`10e200e0b`](https://github.com/vercel/vercel/commit/10e200e0bf8f692b6740e098e0572b4e7de83850), [`678ebbe52`](https://github.com/vercel/vercel/commit/678ebbe5255766656bf2dddc574e86b2999f11c8)]:
  - @vercel/build-utils@7.7.0
  - @vercel/static-build@2.4.0
  - @vercel/node@3.0.19

## 33.5.0

### Minor Changes

- Mark `flags` as deprecated and replace them with `variants` ([#11098](https://github.com/vercel/vercel/pull/11098))

### Patch Changes

- Updated dependencies [[`c32a909af`](https://github.com/vercel/vercel/commit/c32a909afcedf0ee55777d5dcaecc0c8383dd8c8), [`b6ed28b9b`](https://github.com/vercel/vercel/commit/b6ed28b9b1712f882c93fe053b70d3eb1df21819), [`d21bb9f87`](https://github.com/vercel/vercel/commit/d21bb9f87e1d837666fe8104d4e199b2590725d6), [`4027a1833`](https://github.com/vercel/vercel/commit/4027a1833718a92be74b2b3c5a4df23745d19a36), [`8ba0ce932`](https://github.com/vercel/vercel/commit/8ba0ce932434c6295fedb5307bee59a804b7e6a8), [`0d034b682`](https://github.com/vercel/vercel/commit/0d034b6820c0f3252949c0ffc483048c5aac7f04), [`abaa700ce`](https://github.com/vercel/vercel/commit/abaa700cea44c723cfc851baa2dfe9e1ae2e8a5c), [`3bad73401`](https://github.com/vercel/vercel/commit/3bad73401b4ec1f61e515965732cde8dcc052b17)]:
  - @vercel/next@4.1.1
  - @vercel/node@3.0.18
  - @vercel/redwood@2.0.7
  - @vercel/remix-builder@2.0.19
  - @vercel/build-utils@7.6.0
  - @vercel/static-build@2.3.0

## 33.4.1

### Patch Changes

- Updated dependencies [[`d05e41eea`](https://github.com/vercel/vercel/commit/d05e41eeaf97a024157d2bd843782c95c39389be), [`de63e3562`](https://github.com/vercel/vercel/commit/de63e356223467447cda539ddc435a892303afc7)]:
  - @vercel/static-build@2.2.0

## 33.4.0

### Minor Changes

- Added a new option to add a sensitive environment variable ([#11033](https://github.com/vercel/vercel/pull/11033))

## 33.3.0

### Minor Changes

- Emit "filePathMap" in `vc-config.json` for `FileFsRef` instances ([#11060](https://github.com/vercel/vercel/pull/11060))

### Patch Changes

- Update `vc dev` to support `Lambda` instances without `zipBuffer` ([#11080](https://github.com/vercel/vercel/pull/11080))

- Updated dependencies [[`322c88536`](https://github.com/vercel/vercel/commit/322c88536dfa0ba3892eb580858ee54f6b04ed3f), [`62ca2efa7`](https://github.com/vercel/vercel/commit/62ca2efa731c4df46d586b94078b2dcb1c0bb934)]:
  - @vercel/ruby@2.0.5
  - @vercel/python@4.1.1

## 33.2.0

### Minor Changes

- chore: deprecate next/nuxt/gastby Speed Insights injection in favor of @vercel/speed-insights ([#11048](https://github.com/vercel/vercel/pull/11048))

### Patch Changes

- fix error when @vercel/analytics is a transitive dependency of the deployed application ([#10892](https://github.com/vercel/vercel/pull/10892))

- [cli] Add documentation string for `skip-domain` option ([#11051](https://github.com/vercel/vercel/pull/11051))

- Updated dependencies [[`260125784`](https://github.com/vercel/vercel/commit/2601257846fa201fc9efde021a906c706f6191aa), [`cdddb33ad`](https://github.com/vercel/vercel/commit/cdddb33ad49f6080c49f4fff3767e6111acd0bbe), [`72d8604c9`](https://github.com/vercel/vercel/commit/72d8604c9dba108ccca41d6288b765a7ba727295), [`90d0455e1`](https://github.com/vercel/vercel/commit/90d0455e1ff7b5892ff4960226535f57f704ef6f), [`0716130e5`](https://github.com/vercel/vercel/commit/0716130e580a920d92d249d029ed37f92f2ca847), [`b6b151f39`](https://github.com/vercel/vercel/commit/b6b151f3917c5cb47226951446b9dbb96c7d872b), [`b185a7e20`](https://github.com/vercel/vercel/commit/b185a7e207b153c378bd3db2618eece3a3b6a93e)]:
  - @vercel/static-build@2.1.0
  - @vercel/build-utils@7.5.1
  - @vercel/next@4.1.0
  - @vercel/remix-builder@2.0.18
  - @vercel/node@3.0.17

## 33.1.0

### Minor Changes

- Serialize duplicate `EdgeFunction` references as symlinks in `vc build` ([#11027](https://github.com/vercel/vercel/pull/11027))

### Patch Changes

- Handle rate limit response when fetching /teams ([#11013](https://github.com/vercel/vercel/pull/11013))

- Display actual deployment's 'target' ([#11025](https://github.com/vercel/vercel/pull/11025))

- Updated dependencies [[`98040ec24`](https://github.com/vercel/vercel/commit/98040ec24e1ee585865d11eb216b6525d39d209e)]:
  - @vercel/build-utils@7.5.0
  - @vercel/static-build@2.0.17
  - @vercel/hydrogen@1.0.2
  - @vercel/remix-builder@2.0.17
  - @vercel/node@3.0.16

## 33.0.2

### Patch Changes

- Log extension execution failures ([#10937](https://github.com/vercel/vercel/pull/10937))

- Updated dependencies [[`fbe08fe57`](https://github.com/vercel/vercel/commit/fbe08fe57eededc0bcd2409692b23d185c70069d), [`77585013d`](https://github.com/vercel/vercel/commit/77585013dec5fc406b8b7ea00918e49fdb8f10ec), [`c536a74bc`](https://github.com/vercel/vercel/commit/c536a74bc9e7188a87b292615fa88d6fc506b105), [`91f8763ed`](https://github.com/vercel/vercel/commit/91f8763edce672a3c05b6096db6084f1e6741384), [`7f8f5f865`](https://github.com/vercel/vercel/commit/7f8f5f86516934acb0c4b936ea601433c8d30c5c)]:
  - @vercel/next@4.0.17
  - @vercel/go@3.0.5
  - @vercel/node@3.0.15
  - @vercel/redwood@2.0.6
  - @vercel/remix-builder@2.0.16

## 33.0.1

### Patch Changes

- Updated dependencies [[`67fa2f3dd`](https://github.com/vercel/vercel/commit/67fa2f3dd6a6d5a3504b7f9081e56deff7b36eab), [`7b0adf371`](https://github.com/vercel/vercel/commit/7b0adf371bae64d33ed0a1b966fc50b1f7c9639b)]:
  - @vercel/build-utils@7.4.1
  - @vercel/next@4.0.16
  - @vercel/static-build@2.0.16
  - @vercel/node@3.0.14

## 33.0.0

### Major Changes

- [cli] replace `--deprecated` with `--update-required` in `vc project ls` ([#10965](https://github.com/vercel/vercel/pull/10965))

### Patch Changes

- Fix `vercel bisect` selecting too many deployments ([#10956](https://github.com/vercel/vercel/pull/10956))

- Updated dependencies [[`6a9002f22`](https://github.com/vercel/vercel/commit/6a9002f2296c5ccce4522c0fa9a8938c3d7a4849), [`4d63d9e95`](https://github.com/vercel/vercel/commit/4d63d9e954549d811063d259250d1865b7de2ba1)]:
  - @vercel/remix-builder@2.0.15
  - @vercel/build-utils@7.4.0
  - @vercel/static-build@2.0.15
  - @vercel/node@3.0.13

## 32.7.2

### Patch Changes

- [cli] Use new `deprecated` query param in projects api for `vc project ls --deprecated` ([#10938](https://github.com/vercel/vercel/pull/10938))

## 32.7.1

### Patch Changes

- [cli] double page limit for vc project ls --deprecated ([#10932](https://github.com/vercel/vercel/pull/10932))

- Updated dependencies [[`d09dd1794`](https://github.com/vercel/vercel/commit/d09dd1794b5ffa28c15d3ad2880b90db2f4c06f0)]:
  - @vercel/remix-builder@2.0.14

## 32.7.0

### Minor Changes

- [cli] add `--deprecated` option to `vc project ls` command ([#10919](https://github.com/vercel/vercel/pull/10919))

### Patch Changes

- Remove some debug statements and make log into warning ([#10926](https://github.com/vercel/vercel/pull/10926))

- Updated dependencies [[`3cede43ca`](https://github.com/vercel/vercel/commit/3cede43ca7ea3aec3ff33864b7d33da57891ddb2), [`dfe47f6e6`](https://github.com/vercel/vercel/commit/dfe47f6e6c1d395ae24d802f4b7c98e39b9f90f4), [`1dbb22bb6`](https://github.com/vercel/vercel/commit/1dbb22bb6d33657faa78376f527fe350188c5257), [`204c3592c`](https://github.com/vercel/vercel/commit/204c3592c78fc544e62f0210b0e7e1e4cd382a0c)]:
  - @vercel/ruby@2.0.4
  - @vercel/build-utils@7.3.0
  - @vercel/remix-builder@2.0.13
  - @vercel/node@3.0.12
  - @vercel/static-build@2.0.14

## 32.6.1

### Patch Changes

- Revert "forbids globally installed @vercel/speed-insights and @vercel/analytics (#10848)" ([#10895](https://github.com/vercel/vercel/pull/10895))

## 32.6.0

### Minor Changes

- forbids globally installed @vercel/speed-insights and @vercel/analytics ([#10848](https://github.com/vercel/vercel/pull/10848))

### Patch Changes

- [cli] Fix behavior for combination of northstar user + team scope provided to cli as an argument. ([#10884](https://github.com/vercel/vercel/pull/10884))

- Updated dependencies [[`4edfcd74b`](https://github.com/vercel/vercel/commit/4edfcd74b6dfd8e9cbc05a71d47578051a2a7d63), [`0e9bb30fd`](https://github.com/vercel/vercel/commit/0e9bb30fd285492beadc365bece2ab1df67b387b), [`ca2cbf06f`](https://github.com/vercel/vercel/commit/ca2cbf06fbf252e23aff6e007d0df5ffc243b56e), [`c52bdf775`](https://github.com/vercel/vercel/commit/c52bdf77585dfa41b25cabe2f9403827d0964169)]:
  - @vercel/remix-builder@2.0.12
  - @vercel/static-build@2.0.13
  - @vercel/go@3.0.4

## 32.5.6

### Patch Changes

- Updated dependencies [[`ffd2f34c6`](https://github.com/vercel/vercel/commit/ffd2f34c6c3d53bbb673aa3241845abc50e67c5e), [`4636ae54c`](https://github.com/vercel/vercel/commit/4636ae54c6c17709c1a058169cdca19c3df73ddb)]:
  - @vercel/next@4.0.15
  - @vercel/ruby@2.0.3

## 32.5.5

### Patch Changes

- Updated dependencies [[`88da7463c`](https://github.com/vercel/vercel/commit/88da7463ce12df91d49fbde85cb617030d55f558)]:
  - @vercel/build-utils@7.2.5
  - @vercel/node@3.0.11
  - @vercel/static-build@2.0.12

## 32.5.4

### Patch Changes

- Updated dependencies [[`65dec5b7e`](https://github.com/vercel/vercel/commit/65dec5b7e752f4da8fe0ffdb25215170453f6f8b)]:
  - @vercel/build-utils@7.2.4
  - @vercel/node@3.0.10
  - @vercel/static-build@2.0.11

## 32.5.3

### Patch Changes

- Handle `TooManyProjects` error in places where projects are created ([#10807](https://github.com/vercel/vercel/pull/10807))

- Updated dependencies [[`89c1e0323`](https://github.com/vercel/vercel/commit/89c1e032335d9ec0fcfc84fe499cf004fe73fafc), [`fd29b966d`](https://github.com/vercel/vercel/commit/fd29b966d39776318b0e11a53909edb43d1fc5f2)]:
  - @vercel/node@3.0.9
  - @vercel/next@4.0.14

## 32.5.2

### Patch Changes

- Updated dependencies [[`c94a082f6`](https://github.com/vercel/vercel/commit/c94a082f6bb1b84eaf420ac47ea83640dc83668e)]:
  - @vercel/next@4.0.13

## 32.5.1

### Patch Changes

- Debug log load user exceptions ([#10773](https://github.com/vercel/vercel/pull/10773))

- bump: edge-runtime ([#10712](https://github.com/vercel/vercel/pull/10712))

- Updated dependencies [[`fc90a3dc0`](https://github.com/vercel/vercel/commit/fc90a3dc0bd998453f6527c03d211c35bb0d5770), [`644b8a52c`](https://github.com/vercel/vercel/commit/644b8a52cb2cc8f05e215e2230f95f902cdf8ae8), [`0861dc8fb`](https://github.com/vercel/vercel/commit/0861dc8fbcea1037626b00664a4b6c22f1b0a7ed), [`33cc8e0ac`](https://github.com/vercel/vercel/commit/33cc8e0acf1b3466d50d45b2e5bbe66b89a87c14), [`f5296c3c0`](https://github.com/vercel/vercel/commit/f5296c3c06e620a39c5f88287ac94e58703bdaac), [`d9065c210`](https://github.com/vercel/vercel/commit/d9065c2102223e9cdb5b22df14db41c363cf7828)]:
  - @vercel/next@4.0.12
  - @vercel/node@3.0.8
  - @vercel/build-utils@7.2.3
  - @vercel/remix-builder@2.0.11
  - @vercel/static-build@2.0.10

## 32.5.0

### Minor Changes

- Indicates whether @vercel/speed-insights or @vercel/analytics are used ([#10623](https://github.com/vercel/vercel/pull/10623))

- [cli] update env var validation rule to allow name start with underscore ([#10697](https://github.com/vercel/vercel/pull/10697))

### Patch Changes

- Updated dependencies [[`da300030c`](https://github.com/vercel/vercel/commit/da300030c999b3555c608a321c9d0a4d36923a5a), [`de84743e1`](https://github.com/vercel/vercel/commit/de84743e10d4c9701d409355c0fe057f35e6e435), [`913608de4`](https://github.com/vercel/vercel/commit/913608de4dd4e37557533d732ca8449a5737d4a6), [`7fa08088e`](https://github.com/vercel/vercel/commit/7fa08088ea0d5df6955ea4af7f08513cf4027bb3)]:
  - @vercel/next@4.0.11
  - @vercel/python@4.1.0
  - @vercel/remix-builder@2.0.10
  - @vercel/redwood@2.0.5
  - @vercel/static-build@2.0.9

## 32.4.1

### Patch Changes

- Updated dependencies [[`c523a755f`](https://github.com/vercel/vercel/commit/c523a755f8e4bc41f7c353ebc0b939c21703df00), [`58215906f`](https://github.com/vercel/vercel/commit/58215906f9ee28da3a7f2f3f4aeb862ab53bf55e)]:
  - @vercel/next@4.0.10

## 32.4.0

### Minor Changes

- Restore unsetting teamId for non-team accounts ([#10612](https://github.com/vercel/vercel/pull/10612))

### Patch Changes

- remove unused source map pkg ([#10577](https://github.com/vercel/vercel/pull/10577))

- disable source map for prod build ([#10575](https://github.com/vercel/vercel/pull/10575))

- Better rendering upon authentication error in `vc cert ls` ([#10551](https://github.com/vercel/vercel/pull/10551))

- Updated dependencies [[`e9026c7a6`](https://github.com/vercel/vercel/commit/e9026c7a692937122e60e73b91100cf7009e022d), [`ea5bc8806`](https://github.com/vercel/vercel/commit/ea5bc8806276abf5ba14bdb4a966267497e5d14d), [`a4996e1c5`](https://github.com/vercel/vercel/commit/a4996e1c5a7e6986d5410b662014dc584c0f7c54), [`a18ed98f2`](https://github.com/vercel/vercel/commit/a18ed98f2df78fe1256410ea8676686564ed9b35), [`2f5b0aeeb`](https://github.com/vercel/vercel/commit/2f5b0aeeb183ed3ea8cbc68cb3bc3c949c486ada), [`09f1bbfa4`](https://github.com/vercel/vercel/commit/09f1bbfa41a87cf0063a3fb3022b7531d03862b5), [`ce7e82fa7`](https://github.com/vercel/vercel/commit/ce7e82fa7aa6cec5f5d7b4953353b297b7ad1694)]:
  - @vercel/next@4.0.9
  - @vercel/go@3.0.3
  - @vercel/build-utils@7.2.2
  - @vercel/node@3.0.7
  - @vercel/redwood@2.0.4
  - @vercel/remix-builder@2.0.9
  - @vercel/static-build@2.0.8

## 32.3.1

### Patch Changes

- Use "esbuild" to build CLI ([#10555](https://github.com/vercel/vercel/pull/10555))

- Updated dependencies [[`9f63ca60a`](https://github.com/vercel/vercel/commit/9f63ca60ad914af0f7ba18c9bbe1656eeea68a0a), [`e3f9faf51`](https://github.com/vercel/vercel/commit/e3f9faf513bd97900d8966f2f1116fc3ca07221b)]:
  - @vercel/next@4.0.8
  - @vercel/remix-builder@2.0.8

## 32.3.0

### Minor Changes

- [cli] Support northstar users ([#10535](https://github.com/vercel/vercel/pull/10535))

### Patch Changes

- Internal variants ([#10549](https://github.com/vercel/vercel/pull/10549))

- [speed insights] Prepare for migration to new speed insights package ([#10500](https://github.com/vercel/vercel/pull/10500))

- Updated dependencies [[`b0898a665`](https://github.com/vercel/vercel/commit/b0898a66591d5296dc38ffcf0e8345c9338b72f3), [`10d4e51ac`](https://github.com/vercel/vercel/commit/10d4e51ac57b76f05ddc0bf3adf220e2490244fc), [`decdf27fb`](https://github.com/vercel/vercel/commit/decdf27fb5ca914fe50a9320c4fd50ef79d2fbb3), [`f5ca497b7`](https://github.com/vercel/vercel/commit/f5ca497b7522a2dad637cef238da9716ac133057), [`ab329f0fe`](https://github.com/vercel/vercel/commit/ab329f0fe88e9cb72607d0cba41f5e168d77e077), [`d0d052011`](https://github.com/vercel/vercel/commit/d0d0520111264434d57d5920de0f622f6a2588dc), [`9bb3067de`](https://github.com/vercel/vercel/commit/9bb3067de28be77f3ce268a31a7aa6184836dfb1)]:
  - @vercel/static-build@2.0.7
  - @vercel/node@3.0.6
  - @vercel/build-utils@7.2.1
  - @vercel/next@4.0.7
  - @vercel/python@4.0.2
  - @vercel/redwood@2.0.3
  - @vercel/remix-builder@2.0.7
  - @vercel/go@3.0.2

## 32.2.5

### Patch Changes

- Updated dependencies [[`849eedf0f`](https://github.com/vercel/vercel/commit/849eedf0f2841211e4175d374f1cf01330bf9611), [`f6f16b034`](https://github.com/vercel/vercel/commit/f6f16b0347bac9f5c33c79ccb1fb9fd9d254cae5), [`3035e18fb`](https://github.com/vercel/vercel/commit/3035e18fb67dfe7031e235a74136a41948f86d5a), [`cb784aeb9`](https://github.com/vercel/vercel/commit/cb784aeb9c9e4eddf1c65b61849a87edb1117af1)]:
  - @vercel/next@4.0.6
  - @vercel/remix-builder@2.0.6

## 32.2.4

### Patch Changes

- Add support for bun detection in monorepo ([#10511](https://github.com/vercel/vercel/pull/10511))

- Updated dependencies [[`1b6f3a0f6`](https://github.com/vercel/vercel/commit/1b6f3a0f6534f71c7486a4e33ac199f1da330626)]:
  - @vercel/static-build@2.0.6

## 32.2.3

### Patch Changes

- Updated dependencies [[`083aad448`](https://github.com/vercel/vercel/commit/083aad448e45edae296da3201eec9f890a01d22d)]:
  - @vercel/next@4.0.5

## 32.2.2

### Patch Changes

- Updated dependencies [[`7a0fed970`](https://github.com/vercel/vercel/commit/7a0fed970c39cb8f4df70544ded3284d3538b06a), [`2f461a8b0`](https://github.com/vercel/vercel/commit/2f461a8b0bcbdd05da0516395c2905c2d0242682), [`1bab21026`](https://github.com/vercel/vercel/commit/1bab21026ec0bb8a4a8fbeac3d6e4a197f1030fd)]:
  - @vercel/next@4.0.4
  - @vercel/remix-builder@2.0.5

## 32.2.1

### Patch Changes

- Update @vercel/fun@1.1.0 ([#10477](https://github.com/vercel/vercel/pull/10477))

- [node] upgrade edge-runtime ([#10451](https://github.com/vercel/vercel/pull/10451))

- Updated dependencies [[`6784e7751`](https://github.com/vercel/vercel/commit/6784e77516ba180a691e3c48323b32bb4506d7b6), [`a8ad17626`](https://github.com/vercel/vercel/commit/a8ad176262ef822860ce338927e6f959961d2d32), [`0ee089a50`](https://github.com/vercel/vercel/commit/0ee089a501ebb78901c4afe1658e794917998f8f), [`f15cba614`](https://github.com/vercel/vercel/commit/f15cba6148a0cdb6975db7724775c35ab7d929b2), [`b265e13d4`](https://github.com/vercel/vercel/commit/b265e13d40d541b77148fa79ac60b4c4dd10974c), [`50e04dd85`](https://github.com/vercel/vercel/commit/50e04dd8584664c842a86c15d92d654f4ea8dcbb), [`45b73c7e8`](https://github.com/vercel/vercel/commit/45b73c7e86458564dc0bab007f6f6365c4c4ab5d), [`a732d30c8`](https://github.com/vercel/vercel/commit/a732d30c8409f96f59ea5406e974a6c4186cc130), [`9d64312aa`](https://github.com/vercel/vercel/commit/9d64312aaaa875a4e193b7602c50e5dc68979aad), [`6baefc825`](https://github.com/vercel/vercel/commit/6baefc825ad7cfc3a5edce31cb4244721452f753), [`989f0d813`](https://github.com/vercel/vercel/commit/989f0d813910d8d67ed355de93018f1dcd91b6ba), [`d8bc570f6`](https://github.com/vercel/vercel/commit/d8bc570f604950d97156d4f33c8accecf3b3b28f)]:
  - @vercel/go@3.0.1
  - @vercel/redwood@2.0.2
  - @vercel/remix-builder@2.0.4
  - @vercel/hydrogen@1.0.1
  - @vercel/static-build@2.0.5
  - @vercel/build-utils@7.2.0
  - @vercel/next@4.0.3
  - @vercel/node@3.0.5
  - @vercel/python@4.0.1
  - @vercel/ruby@2.0.2

## 32.2.0

### Minor Changes

- show instant preview url on deploy ([#10458](https://github.com/vercel/vercel/pull/10458))

### Patch Changes

- N, not n. ([#10460](https://github.com/vercel/vercel/pull/10460))

- Fix team URL on `vercel help switch` ([#10466](https://github.com/vercel/vercel/pull/10466))

- Migrates the vc env command to the command data structure for use in the help output. ([#10429](https://github.com/vercel/vercel/pull/10429))

- Update domains command to new structure ([#10427](https://github.com/vercel/vercel/pull/10427))

- Updated semver dependency ([#10411](https://github.com/vercel/vercel/pull/10411))

- migrate `rollback` command structure for help output ([#10426](https://github.com/vercel/vercel/pull/10426))

- migrate `inti` command structure for help output ([#10428](https://github.com/vercel/vercel/pull/10428))

- Remove mri workaround ([#10452](https://github.com/vercel/vercel/pull/10452))

- migrate dev command structure for help output ([#10433](https://github.com/vercel/vercel/pull/10433))

- Update secrets to more recent structure ([#10461](https://github.com/vercel/vercel/pull/10461))

- Migrate `vc secrets` to new help command structure ([#10435](https://github.com/vercel/vercel/pull/10435))

- migrate `promote` command structure for help output ([#10425](https://github.com/vercel/vercel/pull/10425))

- migrate `git` command structure for help output ([#10431](https://github.com/vercel/vercel/pull/10431))

- Update project command to new data structure ([#10432](https://github.com/vercel/vercel/pull/10432))

- migrate teams command ([#10434](https://github.com/vercel/vercel/pull/10434))

- Updated dependencies [[`5609a1187`](https://github.com/vercel/vercel/commit/5609a1187be9d6cf8d5f16825690c5ea72f17dc5), [`caaba0d68`](https://github.com/vercel/vercel/commit/caaba0d6855eff4350b6a04acc3ea502025bff8f), [`1b4de4a98`](https://github.com/vercel/vercel/commit/1b4de4a986f7a612aac834ebae3ec7bb9e9b8cf8), [`c3c54d6e6`](https://github.com/vercel/vercel/commit/c3c54d6e695ec078777c4b1f4f23acbeee3c3b09), [`6aa0aa4e6`](https://github.com/vercel/vercel/commit/6aa0aa4e65b81903f4fce677a198dcfaebee744b), [`e43191b18`](https://github.com/vercel/vercel/commit/e43191b1866da70a3dab3815a3f2176942240ef3), [`fc1e13c09`](https://github.com/vercel/vercel/commit/fc1e13c09928c654410b373fc1775c2b63c6ef4a)]:
  - @vercel/build-utils@7.1.1
  - @vercel/next@4.0.2
  - @vercel/static-build@2.0.4
  - @vercel/redwood@2.0.1
  - @vercel/remix-builder@2.0.3
  - @vercel/ruby@2.0.1
  - @vercel/node@3.0.4

## 32.1.0

### Minor Changes

- Improve error messages for JSON parse failures ([#10396](https://github.com/vercel/vercel/pull/10396))

### Patch Changes

- Updated dependencies [[`9e3827c78`](https://github.com/vercel/vercel/commit/9e3827c785e1bc45f2bed421132167381481770f)]:
  - @vercel/build-utils@7.1.0
  - @vercel/node@3.0.3
  - @vercel/remix-builder@2.0.2
  - @vercel/static-build@2.0.3

## 32.0.2

### Patch Changes

- Remove use of mri preferring use of arg package ([#10389](https://github.com/vercel/vercel/pull/10389))

- upgrade edge-runtime ([#10385](https://github.com/vercel/vercel/pull/10385))

- Update dns commands to new structure ([#10379](https://github.com/vercel/vercel/pull/10379))

- Updated dependencies [[`09446a8fe`](https://github.com/vercel/vercel/commit/09446a8fe8b8201dbe3ead3ca645ef0aa1833b6b), [`597a8a817`](https://github.com/vercel/vercel/commit/597a8a81764c39e70c65b98e78bf4c3827a779a7), [`442232686`](https://github.com/vercel/vercel/commit/44223268651f1bbd5c6f2b0b315239685dd5716e), [`3f6d99470`](https://github.com/vercel/vercel/commit/3f6d99470db86681e006d66507f32afcea086b41), [`37e93a91a`](https://github.com/vercel/vercel/commit/37e93a91a8659934eac7f5cd441b310511bf5646)]:
  - @vercel/next@4.0.1
  - @vercel/node@3.0.2
  - @vercel/remix-builder@2.0.1
  - @vercel/static-build@2.0.2

## 32.0.1

### Patch Changes

- Add `--git-branch` to pull command help output ([#10382](https://github.com/vercel/vercel/pull/10382))

- Update new help structure to support subcommands ([#10372](https://github.com/vercel/vercel/pull/10372))

- Migrate certs command to new structure ([#10377](https://github.com/vercel/vercel/pull/10377))

- Updated dependencies []:
  - @vercel/static-build@2.0.1
  - @vercel/node@3.0.1

## 32.0.0

### Major Changes

- BREAKING CHANGE: Drop Node.js 14, bump minimum to Node.js 16 ([#10369](https://github.com/vercel/vercel/pull/10369))

### Patch Changes

- text wrap help output description ([#10370](https://github.com/vercel/vercel/pull/10370))

- Updated dependencies [[`37f5c6270`](https://github.com/vercel/vercel/commit/37f5c6270058336072ca733673ea72dd6c56bd6a), [`09174df6c`](https://github.com/vercel/vercel/commit/09174df6cfbe697ea13e75468b9cd3c6ec7ad01c)]:
  - @vercel/build-utils@7.0.0
  - @vercel/go@3.0.0
  - @vercel/hydrogen@1.0.0
  - @vercel/next@4.0.0
  - @vercel/node@3.0.0
  - @vercel/python@4.0.0
  - @vercel/redwood@2.0.0
  - @vercel/remix-builder@2.0.0
  - @vercel/ruby@2.0.0
  - @vercel/static-build@2.0.0

## 31.4.0

### Minor Changes

- Force-publish ([#10358](https://github.com/vercel/vercel/pull/10358))

### Patch Changes

- Updated dependencies [[`6e44757ff`](https://github.com/vercel/vercel/commit/6e44757ff5d7d80ba6db2ab5ea65213392ecf1cd)]:
  - @vercel/static-build@1.4.0

## 31.3.1

### Patch Changes

- Updated dependencies [[`844fb6e88`](https://github.com/vercel/vercel/commit/844fb6e880a980f26945f15a7437b4d67bcb5394)]:
  - @vercel/remix-builder@1.10.1

## 31.3.0

### Minor Changes

- Update help output to use cli-table3 ([#10333](https://github.com/vercel/vercel/pull/10333))

### Patch Changes

- Sanitize argv in log during `vc build`. ([#10311](https://github.com/vercel/vercel/pull/10311))

- Respect `--yes` flag for all prompts during `vc link --repo` ([#10337](https://github.com/vercel/vercel/pull/10337))

- Updated dependencies [[`8cb9385fd`](https://github.com/vercel/vercel/commit/8cb9385fd306d0c2b8771d7bb063e6948ed15729), [`94c93dfb5`](https://github.com/vercel/vercel/commit/94c93dfb5b29aa58317f9d0854273d4880d91a62)]:
  - @vercel/node@2.15.10
  - @vercel/static-build@1.3.46

## 31.2.3

### Patch Changes

- Be looser in tests with mock server urls ([#10300](https://github.com/vercel/vercel/pull/10300))

- Handle calls for deployment aliases when mocking deployments ([#10303](https://github.com/vercel/vercel/pull/10303))

- Remove unused code ([#10309](https://github.com/vercel/vercel/pull/10309))

- Updated dependencies [[`5bf1fe4c7`](https://github.com/vercel/vercel/commit/5bf1fe4c743f6be3f7d5a24447ea5b083a68dc67), [`a8ecf40d6`](https://github.com/vercel/vercel/commit/a8ecf40d6f50e2fc8b13b02c8ef50b3dcafad3a6), [`08da4b9c9`](https://github.com/vercel/vercel/commit/08da4b9c923501d9d28eb6e3f26f4605fee83042), [`0945d24cb`](https://github.com/vercel/vercel/commit/0945d24cbe901ca3f0eedd011251ad499c72d472)]:
  - @vercel/next@3.9.4
  - @vercel/build-utils@6.8.3
  - @vercel/remix-builder@1.10.0
  - @vercel/node@2.15.9
  - @vercel/static-build@1.3.45

## 31.2.2

### Patch Changes

- Migrate list command to new structure ([#10284](https://github.com/vercel/vercel/pull/10284))

- Migrate whoami command to new structure ([#10266](https://github.com/vercel/vercel/pull/10266))

- Migrate logs command to new structure ([#10281](https://github.com/vercel/vercel/pull/10281))

- Migrate login command to new structure ([#10283](https://github.com/vercel/vercel/pull/10283))

- Migrate pull command to new structure ([#10280](https://github.com/vercel/vercel/pull/10280))

- Migrate logout command to new structure ([#10282](https://github.com/vercel/vercel/pull/10282))

- Migrate build command to new structure ([#10286](https://github.com/vercel/vercel/pull/10286))

- Migrate inspect command to new structure ([#10277](https://github.com/vercel/vercel/pull/10277))

- Migrate redeploy command to new structure ([#10279](https://github.com/vercel/vercel/pull/10279))

- Migrate link command to new structure ([#10285](https://github.com/vercel/vercel/pull/10285))

- Update spacing of --help output for CLI ([#10287](https://github.com/vercel/vercel/pull/10287))

- Updated dependencies [[`4af242af8`](https://github.com/vercel/vercel/commit/4af242af8633e58b6a9bf920564416da3ef22ad4), [`0cbdae141`](https://github.com/vercel/vercel/commit/0cbdae1411aa7936ff7dfe551919ca5e56cd6e98), [`85dd66778`](https://github.com/vercel/vercel/commit/85dd667781693539d753d587566e53964bbe189d)]:
  - @vercel/node@2.15.8
  - @vercel/remix-builder@1.9.1
  - @vercel/static-build@1.3.44

## 31.2.1

### Patch Changes

- Migrate bisect command to new structure ([#10276](https://github.com/vercel/vercel/pull/10276))

- Migrate remove command to new structure ([#10268](https://github.com/vercel/vercel/pull/10268))

- Updated dependencies [[`fc413707d`](https://github.com/vercel/vercel/commit/fc413707d017e234d5013b761d885f65f9b981bc)]:
  - @vercel/node@2.15.7
  - @vercel/static-build@1.3.43

## 31.2.0

### Minor Changes

- Add a "Global Options" section to help output ([#10250](https://github.com/vercel/vercel/pull/10250))

### Patch Changes

- Updated dependencies [[`d1b0dbe3a`](https://github.com/vercel/vercel/commit/d1b0dbe3a7d8754286aa2b7ba0c8b55d3adafdea), [`4a8622a10`](https://github.com/vercel/vercel/commit/4a8622a10d52260cb629a1c4a6f797ade05ea154), [`6469ef1b8`](https://github.com/vercel/vercel/commit/6469ef1b8ce37e93f50ab4a108aa0953d7631fe8)]:
  - @vercel/remix-builder@1.9.0
  - @vercel/next@3.9.3

## 31.1.1

### Patch Changes

- Updated dependencies [[`7c30b13cc`](https://github.com/vercel/vercel/commit/7c30b13ccb79bdf0ac240282bba4c084f1d0d122)]:
  - @vercel/next@3.9.2

## 31.1.0

### Minor Changes

- Add 'Environment' column to 'vc list' with new '--environment' filter and pipe URLs to stdout ([#10239](https://github.com/vercel/vercel/pull/10239))

### Patch Changes

- Update `proxy-agent` to v6.3.0 ([#10226](https://github.com/vercel/vercel/pull/10226))

- Use `getNodeBinPaths()` in `vc dev` ([#10225](https://github.com/vercel/vercel/pull/10225))

- Updated dependencies [[`b1c14cde0`](https://github.com/vercel/vercel/commit/b1c14cde03f94b2c15ba12c9be9d19c72df2fdbb), [`ce4633fe4`](https://github.com/vercel/vercel/commit/ce4633fe4d00cb5c251cdabbfab08f39ec3f3b5f)]:
  - @vercel/next@3.9.1
  - @vercel/static-build@1.3.42

## 31.0.4

### Patch Changes

- Detect multiple frameworks within the same root directory during `vc link --repo` ([#10203](https://github.com/vercel/vercel/pull/10203))

- Updated dependencies [[`b56639b62`](https://github.com/vercel/vercel/commit/b56639b624e9ad1df048a4c85083e26888696060), [`cae60155f`](https://github.com/vercel/vercel/commit/cae60155f34883f08a5e4f51b547e2a1a5fee694), [`c670e5171`](https://github.com/vercel/vercel/commit/c670e51712022193e078bd68b055f7e61013015d), [`5439d7c0c`](https://github.com/vercel/vercel/commit/5439d7c0c9b79e7161bf4fa84ffdb357365f9e7e)]:
  - @vercel/node@2.15.6
  - @vercel/next@3.9.0
  - @vercel/remix-builder@1.8.18
  - @vercel/static-build@1.3.41

## 31.0.3

### Patch Changes

- Fix redeploy target to be undefined when null ([#10201](https://github.com/vercel/vercel/pull/10201))

- Respect forbidden API responses ([#10178](https://github.com/vercel/vercel/pull/10178))

- Update `supports-hyperlinks` to v3 ([#10208](https://github.com/vercel/vercel/pull/10208))

- Updated dependencies [[`0750517af`](https://github.com/vercel/vercel/commit/0750517af99aea41410d4f1f772ce427699554e7)]:
  - @vercel/build-utils@6.8.2
  - @vercel/static-build@1.3.40
  - @vercel/node@2.15.5
  - @vercel/remix-builder@1.8.17

## 31.0.2

### Patch Changes

- Allow additional project settings in `createProject()` ([#10172](https://github.com/vercel/vercel/pull/10172))

- Run local Project detection during `vc link --repo`. ([#10094](https://github.com/vercel/vercel/pull/10094))
  This allows for creation of new Projects that do not yet exist under the selected scope.

- Redeploy command no longer redeploys preview deployments to production ([#10186](https://github.com/vercel/vercel/pull/10186))

- Added trailing new line at end of help output ([#10170](https://github.com/vercel/vercel/pull/10170))

- Create new help output and arg parsing for deploy command ([#10090](https://github.com/vercel/vercel/pull/10090))

- [cli] Remove `preinstall` script ([#10157](https://github.com/vercel/vercel/pull/10157))

- Updated dependencies [[`7021279b2`](https://github.com/vercel/vercel/commit/7021279b284f314a4d1bdbb4306b4c22291efa08), [`5e5332fbc`](https://github.com/vercel/vercel/commit/5e5332fbc9317a8f3cc4ed0b72ec1a2c76020891), [`027bce00b`](https://github.com/vercel/vercel/commit/027bce00b3821d9b4a8f7ec320cd1c43ab9f4215)]:
  - @vercel/build-utils@6.8.1
  - @vercel/node@2.15.4
  - @vercel/remix-builder@1.8.16
  - @vercel/static-build@1.3.39

## 31.0.1

### Patch Changes

- Updated dependencies [[`aa734efc6`](https://github.com/vercel/vercel/commit/aa734efc6c42badd4aa9bf64487904aa64e9bd49)]:
  - @vercel/next@3.8.8

## 31.0.0

### Major Changes

- Update `vc dev` redirect response to match production behavior ([#10143](https://github.com/vercel/vercel/pull/10143))

### Patch Changes

- require `--yes` to promote preview deployment ([#10135](https://github.com/vercel/vercel/pull/10135))

- [cli] Optimize write build result for vc build ([#10154](https://github.com/vercel/vercel/pull/10154))

- Only show relevant Project matches in Project selector ([#10114](https://github.com/vercel/vercel/pull/10114))

- [cli] Fix error message when token is invalid ([#10131](https://github.com/vercel/vercel/pull/10131))

- Updated dependencies [[`e4895d979`](https://github.com/vercel/vercel/commit/e4895d979b57e369e0618481c5974243887d72cc), [`346892210`](https://github.com/vercel/vercel/commit/3468922108f411482a72acd0331f0f2ee52a6d4c), [`346892210`](https://github.com/vercel/vercel/commit/3468922108f411482a72acd0331f0f2ee52a6d4c), [`a6de052ed`](https://github.com/vercel/vercel/commit/a6de052ed2f09cc80bf4c2d0f06bedd267a63cdc)]:
  - @vercel/next@3.8.7
  - @vercel/static-build@1.3.38
  - @vercel/build-utils@6.8.0
  - @vercel/remix-builder@1.8.15
  - @vercel/node@2.15.3

## 30.2.3

### Patch Changes

- [cli] do not force auto-assign value on deployments ([#10110](https://github.com/vercel/vercel/pull/10110))

- Updated dependencies [[`91406abdb`](https://github.com/vercel/vercel/commit/91406abdb0c332152fc6c7c1e4bd3a872b084434), [`2230ea6cc`](https://github.com/vercel/vercel/commit/2230ea6cc1b84c1f03227a4e197b7684635b5955), [`8b3a4146a`](https://github.com/vercel/vercel/commit/8b3a4146af68d2b7288c80a5b919d832dba929b5)]:
  - @vercel/node@2.15.2
  - @vercel/remix-builder@1.8.14
  - @vercel/static-build@1.3.37

## 30.2.2

### Patch Changes

- [cli] vc env pull should add `.env*.local` to `.gitignore` ([#10085](https://github.com/vercel/vercel/pull/10085))

- [cli] Fix team validation bug where you are apart of a team ([#10092](https://github.com/vercel/vercel/pull/10092))

- Add support for `vc dev` command with repo link ([#10082](https://github.com/vercel/vercel/pull/10082))

- Add support for `vc deploy --prebuilt` command with repo link ([#10083](https://github.com/vercel/vercel/pull/10083))

- Move readme copy logic to a helper function for `vc link` ([#10084](https://github.com/vercel/vercel/pull/10084))

- Add support for `vc pull` command with repo link ([#10078](https://github.com/vercel/vercel/pull/10078))

- Add support for `vc build` command with repo link ([#10075](https://github.com/vercel/vercel/pull/10075))

## 30.2.1

### Patch Changes

- Updated dependencies [[`a04bf557f`](https://github.com/vercel/vercel/commit/a04bf557fc6e1080a117428977d0993dec78b004)]:
  - @vercel/node@2.15.1
  - @vercel/static-build@1.3.36

## 30.2.0

### Minor Changes

- [node] Add isomorphic functions ([#9947](https://github.com/vercel/vercel/pull/9947))

### Patch Changes

- Add `client.fetchPaginated()` helper function ([#10054](https://github.com/vercel/vercel/pull/10054))

- Updated dependencies [[`bc5afe24c`](https://github.com/vercel/vercel/commit/bc5afe24c4547dbf798b939199e8212c4b34038e), [`49c717856`](https://github.com/vercel/vercel/commit/49c7178567ec5bcebe633b598c8c9c0e1aa40fbb), [`0039c8b5c`](https://github.com/vercel/vercel/commit/0039c8b5cea975316a62c4f6aaca5d66d731cc0d)]:
  - @vercel/node@2.15.0
  - @vercel/remix-builder@1.8.13
  - @vercel/static-build@1.3.35

## 30.1.2

### Patch Changes

- Publish missing build-utils ([`cd35071f6`](https://github.com/vercel/vercel/commit/cd35071f609d615d47bc04634c123b33768436cb))

- Updated dependencies [[`cd35071f6`](https://github.com/vercel/vercel/commit/cd35071f609d615d47bc04634c123b33768436cb)]:
  - @vercel/build-utils@6.7.5
  - @vercel/node@2.14.5
  - @vercel/remix-builder@1.8.12
  - @vercel/static-build@1.3.34

## 30.1.1

### Patch Changes

- [cli] vc build ignore '.env\*' & ignore files for '@vercel/static' ([#10056](https://github.com/vercel/vercel/pull/10056))

- [cli] Ensure .npmrc does not contain use-node-version ([#10049](https://github.com/vercel/vercel/pull/10049))

## 30.1.0

### Minor Changes

- New `vc promote` command ([#9984](https://github.com/vercel/vercel/pull/9984))

### Patch Changes

- Support `deploy` subcommand in "repo linked" mode ([#10013](https://github.com/vercel/vercel/pull/10013))

- [cli] Update `vc rollback` to use `lastRequestAlias` instead of `lastRollbackTarget` ([#10019](https://github.com/vercel/vercel/pull/10019))

- Fix `--cwd` flag with a relative path for `env`, `link`, `promote`, and `rollback` subcommands ([#10031](https://github.com/vercel/vercel/pull/10031))

- Updated dependencies [[`c6c19354e`](https://github.com/vercel/vercel/commit/c6c19354e852cfc1338b223058c4b07fdc71c723), [`b56ac2717`](https://github.com/vercel/vercel/commit/b56ac2717d6769eb400f9746f0a05431929b4501), [`c63679ea0`](https://github.com/vercel/vercel/commit/c63679ea0a6bc48c0759ccf3c0c0a8106bd324f0), [`c7bcea408`](https://github.com/vercel/vercel/commit/c7bcea408131df2d65338e50ce319a6d8e4a8a82)]:
  - @vercel/next@3.8.6
  - @vercel/build-utils@6.7.4
  - @vercel/node@2.14.4
  - @vercel/remix-builder@1.8.11
  - @vercel/static-build@1.3.33

## 30.0.0

### Major Changes

- Change `vc env pull` default output file to `.env.local` ([#9892](https://github.com/vercel/vercel/pull/9892))

- Remove `--platform-version` global common arg ([#9807](https://github.com/vercel/vercel/pull/9807))

### Minor Changes

- [cli] implement `vc deploy --prod --skip-build` ([#9836](https://github.com/vercel/vercel/pull/9836))

- New `vc redeploy` command ([#9956](https://github.com/vercel/vercel/pull/9956))

### Patch Changes

- Fix `vercel git connect` command when passing a URL parameter ([#9967](https://github.com/vercel/vercel/pull/9967))

## 29.4.0

### Minor Changes

- Add `vercel link --repo` flag to link to repository (multiple projects), rather than an individual project (alpha) ([#8931](https://github.com/vercel/vercel/pull/8931))

## 29.3.6

### Patch Changes

- Updated dependencies []:
  - @vercel/static-build@1.3.32

## 29.3.5

### Patch Changes

- Updated dependencies [[`2c950d47a`](https://github.com/vercel/vercel/commit/2c950d47aeb22a3de16f983259ea6f37a4555189), [`71b9f3a94`](https://github.com/vercel/vercel/commit/71b9f3a94b7922607f8f24bf7b2bd1742e62cc05), [`f00b08a82`](https://github.com/vercel/vercel/commit/f00b08a82085c3a63059f34f67f10ced92f2979c)]:
  - @vercel/static-build@1.3.31
  - @vercel/build-utils@6.7.3
  - @vercel/next@3.8.5
  - @vercel/node@2.14.3
  - @vercel/remix-builder@1.8.10

## 29.3.4

### Patch Changes

- Updated dependencies [[`67e556bc8`](https://github.com/vercel/vercel/commit/67e556bc80c821c233120a2ec1611adb8e195baa), [`ba10fb4dd`](https://github.com/vercel/vercel/commit/ba10fb4dd4155a75df79b98a0c43a6c42eac7b62)]:
  - @vercel/remix-builder@1.8.9
  - @vercel/next@3.8.4

## 29.3.3

### Patch Changes

- Updated dependencies [[`6c6f3ce9d`](https://github.com/vercel/vercel/commit/6c6f3ce9d228b1e038641e4bafb38c3487e7dff7)]:
  - @vercel/next@3.8.3

## 29.3.2

### Patch Changes

- [vc dev] Fix serverless function size limit condition ([#9961](https://github.com/vercel/vercel/pull/9961))

## 29.3.1

### Patch Changes

- Sort environment variables alphabetically in `vercel env pull` ([#9949](https://github.com/vercel/vercel/pull/9949))
- Skip 50MB zip size limit for Python ([#9944](https://github.com/vercel/vercel/pull/9944))

## 29.3.0

### Minor Changes

- [cli] remove `vc rollback` beta label ([#9928](https://github.com/vercel/vercel/pull/9928))

## 29.2.1

### Patch Changes

- Updated dependencies [[`6d5983eaa`](https://github.com/vercel/vercel/commit/6d5983eaaefe3fd2204f49c3228718ac64a452e3)]:
  - @vercel/remix-builder@1.8.8
