// vercel-internal's runner scripts: the toolchains, the install and the CLI
// build. uv and Go match .github/workflows/storm-suite.yml, and a unit test
// keeps them in step with it. pnpm and Rust come from the snapshot's base.
//
// storm runs each script with `bash -lc` in /vercel/sandbox, the repo root.

const bashScript = (lines: readonly string[]): string =>
  ['set -euo pipefail', 'cd /vercel/sandbox', ...lines].join('\n');

export const UV_VERSION = '0.13.5';
export const GO_VERSION = '1.23.12';
export const YARN_VERSION = '1.22.19';
/** Where the repo pins the Rust toolchain that turbo's wasm build uses. */
export const RUST_TOOLCHAIN_FILE =
  'packages/python-analysis/rust-toolchain.toml';

// Where TOOLCHAIN_SCRIPT and nodeMajorToolchainStep() install Rust, Go, uv, and Node.
const TOOLCHAIN_PATH =
  '$HOME/.cargo/bin:/usr/local/go/bin:$HOME/.local/bin:$PATH';

/**
 * Persists `$HOME/.local/bin` first on PATH in login and interactive bash
 * profiles so storm's `LoginPath` and child processes see tools installed there
 * (such as uv and a non-default Node.js major version).
 */
const PERSIST_LOCAL_BIN_PATH = [
  'mkdir -p "$HOME/.local/bin"',
  'export PATH="$HOME/.local/bin:$PATH"',
  'if [ ! -f "$HOME/.bash_profile" ]; then',
  '  for STORM_LOGIN in .bash_login .profile; do',
  '    if [ -f "$HOME/$STORM_LOGIN" ]; then',
  '      printf \'[ -f "$HOME/%s" ] && . "$HOME/%s"\\n\' "$STORM_LOGIN" "$STORM_LOGIN" > "$HOME/.bash_profile"',
  '      break',
  '    fi',
  '  done',
  'fi',
  'STORM_LOCAL_BIN_EXPORT=\'export PATH="$HOME/.local/bin:$PATH" # storm:local-bin\'',
  'for STORM_PROFILE in "$HOME/.bash_profile" "$HOME/.bashrc"; do',
  '  touch "$STORM_PROFILE"',
  '  grep -Fqx "$STORM_LOCAL_BIN_EXPORT" "$STORM_PROFILE" || printf \'\\n%s\\n\' "$STORM_LOCAL_BIN_EXPORT" >> "$STORM_PROFILE"',
  'done',
].join('\n');

/**
 * A bash script of `lines` with the toolchains on PATH. The snapshot's and
 * each run's install and build share this env, so turbo computes the same
 * hashes in both; turbo uses only its local cache in the runner.
 */
export const runnerScript = (lines: readonly string[]): string =>
  bashScript([
    `export PATH="${TOOLCHAIN_PATH}"`,
    'export TURBO_TELEMETRY_DISABLED=1',
    'unset TURBO_TOKEN TURBO_TEAM TURBO_API',
    ...lines,
  ]);

/**
 * The base files that TOOLCHAIN_SCRIPT reads. Give them as the
 * toolchain step's `baseFiles`: storm (0.23+) places them in /vercel/sandbox
 * before the step runs and hashes them into the snapshot key, so a pnpm or
 * Rust bump builds a new snapshot.
 */
export const TOOLCHAIN_BASE_FILES: readonly string[] = [
  'package.json',
  RUST_TOOLCHAIN_FILE,
];

/**
 * A Node program that prints `<pnpm> <rust channel> <rust targets...>` from
 * TOOLCHAIN_BASE_FILES in its working directory: pnpm from the root
 * package.json's `packageManager`, and the one-line `channel = "..."` and
 * `targets = [...]` of the rust-toolchain.toml, without a TOML parser.
 */
export const READ_TOOLCHAIN_VERSIONS = String.raw`
const fs = require('node:fs');
const pm = JSON.parse(fs.readFileSync('package.json', 'utf8')).packageManager;
const pnpm = typeof pm === 'string' ? /^pnpm@([^+\s]+)/.exec(pm)?.[1] : undefined;
if (!pnpm) { console.error('The root package.json has no packageManager: pnpm@<version>'); process.exit(1); }
const toml = fs.readFileSync('${RUST_TOOLCHAIN_FILE}', 'utf8');
const channel = /^\s*channel\s*=\s*"([^"]+)"/m.exec(toml)?.[1];
if (!channel) { console.error('${RUST_TOOLCHAIN_FILE} has no channel = "..."'); process.exit(1); }
const list = /^\s*targets\s*=\s*\[([^\]]*)\]/m.exec(toml)?.[1] ?? '';
const targets = [...list.matchAll(/"([^"]+)"/g)].map(match => match[1]);
process.stdout.write([pnpm, channel, ...targets].join(' ') + '\n');
`.trim();

/**
 * Installs the snapshot's toolchains: git, gcc, pnpm, yarn, uv, Rust and Go.
 * A plain string, because storm.config.ts holds no functions (storm 0.23+): it
 * reads pnpm's version and the Rust toolchain from TOOLCHAIN_BASE_FILES in the
 * build sandbox, with the image's Node.
 */
export const TOOLCHAIN_SCRIPT = runnerScript([
  // An assignment, not `read <<< "$(...)"`, so `set -e` stops on a failed read.
  `TOOLCHAIN_VERSIONS="$(node - <<'READ_TOOLCHAIN_VERSIONS'\n${READ_TOOLCHAIN_VERSIONS}\nREAD_TOOLCHAIN_VERSIONS\n)"`,
  'read -r PNPM_VERSION RUST_CHANNEL RUST_TARGETS <<< "$TOOLCHAIN_VERSIONS"',
  'if command -v apt-get >/dev/null 2>&1; then sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends git gcc libc6-dev; else sudo dnf install -y -q git gcc; fi',
  // Install pnpm and yarn into $HOME/.local (matching PERSIST_LOCAL_BIN_PATH)
  // and remove any stale shims so they beat the image's /usr/local/bin/pnpm
  // (for example, the preinstalled pnpm in the base image) and never depend on
  // sudo's secure_path.
  PERSIST_LOCAL_BIN_PATH,
  'rm -f "$HOME/.local/bin/pnpm" "$HOME/.local/bin/pnpx" "$HOME/.local/bin/yarn" "$HOME/.local/bin/yarnpkg"',
  `npm install --global --no-fund --no-audit --loglevel=error --prefix "$HOME/.local" "pnpm@$PNPM_VERSION" "yarn@${YARN_VERSION}"`,
  'hash -r',
  `curl -LsSf https://astral.sh/uv/${UV_VERSION}/install.sh | env UV_NO_MODIFY_PATH=1 sh`,
  // The image has no Python >= 3.12. Without one, turbo resolves
  // vercel-runtime#build and vercel-workers#build as uncacheable with a
  // different external-dependency hash, and the first build's uv then
  // downloads one, so every later run hashes them differently. Installing
  // the Python that uv would download (its newest, as nothing pins one)
  // makes the first build's hashes the steady-state ones.
  'uv python install',
  'curl -sSf https://sh.rustup.rs | sh -s -- -y --no-modify-path --profile minimal --default-toolchain "$RUST_CHANNEL"',
  'if [ -n "$RUST_TARGETS" ]; then rustup target add --toolchain "$RUST_CHANNEL" $RUST_TARGETS; fi',
  'case "$(uname -m)" in aarch64|arm64) GO_ARCH=arm64 ;; *) GO_ARCH=amd64 ;; esac',
  `curl -sSL "https://go.dev/dl/go${GO_VERSION}.linux-\${GO_ARCH}.tar.gz" | sudo tar -C /usr/local -xz`,
  'echo "node $(node --version) ($(uname -m)), pnpm $(pnpm --version), yarn $(yarn --version), $(uv --version), $(uv python find), $(rustc --version), $(go version)"',
]);

/**
 * Returns a plain-data toolchain step that installs the latest release of
 * Node.js `major` (for example 20 or 22) into `$HOME/.local/bin` and persists
 * `$HOME/.local/bin` first on PATH in bash login profiles.
 */
export function nodeMajorToolchainStep(major: 20 | 22) {
  return {
    label: `Installing Node.js ${major}`,
    script: bashScript([
      PERSIST_LOCAL_BIN_PATH,
      `STORM_NODE_MAJOR=${major}`,
      'if [ "$(node -p \'process.versions.node.split(".")[0]\')" != "$STORM_NODE_MAJOR" ]; then',
      '  case "$(uname -m)" in aarch64|arm64) arch=arm64 ;; *) arch=x64 ;; esac',
      `  STORM_NODE_TARBALL="$(curl -fsSL "https://nodejs.org/dist/latest-v${major}.x/SHASUMS256.txt" | awk -v m="${major}" -v a="$arch" '$2 ~ ("^node-v" m "\\\\.[0-9]+\\\\.[0-9]+-linux-" a "\\\\.tar\\\\.gz$") { print $2; exit }')"`,
      '  if [ -z "$STORM_NODE_TARBALL" ]; then',
      `    echo "Could not resolve Node.js v${major}.x linux-$arch tarball from nodejs.org" >&2`,
      '    exit 1',
      '  fi',
      '  STORM_NODE_DIR="$(basename "$STORM_NODE_TARBALL" .tar.gz)"',
      `  curl -fsSL "https://nodejs.org/dist/latest-v${major}.x/$STORM_NODE_TARBALL" | tar -xz -C "$HOME/.local"`,
      '  ln -sf "$HOME/.local/$STORM_NODE_DIR/bin/"* "$HOME/.local/bin/"',
      'fi',
      'hash -r',
      'node --version',
    ]),
  } as const;
}

/**
 * The install needs no npm login: every package in the lockfile is public,
 * the same as for CI's `pnpm install`.
 */
export const INSTALL_SCRIPT = runnerScript(['pnpm install --frozen-lockfile']);

/**
 * The CLI build with turbo's local cache only. `new-only` prints the output
 * of every task that runs and only the hash of cached ones, so a snapshot's
 * cold build shows progress and a run's build stays short. `stream` prints
 * each line as it arrives instead of letting turbo group output per task.
 */
export const BUILD_SCRIPT = runnerScript([
  'pnpm exec turbo --no-update-notifier run build:package --filter=vercel --cache=local:rw --output-logs=new-only --log-order=stream',
]);

// Each Testserver sandbox gets 4 Vitest workers, each spawning CLI processes:
// about 1.2 GB, so 2 vCPUs (4 GB) per sandbox. The in-runner CLI build's
// floor is 8: a cold build takes about as long on 8 vCPUs as on 16, and 2–3
// times as long on 2.
export const SNAPSHOT_BUILD_VCPUS = 8;

/**
 * vCPUs for a runner that builds the CLI and then tests against the run's
 * Testserver sandboxes: 2 per sandbox, at least 8 for the build, at most 16.
 * storm reads the pool's resolved `sandboxes` and uses `min` without a pool.
 */
export const RUNNER_VCPUS = {
  resource: 'testserverPool',
  option: 'sandboxes',
  per: 2,
  min: 8,
  max: 16,
} as const;

const PREBUILD_INSTALL = {
  label: 'pnpm install',
  script: INSTALL_SCRIPT,
} as const;
const RUN_INSTALL = {
  label: 'pnpm install',
  script: INSTALL_SCRIPT,
  whenChanged: ['**/package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'],
} as const;
const BUILD = { label: 'The CLI build', script: BUILD_SCRIPT } as const;

const TOOLCHAIN_STEP = {
  label: 'Installing the toolchains',
  baseFiles: TOOLCHAIN_BASE_FILES,
  script: TOOLCHAIN_SCRIPT,
} as const;

/**
 * The runner's name and snapshot, plain data for `vercelSandbox({ ... })`.
 * This lane and the CLI unit tests (internals/cli-core/storm.config.ts) both
 * use it, so they start from one runner snapshot per base.
 */
export const RUNNER_NAME = 'vercel-storm-suite';
export const RUNNER_SNAPSHOT = {
  vcpus: SNAPSHOT_BUILD_VCPUS,
  summary: 'toolchains, pnpm install and a full CLI build, about 2–3 minutes',
  toolchains: [TOOLCHAIN_STEP],
  prebuild: [PREBUILD_INSTALL, BUILD],
} as const;

/** Snapshot variant for running the CLI unit suite on Node 20 or Node 22. */
export function nodeRunnerSnapshot(major: 20 | 22) {
  return {
    vcpus: SNAPSHOT_BUILD_VCPUS,
    summary: `Node ${major} toolchains, pnpm install and a full CLI build, about 2–3 minutes`,
    toolchains: [nodeMajorToolchainStep(major), TOOLCHAIN_STEP],
    prebuild: [PREBUILD_INSTALL, BUILD],
  } as const;
}

/** Each run's install (when manifests/lockfile changed) and incremental CLI build. */
export const RUNNER_RUN = { install: RUN_INSTALL, build: BUILD } as const;
