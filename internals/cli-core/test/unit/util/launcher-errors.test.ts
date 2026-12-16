import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LAST_JS_FALLBACK_VERSION,
  type LauncherFailure,
  reportLauncherFailure,
} from '../../../src/launcher-errors';

function report(failure: Partial<LauncherFailure>) {
  let output = '';
  const write = vi
    .spyOn(process.stderr, 'write')
    .mockImplementation((chunk: string | Uint8Array) => {
      output += String(chunk);
      return true;
    });
  try {
    const code = reportLauncherFailure({
      reason: 'target_missing',
      target: 'cli-support',
      platform: 'freebsd-x64',
      version: '65.7.0',
      json: false,
      ...failure,
    });
    return { code, output };
  } finally {
    write.mockRestore();
  }
}

describe('launcher errors', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // @vercel/cli-support is an optional dependency of vercel for operating
  // systems without native binaries, so there it's missing from the install.
  it.each([
    'freebsd-x64',
    'openbsd-x64',
    'aix-ppc64',
  ])("says @vercel/cli-support isn't installed on %s", platform => {
    const { code, output } = report({ platform, json: true });
    expect(code).toBe(1);
    expect(JSON.parse(output)).toMatchObject({
      reason: 'native_binary_unavailable',
      message:
        "Couldn't start Vercel CLI. @vercel/cli-support isn't installed.",
      data: { package: '@vercel/cli-support' },
    });
    const human = report({ platform }).output;
    expect(human).not.toContain('Supported');
    expect(human).toContain(
      'Reinstall vercel with the package manager that installed it, without omitting optional dependencies:'
    );
    // The JS CLI is what runs here, so no older release would help.
    expect(human).not.toContain(`vercel@${LAST_JS_FALLBACK_VERSION}`);
    expect(human).not.toContain('vercel feedback');
  });

  // Its `os` field leaves out macOS, Linux and Windows, so a CPU without a
  // native binary there has nothing to run.
  it.each([
    'linux-ia32',
    'linux-arm',
    'linux-s390x',
    'win32-ia32',
    'darwin-ppc64',
  ])('says %s is unsupported', platform => {
    const { code, output } = report({ platform, json: true });
    expect(code).toBe(1);
    const message = `Can't run Vercel CLI on ${platform}. There's no native binary for it.`;
    expect(JSON.parse(output)).toEqual({
      status: 'error',
      reason: 'platform_unsupported',
      message,
      next: [
        {
          command: `npm i -g vercel@${LAST_JS_FALLBACK_VERSION}`,
          argv: ['npm', 'i', '-g', `vercel@${LAST_JS_FALLBACK_VERSION}`],
          when: `Only if the steps above don't fix it, install vercel ${LAST_JS_FALLBACK_VERSION}, the last release that runs the JavaScript CLI when the native binary can't`,
        },
        {
          // Quoted for PowerShell and cmd on Windows, POSIX shells elsewhere.
          command: `vercel feedback ${
            platform.startsWith('win32')
              ? `"${message}"`
              : `'Can'\\''t run Vercel CLI on ${platform}. There'\\''s no native binary for it.'`
          } --field type=bug --field platform=${platform} --field version=65.7.0 --field reason=target_missing`,
          argv: [
            'vercel',
            'feedback',
            message,
            '--field',
            'type=bug',
            '--field',
            `platform=${platform}`,
            '--field',
            'version=65.7.0',
            '--field',
            'reason=target_missing',
          ],
          when: `After installing vercel ${LAST_JS_FALLBACK_VERSION}, tell us what machine you're using, so we can fix this`,
        },
      ],
      data: { platform },
    });
    const human = report({ platform }).output;
    expect(human).toContain(
      '  Supported       macOS, Linux and Windows on x64 and arm64'
    );
    expect(human).not.toContain('@vercel/cli-support');
    expect(human).not.toContain('npm i -g vercel@65.7.0');
  });

  // Commands are quoted for the shell that will run them: the feedback
  // message has an apostrophe, which POSIX quoting breaks in PowerShell and
  // cmd.
  it.each([
    [
      'linux-x64',
      "vercel feedback 'Couldn'\\''t reach registry.npmjs.org to download the Vercel CLI binary.'",
    ],
    [
      'win32-x64',
      'vercel feedback "Couldn\'t reach registry.npmjs.org to download the Vercel CLI binary."',
    ],
  ])('quotes commands for the shell on %s', (platform, feedback) => {
    const failure = {
      reason: 'download_failed',
      target: platform,
      platform,
      kind: 'dns',
    };
    const { next } = JSON.parse(report({ ...failure, json: true }).output);
    expect(next.at(-1).command).toBe(
      `${feedback} --field type=bug --field platform=${platform} --field version=65.7.0 --field reason=download_failed`
    );
    expect(report(failure).output).toContain(`    ${feedback} --field`);
  });

  // Characters PowerShell or cmd expand inside double quotes get
  // PowerShell's single quotes.
  it('single-quotes Windows arguments that double quotes would expand', () => {
    const { next } = JSON.parse(
      report({
        reason: 'EACCES',
        target: 'win32-x64',
        platform: 'win32-x64',
        bin: 'C:\\Users\\it$s 100%\\vercel.exe',
        json: true,
      }).output
    );
    expect(next[0].command).toBe("chmod +x 'C:\\Users\\it$s 100%\\vercel.exe'");
  });

  // A held-off download shows in JSON, so an agent knows not to retry yet.
  it('reports a held-off download, until when, and its marker', () => {
    const failure = {
      reason: 'download_failed',
      target: 'linux-x64',
      platform: 'linux-x64',
      kind: 'binary_exited',
      detail: "the binary didn't start",
      marker: '/cache/native/65.7.0/linux-x64/.binary-failed',
      nextDownloadAt: '2026-11-18T00:00:00.000Z',
      heldOff: true,
    };
    const { data } = JSON.parse(report({ ...failure, json: true }).output);
    expect(data).toMatchObject({
      marker: failure.marker,
      nextDownloadAt: failure.nextDownloadAt,
      heldOff: 'true',
    });
    expect(report(failure).output).toContain(
      `  Next download   held off until 2026-11-18T00:00:00.000Z, or now after deleting ${failure.marker}`
    );
    // The run that writes the marker wasn't held off.
    const fresh = JSON.parse(
      report({ ...failure, heldOff: false, json: true }).output
    );
    expect(fresh.data.heldOff).toBeUndefined();
    expect(fresh.data.marker).toBe(failure.marker);
  });

  // JSON has no "Or"/"Then": `when` says the downgrade is a last resort, and
  // feedback only works after it.
  it('says in JSON that the downgrade is a last resort and feedback follows it', () => {
    const { next } = JSON.parse(
      report({
        reason: 'download_failed',
        target: 'linux-x64',
        platform: 'linux-x64',
        kind: 'dns',
        json: true,
      }).output
    );
    expect(next.slice(-2).map((step: { when: string }) => step.when)).toEqual([
      `Only if the steps above don't fix it, install vercel ${LAST_JS_FALLBACK_VERSION}, the last release that runs the JavaScript CLI when the native binary can't`,
      `After installing vercel ${LAST_JS_FALLBACK_VERSION}, tell us what machine you're using, so we can fix this`,
    ]);
  });

  // This repository's packages/cli runs the workspace's JS CLI: building it
  // is the fix, not an older release.
  it('says to build the JS CLI in a repository checkout', () => {
    const failure = {
      reason: 'not_in_node_modules',
      target: 'darwin-arm64',
      platform: 'darwin-arm64',
    };
    const { code, output } = report({ ...failure, json: true });
    expect(code).toBe(1);
    expect(JSON.parse(output)).toEqual({
      status: 'error',
      reason: 'native_binary_unavailable',
      message:
        "Couldn't start Vercel CLI. This repository's @vercel/cli-support isn't built.",
      next: [
        {
          command: 'pnpm turbo run build:package --filter=vercel',
          argv: ['pnpm', 'turbo', 'run', 'build:package', '--filter=vercel'],
          when: 'Build it from the repository root',
        },
      ],
      data: { version: '65.7.0' },
    });
    const human = report(failure).output;
    expect(human).not.toContain(`vercel@${LAST_JS_FALLBACK_VERSION}`);
    expect(human).not.toContain('vercel feedback');
  });

  // Every failure here used to fall back to the JS CLI: the last release that
  // still does is the way out, and `vercel feedback` (which that release has)
  // tells us about the machine.
  it('ends with the last release with the JS CLI fallback, then feedback', () => {
    const human = report({
      reason: 'download_failed',
      target: 'linux-arm64',
      platform: 'linux-arm64',
      kind: 'connection_reset',
      detail: 'ECONNRESET',
    }).output;
    const tail = human.slice(human.indexOf('  Or reinstall vercel'));
    expect(tail).toBe(
      [
        '  Or reinstall vercel with the package manager that installed it, without omitting optional dependencies:',
        '    npm i -g vercel@65.7.0',
        '',
        `  Or install vercel ${LAST_JS_FALLBACK_VERSION}, the last release that runs the JavaScript CLI when the native binary can't:`,
        `    npm i -g vercel@${LAST_JS_FALLBACK_VERSION}`,
        '',
        "  Then tell us what machine you're using, so we can fix this:",
        "    vercel feedback 'Couldn'\\''t reach registry.npmjs.org to download the Vercel CLI binary.' --field type=bug --field platform=linux-arm64 --field version=65.7.0 --field reason=download_failed",
        '',
      ].join('\n')
    );
  });

  it.each([
    'win32-x64',
    'win32-arm64',
  ])('says the native package is missing on %s', platform => {
    const { output } = report({ platform, target: platform, json: true });
    expect(JSON.parse(output)).toMatchObject({
      reason: 'native_binary_unavailable',
      message: `Couldn't start Vercel CLI. @vercel/vc-native-${platform} isn't installed.`,
    });
  });

  it.each([
    'ENOENT',
    'EPERM',
    'EFTYPE',
    'UNKNOWN',
  ])('reports a binary that did not start with %s', code => {
    const bin = 'C:\\vercel\\vercel.exe';
    const { output } = report({
      reason: code,
      target: 'win32-x64',
      platform: 'win32-x64',
      bin,
      json: true,
    });
    expect(JSON.parse(output)).toMatchObject({
      reason: 'spawn_failed',
      message: `Couldn't start the Vercel CLI binary (${code}).`,
      data: { code, binary: bin },
    });
  });

  it('quotes a binary path with spaces, and keeps it one argument', () => {
    const bin = "/Users/Jane Doe/it's here/vercel";
    const failure = { reason: 'EACCES', target: 'darwin-arm64', bin };

    const human = report(failure).output;
    const line = human
      .split('\n')
      .find(text => text.trim().startsWith('chmod'));
    expect(line?.trim()).toBe(
      `chmod +x '/Users/Jane Doe/it'\\''s here/vercel'`
    );
    // The shell reads it back as the exact path.
    expect(
      execFileSync('sh', [
        '-c',
        `printf %s ${line!.trim().slice('chmod +x '.length)}`,
      ]).toString()
    ).toBe(bin);

    const json = JSON.parse(report({ ...failure, json: true }).output);
    expect(json.next[0]).toEqual({
      command: `chmod +x '/Users/Jane Doe/it'\\''s here/vercel'`,
      argv: ['chmod', '+x', bin],
      when: 'Make it executable',
    });
  });

  it('reports a cache directory it cannot resolve, not a missing package', () => {
    const failure = { reason: 'cache_unresolved', target: 'win32-x64' };
    const { output } = report(failure);
    expect(output).toContain(
      "Couldn't download the Vercel CLI binary for win32-x64. The CLI couldn't find its cache directory."
    );
    expect(output).toContain('    export XDG_CACHE_HOME=<DIRECTORY>');
    expect(output).not.toContain("isn't installed");
  });

  it('only suggests reinstalling when the vercel package is incomplete', () => {
    const failure = {
      reason: 'cache_unresolved',
      cacheError: 'import',
      target: 'win32-x64',
    };
    const { output } = report(failure);
    expect(output).toContain(
      "Couldn't download the Vercel CLI binary for win32-x64. The vercel package is incomplete."
    );
    expect(output).toContain('npm i -g vercel@65.7.0');
    expect(output).not.toContain('XDG_CACHE_HOME');
  });

  it('shows placeholder examples to people, never in next', () => {
    const failure = { reason: 'cache_unwritable', target: 'darwin-arm64' };
    expect(report(failure).output).toContain(
      '    export XDG_CACHE_HOME=<DIRECTORY>'
    );
    const next = JSON.parse(report({ ...failure, json: true }).output).next;
    expect(next.map((step: { argv: string[] }) => step.argv[0])).toEqual([
      'npm',
      'vercel',
    ]);
    expect(JSON.stringify(next)).not.toContain('XDG_CACHE_HOME');
  });

  it.each([
    [
      'connection_refused',
      'ECONNREFUSED',
      "Couldn't reach registry.npmjs.org to download the Vercel CLI binary.",
      'Allow access to registry.npmjs.org',
    ],
    [
      'timed_out',
      'timed out',
      'Downloading the Vercel CLI binary from registry.npmjs.org timed out.',
      'Allow access to registry.npmjs.org on a faster or more stable connection, then run the command again.',
    ],
    [
      'tls',
      'SELF_SIGNED_CERT_IN_CHAIN',
      "Couldn't verify the certificate of registry.npmjs.org.",
      '    export NODE_EXTRA_CA_CERTS=<CA_FILE>',
    ],
    [
      'proxy_auth_required',
      'proxy returned HTTP 407',
      "Couldn't reach registry.npmjs.org to download the Vercel CLI binary.",
      "Add the proxy's credentials to HTTPS_PROXY, then run the command again.",
    ],
  ])('gives a %s download failure its own headline and fix', (kind, detail, message, fix) => {
    const failure = {
      reason: 'download_failed',
      target: 'darwin-arm64',
      kind,
      detail,
    };
    const human = report(failure).output;
    expect(human).toContain(`✗ ${message}`);
    expect(human).toContain(`  Cause           ${detail}`);
    expect(human).toContain(fix);
    const json = JSON.parse(report({ ...failure, json: true }).output);
    // The cause stays out of the headline.
    expect(json).toMatchObject({
      reason: 'network_error',
      message,
      data: { detail },
    });
  });

  it.each([
    ['metadata', undefined, "Couldn't reach registry.npmjs.org"],
    ['stall', 'none', "Couldn't reach registry.npmjs.org"],
    ['stall', 'under_half', 'timed out.'],
    ['total', 'over_half', 'timed out.'],
  ])('words a %s timeout with progress %s by whether any data arrived', (timeout, progress, headline) => {
    const json = JSON.parse(
      report({
        reason: 'download_failed',
        target: 'darwin-arm64',
        kind: 'timed_out',
        detail: 'timed out',
        timeout,
        progress,
        json: true,
      }).output
    );
    expect(json.reason).toBe('network_error');
    expect(json.message).toContain(headline);
  });

  it('leaves plain arguments unquoted', () => {
    const reinstall = JSON.parse(
      report({ reason: 'target_missing', target: 'darwin-arm64', json: true })
        .output
    );
    expect(reinstall.next[0]).toMatchObject({
      command: 'npm i -g vercel@65.7.0',
      argv: ['npm', 'i', '-g', 'vercel@65.7.0'],
    });
  });
});
