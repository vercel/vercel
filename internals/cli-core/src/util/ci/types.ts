export type CiApiStatus =
  | 'pending'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'skipped'
  | 'canceled'
  | 'cached'
  | 'blocked';

export type CiRepositoryInfo = {
  owner: string;
  name: string;
};

export type CiTaskConclusion =
  | { result: 'succeeded' }
  | { result: 'cached' }
  | { result: 'failed'; reason: string }
  | { result: 'skipped'; reason: string };

type CiStep = {
  id: string;
  name: string;
  attempt?: number;
  status: CiApiStatus;
  reason?: string;
  startedAt?: number;
  finishedAt?: number;
  durationMs?: number;
};

export type CiTask = CiStep & { jobId: string };

export type CiJob = CiStep & {
  kind: 'command' | 'turbo';
  tasks?: CiTask[];
};

export type CiInvocation = {
  id: string;
  attempt: number;
  teamId: string;
  /** Only standalone Vercel CI invocations support rerunning. */
  source?: { type: string };
  repository?: CiRepositoryInfo;
  ref?: string;
  commitSha?: string;
  status: CiApiStatus;
  reason?: string;
  createdAt: number;
  finishedAt?: number;
  setup: { status: CiApiStatus };
  links: { logs: string };
  jobs?: CiJob[];
};

export type CiListInvocationsResponse = {
  invocations: CiInvocation[];
  pagination: { nextCursor?: string };
};

export type CiLogLine = {
  level: string;
  timestamp: number;
  message: string;
};
