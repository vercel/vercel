import { z } from 'zod';
import type Client from '../../util/client';
import { isAPIError } from '../../util/errors-ts';
import output from '../../output-manager';
import { streamCiInvocation } from '../../util/ci/api';
import { getRunStatus, isTerminalRunStatus } from '../../util/ci/run-status';
import { countTasks, toRunView } from '../../util/ci/run-view';
import type { CiInvocation } from '../../util/ci/types';
import type { CiRunTarget } from './resolve-run';

const MAX_STREAM_FAILURES = 3;
const STREAM_RETRY_DELAY_MS = 2000;
const WAIT_TIMEOUT_MS = 10 * 60 * 1000;

const id = z.string().min(1);
const attemptNumber = z.number().int().positive();
const timestamp = z
  .number()
  .refine(value => Number.isFinite(new Date(value).getTime()));
const status = z.enum([
  'pending',
  'running',
  'succeeded',
  'failed',
  'skipped',
  'canceled',
  'cached',
  'blocked',
]);
const step = z.object({
  id,
  name: z.string(),
  attempt: attemptNumber.optional(),
  status,
  reason: z.string().optional(),
  startedAt: timestamp.optional(),
  finishedAt: timestamp.optional(),
  durationMs: z.number().nonnegative().optional(),
});
const invocationSchema = z.object({
  id,
  attempt: attemptNumber,
  teamId: id,
  createdAt: timestamp,
  repository: z.object({ owner: z.string(), name: z.string() }).optional(),
  ref: z.string().optional(),
  commitSha: z.string().optional(),
  status,
  reason: z.string().optional(),
  setup: z.object({ status }),
  jobs: z.array(
    step.extend({
      kind: z.enum(['command', 'turbo']),
      tasks: z.array(step.extend({ jobId: id })).optional(),
    })
  ),
});

function validateInvocation(
  invocation: unknown,
  expected: { invocationId: string; attempt?: number; teamId?: string }
): asserts invocation is CiInvocation {
  // Check, but retain the original response (including unknown backend fields).
  const parsed = invocationSchema.safeParse(invocation);
  if (
    !parsed.success ||
    parsed.data.id !== expected.invocationId ||
    parsed.data.attempt !== expected.attempt ||
    parsed.data.teamId !== expected.teamId
  ) {
    throw new Error('Invalid Vercel CI run.');
  }
}

export class CiWaitError extends Error {
  constructor(
    public readonly reason: 'ci_wait_timeout' | 'ci_wait_interrupted'
  ) {
    super(
      reason === 'ci_wait_timeout'
        ? 'Stopped waiting after 10 minutes. The run may still be running.'
        : 'Failed to wait for the Vercel CI run after 3 interrupted streams. The run may still be running.'
    );
  }
}

/**
 * Streams the run until the attempt finishes. Protocol timeouts may
 * reconnect, but incomplete streams are bounded and all waiting has a deadline.
 */
export async function waitForRun(
  client: Client,
  target: CiRunTarget,
  initial: CiInvocation,
  asJson: boolean
): Promise<CiInvocation> {
  const expected = {
    invocationId: target.invocationId,
    attempt: target.attempt ?? initial?.attempt,
    // Team resolution may leave accountId unset. Do not use the client's account:
    // the initial response then establishes the team for subsequent updates.
    teamId: target.accountId ?? initial?.teamId,
  };
  validateInvocation(initial, expected);
  if (isTerminalRunStatus(getRunStatus(initial))) return initial;

  let invocation = initial;
  const attempt = initial.attempt;
  const controller = new AbortController();
  const timeoutError = new CiWaitError('ci_wait_timeout');
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(timeoutError);
      controller.abort();
    }, WAIT_TIMEOUT_MS);
  });
  const updateSpinner = () => {
    if (asJson) return;
    const { total, finished } = countTasks(toRunView(invocation));
    const progress = total > 0 ? ` ${finished} of ${total} tasks finished` : '';
    output.spinner(`Waiting for the run to finish…${progress}`);
  };

  if (!asJson) {
    output.stopSpinner();
    output.log(
      'Waiting for the run to finish (up to 10 minutes). Press Ctrl+C to stop waiting; the run keeps going.'
    );
  }

  const follow = async () => {
    let failures = 0;
    let incompleteStreams = 0;
    while (!controller.signal.aborted) {
      updateSpinner();
      let timedOut = false;
      let validInvocation = false;
      try {
        for await (const event of streamCiInvocation(
          client,
          target.invocationId,
          { attempt, accountId: target.accountId, signal: controller.signal }
        )) {
          if (controller.signal.aborted) throw timeoutError;
          if (!event || typeof event !== 'object') {
            throw new Error('Invalid Vercel CI run stream event.');
          }
          if (event.type === 'invocation') {
            const { type: _type, ...next } = event;
            // Validate before accessing the run or resetting retry state.
            validateInvocation(next, expected);
            // Exercise the same processing used for progress in JSON mode too.
            countTasks(toRunView(next));
            invocation = next;
            validInvocation = true;
            if (isTerminalRunStatus(getRunStatus(invocation)))
              return invocation;
            updateSpinner();
          } else if (event.type === 'end' && event.reason === 'timeout') {
            timedOut = true;
            break;
          } else {
            throw new Error('Vercel CI run stream ended without completion.');
          }
        }
      } catch (err) {
        if (controller.signal.aborted) throw timeoutError;
        if (isAPIError(err)) throw err;
        output.debug(`Vercel CI run stream interrupted: ${err}`);
      }
      if (timedOut) {
        // An explicit protocol timeout may reconnect until the overall deadline.
        // Timeout-only responses are not evidence of valid run processing.
        if (validInvocation) failures = 0;
      } else if (
        ++failures >= MAX_STREAM_FAILURES ||
        ++incompleteStreams >= MAX_STREAM_FAILURES
      ) {
        // Progress before an unexpected EOF must not allow endless reconnects.
        throw new CiWaitError('ci_wait_interrupted');
      }
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          clearTimeout(retryTimer);
          reject(timeoutError);
        };
        const retryTimer = setTimeout(() => {
          controller.signal.removeEventListener('abort', onAbort);
          resolve();
        }, STREAM_RETRY_DELAY_MS);
        controller.signal.addEventListener('abort', onAbort, { once: true });
        if (controller.signal.aborted) onAbort();
      });
    }
    throw timeoutError;
  };

  try {
    // Race as well as abort: a stalled stream must not hold the command open.
    return await Promise.race([follow(), deadline]);
  } finally {
    clearTimeout(timer!);
    controller.abort();
    if (!asJson) output.stopSpinner();
  }
}
