import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rm, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { CODING_AGENTS } from './agents';
import { readFileOrNull, writeConfigFile } from './config-files';
import type { ChangeKind } from './types';

/**
 * Where the previous contents of a file go before setup overwrites it.
 *
 * - `sibling`: `<file>.bak`, replaced on every run (the CLI's long-standing behavior).
 * - `timestamped`: `<file>.<stamp>.bak` beside the file, the oldest pruned past `keep`.
 * - `directory`: the same stamped copies, kept under one directory instead of
 *   beside each file, so a host can hold every backup in its own state dir.
 */
export type BackupPolicy =
  | { strategy: 'none' }
  | { strategy: 'sibling' }
  | { strategy: 'timestamped'; keep?: number }
  | { strategy: 'directory'; dir: string; keep?: number };

export const DEFAULT_BACKUP_POLICY: BackupPolicy = { strategy: 'sibling' };

const DEFAULT_KEEP = 5;

/** `true`/`false` read as the CLI's `--backup` flag: sibling backups, or none. */
export function resolveBackupPolicy(
  backup: boolean | BackupPolicy | undefined
): BackupPolicy {
  if (backup === undefined || backup === true) return DEFAULT_BACKUP_POLICY;
  if (backup === false) return { strategy: 'none' };
  return backup;
}

// Milliseconds keep back-to-back runs from sharing (and overwriting) one backup.
function stamp(now: Date): string {
  return now.toISOString().replace(/[-:]/g, '');
}

// One flat name per source path, so backups of `a/config.json` and `b/config.json` can't collide.
function flatName(path: string): string {
  const digest = createHash('sha256').update(path).digest('hex').slice(0, 8);
  return `${basename(path)}.${digest}`;
}

/** Where `path`'s backup would land under `policy`, or null when the policy keeps none. */
export function backupPathFor(
  path: string,
  policy: BackupPolicy,
  now: Date = new Date()
): string | null {
  switch (policy.strategy) {
    case 'none':
      return null;
    case 'sibling':
      return `${path}.bak`;
    case 'timestamped':
      return `${path}.${stamp(now)}.bak`;
    case 'directory':
      return join(policy.dir, `${flatName(path)}.${stamp(now)}.bak`);
  }
}

async function pruneBackups(path: string, policy: BackupPolicy): Promise<void> {
  if (policy.strategy !== 'timestamped' && policy.strategy !== 'directory') {
    return;
  }
  const keep = Math.max(1, policy.keep ?? DEFAULT_KEEP);
  const dir = policy.strategy === 'directory' ? policy.dir : dirname(path);
  const prefix =
    policy.strategy === 'directory'
      ? `${flatName(path)}.`
      : `${basename(path)}.`;
  const stamped = /^\d{8}T\d{6}\.\d{3}Z\.bak$/;
  const entries = await readdir(dir).catch(() => [] as string[]);
  const backups = entries
    .filter(
      name => name.startsWith(prefix) && stamped.test(name.slice(prefix.length))
    )
    .sort();
  for (const name of backups.slice(0, Math.max(0, backups.length - keep))) {
    await unlink(join(dir, name)).catch(() => {});
  }
}

/**
 * Copies `path` to its backup location and returns that location. With a
 * `mode`, the copy is created with it (a secret-bearing config stays private
 * in its backup too).
 */
export async function createBackup(
  path: string,
  policy: BackupPolicy,
  mode?: number,
  now: Date = new Date()
): Promise<string | null> {
  const target = backupPathFor(path, policy, now);
  if (target === null) return null;
  // Sibling and timestamped backups sit beside a file that exists.
  if (policy.strategy === 'directory') {
    await mkdir(policy.dir, { recursive: true });
  }
  // Old config contents can contain credentials even if this change doesn't add one.
  await writeConfigFile(
    target,
    Uint8Array.from(await readFile(path)),
    mode ?? 0o600
  );
  await pruneBackups(path, policy);
  return target;
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** What one write did, with enough to undo it and to tell whether anyone changed the file since. */
export interface ReceiptEntry {
  path: string;
  label: string;
  owners: string[];
  kinds: ChangeKind[];
  action: 'created' | 'updated';
  /** Ids of the agents or clients the write was for. Missing in receipts from before it was recorded. */
  ownerIds?: string[];
  /** The write was a move onto AI Gateway Local (`planProxy`), and nothing else changed the file. */
  proxy?: true;
  backupPath?: string;
  beforeSha256?: string;
  afterSha256: string;
  mode?: number;
}

/**
 * The record of one apply: every file written, for which agents, and how to
 * put it back. Configured-or-not stays derived from the agents' own files; the
 * receipt answers what that can't (revert, uninstall, factory reset, and
 * whether a file changed after setup wrote it).
 */
export interface SetupReceipt {
  version: 1;
  id: string;
  createdAt: string;
  tool?: { name: string; version?: string };
  entries: ReceiptEntry[];
}

export function newReceipt(
  entries: ReceiptEntry[],
  tool?: SetupReceipt['tool'],
  now: Date = new Date()
): SetupReceipt {
  return {
    version: 1,
    id: randomUUID(),
    createdAt: now.toISOString(),
    ...(tool ? { tool } : {}),
    entries,
  };
}

/** Saves a receipt as `<dir>/<stamp>-<id>.json`, owner-only, and returns its path. */
export async function writeReceipt(
  dir: string,
  receipt: SetupReceipt
): Promise<string> {
  const path = join(
    dir,
    `${stamp(new Date(receipt.createdAt))}-${receipt.id}.json`
  );
  await writeConfigFile(path, `${JSON.stringify(receipt, null, 2)}\n`, 0o600);
  return path;
}

/** Every receipt saved under `dir`, oldest first. Unreadable files are skipped. */
export async function listReceipts(dir: string): Promise<SetupReceipt[]> {
  const names = (await readdir(dir).catch(() => [] as string[]))
    .filter(name => name.endsWith('.json'))
    .sort();
  const receipts: SetupReceipt[] = [];
  for (const name of names) {
    try {
      const parsed = JSON.parse(await readFile(join(dir, name), 'utf8'));
      if (parsed?.version === 1 && Array.isArray(parsed.entries)) {
        receipts.push(parsed as SetupReceipt);
      }
    } catch {
      // not a receipt
    }
  }
  return receipts;
}

export interface RevertResult {
  /** Files put back: deleted when setup created them, restored from backup when it updated them. */
  reverted: Array<{ path: string; action: 'deleted' | 'restored' }>;
  /** Files changed since setup wrote them; left alone unless `force`. */
  conflicts: string[];
  errors: Array<{ path: string; message: string }>;
  /**
   * Files of a move onto AI Gateway Local left alone, unchanged, because another file of the same agent's move is a
   * conflict or an error: a move is undone whole or not at all, so the agent never names a file that is gone.
   */
  held: string[];
}

/** The file as it was before `entry`'s write, from the backup that write made. */
async function backupOf(entry: ReceiptEntry): Promise<string> {
  if (!entry.backupPath) {
    throw new Error('no backup was kept for this file');
  }
  const backup = await readFileOrNull(entry.backupPath);
  if (backup === null) {
    throw new Error(`its backup ${entry.backupPath} is gone`);
  }
  // Sibling backups are replaced on every run: restore only the copy this write made.
  if (entry.beforeSha256 && sha256(backup) !== entry.beforeSha256) {
    throw new Error(
      `its backup ${entry.backupPath} was replaced by a later run`
    );
  }
  return backup;
}

/**
 * A file changed since `entry`'s write, with only that write's move put back by the agent it was for
 * (`ProxyFilesSupport.unmove`): its next text, null to delete it, or undefined when no agent can (an edit). Only a
 * move's write of gateway settings alone: key mode's, or one that also changed an MCP entry, is never undone this
 * way. Throws when the write's backup can't be read.
 */
async function unmoved(
  entry: ReceiptEntry,
  now: string
): Promise<string | null | undefined> {
  if (
    !entry.proxy ||
    entry.kinds.length !== 1 ||
    entry.kinds[0] !== 'gateway'
  ) {
    return undefined;
  }
  const agents = CODING_AGENTS.filter(agent =>
    entry.ownerIds
      ? entry.ownerIds.includes(agent.id)
      : entry.owners.includes(agent.displayName)
  );
  for (const agent of agents) {
    const proxy = agent.proxy;
    if (proxy?.kind !== 'files' || !proxy.unmove) continue;
    const before = entry.action === 'created' ? null : await backupOf(entry);
    const text = proxy.unmove(entry.path, before, now, entry.afterSha256);
    if (text !== undefined) return text;
  }
  return undefined;
}

/** What undoing one entry would do, worked out before anything is written. */
type RevertStep =
  | { entry: ReceiptEntry; do: 'revert'; backup: string | null }
  | { entry: ReceiptEntry; do: 'unmove'; text: string | null }
  | { entry: ReceiptEntry; do: 'conflict' }
  | { entry: ReceiptEntry; do: 'error'; message: string };

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** The agent a move's entry was for, so its files go back together. */
const moveOwner = (entry: ReceiptEntry) =>
  JSON.stringify(entry.ownerIds ?? entry.owners);

/**
 * Undoes a receipt, newest write first. A file whose contents no longer match
 * what setup wrote was edited since (by the person or the agent itself) and is
 * left alone unless `force` is set, except where a move onto AI Gateway Local
 * wrote it, gateway settings alone, for an agent that writes its own settings and
 * can put back only that move's change (`proxy.unmove`): that is written, keeping
 * the agent's edits. A move's files go back together: when one is a conflict or
 * an error, the others of the same agent's move stay as they are (`held`). An
 * updated file needs its backup.
 */
export async function revertReceipt(
  receipt: SetupReceipt,
  options: { force?: boolean; kinds?: ChangeKind[] } = {}
): Promise<RevertResult> {
  const result: RevertResult = {
    reverted: [],
    conflicts: [],
    errors: [],
    held: [],
  };
  const entries = receipt.entries.filter(
    entry =>
      !options.kinds || entry.kinds.some(kind => options.kinds!.includes(kind))
  );
  const steps: RevertStep[] = [];
  for (const entry of [...entries].reverse()) {
    try {
      // An entry is one whole-file write: undoing it undoes every kind it holds.
      const others = entry.kinds.filter(
        kind => options.kinds && !options.kinds.includes(kind)
      );
      if (others.length) {
        throw new Error(
          `the same write made ${others.join(' and ')} changes too: include them in kinds to revert it`
        );
      }
      const current = await readFileOrNull(entry.path);
      if (
        !options.force &&
        (current === null || sha256(current) !== entry.afterSha256)
      ) {
        const text =
          current === null ? undefined : await unmoved(entry, current);
        steps.push(
          text === undefined
            ? { entry, do: 'conflict' }
            : { entry, do: 'unmove', text }
        );
        continue;
      }
      // The backup is read now, before any file is written: one that is missing or replaced is an error that
      // holds the rest of a move, so its key file never goes while its settings stay.
      const backup = entry.action === 'created' ? null : await backupOf(entry);
      steps.push({ entry, do: 'revert', backup });
    } catch (error) {
      steps.push({ entry, do: 'error', message: messageOf(error) });
    }
  }
  const stuck = new Set(
    steps
      .filter(
        step =>
          step.entry.proxy && (step.do === 'conflict' || step.do === 'error')
      )
      .map(step => moveOwner(step.entry))
  );
  for (const step of steps) {
    const { entry } = step;
    if (step.do === 'conflict') {
      result.conflicts.push(entry.path);
      continue;
    }
    if (step.do === 'error') {
      result.errors.push({ path: entry.path, message: step.message });
      continue;
    }
    if (entry.proxy && stuck.has(moveOwner(entry))) {
      result.held.push(entry.path);
      continue;
    }
    try {
      if (step.do === 'unmove') {
        if (step.text === null) {
          await rm(entry.path, { force: true });
          result.reverted.push({ path: entry.path, action: 'deleted' });
        } else {
          await writeConfigFile(entry.path, step.text, entry.mode);
          result.reverted.push({ path: entry.path, action: 'restored' });
        }
        continue;
      }
      if (step.backup === null) {
        await rm(entry.path, { force: true });
        result.reverted.push({ path: entry.path, action: 'deleted' });
        continue;
      }
      await writeConfigFile(entry.path, step.backup, entry.mode);
      result.reverted.push({ path: entry.path, action: 'restored' });
    } catch (error) {
      result.errors.push({ path: entry.path, message: messageOf(error) });
    }
  }
  return result;
}
