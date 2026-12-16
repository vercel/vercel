import { toDisplayRunId } from './ids';
import {
  getRunStatus,
  toBranchName,
  toStepStatus,
  type CiRunStatus,
  type CiStepStatus,
} from './run-status';
import type { CiInvocation, CiJob, CiTask } from './types';

export type CiRunSummary = {
  id: string;
  attempt: number;
  status: CiRunStatus;
  /** Why the run was skipped, or `setup_failed` when setup failed. */
  reason?: string;
  repository: string;
  branch: string;
  commitSha: string;
  createdAt: string;
};

export type CiTaskView = {
  name: string;
  status: CiStepStatus;
  reason?: string;
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
};

export type CiJobView = CiTaskView & {
  kind: 'command' | 'turbo';
  tasks: CiTaskView[];
};

export type CiRunView = {
  run: CiRunSummary;
  jobs: CiJobView[];
};

export function toRunSummary(invocation: CiInvocation): CiRunSummary {
  const { repository } = invocation;
  return {
    id: toDisplayRunId(invocation.id),
    attempt: invocation.attempt,
    status: getRunStatus(invocation),
    ...getRunReason(invocation),
    repository: repository ? `${repository.owner}/${repository.name}` : '',
    branch: toBranchName(invocation.ref ?? ''),
    commitSha: invocation.commitSha ?? '',
    createdAt: toIso(invocation.createdAt),
  };
}

function getRunReason(invocation: CiInvocation): { reason?: string } {
  if (invocation.status === 'skipped' && invocation.reason) {
    return { reason: invocation.reason };
  }
  if (invocation.setup.status === 'failed') {
    return { reason: 'setup_failed' };
  }
  return {};
}

export function toRunView(invocation: CiInvocation): CiRunView {
  return {
    run: toRunSummary(invocation),
    jobs: (invocation.jobs ?? []).map(job => ({
      name: job.name,
      kind: job.kind,
      ...toStepTiming(job),
      tasks: (job.tasks ?? []).map(task => ({
        name: task.name,
        ...toStepTiming(task),
      })),
    })),
  };
}

function toStepTiming(step: CiJob | CiTask): Omit<CiTaskView, 'name'> {
  return {
    status: toStepStatus(step.status),
    ...(step.reason !== undefined && { reason: step.reason }),
    ...(step.startedAt !== undefined && { startedAt: toIso(step.startedAt) }),
    ...(step.finishedAt !== undefined && {
      completedAt: toIso(step.finishedAt),
    }),
    ...(step.durationMs !== undefined && { durationMs: step.durationMs }),
  };
}

function toIso(timestamp: number): string {
  return new Date(timestamp).toISOString();
}

export function countTasks(view: CiRunView): {
  total: number;
  finished: number;
} {
  let total = 0;
  let finished = 0;
  for (const job of view.jobs) {
    for (const task of job.tasks) {
      total++;
      if (task.status !== 'queued' && task.status !== 'running') {
        finished++;
      }
    }
  }
  return { total, finished };
}
