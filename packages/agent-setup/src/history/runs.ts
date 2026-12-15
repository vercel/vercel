import { readFile, stat } from 'node:fs/promises';
import { ensurePrivateDir } from '../state';
import {
  blobPath,
  type LoadedEntry,
  readEntries,
  sameContent,
  sameState,
  type Snapshot,
  snapshot,
  type StoredEntry,
  type StoredFile,
} from './entries';
import { isStuck } from './maintenance';
import { unseal, unsealingKey } from './sealing';

export type SetupRunStatus =
  | 'in-progress'
  | 'live'
  | 'rolled-back'
  | 'unchanged';

/** One action of the person's: every entry that shares a run id. A rollback is a run of its own. */
export interface SetupRun {
  readonly id: string;
  readonly kind: 'setup' | 'rollback';
  readonly status: SetupRunStatus;
  readonly startedAt: string;
  readonly summary: string;
  readonly tool: { readonly name: string; readonly version?: string };
  readonly agents: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
  }>;
  readonly entries: readonly string[];
  readonly rolledBackBy: readonly string[];
  readonly rollbackOf?: readonly string[];
}

export type SetupRollbackFileState =
  | 'ready'
  | 'unchanged'
  | 'changed'
  | 'unknown'
  | 'corrupt-copy'
  | 'unreadable'
  | 'in-progress';

export interface SetupRollbackFilePlan {
  readonly path: string;
  readonly label: string;
  readonly owners: readonly string[];
  readonly action: 'restore' | 'delete' | 'none';
  readonly state: SetupRollbackFileState;
  readonly runs: readonly string[];
  /** What's there now (null: nothing), its mode and symlink target, so applying can tell the file moved since. */
  readonly currentSha256?: string | null;
  readonly currentMode?: number | null;
  readonly currentLink?: string;
  readonly message?: string;
}

export interface SetupRollbackActionPlan {
  readonly run: string;
  readonly entry: string;
  readonly index: number;
  readonly kind: string;
  readonly summary: string;
  readonly keychain?: { readonly service: string; readonly account: string };
  /** Deleting a Keychain item is for good: its secret is never kept, so undoing can't bring it back. Warn first. */
  readonly outcome: 'delete' | 'keep';
  readonly reason?: 'existed-before' | 'still-used' | 'nothing-to-undo';
}

export interface SetupRunRollbackPlan {
  readonly run: string;
  /** The run and every later one that changed the same files, newest first: restoring older bytes undoes them too. */
  readonly runs: readonly string[];
  readonly files: readonly SetupRollbackFilePlan[];
  readonly actions: readonly SetupRollbackActionPlan[];
  /** Files that need `force`: it overwrites an edit made since, and skips a file whose copy can't be used. */
  readonly conflicts: readonly string[];
  /** Runs among `runs` still being written, whatever they've recorded: nothing can be rolled back until they end. */
  readonly blocked: readonly string[];
}

interface LiveRecord {
  loaded: LoadedEntry;
  file: StoredFile;
}

export interface Restore {
  record: LiveRecord;
  data?: Buffer;
  current?: Snapshot;
  range: LiveRecord[];
}

export const FORCE_SKIPS: readonly SetupRollbackFileState[] = [
  'corrupt-copy',
  'unreadable',
];

export function groupRuns(entries: LoadedEntry[]): Map<string, LoadedEntry[]> {
  const runs = new Map<string, LoadedEntry[]>();
  for (const loaded of entries) {
    runs.set(loaded.entry.run, [...(runs.get(loaded.entry.run) ?? []), loaded]);
  }
  return runs;
}

const stillWriting = (entry: StoredEntry) =>
  entry.status === 'open' && !isStuck(entry);

function summarize(id: string, members: LoadedEntry[]): SetupRun {
  const [first] = members;
  const records = members.flatMap(({ entry }) => [
    ...entry.files,
    ...entry.actions,
  ]);
  const agents = new Map(
    members.flatMap(({ entry }) => entry.agents.map(a => [a.id, a] as const))
  );
  const rollbackOf = members.flatMap(({ entry }) => entry.rollbackOf ?? []);
  const status: SetupRunStatus = members.some(({ entry }) =>
    stillWriting(entry)
  )
    ? 'in-progress'
    : records.some(record => !record.revertedBy)
      ? 'live'
      : records.length
        ? 'rolled-back'
        : 'unchanged';
  return {
    id,
    kind: members.some(({ entry }) => entry.operation === 'rollback')
      ? 'rollback'
      : 'setup',
    status,
    startedAt: first.entry.createdAt,
    summary: first.entry.summary,
    tool: first.entry.tool,
    agents: [...agents.values()],
    entries: members.map(({ entry }) => entry.id),
    rolledBackBy: [
      ...new Set(records.flatMap(record => record.revertedBy ?? [])),
    ],
    ...(rollbackOf.length ? { rollbackOf } : {}),
  };
}

async function loadHistory(dir: string): Promise<LoadedEntry[]> {
  if (!(await stat(dir).catch(() => undefined))) return [];
  await ensurePrivateDir(dir);
  return (await readEntries(dir)).entries;
}

/** Every run, newest first. `rolledBackBy` holds rollback entry ids, and a rollback's run id is its entry's id. */
export async function listSetupRuns(dir: string): Promise<readonly SetupRun[]> {
  const runs = [...groupRuns(await loadHistory(dir))].map(([id, members]) => ({
    run: summarize(id, members),
    last: members[members.length - 1].entry.seq,
  }));
  return runs.sort((a, b) => b.last - a.last).map(({ run }) => run);
}

/** The runs a rollback of `run` takes with it: any that changed a file after it did, until nothing new joins. */
function rollbackSet(byPath: Map<string, LiveRecord[]>, run: string) {
  const runs = new Set([run]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const records of byPath.values()) {
      const first = records.findIndex(r => runs.has(r.loaded.entry.run));
      if (first < 0) continue;
      for (const { loaded } of records.slice(first + 1)) {
        if (runs.has(loaded.entry.run)) continue;
        runs.add(loaded.entry.run);
        grew = true;
      }
    }
  }
  return runs;
}

/** What setup left there, as recorded, or for an entry that never closed, the hash it meant to write. */
function expected(record: LiveRecord, current: Snapshot): boolean | undefined {
  if (record.file.after) return sameContent(current, record.file.after);
  if (!record.file.intended) return undefined;
  return (
    current.exists &&
    current.sha256 === record.file.intended &&
    current.link === record.file.before.link
  );
}

async function keptCopy(dir: string, record: LiveRecord): Promise<Buffer> {
  const before = record.file.before;
  if (!before.exists || !before.sealed) throw new Error('No copy was kept.');
  const key = await unsealingKey(dir, before.sealed);
  if (!key) throw new Error('The key that sealed its copy is gone.');
  const sealed = await readFile(
    blobPath(dir, record.loaded.dirName, before.sha256)
  );
  return unseal(sealed, key, before.sha256);
}

async function planFile(
  dir: string,
  range: LiveRecord[]
): Promise<{ plan: SetupRollbackFilePlan; restore: Restore }> {
  const oldest = range[0];
  const newest = range[range.length - 1];
  const target = oldest.file.before;
  const owners = [...new Set(range.flatMap(r => r.file.owners))];
  const base = {
    path: oldest.file.path,
    label: newest.file.label,
    owners,
    runs: [...new Set(range.map(r => r.loaded.entry.run))].reverse(),
  };
  const restore: Restore = { record: oldest, range };
  const writing = range.some(r => stillWriting(r.loaded.entry));
  const action: SetupRollbackFilePlan['action'] = target.exists
    ? 'restore'
    : 'delete';
  let current: Snapshot;
  try {
    current = (await snapshot(oldest.file.path)).snap;
  } catch (error) {
    const message = (error as Error).message;
    return {
      plan: {
        ...base,
        action,
        state: writing ? 'in-progress' : 'unreadable',
        message,
      },
      restore,
    };
  }
  restore.current = current;
  const currentSha256 = current.exists ? current.sha256 : null;
  const plan = (
    state: SetupRollbackFileState,
    message?: string
  ): { plan: SetupRollbackFilePlan; restore: Restore } => ({
    plan: {
      ...base,
      action: state === 'unchanged' ? 'none' : action,
      state,
      currentSha256,
      currentMode: current.exists ? current.mode : null,
      ...(current.link ? { currentLink: current.link } : {}),
      ...(message ? { message } : {}),
    },
    restore,
  });
  if (writing) return plan('in-progress');
  if (sameState(current, target)) return plan('unchanged');
  if (target.exists) {
    try {
      restore.data = await keptCopy(dir, oldest);
    } catch (error) {
      return plan('corrupt-copy', (error as Error).message);
    }
  }
  const matches = expected(newest, current);
  return plan(
    matches === undefined ? 'unknown' : matches ? 'ready' : 'changed'
  );
}

export async function computeRollback(
  dir: string,
  entries: LoadedEntry[],
  run: string
): Promise<{ plan: SetupRunRollbackPlan; restores: Map<string, Restore> }> {
  if (!entries.some(({ entry }) => entry.run === run)) {
    throw new Error(`No setup run ${run}.`);
  }
  const byPath = new Map<string, LiveRecord[]>();
  for (const loaded of entries) {
    for (const file of loaded.entry.files) {
      if (file.revertedBy) continue;
      byPath.set(file.path, [
        ...(byPath.get(file.path) ?? []),
        { loaded, file },
      ]);
    }
  }
  const runs = rollbackSet(byPath, run);
  const files: SetupRollbackFilePlan[] = [];
  const restores = new Map<string, Restore>();
  for (const [path, records] of byPath) {
    const first = records.findIndex(r => runs.has(r.loaded.entry.run));
    if (first < 0) continue;
    const { plan, restore } = await planFile(dir, records.slice(first));
    files.push(plan);
    restores.set(path, restore);
  }
  const used = (service: string, account: string) =>
    entries.some(
      ({ entry }) =>
        !runs.has(entry.run) &&
        entry.actions.some(
          a =>
            !a.revertedBy &&
            a.keychain?.service === service &&
            a.keychain.account === account
        )
    );
  const actions: SetupRollbackActionPlan[] = [];
  for (const { entry } of entries) {
    if (!runs.has(entry.run)) continue;
    entry.actions.forEach((action, index) => {
      if (action.revertedBy) return;
      const item = action.keychain;
      const reason = !item
        ? 'nothing-to-undo'
        : !item.created
          ? 'existed-before'
          : used(item.service, item.account)
            ? 'still-used'
            : undefined;
      actions.push({
        run: entry.run,
        entry: entry.id,
        index,
        kind: action.kind,
        summary: action.summary,
        ...(item
          ? { keychain: { service: item.service, account: item.account } }
          : {}),
        outcome: reason ? 'keep' : 'delete',
        ...(reason ? { reason } : {}),
      });
    });
  }
  const order = [...groupRuns(entries).keys()]
    .filter(id => runs.has(id))
    .reverse();
  const writing = new Set(
    entries
      .filter(({ entry }) => stillWriting(entry))
      .map(({ entry }) => entry.run)
  );
  return {
    plan: {
      run,
      runs: order,
      files,
      actions,
      conflicts: files
        .filter(f => ['changed', 'unknown', ...FORCE_SKIPS].includes(f.state))
        .map(f => f.path),
      blocked: order.filter(id => writing.has(id)),
    },
    restores,
  };
}

/**
 * What rolling back a whole run would do, file by file: every kept copy is opened and checked against its recorded
 * hash now, so a bad copy shows here rather than halfway through. Writes nothing. Runs are linked only by the path
 * they wrote: a later run that wrote the same file through another path (a symlink's target) is left out, so the file
 * shows as edited since and needs `force`, and that run still shows as live.
 */
export async function planSetupRunRollback(
  dir: string,
  run: string
): Promise<SetupRunRollbackPlan> {
  return (await computeRollback(dir, await loadHistory(dir), run)).plan;
}
