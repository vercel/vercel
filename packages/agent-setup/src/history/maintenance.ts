import { readdir, rm, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { ensurePrivateDir } from '../state';
import {
  entriesDir,
  type LoadedEntry,
  readEntries,
  removeUnusedBlobs,
  sameState,
  saveEntry,
  snapshot,
  type StoredEntry,
} from './entries';
import { processAlive, withHistoryLock } from './lock';

const KEEP_ENTRIES = 100;
const DAY_MS = 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;

/** An open entry whose writer is gone. A day-old one counts too, in case its pid was reused. */
export function isStuck(entry: StoredEntry, now = Date.now()): boolean {
  return (
    entry.status === 'open' &&
    (entry.pid === undefined ||
      !processAlive(entry.pid) ||
      now - Date.parse(entry.createdAt) > DAY_MS)
  );
}

/** A file keeps what it became only when it's what the writer meant to write: a later edit can't pass for setup's. */
export async function recoverSetupHistory(dir: string): Promise<number> {
  if (!(await stat(dir).catch(() => undefined))) return 0;
  await ensurePrivateDir(dir);
  return withHistoryLock(dir, async () => {
    let recovered = 0;
    for (const { dirName, entry } of (await readEntries(dir)).entries) {
      if (!isStuck(entry)) continue;
      for (const file of entry.files) {
        const now = await snapshot(file.path).then(
          ({ snap }) => snap,
          () => undefined
        );
        const intended =
          now?.exists &&
          now.sha256 === file.intended &&
          now.link === file.before.link;
        if (intended || sameState(now, file.before)) file.after = now;
      }
      entry.files = entry.files.filter(
        file => !(file.after && sameState(file.after, file.before))
      );
      entry.status = 'interrupted';
      entry.completedAt = new Date().toISOString();
      delete entry.pid;
      const location = join(entriesDir(dir), dirName);
      if (!entry.files.length && !entry.actions.length) {
        await rm(location, { recursive: true, force: true });
      } else {
        await saveEntry(dir, dirName, entry);
        await removeUnusedBlobs(location, entry).catch(() => {});
      }
      recovered++;
    }
    return recovered;
  });
}

async function removeStaleTemporaries(dir: string, entries: LoadedEntry[]) {
  const dirs = [
    dir,
    ...entries.flatMap(({ dirName }) => {
      const location = join(entriesDir(dir), dirName);
      return [location, join(location, 'blobs')];
    }),
  ];
  for (const location of dirs) {
    for (const name of await readdir(location).catch(() => [] as string[])) {
      if (!name.endsWith('.tmp')) continue;
      const path = join(location, name);
      const info = await stat(path).catch(() => undefined);
      if (info && Date.now() - info.mtimeMs > HOUR_MS) {
        await unlink(path).catch(() => {});
      }
    }
  }
}

/** Bounded without losing what a rollback needs: open entries, and the runs holding each path's (and Keychain item's)
 * oldest and newest changes still in effect. The rest (rolled back, or replaced since) go oldest first. */
export async function pruneSetupHistory(
  dir: string,
  keep = KEEP_ENTRIES
): Promise<void> {
  await withHistoryLock(dir, async () => {
    const { entries } = await readEntries(dir);
    await removeStaleTemporaries(dir, entries);
    if (entries.length <= keep) return;
    const kept = new Set<string>();
    const runsByTarget = new Map<string, string[]>();
    const runs = new Map<string, LoadedEntry[]>();
    for (const loaded of entries) {
      const { entry } = loaded;
      runs.set(entry.run, [...(runs.get(entry.run) ?? []), loaded]);
      if (entry.status === 'open') {
        kept.add(entry.run);
        continue;
      }
      const targets = [
        ...entry.files.filter(f => !f.revertedBy).map(f => f.path),
        ...entry.actions
          .filter(a => a.keychain && !a.revertedBy)
          .map(a => `keychain\0${a.keychain!.service}\0${a.keychain!.account}`),
      ];
      for (const target of targets) {
        runsByTarget.set(target, [
          ...(runsByTarget.get(target) ?? []),
          entry.run,
        ]);
      }
    }
    for (const list of runsByTarget.values()) {
      kept.add(list[0]);
      kept.add(list[list.length - 1]);
    }
    let count = entries.length;
    for (const [run, members] of runs) {
      if (count <= keep) break;
      if (kept.has(run)) continue;
      for (const { dirName } of members) {
        await rm(join(entriesDir(dir), dirName), {
          recursive: true,
          force: true,
        });
      }
      count -= members.length;
    }
  });
}
