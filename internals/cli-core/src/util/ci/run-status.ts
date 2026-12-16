import type { CiApiStatus } from './types';

/** The API's statuses, except that the CLI calls `pending` work `queued`. */
export type CiStepStatus = Exclude<CiApiStatus, 'pending'> | 'queued';

export type CiRunStatus = Exclude<CiStepStatus, 'cached' | 'blocked'>;

export function toStepStatus(status: CiApiStatus): CiStepStatus {
  return status === 'pending' ? 'queued' : status;
}

export function getRunStatus(invocation: { status: CiApiStatus }): CiRunStatus {
  return toStepStatus(invocation.status) as CiRunStatus;
}

export const CI_RUN_STATUSES: readonly CiRunStatus[] = [
  'queued',
  'running',
  'succeeded',
  'failed',
  'skipped',
  'canceled',
];

/** Maps a CLI run status filter onto the list endpoint's status filter. */
export function toRunStatusFilter(status: CiRunStatus): CiApiStatus {
  return status === 'queued' ? 'pending' : status;
}

export function isTerminalRunStatus(status: CiRunStatus): boolean {
  return status !== 'queued' && status !== 'running';
}

/** A finished run that didn't pass, which `--wait` reports as an error. */
export function isUnsuccessfulRunStatus(status: CiRunStatus): boolean {
  return status === 'failed' || status === 'canceled';
}

export function toBranchName(ref: string): string {
  return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
}

export function toShortSha(sha: string): string {
  return sha.slice(0, 7);
}
