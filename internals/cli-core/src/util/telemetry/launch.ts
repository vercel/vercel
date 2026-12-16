import type { Launch } from '.';

const launchTargets = [
  'cli-support',
  'darwin-arm64',
  'darwin-x64',
  'linux-arm64',
  'linux-arm64-musl',
  'linux-x64',
  'linux-x64-musl',
  'win32-arm64',
  'win32-x64',
];
const launchFallbackReasons = [
  'target_missing',
  'ENOENT',
  'EACCES',
  'ENOEXEC',
  // Other errors starting the binary, such as Windows blocking it with
  // AppLocker, WDAC, Smart App Control or antivirus.
  'EPERM',
  'EFTYPE',
  'UNKNOWN',
  'inherited_native_env',
  'download_failed',
  'cache_unwritable',
  // No cache directory could be resolved, such as on Windows without
  // LOCALAPPDATA or a home directory.
  'cache_unresolved',
  'not_in_node_modules',
];
const launchSources = ['download', 'cache'];
// Why the installed native package wasn't used (resolveTarget in src/launcher.js).
const nativePackageStates = ['not_found', 'other_version', 'no_binary'];
// For cache_unresolved: loading the launcher's launcher-paths.js failed, or resolving the
// directory threw (nativeCacheDir in src/launcher.js).
const cacheErrors = ['import', 'path'];
// Where vercel is installed (installKind in src/launcher.js).
const installKinds = ['npx', 'pnpm_dlx', 'bunx', 'project', 'global'];

/** A Node.js major version such as `22`; anything else is `other`. */
function nodeMajor(value: unknown): string {
  return typeof value === 'string' && /^\d{1,3}$/.test(value) ? value : 'other';
}
// DownloadErrorKind in src/native-download.ts.
const downloadErrors = [
  'timed_out',
  'proxy_refused',
  'proxy_auth_required',
  'dns',
  'connection_refused',
  'connection_reset',
  'connect_timeout',
  'network',
  'tls',
  'http_403',
  'http_404',
  'http_other',
  'checksum_mismatch',
  'bad_metadata',
  'no_binary',
  'binary_did_not_start',
  'binary_killed',
  'binary_exited',
  'version_mismatch',
  'filesystem',
  'other',
];
// DownloadPhase in src/native-download.ts.
const downloadPhases = [
  'setup',
  'metadata',
  'tarball',
  'extract',
  'check',
  'install',
];
// System and library codes toDownloadError can report (src/native-download.ts).
const downloadCodes = [
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENETDOWN',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'EACCES',
  'EPERM',
  'ENOSPC',
  'EROFS',
  'EEXIST',
  'ENOENT',
  'EISDIR',
  'ENOTDIR',
  'EDQUOT',
  'EMFILE',
  'Z_DATA_ERROR',
  'Z_BUF_ERROR',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'CERT_HAS_EXPIRED',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  // Why the downloaded binary didn't start: a spawn error, or the signal that
  // killed it (SIGKILL is what a macOS code-signing kill looks like).
  'ENOEXEC',
  'E2BIG',
  'SIGKILL',
  'SIGTERM',
  'SIGABRT',
  'SIGSEGV',
  'SIGBUS',
  'SIGILL',
  'SIGTRAP',
];
// DownloadTimeout and DownloadProgress in src/native-download.ts.
const downloadTimeouts = ['metadata', 'stall', 'total'];
const downloadAttempts = ['1', '2'];
const downloadFailures = ['1', '2', '3_or_more'];
const downloadProgress = [
  'none',
  'under_half',
  'over_half',
  'complete',
  'unknown',
];

/**
 * Every value a launch key can carry, for tests: trace tag values must match
 * the telemetry bridge's `^[a-zA-Z0-9_.:-]{1,80}$`, or it rejects the trace.
 */
export const launchValues: readonly string[] = [
  'native',
  'cli-support',
  'other',
  'true',
  'false',
  'default',
  'custom',
  ...launchTargets,
  ...launchFallbackReasons,
  ...launchSources,
  ...nativePackageStates,
  ...installKinds,
  ...cacheErrors,
  ...downloadErrors,
  ...downloadPhases,
  ...downloadCodes,
  ...downloadTimeouts,
  ...downloadAttempts,
  ...downloadFailures,
  ...downloadProgress,
];

function oneOf(value: unknown, allowed: string[]): string {
  return typeof value === 'string' && allowed.includes(value) ? value : 'other';
}

/**
 * What `pkg.js` (native binary), the vercel launcher or the JS CLI's entry point
 * (src/vc.js) recorded before loading the CLI, reduced to allowlisted values. Not `VERCEL_VC_NATIVE`: child processes
 * inherit it.
 */
export function readLaunch(): Launch | undefined {
  const launch = (globalThis as Record<symbol, unknown>)[
    Symbol.for('vercel.cli.launch')
  ] as Partial<Record<string, unknown>> | undefined;
  if (launch?.runtime === 'native') {
    return launch.source === undefined
      ? { runtime: 'native' }
      : {
          runtime: 'native',
          source: oneOf(launch.source, launchSources),
          ...(launch.downloadAttempts !== undefined && {
            downloadAttempts: oneOf(launch.downloadAttempts, downloadAttempts),
          }),
        };
  }
  if (launch?.runtime === 'cli-support') {
    if (launch.reason === undefined) return { runtime: 'cli-support' };
    return {
      runtime: 'cli-support',
      ...(launch.target !== undefined && {
        target: oneOf(launch.target, launchTargets),
      }),
      reason: oneOf(launch.reason, launchFallbackReasons),
      ...(launch.nativePackage !== undefined && {
        nativePackage: oneOf(launch.nativePackage, nativePackageStates),
      }),
      ...(launch.cacheError !== undefined && {
        cacheError: oneOf(launch.cacheError, cacheErrors),
      }),
      ...(launch.install !== undefined && {
        install: oneOf(launch.install, installKinds),
      }),
      ...(launch.nodeMajor !== undefined && {
        nodeMajor: nodeMajor(launch.nodeMajor),
      }),
      ...(launch.downloadError !== undefined && {
        downloadError: oneOf(launch.downloadError, downloadErrors),
      }),
      ...(launch.downloadPhase !== undefined && {
        downloadPhase: oneOf(launch.downloadPhase, downloadPhases),
      }),
      ...(launch.downloadCode !== undefined && {
        downloadCode: oneOf(launch.downloadCode, downloadCodes),
      }),
      ...(launch.downloadAttempts !== undefined && {
        downloadAttempts: oneOf(launch.downloadAttempts, downloadAttempts),
      }),
      ...(launch.downloadFailures !== undefined && {
        downloadFailures: oneOf(launch.downloadFailures, downloadFailures),
      }),
      ...(launch.downloadTimeout !== undefined && {
        downloadTimeout: oneOf(launch.downloadTimeout, downloadTimeouts),
      }),
      ...(launch.downloadProgress !== undefined && {
        downloadProgress: oneOf(launch.downloadProgress, downloadProgress),
      }),
      ...(launch.downloadProxy !== undefined && {
        downloadProxy: oneOf(launch.downloadProxy, ['true', 'false']),
      }),
      ...(launch.npmRegistry !== undefined && {
        npmRegistry: oneOf(launch.npmRegistry, ['default', 'custom']),
      }),
      ...(launch.npmProxy !== undefined && {
        npmProxy: oneOf(launch.npmProxy, ['true', 'false']),
      }),
      ...(launch.npmTls !== undefined && {
        npmTls: oneOf(launch.npmTls, ['true', 'false']),
      }),
    };
  }
  return undefined;
}

/**
 * The launch as trace tags: which runtime ran and, for the JS CLI, why, with
 * the same keys and values as telemetry. The download details (phase, code,
 * limits, attempts, network facts) go only to telemetry, where they're
 * analyzed per device; traces keep the dimensions worth filtering on.
 */
export function launchTags(launch: Launch | undefined): Record<string, string> {
  if (!launch) return {};
  if (launch.runtime === 'native') {
    return {
      launcher: 'native',
      ...(launch.source && { launcher_source: launch.source }),
    };
  }
  if (!launch.reason) return { launcher: 'cli-support' };
  return {
    launcher: 'cli-support',
    ...(launch.target && { launcher_target: launch.target }),
    launcher_fallback: launch.reason,
    ...(launch.downloadError && {
      launcher_download_error: launch.downloadError,
    }),
  };
}
