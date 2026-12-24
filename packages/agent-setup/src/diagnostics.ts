import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import * as os from 'node:os';
import { sep } from 'node:path';
import { CODING_AGENTS } from './agents';
import { detectShellRc } from './apply';
import {
  MANAGED_BLOCK_END,
  MANAGED_BLOCK_START,
  markedEnvBlocks,
} from './config-files';
import { KEY_PLACEHOLDER } from './gateway';
import { listSetupHistory } from './history/entries';
import { listSetupRuns } from './history/runs';
import { DEFAULT_KEYCHAIN_ITEM, type KeychainItem } from './keychain';
import { keychainAccess } from './keychain-access';
import { discoverGatewayKeys } from './keys';
import { readSetupLogs, setupLogDir } from './log';
import { scrubSecretText, scrubSecretValues } from './secrets';
import { setupHistoryDir } from './state';
import type { CodingAgent } from './types';

export interface SetupDiagnosticsOptions {
  home: string;
  /** Every agent the package knows by default, experimental ones included. */
  agents?: CodingAgent[];
  historyDir?: string;
  logDir?: string;
  description?: string;
  /** The host's own facts (its version, the account). Included as given, then scrubbed. */
  host?: Record<string, unknown>;
  /** More secrets to mask wherever they appear, such as the key in use. */
  secrets?: string[];
  env?: NodeJS.ProcessEnv;
  shellRcOverride?: string;
  baseUrlOverride?: string;
  legacyEnvBlocks?: string[];
  keychainItems?: KeychainItem[];
  maxLogLines?: number;
  /** Adds the computer's name, the account's name, home, PATH, uptime, hardware, locale and time zone. */
  includePersonalDetails?: boolean;
}

export interface SetupDiagnosticsReport {
  version: 1;
  id: string;
  generatedAt: string;
  description?: string;
  host?: Record<string, unknown>;
  machine: Record<string, unknown>;
  agents: Array<Record<string, unknown>>;
  shell: Record<string, unknown>;
  keychain: Record<string, unknown>;
  history: Array<Record<string, unknown>>;
  logs: string[];
  problems: string[];
}

const PLATFORMS: Record<string, string> = {
  darwin: 'macOS',
  win32: 'Windows',
  linux: 'Linux',
};

function run(command: string, args: string[]): Promise<string | undefined> {
  return new Promise(done => {
    execFile(
      command,
      args,
      { encoding: 'utf8', timeout: 5_000 },
      (error, stdout) => done(error ? undefined : stdout.trim())
    );
  });
}

const tilde = (home: string, path: string) =>
  path === home || path.startsWith(home + sep)
    ? `~${path.slice(home.length)}`
    : path;

const NAME_CHAR = '[\\p{L}\\p{N}\\p{M}_-]';

/** Replaces the home directory with ~ wherever a path to it ends, with either separator, plain or JSON-escaped. */
async function withoutHome(home: string) {
  const forms = [
    ...new Set(
      [home, await realpath(home).catch(() => home)].map(path =>
        path
          .split(/[\\/]+/)
          .filter((part, i) => part || i === 0)
          .map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
          .join('[\\\\/]+')
      )
    ),
  ]
    .filter(form => !/^(?:[A-Za-z]:)?$/.test(form))
    .sort((a, b) => b.length - a.length);
  const pattern = new RegExp(
    `(?:${forms.join('|')})(?!${NAME_CHAR}|\\.${NAME_CHAR})`,
    process.platform === 'win32' ? 'giu' : 'gu'
  );
  const strip = (text: string) =>
    forms.length ? text.replace(pattern, '~') : text;
  const visit = (value: unknown): unknown => {
    if (typeof value === 'string') return strip(value);
    if (Array.isArray(value)) return value.map(visit);
    if (value === null || typeof value !== 'object' || value instanceof Date) {
      return value;
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [strip(key), visit(entry)])
    );
  };
  return visit;
}

async function fileFacts(path: string) {
  try {
    const info = await stat(path);
    if (!info.isFile()) return { exists: true, kind: 'directory' };
    return {
      exists: true,
      kind: 'file',
      size: info.size,
      modifiedAt: info.mtime.toISOString(),
      mode: (info.mode & 0o777).toString(8).padStart(4, '0'),
    };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? { exists: false }
      : { exists: true, unreadable: (error as NodeJS.ErrnoException).code };
  }
}

async function machine(
  options: SetupDiagnosticsOptions,
  env: NodeJS.ProcessEnv
) {
  const facts: Record<string, unknown> = {
    platform: process.platform,
    osRelease: os.release(),
    arch: os.arch(),
    runtime: process.versions.bun
      ? `bun ${process.versions.bun}`
      : `node ${process.versions.node}`,
    shell: env.SHELL?.split('/').pop(),
  };
  if (process.platform === 'darwin') {
    facts.macOSVersion = await run('/usr/bin/sw_vers', ['-productVersion']);
  }
  if (!options.includePersonalDetails) return facts;
  let user: string | undefined;
  try {
    user = os.userInfo().username;
  } catch {}
  const resolved = Intl.DateTimeFormat().resolvedOptions();
  return {
    ...facts,
    hostname: os.hostname(),
    user,
    home: options.home,
    path: (env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':'),
    uptimeHours: Math.round(os.uptime() / 360) / 10,
    cpu: os.cpus()[0]?.model,
    memoryGB: Math.round(os.totalmem() / 1e8) / 10,
    locale: resolved.locale,
    timeZone: resolved.timeZone,
  };
}

function gatewayMarkers(options: SetupDiagnosticsOptions) {
  const override = options.baseUrlOverride?.trim();
  return ['ai-gateway.vercel.sh', ...(override ? [override] : [])];
}

async function pointsAtGateway(path: string, markers: string[]) {
  const text = await readFile(path, 'utf8').catch(() => '');
  return markers.some(marker => text.includes(marker));
}

/** An agent counts as pointing at the gateway only by its own config: the shared shell block is reported apart. */
async function agentFacts(options: SetupDiagnosticsOptions) {
  const { home } = options;
  const ctx = { apiKey: KEY_PLACEHOLDER, home, useKeychain: true };
  const markers = gatewayMarkers(options);
  return Promise.all(
    (options.agents ?? CODING_AGENTS).map(async agent => {
      const facts: Record<string, unknown> = {
        id: agent.id,
        name: agent.displayName,
      };
      try {
        facts.detected = await agent.detect(home);
        const path = agent.configPath(ctx);
        facts.configPath = tilde(home, path);
        facts.config = await fileFacts(path);
        facts.pointsAtGateway = await pointsAtGateway(path, markers);
      } catch (error) {
        facts.problem = (error as Error).message;
      }
      return facts;
    })
  );
}

async function shellFacts(options: SetupDiagnosticsOptions) {
  const path = detectShellRc(options.home, options.shellRcOverride);
  const facts: Record<string, unknown> = {
    path: tilde(options.home, path),
    ...(await fileFacts(path)),
  };
  const text = await readFile(path, 'utf8').catch(() => null);
  if (text === null) return facts;
  const start = text.indexOf(MANAGED_BLOCK_START);
  const end = text.indexOf(MANAGED_BLOCK_END);
  facts.managedBlock =
    start !== -1 && end > start
      ? text.slice(start, end + MANAGED_BLOCK_END.length)
      : null;
  facts.pointsAtGateway = await pointsAtGateway(path, gatewayMarkers(options));
  facts.otherEnvBlocks = markedEnvBlocks(text, options.legacyEnvBlocks ?? []);
  return facts;
}

async function keychainFacts(
  options: SetupDiagnosticsOptions,
  env: NodeJS.ProcessEnv
) {
  const access = keychainAccess();
  const items = [DEFAULT_KEYCHAIN_ITEM, ...(options.keychainItems ?? [])];
  const facts: Record<string, unknown> = { available: access !== undefined };
  if (access) {
    facts.items = await Promise.all(
      items.map(async item => ({ ...item, exists: await access.exists(item) }))
    );
  }
  const keys = await discoverGatewayKeys({
    home: options.home,
    env,
    shellRcOverride: options.shellRcOverride,
    keychainItems: options.keychainItems,
  });
  facts.gatewayKeys = keys.map(key => ({
    ...key,
    sources: key.sources.map(source =>
      source.kind === 'shell'
        ? { ...source, path: tilde(options.home, source.path) }
        : source
    ),
  }));
  return facts;
}

async function historyFacts(options: SetupDiagnosticsOptions) {
  const dir = options.historyDir ?? setupHistoryDir(options.home);
  const entries = new Map((await listSetupHistory(dir)).map(e => [e.id, e]));
  return (await listSetupRuns(dir)).slice(0, 25).map(run => ({
    id: run.id,
    kind: run.kind,
    status: run.status,
    startedAt: run.startedAt,
    summary: run.summary,
    tool: run.tool,
    agents: run.agents.map(agent => agent.id),
    entries: run.entries.map(id => {
      const entry = entries.get(id)!;
      return {
        operation: entry.operation,
        status: entry.status,
        error: entry.error,
        files: entry.files.map(file => ({
          path: tilde(options.home, file.path),
          kinds: file.kinds,
          before: file.before.exists ? 'existed' : 'absent',
          after: file.after
            ? file.after.exists
              ? 'exists'
              : 'absent'
            : 'unknown',
          sealedWith: file.before.sealed,
          rolledBack: Boolean(file.revertedBy),
        })),
        actions: entry.actions.map(action => ({
          kind: action.kind,
          summary: action.summary,
          rolledBack: Boolean(action.revertedBy),
        })),
      };
    }),
  }));
}

export async function collectSetupDiagnostics(
  options: SetupDiagnosticsOptions
): Promise<SetupDiagnosticsReport> {
  const env = options.env ?? process.env;
  const problems: string[] = [];
  const attempt = async <T>(
    name: string,
    fallback: T,
    read: () => Promise<T>
  ) => {
    try {
      return await read();
    } catch (error) {
      problems.push(`${name}: ${(error as Error).message}`);
      return fallback;
    }
  };
  const report: SetupDiagnosticsReport = {
    version: 1,
    id: randomUUID(),
    generatedAt: new Date().toISOString(),
    description: options.description,
    host: options.host,
    machine: await attempt('machine', {}, () => machine(options, env)),
    agents: await attempt('agents', [], () => agentFacts(options)),
    shell: await attempt('shell', {}, () => shellFacts(options)),
    keychain: await attempt('keychain', {}, () => keychainFacts(options, env)),
    history: await attempt('history', [], () => historyFacts(options)),
    logs: await attempt('logs', [], async () =>
      (
        await readSetupLogs(
          options.logDir ?? setupLogDir(options.home),
          options.maxLogLines ?? 400
        )
      ).map(line => `[${line.file}] ${line.text}`)
    ),
    problems,
  };
  const scrubbed = scrubSecretValues(report, options.secrets ?? []);
  if (options.includePersonalDetails) return scrubbed;
  return (await withoutHome(options.home))(scrubbed) as SetupDiagnosticsReport;
}

/** The report as text to paste or attach: a summary to read, then everything as JSON. */
export function renderSetupDiagnostics(
  shown: SetupDiagnosticsReport,
  secrets: string[] = []
): string {
  const report = scrubSecretValues(shown, secrets);
  const m = report.machine as Record<string, string | undefined>;
  const platform = PLATFORMS[m.platform ?? ''] ?? m.platform ?? 'unknown';
  const version = m.macOSVersion ?? m.osRelease ?? '';
  const found = report.agents
    .filter(agent => agent.detected)
    .map(
      agent => `${agent.name}${agent.pointsAtGateway ? ' (AI Gateway)' : ''}`
    );
  const lines = [
    '# Vercel agent setup diagnostics',
    '',
    `Report ${report.id}, generated ${report.generatedAt}`,
    '',
    '## What happened',
    report.description?.trim() || '(no description)',
    '',
    '## Summary',
    `- Machine: ${platform} ${version} ${m.arch ?? ''}`.trimEnd(),
    `- Agents found: ${found.join(', ') || 'none'}`,
    `- Shell block points at AI Gateway: ${report.shell.pointsAtGateway ? 'yes' : 'no'}`,
    `- Setup runs: ${report.history.length}`,
    `- Log lines: ${report.logs.length}`,
    ...(report.problems.length
      ? [`- Problems collecting this report: ${report.problems.join('; ')}`]
      : []),
    '',
    '## Full report',
    '```json',
    JSON.stringify(report, null, 2),
    '```',
    '',
  ];
  return scrubSecretText(lines.join('\n'), secrets);
}
