# @vercel/agent-setup

## 1.1.0

### Minor Changes

- 41d26da: fx's proxy mode is now a settings-file move (`kind: 'files'`, macOS and Linux). It writes a `gateway_endpoint` object (`base_url` at the proxy's root, `key_file`) into `~/.fx/settings.json`, merged into the file so every other setting stays, and fx's local token to an owner-only key file beside it, `FX_PROXY_KEY_FILE`, before the settings. While the object is there, fx sends every AI Gateway request to it; undoing the move takes it out. fx takes `127.0.0.1` or `[::1]` and never `localhost`, so a move to a `localhost` root is refused (`bad-base-url`). `planProxy` itself accepts only a `127.0.0.1` or `localhost` root for now, so a `[::1]` root works only through `fx.proxy.plan` and `fx.proxy.endpoint` directly. `FX_HOME` is listed in `relocatedBy`. The move needs fx 0.0.21 or newer: an older fx keeps its current sign-in until it is updated with `fx upgrade`, and the plan's note says so. `FX_GATEWAY_ENDPOINT_MIN_VERSION`, `fxVersionFromBinary` (the version an fx binary holds as `fx/<major>.<minor>.<patch>`) and `fxSupportsGatewayEndpoint` let a host check an installed fx first. `ProxyFilesSupport` gains an optional `unmove(path, before, now, afterSha256?)` for an agent that writes its own settings in ordinary use: the file as it is now with only the move's change put back. With `afterSha256`, the hash of the file as the move wrote it, only that move's change counts, never a later move's. fx's puts back only a `gateway_endpoint` with exactly the move's two members (taken out, or the person's own earlier object restored) and keeps everything fx wrote since. `revertReceipt` uses it, with the entry's hash, for a file changed since the move instead of reporting a conflict, but only for an entry a move wrote with gateway settings alone: receipt entries record `ownerIds` and `proxy` (written by `planProxy`'s plan), so key mode's entries and ones that also changed an MCP entry are never undone this way. A move's files go back together: when one is a conflict or an error (a backup that can't be read is an error), the others of the same agent's move stay as they are and are listed in `RevertResult.held`, so the settings never name a key file that is gone. `fxVersionFromBinary` reads the bytes in place and copies only a few bytes around each match. `fx.proxy.steps` and `fx.proxy.env` are gone. fx's key mode cleans up after a move, so the key takes effect: it takes out a `gateway_endpoint` that names `FX_PROXY_KEY_FILE` and empties that file, and leaves one that names another key file alone.

## 1.0.0

### Major Changes

- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.

## 0.2.0

### Minor Changes

- 03365bc: Add Claude Desktop (`claudeDesktop`, macOS). Proxy mode moves it onto AI Gateway Local in its third-party mode: a profile of its own (`CLAUDE_DESKTOP_PROFILE_ID`, `CLAUDE_DESKTOP_PROFILE_NAME`), a copy of the one applied before with its inference settings at the proxy's `/claude-desktop` route and AI Gateway Local's `token claude-desktop` as its credential helper, applied in place of the old one, which stays as it was. `planProxy` and the proxy plan take `binary`, AI Gateway Local's installed program, which Claude Desktop's plan needs. Key mode gives the steps in the app.

  Kit for Claude Desktop: with `binary`, `proxyMcpFileChanges` writes AI Gateway Local's stdio bridge (`<binary> mcp --agent claude-desktop`) to its claude.ai config, in place of `remote-unsupported`, and Kit's connector to the moved profile when it's there; without it the client is skipped (`no-binary`). Removing takes out the bridge, 1.0's or ours, and Kit's connectors in that profile. `proxyMcpStatus` reads a bridge as `bridge`, with its `command` and `agent`.

  Claude Desktop's moved profile is written owner-only, `mcpSecrets` also masks the `env` and headers of the connectors it copies (`managedMcpServers`), and its bridge refuses an `agent` other than `claude-desktop` (`bad-agent`).

  A later Claude Desktop move copies the profile applied then when it's another one, drops `bootstrap…` settings, and adds web-fetch hosts only when nothing was copied; an unreadable applied profile is noted, and a profile list it can't read refused. Taking Kit out takes its skills instructions out too. The library writer gives a new owner-only file none of its directory's ACL (`keepAccessList` takes `null` for no original).

- bf3298d: Mask AI Gateway Local tokens (`vgl_…`) in diffs and in scrubbed text (logs, setup history errors, diagnostics) wherever they appear, as AI Gateway keys already were, so a preview is safe without passing `mcpSecrets`.
- bf3298d: Write fx and OpenCode MCP servers where their config already keeps them. fx servers go under `mcpServers` (what `fx mcp add` writes) or the older `mcp`, whichever the file uses, and a new file gets `mcpServers`. Before, setup always wrote `mcp`, and beside an existing `mcpServers` that made fx skip every other server. An `mcp` holding only the servers being written, or an empty non-object `mcp` or `mcpServers`, is taken out, and an emptied `mcp` stays beside a non-object `mcpServers`, so no change leaves a file fx could read unreadable. The second key is added only beside a non-object key (with a note). With both keys holding something that is not an object, the change is an error rather than a write that would replace one of them. OpenCode servers go under `mcp.servers` when the file uses OpenCode 2's shape. OpenCode loads `opencode.json` and `opencode.jsonc` both, so an OpenCode plan now holds a second change for the other file: a server set in one is taken out of the other, and a removal looks in both. A server of the same name elsewhere in the file is taken out.

  `opencodeConfigPath` now returns `opencode.jsonc` when that is the only OpenCode config, so the OpenCode gateway setup writes there too instead of creating `opencode.json` beside it, and `opencode.detect` finds people who only have `opencode.jsonc`. With both files there, the gateway setup also takes `provider.vercel.options.apiKey` out of the file it doesn't write, so a key left there can't outrank or outlive the new one.

  Planned changes carry `notes` about what the file holds, such as an fx config with both keys, and `buildSetupPlan` and `buildMcpPlan` add them to the plan's notes. `mcpFileChanges` now sets `ownerIds` on its changes, so setup history records which client an MCP change was for.

  The Vercel CLI's own OpenCode setup (`vercel ai-gateway setup`, in `internals/cli-core`) is a separate copy and still writes `opencode.json`; it doesn't get this.

- ec88fdf: Add Pi as an MCP client, so `proxyMcpFileChanges`, `removeProxyMcpFileChanges`, `planProxyMcp` and `proxyMcpStatus` cover its `kit` server at AI Gateway Local, and `buildMcpPlan` writes any other server for it. Servers go under `mcpServers` in `mcp.json` in Pi's agent dir (`~/.pi/agent`, or `$PI_CODING_AGENT_DIR`), which Pi 0.99.0 and later load, or in `mcp-adapter.json` when the `packages` in Pi's `settings.json` name `pi-mcp-adapter`, the extension that takes the place of Pi's own MCP support and never reads `mcp.json`. A server set in one file is taken out of the other, and a removal looks in both.
- bf3298d: Add `proxyMcpFileChanges`, `removeProxyMcpFileChanges` and `planProxyMcp`, which add or remove an agent's `kit` MCP server pointing at AI Gateway Local (`http://127.0.0.1:<port>/mcp`) with that agent's local token. The base URL must be the proxy's root, and the token must be a local token for that agent. It replaces Vercel Desktop 1.0's stdio `kit` entry in one step, puts the token in `x-api-key` for fx, turns OAuth off for OpenCode, and keeps Codex's table inside 1.0's `kit-mcp` markers, so a 1.0 setup run afterwards replaces the whole table and leaves no token behind. It skips adding to Claude Desktop (`remote-unsupported`) and to VS Code (`not-offered`) with a reason; removing takes Desktop 1.0's stdio `kit` out of Claude Desktop too. `planProxyMcp` skips a client whose token is missing, can't be had, or isn't a local token for it, and still plans the rest. Add `proxyMcpStatus`, which reads back whether a client's `kit` entry is the proxy's (with the token's agent and the port), Desktop 1.0's stdio bridge, another one or none, and `disabled` when the entry is turned off (`enabled = false`, or OpenCode 2's `disabled: true`), without returning any value from the file. VS Code and Cursor aren't offered the entry (`not-offered`): VS Code syncs its MCP config to other machines, and Cursor's requests carry an `Origin`, which AI Gateway Local refuses. Removing an MCP server from a JSON config now also removes a container it leaves with nothing in it, as TOML configs already did; one that still holds a comment stays.
- c17b934: Add proxy mode: `planProxy`, `proxyAgents` and `proxyFiles`, and `proxy` on an agent (`ProxySupport`, a union on `kind` of `ProxyFilesSupport` and `ProxyStepsSupport`), which point an agent at AI Gateway Local with its own local token in its settings files only, with no shell export, Keychain or setup history. Claude Code, Codex, OpenCode, Pi, Kimi CLI, OpenHands, ZCode and ForgeCode have file plans (Codex's token is printed by its provider's `auth` command, `PROXY_TOKEN_COMMAND`, from an owner-only file, `PROXY_TOKEN_FILE`, so Codex fetches the gateway's model catalog and the token stays out of process arguments), which keep the person's model choice where the gateway entry is there already; fx has written steps, since only its environment can give it a base URL. A gateway entry is one at AI Gateway, on the proxy's own port, or holding a local token: a local server such as LM Studio or Ollama is left as it is. Pi's models with a base URL of their own at AI Gateway, or at the proxy its provider pointed at before, are repointed too. A setup a move would not take effect in is refused with a code (`ProxyRefusalError`, and `errorCode` on a planned change), and so is a plan with any change that can't be planned (`unwritable`). `planProxy` reads the endpoint back from the planned files and throws when it is not the proxy's route. The local token and proxy root checks the `kit` MCP entry uses are shared with proxy mode, unchanged.

  Key mode now cleans up after a move: Codex's `auth` command that prints a local token goes, and an older move's `experimental_bearer_token`, and its token file is emptied; OpenCode's local token and the proxy's base URL beside it go from either config file, and Pi's provider and models on the proxy go back to AI Gateway, on AI Gateway Local's profile ports only (`LOCAL_PROXY_PORTS`).

### Patch Changes

- bf3298d: Keep fx configs unchanged when removing a server that is not present, and correctly recognize OpenCode server maps containing a server named `command`. Replace config and backup files atomically and refuse credential writes through symlinks that could send credentials to another file or outside the user's config root. A replaced file keeps its group, or, where its group can't be kept, gives its group no access, so the tokens in it aren't opened to a broader group. A replaced file never takes its directory's ACL: `keepAccessList` gives it none when its mode is owner-only, and otherwise the original's, the owning group's entry included, with the system's tools (macOS `ls -le` and `chmod -E`, Linux `getfacl` and `setfacl`). The write stops when that can't be done, which on Linux without the `acl` tools is when the file or its folder has an ACL.
- c17b934: Prevent Vercel CLI key setup from leaving an incompatible Codex proxy credential in place. Refuse Codex proxy setup where its token reader is unavailable, preserve unrelated Pi and OpenHands settings, and revalidate files that affect a proxy plan before applying it. Pi's key mode writes `models.json` before `auth.json`, so a run that stops partway still cleans up a move when it runs again.
- bf3298d: The config writer makes a replacement or an owner-only file in a private folder beside its target (mode 0700, no ACL entry, no default ACL) and renames it into place, and sets its group, mode and ACL before writing its bytes, and gives a new owner-only file none of its folder's ACL (macOS, Linux). A path resolves through the filesystem, a symlink before any `..` after it, so the file written is the one read; `..` out of a missing folder is refused (`AmbiguousConfigPathError`). On Windows an owner-only file gets a protected DACL for the current user before its bytes, or the write stops, and any other replacement is written in place, keeping its DACL.
- c17b934: Take `smol-toml` 1.9.1 and `js-yaml` 4.3.2, past their denial-of-service advisories (GHSA-7w5x-hrqm-74c2, GHSA-r4xh-jqrq-34v2 and GHSA-v3rj-xjv7-4jmq for `smol-toml`). Files are compared with what they should hold without regard to a table's prototype: `smol-toml` 1.9 hands back null-prototype tables, so every check after a line-by-line TOML edit failed and the file was rewritten whole, dropping its comments (Desktop 1.0's `kit-mcp` markers among them). A host that overrode `smol-toml` to 1.9 for the advisories saw the same.

## 0.1.4

### Patch Changes

- 11f7771: Publish `@vercel/agent-setup` to npm so consumers can depend on a released version instead of a vendored tarball.

## 0.1.3

### Patch Changes

- 791d5d4: `vercel ai-gateway setup` now says that it does not configure the Claude Desktop app, and where to switch the app to AI Gateway yourself (Help → Troubleshooting → Enable Developer Mode…, then Developer → Configure Third-Party Inference…), with a link to the steps.
- ed6eb58: `vercel ai-gateway setup --agent goose` now sets `dynamic_models: true` and `catalog_provider_id: "vercel"` in the Goose provider file, so the Goose model picker refreshes from the AI Gateway catalog, with context and reasoning metadata, instead of staying fixed to the models known at setup time.

## 0.1.2

### Patch Changes

- 6652fa0: `vercel ai-gateway coding-agents setup` now writes shell rc files and `opencode.json` with mode 0600 when it stores an AI Gateway key in plaintext (no Keychain).

## 0.1.1

### Patch Changes

- 942bab6: Edit JSON and JSONC configs in place, including removing keys, and manage the shell environment block.
- b496213: Edit TOML configs in place, and replace or remove a whole table (such as an MCP server) without touching the rest of the file.
- 1293e22: Add backup policies (sibling, timestamped, directory, none), install receipts that can revert a run, and the model catalogue helpers.
- b336876: Plan setup across agents and apply it with backups, a receipt, and a check that no file changed since the plan was made.
- 25fc3d0: Add the Codex adapter, its session migration, the agent registry, and the helpers for session migrations and existing setups.
- d35c49e: Add the Claude Code, Cursor, fx, OpenCode and Pi adapters and the Claude Desktop session migration.
- 46372c1: Add the Aider, ZCode, Mistral Vibe and Kimi CLI adapters.
- e27597b: Add the OpenClaw, Junie, gptme, Zed, ForgeCode and Goose adapters.
- 9463e64: Add the Factory Droid, Qwen Code, Continue, OpenHands, Deep Agents and DeepSeek adapters.
- 2e03fe7: Add the Cline, Hermes, Grok Build, Kilo Code, Crush, omp and Copilot CLI adapters, completing the CLI's agent list.
- 6b02c4c: Describe an MCP server once and write it into Claude Code, Cursor and VS Code configs, on its own or in the same plan as gateway settings.
- f976146: Write MCP servers into Claude Desktop, Codex, OpenCode and fx configs, and add the package README.
- 0ee6622: Export every agent from the package, and mark it free of side effects so bundlers can drop what a host doesn't use.
- fac3086: Remove single TOML keys in place, write arrays of strings inline, and merge into tables a TOML parser returns without a prototype. Removing a JSON key now also removes a second copy of it.
- 4022fdc: Give every coding agent its AI Gateway docs link, mark agents whose setup finishes inside the agent, and name what each session migration copies.
- 072a55c: Store the AI Gateway key in the Keychain without passing it as a process argument, and confirm it landed. Add the Keychain commands agents can run for their key, and cached shell reads of the key.
- 0a0f090: Say where a config file is broken, by line and column, without quoting the file: parsers quote the text around the problem, which can be a credential.
- 8d07326: Let agents retire variables from the shell environment block, let hosts read each Keychain item once and take out other tools' export blocks, and record which agents each change is for.
- 160568b: Let hosts have Claude Code and Codex read the key from the Keychain with their own key commands. In Keychain mode, take a token left in Claude Code's settings out. Never leave Codex's Vercel provider with both an `auth` command and `env_key`, which Codex refuses.
- 6fb48b5: Set up OpenCode when its config has comments, and don't copy Codex sessions an earlier Vercel Desktop already copied for its own provider.
- c756bf0: Add scrubbing that masks keys, tokens and passwords in text and objects before a host stores or shares them.
- 9f55a95: Add the package's private state directory, with atomic writes and a lock for the setup history.
- 6f7af5d: Seal the setup history's copies of files with a key kept in the Keychain or an owner-only file, through time-limited Keychain calls.
- 351df3f: Read the setup history in sequence order, skipping any entry that doesn't match its directory and the full schema.
- b314da2: Add a setup history recorder that keeps a sealed copy of each file before it's written, under a lock several processes can share.
- a43de51: Close setup history entries a crashed process left open, and prune old entries without losing what a rollback needs.
- 62dfda7: List setup runs and plan rolling one back, with every later run that changed the same files, checking each kept copy first.
- 3c6d6fd: Roll back a whole setup run in two phases, recording the rollback so it can be undone.
- a9b4d62: Apply a setup plan into the setup history with the same conflict checks as `applySetupPlan`, without plaintext backups.
- 2dfd3c3: Find AI Gateway keys already on the machine, reporting each by fingerprint and last four characters only.
- 3373823: Add a setup log that scrubs each event before writing it, with one rotated file per writer.
- 2269783: Add a support report with no personal details unless asked for, scrubbed of secrets as a whole.
- 2a2bcfb: Publish `@vercel/agent-setup` to npm.

## 0.1.0

### Minor Changes

- 8bb1314: Add `@vercel/agent-setup`, a headless package for setting up coding agents. This first step carries the setup types, AI Gateway constants, Keychain lookups for a configurable item, and diffs as data with a plain-text renderer.
