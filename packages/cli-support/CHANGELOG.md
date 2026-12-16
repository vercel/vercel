# @vercel/cli-support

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
- Updated dependencies [6cbbf06]
- Updated dependencies [b4fd1ec]
- Updated dependencies [475b4f2]
- Updated dependencies [22e53a8]
- Updated dependencies [75c70c6]
- Updated dependencies [2ec8f0e]
  - @vercel/container@36.0.0
  - @vercel/backends@36.0.0
  - @vercel/build-utils@15.14.0
  - @vercel/go@39.0.0
  - @vercel/hydrogen@37.0.0
  - @vercel/next@40.0.0
  - @vercel/node@41.0.0
  - @vercel/python@42.0.0
  - @vercel/remix-builder@41.0.0
  - @vercel/ruby@38.0.0
  - @vercel/rust@37.0.0
  - @vercel/static-build@38.0.0
  - @vercel/elysia@36.0.0
  - @vercel/express@36.0.0
  - @vercel/fastify@36.0.0
  - @vercel/h3@36.0.0
  - @vercel/hono@36.0.0
  - @vercel/koa@36.0.0
  - @vercel/nestjs@36.0.0
  - @vercel/redwood@38.0.0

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
- Updated dependencies [9e10186]
- Updated dependencies [a5dd3aa]
- Updated dependencies [c0404b1]
- Updated dependencies [f20a6d7]
- Updated dependencies [dcc9399]
  - @vercel/backends@35.0.0
  - @vercel/express@35.0.0
  - @vercel/hono@35.0.0
  - @vercel/next@39.0.0
  - @vercel/node@40.0.0
  - @vercel/redwood@37.0.0
  - @vercel/remix-builder@40.0.0
  - @vercel/build-utils@15.13.0
  - @vercel/container@35.0.0
  - @vercel/python@41.0.0
  - @vercel/elysia@35.0.0
  - @vercel/fastify@35.0.0
  - @vercel/h3@35.0.0
  - @vercel/koa@35.0.0
  - @vercel/nestjs@35.0.0
  - @vercel/go@38.0.0
  - @vercel/hydrogen@36.0.0
  - @vercel/ruby@37.0.0
  - @vercel/rust@36.0.0
  - @vercel/static-build@37.0.0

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
- Updated dependencies [bb5190c]
- Updated dependencies [3773fab]
- Updated dependencies [1b9ed7d]
- Updated dependencies [f3f8833]
- Updated dependencies [49d3052]
- Updated dependencies [9e9c9e6]
  - @vercel/backends@34.0.1
  - @vercel/container@34.1.0
  - @vercel/next@38.0.1
  - @vercel/static-build@36.0.1
  - @vercel/build-utils@15.12.1
  - @vercel/cli-auth@0.4.5
  - @vercel/cli-config@0.5.1
  - @vercel/detect-agent@2.0.0
  - @vercel/elysia@34.0.1
  - @vercel/express@34.0.1
  - @vercel/fastify@34.0.1
  - @vercel/go@37.0.1
  - @vercel/h3@34.0.1
  - @vercel/hono@34.0.1
  - @vercel/hydrogen@35.0.1
  - @vercel/koa@34.0.1
  - @vercel/nestjs@34.0.1
  - @vercel/node@39.0.1
  - @vercel/python@40.0.1
  - @vercel/python-analysis@0.16.1
  - @vercel/redwood@36.0.1
  - @vercel/remix-builder@39.0.1
  - @vercel/rust@35.0.1
  - @vercel/ruby@36.0.1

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
- Updated dependencies [8123965]
- Updated dependencies [247d749]
- Updated dependencies [a93080c]
- Updated dependencies [ffcf491]
- Updated dependencies [3aedcde]
  - @vercel/detect-agent@1.2.8
  - @vercel/build-utils@15.12.0
  - @vercel/container@34.0.0
  - @vercel/next@38.0.0
  - @vercel/python@40.0.0
  - @vercel/backends@34.0.0
  - @vercel/elysia@34.0.0
  - @vercel/express@34.0.0
  - @vercel/fastify@34.0.0
  - @vercel/go@37.0.0
  - @vercel/h3@34.0.0
  - @vercel/hono@34.0.0
  - @vercel/hydrogen@35.0.0
  - @vercel/koa@34.0.0
  - @vercel/nestjs@34.0.0
  - @vercel/node@39.0.0
  - @vercel/redwood@36.0.0
  - @vercel/remix-builder@39.0.0
  - @vercel/ruby@36.0.0
  - @vercel/rust@35.0.0
  - @vercel/static-build@36.0.0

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
- Updated dependencies [a298d8d]
- Updated dependencies [683841a]
- Updated dependencies [55cde0d]
  - @vercel/backends@33.0.0
  - @vercel/build-utils@15.11.0
  - @vercel/next@37.0.0
  - @vercel/container@33.0.0
  - @vercel/elysia@33.0.0
  - @vercel/express@33.0.0
  - @vercel/fastify@33.0.0
  - @vercel/go@36.0.0
  - @vercel/h3@33.0.0
  - @vercel/hono@33.0.0
  - @vercel/hydrogen@34.0.0
  - @vercel/koa@33.0.0
  - @vercel/nestjs@33.0.0
  - @vercel/node@38.0.0
  - @vercel/python@39.0.0
  - @vercel/redwood@35.0.0
  - @vercel/remix-builder@38.0.0
  - @vercel/ruby@35.0.0
  - @vercel/rust@34.0.0
  - @vercel/static-build@35.0.0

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
- Updated dependencies [e48bd12]
  - @vercel/python@38.0.1
  - @vercel/container@32.0.0
  - @vercel/node@37.0.0
  - @vercel/static-build@34.0.0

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
- Updated dependencies [be58945]
- Updated dependencies [60a8a28]
- Updated dependencies [0643be3]
- Updated dependencies [71d541b]
- Updated dependencies [615a445]
- Updated dependencies [bfbd4ee]
- Updated dependencies [878a06e]
- Updated dependencies [e307c03]
- Updated dependencies [b0e7468]
- Updated dependencies [529bd07]
- Updated dependencies [e857472]
  - @vercel/build-utils@15.10.0
  - @vercel/cli-config@0.5.0
  - @vercel/container@32.0.0
  - @vercel/python@38.0.0
  - @vercel/next@36.0.0
  - @vercel/backends@32.0.0
  - @vercel/cli-auth@0.4.4
  - @vercel/elysia@32.0.0
  - @vercel/express@32.0.0
  - @vercel/fastify@32.0.0
  - @vercel/go@35.0.0
  - @vercel/h3@32.0.0
  - @vercel/hono@32.0.0
  - @vercel/hydrogen@33.0.0
  - @vercel/koa@32.0.0
  - @vercel/nestjs@32.0.0
  - @vercel/node@37.0.0
  - @vercel/redwood@34.0.0
  - @vercel/remix-builder@37.0.0
  - @vercel/ruby@34.0.0
  - @vercel/rust@33.0.0
  - @vercel/static-build@34.0.0

## 68.6.0

### Minor Changes

- 5883f6a: Add a hidden vercel drives files inspect command to show the type, size, mode, and modification time of a file in a drive.
- 248a84f: Add a hidden vercel drives files list command to list the files in a drive or a drive snapshot.

### Patch Changes

- 248a84f: `vercel drives` now finds the linked project from the files on disk and starts no Git process.
- b693c20: `vercel deploy` now uploads `.dockerignore` files, so a container build from the CLI applies the same ignore rules as a build from Git. `@vercel/static` and `@vercel/static-build` leave `.dockerignore` and `.containerignore` out of the static files they collect from the project root or an output directory.
- Updated dependencies [c0f95d4]
- Updated dependencies [5de3cb3]
- Updated dependencies [b693c20]
  - @vercel/next@35.0.1
  - @vercel/static-build@33.0.1
  - @vercel/container@31.0.0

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
- Updated dependencies [d4d8d04]
- Updated dependencies [c044794]
- Updated dependencies [0feef18]
  - @vercel/build-utils@15.9.0
  - @vercel/node@36.0.0
  - @vercel/remix-builder@36.0.0
  - @vercel/redwood@33.0.0
  - @vercel/hydrogen@32.0.0
  - @vercel/backends@31.0.0
  - @vercel/static-build@33.0.0
  - @vercel/next@35.0.0
  - @vercel/python@37.0.0
  - @vercel/container@31.0.0
  - @vercel/elysia@31.0.0
  - @vercel/express@31.0.0
  - @vercel/fastify@31.0.0
  - @vercel/go@34.0.0
  - @vercel/h3@31.0.0
  - @vercel/hono@31.0.0
  - @vercel/koa@31.0.0
  - @vercel/nestjs@31.0.0
  - @vercel/ruby@33.0.0
  - @vercel/rust@32.0.0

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
- Updated dependencies [a2c81d5]
- Updated dependencies [3f46208]
- Updated dependencies [12cfca2]
- Updated dependencies [fe950dd]
- Updated dependencies [c395a25]
- Updated dependencies [41ecd13]
- Updated dependencies [9fef424]
  - @vercel/build-utils@15.8.0
  - @vercel/container@30.0.0
  - @vercel/go@33.0.0
  - @vercel/next@34.0.0
  - @vercel/rust@31.0.0
  - @vercel/python@36.0.0
  - @vercel/ruby@32.0.0
  - @vercel/static-build@32.0.0
  - @vercel/backends@30.0.0
  - @vercel/elysia@30.0.0
  - @vercel/express@30.0.0
  - @vercel/fastify@30.0.0
  - @vercel/h3@30.0.0
  - @vercel/hono@30.0.0
  - @vercel/hydrogen@31.0.0
  - @vercel/koa@30.0.0
  - @vercel/nestjs@30.0.0
  - @vercel/node@35.0.0
  - @vercel/redwood@32.0.0
  - @vercel/remix-builder@35.0.0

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
- 5f8ac2d: `vercel project buy speed-insights-plus` and `vercel project cancel speed-insights-plus` now take whether anything was bought or canceled from the API's answer, instead of working it out from the project they read first. The result is the same, and it stays right when the project changes between the two requests.
- d383a89: Telemetry now records what `vercel teams invite` and `vercel redeploy --approve-commit-author` did to a team's members. `teams invite` records how many emails it was given and how many invites were sent or failed, never the emails. `redeploy` records whether the commit author was added to the team, which action the API asked for, and whether the API said it adds a paid seat.
- 66c847b: Track the requested instances and result for `vercel daemons scale`, the result for `vercel vcr push`, and the billing tier and result for `vercel microfrontends create-group` and `add-to-group` in telemetry.
- Updated dependencies [fbe7652]
- Updated dependencies [e2bca18]
- Updated dependencies [f1b8364]
- Updated dependencies [4063add]
- Updated dependencies [02598c4]
  - @vercel/next@33.0.1
  - @vercel/container@29.1.0
  - @vercel/python@35.0.1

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
- Updated dependencies [4f832e2]
- Updated dependencies [a05e371]
- Updated dependencies [04322ca]
- Updated dependencies [634ff5b]
- Updated dependencies [6b2ff2e]
- Updated dependencies [ec96236]
- Updated dependencies [db4712d]
- Updated dependencies [f7a7529]
  - @vercel/build-utils@15.7.0
  - @vercel/static-build@31.0.0
  - @vercel/container@29.0.0
  - @vercel/python-analysis@0.16.0
  - @vercel/next@33.0.0
  - @vercel/backends@29.0.0
  - @vercel/elysia@29.0.0
  - @vercel/express@29.0.0
  - @vercel/fastify@29.0.0
  - @vercel/go@32.0.0
  - @vercel/h3@29.0.0
  - @vercel/hono@29.0.0
  - @vercel/hydrogen@30.0.0
  - @vercel/koa@29.0.0
  - @vercel/nestjs@29.0.0
  - @vercel/node@34.0.0
  - @vercel/python@35.0.0
  - @vercel/redwood@31.0.0
  - @vercel/remix-builder@34.0.0
  - @vercel/ruby@31.0.0
  - @vercel/rust@30.0.0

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

- f20c8dc: Temporary deployments no longer follow symbolic links when they read, write, or remove `.vercel/anonymous.json`.
- e08d853: `vercel api --generate curl` now shell-quotes the URL and header names in the printed command, and rejects non-standard HTTP methods and invalid header names instead of printing them.
- 1ca0109: `vercel api` sends organization-scope requests without the current team. This includes each path under `/v1/organizations/{organizationId}` and each request with an `orgId` query parameter. Before, the API returned 400 `ambiguous_scope` for these requests.
- c217521: `vercel blob get --output` writes the download to an exclusive temporary file in the destination directory and publishes it with a rename, so a symbolic link at the destination is refused instead of followed and an interrupted transfer no longer truncates the existing file. An existing output file keeps its permissions, and a failing download is reported by the command instead of the fatal-error handler.
- 0489da1: `vercel board <command> --json` writes a failure's error document to stderr, as the commands on the `--json` output contract (`startJsonOutput`, like `docs`, `kb` and `drives`) do, so stdout holds only results.
- 5f6205d: `vercel billing budgets set --product <name> --pause` pauses the product's usage at 100% when the API reports the product as pausable. Other products still reject `--pause`.
- 48fc337: `vercel billing budgets inspect --organization` shows the organization's spend this cycle against its budget, instead of `—`.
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
- 7ad40e2: `vercel dev` now runs the top-level `proxy` before routing requests to `experimentalServices`, so the proxy can deny, rewrite or add headers to them, as in production.
- fa589f8: Install detection for `vercel doctor`, `vercel version`, and `vercel upgrade` no longer runs npm, pnpm, Yarn, or Bun in a shared temporary directory such as `/tmp`. It reads the files of the install to find the package manager that wrote them, starts that package manager by its absolute path in a directory that only the current user can write to, and turns off the settings that let a file outside the install name the program to run. `vercel upgrade` starts its own package manager commands the same way.
- d2ed48e: `vercel doctor` now finds the repository from the files on disk and starts no Git process. The startup check for a folder that has the name of a command does the same. A Git worktree or a submodule resolves from its `.git` pointer file.
- 7033dfe: `vercel drains update` no longer sends a drain's stored delivery headers to an endpoint on a different origin without asking; a run that cannot prompt needs `--yes`. Changing only the path of the same endpoint keeps the headers, as before, and `--header` still replaces them. The suggested `--yes` command leaves out a new signing secret (`--secret -`) and an endpoint with credentials, a path or a query (`"<url>"`).
- 824ea93: `vercel env add` and `vercel env update` read a SvelteKit project's `kit.env.publicPrefix` from the config object that `svelte.config.js` exports, so a comment or a different object cannot hide the configured prefix. When the prefix is not a plain string in that object, or the file cannot be read, they refuse a new Secret, because SvelteKit can expose it to the browser. A rename that keeps a variable private removes each public prefix from the name, and is not offered when no private name exists.
- c49a45b: `vercel env pull` and `vercel pull` also refuse a symbolic link at a directory in the path of the env file. The check covers each directory below the working directory, or below the repository root for a repository link. `vercel pull` checks the path of `.vercel/project.json` before the download, does not write the project settings through a symbolic link, and replaces the file atomically. A destination that is not a regular file is refused. Each refusal is an error with a recovery command (`env_file_symlink` or `unsafe_write_path` in JSON).
- dddaca3: `vercel env pull` and `vercel pull` refuse to write through a symbolic link at the env file path and replace the file atomically with a private (0600) file instead of writing in place. A command that runs the pull after its own work (`vercel link`, `vercel integration add`, `vercel blob create-store`, `vercel blob delete-store`) prints a warning for the symbolic link and continues.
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
- 33d9740: `vercel vcr login` now refuses to authenticate to a registry outside Vercel's own hosts, so a `VERCEL_VCR_REGISTRY` value inherited from a project or local env file can no longer forward the freshly minted project token to another server.
- 387104b: `vercel deploy --verify` now sends the project's Protection Bypass for Automation secret only to the deployment's generated URL on a Vercel domain, and only after Deployment Protection, not the app, blocked the request. A production alias or custom domain is loaded without credentials, so a 401 or 403 from an app on a public production domain is reported as it is.
- 353cc04: Suggested `vercel` commands now quote any argument the shell would split or interpret, so values such as branch names, team names, environment names and DNS record data stay one argument when the suggestion is copied and run.
- 503369e: `vercel vcr build` and `vercel vcr push` now log only the engine, the operation and the destination image instead of the full argument list, and no longer print the engine command line when the engine is killed or fails to start, so credentials passed through to the container engine no longer appear in terminal or CI logs.
- 86b432f: The help for `vercel list` and `vercel project protection disable` now says what `--yes` does there: nothing. It is accepted so scripts that pass it keep working, and neither command ever asks for confirmation.
- Updated dependencies [fcc7f83]
- Updated dependencies [fc89105]
- Updated dependencies [48e2a4d]
- Updated dependencies [62b4c1a]
- Updated dependencies [0572bb0]
- Updated dependencies [86416bb]
- Updated dependencies [cd35f6a]
- Updated dependencies [9daaa39]
- Updated dependencies [e3cc0b2]
- Updated dependencies [aa77105]
- Updated dependencies [9db4e89]
- Updated dependencies [31f4f5d]
- Updated dependencies [5bb1bbf]
- Updated dependencies [f64d637]
- Updated dependencies [e171f62]
  - @vercel/backends@28.0.0
  - @vercel/express@28.0.0
  - @vercel/hono@28.0.0
  - @vercel/python-analysis@0.15.4
  - @vercel/cli-auth@0.4.3
  - @vercel/container@28.0.0
  - @vercel/next@32.0.0
  - @vercel/python@34.0.0
  - @vercel/rust@29.0.0
  - @vercel/build-utils@15.6.0
  - @vercel/static-build@30.0.0
  - @vercel/elysia@28.0.0
  - @vercel/fastify@28.0.0
  - @vercel/go@31.0.0
  - @vercel/h3@28.0.0
  - @vercel/hydrogen@29.0.0
  - @vercel/koa@28.0.0
  - @vercel/nestjs@28.0.0
  - @vercel/node@33.0.0
  - @vercel/redwood@30.0.0
  - @vercel/remix-builder@33.0.0
  - @vercel/ruby@30.0.0

## 66.6.0

### Minor Changes

- 916cfd8: `vercel flags override` no longer needs a `FLAGS_SECRET`. Without one, or with `--environment` or `--project`, Vercel signs the overrides for one environment of the project (default: development, valid for 1 hour, at most 1 day). The Flags SDK accepts the signed token in the `vercel-flag-overrides` cookie, whether or not the project has a `FLAGS_SECRET`. `--decrypt` also prints the overrides of a signed token.
- 8b2a716: Add a hidden `vercel oidc-policies` command to list, inspect, create, update, and delete a team's OIDC policies for Vercel CLI, Turborepo CLI, and Vercel Container Registry. It works with app tokens, including ones that can't read their team.
- 3b0b016: Remove `vercel billing contract` and its deprecated `vercel contract` alias. The `/v1/billing/contract-commitments` API endpoint it read is being removed, and there is no replacement command.

### Patch Changes

- Updated dependencies [81a3f12]
  - @vercel/next@31.0.2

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
- Updated dependencies [d6cf868]
  - @vercel/next@31.0.1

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
- Updated dependencies [200bff2]
- Updated dependencies [a35a659]
- Updated dependencies [88289f2]
  - @vercel/build-utils@15.5.0
  - @vercel/next@31.0.0
  - @vercel/python@33.0.0
  - @vercel/backends@27.0.0
  - @vercel/container@27.0.0
  - @vercel/elysia@27.0.0
  - @vercel/express@27.0.0
  - @vercel/fastify@27.0.0
  - @vercel/go@30.0.0
  - @vercel/h3@27.0.0
  - @vercel/hono@27.0.0
  - @vercel/hydrogen@28.0.0
  - @vercel/koa@27.0.0
  - @vercel/nestjs@27.0.0
  - @vercel/node@32.0.0
  - @vercel/redwood@29.0.0
  - @vercel/remix-builder@32.0.0
  - @vercel/ruby@29.0.0
  - @vercel/rust@28.0.0
  - @vercel/static-build@29.0.0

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
- Updated dependencies [5c8da47]
  - @vercel/python@32.1.0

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
- Updated dependencies [0204705]
- Updated dependencies [f5b49c5]
- Updated dependencies [f32d550]
- Updated dependencies [ec6c082]
  - @vercel/next@30.1.0
  - @vercel/container@26.1.0
  - @vercel/build-utils@15.4.2
  - @vercel/backends@26.0.2
  - @vercel/elysia@26.0.2
  - @vercel/express@26.0.2
  - @vercel/fastify@26.0.2
  - @vercel/go@29.0.2
  - @vercel/h3@26.0.2
  - @vercel/hono@26.0.2
  - @vercel/hydrogen@27.0.2
  - @vercel/koa@26.0.2
  - @vercel/nestjs@26.0.2
  - @vercel/node@31.0.2
  - @vercel/python@32.0.2
  - @vercel/redwood@28.0.2
  - @vercel/remix-builder@31.0.2
  - @vercel/ruby@28.0.2
  - @vercel/rust@27.0.2
  - @vercel/static-build@28.0.2

## 65.17.0

### Minor Changes

- 9cda978: `vercel ai-gateway budgets set` and `budgets remove` accept `--message <TEXT>`, the reason for the change. The reason is recorded with the change in the team's activity log and shown as `Reason` in the output. It works for team, project, user, and API key budgets and with `--default`, is optional, and takes up to 500 characters. Declining the confirmation in `budgets remove` (and `budgets defaults remove`) now exits with code 130 instead of 0.
- a977384: Show the invoice email, company name, billing address, tax ID, purchase order, and invoice language in `vercel billing overview`.

### Patch Changes

- 5101269: Emit package manifests for daemon builds.
- 9d50eb8: Run JavaScript and TypeScript schedules from a file's default export. A schedule whose `entrypoint` is a `.js`, `.mjs`, `.ts`, `.mts` or `.cts` file, such as `"jobs": { "root": "jobs", "entrypoint": "cleanup.ts" }`, builds as a `@vercel/backends` service named after the schedule, in its `root`. The file's `export const config` sets the `schedule`, `timezone`, `jitter`, `maxDuration` and `regions`, and the schedule is named `<service>.<file name>`, or `<service>.<name>` when `config` sets `name`. Each firing calls the default export with the schedule's metadata. An app build that picks a schedule's entrypoint, such as `server.ts` with the Node preset, fails. Node.js schedules are experimental: the build requires the environment variable `VERCEL_EXPERIMENTAL_NODE_SCHEDULES=1`.
- 160d952: Run Python schedules in-process from the `@schedule` handlers a module declares. A schedule whose `entrypoint` is a Python module path, such as `"jobs": { "root": "jobs", "entrypoint": "tasks" }`, builds as a service named after the schedule, in its `root` like a command schedule. The build imports the module and creates a schedule for each `@schedule`, named `<service>.<schedule name>`, with its cron, timezone, and jitter. A schedule can set the `max_duration` and `regions` of its function. Schedules with the same settings share a function, which runs the handler of the schedule that each firing names: `schedules` for schedules that set none, and a name from the settings for each other combination, such as `schedules-fra1-15m`. A module entrypoint rejects `schedule`, `timezone`, and `jitter`. Python schedules are experimental: the build requires the environment variable `VERCEL_EXPERIMENTAL_PYTHON_SCHEDULES=1`.

  `@vercel/build-utils` builders can return `schedules` from `build`.

- Updated dependencies [5101269]
- Updated dependencies [9d50eb8]
- Updated dependencies [160d952]
- Updated dependencies [9d50eb8]
  - @vercel/build-utils@15.4.1
  - @vercel/container@26.0.1
  - @vercel/backends@26.0.1
  - @vercel/python@32.0.1
  - @vercel/elysia@26.0.1
  - @vercel/express@26.0.1
  - @vercel/fastify@26.0.1
  - @vercel/go@29.0.1
  - @vercel/h3@26.0.1
  - @vercel/hono@26.0.1
  - @vercel/hydrogen@27.0.1
  - @vercel/koa@26.0.1
  - @vercel/nestjs@26.0.1
  - @vercel/next@30.0.1
  - @vercel/node@31.0.1
  - @vercel/redwood@28.0.1
  - @vercel/remix-builder@31.0.1
  - @vercel/ruby@28.0.1
  - @vercel/rust@27.0.1
  - @vercel/static-build@28.0.1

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
- Updated dependencies [35cdb23]
- Updated dependencies [5f95f04]
- Updated dependencies [4a4ac86]
- Updated dependencies [9d7000b]
- Updated dependencies [b026b97]
- Updated dependencies [49b35c5]
- Updated dependencies [78381bc]
- Updated dependencies [2ecb4f4]
- Updated dependencies [d92b1fb]
- Updated dependencies [598ca10]
- Updated dependencies [aaceb12]
  - @vercel/container@26.0.0
  - @vercel/build-utils@15.4.0
  - @vercel/next@30.0.0
  - @vercel/python@32.0.0
  - @vercel/node@31.0.0
  - @vercel/backends@26.0.0
  - @vercel/elysia@26.0.0
  - @vercel/express@26.0.0
  - @vercel/fastify@26.0.0
  - @vercel/go@29.0.0
  - @vercel/h3@26.0.0
  - @vercel/hono@26.0.0
  - @vercel/hydrogen@27.0.0
  - @vercel/koa@26.0.0
  - @vercel/nestjs@26.0.0
  - @vercel/redwood@28.0.0
  - @vercel/remix-builder@31.0.0
  - @vercel/ruby@28.0.0
  - @vercel/rust@27.0.0
  - @vercel/static-build@28.0.0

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
- Updated dependencies [53e288c]
- Updated dependencies [e0f6b91]
- Updated dependencies [06baad2]
- Updated dependencies [06baad2]
- Updated dependencies [06baad2]
- Updated dependencies [06baad2]
- Updated dependencies [06baad2]
- Updated dependencies [cee4c9b]
  - @vercel/cli-config@0.4.0
  - @vercel/go@28.0.2
  - @vercel/next@29.1.0
  - @vercel/container@25.0.3
  - @vercel/rust@26.0.2
  - @vercel/python@31.0.2
  - @vercel/cli-auth@0.4.2
  - @vercel/node@30.0.0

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
- Updated dependencies [2998e1c]
- Updated dependencies [13abf39]
- Updated dependencies [ea0f4fe]
- Updated dependencies [3388a38]
  - @vercel/cli-config@0.3.8
  - @vercel/python@31.0.1
  - @vercel/container@25.0.2
  - @vercel/go@28.0.1
  - @vercel/rust@26.0.1
  - @vercel/cli-auth@0.4.1
  - @vercel/node@30.0.0

## 65.13.0

### Patch Changes

- 247ac24: `vercel doctor` lists every Vercel CLI install on your PATH and warns when there's more than one. It suggests the Vercel installer when you don't have it, or which copy to remove when another one runs before it. A failed `vercel upgrade` now points to `vercel doctor`.
- 112700d: Deploying a lone HTML page (`vercel report.html`, or a plain HTML folder with no `index.html`) now also serves it at `/`, so the printed URL opens the page instead of a 404. `@vercel/client` adds the `servePageAtRoot` option for this.
- b705cfa: Make the Nitro service build tests accept any route chunk name, since Rollup 4.68 names `index` chunks after their directory.
- b00ef75: Setting up a plain HTML folder now prints `Detected static site` instead of "No framework detected" and the npm defaults, and no longer asks for its code directory.
- b8a0132: A project whose only workloads are a daemon or command schedule rooted at the project root now builds without static files, instead of failing because the static build would publish the workload's sources. If `outputDirectory` is set but missing or empty, the build fails with an error that names it.

## 65.12.1

### Patch Changes

- f9ab751: A daemon builds with its `root` as the work path, like a service. A `root` that is missing or isn't a directory now fails with a configuration error before the image build, and a `builds` entry that sets `config.daemon` now fails instead of building an image that's never deployed.
- 72dbe4c: `vercel dev --tunnel` takes its URL's name from api-dev-tunnel, which ends it with a random suffix, like a sandbox URL's, so it can't be guessed: `tun-<team>-<project>-<suffix>`, or `<name>-<suffix>` with `--tunnel=<name>`, which the service checks. The suffix stays the same while the tunnel is in use, so the URL does across reconnects, route changes and restarts of `vercel dev`. The first run after upgrading deploys a new proxy, which deletes the old one and with it the URL without a suffix.
- 1dd1bc5: `vercel promote`, `vercel rollback`, and `vercel rolling-release` no longer read the team before their own request. A token that can act on the team's deployments but can't read the team (for example, an app token without `read:team`) no longer fails with "You are not authorized (403)" up front; the command's own request is still authorized by the API as before.
- cb2655a: Add `vercel tunnel --port <PORT>`, hidden for now: it gives a server already running on this machine a public URL, like `vercel dev --tunnel` does for the dev server, and forwards every request to it. `--name <LABEL>` picks the URL's name. api-dev-tunnel now decides who can use tunnels, per user, team or project, so `vercel dev --tunnel` no longer checks the team itself, and both commands say they're not available to a caller who isn't allowed, including when access is removed while a tunnel is open.
- Updated dependencies [f9ab751]
  - @vercel/container@25.0.1

## 65.12.0

### Minor Changes

- 37ce068: The `vercel` package now contains only its launcher. The JS CLI moves to `@vercel/cli-support`, a dependency of `vercel` installed on every platform, which the launcher runs where the native binary can't. Launches that fall back to the JS CLI report `launcher: cli-support` instead of `dist`.
- e29c83e: Container services and daemons can build one stage of a multi-stage Dockerfile by naming it after `#` in `entrypoint`, like `Dockerfile#worker` (`docker build --target worker`), so several of them can share one Dockerfile. Command schedules accept the same `entrypoint` form.
- 392a7ba: On macOS, Linux and Windows x64/arm64, `vercel` now always runs the native binary. `VERCEL_CLI_USE_NATIVE_BINARY=0` and `"useNativeBinary": false` no longer switch to the JS CLI; the launcher warns once a day that they no longer apply. The JS CLI still runs when the native binary can't be installed, downloaded or started.

### Patch Changes

- a995013: Build Dockerfile command schedules as private container services rooted at the schedule's `root`, using existing schedule triggers and Build Output API targets. The service root is the schedule image's build context. Reject top-level `functions` keys that name a command schedule's Dockerfile, and exclude service files from unused-function matching. Keep command schedule sources out of static output like daemon sources, through a new `servicesContext` build meta field. `createStaticPublishFilter` replaces `createDaemonStaticFileFilter` and reads both fields from `meta`. Reject schedule roots and Dockerfiles that resolve outside the project.
- c32a5a9: Detect the Container preset on a first deployment even when a daemon builds from the root Dockerfile. A project with a root Dockerfile now deploys it as the app, and a daemon that uses the same Dockerfile runs next to it with its own `command`.
- b6b9884: Added `vercel dr` as an alias for `vercel doctor`.
- 1ce8316: Every failed run now sends an error code to telemetry, not only agent runs. A run that reports no specific code sends `UNCLASSIFIED_ERROR`, and a mistyped command sends `unknown_command`. Error messages are still sent only for agent runs. `vercel dev` agent runs no longer send the same code twice.
- 1e40241: A project's first deployment of up to 1 MB sends its files inline in the create request, so it skips the separate upload and second request. Later deployments, `--prebuilt`, and `--archive` still send file references, so unchanged files aren't sent again. If the API can't store inline files, the deployment is sent again with file references.
- 77fe7c7: Ship koffi only in the native CLI, so installing `vercel` from npm no longer asks pnpm users to approve koffi's install script. `@vercel/cli-auth` now lists koffi as an optional peer dependency, and uses the security chip on macOS and Windows only when koffi is installed.
- 1942e01: When the native package is missing and there's no cache directory to download the binary into, the launcher now reports `cache_unresolved` instead of `target_missing`, with a warning that says so and how to fix it, rather than telling people to reinstall. This happens on Windows when `LOCALAPPDATA` is unset and there's no home directory, as in a sandbox that strips the environment and runs as a user without a profile. `XDG_CACHE_HOME` now sets the cache directory on Windows even then. On a fallback, launcher telemetry also records why the installed native package wasn't used (`launcher_native_package`: `not_found`, `other_version`, or `no_binary`), where `vercel` is installed (`launcher_install`: `npx`, `pnpm_dlx`, `bunx`, `project`, or `global`, never the path), and the Node.js major version (`launcher_node_major`).
- 0bb27d9: `vercel list <app>` now sends the deployments request alongside the project lookup instead of waiting for it.
- e3e9c32: `vercel metrics` now shows the API's validation issues when a query is rejected, such as an aggregation the metric doesn't support, and includes them as `error.issues` in `--json` output.
- 6ecfb34: When a request can't reach the Vercel API, the CLI now says so (`Couldn't reach <host>. <Cause>.`, `network_error` in JSON) instead of reporting an unexpected error, and no longer retries a user lookup for the crash report first, which made the failure take twice as long.
- c80cb17: A command schedule `root` can now point above the project root directory, such as `../..` in a monorepo, like a daemon `root`. Paths outside the repository are still rejected.
- a7f771b: Prevent a static service from publishing other services' source files. Static publishing now skips files under the roots of the project's other services, for example a backend at `server/` when a static service publishes `.`, and warns which service roots were skipped. Publishing a directory that is another service's root fails the build with `INVALID_SERVICE_ROOT`, asking to set `outputDirectory`.
- 805c84f: Telemetry now records the result of each Vercel plugin install from `vercel setup` and from the first-run plugin offer, and whether the offer was accepted, declined, canceled, or timed out.
- 8bf649b: Add tracing spans to the `writeBuildResult` step for builders that return a build output directory, so that the time to merge or clean the build output is visible.
- Updated dependencies [a995013]
- Updated dependencies [9e284ea]
- Updated dependencies [e29c83e]
- Updated dependencies [21c9c54]
- Updated dependencies [096e847]
- Updated dependencies [21c9c54]
- Updated dependencies [c751f7c]
- Updated dependencies [77fe7c7]
- Updated dependencies [1942e01]
- Updated dependencies [e9320e2]
- Updated dependencies [ffeca14]
- Updated dependencies [a7f771b]
  - @vercel/build-utils@15.3.0
  - @vercel/container@25.0.0
  - @vercel/static-build@27.0.0
  - @vercel/go@28.0.0
  - @vercel/rust@26.0.0
  - @vercel/next@29.0.0
  - @vercel/cli-auth@0.4.0
  - @vercel/cli-config@0.3.7
  - @vercel/backends@25.0.0
  - @vercel/elysia@25.0.0
  - @vercel/express@25.0.0
  - @vercel/fastify@25.0.0
  - @vercel/h3@25.0.0
  - @vercel/hono@25.0.0
  - @vercel/hydrogen@26.0.0
  - @vercel/koa@25.0.0
  - @vercel/nestjs@25.0.0
  - @vercel/node@30.0.0
  - @vercel/python@31.0.0
  - @vercel/redwood@27.0.0
  - @vercel/remix-builder@30.0.0
  - @vercel/ruby@27.0.0
