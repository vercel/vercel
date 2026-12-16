import { readFile, stat } from 'node:fs/promises';
import type { ApplyResult, SetupPlan } from '../apply';
import {
  type BackupPolicy,
  backupPathFor,
  createBackup,
  resolveBackupPolicy,
} from '../backups';
import { ensureMode, writeConfigFile } from '../config-files';
import { pendingWrites } from '../plan-writes';
import { scrubSecretText } from '../secrets';
import type { SetupHistoryRecorder } from './recorder';

export interface RecordedApplyOptions {
  /** Off by default: the history keeps a sealed copy of every file. A backup made anyway is recorded too. */
  backup?: boolean | BackupPolicy;
  overwriteConflicts?: boolean;
}

export interface RecordedApplyResult {
  results: ApplyResult[];
  errors: Array<{ path: string; message: string }>;
}

const message = (error: unknown) =>
  scrubSecretText(error instanceof Error ? error.message : String(error));

/** `applySetupPlan`'s conflict checks, with each file captured first along with what will be written (mode repairs
 * too). The caller commits, so other work can join the entry. */
export async function applySetupPlanRecorded(
  plan: SetupPlan,
  recorder: SetupHistoryRecorder,
  options: RecordedApplyOptions = {}
): Promise<RecordedApplyResult> {
  const policy = options.backup
    ? resolveBackupPolicy(options.backup)
    : ({ strategy: 'none' } as const);
  const { pending, unreadable } = await pendingWrites(
    plan,
    options.overwriteConflicts
  );
  const results: ApplyResult[] = [];
  const errors = unreadable.map(({ path, error }) => ({
    path,
    message: message(error),
  }));
  for (const change of plan.changes) {
    if (change.status !== 'unchanged' || change.mode === undefined) continue;
    if (change.symlink) continue;
    try {
      const info = await stat(change.path).catch(() => undefined);
      if (!info || (info.mode & 0o777) === change.mode) continue;
      await recorder.capture(change.path, {
        label: change.label,
        owners: change.ownerIds ?? [],
        kinds: change.kinds,
        next: await readFile(change.path),
      });
      await ensureMode(change.path, change.mode, change.credentialRoot);
    } catch (error) {
      errors.push({ path: change.path, message: message(error) });
    }
  }
  for (const { change, before, next } of pending) {
    try {
      await recorder.capture(change.path, {
        label: change.label,
        owners: change.ownerIds ?? [],
        kinds: change.kinds,
        next,
      });
      let backupPath: string | undefined;
      if (before !== null && policy.strategy !== 'none') {
        const now = new Date();
        const target = backupPathFor(change.path, policy, now);
        if (target) {
          await recorder.capture(target, {
            label: `${change.label} (backup)`,
            kinds: change.kinds,
            next: before,
          });
        }
        backupPath =
          (await createBackup(change.path, policy, change.mode, now)) ??
          undefined;
      }
      await writeConfigFile(
        change.path,
        next,
        change.mode,
        change.credentialRoot
      );
      results.push({
        path: change.path,
        label: change.label,
        owners: change.owners,
        action: before === null ? 'created' : 'updated',
        backupPath,
      });
    } catch (error) {
      errors.push({ path: change.path, message: message(error) });
    }
  }
  return { results, errors };
}
