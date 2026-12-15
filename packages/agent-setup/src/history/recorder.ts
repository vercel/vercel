import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_KEYCHAIN_ITEM, keychainArgs } from '../keychain';
import { scrubSecretText } from '../secrets';
import { ensurePrivateDir, writeFileAtomic } from '../state';
import type { ChangeKind } from '../types';
import {
  blobPath,
  canonicalPath,
  entriesDir,
  entryDirName,
  frozenEntry,
  loadEntry,
  readEntries,
  removeUnusedBlobs,
  sameState,
  saveEntry,
  snapshot,
  type LoadedEntry,
  type SetupHistoryEntry,
  type SetupHistoryKeychainItem,
  type StoredEntry,
  type StoredFile,
} from './entries';
import { withHistoryLock } from './lock';
import { pruneSetupHistory } from './maintenance';
import { type SealSource, seal, sealingKey, sha256Hex } from './sealing';

export interface SetupHistoryRecorderOptions {
  dir: string;
  tool: { name: string; version?: string };
  operation: string;
  summary?: string;
  agents?: Array<{ id: string; name: string }>;
  /** Entries that share a run are one action of the person's, rolled back together. Defaults to the entry's id. */
  run?: string;
}

export interface SetupHistoryCapture {
  label?: string;
  owners?: string[];
  kinds?: ChangeKind[];
  /** What the caller is about to write. */
  next?: string | Buffer;
}

export interface SetupHistoryActionInput {
  kind: string;
  summary: string;
  owners?: string[];
  keychain?: SetupHistoryKeychainItem;
}

const text = (value: string, max: number) =>
  scrubSecretText(value).slice(0, max);

async function nextSeq(dir: string): Promise<number> {
  const counter = join(dir, 'counter');
  const stored = Number.parseInt(
    await readFile(counter, 'utf8').catch(() => '0'),
    10
  );
  const names = await readdir(entriesDir(dir)).catch(() => [] as string[]);
  const seq =
    Math.max(
      Number.isSafeInteger(stored) ? stored : 0,
      ...names.map(name => Number.parseInt(name.slice(0, 10), 10) || 0)
    ) + 1;
  await writeFileAtomic(counter, `${seq}\n`);
  return seq;
}

/** startEntry, captureFile and closeEntry run with the lock held, and the caller saves the entry. */
export async function startEntry(
  dir: string,
  options: Omit<SetupHistoryRecorderOptions, 'dir'> & { rollbackOf?: string[] }
): Promise<LoadedEntry> {
  const id = randomUUID();
  const entry: StoredEntry = {
    version: 2,
    id,
    seq: await nextSeq(dir),
    run: text(options.run ?? id, 200),
    createdAt: new Date().toISOString(),
    tool: {
      name: text(options.tool.name, 200),
      ...(options.tool.version
        ? { version: text(options.tool.version, 200) }
        : {}),
    },
    operation: text(options.operation, 200),
    summary: text(options.summary ?? options.operation, 4000),
    agents: (options.agents ?? []).map(agent => ({
      id: text(agent.id, 200),
      name: text(agent.name, 200),
    })),
    status: 'open',
    pid: process.pid,
    ...(options.rollbackOf ? { rollbackOf: options.rollbackOf } : {}),
    files: [],
    actions: [],
  };
  const dirName = entryDirName(entry.seq, id);
  await mkdir(join(entriesDir(dir), dirName, 'blobs'), {
    recursive: true,
    mode: 0o700,
  });
  await saveEntry(dir, dirName, entry);
  return { dirName, entry };
}

export async function captureFile(
  dir: string,
  { dirName, entry }: LoadedEntry,
  path: string,
  options: SetupHistoryCapture,
  sealing: { key: Buffer; source: SealSource }
): Promise<void> {
  const intended =
    options.next === undefined ? {} : { intended: sha256Hex(options.next) };
  const existing = entry.files.find(file => file.path === path);
  if (existing) {
    const add = <T>(list: T[], items: T[] = []) => {
      for (const item of items) if (!list.includes(item)) list.push(item);
    };
    add(existing.owners, options.owners);
    add(existing.kinds, options.kinds);
    Object.assign(existing, intended);
    return;
  }
  const { snap, data, missingDirs } = await snapshot(path);
  let before: StoredFile['before'] = snap;
  if (snap.exists && data) {
    const shared = entry.files.find(
      file => file.before.exists && file.before.sha256 === snap.sha256
    )?.before.sealed;
    if (!shared) {
      await writeFileAtomic(
        blobPath(dir, dirName, snap.sha256),
        seal(data, sealing.key, snap.sha256)
      );
    }
    before = { ...snap, sealed: shared ?? sealing.source };
  }
  entry.files.push({
    path,
    label: text(options.label ?? path, 4000),
    owners: [...(options.owners ?? [])],
    kinds: [...(options.kinds ?? [])],
    before,
    ...(missingDirs.length ? { createdDirs: missingDirs } : {}),
    ...intended,
  });
}

export async function closeEntry(
  entry: StoredEntry,
  error?: unknown
): Promise<void> {
  for (const file of entry.files) {
    file.after = await snapshot(file.path).then(
      ({ snap }) => snap,
      () => undefined
    );
  }
  entry.files = entry.files.filter(
    file => !(file.after && sameState(file.after, file.before))
  );
  entry.status = error === undefined ? 'complete' : 'failed';
  entry.completedAt = new Date().toISOString();
  delete entry.pid;
  if (error !== undefined) {
    entry.error = text(
      error instanceof Error ? error.message : String(error),
      4000
    );
  }
}

/** Capture each file before writing it, then commit. Every call rereads and rewrites the entry under the history's
 * lock, so several recorders (an app and its helper) can share one entry. */
export class SetupHistoryRecorder {
  private constructor(
    private readonly dir: string,
    private readonly dirName: string,
    readonly id: string,
    readonly run: string
  ) {}

  static async open(
    options: SetupHistoryRecorderOptions
  ): Promise<SetupHistoryRecorder> {
    const { dir } = options;
    await ensurePrivateDir(dir);
    await mkdir(entriesDir(dir), { recursive: true, mode: 0o700 });
    return withHistoryLock(dir, async () => {
      const { dirName, entry } = await startEntry(dir, options);
      return new SetupHistoryRecorder(dir, dirName, entry.id, entry.run);
    });
  }

  /** An open entry another process started, to capture into or commit. */
  static async resume(dir: string, id: string): Promise<SetupHistoryRecorder> {
    const found = (await readEntries(dir)).entries.find(
      ({ entry }) => entry.id === id
    );
    if (!found) throw new Error(`No setup history entry ${id}.`);
    if (found.entry.status !== 'open') {
      throw new Error(`Setup history entry ${id} is already closed.`);
    }
    return new SetupHistoryRecorder(dir, found.dirName, id, found.entry.run);
  }

  private update(change: (entry: StoredEntry) => Promise<void>) {
    return withHistoryLock(this.dir, async () => {
      const entry = await loadEntry(this.dir, this.dirName);
      if (!entry) throw new Error(`Setup history entry ${this.id} is gone.`);
      if (entry.status !== 'open') {
        throw new Error(`Setup history entry ${this.id} is already closed.`);
      }
      await change(entry);
      await saveEntry(this.dir, this.dirName, entry);
    });
  }

  /** Keeps the file's current state once per entry. Capturing it again only adds owners, kinds and `next`. */
  async capture(path: string, options: SetupHistoryCapture = {}) {
    const canonical = await canonicalPath(path);
    const sealing = await sealingKey(this.dir);
    await this.update(entry =>
      captureFile(
        this.dir,
        { dirName: this.dirName, entry },
        canonical,
        options,
        sealing
      )
    );
  }

  /** A Keychain item is named, never its secret. Record one for every run relying on the item: rolling back the run
   * that created it then keeps it while another live run uses it. */
  async recordAction(action: SetupHistoryActionInput) {
    if (action.keychain) {
      keychainArgs(action.keychain);
      if (action.keychain.service !== DEFAULT_KEYCHAIN_ITEM.service) {
        throw new Error(
          `History records only items of the ${DEFAULT_KEYCHAIN_ITEM.service} service.`
        );
      }
    }
    await this.update(async entry => {
      entry.actions.push({
        kind: text(action.kind, 200),
        summary: text(action.summary, 4000),
        owners: [...(action.owners ?? [])],
        ...(action.keychain
          ? {
              keychain: {
                service: action.keychain.service,
                account: action.keychain.account,
                created: action.keychain.created,
              },
            }
          : {}),
      });
    });
  }

  /** Records what every file became. An entry that changed nothing and didn't fail is removed: null comes back. */
  async commit(error?: unknown): Promise<SetupHistoryEntry | null> {
    let closed: StoredEntry | null = null;
    await this.update(async entry => {
      await closeEntry(entry, error);
      closed = entry;
    });
    const entry = closed as StoredEntry | null;
    if (!entry) return null;
    const location = join(entriesDir(this.dir), this.dirName);
    if (!entry.files.length && !entry.actions.length && error === undefined) {
      await rm(location, { recursive: true, force: true });
      return null;
    }
    await removeUnusedBlobs(location, entry).catch(() => {});
    await pruneSetupHistory(this.dir).catch(() => {});
    return frozenEntry(entry);
  }
}
