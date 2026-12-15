import { spawn } from 'node:child_process';
import { delimiter, join, resolve } from 'node:path';
import fs from 'fs-extra';
import json5 from 'json5';
import {
  cloneEnv,
  NowBuildError,
  type Span,
  spawnAsync,
  VERCEL_TURBO_SETUP_ACTIVE_ENV,
} from '@vercel/build-utils';
import type { BuildOutput } from './do-build';

export const VERCEL_ENABLE_TURBO_SETUP_ENV = 'VERCEL_ENABLE_TURBO_SETUP';
export const TURBO_SETUP_HOST_TOOLS_ENV = 'TURBO_SETUP_HOST_TOOLS';
export const TURBO_TOOL_STORE_ENV = 'TURBO_TOOL_STORE';

export type InstallCommandMode = 'default' | 'custom' | 'empty';

export interface TurboExperimentalSetupCapabilities {
  lockSchema?: number;
  target?: string;
  features?: string[];
}

export interface TurboCapabilities {
  abiVersion: number;
  cliVersion?: string;
  managedRunSchemas?: unknown[];
  experimentalSetup?: TurboExperimentalSetupCapabilities | null;
}

export interface TurboSetupRepoConfig {
  repoRootPath: string;
  hasTurboLock: boolean;
  hasExperimentalSetup: boolean;
  turboConfigPath?: string;
  turboLockPath: string;
}

/**
 * `turbo setup --no-lock` is only valid with `--tools-only`. A default install
 * that has a lockfile is the only plan that installs dependencies.
 */
export type SetupPlan =
  | {
      kind: 'setup-with-install';
      args: string[];
      installCommandMode: 'default';
    }
  | {
      kind: 'tools-only';
      args: string[];
      installCommandMode: InstallCommandMode;
    };

export interface TurboSetupSession {
  activated: true;
  repoRootPath: string;
  turboBin: string;
  turboBinSource: 'local' | 'global';
  capabilities: TurboCapabilities;
  installCommandMode: InstallCommandMode;
  plan: SetupPlan;
  managedEnv: Record<string, string>;
  cleanup(): Promise<void>;
}

export interface TurboSetupDeps {
  probeCapabilities?(
    turboBin: string,
    opts: { cwd: string; env: NodeJS.ProcessEnv }
  ): Promise<TurboCapabilities | null>;
  findGlobalTurbo?(
    env: NodeJS.ProcessEnv,
    excludePath?: string
  ): Promise<string | null>;
  probePrintEnvSupport?(
    turboBin: string,
    opts: { cwd: string; env: NodeJS.ProcessEnv }
  ): Promise<boolean>;
  runTurboSetup?(
    turboBin: string,
    args: string[],
    opts: { cwd: string; env: NodeJS.ProcessEnv; prettyCommand: string }
  ): Promise<void>;
  readManagedEnv?(
    turboBin: string,
    opts: { cwd: string; env: NodeJS.ProcessEnv }
  ): Promise<Record<string, string>>;
}

export interface InitTurboSetupOptions {
  repoRootPath: string;
  installCommand: string | null | undefined;
  output: BuildOutput;
  span?: Span;
  env?: NodeJS.ProcessEnv;
  deps?: TurboSetupDeps;
}

type CandidateDecision =
  | { status: 'ready'; caps: TurboCapabilities }
  | { status: 'experimental-only-fallback'; caps: TurboCapabilities }
  | { status: 'missing-host-tools'; caps: TurboCapabilities }
  | { status: 'unsupported' };

export type ResolveTurboBinaryResult =
  | {
      action: 'activate';
      bin: string;
      source: 'local' | 'global';
      caps: TurboCapabilities;
    }
  | {
      action: 'fallback';
      reason: string;
    };

const SETUP_TAIL = ['--skip-infer', '--no-update-notifier'];

/**
 * Determine whether `turbo setup` integration is enabled for the current run.
 *
 * - `VERCEL_ENABLE_TURBO_SETUP=0` or `false`: explicitly disabled everywhere.
 * - `VERCEL_ENABLE_TURBO_SETUP=1` or `true`: explicitly enabled everywhere.
 * - Unset inside Vercel's build container (`VERCEL_BUILD_IMAGE` set): enabled
 *   only when the container opted this build in (e.g. via `TURBO_SETUP_HOST_TOOLS`).
 * - Unset locally (`!VERCEL_BUILD_IMAGE`): enabled so repo opt-in activates automatically.
 */
export function isTurboSetupEnabled(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  const raw = env[VERCEL_ENABLE_TURBO_SETUP_ENV]?.trim().toLowerCase();
  if (raw === '0' || raw === 'false') {
    return false;
  }
  if (raw === '1' || raw === 'true') {
    return true;
  }
  if (env.VERCEL_BUILD_IMAGE) {
    return parseHostToolsEnv(env).length > 0;
  }
  return true;
}

export function classifyInstallCommand(
  installCommand: string | null | undefined
): InstallCommandMode {
  if (typeof installCommand === 'string') {
    return installCommand.trim().length > 0 ? 'custom' : 'empty';
  }
  return 'default';
}

export function parseHostToolsEnv(
  env: NodeJS.ProcessEnv = process.env
): string[] {
  const raw = env[TURBO_SETUP_HOST_TOOLS_ENV];
  if (!raw) {
    return [];
  }
  return raw
    .split(',')
    .map(tool => tool.trim())
    .filter(Boolean);
}

export async function detectTurboSetupRepoConfig(
  repoRootPath: string,
  output?: Pick<BuildOutput, 'warn' | 'debug'>
): Promise<TurboSetupRepoConfig> {
  const turboLockPath = join(repoRootPath, 'turbo.lock');
  const turboJsonPath = join(repoRootPath, 'turbo.json');
  const turboJsoncPath = join(repoRootPath, 'turbo.jsonc');

  const [hasTurboLock, hasTurboJson, hasTurboJsonc] = await Promise.all([
    fs.pathExists(turboLockPath),
    fs.pathExists(turboJsonPath),
    fs.pathExists(turboJsoncPath),
  ]);

  const turboConfigPath = hasTurboJson
    ? turboJsonPath
    : hasTurboJsonc
      ? turboJsoncPath
      : undefined;

  let hasExperimentalSetup = false;
  if (turboConfigPath) {
    try {
      const content = await fs.readFile(turboConfigPath, 'utf8');
      const parsed = json5.parse(content);
      if (
        parsed !== null &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed)
      ) {
        const futureFlags = (parsed as Record<string, unknown>).futureFlags;
        if (
          futureFlags !== null &&
          typeof futureFlags === 'object' &&
          !Array.isArray(futureFlags)
        ) {
          hasExperimentalSetup =
            (futureFlags as Record<string, unknown>).experimentalSetup === true;
        }
      }
    } catch (err) {
      output?.warn(
        `Warning: Failed to parse ${turboConfigPath} while checking for Turborepo setup configuration: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  return {
    repoRootPath,
    hasTurboLock,
    hasExperimentalSetup,
    turboConfigPath,
    turboLockPath,
  };
}

export function supportsGraduatedSetup(caps: TurboCapabilities): boolean {
  return (
    Array.isArray(caps.managedRunSchemas) && caps.managedRunSchemas.length > 0
  );
}

export function supportsExperimentalSetup(caps: TurboCapabilities): boolean {
  return (
    caps.experimentalSetup !== null &&
    typeof caps.experimentalSetup === 'object'
  );
}

export function supportsHostTools(caps: TurboCapabilities): boolean {
  return caps.experimentalSetup?.features?.includes('host-tools') === true;
}

export function parseTurboCapabilities(
  stdout: string
): TurboCapabilities | null {
  const trimmed = stdout.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = JSON.parse(trimmed);
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      typeof (parsed as Record<string, unknown>).abiVersion !== 'number'
    ) {
      return null;
    }
    return parsed as TurboCapabilities;
  } catch {
    return null;
  }
}

export function parseTurboExecEnvJson(stdout: string): Record<string, string> {
  const trimmed = stdout.trim();
  if (!trimmed) {
    throw new Error('`turbo exec --print-env=json` returned empty output.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    throw new Error(
      `Failed to parse JSON from \`turbo exec --print-env=json\`: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(
      '`turbo exec --print-env=json` did not return a JSON object.'
    );
  }

  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(
    parsed as Record<string, unknown>
  )) {
    if (typeof value === 'string') {
      result[key] = value;
    }
  }
  return result;
}

export function planTurboSetup({
  hasTurboLock,
  installCommandMode,
}: {
  hasTurboLock: boolean;
  installCommandMode: InstallCommandMode;
}): SetupPlan {
  if (hasTurboLock && installCommandMode === 'default') {
    return {
      kind: 'setup-with-install',
      args: ['setup', '--frozen', ...SETUP_TAIL],
      installCommandMode: 'default',
    };
  }
  return {
    kind: 'tools-only',
    args: [
      'setup',
      hasTurboLock ? '--frozen' : '--no-lock',
      '--tools-only',
      ...SETUP_TAIL,
    ],
    installCommandMode,
  };
}

function execCapture(
  bin: string,
  args: string[],
  opts: { cwd: string; env: NodeJS.ProcessEnv }
): Promise<{
  exitCode: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}> {
  return new Promise(resolvePromise => {
    const needsShell =
      process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin);
    const child = spawn(bin, args, {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: needsShell,
    });

    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => stdoutChunks.push(chunk));
    child.stderr?.on('data', (chunk: string) => stderrChunks.push(chunk));

    child.on('error', error => {
      resolvePromise({
        exitCode: null,
        stdout: stdoutChunks.join(''),
        stderr: stderrChunks.join(''),
        error,
      });
    });

    child.on('close', exitCode => {
      resolvePromise({
        exitCode,
        stdout: stdoutChunks.join(''),
        stderr: stderrChunks.join(''),
      });
    });
  });
}

export async function probeTurboCapabilities(
  turboBin: string,
  opts: { cwd: string; env: NodeJS.ProcessEnv }
): Promise<TurboCapabilities | null> {
  const res = await execCapture(
    turboBin,
    ['--__internal-managed-run-capabilities'],
    opts
  );
  if (res.error || res.exitCode !== 0) {
    return null;
  }
  return parseTurboCapabilities(res.stdout);
}

async function defaultProbePrintEnvSupport(
  turboBin: string,
  opts: { cwd: string; env: NodeJS.ProcessEnv }
): Promise<boolean> {
  const res = await execCapture(turboBin, ['exec', '--help'], opts);
  return `${res.stdout}\n${res.stderr}`.includes('--print-env');
}

async function defaultReadManagedEnv(
  turboBin: string,
  opts: { cwd: string; env: NodeJS.ProcessEnv }
): Promise<Record<string, string>> {
  const res = await execCapture(
    turboBin,
    ['exec', '--print-env=json', '--skip-infer', '--no-update-notifier'],
    opts
  );
  if (res.error || res.exitCode !== 0) {
    const detail =
      res.error?.message || res.stderr.trim() || `exit ${res.exitCode}`;
    throw new NowBuildError({
      code: 'TURBO_SETUP_EXEC_ENV_FAILED',
      message: `Failed to read managed environment from \`turbo exec --print-env=json\`: ${detail}`,
    });
  }
  try {
    return parseTurboExecEnvJson(res.stdout);
  } catch (err) {
    throw new NowBuildError({
      code: 'TURBO_SETUP_EXEC_ENV_FAILED',
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

async function isExecutableFile(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) return false;
    if (process.platform === 'win32') return true;
    return (stat.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

async function defaultFindGlobalTurbo(
  env: NodeJS.ProcessEnv,
  excludePath?: string
): Promise<string | null> {
  const pathEnv = env.PATH;
  if (!pathEnv) {
    return null;
  }
  const normalizedExclude = excludePath ? resolve(excludePath) : undefined;
  const binNames =
    process.platform === 'win32'
      ? ['turbo.cmd', 'turbo.exe', 'turbo']
      : ['turbo'];

  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    for (const binName of binNames) {
      const candidate = join(dir, binName);
      if (normalizedExclude && resolve(candidate) === normalizedExclude) {
        continue;
      }
      if (await isExecutableFile(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

function getLocalTurboBinPath(rootDir: string): string {
  return join(
    rootDir,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'turbo.cmd' : 'turbo'
  );
}

function evaluateCandidate(
  caps: TurboCapabilities | null,
  {
    hasExperimentalSetup,
    requiresHostTools,
  }: { hasExperimentalSetup: boolean; requiresHostTools: boolean }
): CandidateDecision {
  if (!caps) {
    return { status: 'unsupported' };
  }
  if (hasExperimentalSetup) {
    if (!supportsExperimentalSetup(caps) && !supportsGraduatedSetup(caps)) {
      return { status: 'unsupported' };
    }
    if (requiresHostTools && !supportsHostTools(caps)) {
      return { status: 'missing-host-tools', caps };
    }
    return { status: 'ready', caps };
  }

  // `hasTurboLock && !hasExperimentalSetup`: only activate once turbo graduates setup.
  if (!supportsGraduatedSetup(caps)) {
    return { status: 'experimental-only-fallback', caps };
  }
  if (requiresHostTools && !supportsHostTools(caps)) {
    return { status: 'missing-host-tools', caps };
  }
  return { status: 'ready', caps };
}

function pickMoreSpecificFailure(
  current: CandidateDecision | undefined,
  next: CandidateDecision
): CandidateDecision {
  const rank = (d: CandidateDecision | undefined): number => {
    if (!d) return 0;
    if (d.status === 'unsupported') return 1;
    if (d.status === 'experimental-only-fallback') return 2;
    if (d.status === 'missing-host-tools') return 3;
    return 4;
  };
  return rank(next) >= rank(current) ? next : current!;
}

function buildHostToolsUnsupportedError(
  hostTools: string[],
  caps: TurboCapabilities
): NowBuildError {
  const versionInfo = caps.cliVersion ? ` (turbo ${caps.cliVersion})` : '';
  return new NowBuildError({
    code: 'TURBO_SETUP_HOST_TOOLS_UNSUPPORTED',
    message: `TURBO_SETUP_HOST_TOOLS="${hostTools.join(',')}" was requested, but the resolved \`turbo\` binary${versionInfo} does not advertise the "host-tools" capability.`,
  });
}

function buildTurboSetupUnsupportedError(repoRootPath: string): NowBuildError {
  return new NowBuildError({
    code: 'TURBO_SETUP_UNSUPPORTED',
    message: `Turborepo \`futureFlags.experimentalSetup\` is enabled in "${repoRootPath}", but \`turbo\` must be available in node_modules/.bin or on PATH.`,
  });
}

export async function resolveTurboBinary({
  repoConfig,
  env,
  deps = {},
}: {
  repoConfig: TurboSetupRepoConfig;
  env: NodeJS.ProcessEnv;
  output: BuildOutput;
  deps?: TurboSetupDeps;
}): Promise<ResolveTurboBinaryResult> {
  const probe = deps.probeCapabilities ?? probeTurboCapabilities;
  const findGlobal = deps.findGlobalTurbo ?? defaultFindGlobalTurbo;
  const probePrintEnv =
    deps.probePrintEnvSupport ?? defaultProbePrintEnvSupport;

  const hostTools = parseHostToolsEnv(env);
  const requiresHostTools = hostTools.length > 0;
  const probeOpts = { cwd: repoConfig.repoRootPath, env: cloneEnv(env) };

  let bestFailure: CandidateDecision | undefined;

  const consider = async (
    bin: string,
    source: 'local' | 'global'
  ): Promise<ResolveTurboBinaryResult | undefined> => {
    const caps = await probe(bin, probeOpts);
    let decision = evaluateCandidate(caps, {
      hasExperimentalSetup: repoConfig.hasExperimentalSetup,
      requiresHostTools,
    });
    // `host-tools` already implies `exec --print-env`. Older binaries (for
    // example 2.11.9, when host tools are not requested) must be checked.
    if (decision.status === 'ready' && !supportsHostTools(decision.caps)) {
      const printEnv = await probePrintEnv(bin, probeOpts);
      if (!printEnv) {
        decision = { status: 'unsupported' };
      }
    }
    if (decision.status === 'ready') {
      return {
        action: 'activate',
        bin,
        source,
        caps: decision.caps,
      };
    }
    bestFailure = pickMoreSpecificFailure(bestFailure, decision);
    return undefined;
  };

  const localBin = getLocalTurboBinPath(repoConfig.repoRootPath);
  if (await isExecutableFile(localBin)) {
    const activated = await consider(localBin, 'local');
    if (activated) return activated;
  }

  const globalBin = await findGlobal(env, localBin);
  if (globalBin) {
    const activated = await consider(globalBin, 'global');
    if (activated) return activated;
  }

  if (!repoConfig.hasExperimentalSetup) {
    if (bestFailure?.status === 'missing-host-tools') {
      throw buildHostToolsUnsupportedError(hostTools, bestFailure.caps);
    }
    return {
      action: 'fallback',
      reason:
        'Found `turbo.lock` without `futureFlags.experimentalSetup: true`, and resolved `turbo` does not advertise graduated setup.',
    };
  }

  if (bestFailure?.status === 'missing-host-tools') {
    throw buildHostToolsUnsupportedError(hostTools, bestFailure.caps);
  }
  throw buildTurboSetupUnsupportedError(repoConfig.repoRootPath);
}

/**
 * Detect whether the repository opts into `turbo setup`, probe capabilities,
 * run `turbo setup` with the appropriate lockfile/install flags, read the
 * managed environment from `turbo exec --print-env=json`, and apply it to `env`.
 *
 * Returns `null` when `turbo setup` does not activate (zero extra spawns when
 * neither `turbo.lock` nor `futureFlags.experimentalSetup: true` is present).
 */
export async function initTurboSetup({
  repoRootPath,
  installCommand,
  output,
  span,
  env = process.env,
  deps = {},
}: InitTurboSetupOptions): Promise<TurboSetupSession | null> {
  if (!isTurboSetupEnabled(env)) {
    output.debug('Turborepo setup integration is disabled via environment.');
    return null;
  }

  const repoConfig = await detectTurboSetupRepoConfig(repoRootPath, output);
  if (!repoConfig.hasTurboLock && !repoConfig.hasExperimentalSetup) {
    return null;
  }

  const resolution = await resolveTurboBinary({
    repoConfig,
    env,
    output,
    deps,
  });

  if (resolution.action === 'fallback') {
    output.debug(
      `Skipping \`turbo setup\` and falling back to default provisioning: ${resolution.reason}`
    );
    return null;
  }

  const installCommandMode = classifyInstallCommand(installCommand);
  const plan = planTurboSetup({
    hasTurboLock: repoConfig.hasTurboLock,
    installCommandMode,
  });
  const prettyFlags = plan.args.filter(
    arg => arg !== '--skip-infer' && arg !== '--no-update-notifier'
  );
  const prettyCommand = `turbo ${prettyFlags.join(' ')}`;

  const runSetup =
    deps.runTurboSetup ??
    ((bin, args, opts) =>
      spawnAsync(bin, args, {
        cwd: opts.cwd,
        env: opts.env,
        prettyCommand: opts.prettyCommand,
        // Windows will not execute a `.cmd` shim unless spawn uses a shell.
        shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin),
      }));
  const readManagedEnv = deps.readManagedEnv ?? defaultReadManagedEnv;

  const cleanupUntrackedTurboLock = async () => {
    if (
      !repoConfig.hasTurboLock &&
      (await fs.pathExists(repoConfig.turboLockPath))
    ) {
      await fs.remove(repoConfig.turboLockPath).catch(() => {});
    }
  };

  let managedEnv: Record<string, string>;
  try {
    output.log(`Running \`${prettyCommand}\`...`);
    const invokeEnv = cloneEnv(env);
    // Match `runNpmInstall`: a production NODE_ENV would omit devDependencies.
    if (plan.kind === 'setup-with-install') {
      delete invokeEnv.NODE_ENV;
    }
    const runSetupStep = () =>
      runSetup(resolution.bin, plan.args, {
        cwd: repoRootPath,
        env: invokeEnv,
        prettyCommand,
      });

    if (span) {
      await span.child('vc.turboSetup').trace(runSetupStep);
    } else {
      await runSetupStep();
    }

    await cleanupUntrackedTurboLock();

    const readEnvStep = () =>
      readManagedEnv(resolution.bin, {
        cwd: repoRootPath,
        env: cloneEnv(env),
      });

    managedEnv = span
      ? await span.child('vc.turboExecEnv').trace(readEnvStep)
      : await readEnvStep();
  } catch (err) {
    await cleanupUntrackedTurboLock();
    throw err;
  }

  const previousEnv = new Map<string, string | undefined>();
  const setEnv = (key: string, value: string | undefined) => {
    if (!previousEnv.has(key)) {
      previousEnv.set(key, env[key]);
    }
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  };

  for (const [key, value] of Object.entries(managedEnv)) {
    setEnv(key, value);
  }
  setEnv(VERCEL_TURBO_SETUP_ACTIVE_ENV, '1');

  // Only a real workspace install may suppress later default installs, and only
  // for package.json files that share this repo's lockfile.
  if (plan.kind === 'setup-with-install') {
    setEnv('VERCEL_INSTALL_COMPLETED', '1');
    setEnv('VERCEL_INSTALL_COMPLETED_PATH', join(repoRootPath, 'package.json'));
  }

  let cleanedUp = false;
  return {
    activated: true,
    repoRootPath,
    turboBin: resolution.bin,
    turboBinSource: resolution.source,
    capabilities: resolution.caps,
    installCommandMode,
    plan,
    managedEnv,
    async cleanup() {
      if (cleanedUp) return;
      cleanedUp = true;
      for (const [key, prev] of previousEnv.entries()) {
        if (prev === undefined) {
          delete env[key];
        } else {
          env[key] = prev;
        }
      }
      await cleanupUntrackedTurboLock();
    },
  };
}
