import { Span, type TraceEvent } from '@vercel/build-utils';
import { spawn } from 'node:child_process';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getAuthMode,
  getCommandAuthMode,
  getStartupDurationMs,
  localWaterfall,
  toCommandTrace,
} from '../../../src/util/telemetry/command-trace';
import {
  requestTraceAttributes,
  traceResponseBody,
} from '../../../src/util/telemetry/trace-context';
import { TelemetryEventStore } from '../../../src/util/telemetry';
import { OrganizationsTelemetryClient } from '../../../src/util/telemetry/commands/organizations';
import {
  recordCliError,
  takeCliError,
} from '../../../src/util/telemetry/cli-error';

vi.mock('node:child_process', async importOriginal => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: vi.fn(),
}));

const event: TraceEvent = {
  id: 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb',
  parentId: 'private-parent',
  name: 'vc.cli.command',
  timestamp: 0,
  startTime: 1_700_000_000_000,
  duration: 123_456,
  tags: { command: 'ls', path: '/private/project' },
};

const context = {
  command: 'list',
  invocationId: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',
  cliVersion: '64.5.0',
  releaseChannel: 'stable',
  isAgent: false,
  exitCode: 0,
  completion: 'completed' as const,
};

afterEach(() => {
  takeCliError();
  Reflect.deleteProperty(globalThis, Symbol.for('vercel.cli.entry-at'));
  Reflect.deleteProperty(globalThis, Symbol.for('vercel.cli.startup-timings'));
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('toCommandTrace', () => {
  it('keeps the span timing and replaces its local tags', () => {
    expect(toCommandTrace(event, context)).toEqual({
      id: event.id,
      name: 'vc.cli.command',
      timestamp: event.timestamp,
      startTime: event.startTime,
      duration: event.duration,
      tags: expect.objectContaining({
        command: 'list',
        invocation_id: context.invocationId,
        cli_version: '64.5.0',
        release_channel: 'stable',
        platform: process.platform,
        arch: process.arch,
        is_agent: 'false',
        exit_code: '0',
        completion: 'completed',
        outcome: 'success',
      }),
    });
    expect(JSON.stringify(toCommandTrace(event, context))).not.toMatch(
      /private/
    );
  });

  it.each([
    [0, 'completed', 'success'],
    [2, 'completed', 'failure'],
    [130, 'completed', 'canceled'],
    [0, 'process_exit', 'unknown'],
    [1, 'process_exit', 'failure'],
  ] as const)('records exit code %i (%s) as %s', (exitCode, completion, outcome) => {
    expect(
      toCommandTrace(event, { ...context, exitCode, completion }).tags
    ).toMatchObject({ exit_code: String(exitCode), completion, outcome });
  });

  it.each([
    ['codex', 'codex'],
    ['Claude Code', undefined],
  ])('includes agent name %j only when the bridge accepts it', (agentName, expected) => {
    const { tags } = toCommandTrace(event, {
      ...context,
      isAgent: true,
      agentName,
    });
    expect(tags.agent_name).toBe(expected);
  });
});

describe('auth', () => {
  const key = { kty: 'EC', crv: 'P-256', x: 'x', y: 'y', d: 'd' } as const;

  it.each([
    [undefined, 'none'],
    [{}, 'none'],
    [{ dpop: { key } }, 'none'],
    [{ token: 'vca_token' }, 'login'],
    [{ token: 'vca_token', dpop: { key } }, 'dpop'],
    [{ token: 'token', tokenSource: 'flag' }, 'token'],
    [{ token: 'token', tokenSource: 'env' }, 'token'],
  ] as const)('reads %j as %s', (authConfig, mode) => {
    expect(getAuthMode(authConfig)).toBe(mode);
  });

  it.each([
    ['dpop', {}, 'dpop'],
    ['login', {}, 'login'],
    ['token', { token: 'vca_token', dpop: { key } }, 'token'],
    ['none', { token: 'vca_token', dpop: { key } }, 'dpop'],
    ['none', { token: 'vca_token' }, 'login'],
    ['none', { token: 'anonymous', skipWrite: true }, 'none'],
    [undefined, { token: 'vca_token' }, 'login'],
    [undefined, undefined, 'none'],
  ] as const)('keeps %j when the command ends with %j', (atStart, atEnd, mode) => {
    expect(getCommandAuthMode(atStart, atEnd)).toBe(mode);
  });

  it('adds what the command authenticated with', () => {
    expect(
      toCommandTrace(event, { ...context, auth: 'dpop' }).tags
    ).toMatchObject({ auth: 'dpop' });
    expect(toCommandTrace(event, context).tags).not.toHaveProperty('auth');
  });

  it('adds the DPoP challenge of a failed command only', () => {
    const dpopChallenge = 'invalid_token';
    expect(
      toCommandTrace(event, { ...context, exitCode: 1, dpopChallenge }).tags
    ).toMatchObject({ dpop_challenge: 'invalid_token' });
    expect(
      toCommandTrace(event, { ...context, dpopChallenge }).tags
    ).not.toHaveProperty('dpop_challenge');
  });
});

describe('session_id', () => {
  it('adds the telemetry session', () => {
    const sessionId = 'cccccccc-cccc-4ccc-cccc-cccccccccccc';
    expect(toCommandTrace(event, { ...context, sessionId }).tags).toMatchObject(
      { session_id: sessionId }
    );
  });

  it.each([
    undefined,
    '',
    'not-a-uuid',
  ])('leaves off a missing or invalid session (%s)', sessionId => {
    expect(
      toCommandTrace(event, { ...context, sessionId }).tags
    ).not.toHaveProperty('session_id');
  });
});

describe('subcommand', () => {
  it.each([
    ['deploy', 'describe'],
    ['env', 'pull'],
    ['organizations', 'teams:create'],
  ])('adds the %s subcommand %s', (command, subcommand) => {
    expect(
      toCommandTrace(event, { ...context, command, subcommand }).tags
    ).toMatchObject({ command, subcommand });
  });

  it.each([
    undefined,
    'has space',
  ])('leaves off a missing or invalid subcommand (%s)', subcommand => {
    expect(
      toCommandTrace(event, { ...context, subcommand }).tags
    ).not.toHaveProperty('subcommand');
  });

  it('records the most specific subcommand any command reports', () => {
    const store = new TelemetryEventStore({ config: { enabled: true } });
    const telemetry = new OrganizationsTelemetryClient({ opts: { store } });
    telemetry.trackCliSubcommandTeams('teams');
    telemetry.trackCliSubcommandTeamsAction('create', 'create');
    expect(store.commandSubcommand).toBe('teams:create');
  });
});

describe('command failure cause', () => {
  const failure = { ...context, exitCode: 1 };

  it.each([
    [0, 'completed'],
    [130, 'completed'],
    [0, 'process_exit'],
  ] as const)('leaves the error off for exit code %i (%s)', (exitCode, completion) => {
    recordCliError({ code: 'not_found' });
    expect(
      toCommandTrace(event, { ...context, exitCode, completion }).tags
    ).not.toHaveProperty('error_code');
  });

  it('records the error code without consuming it', () => {
    const details = { code: 'not_found', status: 404 };
    recordCliError(details);

    expect(
      toCommandTrace(event, { ...failure, completion: 'process_exit' }).tags
    ).toMatchObject({ error_code: 'not_found', error_source: 'recorded' });
    expect(takeCliError()).toBe(details);
  });

  it('marks errors caught by the top-level handler', () => {
    recordCliError({ code: 'ARG_UNKNOWN_OPTION' });
    expect(
      toCommandTrace(event, { ...failure, errorSource: 'caught' }).tags
    ).toMatchObject({
      error_code: 'ARG_UNKNOWN_OPTION',
      error_source: 'caught',
    });
  });

  it('falls back to UNCLASSIFIED_ERROR when nothing was recorded', () => {
    expect(toCommandTrace(event, failure).tags).toMatchObject({
      error_code: 'UNCLASSIFIED_ERROR',
      error_source: 'unknown',
    });
  });

  it.each([
    ['A'.repeat(80), 'A'.repeat(80)],
    ['A'.repeat(81), 'UNCLASSIFIED_ERROR'],
    ['https://private.example/token', 'UNCLASSIFIED_ERROR'],
    ['ARG_UNKNOWN_OPTION', 'ARG_UNKNOWN_OPTION'],
    ['not_found', 'not_found'],
    ['TypeError', 'TypeError'],
    ['zcode-quit-before-setup', 'zcode-quit-before-setup'],
    ['DOMException', 'DOMException'],
    ['has space', 'UNCLASSIFIED_ERROR'],
  ])('bounds the recorded error code %s', (code, expected) => {
    recordCliError({
      code,
      slug: '/private/project',
      serverMessage: 'private',
    });
    const trace = toCommandTrace(event, failure);
    expect(trace.tags.error_code).toBe(expected);
    expect(JSON.stringify(trace)).not.toMatch(
      /private\.example|\/private\/project/
    );
  });
});

describe('startup duration', () => {
  it('measures from CLI entry and excludes time spent waiting on the user', () => {
    Reflect.set(globalThis, Symbol.for('vercel.cli.entry-at'), 100);
    vi.spyOn(performance, 'now').mockReturnValue(5_125.5);

    const startupDurationMs = getStartupDurationMs(5_000);

    expect(startupDurationMs).toBe(25.5);
    expect(
      toCommandTrace(event, { ...context, startupDurationMs }).tags
        .startup_duration_ms
    ).toBe('25.500');
  });

  it('is left off when the CLI entry time is unknown', () => {
    expect(getStartupDurationMs()).toBeUndefined();
    expect(toCommandTrace(event, context).tags).not.toHaveProperty(
      'startup_duration_ms'
    );
  });
});

describe('launcher tags', () => {
  const launchKey = Symbol.for('vercel.cli.launch');
  afterEach(() => {
    Reflect.deleteProperty(globalThis, launchKey);
  });
  const launcherTags = (launch: unknown) => {
    Reflect.set(globalThis, launchKey, launch);
    return Object.fromEntries(
      Object.entries(toCommandTrace(event, context).tags).filter(([key]) =>
        key.startsWith('launcher')
      )
    );
  };

  it('tags the runtime that ran', () => {
    expect(launcherTags({ runtime: 'native', source: 'download' })).toEqual({
      launcher: 'native',
      launcher_source: 'download',
    });
    expect(launcherTags(undefined)).toEqual({});
  });

  it('tags why a native binary download failed, leaving the details to telemetry', () => {
    expect(
      launcherTags({
        runtime: 'cli-support',
        target: 'darwin-arm64',
        reason: 'download_failed',
        downloadError: 'timed_out',
        downloadAttempts: '1',
        downloadFailures: '2',
        downloadPhase: 'tarball',
        downloadCode: 'ECONNRESET',
        downloadTimeout: 'stall',
        downloadProgress: 'under_half',
        downloadProxy: 'true',
        npmRegistry: 'custom',
        npmProxy: 'true',
        npmTls: 'false',
      })
    ).toEqual({
      launcher: 'cli-support',
      launcher_target: 'darwin-arm64',
      launcher_fallback: 'download_failed',
      launcher_download_error: 'timed_out',
    });
  });

  it('leaves the download attempts of a native run to telemetry', () => {
    expect(
      launcherTags({
        runtime: 'native',
        source: 'download',
        downloadAttempts: '2',
      })
    ).toEqual({ launcher: 'native', launcher_source: 'download' });
  });

  it('leaves out the download details on runs that skipped the download', () => {
    expect(
      launcherTags({
        runtime: 'cli-support',
        target: 'darwin-arm64',
        reason: 'download_failed',
      })
    ).toEqual({
      launcher: 'cli-support',
      launcher_target: 'darwin-arm64',
      launcher_fallback: 'download_failed',
    });
  });

  it('reduces unknown values to other', () => {
    expect(
      launcherTags({
        runtime: 'cli-support',
        target: '/home/me',
        reason: 'boom',
        downloadError: 'getaddrinfo ENOTFOUND registry.example.com',
      })
    ).toEqual({
      launcher: 'cli-support',
      launcher_target: 'other',
      launcher_fallback: 'other',
      launcher_download_error: 'other',
    });
  });
});

describe('command trace handoff', () => {
  it.each([
    32,
    65_536,
    65_537,
    4 * 1024 * 1024 + 1,
  ])('preserves a %i-byte handoff and compresses large bounded payloads', async byteLength => {
    const store = new TelemetryEventStore({ config: { enabled: true } });
    const payload = { body: 'é'.repeat(Math.floor((byteLength - 11) / 2)) };
    const serialized = JSON.stringify(payload);
    payload.body += 'x'.repeat(byteLength - Buffer.byteLength(serialized));
    const child = {
      on: vi.fn(),
      unref: vi.fn(),
      stdin: { on: vi.fn(), end: vi.fn() },
    };
    vi.mocked(spawn).mockReturnValue(
      child as unknown as ReturnType<typeof spawn>
    );

    await store.sendToSubprocess(payload, false);

    const handedOff = child.stdin.end.mock.calls[0][0];
    if (byteLength > 65_536 && byteLength <= 4 * 1024 * 1024) {
      expect(Buffer.isBuffer(handedOff)).toBe(true);
      expect(handedOff.length).toBeLessThan(byteLength);
      expect(JSON.parse(gunzipSync(handedOff).toString('utf8'))).toEqual(
        payload
      );
    } else {
      expect(handedOff).toBe(JSON.stringify(payload));
    }
    expect(spawn).toHaveBeenLastCalledWith(
      process.execPath,
      expect.arrayContaining(['telemetry', 'flush']),
      expect.objectContaining({
        detached: true,
        stdio: ['pipe', 'ignore', 'ignore'],
      })
    );
    expect(
      JSON.stringify(vi.mocked(spawn).mock.calls.at(-1)?.[1])
    ).not.toContain(payload.body);
    expect(child.unref).toHaveBeenCalledOnce();
  });

  it('hands the trace to the worker without sending it from the parent', async () => {
    vi.stubEnv('VERCEL_TELEMETRY_DISABLED', undefined);
    const store = new TelemetryEventStore({ config: { enabled: true } });
    store.add({ id: 'usage', eventTime: 1, key: 'command:ls', value: 'ls' });
    const send = vi.spyOn(store, 'sendToSubprocess').mockResolvedValue();
    const request = vi.spyOn(globalThis, 'fetch');
    const trace = toCommandTrace(event, context);

    store.setCommandTrace(trace, 'preview-build');
    await store.save();

    const handoff = JSON.parse(JSON.stringify(send.mock.calls[0][0]));
    expect(handoff.commandTrace).toEqual({
      event: trace,
      buildLabel: 'preview-build',
    });
    expect(handoff.body).toHaveLength(1);
    expect(request).not.toHaveBeenCalled();
  });

  it('does not send the trace again after a reset', async () => {
    vi.stubEnv('VERCEL_TELEMETRY_DISABLED', undefined);
    const store = new TelemetryEventStore({ config: { enabled: true } });
    const send = vi.spyOn(store, 'sendToSubprocess').mockResolvedValue();
    store.setCommandTrace(toCommandTrace(event, context));
    store.add({ id: 'usage', eventTime: 1, key: 'command:ls', value: 'ls' });
    await store.save();

    store.reset();
    store.add({
      id: 'offer',
      eventTime: 2,
      key: 'plugin_offer',
      value: 'declined',
    });
    await store.save();

    const handoff = JSON.parse(JSON.stringify(send.mock.calls[1][0]));
    expect(handoff.commandTrace).toBeUndefined();
    expect(handoff.body).toEqual([
      expect.objectContaining({ id: 'offer', key: 'plugin_offer' }),
    ]);
  });

  it.each([
    'environment-optout',
    'config-optout',
    'telemetry-debug',
  ])('does not hand off a trace for %s', async mode => {
    vi.stubEnv(
      'VERCEL_TELEMETRY_DISABLED',
      mode === 'environment-optout' ? '1' : undefined
    );
    const store = new TelemetryEventStore({
      config: { enabled: mode !== 'config-optout' },
      isDebug: mode === 'telemetry-debug',
    });
    store.add({
      id: 'usage',
      eventTime: 1,
      key: 'platform',
      value: 'darwin',
    });
    const send = vi.spyOn(store, 'sendToSubprocess').mockResolvedValue();
    store.setCommandTrace(toCommandTrace(event, context));
    await store.save();
    expect(send).not.toHaveBeenCalled();
  });
});

describe('native trace handoff', () => {
  const rootId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
  const local = {
    ...event,
    parentId: rootId,
    timestamp: 10_000,
    duration: 50_000,
  };
  function setupStore(localEvents: TraceEvent[] = []) {
    vi.stubEnv('VERCEL_TELEMETRY_DISABLED', undefined);
    const store = new TelemetryEventStore({ config: { enabled: true } });
    store.add({ id: 'usage', eventTime: 1, key: 'platform', value: 'darwin' });
    const send = vi.spyOn(store, 'sendToSubprocess').mockResolvedValue();
    const trace = toCommandTrace(local, { ...context, command: 'deploy' });
    store.setCommandTrace(trace, undefined, local, localEvents);
    return { store, send, trace };
  }
  it.each([
    'deploy',
    'list',
    'inspect',
    'api',
    'curl',
    'logs',
    'env',
    'whoami',
    'project',
  ])('includes individual startup operations for %s', async command => {
    Reflect.set(globalThis, Symbol.for('vercel.cli.startup-timings'), {
      marks: [
        { phase: 'dependencies', timestamp: 2000 },
        { phase: 'credentials', timestamp: 3000 },
        { phase: 'dispatch', timestamp: 9000 },
      ],
    });
    const { store, send } = setupStore();
    store.setCommandTrace(
      toCommandTrace(local, { ...context, command }),
      undefined,
      local
    );
    await store.save();
    const handoff = JSON.parse(
      JSON.stringify(send.mock.calls[0][0])
    ).commandTrace;
    expect(handoff.spans.map((span: TraceEvent) => span.name)).toEqual([
      'vc.cli.run',
      'vc.cli.startup',
      'vc.cli.startup.dependencies',
      'vc.cli.startup.credentials',
      'vc.cli.startup.dispatch',
    ]);
    expect(
      handoff.spans
        .slice(2)
        .map((span: TraceEvent) => [span.parentId, span.duration])
    ).toEqual([
      [handoff.spans[1].id, 1000],
      [handoff.spans[1].id, 6000],
      [handoff.spans[1].id, 1000],
    ]);
    expect(handoff.spans[0].timestamp).toBe(2000);
  });
  it('forwards native operations without manufactured phase spans', async () => {
    const operation = {
      ...local,
      id: 'lookup',
      name: 'vc.postCommand.getUser',
      timestamp: 61_000,
      duration: 1000,
      tags: { path: 'private' },
    };
    const { store, send, trace } = setupStore([operation]);
    await store.save();
    const handoff = JSON.parse(
      JSON.stringify(send.mock.calls[0][0])
    ).commandTrace;
    expect(handoff.event).toEqual({ ...trace, parentId: rootId });
    expect(handoff.spans.map((span: TraceEvent) => span.name)).toEqual([
      'vc.cli.run',
      'vc.postCommand.getUser',
    ]);
    expect(handoff.spans[0]).toMatchObject({
      id: rootId,
      timestamp: 10_000,
      duration: 52_000,
    });
    expect(handoff.spans[1]).toMatchObject({
      id: operation.id,
      parentId: rootId,
      timestamp: operation.timestamp,
      duration: operation.duration,
      tags: {},
    });
    expect(JSON.stringify(handoff)).not.toContain('private');
  });
  it('keeps the summary when no native operations were recorded', async () => {
    const { store, send, trace } = setupStore();
    await store.save();
    expect(
      (send.mock.calls[0][0] as { commandTrace: unknown }).commandTrace
    ).toEqual({ event: trace });
  });
  it('keeps the summary fallback for a large exit-path handoff', async () => {
    const requests = Array.from({ length: 200 }, (_, i) => ({
      ...local,
      id: `request-${i}`,
      name: 'vc.cli.api.request',
      timestamp: 20_000 + i,
      duration: 1,
      tags: {},
    }));
    const { store, send } = setupStore(requests);
    await store.save();
    await store.save({ detach: true });
    type Handoff = {
      commandTrace: { event: TraceEvent; spans?: TraceEvent[] };
    };
    expect(
      (send.mock.calls[0][0] as Handoff).commandTrace.spans!.length
    ).toBeGreaterThan(200);
    const detached = (send.mock.calls[1][0] as Handoff).commandTrace;
    expect(detached.spans).toBeUndefined();
    expect(detached.event).not.toHaveProperty('parentId');
  });
});

describe('local waterfall', () => {
  const rootId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
  const base: TraceEvent = {
    id: 'span',
    name: 'vc.cli.api.request',
    timestamp: 0,
    startTime: 1_700_000_000_000,
    duration: 0,
    tags: {},
  };
  const command = (timestamp: number, duration: number): TraceEvent => ({
    ...base,
    id: 'command',
    parentId: rootId,
    name: 'vc.cli.command',
    timestamp,
    duration,
  });

  it('keeps overlapping native siblings and asynchronous parent relationships', () => {
    const build = {
      ...base,
      id: 'build',
      parentId: rootId,
      name: 'vc.doBuild',
      timestamp: 10,
      duration: 100,
    };
    const request = {
      ...base,
      id: 'request',
      parentId: rootId,
      timestamp: 20,
      duration: 10,
    };
    const asyncChild = {
      ...base,
      id: 'async',
      parentId: build.id,
      name: 'vc.builder.diagnostics',
      timestamp: 120,
      duration: 10,
    };
    const spans = localWaterfall(command(0, 1000), [
      build,
      request,
      asyncChild,
    ]);
    expect(spans.find(span => span.id === request.id)?.parentId).toBe(
      'command'
    );
    expect(spans.find(span => span.id === asyncChild.id)?.parentId).toBe(
      build.id
    );
  });

  it('serializes only known span keys and safe tags', () => {
    const request = localWaterfall(command(100, 100), [
      {
        ...base,
        id: 'request',
        parentId: rootId,
        timestamp: 110,
        duration: 10,
        tags: { http_route: 'other', url: 'private-url', path: '/private' },
        extra: 'private',
      } as TraceEvent,
    ]).find(span => span.id === 'request')!;
    expect(request.tags).toEqual({ http_route: 'other' });
    expect(Object.keys(request).sort()).toEqual([
      'duration',
      'id',
      'name',
      'parentId',
      'startTime',
      'tags',
      'timestamp',
    ]);
  });

  it('keeps native parent links and omits branches with an unavailable ancestor', () => {
    const phase = {
      ...base,
      id: 'phase',
      parentId: rootId,
      name: 'vc.doBuild',
      timestamp: 120,
      duration: 50,
      tags: { phase: 'upload', path: 'private-path' },
    };
    const request = (id: string, timestamp: number) => ({
      ...base,
      id,
      parentId: rootId,
      timestamp,
      duration: 10,
      tags: { http_route: 'other', url: 'private-url' },
    });
    const spans = localWaterfall(command(100, 100), [
      phase,
      request('in-phase', 130),
      request('in-command', 180),
      request('before-command', 50),
      {
        ...base,
        id: 'post-command',
        parentId: rootId,
        name: 'vc.postCommand',
        timestamp: 205,
        duration: 20,
      },
      // Its parent cannot be exported, so omit the branch without inventing a link.
      {
        ...base,
        id: 'user-lookup',
        parentId: 'unsent',
        name: 'vc.postCommand.getUser',
        timestamp: 210,
        duration: 5,
      },
      { ...base, id: 'unsent', parentId: 'post-command', name: '@bad name' },
      { ...base, id: 'other-command', name: 'vc.cli.command' },
      { ...base, id: 'loop-a', parentId: 'loop-b' },
      { ...base, id: 'loop-b', parentId: 'loop-a' },
    ]);
    expect(spans.map(span => [span.id, span.parentId])).toEqual([
      [rootId, undefined],
      // Startup work stays under the run, command work moves under the command.
      ['before-command', rootId],
      ['phase', 'command'],
      ['in-phase', 'command'],
      ['in-command', 'command'],
      ['post-command', rootId],
    ]);
    expect(JSON.stringify(spans)).not.toContain('private');
  });

  it('sends only the presence of an error, never its message', () => {
    const install = localWaterfall(command(0, 100), [
      {
        ...base,
        id: 'install',
        parentId: rootId,
        name: 'vc.installBuilders',
        timestamp: 10,
        duration: 5,
        tags: {
          error: 'Cannot find package @private-scope/builder in /Users/me/app',
          phase: 'has space',
          http_status_code: '20',
        },
      },
    ]).find(span => span.id === 'install')!;
    expect(install.tags).toEqual({ error: 'true' });
  });

  it('does not reparent asynchronous operations that outlive their parent', () => {
    const spans = localWaterfall(command(0, 1000), [
      {
        ...base,
        id: 'build',
        parentId: rootId,
        name: 'vc.doBuild',
        timestamp: 10,
        duration: 500,
      },
      {
        ...base,
        id: 'builder',
        parentId: 'build',
        name: 'vc.builder',
        timestamp: 20,
        duration: 100,
      },
      // Recorded under vc.builder, but it runs after vc.builder ended.
      {
        ...base,
        id: 'diagnostics',
        parentId: 'builder',
        name: 'vc.builder.diagnostics',
        timestamp: 150,
        duration: 5,
      },
    ]);
    expect(spans.find(span => span.id === 'diagnostics')?.parentId).toBe(
      'builder'
    );
  });

  it('bounds the native operations without leaving orphans', () => {
    const events = Array.from({ length: 1100 }, (_, i) => ({
      ...base,
      id: `request-${i}`,
      parentId: rootId,
      timestamp: 1 + i,
      duration: i % 2 ? 2 : 1,
    }));
    events[0].parentId = 'native-parent';
    events.push({
      ...base,
      id: 'native-parent',
      name: 'vc',
      parentId: rootId,
      timestamp: 0,
      duration: 10_000,
    });
    const spans = localWaterfall(command(0, 10_000), events);
    expect(spans).toHaveLength(1001);
    const sent = new Set([...spans.map(span => span.id), 'command']);
    expect(spans.slice(1).every(span => sent.has(span.parentId!))).toBe(true);
    expect(spans.find(span => span.id === 'native-parent')?.name).toBe('vc');
  });

  it('normalizes request routes and methods', () => {
    expect(
      requestTraceAttributes(new URL('https://api.vercel.com/v2/user?x=1'))
    ).toEqual({ http_method: 'GET', http_route: '/v*/user' });
    expect(
      requestTraceAttributes('/v3/env/pull/dpl_private?token=private')
    ).toEqual({ http_method: 'GET', http_route: '/v*/env/pull/:deployment' });
    expect(
      requestTraceAttributes(
        '/v2/deployments/dpl_private/builds/function-descriptors',
        'POST'
      )
    ).toEqual({
      http_method: 'POST',
      http_route: '/v*/deployments/:deployment/builds/function-descriptors',
    });
    expect(
      requestTraceAttributes('/v9/projects/prj_123/secrets/abc', 'propfind')
    ).toEqual({ http_method: 'OTHER', http_route: 'other' });
  });
});

describe('response body timing', () => {
  it.each([
    'json',
    'text',
    'arrayBuffer',
  ] as const)('observes lazy %s reads, clone reads and native repeated-read errors', async method => {
    const events: TraceEvent[] = [];
    const request = new Span({
      name: 'vc.cli.api.request',
      reporter: { report: event => events.push(event) },
    });
    const response = new Response('{"ok":true}');
    traceResponseBody(response, request);
    expect(response.bodyUsed).toBe(false);
    expect(events).toEqual([]);
    const clone = response.clone();
    await clone[method]();
    expect(response.bodyUsed).toBe(false);
    await response[method]();
    expect(response.bodyUsed).toBe(true);
    await expect(response[method]()).rejects.toThrow();
    expect(events).toHaveLength(3);
    expect(events.every(event => event.name === 'vc.cli.api.body')).toBe(true);
    expect(events[2].tags).toEqual({ error: 'true' });
  });
  it('preserves direct stream reads and parse failures', async () => {
    const events: TraceEvent[] = [];
    const request = new Span({
      name: 'vc.cli.api.request',
      reporter: { report: event => events.push(event) },
    });
    const response = new Response('not json');
    traceResponseBody(response, request);
    const reader = response.clone().body!.getReader();
    const chunk = await reader.read();
    expect(new TextDecoder().decode(chunk.value)).toBe('not json');
    const canceled = reader.cancel();
    await expect(response.json()).rejects.toThrow();
    await canceled;
    expect(events).toHaveLength(1);
    expect(events[0].tags).toEqual({ error: 'true' });
  });
});
