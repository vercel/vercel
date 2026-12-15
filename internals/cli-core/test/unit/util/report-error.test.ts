import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/util/get-scope', () => ({
  default: vi.fn(async () => ({
    user: {
      id: 'user_fixture',
      email: 'fixture@example.invalid',
      username: 'fixture',
      name: 'Fixture User',
    },
    team: { id: 'team_fixture' },
  })),
}));

vi.mock('../../../src/util/config/files', () => ({
  readConfigFile: vi.fn(() => ({})),
}));

import reportError from '../../../src/util/report-error';
import { readConfigFile } from '../../../src/util/config/files';
import getScope from '../../../src/util/get-scope';
import type Client from '../../../src/util/client';

function fakeClient(enabled = true) {
  return {
    telemetryEventStore: {
      enabled,
      currentInvocationId: 'b'.repeat(32),
    },
  } as unknown as Client;
}

describe('reportError', () => {
  const fetch = vi.fn(async () => new Response(null, { status: 202 }));

  beforeEach(() => {
    fetch.mockClear();
    vi.mocked(readConfigFile).mockReset().mockReturnValue({});
    vi.stubGlobal('fetch', fetch);
    vi.stubEnv('VERCEL_TELEMETRY_DISABLED', '');
    vi.stubEnv('VERCEL_TELEMETRY_BRIDGE_URL', 'http://127.0.0.1:1234/events');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  function sentReport() {
    const [url, options] = fetch.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe('http://127.0.0.1:1234/events');
    expect(options.headers).toMatchObject({ 'x-vercel-cli-crash-report': '1' });
    return JSON.parse(options.body as string);
  }

  it('sends the error, user, team, args and node details to the bridge', async () => {
    vi.spyOn(process, 'argv', 'get').mockReturnValue([
      'node',
      'vercel',
      'deploy',
      '--token',
      'secret-fixture-token',
    ]);
    const error = new TypeError('fixture crash', {
      cause: new Error('root cause'),
    });

    await reportError(fakeClient(), error);

    const body = sentReport();
    expect(body).toMatchObject({
      version: 1,
      crashReport: {
        invocation_id: 'b'.repeat(32),
        error: { kind: 'TypeError', message: 'fixture crash' },
        user: { id: 'user_fixture', email: 'fixture@example.invalid' },
        team_id: 'team_fixture',
        args: { command: 'deploy', flags: ['--token'] },
        node: { version: process.version, platform: process.platform },
      },
    });
    expect(body.crashReport.error.stack).toContain(
      'TypeError: fixture crash\n    at'
    );
    expect(body.crashReport.error.stack).toContain(
      'Caused by: Error: root cause'
    );
    expect(JSON.stringify(body)).not.toContain('secret-fixture-token');
  });

  function stubArgv(...argv: string[]) {
    vi.spyOn(process, 'argv', 'get').mockReturnValue([
      'node',
      'vercel',
      ...argv,
    ]);
  }

  it('never sends a curl header passed after `--`', async () => {
    stubArgv('curl', '--', '--header', 'Authorization: Bearer vca_secret');
    await reportError(fakeClient(), new Error('fixture crash'));

    const { crashReport } = sentReport();
    expect(crashReport.args).toEqual({ command: 'curl', flags: [] });
    expect(JSON.stringify(crashReport)).not.toContain('vca_secret');
  });

  it('never sends an unknown option with its value attached', async () => {
    stubArgv('curl', '--header=Authorization: Bearer vca_secret');
    await reportError(fakeClient(), new Error('fixture crash'));

    const { crashReport } = sentReport();
    expect(crashReport.args).toEqual({ command: 'curl', flags: [] });
    expect(JSON.stringify(crashReport)).not.toContain('vca_secret');
  });

  it('never sends arguments forwarded by `env run`', async () => {
    stubArgv('env', 'run', '--', 'sh', '-c', 'echo vca_secret');
    await reportError(fakeClient(), new Error('fixture crash'));

    const { crashReport } = sentReport();
    expect(crashReport.args).toEqual({ command: 'env', flags: [] });
    expect(JSON.stringify(crashReport)).not.toContain('vca_secret');
  });

  it('never sends a first argument that is not a registered command', async () => {
    stubArgv('my-app');
    await reportError(fakeClient(), new Error('fixture crash'));

    const { crashReport } = sentReport();
    expect(crashReport.args).toEqual({ flags: [] });
    expect(crashReport.args).not.toHaveProperty('command');
  });

  it('reports non-error rejections and crashes without a client', async () => {
    await reportError(undefined, 'string rejection');
    expect(sentReport().crashReport).toMatchObject({
      error: { kind: 'NonError', message: 'string rejection' },
    });
  });

  it('honors telemetry opt-outs', async () => {
    await reportError(fakeClient(false), new Error('x'));
    vi.stubEnv('VERCEL_TELEMETRY_DISABLED', '1');
    await reportError(undefined, new Error('x'));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('honors the saved opt-out for startup crashes without a client', async () => {
    vi.mocked(readConfigFile).mockReturnValue({
      telemetry: { enabled: false },
    });
    await reportError(undefined, new Error('x'));
    vi.mocked(readConfigFile).mockImplementation(() => {
      throw new Error('invalid config');
    });
    await reportError(undefined, new Error('x'));
    expect(fetch).not.toHaveBeenCalled();

    vi.mocked(readConfigFile).mockImplementation(() => {
      throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    });
    await reportError(undefined, new Error('x'));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('reports a network failure without looking up the user again', async () => {
    vi.mocked(getScope).mockClear();
    const error = new TypeError('fetch failed', {
      cause: Object.assign(new Error('connect ETIMEDOUT'), {
        code: 'UND_ERR_CONNECT_TIMEOUT',
      }),
    });

    await reportError(fakeClient(), error);

    expect(getScope).not.toHaveBeenCalled();
    const { crashReport } = sentReport();
    expect(crashReport.error).toMatchObject({
      kind: 'TypeError',
      message: 'fetch failed',
    });
    expect(crashReport.user).toBeUndefined();
  });

  it('still looks up the user for other errors', async () => {
    vi.mocked(getScope).mockClear();
    await reportError(fakeClient(), new TypeError('x is undefined'));
    expect(getScope).toHaveBeenCalledTimes(1);
    expect(sentReport().crashReport.user).toMatchObject({
      id: 'user_fixture',
    });
  });

  it('never throws when the bridge is unreachable', async () => {
    fetch.mockRejectedValueOnce(new Error('offline'));
    await expect(
      reportError(fakeClient(), new Error('x'))
    ).resolves.toBeUndefined();
  });
});
