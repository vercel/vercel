import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { parse as tomlParse } from 'smol-toml';
import {
  parseJsonc,
  pathExists,
  removeTomlTable,
  upsertTomlTable,
} from '../config-files';
import type { JsonObject } from '../config-files';
import { claudeDir } from '../agents/claude-code';
import { codexDir } from '../agents/codex';
import { opencodeConfigPath, opencodeConfigPaths } from '../agents/opencode';
import { pi, piAgentDir } from '../agents/pi';
import { fileClient, jsonClient, layoutJsonClient } from './entries';
import type { McpClient, McpServer } from './types';

const env = (server: McpServer) =>
  server.transport === 'stdio' && server.env && Object.keys(server.env).length
    ? { env: server.env }
    : {};
const headers = (server: McpServer) =>
  server.transport === 'http' &&
  server.headers &&
  Object.keys(server.headers).length
    ? { headers: server.headers }
    : {};
const args = (server: McpServer) =>
  server.transport === 'stdio' ? (server.args ?? []) : [];

function configHome(home: string): string {
  const xdg = process.env.XDG_CONFIG_HOME;
  return xdg && isAbsolute(xdg) ? xdg : join(home, '.config');
}

/** Per-OS application data dir: Application Support, %APPDATA%, or XDG config. */
function appDataDir(home: string, name: string): string {
  if (process.platform === 'darwin') {
    return join(home, 'Library', 'Application Support', name);
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA;
    return join(
      appData && isAbsolute(appData)
        ? appData
        : join(home, 'AppData', 'Roaming'),
      name
    );
  }
  return join(configHome(home), name);
}

/** Claude Code keeps user-scope MCP servers in `.claude.json` beside its config dir, inside it when `$CLAUDE_CONFIG_DIR` moves it. */
function claudeJsonPath(home: string): string {
  const dir = process.env.CLAUDE_CONFIG_DIR;
  return dir && dir.trim()
    ? join(dir, '.claude.json')
    : join(home, '.claude.json');
}

export const claudeCodeMcp: McpClient = jsonClient({
  id: 'claude-code',
  displayName: 'Claude Code',
  transports: ['stdio', 'http'],
  container: ['mcpServers'],
  label: 'Claude Code MCP servers',
  restart:
    'Restart Claude Code to load the MCP servers (claude mcp list shows them).',
  detect: async home =>
    (await pathExists(claudeDir(home))) ||
    (await pathExists(claudeJsonPath(home))),
  defaultPath: claudeJsonPath,
  entry: server =>
    server.transport === 'stdio'
      ? {
          type: 'stdio',
          command: server.command,
          args: args(server),
          ...env(server),
        }
      : { type: 'http', url: server.url, ...headers(server) },
});

export const claudeDesktopMcp: McpClient = jsonClient({
  id: 'claude-desktop',
  displayName: 'Claude Desktop',
  // Remote servers go through Settings → Connectors, not this file.
  transports: ['stdio'],
  container: ['mcpServers'],
  label: 'Claude Desktop MCP servers',
  restart: 'Quit and reopen Claude Desktop to load the MCP servers.',
  detect: home => pathExists(appDataDir(home, 'Claude')),
  defaultPath: home =>
    join(appDataDir(home, 'Claude'), 'claude_desktop_config.json'),
  entry: server =>
    server.transport === 'stdio'
      ? { command: server.command, args: args(server), ...env(server) }
      : {},
});

export const codexMcp: McpClient = fileClient({
  id: 'codex',
  displayName: 'Codex',
  transports: ['stdio', 'http'],
  label: 'Codex MCP servers',
  restart: 'Restart Codex to load the MCP servers (codex mcp list shows them).',
  format: 'toml',
  detect: home => pathExists(codexDir(home)),
  defaultPath: home => join(codexDir(home), 'config.toml'),
  set: (current, server) => {
    const table: JsonObject =
      server.transport === 'stdio'
        ? { command: server.command, args: args(server), ...env(server) }
        : {
            url: server.url,
            ...(server.headers && Object.keys(server.headers).length
              ? { http_headers: server.headers }
              : {}),
          };
    return upsertTomlTable(current, ['mcp_servers', server.name], table);
  },
  remove: (current, name) => removeTomlTable(current, ['mcp_servers', name]),
  read: (current, name) => {
    const servers = (tomlParse(current) as JsonObject).mcp_servers;
    return isObject(servers) ? servers[name] : undefined;
  },
});

export const cursorMcp: McpClient = jsonClient({
  id: 'cursor',
  displayName: 'Cursor',
  transports: ['stdio', 'http'],
  container: ['mcpServers'],
  label: 'Cursor MCP servers',
  restart: 'Open Cursor → Settings → MCP to enable the new servers.',
  detect: home => pathExists(join(home, '.cursor')),
  defaultPath: home => join(home, '.cursor', 'mcp.json'),
  entry: server =>
    server.transport === 'stdio'
      ? { command: server.command, args: args(server), ...env(server) }
      : { url: server.url, ...headers(server) },
});

export const vscodeMcp: McpClient = jsonClient({
  id: 'vscode',
  displayName: 'VS Code',
  transports: ['stdio', 'http'],
  container: ['servers'],
  jsonc: true,
  label: 'VS Code MCP servers',
  restart:
    'Start the servers from VS Code\'s MCP view, or run "MCP: List Servers".',
  detect: home => pathExists(join(appDataDir(home, 'Code'), 'User')),
  defaultPath: home => join(appDataDir(home, 'Code'), 'User', 'mcp.json'),
  entry: server =>
    server.transport === 'stdio'
      ? {
          type: 'stdio',
          command: server.command,
          args: args(server),
          ...env(server),
        }
      : { type: 'http', url: server.url, ...headers(server) },
});

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A stdio server as fx and OpenCode take it: one command array; `enabled` in their older shapes. */
const localEntry = (
  server: McpServer & { transport: 'stdio' },
  enabled = true
) => ({
  type: 'local',
  command: [server.command, ...args(server)],
  ...(enabled ? { enabled: true } : {}),
  ...(server.env && Object.keys(server.env).length
    ? { environment: server.env }
    : {}),
});

/**
 * OpenCode 2 keeps servers under `mcp.servers`, without `enabled`; OpenCode 1
 * kept them right under `mcp`, and 2 still reads that. A file already on
 * `mcp.servers` gets the new shape there, and any other gets the old one,
 * which both versions read.
 */
function opencodeServers(doc: JsonObject | null): boolean {
  const mcp = doc?.mcp;
  const servers = isObject(mcp) ? mcp.servers : undefined;
  // A V1 server named "servers" has a string type or a command array.
  // A V2 map can itself contain a server named "command".
  return (
    isObject(servers) &&
    typeof servers.type !== 'string' &&
    !Array.isArray(servers.command)
  );
}

const opencodeFileMcp: McpClient = layoutJsonClient({
  id: 'opencode',
  // OpenCode reads its config as JSONC, so it may hold comments.
  jsonc: true,
  displayName: 'OpenCode',
  transports: ['stdio', 'http'],
  label: 'OpenCode MCP servers',
  restart: 'Restart OpenCode to load the MCP servers.',
  detect: home => pathExists(dirname(opencodeConfigPath(home))),
  defaultPath: opencodeConfigPath,
  layout: doc =>
    opencodeServers(doc)
      ? {
          container: ['mcp', 'servers'],
          entry: server =>
            server.transport === 'stdio'
              ? localEntry(server, false)
              : {
                  type: 'remote',
                  url: server.url,
                  ...headers(server),
                  ...(server.oauth === false ? { oauth: false } : {}),
                },
        }
      : {
          container: ['mcp'],
          entry: server =>
            server.transport === 'stdio'
              ? localEntry(server)
              : {
                  type: 'remote',
                  url: server.url,
                  enabled: true,
                  ...headers(server),
                  ...(server.oauth === false ? { oauth: false } : {}),
                },
        },
  containers: (doc, name) => [
    ...(opencodeServers(doc) ? [['mcp', 'servers']] : []),
    // `mcp.servers` is OpenCode 2's container, not a server to remove.
    ...(name === 'servers' && opencodeServers(doc) ? [] : [['mcp']]),
  ],
});

/**
 * OpenCode loads `opencode.json` and `opencode.jsonc` both, so a server set
 * in one is taken out of the other, and a removal looks in both. With an
 * explicit path, only that file.
 */
export const opencodeMcp: McpClient = {
  ...opencodeFileMcp,
  async readServer(ctx, name) {
    const read = opencodeFileMcp.readServer!.bind(opencodeFileMcp);
    if (ctx.overrides?.opencode) return read(ctx, name);
    // `.jsonc` wins a server both files set.
    const [json, jsonc] = opencodeConfigPaths(ctx.home);
    for (const path of [jsonc, json]) {
      const found = await read(
        { home: ctx.home, overrides: { opencode: path } },
        name
      );
      if (found) return found;
    }
    return null;
  },
  buildPlan(ctx) {
    const plan = opencodeFileMcp.buildPlan(ctx);
    if (ctx.overrides?.opencode || !plan.fileChanges.length) return plan;
    const main = opencodeFileMcp.configPath(ctx);
    const names = [
      ...(ctx.remove ?? []),
      ...(ctx.servers ?? []).map(server => server.name),
    ];
    for (const other of opencodeConfigPaths(ctx.home)) {
      if (other === main) continue;
      plan.fileChanges.push(
        ...opencodeFileMcp.buildPlan({
          home: ctx.home,
          remove: names,
          overrides: { opencode: other },
        }).fileChanges
      );
    }
    return plan;
  },
};

/**
 * Pi's two MCP files. Its own MCP support (Pi 0.99.0 and later) reads
 * `mcp.json`. `pi-mcp-adapter`, an extension that takes its place in
 * sessions, reads `mcp-adapter.json` and never `mcp.json`.
 */
export function piMcpPaths(home: string): [string, string] {
  const dir = piAgentDir(home);
  return [join(dir, 'mcp.json'), join(dir, 'mcp-adapter.json')];
}

/** Whether Pi's settings install `pi-mcp-adapter`, from any source: npm, git or a local path. */
function usesPiMcpAdapter(home: string): boolean {
  let settings: unknown;
  try {
    settings = parseJsonc(
      readFileSync(join(piAgentDir(home), 'settings.json'), 'utf8')
    );
  } catch {
    return false;
  }
  const packages = isObject(settings) ? settings.packages : undefined;
  if (!Array.isArray(packages)) return false;
  return packages.some(entry => {
    const source = isObject(entry) ? entry.source : entry;
    return (
      typeof source === 'string' &&
      /(^|[:/])pi-mcp-adapter($|[@#/]|\.git)/.test(source)
    );
  });
}

/** The file a Pi session loads its servers from: the adapter's when Pi's settings install it, Pi's own otherwise. */
export function piMcpPath(home: string): string {
  const [own, adapter] = piMcpPaths(home);
  return usesPiMcpAdapter(home) ? adapter : own;
}

const piFileMcp: McpClient = jsonClient({
  id: 'pi',
  displayName: 'Pi',
  transports: ['stdio', 'http'],
  container: ['mcpServers'],
  label: 'Pi MCP servers',
  restart: 'Restart Pi, or run /reload in it, to load the MCP servers.',
  detect: home => pi.detect(home),
  defaultPath: piMcpPath,
  entry: server =>
    server.transport === 'stdio'
      ? { command: server.command, args: args(server), ...env(server) }
      : { url: server.url, ...headers(server) },
});

/**
 * A Pi session loads one of the two files, so a server set in that one is
 * taken out of the other, and a removal looks in both: a token is never
 * left in the file setup no longer writes. With an explicit path, only
 * that file.
 */
export const piMcp: McpClient = {
  ...piFileMcp,
  buildPlan(ctx) {
    const plan = piFileMcp.buildPlan(ctx);
    if (ctx.overrides?.pi || !plan.fileChanges.length) return plan;
    const main = piFileMcp.configPath(ctx);
    const names = [
      ...(ctx.remove ?? []),
      ...(ctx.servers ?? []).map(server => server.name),
    ];
    for (const other of piMcpPaths(ctx.home)) {
      if (other === main) continue;
      plan.fileChanges.push(
        ...piFileMcp.buildPlan({
          home: ctx.home,
          remove: names,
          overrides: { pi: other },
        }).fileChanges
      );
    }
    return plan;
  },
};

/**
 * fx reads `mcpServers` (what `fx mcp add` writes) or its older `mcp`. With
 * both it reads `mcp` and skips every server in `mcpServers`. A key that is
 * not an object is ignored beside an object `mcp`, but otherwise makes fx
 * read no server at all. Writes follow the file and add the second key only
 * beside an `mcp` fx can't read anyway.
 */
// An empty value holds no server, so taking it out loses nothing.
const emptyValue = (value: unknown) =>
  value === null ||
  value === false ||
  value === '' ||
  (Array.isArray(value) && value.length === 0);

function fxFile(doc: JsonObject | null, names: string[]) {
  const mcp = doc?.mcp;
  const mcpObject = isObject(mcp);
  const servers = isObject(doc?.mcpServers);
  const has = (key: string) => doc !== null && key in doc;
  return {
    mcpObject,
    servers,
    junk: has('mcp') && !mcpObject && emptyValue(mcp),
    serversJunk: has('mcpServers') && !servers && emptyValue(doc?.mcpServers),
    // fx reads `mcp` over `mcpServers`, but one holding nothing besides the servers in this change
    // (Vercel Desktop 1.0 added one beside `mcpServers` for Kit) goes, so fx reads `mcpServers` again.
    stale:
      mcpObject &&
      servers &&
      Object.keys(mcp as JsonObject).every(key => names.includes(key)),
    broken: has('mcp') && !mcpObject && !emptyValue(mcp),
    // Readable only while an object `mcp` is beside it.
    serversBroken:
      has('mcpServers') && !servers && !emptyValue(doc?.mcpServers),
  };
}

export const fxMcp: McpClient = layoutJsonClient({
  id: 'fx',
  displayName: 'fx',
  transports: ['stdio', 'http'],
  label: 'fx MCP servers',
  restart: 'Restart fx to load the MCP servers (fx mcp list shows them).',
  detect: home => pathExists(join(home, '.fx')),
  defaultPath: home => join(home, '.fx', 'mcp.json'),
  layout: doc =>
    isObject(doc?.mcp) ||
    (fxFile(doc, []).serversBroken && !fxFile(doc, []).broken)
      ? {
          container: ['mcp'],
          entry: server =>
            server.transport === 'stdio'
              ? localEntry(server)
              : {
                  type: 'http',
                  url: server.url,
                  enabled: true,
                  ...headers(server),
                },
        }
      : {
          container: ['mcpServers'],
          // The shape `fx mcp add` writes.
          entry: server =>
            server.transport === 'stdio'
              ? {
                  command: server.command,
                  ...(args(server).length ? { args: args(server) } : {}),
                  ...env(server),
                }
              : { type: 'http', url: server.url, ...headers(server) },
        },
  containers: doc => [
    ...(isObject(doc?.mcp) ? [['mcp']] : []),
    ...(isObject(doc?.mcpServers) ? [['mcpServers']] : []),
  ],
  // fx reads `mcp` when it is an object, and only then; `mcpServers` otherwise.
  reads: doc => (isObject(doc?.mcp) ? [['mcp']] : [['mcpServers']]),
  // Both keys hold something that is not an object: fx reads no server from the file, and
  // writing either one would replace a value of the person's.
  refuse: doc => {
    const file = fxFile(doc, []);
    return file.broken && file.serversBroken
      ? 'fx\'s MCP config has an "mcp" and a "mcpServers" that are not objects, so fx reads no server from it. Setup would have to replace one of them: fix or remove one, then run setup again.'
      : undefined;
  },
  drop: (doc, names) => {
    const file = fxFile(doc, names);
    return [
      ...(file.stale || file.junk ? [['mcp']] : []),
      ...(file.serversJunk ? [['mcpServers']] : []),
    ];
  },
  keep: (doc, container) =>
    container[0] === 'mcp' && fxFile(doc, []).serversBroken,
  notes: (doc, names) => {
    const file = fxFile(doc, names);
    const notes: string[] = [];
    if (file.broken) {
      notes.push(
        'fx\'s MCP config has an "mcp" that is not an object, so fx reads no server from the file. Setup left it as it is and changed "mcpServers"; fix or remove "mcp" for fx to load any server.'
      );
    }
    if (file.junk) {
      notes.push(
        'fx\'s MCP config had an empty "mcp" that is not an object, which stops fx reading the file, so it goes.'
      );
    }
    if (file.serversJunk) {
      notes.push(
        'fx\'s MCP config had an empty "mcpServers" that is not an object, which stops fx reading the file once "mcp" is not beside it, so it goes.'
      );
    }
    if (file.serversBroken) {
      notes.push(
        'fx\'s MCP config has a "mcpServers" that is not an object, which fx ignores only while "mcp" is beside it, so setup changed "mcp" and kept it.'
      );
    }
    if (file.stale) {
      notes.push(
        'fx\'s MCP config had both "mcp" and "mcpServers", with nothing else under "mcp", so "mcp" goes and fx reads the servers under "mcpServers" again.'
      );
    } else if (file.mcpObject && file.servers) {
      notes.push(
        'fx\'s MCP config has both "mcp" and "mcpServers", and fx reads only "mcp", so setup changed "mcp", and the servers under "mcpServers" stay off until the two are merged.'
      );
    }
    return notes;
  },
  caveats: server =>
    server.transport === 'http' &&
    Object.keys(server.headers ?? {}).some(
      name => name.toLowerCase() === 'authorization'
    )
      ? [
          `fx refuses an Authorization header in its MCP config, so "${server.name}" may not connect. Pass its token another way if the server accepts one (an x-api-key header, for example).`,
        ]
      : [],
});
