import { afterEach, describe, expect, it, vi } from 'vitest';
import { TelemetryEventStore } from '../../../src/util/telemetry';
import { launchValues } from '../../../src/util/telemetry/launch';
import { RootTelemetryClient } from '../../../src/util/telemetry/root';

const launchKey = Symbol.for('vercel.cli.launch');

function track(launch: unknown) {
  (globalThis as Record<symbol, unknown>)[launchKey] = launch;
  const store = new TelemetryEventStore({ config: { enabled: true } });
  new RootTelemetryClient({ opts: { store } }).trackCliLaunch();
  return store.readonlyEvents.map(({ key, value }) => ({ key, value }));
}

describe('trackCliLaunch', () => {
  afterEach(() => {
    delete (globalThis as Record<symbol, unknown>)[launchKey];
    vi.unstubAllEnvs();
  });

  it('reports the native binary', () => {
    expect(track({ runtime: 'native' })).toEqual([
      { key: 'launcher', value: 'native' },
    ]);
  });

  it('does not treat an inherited VERCEL_VC_NATIVE as the native binary', () => {
    vi.stubEnv('VERCEL_VC_NATIVE', '1');
    expect(track(undefined)).toEqual([]);
  });

  it.each([
    'download',
    'cache',
  ])('reports a native binary from the launcher %s', source => {
    expect(track({ runtime: 'native', source })).toEqual([
      { key: 'launcher', value: 'native' },
      { key: 'launcher_source', value: source },
    ]);
  });

  it('only allows values the telemetry bridge accepts as trace tags', () => {
    const rejected = launchValues.filter(
      value => !/^[a-zA-Z0-9_.:-]{1,80}$/.test(value)
    );
    expect(rejected).toEqual([]);
  });

  it('reports how many attempts a download that worked took', () => {
    expect(
      track({ runtime: 'native', source: 'download', downloadAttempts: '2' })
    ).toEqual([
      { key: 'launcher', value: 'native' },
      { key: 'launcher_source', value: 'download' },
      { key: 'launcher_download_attempts', value: '2' },
    ]);
  });

  it('reports an unexpected native source as other', () => {
    expect(track({ runtime: 'native', source: '/home/me/vercel' })).toEqual([
      { key: 'launcher', value: 'native' },
      { key: 'launcher_source', value: 'other' },
    ]);
  });

  it.each([
    'inherited_native_env',
    'download_failed',
    'cache_unwritable',
    'cache_unresolved',
    'EPERM',
    'EFTYPE',
    'UNKNOWN',
  ])('reports the %s fallback reason', reason => {
    expect(
      track({ runtime: 'cli-support', target: 'darwin-arm64', reason })
    ).toEqual([
      { key: 'launcher', value: 'cli-support' },
      { key: 'launcher_target', value: 'darwin-arm64' },
      { key: 'launcher_fallback', value: reason },
    ]);
  });

  it.each([
    'not_found',
    'other_version',
    'no_binary',
  ])('reports why the native package was not used (%s)', nativePackage => {
    expect(
      track({
        runtime: 'cli-support',
        target: 'win32-x64',
        reason: 'target_missing',
        nativePackage,
      })
    ).toEqual([
      { key: 'launcher', value: 'cli-support' },
      { key: 'launcher_target', value: 'win32-x64' },
      { key: 'launcher_fallback', value: 'target_missing' },
      { key: 'launcher_native_package', value: nativePackage },
    ]);
  });

  it('reports where vercel is installed and the Node.js major', () => {
    expect(
      track({
        runtime: 'cli-support',
        target: 'win32-x64',
        reason: 'cache_unresolved',
        cacheError: 'path',
        install: 'npx',
        nodeMajor: '22',
      })
    ).toEqual([
      { key: 'launcher', value: 'cli-support' },
      { key: 'launcher_target', value: 'win32-x64' },
      { key: 'launcher_fallback', value: 'cache_unresolved' },
      { key: 'launcher_cache_error', value: 'path' },
      { key: 'launcher_install', value: 'npx' },
      { key: 'launcher_node_major', value: '22' },
    ]);
  });

  it('reports an unexpected install or Node.js version as other', () => {
    const events = track({
      runtime: 'cli-support',
      target: 'win32-x64',
      reason: 'target_missing',
      install: 'C:\\Users\\me\\AppData\\Local\\npm-cache\\_npx\\abc',
      nodeMajor: 'v22.11.0',
    });
    expect(events).toContainEqual({ key: 'launcher_install', value: 'other' });
    expect(events).toContainEqual({
      key: 'launcher_node_major',
      value: 'other',
    });
  });

  it('reports an unexpected native package state as other', () => {
    expect(
      track({
        runtime: 'cli-support',
        target: 'win32-x64',
        reason: 'target_missing',
        nativePackage: 'C:\\Users\\me\\node_modules',
      })
    ).toContainEqual({ key: 'launcher_native_package', value: 'other' });
  });

  it('reports why a download attempt failed', () => {
    expect(
      track({
        runtime: 'cli-support',
        target: 'darwin-arm64',
        reason: 'download_failed',
        downloadError: 'proxy_refused',
        downloadPhase: 'metadata',
        downloadCode: 'ECONNREFUSED',
        downloadProxy: 'true',
        npmRegistry: 'custom',
        npmProxy: 'true',
        npmTls: 'false',
      })
    ).toEqual([
      { key: 'launcher', value: 'cli-support' },
      { key: 'launcher_target', value: 'darwin-arm64' },
      { key: 'launcher_fallback', value: 'download_failed' },
      { key: 'launcher_download_error', value: 'proxy_refused' },
      { key: 'launcher_download_phase', value: 'metadata' },
      { key: 'launcher_download_code', value: 'ECONNREFUSED' },
      { key: 'launcher_download_proxy', value: 'true' },
      { key: 'launcher_npm_registry', value: 'custom' },
      { key: 'launcher_npm_proxy', value: 'true' },
      { key: 'launcher_npm_tls', value: 'false' },
    ]);
  });

  it('reports unexpected download failure values as other', () => {
    expect(
      track({
        runtime: 'cli-support',
        target: 'darwin-arm64',
        reason: 'download_failed',
        downloadError: 'getaddrinfo ENOTFOUND registry.example.com',
        downloadPhase: 'somewhere',
        downloadCode: 'open /home/me',
        downloadProxy: 'http://user:pass@proxy:8080',
        npmRegistry: 'https://npm.mirror.example/',
        npmProxy: 'yes',
        npmTls: '/etc/ssl/ca.pem',
      })
    ).toEqual([
      { key: 'launcher', value: 'cli-support' },
      { key: 'launcher_target', value: 'darwin-arm64' },
      { key: 'launcher_fallback', value: 'download_failed' },
      { key: 'launcher_download_error', value: 'other' },
      { key: 'launcher_download_phase', value: 'other' },
      { key: 'launcher_download_code', value: 'other' },
      { key: 'launcher_download_proxy', value: 'other' },
      { key: 'launcher_npm_registry', value: 'other' },
      { key: 'launcher_npm_proxy', value: 'other' },
      { key: 'launcher_npm_tls', value: 'other' },
    ]);
  });

  it('reports @vercel/cli-support', () => {
    expect(track({ runtime: 'cli-support', target: 'cli-support' })).toEqual([
      { key: 'launcher', value: 'cli-support' },
    ]);
  });

  it('reports a fallback with its target and reason', () => {
    expect(
      track({
        runtime: 'cli-support',
        target: 'linux-x64-musl',
        reason: 'EACCES',
      })
    ).toEqual([
      { key: 'launcher', value: 'cli-support' },
      { key: 'launcher_target', value: 'linux-x64-musl' },
      { key: 'launcher_fallback', value: 'EACCES' },
    ]);
  });

  // The JS CLI run directly: from a repository checkout, or by a process the
  // native binary spawned. No launcher mapped a target.
  it('reports a fallback without a target', () => {
    expect(
      track({ runtime: 'cli-support', reason: 'not_in_node_modules' })
    ).toEqual([
      { key: 'launcher', value: 'cli-support' },
      { key: 'launcher_fallback', value: 'not_in_node_modules' },
    ]);
  });

  it('reports unexpected values as other', () => {
    expect(
      track({
        runtime: 'cli-support',
        target: '/home/me/secret',
        reason: 42,
      })
    ).toEqual([
      { key: 'launcher', value: 'cli-support' },
      { key: 'launcher_target', value: 'other' },
      { key: 'launcher_fallback', value: 'other' },
    ]);
  });

  it('reports nothing when no launcher recorded a launch', () => {
    expect(track(undefined)).toEqual([]);
  });
});
