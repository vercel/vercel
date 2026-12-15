import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { remoteText } from '../../util/output/remote-text';
import {
  getPlanById,
  getRunById,
  handleAutomationsApiError,
  isNetworkError,
} from './api';
import { printAutomationReceipt } from './format';
import {
  DEFAULT_POLL_INTERVAL_MS,
  fail,
  sleep,
  step,
  writeNdjsonEvent,
} from './shared';
import type { Plan, PlanStep, Run } from './types';

export interface FollowOptions {
  timeoutMs: number;
  pollIntervalMs?: number;
  /** Emits an initial start event when true (e.g. `run --follow`, `plans run --follow`). */
  emitInitialStart?: boolean;
  /** True when the command already started remote work before polling. */
  startedByMutation?: boolean;
  /** True when only observing an existing run (`runs inspect --follow`). */
  observational?: boolean;
  /** Filters streamed events to a single step ID when provided (`runs inspect --step`). */
  stepId?: string;
}

interface StepSnapshot {
  status: string;
  logCount: number;
  toolCallCount: number;
}

function emitStepProgress(
  client: Client,
  json: boolean,
  steps: PlanStep[],
  seen: Map<string, StepSnapshot>,
  filterStepId?: string
): void {
  for (const s of steps) {
    if (filterStepId && s.id !== filterStepId) continue;
    const prev = seen.get(s.id);
    const logs = s.logs ?? [];
    const toolCalls = s.toolCalls ?? [];

    if (!prev || prev.status !== s.status) {
      if (json) {
        writeNdjsonEvent(client, {
          type: 'step',
          stepId: s.id,
          title: s.title,
          status: s.status,
        });
      } else {
        output.print(
          `  [${s.status}] ${remoteText(s.id)}  ${remoteText(s.title)}\n`
        );
      }
    }

    const prevLogs = prev?.logCount ?? 0;
    for (let i = prevLogs; i < logs.length; i++) {
      if (json) {
        writeNdjsonEvent(client, {
          type: 'log',
          stepId: s.id,
          message: logs[i],
        });
      } else {
        output.print(`    ${remoteText(logs[i])}\n`);
      }
    }

    const prevCalls = prev?.toolCallCount ?? 0;
    for (let i = prevCalls; i < toolCalls.length; i++) {
      const call = toolCalls[i];
      if (json) {
        writeNdjsonEvent(client, {
          type: 'tool_call',
          stepId: s.id,
          toolCall: call,
        });
      } else {
        output.print(
          `    tool ${remoteText(call.name)}${call.status ? ` [${remoteText(call.status)}]` : ''}\n`
        );
      }
    }

    seen.set(s.id, {
      status: s.status,
      logCount: logs.length,
      toolCallCount: toolCalls.length,
    });
  }
}

function isTerminalRunStatus(status: Run['status']): boolean {
  return (
    status === 'completed' || status === 'failed' || status === 'cancelled'
  );
}

function isTerminalPlanExecution(execution: Plan['execution']): boolean {
  return (
    execution === 'completed' ||
    execution === 'failed' ||
    execution === 'cancelled'
  );
}

/**
 * Follows an automation run until it completes, fails, is cancelled, times out,
 * or is interrupted by SIGINT.
 */
export async function followRun(
  client: Client,
  teamId: string,
  initialRun: Run,
  json: boolean,
  opts: FollowOptions
): Promise<number> {
  const pollIntervalMs = opts.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const deadline = Date.now() + opts.timeoutMs;
  const abortController = new AbortController();
  let interrupted = false;
  let timedOut = false;

  const onSigint = () => {
    interrupted = true;
    abortController.abort();
  };
  const timeoutTimer = setTimeout(
    () => {
      timedOut = true;
      abortController.abort();
    },
    Math.max(0, opts.timeoutMs)
  );
  timeoutTimer.unref?.();
  process.once('SIGINT', onSigint);

  const seenSteps = new Map<string, StepSnapshot>();
  let current = initialRun;

  try {
    if (json && opts.emitInitialStart) {
      writeNdjsonEvent(client, {
        type: 'started',
        run: current,
        teamId,
      });
    } else if (!json) {
      output.print(
        `  Following run ${remoteText(current.id)} (Ctrl-C stops following without cancelling the remote run)…\n`
      );
    }

    emitStepProgress(
      client,
      json,
      current.plan?.steps ?? [],
      seenSteps,
      opts.stepId
    );

    while (!isTerminalRunStatus(current.status)) {
      if (interrupted) {
        return handleFollowInterrupted(
          client,
          json,
          {
            kind: 'run',
            id: current.id,
            status: current.status,
          },
          opts.observational
        );
      }

      const remaining = deadline - Date.now();
      if (timedOut || remaining <= 0) {
        return handleFollowTimeout(
          client,
          json,
          teamId,
          {
            kind: 'run',
            id: current.id,
            resource: current,
          },
          opts.observational
        );
      }

      await sleep(Math.min(pollIntervalMs, remaining), abortController.signal);
      if (interrupted) {
        return handleFollowInterrupted(
          client,
          json,
          {
            kind: 'run',
            id: current.id,
            status: current.status,
          },
          opts.observational
        );
      }
      if (timedOut || Date.now() >= deadline) {
        return handleFollowTimeout(
          client,
          json,
          teamId,
          {
            kind: 'run',
            id: current.id,
            resource: current,
          },
          opts.observational
        );
      }

      try {
        current = await getRunById(client, teamId, current.id, {
          signal: abortController.signal,
        });
      } catch (err) {
        if (interrupted) {
          return handleFollowInterrupted(
            client,
            json,
            {
              kind: 'run',
              id: current.id,
              status: current.status,
            },
            opts.observational
          );
        }
        if (timedOut) {
          return handleFollowTimeout(
            client,
            json,
            teamId,
            {
              kind: 'run',
              id: current.id,
              resource: current,
            },
            opts.observational
          );
        }
        if (opts.startedByMutation) {
          return handleFollowPollErrorAfterMutation(client, json, err, {
            kind: 'run',
            id: current.id,
            status: current.status,
          });
        }
        return handleAutomationsApiError(client, json, err, {
          action: `follow automation run ${current.id}`,
          targetId: current.id,
          resourceKind: 'run',
        });
      }

      emitStepProgress(
        client,
        json,
        current.plan?.steps ?? [],
        seenSteps,
        opts.stepId
      );
    }

    if (json) {
      writeNdjsonEvent(client, {
        type: current.status,
        run: current,
        teamId,
      });
      if (current.status === 'completed') {
        return 0;
      }
      return fail(
        client,
        true,
        {
          reason:
            current.status === 'cancelled'
              ? AGENT_REASON.RUN_CANCELLED
              : AGENT_REASON.RUN_FAILED,
          message:
            current.status === 'cancelled'
              ? `Run ${current.id} was canceled.`
              : `Run ${current.id} failed.`,
          data: {
            runId: current.id,
            status: current.status,
            ...(current.error?.message
              ? { remoteMessage: current.error.message }
              : {}),
          },
        },
        1
      );
    }

    if (current.status === 'completed') {
      printAutomationReceipt('Completed', current.id, [
        ['Automation', current.automation.name],
      ]);
      return 0;
    }
    if (current.status === 'cancelled') {
      output.fatal(`Run ${remoteText(current.id)} was canceled.`);
      return 1;
    }
    output.fatal(`Run ${remoteText(current.id)} failed.`);
    if (current.error?.message) {
      printAlignedLabel('Detail', remoteText(current.error.message));
    }
    return 1;
  } finally {
    clearTimeout(timeoutTimer);
    process.off('SIGINT', onSigint);
  }
}

/**
 * Follows a single-use Plan until execution completes, fails, is
 * cancelled, times out, or is interrupted by SIGINT.
 */
export async function followPlan(
  client: Client,
  teamId: string,
  initialPlan: Plan,
  json: boolean,
  opts: FollowOptions
): Promise<number> {
  const pollIntervalMs = opts.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const deadline = Date.now() + opts.timeoutMs;
  const abortController = new AbortController();
  let interrupted = false;
  let timedOut = false;

  const onSigint = () => {
    interrupted = true;
    abortController.abort();
  };
  const timeoutTimer = setTimeout(
    () => {
      timedOut = true;
      abortController.abort();
    },
    Math.max(0, opts.timeoutMs)
  );
  timeoutTimer.unref?.();
  process.once('SIGINT', onSigint);

  const seenSteps = new Map<string, StepSnapshot>();
  let current = initialPlan;

  try {
    if (json && opts.emitInitialStart) {
      writeNdjsonEvent(client, {
        type: 'started',
        plan: current,
        teamId,
      });
    } else if (!json) {
      output.print(
        `  Following Plan ${remoteText(current.id)} (Ctrl-C stops following without cancelling the remote execution)…\n`
      );
    }

    emitStepProgress(client, json, current.steps, seenSteps);

    while (!isTerminalPlanExecution(current.execution)) {
      if (interrupted) {
        return handleFollowInterrupted(
          client,
          json,
          {
            kind: 'plan',
            id: current.id,
            status: current.execution,
          },
          opts.observational
        );
      }

      const remaining = deadline - Date.now();
      if (timedOut || remaining <= 0) {
        return handleFollowTimeout(
          client,
          json,
          teamId,
          {
            kind: 'plan',
            id: current.id,
            resource: current,
          },
          opts.observational
        );
      }

      await sleep(Math.min(pollIntervalMs, remaining), abortController.signal);
      if (interrupted) {
        return handleFollowInterrupted(
          client,
          json,
          {
            kind: 'plan',
            id: current.id,
            status: current.execution,
          },
          opts.observational
        );
      }
      if (timedOut || Date.now() >= deadline) {
        return handleFollowTimeout(
          client,
          json,
          teamId,
          {
            kind: 'plan',
            id: current.id,
            resource: current,
          },
          opts.observational
        );
      }

      try {
        current = await getPlanById(client, teamId, current.id, {
          signal: abortController.signal,
        });
      } catch (err) {
        if (interrupted) {
          return handleFollowInterrupted(
            client,
            json,
            {
              kind: 'plan',
              id: current.id,
              status: current.execution,
            },
            opts.observational
          );
        }
        if (timedOut) {
          return handleFollowTimeout(
            client,
            json,
            teamId,
            {
              kind: 'plan',
              id: current.id,
              resource: current,
            },
            opts.observational
          );
        }
        if (opts.startedByMutation) {
          return handleFollowPollErrorAfterMutation(client, json, err, {
            kind: 'plan',
            id: current.id,
            status: current.execution,
          });
        }
        return handleAutomationsApiError(client, json, err, {
          action: `follow Plan ${current.id}`,
          targetId: current.id,
          resourceKind: 'plan',
        });
      }

      emitStepProgress(client, json, current.steps, seenSteps);
    }

    if (json) {
      writeNdjsonEvent(client, {
        type: current.execution,
        plan: current,
        teamId,
      });
      if (current.execution === 'completed') {
        return 0;
      }
      return fail(
        client,
        true,
        {
          reason:
            current.execution === 'cancelled'
              ? AGENT_REASON.RUN_CANCELLED
              : AGENT_REASON.RUN_FAILED,
          message:
            current.execution === 'cancelled'
              ? `Plan ${current.id} was canceled.`
              : `Plan ${current.id} failed.`,
          data: {
            planId: current.id,
            status: current.execution,
          },
        },
        1
      );
    }

    if (current.execution === 'completed') {
      printAutomationReceipt('Completed', current.id, [
        ['Plan', current.title],
      ]);
      return 0;
    }
    if (current.execution === 'cancelled') {
      output.fatal(`Plan ${remoteText(current.id)} was canceled.`);
      return 1;
    }
    output.fatal(`Plan ${remoteText(current.id)} failed.`);
    return 1;
  } finally {
    clearTimeout(timeoutTimer);
    process.off('SIGINT', onSigint);
  }
}

function handleFollowPollErrorAfterMutation(
  client: Client,
  json: boolean,
  err: unknown,
  target: { kind: 'run' | 'plan'; id: string; status: string }
): number {
  const inspectArgs =
    target.kind === 'run'
      ? ['runs', 'inspect', target.id, '--follow']
      : ['plans', 'inspect', target.id];
  const label =
    target.kind === 'run' ? `automation run ${target.id}` : `Plan ${target.id}`;
  const idKey = target.kind === 'run' ? 'runId' : 'planId';
  const network = isNetworkError(err);

  return fail(
    client,
    json,
    {
      reason: network ? AGENT_REASON.NETWORK_ERROR : AGENT_REASON.API_ERROR,
      message: `Lost connection while following ${label}. It was already started and may continue running remotely.`,
      retryable: false,
      data: {
        remote: 'may_continue',
        [idKey]: target.id,
        lastStatus: target.status,
      },
      next: [
        step(
          client,
          inspectArgs,
          `Resume inspecting ${label} without starting another run`
        ),
      ],
    },
    1
  );
}

function handleFollowTimeout(
  client: Client,
  json: boolean,
  teamId: string,
  target:
    | { kind: 'run'; id: string; resource: Run }
    | { kind: 'plan'; id: string; resource: Plan },
  observational?: boolean
): number {
  const inspectArgs =
    target.kind === 'run'
      ? ['runs', 'inspect', target.id]
      : ['plans', 'inspect', target.id];
  const label =
    target.kind === 'run' ? `automation run ${target.id}` : `Plan ${target.id}`;
  const idKey = target.kind === 'run' ? 'runId' : 'planId';

  if (json) {
    writeNdjsonEvent(client, {
      type: 'timeout',
      reason: AGENT_REASON.TIMEOUT,
      ...(target.kind === 'run'
        ? { run: target.resource }
        : { plan: target.resource }),
      teamId,
      data: {
        remote: 'may_continue',
        [idKey]: target.id,
      },
    });
    if (observational) {
      return 0;
    }
  } else if (observational) {
    output.print(
      `  Stopped following ${remoteText(label)} after timeout. It may continue running remotely.\n`
    );
    return 0;
  }

  return fail(
    client,
    json,
    {
      reason: AGENT_REASON.TIMEOUT,
      message: `Timed out waiting for ${label}. It may continue running remotely.`,
      retryable: false,
      data: {
        remote: 'may_continue',
        [idKey]: target.id,
      },
      next: [step(client, inspectArgs, `Check the status of ${label}`)],
    },
    1
  );
}

function handleFollowInterrupted(
  client: Client,
  json: boolean,
  target: { kind: 'run' | 'plan'; id: string; status: string },
  observational?: boolean
): number {
  if (observational) {
    if (!json) {
      output.print(
        `  Stopped following ${target.kind === 'run' ? 'automation run' : 'Plan'} ${remoteText(target.id)}.\n`
      );
    }
    return 130;
  }

  const inspectArgs =
    target.kind === 'run'
      ? ['runs', 'inspect', target.id]
      : ['plans', 'inspect', target.id];
  const label =
    target.kind === 'run' ? `automation run ${target.id}` : `Plan ${target.id}`;
  const idKey = target.kind === 'run' ? 'runId' : 'planId';

  return fail(
    client,
    json,
    {
      reason: AGENT_REASON.CANCELED,
      message: `Stopped waiting for ${label}. It was not canceled and may continue running remotely.`,
      retryable: false,
      data: {
        remote: 'may_continue',
        [idKey]: target.id,
        lastStatus: target.status,
      },
      next: [step(client, inspectArgs, `Inspect ${label}`)],
    },
    130
  );
}
