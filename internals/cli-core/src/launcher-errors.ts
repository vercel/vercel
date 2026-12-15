// Errors the vercel launcher (src/launcher.js) reports when nothing can run the
// command: the native binary can't be installed, downloaded or started, or
// this platform has neither a native binary nor @vercel/cli-support. Loaded
// only on that path, and bundled into the vercel package.
import { AGENT_REASON } from './util/agent-output-constants';

export interface LauncherFailure {
  /** The launch reason, such as `download_failed` or `target_missing`. */
  reason: string;
  /** The mapped target: a native platform or `cli-support`. */
  target: string;
  /** This machine's platform target, such as `freebsd-x64`. */
  platform: string;
  /** This package's version. */
  version?: string;
  /** For `download_failed`: the short cause and its kind. */
  detail?: string;
  kind?: string;
  /** For `timed_out`: which limit fired, and how much of the tarball arrived. */
  timeout?: string;
  progress?: string;
  /** For `cache_unwritable`: the cache directory. */
  cacheDir?: string;
  /** For `cache_unresolved`: `import` (launcher-paths.js didn't load) or `path`. */
  cacheError?: string;
  /** For spawn failures: the binary that didn't start. */
  bin?: string;
  /**
   * For a downloaded binary that can't run here: the marker that holds off
   * downloading it again for a day, when that ends (ISO 8601), and whether
   * this run was held off (reported the marker's failure without
   * downloading).
   */
  marker?: string;
  nextDownloadAt?: string;
  heldOff?: boolean;
  json: boolean;
}

// The last vercel release whose launcher runs the JS CLI when the native
// binary can't run. Every failure this launcher reports used to fall back to
// it, so it's the way out when no other fix works. Set it to the vercel
// version on main before releasing this launcher.
export const LAST_JS_FALLBACK_VERSION = '65.16.0';

interface Recovery {
  instruction: string;
  /** Shown as a next step ("Then ...") rather than an alternative ("Or ..."). */
  followUp?: boolean;
  /** A runnable command as separate arguments, also JSON `next[].argv`. */
  argv?: string[];
  /**
   * A shell example with placeholders for people to fill in, such as
   * `export XDG_CACHE_HOME=<DIRECTORY>`. Shown only in human output: an
   * agent can't run it as is.
   */
  example?: string;
  /**
   * JSON `next[].when`, where it needs more than the instruction: JSON has
   * no "Or"/"Then" to say how the steps relate.
   */
  when?: string;
}

// Display form of a command for the shell that will run it. Arguments with
// spaces or shell characters, such as a binary path or a message with an
// apostrophe, are quoted so a pasted command runs them as one argument.
// `<PLACEHOLDER>` arguments stay as they are for people to fill in.
function shellJoin(argv: string[], platform: string): string {
  const windows = platform.startsWith('win32');
  // cmd expands `%VAR%`, so `%` is only plain text elsewhere.
  const plain = windows ? /^[\w@+=:,./-]+$/ : /^[\w@%+=:,./-]+$/;
  return argv
    .map(arg => {
      if (plain.test(arg) || /^[\w=]*<[A-Z_]+>$/.test(arg)) {
        return arg;
      }
      if (!windows) return `'${arg.replace(/'/g, `'\\''`)}'`;
      // Double quotes keep an argument whole in both PowerShell and cmd,
      // unless it has characters either of them expands inside them. Those
      // get PowerShell's single quotes, Windows' default shell.
      return /["$`%]/.test(arg) ? `'${arg.replace(/'/g, "''")}'` : `"${arg}"`;
    })
    .join(' ');
}

interface Report {
  reason: string;
  message: string;
  rows: [string, string][];
  recovery: Recovery[];
  data: Record<string, string>;
  /**
   * False where the JS CLI was never a fallback: a platform without a native
   * binary whose install left out @vercel/cli-support.
   */
  fallback?: boolean;
}

// Operating systems with native binaries, where @vercel/cli-support isn't
// installed.
const NATIVE_OSES = ['darwin', 'linux', 'win32'];

// Download kinds that mean the launcher couldn't connect to the registry.
const UNREACHABLE_KINDS = [
  'proxy_refused',
  'dns',
  'connection_refused',
  'connection_reset',
  'connect_timeout',
  'network',
  'http_403',
];

/** Print the error, as a human error or a JSON error document; return the exit code. */
export function reportLauncherFailure(failure: LauncherFailure): number {
  const report = describe(failure);
  if (failure.marker) {
    const when = failure.nextDownloadAt ?? 'in 24 hours';
    report.rows.push([
      'Next download',
      `${failure.heldOff ? 'held off until' : 'not before'} ${when}, or now after deleting ${failure.marker}`,
    ]);
    // Agents read --json: say the download is held off, until when, and
    // which file to delete to try now.
    report.data.marker = failure.marker;
    if (failure.nextDownloadAt) {
      report.data.nextDownloadAt = failure.nextDownloadAt;
    }
    if (failure.heldOff) report.data.heldOff = 'true';
  }
  if (report.fallback !== false) {
    report.recovery.push(...fallbackRecovery(failure, report));
  }
  if (failure.json) {
    process.stderr.write(
      `${JSON.stringify({
        status: 'error',
        reason: report.reason,
        message: report.message,
        ...(report.recovery.some(r => r.argv) && {
          next: report.recovery
            .filter(r => r.argv)
            .map(r => ({
              command: shellJoin(r.argv!, failure.platform),
              argv: r.argv,
              when: r.when ?? r.instruction,
            })),
        }),
        data: report.data,
      })}\n`
    );
    return 1;
  }
  const red =
    process.stderr.isTTY && !process.env.NO_COLOR
      ? (text: string) => `\u001b[31m${text}\u001b[39m`
      : (text: string) => text;
  const lines = [`${red('✗')} ${report.message}`];
  for (const [label, value] of report.rows) {
    lines.push(`  ${label.padEnd(16)}${value}`);
  }
  for (const [index, recovery] of report.recovery.entries()) {
    lines.push('');
    const instruction =
      index === 0
        ? recovery.instruction
        : `${recovery.followUp ? 'Then' : 'Or'} ${lowerFirst(recovery.instruction)}`;
    if (recovery.argv || recovery.example) {
      lines.push(
        `  ${instruction}:`,
        `    ${recovery.argv ? shellJoin(recovery.argv, failure.platform) : recovery.example}`
      );
    } else {
      lines.push(`  ${instruction}.`);
    }
  }
  process.stderr.write(`\n${lines.join('\n')}\n`);
  return 1;
}

function describe(failure: LauncherFailure): Report {
  const version = failure.version ?? 'latest';
  const pkg = `@vercel/vc-native-${failure.target}`;
  const reinstall: Recovery = {
    instruction:
      'Reinstall vercel with the package manager that installed it, without omitting optional dependencies',
    argv: ['npm', 'i', '-g', `vercel@${version}`],
  };

  // A binary that didn't start, whatever its error code: ENOENT, EACCES and
  // ENOEXEC, or EPERM, EFTYPE and UNKNOWN when Windows blocks it.
  if (failure.bin) {
    return {
      reason: AGENT_REASON.SPAWN_FAILED,
      message: `Couldn't start the Vercel CLI binary (${failure.reason}).`,
      rows: [['Binary', failure.bin]],
      recovery:
        failure.reason === 'EACCES'
          ? [
              {
                instruction: 'Make it executable',
                argv: ['chmod', '+x', failure.bin],
              },
              reinstall,
            ]
          : [reinstall],
      data: { code: failure.reason, binary: failure.bin },
    };
  }

  switch (failure.reason) {
    case 'download_failed': {
      // The cause (an error code or HTTP status) goes in its own row and in
      // data.detail, never in the headline.
      const detail = failure.detail ?? 'unexpected error';
      const rows: [string, string][] = [
        ['Cause', detail],
        ['Package', `${pkg}@${version}`],
      ];
      const data = { package: pkg, version, detail };
      const network = (message: string, first: Recovery): Report => ({
        reason: AGENT_REASON.NETWORK_ERROR,
        message,
        rows,
        recovery: [first, reinstall],
        data,
      });
      const unreachable =
        "Couldn't reach registry.npmjs.org to download the Vercel CLI binary.";
      // A timeout before any data arrived (no answer to the small metadata
      // request, or a tarball response that never sent a byte) looks like a
      // network or sandbox that drops the traffic, not a slow link.
      const silent =
        failure.kind === 'timed_out' &&
        (failure.timeout === 'metadata' ||
          (failure.timeout === 'stall' && failure.progress === 'none'));
      if (UNREACHABLE_KINDS.includes(failure.kind ?? '') || silent) {
        return network(unreachable, {
          instruction:
            'Allow access to registry.npmjs.org, directly or through HTTPS_PROXY, then run the command again',
        });
      }
      if (failure.kind === 'proxy_auth_required') {
        return network(unreachable, {
          instruction:
            "Add the proxy's credentials to HTTPS_PROXY, then run the command again",
        });
      }
      if (failure.kind === 'timed_out') {
        // Data arrived, then stopped or crawled.
        return network(
          'Downloading the Vercel CLI binary from registry.npmjs.org timed out.',
          {
            instruction:
              'Allow access to registry.npmjs.org on a faster or more stable connection, then run the command again',
          }
        );
      }
      if (failure.kind === 'tls') {
        // The launcher trusts Node.js's certificates plus NODE_EXTRA_CA_CERTS,
        // not npm's cafile, so a proxy that inspects HTTPS needs this.
        return network(
          "Couldn't verify the certificate of registry.npmjs.org.",
          {
            instruction:
              'If a proxy inspects HTTPS traffic, set NODE_EXTRA_CA_CERTS to its CA certificate file, then run the command again',
            example: 'export NODE_EXTRA_CA_CERTS=<CA_FILE>',
          }
        );
      }
      return {
        reason: AGENT_REASON.NATIVE_BINARY_UNAVAILABLE,
        message: `Couldn't install the Vercel CLI binary for ${failure.target}.`,
        rows,
        recovery: [reinstall],
        data,
      };
    }
    case 'cache_unwritable':
      return {
        reason: AGENT_REASON.NATIVE_BINARY_UNAVAILABLE,
        message: `Couldn't download the Vercel CLI binary for ${failure.target}. The cache directory isn't writable.`,
        rows: failure.cacheDir ? [['Cache', failure.cacheDir]] : [],
        recovery: [
          {
            instruction:
              'Make that directory writable, or set XDG_CACHE_HOME to a writable directory',
            example: 'export XDG_CACHE_HOME=<DIRECTORY>',
          },
        ],
        data: {
          package: pkg,
          version,
          ...(failure.cacheDir && { cacheDir: failure.cacheDir }),
        },
      };
    case 'cache_unresolved':
      // An incomplete package: only reinstalling restores launcher-paths.js.
      if (failure.cacheError === 'import') {
        return {
          reason: AGENT_REASON.NATIVE_BINARY_UNAVAILABLE,
          message: `Couldn't download the Vercel CLI binary for ${failure.target}. The vercel package is incomplete.`,
          rows: [],
          recovery: [reinstall],
          data: { package: pkg, version, cacheError: 'import' },
        };
      }
      // The cache directory couldn't be resolved, as on Windows without
      // LOCALAPPDATA or a home directory.
      return {
        reason: AGENT_REASON.NATIVE_BINARY_UNAVAILABLE,
        message: `Couldn't download the Vercel CLI binary for ${failure.target}. The CLI couldn't find its cache directory.`,
        rows: [],
        recovery: [
          {
            instruction: 'Set XDG_CACHE_HOME to a writable directory',
            example: 'export XDG_CACHE_HOME=<DIRECTORY>',
          },
          reinstall,
        ],
        data: { package: pkg, version },
      };
    case 'not_in_node_modules':
      // This repository's packages/cli, which runs the workspace's JS CLI,
      // before packages/cli-support is built. Building it is the fix.
      return {
        reason: AGENT_REASON.NATIVE_BINARY_UNAVAILABLE,
        message:
          "Couldn't start Vercel CLI. This repository's @vercel/cli-support isn't built.",
        rows: [],
        recovery: [
          {
            instruction: 'Build it from the repository root',
            argv: ['pnpm', 'turbo', 'run', 'build:package', '--filter=vercel'],
          },
        ],
        data: { version },
        fallback: false,
      };
    default:
      // target_missing, and any reason this launcher doesn't name.
      if (failure.target !== 'cli-support') {
        return {
          reason: AGENT_REASON.NATIVE_BINARY_UNAVAILABLE,
          message: `Couldn't start Vercel CLI. ${pkg} isn't installed.`,
          rows: [],
          recovery: [reinstall],
          data: { package: pkg, version },
        };
      }
      // @vercel/cli-support's `os` field leaves out the operating systems
      // with native binaries, so on one of them this CPU has no build at all.
      if (NATIVE_OSES.includes(failure.platform.split('-')[0])) {
        return {
          reason: AGENT_REASON.PLATFORM_UNSUPPORTED,
          message: `Can't run Vercel CLI on ${failure.platform}. There's no native binary for it.`,
          rows: [['Supported', 'macOS, Linux and Windows on x64 and arm64']],
          recovery: [
            {
              instruction:
                'Run Vercel CLI on a supported platform, for example in a Linux container',
            },
          ],
          data: { platform: failure.platform },
        };
      }
      // Elsewhere it's an optional dependency of vercel that this install
      // left out.
      return {
        reason: AGENT_REASON.NATIVE_BINARY_UNAVAILABLE,
        message:
          "Couldn't start Vercel CLI. @vercel/cli-support isn't installed.",
        rows: [],
        recovery: [reinstall],
        data: { package: '@vercel/cli-support', version },
        fallback: false,
      };
  }
}

// Where the JS CLI used to stand in for the native binary: install the last
// release that still does, then tell us about the machine, which that release
// can send. `vercel feedback` reports its own version and OS, not this
// launcher's version, the CPU or libc, or why the binary didn't run. In JSON,
// `when` says these are a last resort, in order: an agent that hits a
// transient network error should retry, not pin an old release, and the
// feedback command only exists after the downgrade.
function fallbackRecovery(
  failure: LauncherFailure,
  report: Report
): Recovery[] {
  const install = `install vercel ${LAST_JS_FALLBACK_VERSION}, the last release that runs the JavaScript CLI when the native binary can't`;
  return [
    {
      instruction: `I${install.slice(1)}`,
      when: `Only if the steps above don't fix it, ${install}`,
      argv: ['npm', 'i', '-g', `vercel@${LAST_JS_FALLBACK_VERSION}`],
    },
    {
      instruction: "Tell us what machine you're using, so we can fix this",
      when: `After installing vercel ${LAST_JS_FALLBACK_VERSION}, tell us what machine you're using, so we can fix this`,
      followUp: true,
      argv: [
        'vercel',
        'feedback',
        report.message,
        '--field',
        'type=bug',
        '--field',
        `platform=${failure.platform}`,
        '--field',
        `version=${failure.version ?? 'unknown'}`,
        '--field',
        `reason=${failure.reason}`,
      ],
    },
  ];
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}
