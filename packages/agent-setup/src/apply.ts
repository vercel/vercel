import { join } from 'node:path';
import type {
  ChangeKind,
  CodingAgent,
  EnvExport,
  FileChange,
  FileFormat,
  SessionMigrationContext,
  SessionMigrationPlan,
  SetupContext,
} from './types';
import {
  createBackup,
  newReceipt,
  resolveBackupPolicy,
  sha256,
  type BackupPolicy,
  type ReceiptEntry,
  type SetupReceipt,
} from './backups';
import {
  readFileOrNull,
  configWriteTarget,
  withinConfigRoot,
  ensureMode,
  writeConfigFile,
  upsertManagedBlock,
  removeManagedBlock,
  markedEnvBlocks,
  removeMarkedEnvBlocks,
  parseErrorMessage,
  isFile,
  isSymlink,
  MANAGED_BLOCK_START,
  MANAGED_BLOCK_END,
} from './config-files';
import { GATEWAY_ANTHROPIC_BASE_URL, KEY_PLACEHOLDER } from './gateway';
import { PlanConflictError, pendingWrites } from './plan-writes';
import { ProxyRefusalError } from './local-proxy';
import {
  DEFAULT_KEYCHAIN_ITEM,
  keychainCacheLine,
  keychainCacheRef,
  keychainItemOfCacheLine,
  keychainItemOfValue,
  keychainLookup,
  readKeyFromKeychain,
  type KeychainItem,
} from './keychain';

export type ChangeStatus = 'create' | 'update' | 'unchanged' | 'error';

export interface PlannedChange {
  path: string;
  label: string;
  format: FileFormat;
  owners: string[];
  kinds: ChangeKind[];
  current: string | null;
  next: string | null;
  status: ChangeStatus;
  error?: string;
  /** For an error a proxy plan refused with (`ProxyRefusalError`), its code. */
  errorCode?: string;
  mode?: number;
  /** Canonical containment is checked again before credential writes. */
  credentialRoot?: string;
  symlink?: boolean;
  /** Ids of the agents behind the change; the shell rc lists every agent whose variables it holds. */
  ownerIds?: string[];
  /** Every change to the file is part of a move onto AI Gateway Local (`planProxy`). */
  proxy?: boolean;
  /** The file's transforms in order, so apply can rerun them on newer contents. */
  transform?(current: string | null): string | null;
  /** Notes the file's changes made about its contents when planned. */
  notes?: string[];
}

export interface AgentNotes {
  id: string;
  displayName: string;
  notes: string[];
  actionRequired: boolean;
}

export interface PlannedSessionMigration extends SessionMigrationPlan {
  agentId: string;
  agent: string;
}

export interface SessionMigrationError {
  agentId: string;
  agent: string;
  message: string;
}

export interface SetupPlan {
  changes: PlannedChange[];
  notes: AgentNotes[];
  envExports: EnvExport[];
  shellRcPath?: string;
  migrations: PlannedSessionMigration[];
  /** Unchanged files are part of the preview contract, not just missing writes. */
  verifyUnchanged?: true;
}

export async function planSessionMigrations(
  agents: CodingAgent[],
  ctx: SessionMigrationContext
): Promise<PlannedSessionMigration[]> {
  const migrations: PlannedSessionMigration[] = [];

  for (const agent of agents) {
    if (!agent.sessionMigration) continue;
    const migration = await agent.sessionMigration.plan(ctx);
    if (migration && migration.itemCount > 0) {
      migrations.push({
        ...migration,
        agentId: agent.id,
        agent: agent.displayName,
      });
    }
  }

  return migrations;
}

export function detectShellRc(home: string, override?: string): string {
  if (override && override.trim()) return override;
  const shell = process.env.SHELL ?? '';
  if (shell.includes('fish')) {
    const xdg = process.env.XDG_CONFIG_HOME;
    const base = xdg && xdg.startsWith('/') ? xdg : join(home, '.config');
    return join(base, 'fish', 'config.fish');
  }
  if (shell.includes('zsh')) {
    // Honor ZDOTDIR, where zsh users relocate their rc files.
    const zdot = process.env.ZDOTDIR;
    return join(zdot && zdot.trim() ? zdot : home, '.zshrc');
  }
  if (shell.includes('bash')) {
    // macOS starts login shells, which read ~/.bash_profile, not ~/.bashrc.
    return join(
      home,
      process.platform === 'darwin' ? '.bash_profile' : '.bashrc'
    );
  }
  return join(home, '.profile');
}

// Pre-rename managed blocks carry the old command name; equal-modulo-sentence
// re-runs must stay "unchanged" or --yes would rotate keys for no reason.
const LEGACY_MANAGED_SENTENCE =
  '# Managed by `vercel ai-gateway coding-agents setup` — safe to remove this block.';
const MANAGED_SENTENCE =
  '# Managed by `vercel ai-gateway setup` — safe to remove this block.';

function normalizeManagedSentence(text: string): string {
  return text.split(LEGACY_MANAGED_SENTENCE).join(MANAGED_SENTENCE);
}

function shellQuote(value: string): string {
  return `'${value.split("'").join("'\\''")}'`;
}

function fishQuote(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/** A line of the managed block: a variable holding a Keychain item's key, or any other line, kept as written. */
type BlockLine =
  | { name: string; item: KeychainItem }
  | { name: string; line: string };

function exportLines(
  exports: EnvExport[],
  ctx: SetupContext,
  fish: boolean
): BlockLine[] {
  return exports.map(e =>
    ctx.useKeychain && !e.plain
      ? { name: e.name, item: ctx.keychain ?? DEFAULT_KEYCHAIN_ITEM }
      : {
          name: e.name,
          line: fish
            ? `set -gx ${e.name} ${fishQuote(e.value)}`
            : `export ${e.name}=${shellQuote(e.value)}`,
        }
  );
}

/** The block's body. With cached reads each item is read once (keychainCacheLine), before the variables that copy it. */
function envBlockBody(
  lines: BlockLine[],
  fish: boolean,
  cached: boolean | undefined
): string {
  const items = cached ? lines.flatMap(l => ('item' in l ? [l.item] : [])) : [];
  const unique = items.filter(
    (item, i) =>
      items.findIndex(
        other =>
          other.service === item.service && other.account === item.account
      ) === i
  );
  const value = (item: KeychainItem) =>
    cached
      ? keychainCacheRef({ fish, item })
      : fish
        ? keychainLookup({ fish, item })
        : `"${keychainLookup({ item })}"`;
  return [
    MANAGED_SENTENCE,
    ...unique.map(item => keychainCacheLine({ fish, item })),
    ...lines.map(l =>
      'item' in l
        ? fish
          ? `set -gx ${l.name} ${value(l.item)}`
          : `export ${l.name}=${value(l.item)}`
        : l.line
    ),
  ].join('\n');
}

/** The variables the managed block exports, each as a line: the Keychain item it reads, when it's one of `items` or
 * one the block's own cache lines read. */
function managedEnvLines(
  current: string | null,
  items: KeychainItem[]
): BlockLine[] {
  if (!current) return [];
  const start = current.indexOf(MANAGED_BLOCK_START);
  const end = current.indexOf(MANAGED_BLOCK_END);
  if (start === -1 || end === -1 || end <= start) return [];
  const known = [...items];
  const lines: BlockLine[] = [];
  for (const line of current.slice(start, end).split('\n')) {
    const cached = keychainItemOfCacheLine(line.trim());
    if (cached) known.push(cached);
    const match =
      /^(?:export ([A-Za-z_][A-Za-z0-9_]*)=|set -gx ([A-Za-z_][A-Za-z0-9_]*) )(.*)$/.exec(
        line.trim()
      );
    if (!match) continue;
    const name = match[1] ?? match[2];
    const item = keychainItemOfValue(match[3].trim(), known);
    lines.push(item ? { name, item } : { name, line: line.trim() });
  }
  return lines;
}

/**
 * A failed change's reason, for the plan. The package's own errors are one plain line; a parser's error that reached
 * here unwrapped (multi-line, with an excerpt of the file) is reduced to where it failed.
 */
function changeErrorMessage(format: FileFormat, err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const parser =
    err instanceof SyntaxError ||
    (err as { name?: unknown })?.name === 'YAMLException' ||
    message.includes('\n');
  if (!parser) return message;
  const kind = format === 'toml' ? 'TOML' : format === 'yaml' ? 'YAML' : 'JSON';
  return parseErrorMessage(kind, err);
}

/** A file change with the agent (or MCP client) it is for. */
export interface OwnedFileChange extends FileChange {
  owner: string;
  credentialRoot?: string;
  /** Ids of the agents behind the change. */
  ownerIds?: string[];
  /** Part of a move onto AI Gateway Local (`planProxy`), recorded on the receipt entry. */
  proxy?: boolean;
}

/**
 * True when `current` is exactly `templated` with every KEY_PLACEHOLDER
 * replaced by one consistent concrete secret. When the key is unknown (no
 * --key), plans are built with the placeholder — reading the stored key as
 * drift would make every re-run look unconfigured and mint a fresh key.
 */
function matchesWithStoredKey(current: string, templated: string): boolean {
  const parts = templated.split(KEY_PLACEHOLDER);
  if (parts.length < 2) {
    return false;
  }
  const escaped = parts.map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  // Keys never contain whitespace, quotes, or backslashes, so this can't
  // swallow surrounding syntax; the backreference pins later occurrences to
  // the first.
  const pattern = `^${escaped[0]}([^\\s"'\\\\]+)${escaped.slice(1).join('\\1')}$`;
  return new RegExp(pattern).test(current);
}

// Whether the agents' own files already point at the gateway, independent of
// whether this run would rewrite them (model lists drift with the leaderboard).
export async function configsPointAtGateway(
  agents: CodingAgent[],
  ctx: SetupContext
): Promise<boolean> {
  const markers = [MANAGED_BLOCK_START, GATEWAY_ANTHROPIC_BASE_URL];
  const override = ctx.baseUrlOverride?.trim();
  if (override) {
    markers.push(override);
  }
  const paths = new Set<string>([detectShellRc(ctx.home, ctx.shellRcOverride)]);
  for (const agent of agents) {
    paths.add(agent.configPath(ctx));
  }
  for (const path of paths) {
    // Some agents' configPath is a directory (env-only agents); their marker
    // lives in the shell rc, which is checked alongside.
    if (!(await isFile(path))) {
      continue;
    }
    const current = await readFileOrNull(path);
    if (current && markers.some(m => current.includes(m))) {
      return true;
    }
  }
  return false;
}

const MANAGED_KEY =
  /^(?:export|set -gx) [A-Z0-9_]+[= ]'?"?(vck_[A-Za-z0-9_-]+)/m;

// The key a previous run already stored, so a re-run refreshing model lists
// reuses it instead of minting a second key and orphaning the first.
export async function recoverStoredKey(ctx: {
  home: string;
  shellRcOverride?: string;
  keychain?: KeychainItem;
}): Promise<string | undefined> {
  const stored = readKeyFromKeychain(ctx.keychain);
  if (stored) {
    return stored;
  }
  const rc = await readFileOrNull(detectShellRc(ctx.home, ctx.shellRcOverride));
  if (!rc) {
    return undefined;
  }
  const start = rc.indexOf(MANAGED_BLOCK_START);
  const end = rc.indexOf(MANAGED_BLOCK_END);
  if (start === -1 || end <= start) {
    return undefined;
  }
  return rc.slice(start, end).match(MANAGED_KEY)?.[1];
}

export interface BuildSetupPlanOptions {
  /**
   * More file changes to fold into the same plan, such as MCP server entries
   * (see `mcpFileChanges`). Changes to a file the agents also touch compose
   * with theirs, so one write carries both.
   */
  extraChanges?: OwnedFileChange[];
}

export async function buildSetupPlan(
  agents: CodingAgent[],
  ctx: SetupContext,
  migrations: PlannedSessionMigration[] = [],
  options: BuildSetupPlanOptions = {}
): Promise<SetupPlan> {
  const pending: OwnedFileChange[] = [];
  const envExports: EnvExport[] = [];
  const retiredEnv = new Set<string>();
  const envOwners: string[] = [];
  const notes: AgentNotes[] = [];

  for (const agent of agents) {
    const plan = agent.buildPlan(ctx);
    for (const fc of plan.fileChanges) {
      pending.push({ ...fc, owner: agent.displayName, ownerIds: [agent.id] });
    }
    for (const ee of plan.envExports) {
      if (!envExports.some(x => x.name === ee.name)) {
        envExports.push(ee);
      }
    }
    for (const name of plan.retiredEnv ?? []) retiredEnv.add(name);
    if (plan.envExports.length || plan.retiredEnv?.length) {
      envOwners.push(agent.id);
    }
    if (plan.notes.length) {
      notes.push({
        id: agent.id,
        displayName: agent.displayName,
        notes: plan.notes,
        actionRequired: plan.actionRequired ?? false,
      });
    }
  }
  pending.push(...(options.extraChanges ?? []));

  let shellRcPath: string | undefined;
  const writtenNames = new Set(envExports.map(e => e.name));
  for (const name of writtenNames) retiredEnv.delete(name);
  const noShellRc = process.platform === 'win32' && !ctx.shellRcOverride;
  if (envExports.length && noShellRc) {
    // There is no shell rc to manage on Windows; tell the user what to set.
    notes.push({
      id: 'environment',
      displayName: 'Environment',
      actionRequired: false,
      notes: [
        `Automatic shell setup is not supported on Windows. Set ${envExports
          .map(e => e.name)
          .join(', ')} to your API key in your environment.`,
      ],
    });
  } else if (!noShellRc && (envExports.length || retiredEnv.size)) {
    const rcPath = detectShellRc(ctx.home, ctx.shellRcOverride);
    const fish = rcPath.endsWith('.fish');
    const items = [
      DEFAULT_KEYCHAIN_ITEM,
      ...(ctx.keychain ? [ctx.keychain] : []),
    ];
    const legacy = ctx.legacyEnvBlocks ?? [];
    // Lines this run writes are replaced and retired ones taken out; the rest of the block is carried forward.
    const replaced = new Set([...writtenNames, ...retiredEnv]);
    const holdsRetired = (text: string | null) =>
      managedEnvLines(text, items).some(({ name }) => retiredEnv.has(name)) ||
      markedEnvBlocks(text, legacy).some(({ exports }) =>
        exports.some(name => retiredEnv.has(name))
      );
    // With nothing to export, the rc is only planned when it still holds a retired variable.
    if (envExports.length || holdsRetired(await readFileOrNull(rcPath))) {
      shellRcPath = rcPath;
      const written = exportLines(envExports, ctx, fish);
      const writesSecret = !ctx.useKeychain && envExports.some(e => !e.plain);
      pending.push({
        path: rcPath,
        label: 'Shell environment',
        format: 'shell',
        ...(writesSecret ? { mode: 0o600 } : {}),
        kind: 'environment',
        owner: 'Environment',
        ownerIds: envOwners,
        transform: current => {
          if (current === null && !written.length) return null;
          const text =
            current === null
              ? current
              : removeMarkedEnvBlocks(current, legacy, replaced);
          const lines = [
            ...written,
            ...managedEnvLines(text, items).filter(
              ({ name }) => !replaced.has(name)
            ),
          ];
          if (lines.length) {
            return upsertManagedBlock(
              text,
              envBlockBody(
                lines,
                fish,
                ctx.useKeychain && ctx.cachedKeychainReads
              )
            );
          }
          return text === null ? null : removeManagedBlock(text);
        },
      });
    }
  }

  const changes = await planChanges(pending, {
    apiKey: ctx.apiKey,
    home: ctx.home,
  });
  return {
    changes,
    notes: withChangeNotes(notes, changes, pending),
    envExports,
    shellRcPath,
    migrations,
  };
}

/**
 * `notes` with the notes planned changes made about their files' contents
 * (`PlannedChange.notes`), under each agent or client the change is for,
 * named as in `pending`.
 */
export function withChangeNotes(
  notes: AgentNotes[],
  changes: PlannedChange[],
  pending: OwnedFileChange[]
): AgentNotes[] {
  const out = notes.map(entry => ({ ...entry, notes: [...entry.notes] }));
  for (const change of changes) {
    for (const id of change.notes?.length ? (change.ownerIds ?? []) : []) {
      let entry = out.find(n => n.id === id);
      if (!entry) {
        entry = {
          id,
          displayName: pending.find(p => p.ownerIds?.includes(id))?.owner ?? id,
          notes: [],
          actionRequired: false,
        };
        out.push(entry);
      }
      for (const note of change.notes ?? []) {
        if (!entry.notes.includes(note)) entry.notes.push(note);
      }
    }
  }
  return out;
}

/**
 * Groups changes by file, runs each file's transforms in order against its
 * current contents, and classifies the result. Reads files; writes nothing.
 */
export async function planChanges(
  pending: OwnedFileChange[],
  opts: { apiKey?: string; home?: string } = {}
): Promise<PlannedChange[]> {
  const byPath = new Map<
    string,
    {
      label: string;
      format: FileFormat;
      mode?: number;
      credentialRoot?: string;
      owners: string[];
      ownerIds: string[];
      kinds: ChangeKind[];
      transforms: Array<(current: string | null) => string | null>;
      notes: Array<(current: string | null) => string[]>;
      proxy: boolean;
    }
  >();
  for (const p of pending) {
    const entry = byPath.get(p.path) ?? {
      label: p.label,
      format: p.format,
      mode: p.mode,
      owners: [],
      ownerIds: [],
      kinds: [],
      transforms: [],
      notes: [],
      proxy: true,
    };
    // A file is a move's only when every change to it is.
    entry.proxy &&= p.proxy === true;
    if (!entry.owners.includes(p.owner)) entry.owners.push(p.owner);
    for (const id of p.ownerIds ?? []) {
      if (!entry.ownerIds.includes(id)) entry.ownerIds.push(id);
    }
    const kind = p.kind ?? 'gateway';
    if (!entry.kinds.includes(kind)) entry.kinds.push(kind);
    if (p.mode !== undefined) {
      entry.mode =
        entry.mode === undefined ? p.mode : Math.min(entry.mode, p.mode);
    }
    entry.credentialRoot ??= p.credentialRoot;
    entry.transforms.push(p.transform);
    if (p.notes) entry.notes.push(p.notes);
    byPath.set(p.path, entry);
  }

  const changes: PlannedChange[] = [];
  for (const [path, entry] of byPath) {
    const root = entry.credentialRoot ?? opts.home;
    // An explicit override outside home is legitimate. Still refuse a
    // symlink at the credential file itself and never escape a root in home.
    const credentialRoot =
      root && withinConfigRoot(root, path) ? root : undefined;
    if (entry.mode !== undefined) {
      await configWriteTarget(path, entry.mode, credentialRoot);
    }
    const current = await readFileOrNull(path);
    const symlink = await isSymlink(path);
    let next: string | null = null;
    let status: ChangeStatus;
    let error: string | undefined;
    let errorCode: string | undefined;
    const notes: string[] = [];
    try {
      for (const note of entry.notes) {
        for (const line of note(current)) {
          if (!notes.includes(line)) notes.push(line);
        }
      }
      let acc: string | null = current;
      for (const transform of entry.transforms) {
        acc = transform(acc);
      }
      next = acc;
      if (acc === null) {
        if (current !== null) {
          throw new Error('a change would delete this file');
        }
        status = 'unchanged';
      } else if (current === null) {
        status = 'create';
      } else if (
        acc === current ||
        (acc !== null &&
          normalizeManagedSentence(acc) ===
            normalizeManagedSentence(current)) ||
        (opts.apiKey === KEY_PLACEHOLDER &&
          acc !== null &&
          matchesWithStoredKey(
            normalizeManagedSentence(current),
            normalizeManagedSentence(acc)
          ))
      ) {
        status = 'unchanged';
      } else {
        status = 'update';
      }
    } catch (err) {
      status = 'error';
      error = changeErrorMessage(entry.format, err);
      if (err instanceof ProxyRefusalError) errorCode = err.code;
    }
    changes.push({
      path,
      label: entry.label,
      format: entry.format,
      mode: entry.mode,
      ...(credentialRoot && entry.mode !== undefined ? { credentialRoot } : {}),
      owners: entry.owners,
      ownerIds: entry.ownerIds,
      ...(entry.proxy ? { proxy: true } : {}),
      kinds: entry.kinds,
      current,
      next,
      status,
      error,
      ...(errorCode ? { errorCode } : {}),
      symlink,
      ...(notes.length ? { notes } : {}),
      transform: current =>
        entry.transforms.reduce<string | null>((acc, t) => t(acc), current),
    });
  }
  return changes;
}

export { PlanConflictError };

export interface ApplyResult {
  path: string;
  label: string;
  owners: string[];
  action: 'created' | 'updated';
  backupPath?: string;
}

// Repair modes that drifted, without following a link that appeared since preview.
export async function enforcePlanModes(plan: SetupPlan): Promise<void> {
  for (const change of plan.changes) {
    if (
      change.status === 'unchanged' &&
      change.mode !== undefined &&
      !change.symlink
    ) {
      await ensureMode(change.path, change.mode, change.credentialRoot);
    }
  }
}

/** A write failed partway; `results` and `receipt` cover the files written before it. */
export class ApplyError extends Error {
  readonly cause: unknown;
  readonly results: ApplyResult[];
  readonly receipt: SetupReceipt;
  constructor(cause: unknown, results: ApplyResult[], receipt: SetupReceipt) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'ApplyError';
    this.cause = cause;
    this.results = results;
    this.receipt = receipt;
  }
}

export interface ApplyOptions {
  /** `true` (the default) keeps `<file>.bak`; `false` keeps none; or a policy. */
  backup?: boolean | BackupPolicy;
  /** Who applied it, recorded on the receipt. */
  tool?: SetupReceipt['tool'];
  /** Write over files that changed since planning instead of refusing. */
  overwriteConflicts?: boolean;
}

/**
 * Writes the plan's creates and updates, backing up each existing file first,
 * and returns what it did with a receipt that can undo it. A file that changed
 * since the plan was made is rerun on its new contents and written only if
 * that makes the same edit the plan showed. Otherwise nothing is written.
 */
export async function applySetupPlan(
  plan: SetupPlan,
  options: ApplyOptions = {}
): Promise<{ results: ApplyResult[]; receipt: SetupReceipt }> {
  const policy = resolveBackupPolicy(options.backup);
  const { pending, unreadable } = await pendingWrites(
    plan,
    options.overwriteConflicts
  );
  if (unreadable.length) throw unreadable[0].error;
  const results: ApplyResult[] = [];
  const entries: ReceiptEntry[] = [];
  await enforcePlanModes(plan);
  try {
    for (const { change, before, next } of pending) {
      let backupPath: string | undefined;
      if (before !== null) {
        await configWriteTarget(
          change.path,
          change.mode,
          change.credentialRoot
        );
        backupPath =
          (await createBackup(change.path, policy, change.mode)) ?? undefined;
      }
      await writeConfigFile(
        change.path,
        next,
        change.mode,
        change.credentialRoot
      );
      const action = before === null ? 'created' : 'updated';
      results.push({
        path: change.path,
        label: change.label,
        owners: change.owners,
        action,
        backupPath,
      });
      entries.push({
        path: change.path,
        label: change.label,
        owners: change.owners,
        ...(change.ownerIds?.length ? { ownerIds: change.ownerIds } : {}),
        ...(change.proxy ? { proxy: true as const } : {}),
        kinds: change.kinds,
        action,
        backupPath,
        ...(before !== null ? { beforeSha256: sha256(before) } : {}),
        afterSha256: sha256(next),
        mode: change.mode,
      });
    }
  } catch (error) {
    throw new ApplyError(error, results, newReceipt(entries, options.tool));
  }
  return { results, receipt: newReceipt(entries, options.tool) };
}

/**
 * The CLI's apply, unchanged: writes the plan's creates and updates, with a
 * `<file>.bak` backup of each existing file when `backup` is set. It does no
 * conflict check and keeps no receipt (see `applySetupPlan` for those).
 */
export async function applyPlan(
  plan: SetupPlan,
  options: { backup: boolean }
): Promise<ApplyResult[]> {
  const results: ApplyResult[] = [];
  await enforcePlanModes(plan);
  for (const change of plan.changes) {
    if (
      (change.status !== 'create' && change.status !== 'update') ||
      change.next === null
    ) {
      continue;
    }
    let backupPath: string | undefined;
    if (options.backup && change.current !== null) {
      await configWriteTarget(change.path, change.mode, change.credentialRoot);
      backupPath =
        (await createBackup(
          change.path,
          { strategy: 'sibling' },
          change.mode
        )) ?? undefined;
    }
    await writeConfigFile(
      change.path,
      change.next,
      change.mode,
      change.credentialRoot
    );
    results.push({
      path: change.path,
      label: change.label,
      owners: change.owners,
      action: change.status === 'create' ? 'created' : 'updated',
      backupPath,
    });
  }
  return results;
}

export interface AppliedSessionMigration {
  agentId: string;
  agent: string;
  label: string;
  copied: number;
  skipped: number;
}

export interface SessionMigrationApplyResult {
  results: AppliedSessionMigration[];
  errors: SessionMigrationError[];
}

export async function applySessionMigrations(
  plan: SetupPlan
): Promise<SessionMigrationApplyResult> {
  const results: AppliedSessionMigration[] = [];
  const errors: SessionMigrationError[] = [];

  for (const migration of plan.migrations) {
    try {
      const result = await migration.apply();
      const { errors: copyErrors = [], ...counts } = result;
      results.push({
        agentId: migration.agentId,
        agent: migration.agent,
        label: migration.label,
        ...counts,
      });
      errors.push(
        ...copyErrors.map(message => ({
          agentId: migration.agentId,
          agent: migration.agent,
          message,
        }))
      );
    } catch (error) {
      errors.push({
        agentId: migration.agentId,
        agent: migration.agent,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return { results, errors };
}
