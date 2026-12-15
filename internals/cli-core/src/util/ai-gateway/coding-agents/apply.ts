import { join } from 'node:path';
import type {
  CodingAgent,
  EnvExport,
  FileFormat,
  SessionMigrationContext,
  SessionMigrationPlan,
  SetupContext,
} from './types';
import {
  readFileOrNull,
  backupFile,
  ensureMode,
  writeConfigFile,
  upsertManagedBlock,
  isFile,
  isSymlink,
  MANAGED_BLOCK_START,
  MANAGED_BLOCK_END,
} from './config-files';
import { GATEWAY_ANTHROPIC_BASE_URL, KEY_PLACEHOLDER } from './gateway';
import { keychainLookup, readKeyFromKeychain } from './keychain';
import { LOCAL_TOKEN } from './local-proxy';

export type ChangeStatus = 'create' | 'update' | 'unchanged' | 'error';

export interface PlannedChange {
  path: string;
  label: string;
  format: FileFormat;
  owners: string[];
  current: string | null;
  next: string | null;
  status: ChangeStatus;
  error?: string;
  mode?: number;
  symlink?: boolean;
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

function envBlockBody(
  exports: EnvExport[],
  useKeychain: boolean | undefined,
  fish: boolean
): string {
  const lines = [MANAGED_SENTENCE];
  for (const e of exports) {
    const fromKeychain = useKeychain && !e.plain;
    if (fish) {
      lines.push(
        fromKeychain
          ? `set -gx ${e.name} ${keychainLookup({ fish: true })}`
          : `set -gx ${e.name} ${fishQuote(e.value)}`
      );
    } else if (fromKeychain) {
      lines.push(`export ${e.name}="${keychainLookup()}"`);
    } else {
      lines.push(`export ${e.name}=${shellQuote(e.value)}`);
    }
  }
  return lines.join('\n');
}

function preservedEnvLines(
  current: string | null,
  writtenNames: ReadonlySet<string>
): string[] {
  if (!current) return [];
  const start = current.indexOf(MANAGED_BLOCK_START);
  const end = current.indexOf(MANAGED_BLOCK_END);
  if (start === -1 || end === -1 || end <= start) return [];
  const kept: string[] = [];
  for (const line of current.slice(start, end).split('\n')) {
    const match = /^(?:export|set -gx) ([A-Za-z_][A-Za-z0-9_]*)[ =]/.exec(
      line.trim()
    );
    if (match && !writtenNames.has(match[1])) kept.push(line.trim());
  }
  return kept;
}

interface PendingChange {
  path: string;
  label: string;
  format: FileFormat;
  mode?: number;
  owner: string;
  transform(current: string | null): string | null;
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
  // the first. A Desktop 2.0 local token (`vgl_...`) is never a stored AI
  // Gateway key and must still be replaced.
  const pattern = `^${escaped[0]}([^\\s"'\\\\]+)${escaped.slice(1).join('\\1')}$`;
  const match = new RegExp(pattern).exec(current);
  return match !== null && !LOCAL_TOKEN.test(match[1]);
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
}): Promise<string | undefined> {
  const stored = readKeyFromKeychain();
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

export async function buildSetupPlan(
  agents: CodingAgent[],
  ctx: SetupContext,
  migrations: PlannedSessionMigration[] = []
): Promise<SetupPlan> {
  const pending: PendingChange[] = [];
  const envExports: EnvExport[] = [];
  const notes: AgentNotes[] = [];

  for (const agent of agents) {
    const plan = agent.buildPlan(ctx);
    for (const fc of plan.fileChanges) {
      pending.push({ ...fc, owner: agent.displayName });
    }
    for (const ee of plan.envExports) {
      if (!envExports.some(x => x.name === ee.name)) {
        envExports.push(ee);
      }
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

  let shellRcPath: string | undefined;
  if (
    envExports.length &&
    process.platform === 'win32' &&
    !ctx.shellRcOverride
  ) {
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
  } else if (envExports.length) {
    shellRcPath = detectShellRc(ctx.home, ctx.shellRcOverride);
    const body = envBlockBody(
      envExports,
      ctx.useKeychain,
      shellRcPath.endsWith('.fish')
    );
    const writtenNames = new Set(envExports.map(e => e.name));
    const writesSecret = !ctx.useKeychain && envExports.some(e => !e.plain);
    pending.push({
      path: shellRcPath,
      label: 'Shell environment',
      format: 'shell',
      ...(writesSecret ? { mode: 0o600 } : {}),
      owner: 'Environment',
      transform: current => {
        const preserved = preservedEnvLines(current, writtenNames);
        return upsertManagedBlock(
          current,
          preserved.length > 0 ? `${body}\n${preserved.join('\n')}` : body
        );
      },
    });
  }

  const byPath = new Map<
    string,
    {
      label: string;
      format: FileFormat;
      mode?: number;
      owners: string[];
      transforms: Array<(current: string | null) => string | null>;
    }
  >();
  for (const p of pending) {
    const entry = byPath.get(p.path) ?? {
      label: p.label,
      format: p.format,
      mode: p.mode,
      owners: [],
      transforms: [],
    };
    if (!entry.owners.includes(p.owner)) entry.owners.push(p.owner);
    if (p.mode !== undefined) {
      entry.mode =
        entry.mode === undefined ? p.mode : Math.min(entry.mode, p.mode);
    }
    entry.transforms.push(p.transform);
    byPath.set(p.path, entry);
  }

  const changes: PlannedChange[] = [];
  for (const [path, entry] of byPath) {
    const current = await readFileOrNull(path);
    const symlink = await isSymlink(path);
    let next: string | null = null;
    let status: ChangeStatus;
    let error: string | undefined;
    try {
      let acc: string | null = current;
      for (const transform of entry.transforms) {
        acc = transform(acc);
      }
      next = acc;
      if (acc === null) {
        if (current !== null) {
          throw new Error('a change would delete this file');
        }
        continue;
      }
      if (current === null) {
        status = 'create';
      } else if (
        acc === current ||
        (acc !== null &&
          normalizeManagedSentence(acc) ===
            normalizeManagedSentence(current)) ||
        (ctx.apiKey === KEY_PLACEHOLDER &&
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
      error = err instanceof Error ? err.message : String(err);
    }
    changes.push({
      path,
      label: entry.label,
      format: entry.format,
      mode: entry.mode,
      owners: entry.owners,
      current,
      next,
      status,
      error,
      symlink,
    });
  }

  return {
    changes,
    notes,
    envExports,
    shellRcPath,
    migrations,
  };
}

export interface ApplyResult {
  path: string;
  label: string;
  owners: string[];
  action: 'created' | 'updated';
  backupPath?: string;
}

// Repair modes drifted by the agent's own app; skip symlinks (chmod follows them).
export async function enforcePlanModes(plan: SetupPlan): Promise<void> {
  for (const change of plan.changes) {
    if (
      change.status === 'unchanged' &&
      change.mode !== undefined &&
      !change.symlink
    ) {
      await ensureMode(change.path, change.mode);
    }
  }
}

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
      backupPath = await backupFile(change.path, change.mode);
    }
    await writeConfigFile(change.path, change.next, change.mode);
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
