import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Client from '../../../../src/util/client';
import type { CiInvocationEvent } from '../../../../src/util/ci/api';
import type { CiInvocation } from '../../../../src/util/ci/types';
import { waitForRun } from '../../../../src/commands/ci/wait';
import {
  createCiInvocation,
  createCiInvocationDetail,
} from '../../../mocks/ci';

const mocks = vi.hoisted(() => ({
  stream: vi.fn(),
  spinner: vi.fn(),
  stopSpinner: vi.fn(),
}));
vi.mock('../../../../src/util/ci/api', () => ({
  streamCiInvocation: mocks.stream,
}));
vi.mock('../../../../src/output-manager', () => ({
  default: {
    spinner: mocks.spinner,
    stopSpinner: mocks.stopSpinner,
    log: vi.fn(),
    debug: vi.fn(),
  },
}));

const initial = createCiInvocation({
  id: 'invo1_wait',
  teamId: 'team_1',
  status: 'running',
  finishedAt: undefined,
  jobs: [],
});
const client = {} as Client;
const target = { invocationId: 'invo1_wait', accountId: 'team_1' };
const update = { type: 'invocation', ...initial } as CiInvocationEvent;
const timeout = { type: 'end', reason: 'timeout' } as CiInvocationEvent;
const completed = {
  type: 'invocation',
  ...initial,
  status: 'succeeded',
  finishedAt: 1,
} as CiInvocationEvent;

const invalidFields: Array<[string, unknown]> = [
  ['id', 'invo1_other'],
  ['attempt', 2],
  ['teamId', 'team_other'],
  ['status', 'invalid-status'],
  ['setup', null],
  ['setup.status', 'invalid-status'],
  ['id', ''],
  ['attempt', 1.5],
  ['createdAt', '2026-01-01'],
  ['createdAt', NaN],
  ['createdAt', Infinity],
  ['createdAt', 1e20],
  ['commitSha', 123],
  ['reason', 123],
  ['repository', null],
  ['repository.owner', 123],
  ['jobs', undefined],
  ['jobs', {}],
  ['jobs.0', null],
  ['jobs.0.id', ''],
  ['jobs.0.kind', 'invalid-kind'],
  ['jobs.0.name', undefined],
  ['jobs.0.status', 'invalid-status'],
  ['jobs.0.attempt', 0],
  ['jobs.0.startedAt', 'yesterday'],
  ['jobs.0.durationMs', -1],
  ['jobs.0.tasks', null],
  ['jobs.0.tasks.0', null],
  ['jobs.0.tasks.0.id', ''],
  ['jobs.0.tasks.0.name', undefined],
  ['jobs.0.tasks.0.jobId', ''],
  ['jobs.0.tasks.0.attempt', -1],
  ['jobs.0.tasks.0.finishedAt', Infinity],
  ['jobs.0.tasks.0.status', 'invalid-status'],
  ['jobs.0.tasks.0.reason', 123],
];

function invalidInvocation(path: string, value: unknown): CiInvocation {
  const next = structuredClone(
    createCiInvocationDetail({
      invocation: { id: initial.id, teamId: initial.teamId },
    })
  );
  const keys = path.split('.');
  let object = next as unknown as Record<string, unknown>;
  for (const key of keys.slice(0, -1)) {
    object = object[key] as Record<string, unknown>;
  }
  object[keys[keys.length - 1]] = value;
  return next;
}

function responses(events: unknown[][]) {
  let calls = 0;
  const teardown = vi.fn();
  mocks.stream.mockImplementation(async function* () {
    try {
      for (const event of events[Math.min(calls++, events.length - 1)])
        yield event;
    } finally {
      teardown();
    }
  });
  return teardown;
}

describe('CI wait stream boundaries', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    { events: [] },
    { events: [update] },
  ])('bounds unexpected EOF regardless of valid progress (%j)', async ({
    events,
  }) => {
    const teardown = responses([events]);
    const waiting = expect(
      waitForRun(client, target, initial, true)
    ).rejects.toMatchObject({ reason: 'ci_wait_interrupted' });
    await vi.advanceTimersByTimeAsync(4000);
    await waiting;
    expect(mocks.stream).toHaveBeenCalledTimes(3);
    expect(teardown).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not reset prior failures on timeout-only responses', async () => {
    responses([[], [timeout], [], [timeout], []]);
    const waiting = expect(
      waitForRun(client, target, initial, true)
    ).rejects.toMatchObject({ reason: 'ci_wait_interrupted' });
    await vi.advanceTimersByTimeAsync(8000);
    await waiting;
    expect(mocks.stream).toHaveBeenCalledTimes(5);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('permits explicit protocol timeouts and tears down immediately on terminal runs', async () => {
    const teardown = responses([
      [update, timeout],
      [timeout],
      [timeout],
      [completed, timeout],
    ]);
    const waiting = waitForRun(client, target, initial, false);
    await vi.advanceTimersByTimeAsync(6000);
    expect((await waiting).status).toBe('succeeded');
    expect(mocks.stream).toHaveBeenCalledTimes(4);
    expect(teardown).toHaveBeenCalledTimes(4);
    expect(mocks.stopSpinner).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects malformed events and runs without treating them as timeout progress', async () => {
    responses([
      [{ type: 'invocation', ...initial, setup: undefined }],
      [{ type: 'end', reason: 'unexpected' }],
      [null],
    ]);
    const waiting = expect(
      waitForRun(client, target, initial, true)
    ).rejects.toMatchObject({ reason: 'ci_wait_interrupted' });
    await vi.advanceTimersByTimeAsync(4000);
    await waiting;
    expect(mocks.stream).toHaveBeenCalledTimes(3);
    expect(mocks.spinner).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(
    invalidFields
  )('bounds invalid terminal stream runs (%s = %j)', async (path, value) => {
    const teardown = responses([
      [{ type: 'invocation', ...invalidInvocation(path, value) }, timeout],
    ]);
    const waiting = expect(
      waitForRun(client, target, initial, true)
    ).rejects.toMatchObject({ reason: 'ci_wait_interrupted' });
    await vi.advanceTimersByTimeAsync(4000);
    await waiting;
    expect(mocks.stream).toHaveBeenCalledTimes(3);
    expect(teardown).toHaveBeenCalledTimes(3);
    expect(mocks.spinner).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(
    invalidFields
  )('validates initial runs before returning or streaming (%s = %j)', async (path, value) => {
    await expect(
      waitForRun(
        client,
        { ...target, attempt: 1 },
        invalidInvocation(path, value),
        true
      )
    ).rejects.toThrow('Invalid Vercel CI run.');
    expect(mocks.stream).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    true,
    false,
  ])('recovers from an invalid terminal run without accepting it (JSON: %s)', async asJson => {
    const teardown = responses([
      [{ type: 'invocation', ...invalidInvocation('attempt', 2) }, timeout],
      [completed],
    ]);
    const waiting = waitForRun(client, target, initial, asJson);
    await vi.advanceTimersByTimeAsync(2000);
    expect((await waiting).attempt).toBe(1);
    expect(mocks.stream).toHaveBeenCalledTimes(2);
    expect(teardown).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('pins the team to the initial response when the target has no accountId', async () => {
    responses([
      [{ type: 'invocation', ...invalidInvocation('teamId', 'team_other') }],
    ]);
    const waiting = expect(
      waitForRun(client, { invocationId: target.invocationId }, initial, true)
    ).rejects.toMatchObject({ reason: 'ci_wait_interrupted' });
    await vi.advanceTimersByTimeAsync(4000);
    await waiting;
    expect(mocks.stream).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    'pending',
    'running',
  ] as const)('accepts valid nonterminal statuses and full completed fixtures (%s)', async status => {
    const running = createCiInvocationDetail({
      running: true,
      invocation: { status },
    });
    const finished = createCiInvocationDetail();
    responses([
      [
        { type: 'invocation', ...running },
        { type: 'invocation', ...finished },
      ],
    ]);
    await expect(
      waitForRun(client, { invocationId: running.id }, running, true)
    ).resolves.toEqual(finished);
    expect(mocks.stream).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    true,
    false,
  ])('accepts a terminal run without an end event for the pinned attempt (JSON: %s)', async asJson => {
    const running = createCiInvocationDetail({
      running: true,
      invocation: { attempt: 2 },
    });
    const finished = createCiInvocationDetail({ invocation: { attempt: 2 } });
    const teardown = responses([[{ type: 'invocation', ...finished }]]);
    const scopedClient = {
      config: { currentTeam: 'team_unrelated' },
    } as Client;
    const expectedTarget = { invocationId: running.id, attempt: 2 };
    await expect(
      waitForRun(scopedClient, expectedTarget, running, asJson)
    ).resolves.toEqual(finished);
    expect(mocks.stream).toHaveBeenCalledWith(
      scopedClient,
      expectedTarget.invocationId,
      expect.objectContaining({ attempt: 2, accountId: undefined })
    );
    expect(teardown).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    'succeeded',
    'failed',
    'skipped',
    'canceled',
  ] as const)('accepts valid terminal run statuses (%s)', async status => {
    const finished = createCiInvocationDetail({ invocation: { status } });
    await expect(
      waitForRun(client, { invocationId: finished.id }, finished, true)
    ).resolves.toBe(finished);
    expect(mocks.stream).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    'succeeded',
    'cached',
    'failed',
    'skipped',
    'canceled',
    'blocked',
  ] as const)('accepts valid task statuses (%s)', async status => {
    const finished = createCiInvocationDetail();
    const [job] = finished.jobs!;
    job.tasks = [{ ...job.tasks![0], status, reason: 'test' }];
    responses([[{ type: 'invocation', ...finished }]]);
    await expect(
      waitForRun(
        client,
        { invocationId: finished.id },
        createCiInvocationDetail({ running: true }),
        true
      )
    ).resolves.toEqual(finished);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    'skipped',
    'failed',
  ] as const)('accepts terminal runs with empty jobs (%s)', async status => {
    const finished = createCiInvocationDetail({
      invocation: { status, jobs: [] },
    });
    await expect(
      waitForRun(client, { invocationId: finished.id }, finished, true)
    ).resolves.toBe(finished);
    expect(mocks.stream).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('allows steps that never ran, jobs without tasks and extra backend fields', async () => {
    const finished = createCiInvocationDetail({
      invocation: { finishedAt: undefined },
    });
    const [job] = finished.jobs!;
    const [task] = job.tasks!;
    finished.jobs = [
      {
        id: job.id,
        name: job.name,
        kind: job.kind,
        status: 'pending',
        tasks: [
          {
            id: task.id,
            name: task.name,
            jobId: task.jobId,
            status: 'pending',
          },
        ],
      },
      { id: 'jobd1_lint', name: 'lint', kind: 'command', status: 'succeeded' },
    ];
    const withExtra = { ...finished, backendMetadata: { version: 1 } };
    responses([[{ type: 'invocation', ...withExtra }]]);
    const result = await waitForRun(
      client,
      { invocationId: finished.id },
      createCiInvocationDetail({ running: true }),
      true
    );
    expect(result).toEqual(withExtra);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts a stalled read at the overall deadline and clears timers and spinner', async () => {
    const teardown = vi.fn();
    let signal: AbortSignal | undefined;
    mocks.stream.mockImplementation(async function* (
      _client,
      _id,
      options: { signal: AbortSignal }
    ) {
      signal = options.signal;
      try {
        await new Promise<void>(resolve =>
          options.signal.addEventListener('abort', () => resolve(), {
            once: true,
          })
        );
      } finally {
        teardown();
      }
    });
    const waiting = expect(
      waitForRun(client, target, initial, false)
    ).rejects.toMatchObject({ reason: 'ci_wait_timeout' });
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    await waiting;
    expect(signal?.aborted).toBe(true);
    expect(teardown).toHaveBeenCalledTimes(1);
    expect(mocks.stopSpinner).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});
