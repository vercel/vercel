import { configWriteTarget, readFileOrNull } from './config-files';
import type { PlannedChange, SetupPlan } from './apply';

/** Files that changed between planning and applying, so nothing was written. */
export class PlanConflictError extends Error {
  readonly paths: string[];
  constructor(paths: string[]) {
    super(
      `These files changed since the plan was made, so nothing was written: ${paths.join(', ')}. Plan again to pick up the changes.`
    );
    this.name = 'PlanConflictError';
    this.paths = paths;
  }
}

/** The lines two texts don't share at either end: the edit between them. */
function editSpan(before: string, after: string): string {
  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  ) {
    end++;
  }
  return JSON.stringify([
    a.slice(start, a.length - end),
    b.slice(start, b.length - end),
  ]);
}

/** Rerun on a file that moved since planning: undefined (a conflict) unless it makes exactly the edit the plan showed. */
function rebaseChange(
  change: PlannedChange,
  fresh: string | null
): string | undefined {
  if (!change.transform || fresh === null || change.current === null) {
    return undefined;
  }
  try {
    const next = change.transform(fresh);
    return next !== null &&
      editSpan(fresh, next) === editSpan(change.current, change.next ?? '')
      ? next
      : undefined;
  } catch {
    return undefined;
  }
}

export interface PendingWrite {
  change: PlannedChange;
  before: string | null;
  next: string;
}

/** Recheck disk state. Overwrite can replace changed writes, not changed proxy dependencies. */
export async function pendingWrites(
  plan: SetupPlan,
  overwriteConflicts?: boolean
): Promise<{
  pending: PendingWrite[];
  unreadable: Array<{ path: string; error: unknown }>;
}> {
  const pending: PendingWrite[] = [];
  const unreadable: Array<{ path: string; error: unknown }> = [];
  const moved: string[] = [];
  const changedDependencies: string[] = [];
  for (const change of plan.changes) {
    if (plan.verifyUnchanged && change.status === 'unchanged') {
      // The effective route or credential may depend on a file the plan
      // doesn't write (including a config file that didn't exist at preview).
      try {
        if ((await readFileOrNull(change.path)) !== change.current) {
          changedDependencies.push(change.path);
        }
      } catch {
        changedDependencies.push(change.path);
      }
      continue;
    }
    if (
      (change.status !== 'create' && change.status !== 'update') ||
      change.next === null
    ) {
      continue;
    }
    let before: string | null;
    try {
      await configWriteTarget(change.path, change.mode, change.credentialRoot);
      before = await readFileOrNull(change.path);
    } catch (error) {
      unreadable.push({ path: change.path, error });
      continue;
    }
    let next = change.next;
    if (before !== change.current) {
      const rebased = rebaseChange(change, before);
      if (rebased === undefined) moved.push(change.path);
      else next = rebased;
    }
    pending.push({ change, before, next });
  }
  if (changedDependencies.length)
    throw new PlanConflictError(changedDependencies);
  if (moved.length && !overwriteConflicts) {
    throw new PlanConflictError(moved);
  }
  return { pending, unreadable };
}
