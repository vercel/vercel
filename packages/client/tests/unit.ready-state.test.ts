import { describe, expect, it } from 'vitest';
import type { Deployment } from '../src/types';
import { isBlocked, isDone, isFailed, isReady } from '../src/utils/ready-state';

function deployment(readyState: string): Deployment {
  return { readyState } as Deployment;
}

describe('ready-state', () => {
  it('treats BLOCKED as done but not failed or ready', () => {
    const blocked = deployment('BLOCKED');
    expect(isBlocked(blocked)).toBe(true);
    expect(isDone(blocked)).toBe(true);
    expect(isFailed(blocked)).toBe(false);
    expect(isReady(blocked)).toBe(false);
  });

  it('does not treat in-progress states as blocked or done', () => {
    for (const state of ['QUEUED', 'INITIALIZING', 'BUILDING']) {
      expect(isBlocked(deployment(state))).toBe(false);
      expect(isDone(deployment(state))).toBe(false);
    }
  });

  it('keeps ERROR and READY as done', () => {
    expect(isDone(deployment('ERROR'))).toBe(true);
    expect(isDone(deployment('READY'))).toBe(true);
    expect(isBlocked(deployment('ERROR'))).toBe(false);
  });
});
