# @vercel/cli-config

## 0.5.1

### Patch Changes

- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.

## 0.5.0

### Minor Changes

- 60a8a28: Bare `vercel` asks once before it first uploads a directory. When a person at a terminal runs `vercel` with no command in a directory that isn't linked to a project, the CLI shows the directory and asks `Upload and deploy this directory? All future vercel invocations will cause a deployment. (y/N)` before logging in or uploading anything. The answer is saved as `deployWithoutCommand` in the global config: yes deploys from then on without asking, and no shows help from then on when a person runs `vercel` at a terminal. CI, agents, non-interactive runs, and linked directories deploy as before and never see the question, and CI, agents, and non-interactive runs deploy even after a saved no. To change the answer, run `vercel version deploy-without-command enable` or `disable`; `status` shows it. `vercel deploy` always deploys.

## 0.4.0

### Minor Changes

- 53e288c: Pin `xdg-app-paths` to 5.1.0, the version the Vercel CLI uses. Installs resolved the `5` range to 5.5, whose Windows directories (`%APPDATA%\xdg.data\com.vercel.cli`, `%LOCALAPPDATA%\xdg.cache\com.vercel.cli`) differ from the CLI's (`%APPDATA%\com.vercel.cli\Data`, `%LOCALAPPDATA%\com.vercel.cli\Cache`). On Windows, packages using `@vercel/cli-config` from such an install now use the CLI's directories. `getGlobalPathConfig()` still finds config and auth written to the 5.5 data directory when the CLI's doesn't exist, so those users stay logged in. macOS and Linux are unchanged.

### Patch Changes

- e0f6b91: Show a 2FA reminder after `deploy`, `login`, and `logout` (and any command on first run) for users without 2FA. At most once every 7 days. Skipped in CI and with `--json`.

## 0.3.8

### Patch Changes

- 2998e1c: Add a theme-aware welcome during the first eligible interactive CLI sign-in, with a looping sliced Vercel mark and a bounded completion after credentials save. Show deployment, AI Gateway, and domain next steps once per local profile, with separate history for motion and text guidance and safe plain-terminal fallbacks.

  Skip legacy profiles and agent introductions, keep authentication input from moving the banner, preserve signal termination, and avoid a plugin prompt after login. Welcome-owned cancellation exits with code 130; other device-flow callers retain their existing behavior.

## 0.3.7

### Patch Changes

- 1942e01: When the native package is missing and there's no cache directory to download the binary into, the launcher now reports `cache_unresolved` instead of `target_missing`, with a warning that says so and how to fix it, rather than telling people to reinstall. This happens on Windows when `LOCALAPPDATA` is unset and there's no home directory, as in a sandbox that strips the environment and runs as a user without a profile. `XDG_CACHE_HOME` now sets the cache directory on Windows even then. On a fallback, launcher telemetry also records why the installed native package wasn't used (`launcher_native_package`: `not_found`, `other_version`, or `no_binary`), where `vercel` is installed (`launcher_install`: `npx`, `pnpm_dlx`, `bunx`, `project`, or `global`, never the path), and the Node.js major version (`launcher_node_major`).

## 0.3.6

### Patch Changes

- a07e547: Upgrade `zod` to 4.6.7 to pick up a security fix. `@vercel/cli-config` and `@vercel/cli-auth` now accept `^4.6.6` instead of pinning a vulnerable version.

## 0.3.5

### Patch Changes

- dc2c86d: With a DPoP login (`__VERCEL_FF_DPOP=1`), keep its key in the Secure Enclave on macOS and the TPM on Windows, so the saved login can't sign requests on any other device. Other platforms, and devices without a usable chip, keep a software key as before. The key is opened once and reused to sign for up to 30 minutes, instead of being unwrapped or looked up for every request.
- dc2c86d: With a DPoP login on Linux, seal the DPoP key with the machine's TPM 2.0 (through `/dev/tpmrm0`, with no library to install), so a copied login can't sign requests on any other machine. Linux machines without a TPM, and users who aren't allowed to open it, keep a software key as before; a TPM that fails otherwise (for example, one whose owner hierarchy has a password) gives a software key and a warning.
- dc2c86d: Add an opt-in DPoP login behind `__VERCEL_FF_DPOP=1`. Its tokens are bound to a key the CLI holds, and it's saved in `credentials.json` (or its own keyring entry) and used only while the flag is set, leaving `auth.json` and the normal login as they are.
- dc2c86d: With a DPoP login on a Mac or a Windows PC with a TPM, the DPoP key is now a software key saved only sealed by the Secure Enclave or TPM. Each command has the chip unseal it once and signs its proofs in software, instead of having the chip sign every request. When the chip can't be used, login warns that the key is saved as a software key, and telemetry records where a new DPoP login's key is kept.

## 0.3.4

### Patch Changes

- bcdc735: Run the one package each platform maps to: the native binary on macOS and Linux x64/arm64, and `@vercel/cli-support` on Windows and every other platform. The native binary is now the default; for this release `VERCEL_CLI_USE_NATIVE_BINARY=0` or a persisted `useNativeBinary: false` still opts out. `nativeBinaryAutoOptIn` and `vercel upgrade --enable-binary`/`--disable-binary` are removed. `vercel` falls back to its own JS CLI only when that package is missing, the binary cannot start, or the user opted out, and records the `launcher`, `launcher_target`, and `launcher_fallback` telemetry events when it does. `@vercel/cli-support` now installs on every OS except macOS and Linux, and the architecture deprecation warning is limited to Linux.

## 0.3.3

### Patch Changes

- b0e01f5: First-time users of the CLI now get one offer to install the Vercel plugin for Claude Code and Codex, `Install Vercel Plugin for coding agents? (Y/n)`, after their first successful command in an interactive terminal. It only appears when Claude Code or Codex is installed without the plugin. Agents, CI, `--json`, `--non-interactive`, and runs without a terminal never see it and never wait on it, and an unanswered prompt is skipped after 30 seconds. The answer is saved, and the CLI doesn't ask again. A new config marks a first-time user with `"usedBefore": false` in `config.json`; configs from earlier releases count as used, so existing users aren't asked.

  `vercel env`, `vercel project`, and `vercel pull` no longer check or offer the Claude Code plugin after they finish, so they no longer run `claude plugins list` or download the plugin's version file.

  Installing the plugin for Claude Code (from the offer or `vercel setup plugin`) now adds the official `claude-plugins-official` marketplace first when Claude Code doesn't have it yet, as on a fresh install, instead of failing. An install that gets an older version than the Vercel plugin repository's main branch, because the marketplace hasn't published it yet, is now reported as installed instead of failed. For Codex, setup now says to sign in with ChatGPT (`codex login`) when Codex can't reach the OpenAI plugin marketplace because it isn't signed in with ChatGPT.

## 0.3.2

### Patch Changes

- 637c7b9: Add `vercel whoami --cached`, which prints your username from the last time the CLI looked up your account, without contacting Vercel, including when a scope is set with `--scope` or `vercel.json`. The CLI now saves the username in `auth.json` together with the user ID it belongs to, and only uses it while that ID is the logged-in user, so logging in with cli-go or another recent CLI version doesn't make it print the wrong account. When no username is saved for the current user, or the saved session has expired and can't be refreshed, `--cached` asks Vercel as before, and its `--json` output then includes `"cached": false`. The saved name can be out of date, so scripts that need to confirm the login still works should keep using `vercel whoami`.

  `vercel whoami` with piped output, which prints only the username, no longer looks up the current team, so it makes one request instead of two. It also no longer fails when the saved team was deleted or you lost access to it: it prints your username and exits `0`. Terminal and `--json` output still look up the team and report the error.

## 0.3.1

### Patch Changes

- 85cfdc3: Fixed a typo ("configration" → "configuration") in the `@vercel/cli-config` README.

## 0.3.0

### Minor Changes

- c610f14: Restore automatic native CLI enrollment for Vercel team members, keeping automatic enrollment separate from explicit preferences. Preserve explicit opt-outs and allow npm-installed CLI users to disable native execution even when the native binary cannot start.

## 0.2.7

### Patch Changes

- c4c4f3f: Install the exact latest Vercel CLI version during foreground upgrades, while automatic upgrades leave `@latest` unpinned so package managers apply minimum release-age settings without prompting, bypassing policy, or downgrading. Support explicit version targets, and offer a choice between installing the newest release allowed by package manager settings or persisting minimum release-age bypass consent for npm and pnpm. Explain the configured minimum release age, including pnpm 11+'s implicit 24-hour default, in interactive and non-interactive failures. Resolve metadata using the detected global installation configuration for npm, pnpm, Yarn, and Bun; use the environment and temporary directory captured at startup so project dotenv values cannot alter update executables or working directories; and reject local, unknown, and vlt-managed installations with actionable guidance instead of assuming global npm. Keep dry-run and JSON previews free of settings mutations, and save explicit bypass consent even when already up to date. Preserve the completed command's exit code if optional update notifications or automatic updates throw. Handle npm 12's JSON metadata arrays and verify real global installation, detection, upgrade, release-age rejection, and bypass using the preview CLI with pinned npm and pnpm versions, while covering Yarn and Bun command construction and detection deterministically.

## 0.2.6

### Patch Changes

- 55e8d1e: Reduce CLI startup and deployment preparation time through lazy shared dependencies, smaller bundles, parallel Git metadata and file collection, and native executable startup caching. Allow deployment options to resolve asynchronously while the client collects local files.

  Keep startup regression tests compatible with asynchronous prompts and Windows Git paths, and allow the NestJS build fixture sufficient time for cold dependency installation.

## 0.2.5

### Patch Changes

- 38a4acd: Use a vlt-based importer for release-pinned Builders in native CLI installations, storing materialized installations in the platform cache directory.

## 0.2.4

### Patch Changes

- 7a3a2ef: Store native CLI versions and executable shims in the platform application-data directory instead of `~/.vercel`.

## 0.2.3

### Patch Changes

- 92dfd87: Load `xdg-app-paths` only when resolving the global CLI config directory.

## 0.2.2

### Patch Changes

- 6d7fbfa: Bump all workspace packages to trigger a full publish from vercel-internal.

## 0.2.1

### Patch Changes

- 6e29745: Gate the native CLI binary trampoline behind an explicit opt-in. The native `@vercel/vc-native-*` binary is only spawned when the user opts in via `vercel upgrade --enable-binary` (or the `useNativeBinary` global config flag); members of the `vercel` team are auto-opted-in when their teams are already loaded. Adds a zod-free `@vercel/cli-config/paths` subpath so the opt-in flag can be read on the CLI startup hot path without loading zod.

## 0.2.0

### Minor Changes

- fddeb55: Add configurable credentials storage handling across the CLI auth stack. Storage of credentials can be configured by the new `credStorage` key in global `config.json` or the new `VERCEL_TOKEN_STORAGE` environment variable. The environment variable takes precedence over the configuration key. Accepted values are `file` (store credentials in `auth.json`), `keyring` (store credentials in system keyring, e.g macOS Keychain or Secrets Service on Linux), and `auto` (try storing in keyring if available, fall back to `file` if keyring is not available).

  `@vercel/oidc` supports keyring-stored authentication credentials by delegating the OIDC minting to the CLI executable via `@vercel/cli-exec`.

## 0.1.2

### Patch Changes

- f45e466: Add opt-in automatic CLI updates via `vercel upgrade --enable-auto` and prompt users to enable them after a successful manual upgrade.

## 0.1.1

### Patch Changes

- 82edff0: Bump only

## 0.1.0

### Minor Changes

- 34f595a: Extract CLI global config and auth config helpers into new `@vercel/cli-config`, use `@effect/schema` for config validation.
