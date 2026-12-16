import {
  lstat,
  readFile,
  readdir,
  readlink,
  realpath,
  rm,
  stat,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { DEFAULT_KEYCHAIN_ITEM } from '../keychain';
import { ensurePrivateDir, writeFileAtomic } from '../state';
import type { ChangeKind } from '../types';
import { sha256Hex } from './sealing';

/** A file's state. `link` is where its contents live when the path is a symlink. */
export type SetupHistorySnapshot =
  | { readonly exists: false; readonly link?: string }
  | {
      readonly exists: true;
      readonly sha256: string;
      readonly size: number;
      readonly mode: number;
      readonly link?: string;
    };

export interface SetupHistoryFile {
  readonly path: string;
  readonly label: string;
  readonly owners: readonly string[];
  readonly kinds: readonly ChangeKind[];
  readonly before: SetupHistorySnapshot & {
    readonly sealed?: 'keychain' | 'file';
  };
  /** Directories that didn't exist yet, outermost first. */
  readonly createdDirs?: readonly string[];
  /** The SHA-256 of what the writer meant to write, so a run that died midway can still be judged. */
  readonly intended?: string;
  readonly after?: SetupHistorySnapshot;
  readonly revertedBy?: string;
}

export interface SetupHistoryKeychainItem {
  readonly service: string;
  readonly account: string;
  /** The run added the item, rather than finding it already there. */
  readonly created: boolean;
}

export interface SetupHistoryAction {
  readonly kind: string;
  readonly summary: string;
  readonly owners: readonly string[];
  readonly keychain?: SetupHistoryKeychainItem;
  readonly revertedBy?: string;
}

export type SetupHistoryStatus = 'open' | 'complete' | 'failed' | 'interrupted';

export interface SetupHistoryEntry {
  readonly id: string;
  /** Assigned in order under the history's lock. `createdAt` is for display only. */
  readonly seq: number;
  readonly run: string;
  readonly createdAt: string;
  readonly completedAt?: string;
  readonly tool: { readonly name: string; readonly version?: string };
  readonly operation: string;
  readonly summary: string;
  readonly agents: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
  }>;
  readonly status: SetupHistoryStatus;
  readonly pid?: number;
  readonly error?: string;
  readonly rollbackOf?: readonly string[];
  readonly files: readonly SetupHistoryFile[];
  readonly actions: readonly SetupHistoryAction[];
}

type Writable<T> = T extends readonly (infer U)[]
  ? Writable<U>[]
  : T extends object
    ? { -readonly [K in keyof T]: Writable<T[K]> }
    : T;

export type StoredEntry = Writable<SetupHistoryEntry> & { version: 2 };
export type StoredFile = Writable<SetupHistoryFile>;
export type Snapshot = Writable<SetupHistorySnapshot>;
export interface LoadedEntry {
  /** The directory it was read from, the only place its copies are looked up. */
  dirName: string;
  entry: StoredEntry;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const DIR_NAME = /^\d{10}-[0-9a-f-]{36}$/;
const KINDS: readonly string[] = ['gateway', 'mcp', 'environment'];
const STATUSES: readonly string[] = [
  'open',
  'complete',
  'failed',
  'interrupted',
];
const KEYCHAIN_ACCOUNT = /^[A-Za-z0-9 ._-]+$/;

export const entryDirName = (seq: number, id: string) =>
  `${String(seq).padStart(10, '0')}-${id}`;

export const entriesDir = (dir: string) => join(dir, 'entries');

export const blobPath = (dir: string, dirName: string, sha256: string) =>
  join(entriesDir(dir), dirName, 'blobs', sha256);

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown, max = 4000): v is string =>
  typeof v === 'string' && v.length <= max;
const isTexts = (v: unknown) =>
  Array.isArray(v) && v.every(t => isText(t, 200));
const optional = (v: unknown, test: (v: unknown) => boolean) =>
  v === undefined || test(v);
const isCount = (v: unknown, max = Number.MAX_SAFE_INTEGER) =>
  Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max;
const isUuid = (v: unknown) => typeof v === 'string' && UUID.test(v);
const isIso = (v: unknown) =>
  typeof v === 'string' && ISO.test(v) && !Number.isNaN(Date.parse(v));

export const isNormalAbsolute = (v: unknown): v is string =>
  typeof v === 'string' &&
  !v.includes('\0') &&
  isAbsolute(v) &&
  resolve(v) === v;

function isSnapshot(v: unknown, kept: boolean): boolean {
  if (!isObject(v) || !optional(v.link, isNormalAbsolute)) return false;
  if (v.exists === false) return v.sealed === undefined;
  return (
    v.exists === true &&
    typeof v.sha256 === 'string' &&
    SHA256.test(v.sha256) &&
    isCount(v.size) &&
    isCount(v.mode, 0o777) &&
    (kept
      ? v.sealed === 'keychain' || v.sealed === 'file'
      : v.sealed === undefined)
  );
}

function isFile(v: unknown): boolean {
  return (
    isObject(v) &&
    isNormalAbsolute(v.path) &&
    isText(v.label) &&
    isTexts(v.owners) &&
    Array.isArray(v.kinds) &&
    v.kinds.every(kind => KINDS.includes(kind as string)) &&
    isSnapshot(v.before, true) &&
    optional(v.after, after => isSnapshot(after, false)) &&
    optional(v.intended, s => typeof s === 'string' && SHA256.test(s)) &&
    optional(v.revertedBy, isUuid) &&
    optional(
      v.createdDirs,
      dirs =>
        Array.isArray(dirs) &&
        dirs.every(
          d => isNormalAbsolute(d) && (v.path as string).startsWith(d + sep)
        )
    )
  );
}

function isAction(v: unknown): boolean {
  if (!isObject(v)) return false;
  const k = v.keychain;
  return (
    isText(v.kind, 200) &&
    isText(v.summary) &&
    isTexts(v.owners) &&
    optional(v.revertedBy, isUuid) &&
    optional(
      k,
      () =>
        isObject(k) &&
        k.service === DEFAULT_KEYCHAIN_ITEM.service &&
        typeof k.account === 'string' &&
        KEYCHAIN_ACCOUNT.test(k.account) &&
        typeof k.created === 'boolean'
    )
  );
}

/** Nothing read from disk is trusted: an entry must match its directory's name and the whole schema, or it's skipped. */
export function parseEntry(
  raw: string,
  dirName: string
): StoredEntry | undefined {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const valid =
    isObject(v) &&
    v.version === 2 &&
    isUuid(v.id) &&
    Number.isInteger(v.seq) &&
    (v.seq as number) > 0 &&
    dirName === entryDirName(v.seq as number, v.id as string) &&
    isText(v.run, 200) &&
    isIso(v.createdAt) &&
    optional(v.completedAt, isIso) &&
    isObject(v.tool) &&
    isText(v.tool.name, 200) &&
    optional(v.tool.version, t => isText(t, 200)) &&
    isText(v.operation, 200) &&
    isText(v.summary) &&
    Array.isArray(v.agents) &&
    v.agents.every(
      a => isObject(a) && isText(a.id, 200) && isText(a.name, 200)
    ) &&
    STATUSES.includes(v.status as string) &&
    optional(v.pid, p => isCount(p) && (p as number) > 0) &&
    optional(v.error, isText) &&
    optional(v.rollbackOf, isTexts) &&
    Array.isArray(v.files) &&
    v.files.every(isFile) &&
    new Set(v.files.map(f => (f as Json).path)).size === v.files.length &&
    Array.isArray(v.actions) &&
    v.actions.every(isAction);
  return valid ? (v as StoredEntry) : undefined;
}

export async function readEntries(
  dir: string
): Promise<{ entries: LoadedEntry[]; skipped: number }> {
  const names = await readdir(entriesDir(dir)).catch(() => [] as string[]);
  const entries: LoadedEntry[] = [];
  let skipped = 0;
  for (const dirName of names.filter(name => DIR_NAME.test(name))) {
    const entry = await loadEntry(dir, dirName);
    if (entry) entries.push({ dirName, entry });
    else skipped++;
  }
  return {
    entries: entries.sort((a, b) => a.entry.seq - b.entry.seq),
    skipped,
  };
}

export async function loadEntry(
  dir: string,
  dirName: string
): Promise<StoredEntry | undefined> {
  const raw = await readFile(
    join(entriesDir(dir), dirName, 'entry.json'),
    'utf8'
  ).catch(() => undefined);
  return raw === undefined ? undefined : parseEntry(raw, dirName);
}

export function saveEntry(
  dir: string,
  dirName: string,
  entry: StoredEntry
): Promise<void> {
  return writeFileAtomic(
    join(entriesDir(dir), dirName, 'entry.json'),
    `${JSON.stringify(entry, null, 2)}\n`
  );
}

export function frozenEntry(entry: StoredEntry): SetupHistoryEntry {
  const freeze = <T>(value: T): T => {
    if (value && typeof value === 'object') {
      for (const item of Object.values(value)) freeze(item);
      Object.freeze(value);
    }
    return value;
  };
  const { version: _version, ...rest } = structuredClone(entry);
  return freeze(rest);
}

/** One spelling per file: absolute, with `..` and symlinked directories resolved, but a symlink at the path kept. */
export async function canonicalPath(path: string): Promise<string> {
  const absolute = resolve(path);
  const rest = [basename(absolute)];
  for (let dir = dirname(absolute); ; dir = dirname(dir)) {
    try {
      return join(await realpath(dir), ...rest.reverse());
    } catch {
      if (dirname(dir) === dir) return absolute;
      rest.push(basename(dir));
    }
  }
}

export async function snapshot(
  path: string
): Promise<{ snap: Snapshot; data?: Buffer; missingDirs: string[] }> {
  let info = await lstat(path).catch(() => undefined);
  let file = path;
  let link: string | undefined;
  if (info?.isSymbolicLink()) {
    link = await realpath(path).catch(async () =>
      resolve(dirname(path), await readlink(path))
    );
    file = link;
    info = await stat(file).catch(() => undefined);
  }
  const linked = link ? { link } : {};
  if (!info) {
    const missingDirs: string[] = [];
    for (let dir = dirname(path); !link; dir = dirname(dir)) {
      if ((await lstat(dir).catch(() => undefined)) || dirname(dir) === dir) {
        break;
      }
      missingDirs.unshift(dir);
    }
    return { snap: { exists: false, ...linked }, missingDirs };
  }
  if (!info.isFile()) throw new Error(`${path} is not a regular file.`);
  const data = await readFile(file);
  return {
    snap: {
      exists: true,
      sha256: sha256Hex(data),
      size: data.length,
      mode: info.mode & 0o777,
      ...linked,
    },
    data,
    missingDirs: [],
  };
}

export function sameContent(a: Snapshot | undefined, b: Snapshot | undefined) {
  return (
    !!a &&
    !!b &&
    a.exists === b.exists &&
    a.link === b.link &&
    (!a.exists || (b.exists && a.sha256 === b.sha256))
  );
}

export function sameState(a: Snapshot | undefined, b: Snapshot | undefined) {
  return sameContent(a, b) && (!a?.exists || (b?.exists && a.mode === b.mode));
}

/** Every valid entry, newest first. Invalid ones are skipped, never acted on. */
export async function listSetupHistory(
  dir: string
): Promise<readonly SetupHistoryEntry[]> {
  if (!(await stat(dir).catch(() => undefined))) return [];
  await ensurePrivateDir(dir);
  const { entries } = await readEntries(dir);
  return entries.map(({ entry }) => frozenEntry(entry)).reverse();
}

export async function removeUnusedBlobs(location: string, entry: StoredEntry) {
  const used = new Set(
    entry.files.flatMap(file =>
      file.before.exists ? [file.before.sha256] : []
    )
  );
  for (const name of await readdir(join(location, 'blobs'))) {
    if (!used.has(name))
      await rm(join(location, 'blobs', name), { force: true });
  }
}
