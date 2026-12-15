// Downloads the native binary for `dist/vc.js` when its platform package is
// missing, for example because the install skipped optional dependencies.
// Loaded only on that path, so it never slows a normal launch.
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  createReadStream,
  createWriteStream,
  openSync,
  readSync,
} from 'node:fs';
import { chmod, mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import tar from 'tar-fs';
import fetch, { toNodeReadable, type FetchDispatcher } from './util/fetch';

const DEFAULT_REGISTRY = 'https://registry.npmjs.org';
// Tests shorten the limits with `__VERCEL_NATIVE_DOWNLOAD_LIMITS_MS`, such as
// `stall=200,start=200`.
const testLimits = new Map(
  (process.env.__VERCEL_NATIVE_DOWNLOAD_LIMITS_MS ?? '')
    .split(',')
    .map(pair => pair.split('='))
    .filter(([, ms]) => Number(ms) > 0)
    .map(([name, ms]) => [name, Number(ms)])
);
const METADATA_TIMEOUT_MS = testLimits.get('metadata') ?? 15_000;
const STALL_TIMEOUT_MS = testLimits.get('stall') ?? 30_000;
const TOTAL_TIMEOUT_MS = testLimits.get('total') ?? 5 * 60_000;
const PROGRESS_INTERVAL_MS = 30_000;
const START_TIMEOUT_MS = testLimits.get('start') ?? 30_000;
// Older than any download that can still be running.
const STALE_TEMP_MS = 2 * 5 * 60_000;

/**
 * Why a download failed, as an allowlisted telemetry value. Never contains
 * hostnames, paths, or other user data.
 */
export type DownloadErrorKind =
  | 'timed_out'
  | 'proxy_refused'
  | 'proxy_auth_required'
  | 'dns'
  | 'connection_refused'
  | 'connection_reset'
  | 'connect_timeout'
  | 'network'
  | 'tls'
  | 'http_403'
  | 'http_404'
  | 'http_other'
  | 'checksum_mismatch'
  | 'bad_metadata'
  | 'no_binary'
  | 'binary_did_not_start'
  | 'binary_killed'
  | 'binary_exited'
  | 'version_mismatch'
  | 'filesystem'
  | 'other';

/** Which step of the download failed, as an allowlisted telemetry value. */
export type DownloadPhase =
  | 'setup'
  | 'metadata'
  | 'tarball'
  | 'extract'
  | 'check'
  | 'install';

/**
 * Which limit a `timed_out` failure hit: the metadata request's, no data for
 * the stall limit while downloading the tarball, or the whole attempt's.
 */
export type DownloadTimeout = 'metadata' | 'stall' | 'total';

/**
 * How much of the tarball arrived before a failure, against its
 * `content-length` (`unknown` without one). `complete` is a failure after
 * the last byte, such as a checksum mismatch.
 */
export type DownloadProgress =
  | 'none'
  | 'under_half'
  | 'over_half'
  | 'complete'
  | 'unknown';

/** A download failure, with a short cause for the launcher's warning. */
export class NativeDownloadError extends Error {
  /** Yes/no facts about the network setup, for telemetry. */
  environment?: DownloadEnvironment;
  /** The step that failed. */
  phase?: DownloadPhase;
  /**
   * The system or library error code behind the kind, such as `EACCES` for
   * `filesystem`, or for a binary that didn't start, its spawn error (such as
   * `ETIMEDOUT` for a slow first start) or the signal that killed it. Set only
   * for codes, never messages.
   */
  code?: string;
  /** For `timed_out`: which limit fired. */
  timeout?: DownloadTimeout;
  /** For a failed tarball download: how much of it arrived. */
  progress?: DownloadProgress;
  /** How many attempts this run made: 1, or 2 after a quick retry. */
  attempts = 1;

  constructor(
    readonly detail: string,
    readonly kind: DownloadErrorKind
  ) {
    super(`Couldn't download the Vercel CLI binary (${detail})`);
    this.name = 'NativeDownloadError';
  }
}

export interface DownloadNativeBinaryOptions {
  /** Platform target, such as `darwin-arm64`, `linux-x64-musl` or `win32-x64`. */
  target: string;
  /** Exact version of the `vercel` package that is launching. */
  version: string;
  /**
   * Versioned cache directory. The binary is written to `<directory>/vercel`,
   * or `<directory>/vercel.exe` on Windows.
   */
  directory: string;
  /** Progress lines for stderr. Omitted when stderr must stay quiet. */
  log?: (line: string) => void;
  /**
   * Also retry timeouts (connect and metadata). Off without the JS CLI: every
   * run then tries again, and a network that drops packets would pay for two
   * timeouts on every command.
   */
  retryTimeouts?: boolean;
}

export interface DownloadedNativeBinary {
  bin: string;
  /** 1, or 2 when a quick retry succeeded. */
  attempts: number;
}

// Kinds that are often gone a moment later. Slow downloads (the stall and
// total limits) and anything about the package or binary itself are not.
const RETRYABLE_KINDS: DownloadErrorKind[] = [
  'dns',
  'connection_reset',
  'connect_timeout',
  'network',
];
// Retry only a failure this quick, so a retry adds little to a command an
// agent may stop after a couple of minutes.
const RETRY_WITHIN_MS = 20_000;
const RETRY_DELAY_MS = testLimits.get('retry-delay') ?? 1_000;

function isRetryable(
  failure: NativeDownloadError,
  retryTimeouts: boolean
): boolean {
  const timeout =
    failure.kind === 'connect_timeout' ||
    (failure.kind === 'timed_out' && failure.timeout === 'metadata');
  if (timeout) return retryTimeouts;
  return (
    RETRYABLE_KINDS.includes(failure.kind) ||
    (failure.kind === 'http_other' && /^HTTP 5\d\d$/.test(failure.detail))
  );
}

/**
 * Download `@vercel/vc-native-<target>@<version>`, check it against the
 * registry's integrity hash, check that it starts, and move it into place.
 * A quick failure that is often temporary, such as a reset connection or an
 * HTTP 5xx, is retried once.
 */
export async function downloadNativeBinary(
  options: DownloadNativeBinaryOptions
): Promise<DownloadedNativeBinary> {
  const startedAt = Date.now();
  try {
    return { bin: await attemptDownload(options), attempts: 1 };
  } catch (error) {
    const failure = toDownloadError(error);
    if (
      !isRetryable(failure, options.retryTimeouts ?? true) ||
      Date.now() - startedAt > RETRY_WITHIN_MS
    ) {
      throw failure;
    }
    options.log?.(
      `Couldn't download the Vercel CLI binary (${failure.detail}). Trying again…`
    );
    await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS));
    try {
      return { bin: await attemptDownload(options), attempts: 2 };
    } catch (retryError) {
      const retryFailure = toDownloadError(retryError);
      retryFailure.attempts = 2;
      throw retryFailure;
    }
  }
}

/**
 * One download attempt. Concurrent launches each work in their own temporary
 * files, and the final rename is atomic, so a partial binary is never visible.
 */
async function attemptDownload({
  target,
  version,
  directory,
  log,
}: DownloadNativeBinaryOptions): Promise<string> {
  const registry = (
    process.env.__VERCEL_NATIVE_DOWNLOAD_REGISTRY || DEFAULT_REGISTRY
  ).replace(/\/+$/, '');
  const id = randomUUID();
  const archive = join(directory, `.download-${id}.tgz`);
  const extracted = join(directory, `.extract-${id}`);
  const deadline = AbortSignal.timeout(TOTAL_TIMEOUT_MS);
  let dispatcher: FetchDispatcher | undefined;
  let phase: DownloadPhase = 'setup';
  const received: TarballProgress = { bytes: 0 };

  log?.(`Downloading the Vercel CLI binary for ${target}…`);
  try {
    await mkdir(directory, { recursive: true });
    await removeStaleTempFiles(directory);
    dispatcher = await getProxyDispatcher();
    phase = 'metadata';
    const { tarball, integrity } = await resolveTarball({
      registry,
      name: `@vercel/vc-native-${target}`,
      version,
      dispatcher,
      deadline,
    });
    phase = 'tarball';
    await downloadVerified({
      url: tarball,
      integrity,
      destination: archive,
      dispatcher,
      deadline,
      received,
      onProgress: bytes =>
        log?.(
          `Downloading the Vercel CLI binary for ${target}… ${formatMegabytes(bytes)}`
        ),
    });
    phase = 'extract';
    await pipeline(
      createReadStream(archive),
      createGunzip(),
      tar.extract(extracted, {
        // Keep only regular files and directories: links are the tar
        // traversal vector (CVE-2024-12905 / CVE-2025-48387).
        ignore: (_name: string, header?: { type?: string }) =>
          header?.type !== 'file' && header?.type !== 'directory',
      })
    );
    const name = target.startsWith('win32-') ? 'vercel.exe' : 'vercel';
    const binary = join(extracted, 'package', 'bin', name);
    if (!(await stat(binary).catch(() => null))?.isFile()) {
      throw new NativeDownloadError('the package has no binary', 'no_binary');
    }
    await chmod(binary, 0o755);
    phase = 'check';
    checkStarts(binary, version);
    phase = 'install';
    const destination = join(directory, name);
    try {
      await rename(binary, destination);
    } catch (error) {
      // Windows can't replace a binary that a concurrent launch is running.
      if (!(await stat(destination).catch(() => null))?.isFile()) throw error;
    }
    return destination;
  } catch (error) {
    const failure = toDownloadError(error, deadline);
    failure.phase = phase;
    if (failure.kind === 'timed_out') {
      // Only the tarball step has a stall limit, and only the metadata step
      // its own limit; the whole attempt's limit wins when it has passed.
      failure.timeout = deadline.aborted
        ? 'total'
        : phase === 'metadata'
          ? 'metadata'
          : phase === 'tarball'
            ? 'stall'
            : undefined;
    }
    if (phase === 'tarball') failure.progress = describeProgress(received);
    failure.environment = describeEnvironment();
    throw failure;
  } finally {
    // Close idle proxy connections before the JS CLI runs in this process.
    await (dispatcher as { destroy?: () => Promise<void> } | undefined)
      ?.destroy?.()
      .catch(() => undefined);
    await rm(archive, { force: true }).catch(() => undefined);
    await rm(extracted, { recursive: true, force: true }).catch(
      () => undefined
    );
  }
}

/**
 * A killed launch (Ctrl+C, an agent stopping a command) skips cleanup and
 * leaves its temporary files. Remove those, never ones a download that is
 * still running could own.
 */
async function removeStaleTempFiles(directory: string): Promise<void> {
  const entries = await readdir(directory).catch(() => []);
  for (const entry of entries) {
    if (!entry.startsWith('.download-') && !entry.startsWith('.extract-')) {
      continue;
    }
    const path = join(directory, entry);
    const stats = await stat(path).catch(() => null);
    if (stats && Date.now() - stats.mtimeMs > STALE_TEMP_MS) {
      await rm(path, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

async function getProxyDispatcher(): Promise<FetchDispatcher | undefined> {
  const configured = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY'].some(
    name => process.env[name] || process.env[name.toLowerCase()]
  );
  if (!configured) return undefined;
  const { EnvProxyDispatcher, ProxyAgent } = await import('./util/fetch-proxy');
  return new EnvProxyDispatcher({
    // When a proxy refuses the tunnel, undici 5 still starts the TLS connection
    // and leaves its 10-second connect timer running, which keeps Node.js alive
    // after the JS CLI finishes. The download's own timeouts bound connecting.
    createProxyAgent: uri =>
      new ProxyAgent({ uri, requestTls: { timeout: 0 } }),
  });
}

async function resolveTarball({
  registry,
  name,
  version,
  dispatcher,
  deadline,
}: {
  registry: string;
  name: string;
  version: string;
  dispatcher?: FetchDispatcher;
  deadline: AbortSignal;
}): Promise<{ tarball: string; integrity: string }> {
  const url = `${registry}/${name.replace('/', '%2f')}/${encodeURIComponent(version)}`;
  const res = await fetch(url, {
    dispatcher,
    signal: anySignal([deadline, AbortSignal.timeout(METADATA_TIMEOUT_MS)]),
    headers: { accept: 'application/json' },
  });
  if (!res.ok) {
    void res.body?.cancel().catch(() => undefined);
    throw httpError(res.status);
  }
  const manifest = (await res.json()) as {
    dist?: { tarball?: unknown; integrity?: unknown };
  };
  const tarball = manifest.dist?.tarball;
  const integrity = manifest.dist?.integrity;
  if (typeof tarball !== 'string' || typeof integrity !== 'string') {
    throw new NativeDownloadError(
      'the registry returned no tarball',
      'bad_metadata'
    );
  }
  // The integrity hash protects the contents; still refuse to downgrade an
  // HTTPS registry to a plain-HTTP tarball.
  const protocol = new URL(tarball).protocol;
  if (protocol !== 'https:' && protocol !== new URL(registry).protocol) {
    throw new NativeDownloadError(
      'the registry returned an insecure tarball',
      'bad_metadata'
    );
  }
  return { tarball, integrity: sha512Of(integrity) };
}

/** The base64 sha512 digest from an SRI string such as `sha512-abc==`. */
function sha512Of(integrity: string): string {
  const digest = integrity
    .split(/\s+/)
    .find(entry => entry.startsWith('sha512-'))
    ?.slice('sha512-'.length);
  if (!digest) {
    throw new NativeDownloadError(
      'the registry returned no sha512 hash',
      'bad_metadata'
    );
  }
  return digest;
}

function httpError(status: number): NativeDownloadError {
  return new NativeDownloadError(
    `HTTP ${status}`,
    status === 403 ? 'http_403' : status === 404 ? 'http_404' : 'http_other'
  );
}

async function downloadVerified({
  url,
  integrity,
  destination,
  dispatcher,
  deadline,
  received,
  onProgress,
}: {
  url: string;
  integrity: string;
  destination: string;
  dispatcher?: FetchDispatcher;
  deadline: AbortSignal;
  /** Updated as the tarball arrives, for failure telemetry. */
  received: TarballProgress;
  onProgress: (bytes: number) => void;
}): Promise<void> {
  const stalled = new AbortController();
  let stallTimer = setTimeout(() => stalled.abort(), STALL_TIMEOUT_MS);
  const signal = anySignal([deadline, stalled.signal]);
  try {
    const res = await fetch(url, { dispatcher, signal });
    if (!res.ok || !res.body) {
      void res.body?.cancel().catch(() => undefined);
      throw httpError(res.status);
    }
    const length = Number(res.headers.get('content-length'));
    if (Number.isFinite(length) && length > 0) received.total = length;
    const hash = createHash('sha512');
    let reportedAt = Date.now();
    const meter = new Transform({
      transform(chunk: Uint8Array, _encoding, callback) {
        clearTimeout(stallTimer);
        stallTimer = setTimeout(() => stalled.abort(), STALL_TIMEOUT_MS);
        hash.update(chunk);
        received.bytes += chunk.length;
        if (Date.now() - reportedAt >= PROGRESS_INTERVAL_MS) {
          reportedAt = Date.now();
          onProgress(received.bytes);
        }
        callback(null, chunk);
      },
    });
    await pipeline(
      toNodeReadable(res.body),
      meter,
      createWriteStream(destination, { flags: 'wx', mode: 0o600 }),
      { signal }
    );
    if (hash.digest('base64') !== integrity) {
      throw new NativeDownloadError('checksum mismatch', 'checksum_mismatch');
    }
  } finally {
    clearTimeout(stallTimer);
  }
}

interface TarballProgress {
  bytes: number;
  /** The tarball's `content-length`, when the response had one. */
  total?: number;
}

function describeProgress({ bytes, total }: TarballProgress): DownloadProgress {
  if (bytes === 0) return 'none';
  if (!total) return 'unknown';
  if (bytes >= total) return 'complete';
  return bytes * 2 < total ? 'under_half' : 'over_half';
}

/** Refuse a binary that can't run here, such as one built for another libc. */
function checkStarts(binary: string, version: string): void {
  const result = spawnSync(binary, ['--version'], {
    stdio: ['ignore', 'pipe', 'ignore'],
    encoding: 'utf8',
    timeout: START_TIMEOUT_MS,
    windowsHide: true,
  });
  if (result.error || result.status !== 0) {
    // Couldn't launch it at all (including not answering within the start
    // limit, which a security scan of a new binary can cause), killed by a
    // signal (what a macOS code-signing or sandbox kill looks like), or exited
    // with an error (such as a missing shared library).
    const spawnCode = (result.error as NodeJS.ErrnoException | undefined)?.code;
    const failure = new NativeDownloadError(
      spawnCode === 'ETIMEDOUT'
        ? `the binary didn't start within ${START_TIMEOUT_MS / 1000} seconds`
        : "the binary didn't start",
      result.error
        ? 'binary_did_not_start'
        : result.signal
          ? 'binary_killed'
          : 'binary_exited'
    );
    const code = result.error ? spawnCode : (result.signal ?? undefined);
    if (code && /^[A-Z0-9_]+$/.test(code)) failure.code = code;
    throw failure;
  }
  // The binary prints its bare version on stdout. Anything else is another
  // release, which must never run under this one.
  if (result.stdout.trim() !== version) {
    throw new NativeDownloadError(
      'the binary is a different version',
      'version_mismatch'
    );
  }
}

function anySignal(signals: AbortSignal[]): AbortSignal {
  const controller = new AbortController();
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      break;
    }
    signal.addEventListener('abort', () => controller.abort(signal.reason), {
      once: true,
    });
  }
  return controller.signal;
}

const DNS_CODES = ['ENOTFOUND', 'EAI_AGAIN'];
// What a firewall that silently drops the connection looks like. `timed_out`
// is the launcher's own limits, mostly a slow or stalled download.
const CONNECT_TIMEOUT_CODES = ['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT'];
const NETWORK_CODES = [
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENETDOWN',
  'EPIPE',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
];
const FILESYSTEM_CODES = [
  'EACCES',
  'EPERM',
  'ENOSPC',
  'EROFS',
  'EEXIST',
  'ENOENT',
  'EISDIR',
  'ENOTDIR',
  'EDQUOT',
];

/**
 * Turn any error into a NativeDownloadError with a short cause for people and
 * an allowlisted kind for telemetry. undici wraps the network cause a few
 * levels deep (`fetch failed` → `Request was cancelled.` → the real error).
 */
export function toDownloadError(
  error: unknown,
  deadline?: AbortSignal
): NativeDownloadError {
  if (error instanceof NativeDownloadError) return error;
  const chain: { name?: unknown; code?: unknown; message?: unknown }[] = [];
  for (
    let current = error as { cause?: unknown } | undefined, depth = 0;
    current && typeof current === 'object' && depth < 6;
    current = current.cause as { cause?: unknown } | undefined, depth++
  ) {
    chain.push(current as (typeof chain)[number]);
  }

  const proxy = chain
    .map(err =>
      typeof err.message === 'string'
        ? /Proxy response \((\d+)\)/.exec(err.message)
        : null
    )
    .find(Boolean);
  if (proxy) {
    // 407 is a proxy asking for credentials (a corporate proxy); 403 and the
    // rest are a refusal, such as a sandbox's domain allowlist.
    return new NativeDownloadError(
      `proxy returned HTTP ${proxy[1]}`,
      proxy[1] === '407' ? 'proxy_auth_required' : 'proxy_refused'
    );
  }
  if (
    deadline?.aborted ||
    chain.some(err => err.name === 'AbortError' || err.name === 'TimeoutError')
  ) {
    return new NativeDownloadError('timed out', 'timed_out');
  }

  const code = chain
    .map(err => err.code)
    .find(
      (value): value is string =>
        typeof value === 'string' && /^[A-Z0-9_]+$/.test(value)
    );
  if (!code) return new NativeDownloadError('unexpected error', 'other');
  const failure = new NativeDownloadError(code, kindOfCode(code));
  failure.code = code;
  return failure;
}

function kindOfCode(code: string): DownloadErrorKind {
  if (DNS_CODES.includes(code)) return 'dns';
  if (code === 'ECONNREFUSED') return 'connection_refused';
  if (code === 'ECONNRESET') return 'connection_reset';
  if (CONNECT_TIMEOUT_CODES.includes(code)) return 'connect_timeout';
  if (NETWORK_CODES.includes(code)) return 'network';
  if (FILESYSTEM_CODES.includes(code)) return 'filesystem';
  if (
    code.startsWith('CERT_') ||
    code.startsWith('UNABLE_TO_') ||
    code.startsWith('ERR_TLS_') ||
    code.startsWith('ERR_SSL_') ||
    code.includes('SELF_SIGNED')
  ) {
    return 'tls';
  }
  return 'other';
}

export interface DownloadEnvironment {
  /** An HTTP(S)_PROXY or ALL_PROXY variable is set. */
  proxy: boolean;
  /**
   * npm is set to fetch vercel packages from somewhere other than
   * registry.npmjs.org (a private mirror). npm can then install the CLI on a
   * machine where the launcher's direct request to npmjs is blocked.
   */
  npmRegistry: 'default' | 'custom';
  /** npm config sets `proxy` or `https-proxy`, which the launcher ignores. */
  npmProxy: boolean;
  /**
   * npm config sets `cafile`, `ca`, or `strict-ssl=false`, as for a proxy that
   * inspects HTTPS. The launcher only trusts `NODE_EXTRA_CA_CERTS`.
   */
  npmTls: boolean;
}

// Real .npmrc files are a few hundred bytes; only the start of a larger file
// is read.
const NPMRC_MAX_BYTES = 64 * 1024;

/** Up to `maxBytes` of a file as UTF-8, or undefined when it can't be read. */
function readStart(file: string, maxBytes: number): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const buffer = new Uint8Array(maxBytes);
    const bytes = readSync(fd, buffer, 0, maxBytes, 0);
    return new TextDecoder().decode(buffer.subarray(0, bytes));
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * `key = value` pairs from `.npmrc` text, keys lowercased. Splits each line at
 * its first `=` without a regex: a project's .npmrc is repository-controlled,
 * so parsing has to stay linear in its size.
 */
export function parseNpmrc(text: string): [string, string][] {
  const settings: [string, string][] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed[0] === '#' || trimmed[0] === ';') continue;
    const equals = trimmed.indexOf('=');
    if (equals <= 0) continue;
    settings.push([
      trimmed.slice(0, equals).trim().toLowerCase(),
      trimmed.slice(equals + 1).trim(),
    ]);
  }
  return settings;
}

// npmjs, or Yarn classic's alias for it, which Yarn exports to scripts as
// npm_config_registry.
const DEFAULT_REGISTRY_URL =
  /^https?:\/\/registry\.(?:npmjs\.org|yarnpkg\.com)\/?$/i;

/**
 * Only yes/no answers leave this function: never a registry URL, proxy
 * address, or path. Reads env and `.npmrc` files; never runs npm. Yarn Berry
 * and Bun configuration isn't read.
 */
function describeEnvironment(): DownloadEnvironment {
  const proxy = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY'].some(
    name => process.env[name] || process.env[name.toLowerCase()]
  );
  // npm config as `key = value` pairs: npm_config_* env first, then the
  // user's .npmrc, then project .npmrc files from the working directory up.
  // The global npmrc isn't read.
  const settings: [string, string][] = [];
  for (const [key, value] of Object.entries(process.env)) {
    const match = /^npm_config_(.+)$/i.exec(key);
    if (match && value) {
      settings.push([match[1].toLowerCase().replace(/_/g, '-'), value]);
    }
  }
  const files = [
    process.env.npm_config_userconfig ||
      process.env.NPM_CONFIG_USERCONFIG ||
      join(homedir(), '.npmrc'),
  ];
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    files.push(join(dir, '.npmrc'));
    if (dirname(dir) === dir) break;
  }
  for (const file of files) {
    const text = readStart(file, NPMRC_MAX_BYTES);
    if (text !== undefined) settings.push(...parseNpmrc(text));
  }

  const unquote = (value: string) => value.replace(/^["']|["']$/g, '');
  const isSet = (value: string) =>
    !['', 'null', 'false', 'undefined'].includes(unquote(value).toLowerCase());
  const values = (...keys: string[]) =>
    settings.filter(([key]) => keys.includes(key)).map(([, value]) => value);

  const npmRegistry = values('registry', '@vercel:registry').some(
    value => !DEFAULT_REGISTRY_URL.test(unquote(value))
  );
  const npmProxy = values('proxy', 'https-proxy').some(isSet);
  const npmTls =
    values('cafile', 'ca', 'ca[]').some(isSet) ||
    values('strict-ssl').some(value => unquote(value) === 'false');
  return {
    proxy,
    npmRegistry: npmRegistry ? 'custom' : 'default',
    npmProxy,
    npmTls,
  };
}

function formatMegabytes(bytes: number): string {
  return `${Math.round(bytes / 1_000_000)} MB`;
}
