# Launcher

`dist/vc.js` is the `vercel` bin, and the only code in the `vercel` package. It's
built from `src/launcher.js` (with `src/launcher-paths.ts`,
`src/native-download.ts` and `src/launcher-errors.ts`, which it loads only when
it needs them) into `dist-launcher/`, which `packages/cli` copies. Those modules
are bundled with everything they import, so `vercel` has no dependencies, only
optional ones: `launcher-paths.js` bundles the global config and cache paths
from `@vercel/cli-config` with the `xdg-app-paths` version it pins (5.1.0, the
same as this package's), so the launcher uses the same directories as the JS
CLI and the native binary. It maps the current platform to one package and
runs it. Where a native binary exists it always runs, and nothing stands in
for it when it can't; see
[Opting out](#opting-out-of-the-native-binary) for the settings it no longer
honors.

| Platform                                    | Package                        | How it runs        |
| ------------------------------------------- | ------------------------------ | ------------------ |
| `darwin-x64`, `darwin-arm64`                | `@vercel/vc-native-<platform>` | Spawns the binary  |
| `linux-x64`, `linux-arm64` (glibc and musl) | `@vercel/vc-native-<platform>` | Spawns the binary  |
| `win32-x64`, `win32-arm64`                  | `@vercel/vc-native-<platform>` | Spawns the binary  |
| every other OS (FreeBSD, AIX, Android…)     | `@vercel/cli-support`          | Imports its JS CLI |
| other CPUs on macOS, Linux and Windows      | none                           | Reports an error   |

The native packages are optional dependencies of `vercel`, so the package
manager installs only the one that matches. On Linux the launcher chooses between the
glibc and musl packages the way npm does: it reads `/usr/bin/ldd`, then falls
back to Node's process report, which covers images without `ldd`. That keeps it
on the package npm installed, and on one of the two when Yarn classic installs
both.

`@vercel/cli-support` is the JS CLI, built from this package (`src/vc.js` is its
entry point, `dist/vc.js`). It's an optional dependency of `vercel` whose
`os` field lists every other operating system (`CLI_SUPPORT_OS` in
`scripts/cli-support-os.mjs`), so package managers install it only on
operating systems without native binaries. It's an allowlist because Yarn 2+
joins an `os` list's entries with OR, so `!darwin`, `!linux`, `!win32` would
install it everywhere. Its `prepack` adds the field to the packed manifest
only: in the workspace, pnpm would warn about it on every install. npm ANDs a manifest's `os`
and `cpu` fields, so the same manifest can't also cover CPUs without a native
binary on macOS, Linux and Windows (such as `linux-ia32`, `linux-arm` or
`win32-ia32`): those have no package, and the launcher reports them as
unsupported. Where a native binary should run, the launcher never falls back to
the JS CLI, even when one is installed; see
[When the native binary can't run](#when-the-native-binary-cant-run).

The launcher looks for packages only in its own install's `node_modules`
ancestors, never through `NODE_PATH` or the global folders. A platform package
or `@vercel/cli-support` whose version differs from the launcher's, such as one
hoisted for another `vercel` in the same tree, counts as missing.

Outside any `node_modules` folder, as in a Deno install (whose packages live in
Deno's cache), the launcher resolves the platform package the way Node does
there, at its own version only, and downloads it when that fails, like any
other install. Under Yarn Plug'n'Play (`process.versions.pnp`, whose paths
still have a `node_modules` segment inside `.yarn/cache` and
`.yarn/unplugged`), it never resolves the platform package, since a binary
can't run from Yarn's zip archives: it downloads it. On platforms that map to
`@vercel/cli-support`, the launcher resolves that package the same way in both.

This repository's own `packages/cli/dist/vc.js` is a repository checkout:
outside any `node_modules` folder, in a pnpm workspace (`pnpm-workspace.yaml`)
with `packages/cli-support` beside it. It never runs or downloads a native
binary. It runs the workspace's `packages/cli-support/dist/vc.js` instead
(`not_in_node_modules`), so local changes and tests never run a published
binary, and reports an error with the build command when that isn't built.

## Downloading a missing native binary

Some installs skip optional dependencies (`--omit=optional`, a lockfile created
on another platform, an install made before npm served the native package).
When the native package for a native platform is missing, the launcher
downloads the binary for its own exact version:

1. It looks in the CLI cache first:
   `<cache>/native/<version>/<platform>/vercel` (`vercel.exe` on Windows),
   where `<cache>` is the `com.vercel.cli` cache directory:
   `$XDG_CACHE_HOME/com.vercel.cli` when `XDG_CACHE_HOME` is set, on every
   platform, otherwise `~/Library/Caches/com.vercel.cli` on macOS,
   `~/.cache/com.vercel.cli` on Linux, and
   `%LOCALAPPDATA%\com.vercel.cli\Cache` on Windows. (65.12.0 and earlier
   resolved `@vercel/cli-config` from the install, whose `xdg-app-paths` 5.5
   used `%LOCALAPPDATA%\xdg.cache\com.vercel.cli` on Windows, so Windows
   downloads the binary once more after upgrading.) It never writes into
   `node_modules`.
2. Otherwise it fetches the metadata for
   `@vercel/vc-native-<platform>@<version>` from `registry.npmjs.org`,
   downloads the tarball, and checks it against the registry's sha512
   `integrity` before extracting only `package/bin/vercel` (or
   `package/bin/vercel.exe`). `HTTPS_PROXY`,
   `NO_PROXY`, and `NODE_EXTRA_CA_CERTS` are honored.
3. It runs the binary with `--version` to make sure it starts on this machine
   and prints exactly the launcher's version, then renames it into place. Concurrent launches each use their own
   temporary files, and the rename is atomic, so a partial binary is never
   visible. On Windows, where a running binary can't be replaced, a launch
   that loses the race uses the binary already in place. Temporary files left
   by a killed launch are removed once they are
   10 minutes old. Old version directories are not pruned.

It prints `Downloading the Vercel CLI binary for <platform>…` on stderr, and
the bytes received every 30 seconds, except with `--json`. The download gives
up after 30 seconds without data or 5 minutes in total.

It downloads whenever the binary is needed, including for `--version` and
`--help`, since only the binary can answer them. After the first download they
work offline. It never downloads where the platform maps to
`@vercel/cli-support`, when the JS CLI's entry point runs directly (as the
build container does on Linux), or for this repository's `packages/cli`.

A quick failure that is often temporary (a DNS error, a reset or dropped
connection, or an HTTP 5xx, within 20 seconds of starting) is retried once
after a second. Timeouts aren't retried within a run, and slow downloads
aren't retried either, since an agent may stop the command. After a network
failure, every run that needs the binary tries again, with no wait between
runs, so a network that drops packets costs one timeout per command, not two.

A binary that downloaded but can't run here (it didn't start, was killed,
exited, or reported another version, or the package had none) would fail the
same way on every download. The launcher writes a `.binary-failed` marker in
that version's cache directory and, for 24 hours, reports the same failure
without downloading, with a `Next download` row naming the marker and when the
hold ends; deleting it downloads on the next run. With `--json`, `data` has
`marker`, `nextDownloadAt`, and `heldOff: "true"` on a held-off run. A
successful download removes the marker. A binary that didn't start for a
reason that passes (not answering within the start limit, which a security
scan of a new binary can cause, or `EAGAIN`, `ENOMEM`, `EBUSY` or `ETXTBSY`)
leaves no marker, so the next run tries again.

The download is for npm releases, which publish a native package for every
version. Builds without one, such as PR preview tarballs (prerelease versions
like `65.4.0-<sha>`), get an HTTP 404 and report it like any failed download.
A preview `vercel` pins `@vercel/cli-support` to the preview's own tarball
(`utils/pack.ts`), for the build container, which runs the JS CLI. Fresh
installs and `vercel upgrade` are checked against the snapshot in release
acceptance (`.github/workflows/test-native-npm-release.yml`), not in PR CI.

## When the native binary can't run

Where a native binary should run, nothing else can run the command, so the
launcher reports why and how to fix it, and exits with code `1`. It never runs
the JS CLI instead, even when `@vercel/cli-support` is installed (such as with
npm's `--force`). A download failure's cause (an error code or HTTP status) is
a `Cause` row and `data.detail`, not part of the headline. With `--json` it is
a single JSON error document on stderr instead; commands with placeholders,
such as `export XDG_CACHE_HOME=<DIRECTORY>`, appear only in the human error,
never in `next`. Nothing loads before it, so these runs send no telemetry.

Each of these errors, including `platform_unsupported` below, ends with two
more steps, also in `next`: install the last release whose launcher still runs
the JS CLI when the native binary can't (`LAST_JS_FALLBACK_VERSION` in
`src/launcher-errors.ts`, currently `vercel@65.16.0`), then tell us about the
machine with `vercel feedback`, which that release can run. The feedback
command is filled in with the error message and `platform` (CPU and libc
included), `version` and `reason` fields, since `vercel feedback` itself only
sends its own version and OS. Set `LAST_JS_FALLBACK_VERSION` to the `vercel`
version on `main` before releasing this launcher. A missing
`@vercel/cli-support` on an OS without native binaries doesn't get these steps:
the JS CLI is what runs there, so reinstalling is the fix. Neither does a
repository checkout whose `packages/cli-support` isn't built: building it is.

| Case                                                                                                                                                                                                                                                           | Error                                                                                                | `reason`                    |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------- |
| The download can't connect to the registry, a proxy refuses it, or it timed out before any data arrived (as when a sandbox drops the traffic). A proxy asking for credentials (HTTP 407) gets the same headline, with the fix of adding them to `HTTPS_PROXY`. | `Couldn't reach registry.npmjs.org to download the Vercel CLI binary.`                               | `network_error`             |
| The download timed out after data arrived (the stall or total limit on a slow link)                                                                                                                                                                            | `Downloading the Vercel CLI binary from registry.npmjs.org timed out.`                               | `network_error`             |
| A certificate error, as behind a proxy that inspects HTTPS (fix: `NODE_EXTRA_CA_CERTS`)                                                                                                                                                                        | `Couldn't verify the certificate of registry.npmjs.org.`                                             | `network_error`             |
| Any other download failure                                                                                                                                                                                                                                     | `Couldn't install the Vercel CLI binary for <platform>.`                                             | `native_binary_unavailable` |
| No writable cache (fix: make it writable, or set `XDG_CACHE_HOME`)                                                                                                                                                                                             | `Couldn't download the Vercel CLI binary for <platform>. The cache directory isn't writable.`        | `native_binary_unavailable` |
| No cache directory at all: resolving it threw (on Windows, when `LOCALAPPDATA` is unset and `os.homedir()` throws; fix: set `XDG_CACHE_HOME`)                                                                                                                  | `Couldn't download the Vercel CLI binary for <platform>. The CLI couldn't find its cache directory.` | `native_binary_unavailable` |
| The launcher's bundled `launcher-paths.js` didn't load (an incomplete package)                                                                                                                                                                                 | `Couldn't download the Vercel CLI binary for <platform>. The vercel package is incomplete.`          | `native_binary_unavailable` |
| The platform package isn't installed and wasn't downloaded                                                                                                                                                                                                     | `Couldn't start Vercel CLI. <package> isn't installed.`                                              | `native_binary_unavailable` |
| A repository checkout whose `packages/cli-support` isn't built (fix: `pnpm turbo run build:package --filter=vercel`)                                                                                                                                         | `Couldn't start Vercel CLI. This repository's @vercel/cli-support isn't built.`                      | `native_binary_unavailable` |
| The binary can't start: any error from starting it, such as `ENOENT`, `EACCES` (fix: `chmod +x`) or `ENOEXEC`, or `EPERM`, `EFTYPE` or `UNKNOWN` when Windows blocks it (AppLocker, WDAC, Smart App Control, antivirus)                                        | `Couldn't start the Vercel CLI binary (<code>).`                                                     | `spawn_failed`              |

On a platform that maps to `@vercel/cli-support`, the launcher reports:

| Case                                                                                   | Error                                                                  | `reason`                    |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------- |
| A CPU without a native binary on macOS, Linux or Windows (`linux-ia32`, `win32-ia32`…) | `Can't run Vercel CLI on <platform>. There's no native binary for it.` | `platform_unsupported`      |
| Another OS, where the install left `@vercel/cli-support` out                           | `Couldn't start Vercel CLI. @vercel/cli-support isn't installed.`      | `native_binary_unavailable` |

A process the native binary started, such as a build script, runs `vercel`
through the native binary like any other launch.

Once the native binary starts, its exit status or signal is passed through.
While it runs, the launcher ignores Ctrl+C (and Ctrl+Break on Windows), which
the binary also receives and handles. The launcher waits for it to exit, which
matters most on Windows, where the binary is killed when the launcher exits. A
failed command is never retried in Node.js, because a loader failure (such as a
glibc mismatch) can't be told apart from the command's own failure, and a retry
could repeat remote mutations.

Windows behaves the same way as macOS and Linux.

## Opting out of the native binary

There is no opt-out. Where the platform maps to a native binary, it runs even
with either of the settings earlier releases honored:

- `VERCEL_CLI_USE_NATIVE_BINARY=0` (or `false`)
- `"useNativeBinary": false` in the global config (`--global-config`/`-Q` is
  honored), which earlier releases wrote with `vercel upgrade --disable-binary`

When either is set, the launcher warns at most once a day (never with `--json`)
that it no longer applies, for example:

```
! VERCEL_CLI_USE_NATIVE_BINARY=0 no longer applies: this version of vercel only runs the native binary.
```

`VERCEL_CLI_USE_NATIVE_BINARY=1` (or `true`) has no effect beyond suppressing
that warning for a saved `useNativeBinary: false`. `nativeBinaryAutoOptIn` is
ignored. The warning's once-a-day stamp lives in the global config directory,
created if it's missing, or else the CLI's cache directory. Both are under the
user's home; a shared directory such as the system temp directory would let
another user plant a symlink for the stamp write to follow. Where neither can
be written, the warning shows on every run.

To run local JS CLI changes from packed tarballs, install `@vercel/cli-support`
with `--force` and run its entry point directly
(`node node_modules/@vercel/cli-support/dist/vc.js`) instead of the `vercel`
bin.

## Telemetry

Every full CLI invocation records which runtime ran: `native` (the binary) or
`cli-support` (the JS CLI). A launch that fails sends nothing, since nothing
loads before the error.

| Key                          | Values                                                                            | When                                              |
| ---------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------- |
| `launcher`                   | `native`, `cli-support`                                                           | Always                                            |
| `launcher_source`            | `download` (downloaded on this run), `cache` (downloaded earlier)                 | Only for `native` when the binary was downloaded  |
| `launcher_download_attempts` | `1`, or `2` after a quick retry                                                   | Only for `native` with `launcher_source=download` |
| `launcher_target`            | A native platform such as `linux-x64`                                             | Only with `launcher_fallback`                     |
| `launcher_fallback`          | `not_in_node_modules` (a repository checkout), `inherited_native_env` (see below) | Only when the JS CLI ran on a native platform     |

The JS CLI still accepts the fallback keys earlier launchers sent
(`launcher_native_package`, `launcher_install`, `launcher_download_error` and
the other download details) in `src/util/telemetry/launch.ts`, but this
launcher never sets them.

`launcher`, `launcher_source`, `launcher_target` and `launcher_fallback` are
also tags on the `vc.cli.command` trace span, with the same values.

The launcher passes `launcher_source` to the binary in
`__VERCEL_CLI_NATIVE_SOURCE`, and `pkg.js` removes it before any child process
starts.

`native` comes from a marker that the binary's `pkg.js` sets in-process, not
from `VERCEL_VC_NATIVE`. The binary exports that variable, so processes it
spawns (build scripts, dev commands) inherit it. A `vercel` they run goes
through the launcher and the binary again, but the JS CLI's entry point run
directly with the variable set reports `inherited_native_env`, and run
directly from a repository checkout, it reports `not_in_node_modules`.

Read them alongside the `platform`, `arch`, `libc`, and
`version_context_package_manager` events from the same invocation. Nothing is
recorded for the `--version` and `--help` fast paths, the internal build
worker, or when telemetry is disabled.

To see the events locally without sending them, run a command with
`VERCEL_TELEMETRY_DEBUG=1`, for example
`VERCEL_TELEMETRY_DEBUG=1 vercel telemetry status`.
