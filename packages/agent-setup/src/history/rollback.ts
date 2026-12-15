import { lstat, mkdir, rmdir, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { keychainAccess } from '../keychain-access';
import { ensurePrivateDir, renameWithRetry, stageFile } from '../state';
import {
  entriesDir,
  frozenEntry,
  readEntries,
  removeUnusedBlobs,
  type SetupHistoryEntry,
  saveEntry,
} from './entries';
import { withHistoryLock } from './lock';
import { pruneSetupHistory } from './maintenance';
import { captureFile, closeEntry, startEntry } from './recorder';
import {
  computeRollback,
  FORCE_SKIPS,
  groupRuns,
  type Restore,
  type SetupRollbackFilePlan,
  type SetupRunRollbackPlan,
} from './runs';
import { sealingKey } from './sealing';

export interface SetupRunRollbackOptions {
  tool: { name: string; version?: string };
  /** Overwrite files edited since, and skip any whose kept copy can't be used. */
  force?: boolean;
  summary?: string;
}

export interface SetupRunRollbackResult {
  /** False when anything was refused, skipped or failed. */
  readonly ok: boolean;
  /** Files moved since the plan was made, so nothing was done: show the fresh plan instead. */
  readonly stale?: boolean;
  readonly plan: SetupRunRollbackPlan;
  /** The rollback's own entry: rolling back its run undoes the rollback. */
  readonly entry: SetupHistoryEntry | null;
  readonly files: ReadonlyArray<{
    readonly path: string;
    readonly outcome:
      | 'restored'
      | 'deleted'
      | 'unchanged'
      | 'skipped'
      | 'error';
    readonly message?: string;
  }>;
  readonly actions: ReadonlyArray<{
    readonly summary: string;
    readonly outcome: 'deleted' | 'kept' | 'error';
    readonly message?: string;
  }>;
}

const fileKey = (f: SetupRollbackFilePlan) =>
  `${f.path}\0${f.state}\0${f.action}\0${f.currentSha256}\0${f.currentMode}\0${f.currentLink}`;

function samePlan(a: SetupRunRollbackPlan, b: SetupRunRollbackPlan) {
  const files = (p: SetupRunRollbackPlan) =>
    p.files.map(fileKey).sort().join('\n');
  const actions = (p: SetupRunRollbackPlan) =>
    p.actions
      .map(x => `${x.entry}:${x.index}:${x.outcome}`)
      .sort()
      .join('\n');
  return (
    a.run === b.run &&
    [...a.runs].sort().join() === [...b.runs].sort().join() &&
    files(a) === files(b) &&
    actions(a) === actions(b)
  );
}

/** Where a file's contents go: through a symlink that's there now, never replacing it. */
const destination = (path: string, restore: Restore) =>
  restore.current?.link ?? path;

/** The plan is remade under the lock: if anything moved, nothing is done (`stale`). The rollback is recorded, with
 * copies of what it replaces, before any file is staged, and none is renamed into place until all are staged. */
export async function applySetupRunRollback(
  dir: string,
  shown: SetupRunRollbackPlan,
  options: SetupRunRollbackOptions
): Promise<SetupRunRollbackResult> {
  await ensurePrivateDir(dir);
  const sealing = await sealingKey(dir);
  const result = await withHistoryLock(dir, async () => {
    const { entries } = await readEntries(dir);
    const { plan, restores } = await computeRollback(dir, entries, shown.run);
    const refused = { plan, entry: null, files: [], actions: [] };
    if (!samePlan(shown, plan)) return { ...refused, ok: false, stale: true };
    if (plan.blocked.length || (plan.conflicts.length && !options.force)) {
      return { ...refused, ok: false };
    }
    if (!plan.files.length && !plan.actions.length)
      return { ...refused, ok: true };
    const work = plan.files.filter(
      f => f.action !== 'none' && !FORCE_SKIPS.includes(f.state)
    );
    const runs = groupRuns(entries);
    const agents = new Map(
      plan.runs.flatMap(run =>
        (runs.get(run) ?? []).flatMap(({ entry }) =>
          entry.agents.map(a => [a.id, a] as const)
        )
      )
    );
    const first = runs.get(shown.run)?.[0]?.entry;
    const rollback = await startEntry(dir, {
      tool: options.tool,
      operation: 'rollback',
      summary: options.summary ?? `Rolled back: ${first?.summary ?? shown.run}`,
      agents: [...agents.values()],
      rollbackOf: [...plan.runs],
    });
    for (const f of work) {
      const { record, data } = restores.get(f.path)!;
      await captureFile(
        dir,
        rollback,
        f.path,
        {
          label: f.label,
          owners: [...f.owners],
          kinds: [...record.file.kinds],
          ...(data ? { next: data } : {}),
        },
        sealing
      );
    }
    await saveEntry(dir, rollback.dirName, rollback.entry);
    const location = join(entriesDir(dir), rollback.dirName);

    const staged = new Map<string, string>();
    try {
      for (const f of work) {
        const restore = restores.get(f.path)!;
        const before = restore.record.file.before;
        if (!restore.data || !before.exists) continue;
        const target = destination(f.path, restore);
        await mkdir(dirname(target), { recursive: true });
        staged.set(f.path, await stageFile(target, restore.data, before.mode));
      }
    } catch (error) {
      for (const temporary of staged.values())
        await unlink(temporary).catch(() => {});
      await closeEntry(rollback.entry, error);
      await saveEntry(dir, rollback.dirName, rollback.entry);
      await removeUnusedBlobs(location, rollback.entry).catch(() => {});
      return { ...refused, ok: false, entry: frozenEntry(rollback.entry) };
    }

    const files: Array<SetupRunRollbackResult['files'][number]> = [];
    const settled = new Set<string>();
    for (const f of plan.files) {
      const restore = restores.get(f.path)!;
      if (f.action === 'none') {
        files.push({ path: f.path, outcome: 'unchanged' });
        settled.add(f.path);
        continue;
      }
      if (FORCE_SKIPS.includes(f.state)) {
        files.push({ path: f.path, outcome: 'skipped', message: f.message });
        continue;
      }
      try {
        const temporary = staged.get(f.path);
        if (temporary) {
          await renameWithRetry(temporary, destination(f.path, restore));
          files.push({ path: f.path, outcome: 'restored' });
        } else {
          const target = restore.record.file.before.link ?? f.path;
          const info = await lstat(target).catch(
            (error: NodeJS.ErrnoException) => {
              if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return;
              throw error;
            }
          );
          if (info && !info.isFile()) {
            throw new Error(`${target} isn’t a file setup created.`);
          }
          if (info) await unlink(target);
          for (const created of [
            ...(restore.record.file.createdDirs ?? []),
          ].reverse()) {
            await rmdir(created).catch(() => {});
          }
          files.push({ path: f.path, outcome: 'deleted' });
        }
        settled.add(f.path);
      } catch (error) {
        await unlink(staged.get(f.path) ?? '').catch(() => {});
        files.push({
          path: f.path,
          outcome: 'error',
          message: (error as Error).message,
        });
      }
    }

    const actions: Array<SetupRunRollbackResult['actions'][number]> = [];
    const undone = new Set<string>();
    for (const a of plan.actions) {
      let outcome: 'deleted' | 'kept' | 'error' = 'kept';
      let message: string | undefined;
      if (a.outcome === 'delete' && a.keychain) {
        const access = keychainAccess();
        outcome =
          access && (await access.remove({ ...a.keychain }))
            ? 'deleted'
            : 'error';
        if (outcome === 'error')
          message = 'The Keychain item couldn’t be removed.';
      }
      if (outcome !== 'error') undone.add(`${a.entry}:${a.index}`);
      actions.push({
        summary: a.summary,
        outcome,
        ...(message ? { message } : {}),
      });
    }

    const failed =
      files.some(f => f.outcome === 'skipped' || f.outcome === 'error') ||
      actions.some(a => a.outcome === 'error');
    await closeEntry(
      rollback.entry,
      failed ? new Error('Some changes could not be rolled back.') : undefined
    );
    await saveEntry(dir, rollback.dirName, rollback.entry);
    await removeUnusedBlobs(location, rollback.entry).catch(() => {});

    const id = rollback.entry.id;
    for (const { dirName, entry } of entries) {
      if (!plan.runs.includes(entry.run)) continue;
      let touched = false;
      const mark = (record: { revertedBy?: string }) => {
        record.revertedBy = id;
        touched = true;
      };
      for (const file of entry.files) {
        if (!file.revertedBy && settled.has(file.path)) mark(file);
      }
      entry.actions.forEach((action, index) => {
        if (!action.revertedBy && undone.has(`${entry.id}:${index}`))
          mark(action);
      });
      if (touched) await saveEntry(dir, dirName, entry);
    }
    return {
      ok: !failed,
      plan,
      entry: frozenEntry(rollback.entry),
      files,
      actions,
    };
  });
  await pruneSetupHistory(dir).catch(() => {});
  return result;
}
