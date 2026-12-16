#!/usr/bin/env node
/* biome-ignore-all lint/suspicious/noConsole: CLI entry point */
// The JS CLI's entry point (dist/vc.js). @vercel/cli-support ships it, and the
// vercel launcher (src/launcher.js) imports it when the native binary can't
// run. The native binary's pkg.js enters it too, and a repository checkout
// runs it directly.
//
// This shim defers loading the real module until the compile cache is enabled.
// https://nodejs.org/api/module.html#moduleenablecompilecachecachedir
// enableCompileCache was added in Node.js 22.8.0, so we need to handle older versions.
import { sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const entryAt = performance.now();
// The launcher sets these when it imports this file, so its own startup time
// counts too.
const ENTRY_AT = Symbol.for('vercel.cli.entry-at');
const STARTUP_TIMINGS = Symbol.for('vercel.cli.startup-timings');
const launched = ENTRY_AT in globalThis;
if (!launched) Reflect.set(globalThis, ENTRY_AT, entryAt);
const startupTimings = launched
  ? globalThis[STARTUP_TIMINGS]
  : process.env.VERCEL_TELEMETRY_DISABLED
    ? undefined
    : {
        marks: [
          {
            phase: 'compile_cache',
            timestamp: Number(process.hrtime.bigint() / BigInt(1000)),
          },
        ],
      };
if (!launched) Reflect.set(globalThis, STARTUP_TIMINGS, startupTimings);
function markStartup(phase) {
  startupTimings?.marks.push({
    phase,
    timestamp: Number(process.hrtime.bigint() / BigInt(1000)),
  });
}
if (!launched) {
  try {
    const { enableCompileCache } = await import('node:module');
    if (enableCompileCache) {
      enableCompileCache();
    }
  } catch {}
  markStartup('launcher');
}

// Read by src/index.ts and reported in telemetry. pkg.js (the native binary)
// and the vercel launcher set it before this file runs; otherwise this file
// was run directly: by a process the native binary spawned, or from a
// repository checkout.
const LAUNCH = Symbol.for('vercel.cli.launch');
if (globalThis[LAUNCH] === undefined) {
  const notInNodeModules = !fileURLToPath(import.meta.url)
    .split(sep)
    .includes('node_modules');
  globalThis[LAUNCH] =
    process.env.VERCEL_VC_NATIVE === '1'
      ? { runtime: 'cli-support', reason: 'inherited_native_env' }
      : notInNodeModules
        ? { runtime: 'cli-support', reason: 'not_in_node_modules' }
        : { runtime: 'cli-support' };
}

if (process.argv[2] === '--internal-build-worker') {
  const {
    applyInternalBuildRequest,
    InternalBuildWorkerReport,
    preloadInternalBuild,
    waitForInternalBuildRequest,
  } = await import('./internal-build-worker.js');
  const report = new InternalBuildWorkerReport({ entryAt });
  // Only module loading belongs here: argv, env, and cwd still belong to the
  // prewarm process until the build request is applied.
  const handoff = await waitForInternalBuildRequest(
    process.argv.slice(2),
    () =>
      preloadInternalBuild(
        () => import('./commands/build/index.js'),
        () => import('./internal-build.js'),
        report
      ),
    { report }
  );
  // A prewarmed worker idles until its request arrives; start startup
  // telemetry from the handoff instead of process entry.
  Reflect.set(globalThis, Symbol.for('vercel.cli.entry-at'), performance.now());
  startupTimings?.marks.splice(0);
  globalThis[Symbol.for('vercel.cli.fatal-error-handler')] = error =>
    handoff.error(error);

  try {
    // The caller must provide the complete environment for a non-interactive
    // build-container invocation before normal CLI initialization starts.
    applyInternalBuildRequest(handoff.request);
    const { runInternalBuild } = await import('./internal-build.js');
    let exitCode = await runInternalBuild();
    if (exitCode === undefined) {
      // Importing index.js starts the full CLI with the applied request.
      const { cliPromise } = await import('./index.js');
      exitCode = await cliPromise;
    }
    await handoff.complete(exitCode ?? 0);
  } catch (error) {
    await handoff.error(error);
    process.exitCode = 1;
  }

  process.exit(process.exitCode ?? 0);
}

// Fast path for --version to avoid loading the entire CLI
if (
  process.argv.length === 3 &&
  (process.argv[2] === '--version' || process.argv[2] === '-v')
) {
  const { version, buildLabel } = await import('./version.mjs');
  const labels = [];
  if (process.env.VERCEL_VC_NATIVE === '1') labels.push('native');
  // Optional build metadata stamped by CI (e.g. "pr-115 abc1234").
  if (buildLabel) labels.push(buildLabel);
  const suffix = labels.length > 0 ? ` (${labels.join(', ')})` : '';
  console.error(`Vercel CLI ${version}${suffix}`);
  console.log(version);
  process.exit(0);
}

// The `--help` fast path prints the version banner without src/index.ts. It
// follows the same rule: a non-interactive run gets no banner. With only
// `--help` in argv, that is an agent with no terminal on stdin (FORCE_TTY as
// in src/index.ts). The help must print even if the detection does not load.
async function helpPrintsVersionBanner() {
  // `isatty` reads the file descriptor. A read of `process.stdin` creates the
  // stream, which this fast path must not do.
  const { isatty } = await import('node:tty');
  if (isatty(0) || process.env.FORCE_TTY === '1') {
    return true;
  }
  try {
    const { determineAgent } = await import('@vercel/detect-agent');
    return !(await determineAgent()).isAgent;
  } catch {
    return true;
  }
}

// Fast path for --help to avoid loading the entire CLI. The build generates
// root-help-commands.mjs from the command registry; without it, fall through
// to the full CLI, which renders the same help from the registry.
if (
  process.argv.length === 3 &&
  (process.argv[2] === '--help' || process.argv[2] === '-h')
) {
  let rootHelp;
  try {
    const { version } = await import('./version.mjs');
    const { help } = await import('./help.js');
    const { rootHelpCommands } = await import('./root-help-commands.mjs');
    rootHelp = {
      version,
      text: help(rootHelpCommands, process.stdout.columns),
    };
  } catch {
    rootHelp = undefined;
  }
  if (rootHelp) {
    if (await helpPrintsVersionBanner()) {
      console.error(`Vercel CLI ${rootHelp.version}`);
    }
    process.stdout.write(rootHelp.text);
    process.exit(0);
  }
}

markStartup('dependencies');
try {
  await import('./index.js');
} catch (error) {
  // Global-config paths are resolved during module initialization, before the
  // command router and its client exist. Report local parser failures without
  // dumping a stack or loading configuration again to construct the error.
  if (
    error?.name !== 'ArgError' ||
    ![
      'ARG_UNKNOWN_OPTION',
      'ARG_MISSING_REQUIRED_LONGARG',
      'ARG_MISSING_REQUIRED_SHORTARG',
    ].includes(error.code)
  ) {
    throw error;
  }
  let nonInteractive = false;
  for (const arg of process.argv.slice(2)) {
    if (arg === '--') break;
    if (arg === '--non-interactive' || arg === '--non-interactive=true') {
      nonInteractive = true;
    } else if (arg === '--non-interactive=false') {
      nonInteractive = false;
    }
  }
  if (nonInteractive) {
    console.log(
      JSON.stringify(
        {
          status: 'error',
          reason: 'invalid_arguments',
          message: error.message,
        },
        null,
        2
      )
    );
  } else {
    console.error(`✗ ${error.message}`);
  }
  // A usage error, like every other unknown or incomplete option.
  process.exit(2);
}
