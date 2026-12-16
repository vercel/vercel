import type { AgentNotes, OwnedFileChange } from '../apply';
import {
  claudeDesktopProfileFile,
  claudeDesktopProfileText,
  withClaudeDesktopKit,
} from '../agents/claude-desktop';
import { tomlHeaderPath } from '../config-files';
import {
  LOCAL_TOKEN,
  aiGatewayLocalBinaryProblem,
  localProxyRoot,
  localTokenProblem,
} from '../local-proxy';
import { MCP_CLIENTS, getMcpClientById, mcpFileChanges } from './index';
import { bridgeOf, commandLine } from './entries';
import type { McpClient, McpHttpServer, McpStdioServer } from './types';

/** The name agents know the proxy's MCP server by. Vercel Desktop 1.0 wrote its stdio Kit bridge under it, so this entry replaces that one. */
export const PROXY_MCP_SERVER_NAME = 'kit';

/** Where AI Gateway Local serves MCP, under its root. */
export const PROXY_MCP_PATH = '/mcp';

/** fx refuses an Authorization header in its MCP config; the proxy takes the token in x-api-key too. */
const API_KEY_HEADER_CLIENTS = new Set(['fx']);

/**
 * Vercel Desktop 1.0 wraps Codex's `[mcp_servers.kit]` in these markers, and its writer replaces
 * everything between them. The proxy's entry keeps them, so a 1.0 setup run afterwards replaces the
 * whole table, `http_headers` and token included, instead of leaving that sub-table behind.
 */
const DESKTOP_CODEX_MARKERS = ['# >>> kit-mcp >>>', '# <<< kit-mcp <<<'];

/**
 * Clients that take remote servers but don't get the proxy's entry, for now, with why. VS Code isn't an
 * agent the gateway knows, and it syncs `mcp.json` to the person's other machines, which would carry the
 * token to machines without this proxy. Cursor's requests carry an `Origin`, which AI Gateway Local
 * refuses (it answers no browser), so its entry could never connect.
 */
const NOT_OFFERED = new Map<string, (displayName: string) => string>([
  [
    'vscode',
    displayName =>
      `Setup doesn't give ${displayName} the proxy's MCP server yet: AI Gateway doesn't know it as an agent, and it syncs its MCP config to your other machines.`,
  ],
  [
    'cursor',
    displayName =>
      `Setup doesn't give ${displayName} the proxy's MCP server: its requests carry an Origin, which AI Gateway Local refuses, so the entry couldn't connect.`,
  ],
]);

const takesRemote = (client: McpClient | undefined) =>
  client?.transports.includes('http') ?? false;

/**
 * Clients that take only programs, which get AI Gateway Local's stdio bridge instead
 * (`ai-gateway-local mcp --agent <id>`, over its control socket): their entry holds no token.
 */
const BRIDGE_CLIENTS = new Set(['claude-desktop']);

const bridged = (client: McpClient | undefined) =>
  BRIDGE_CLIENTS.has(client?.id ?? '') &&
  (client?.transports.includes('stdio') ?? false);

const offered = (client: McpClient | undefined) =>
  bridged(client) ||
  (takesRemote(client) && !NOT_OFFERED.has(client?.id ?? ''));

/** The bridge's arguments after the program: AI Gateway Local's `mcp` command, as the agent. */
export const PROXY_MCP_BRIDGE_ARGS = (agent: string) => [
  'mcp',
  '--agent',
  agent,
];

/**
 * The clients whose config file gets the proxy's entry: those that take remote servers, less the ones not offered it
 * yet, and those that take only programs and get AI Gateway Local's stdio bridge instead (Claude Desktop).
 */
export function proxyMcpClientIds(): string[] {
  return MCP_CLIENTS.filter(offered).map(client => client.id);
}

export interface ProxyMcpInput {
  home: string;
  /** The proxy's root, `http://127.0.0.1:<port>`, as `resolveBaseUrl()` from `@vercel/ai-gateway-local/client` gives it with no route. */
  baseUrl: string;
  /** The agent's local token (`vgl_<agent>_…`), the one it uses for model calls. Absent when it has none yet. */
  token?: string;
  /** The agent the token must name. Defaults to the client id. */
  agent?: string;
  /** Defaults to `kit`. */
  name?: string;
  /** Config path per client id. */
  overrides?: Record<string, string>;
  /**
   * AI Gateway Local's installed program, `<state dir>/bin/ai-gateway-local`: the command of the stdio bridge a
   * client that takes only programs gets (Claude Desktop). Such a client needs no token.
   */
  binary?: string;
}

export type ProxyMcpSkipReason =
  | 'unknown-client'
  | 'remote-unsupported'
  | 'not-offered'
  | 'no-token'
  | 'no-binary'
  | 'token-unavailable'
  | 'bad-token'
  | 'bad-agent';

/**
 * What setting up one client comes to. A skipped client has no changes, and
 * says why in words that hold no token. `notes` are known before the files
 * are read; notes about what a file holds come after planning, on
 * `PlannedChange.notes` (and in the notes `buildSetupPlan` returns).
 */
export type ProxyMcpResult =
  | {
      status: 'planned';
      clientId: string;
      displayName: string;
      changes: OwnedFileChange[];
      notes: AgentNotes[];
    }
  | {
      status: 'skipped';
      clientId: string;
      displayName?: string;
      reason: ProxyMcpSkipReason;
      message: string;
    };

/** A token, base URL or program path setup refuses. Its message never quotes the value. */
export class ProxyMcpInputError extends Error {
  readonly reason: 'bad-token' | 'bad-base-url' | 'bad-binary' | 'bad-agent';
  constructor(reason: ProxyMcpInputError['reason'], message: string) {
    super(message);
    this.name = 'ProxyMcpInputError';
    this.reason = reason;
  }
}

/** The proxy's MCP URL for its root. Only loopback: the entry carries a token meant for this machine's proxy. */
export function proxyMcpUrl(baseUrl: string): string {
  const root = localProxyRoot(baseUrl);
  if ('reason' in root) throw new ProxyMcpInputError(root.reason, root.message);
  return `${root.origin}${PROXY_MCP_PATH}`;
}

function checkToken(token: string, agent: string): void {
  // Never quote the value: these messages reach logs and screens.
  const problem = localTokenProblem(token, agent);
  if (problem) throw new ProxyMcpInputError(problem.reason, problem.message);
}

/** The server entry one client gets: the proxy's URL and the token, in the header that client can send. */
export function proxyMcpServer(
  clientId: string,
  input: Pick<ProxyMcpInput, 'baseUrl' | 'name' | 'agent'> & { token: string }
): McpHttpServer {
  checkToken(input.token, input.agent ?? clientId);
  return {
    name: input.name ?? PROXY_MCP_SERVER_NAME,
    transport: 'http',
    url: proxyMcpUrl(input.baseUrl),
    headers: API_KEY_HEADER_CLIENTS.has(clientId)
      ? { 'x-api-key': input.token }
      : { Authorization: `Bearer ${input.token}` },
    oauth: false,
  };
}

/**
 * The stdio bridge one client that takes only programs gets: AI Gateway Local's `mcp` command as the agent, which
 * reaches the daemon over its owner-only control socket. Throws `ProxyMcpInputError` for a path it won't write.
 */
export function proxyMcpBridgeServer(
  clientId: string,
  input: Pick<ProxyMcpInput, 'name' | 'agent'> & { binary: string }
): McpStdioServer {
  const problem = aiGatewayLocalBinaryProblem(input.binary);
  if (problem) throw new ProxyMcpInputError('bad-binary', problem.message);
  // The bridge runs as the client's own agent: its connector and its removal look for that one.
  if (input.agent !== undefined && input.agent !== clientId) {
    throw new ProxyMcpInputError(
      'bad-agent',
      `${getMcpClientById(clientId)?.displayName ?? clientId}'s bridge runs as ${clientId}, not as another agent.`
    );
  }
  return {
    name: input.name ?? PROXY_MCP_SERVER_NAME,
    transport: 'stdio',
    command: input.binary,
    args: PROXY_MCP_BRIDGE_ARGS(clientId),
  };
}

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/**
 * Kit's connector in the profile a move onto the proxy applies in Claude Desktop's third-party mode, set to `server`
 * or taken out. Only that profile, and only when it's there (or the same plan writes it): another profile, Desktop
 * 1.0's included, stays as it is. Kit's connectors already in it (Desktop 1.0's, copied with its profile) are replaced.
 */
function claudeDesktopProfileChange(
  home: string,
  server: McpStdioServer | undefined
): OwnedFileChange {
  const path = claudeDesktopProfileFile(home);
  return {
    path,
    label: 'Claude Desktop profile',
    format: 'json',
    kind: 'mcp',
    owner: 'Claude Desktop',
    ownerIds: ['claude-desktop'],
    transform: current => {
      if (current === null || !current.trim()) return current;
      let profile: Record<string, unknown> | undefined;
      try {
        profile = asRecord(JSON.parse(current));
      } catch {
        profile = undefined;
      }
      // Not readable as a profile: left as it is (the move's own change refuses such a file).
      if (!profile) return current;
      const next = withClaudeDesktopKit(profile, server?.command);
      if (JSON.stringify(next) === JSON.stringify(profile)) return current;
      return claudeDesktopProfileText(next);
    },
  };
}

function dropDesktopCodexMarkers(current: string | null): string | null {
  if (current === null) return current;
  const lines = current.split('\n');
  const at = DESKTOP_CODEX_MARKERS.map(marker =>
    lines.findIndex(line => line.replace(/\r$/, '').trim() === marker)
  );
  if (at.some(index => index === -1) || at[0] > at[1]) return current;
  lines.splice(at[1], 1);
  lines.splice(at[0], 1);
  return lines.join('\n');
}

/**
 * The file with Codex's `[mcp_servers.<name>]` and its sub-tables wrapped in Desktop 1.0's markers.
 * The table writer keeps a table and its sub-tables together, so they are one run of lines; a
 * trailing comment or blank line belongs to what follows, and stays outside. A file without the
 * table comes back unchanged.
 */
function markCodexTable(current: string | null, name: string): string | null {
  if (current === null) return current;
  const lines = current.split('\n');
  const cr = current.includes('\r\n') ? '\r' : '';
  const within = (line: string) => {
    const header = tomlHeaderPath(line.replace(/\r$/, ''));
    if (header === null) return undefined;
    return header[0] === 'mcp_servers' && header[1] === name;
  };
  const first = lines.findIndex(line => within(line) === true);
  if (first === -1) return current;
  let last = first;
  for (let i = first + 1; i < lines.length; i++) {
    const inside = within(lines[i]);
    if (inside === false) break;
    if (!/^\s*(#.*)?\r?$/.test(lines[i])) last = i;
  }
  const [open, close] = DESKTOP_CODEX_MARKERS;
  lines.splice(last + 1, 0, `${close}${cr}`);
  lines.splice(first, 0, `${open}${cr}`);
  return lines.join('\n');
}

/** Vercel Desktop 1.0's stdio bridge in Claude Desktop's config: `kit mcp --agent claude-desktop …`. */
function holdsDesktopKit(current: string | null, name: string): boolean {
  let entry: unknown;
  try {
    entry = current ? JSON.parse(current)?.mcpServers?.[name] : undefined;
  } catch {
    return false;
  }
  const { command, args } = (entry ?? {}) as {
    command?: unknown;
    args?: unknown;
  };
  if (typeof command !== 'string' || !Array.isArray(args)) return false;
  const at = args.indexOf('mcp');
  return (
    at !== -1 && args[at + 1] === '--agent' && args[at + 2] === 'claude-desktop'
  );
}

const skipped = (
  clientId: string,
  reason: ProxyMcpSkipReason,
  message: (displayName: string) => string
): ProxyMcpResult => {
  const displayName = getMcpClientById(clientId)?.displayName ?? clientId;
  return {
    status: 'skipped',
    clientId,
    displayName,
    reason,
    message: message(displayName),
  };
};

/** `add` builds the server to write, or null when the agent has no token; without it, the entry is removed. */
function plan(
  clientId: string,
  input: { home: string; name?: string; overrides?: Record<string, string> },
  add?: () => McpHttpServer | McpStdioServer | null
): ProxyMcpResult {
  const client = getMcpClientById(clientId);
  if (!client) {
    return {
      status: 'skipped',
      clientId,
      reason: 'unknown-client',
      message: `Setup doesn't know an MCP client called "${clientId}".`,
    };
  }
  const name = input.name ?? PROXY_MCP_SERVER_NAME;
  // In Claude Desktop, removing kit takes out only a bridge (Desktop 1.0's or AI Gateway Local's).
  const desktopRemoval = !add && clientId === 'claude-desktop';
  if (!takesRemote(client) && !bridged(client) && !desktopRemoval) {
    return skipped(
      clientId,
      'remote-unsupported',
      displayName =>
        `${displayName} only takes local (stdio) servers in its config file, so the proxy's MCP server can't go there.`
    );
  }
  // Not offered the entry; a removal still takes out one written before.
  const notOffered = NOT_OFFERED.get(clientId);
  if (add && notOffered) {
    return skipped(clientId, 'not-offered', notOffered);
  }
  const server = add?.();
  if (add && !server) {
    return bridged(client)
      ? skipped(
          clientId,
          'no-binary',
          displayName =>
            `${displayName} runs AI Gateway Local's program for Kit, and setup wasn't given its path, so its MCP servers were left alone.`
        )
      : skipped(
          clientId,
          'no-token',
          displayName =>
            `${displayName} has no AI Gateway Local token yet, so its MCP servers were left alone.`
        );
  }
  const { changes, notes } = mcpFileChanges([client], {
    home: input.home,
    overrides: input.overrides,
    ...(server ? { servers: [server] } : { remove: [name] }),
  });
  const profile =
    clientId === 'claude-desktop' && name === PROXY_MCP_SERVER_NAME
      ? [
          claudeDesktopProfileChange(
            input.home,
            server?.transport === 'stdio' ? server : undefined
          ),
        ]
      : [];
  return {
    status: 'planned',
    clientId,
    displayName: client.displayName,
    changes: [
      ...changes.map((change): OwnedFileChange => {
        const transform = change.transform;
        if (desktopRemoval) {
          return {
            ...change,
            transform: current =>
              holdsDesktopKit(current, name) ? transform(current) : current,
          };
        }
        if (clientId === 'codex' && name === PROXY_MCP_SERVER_NAME) {
          // Old markers out first, so a pair never wraps a table that moved, then around the table again.
          return {
            ...change,
            transform: current =>
              markCodexTable(transform(dropDesktopCodexMarkers(current)), name),
          };
        }
        return change;
      }),
      ...profile,
    ],
    notes,
  };
}

/**
 * The file changes that point one client's `kit` MCP server at AI Gateway
 * Local, with the agent's own local token. An existing entry of that name
 * (Desktop 1.0's stdio bridge) is replaced whole. Fold `changes` into
 * `buildSetupPlan`'s `extraChanges`, or plan them on their own with
 * `planChanges`. Files that end up holding the token are owner-only.
 * Throws `ProxyMcpInputError` for a base URL or token it won't write.
 */
export function proxyMcpFileChanges(
  clientId: string,
  input: ProxyMcpInput
): ProxyMcpResult {
  const { token, binary } = input;
  if (bridged(getMcpClientById(clientId))) {
    return plan(clientId, input, () =>
      binary ? proxyMcpBridgeServer(clientId, { ...input, binary }) : null
    );
  }
  return plan(clientId, input, () =>
    token ? proxyMcpServer(clientId, { ...input, token }) : null
  );
}

/**
 * The file changes that take one client's `kit` MCP server out again,
 * whatever it points at. In Claude Desktop only a stdio bridge named `kit`
 * (Vercel Desktop 1.0's, or AI Gateway Local's) is taken out of its claude.ai
 * config, and Kit's connectors out of the profile a move wrote. Nothing else
 * in the files changes.
 */
export function removeProxyMcpFileChanges(
  clientId: string,
  input: Omit<ProxyMcpInput, 'baseUrl' | 'token' | 'agent'>
): ProxyMcpResult {
  return plan(clientId, input);
}

/**
 * Where the proxy's URL and each agent's token come from. `@vercel/ai-gateway-local/client` fills it:
 * `{ baseUrl: () => resolveBaseUrl(), tokenFor }`.
 */
export interface ProxyMcpSource {
  baseUrl(): Promise<string>;
  /** The agent's local token, or undefined when the host won't make one for it. */
  tokenFor(agent: string): Promise<string | undefined>;
}

/**
 * `proxyMcpFileChanges` for several clients, with the URL and tokens from
 * `source`; each client's agent is its id. A client is skipped, and the
 * rest still planned, when it has no token (`no-token`), when asking for
 * one fails (`token-unavailable`), or when what came back is not a local
 * token for that agent (`bad-token`). No message quotes an error or a token.
 */
export async function planProxyMcp(
  clientIds: string[],
  source: ProxyMcpSource,
  input: Omit<ProxyMcpInput, 'baseUrl' | 'token' | 'agent'>
): Promise<ProxyMcpResult[]> {
  const baseUrl = await source.baseUrl();
  // A bad URL fails before any token is asked for.
  proxyMcpUrl(baseUrl);
  const results: ProxyMcpResult[] = [];
  for (const clientId of clientIds) {
    // Skipped without asking for a token it would not use; a bridge needs none.
    const client = getMcpClientById(clientId);
    if (!offered(client) || bridged(client)) {
      try {
        results.push(proxyMcpFileChanges(clientId, { ...input, baseUrl }));
      } catch (err) {
        if (!(err instanceof ProxyMcpInputError)) throw err;
        results.push(
          skipped(
            clientId,
            err.reason === 'bad-binary'
              ? 'no-binary'
              : err.reason === 'bad-agent'
                ? 'bad-agent'
                : 'bad-token',
            () => err.message
          )
        );
      }
      continue;
    }
    let token: string | undefined;
    try {
      token = await source.tokenFor(clientId);
    } catch {
      results.push(
        skipped(
          clientId,
          'token-unavailable',
          name =>
            `Couldn't get ${name}'s AI Gateway Local token, so its MCP servers were left alone. Check that AI Gateway Local is set up, then try again.`
        )
      );
      continue;
    }
    try {
      results.push(proxyMcpFileChanges(clientId, { ...input, baseUrl, token }));
    } catch (err) {
      if (!(err instanceof ProxyMcpInputError)) throw err;
      results.push(
        skipped(
          clientId,
          'bad-token',
          name =>
            `What came back as ${name}'s token is not an AI Gateway Local token for it, so its MCP servers were left alone.`
        )
      );
    }
  }
  return results;
}

/**
 * What one client's `kit` entry is, read from its files:
 * - `proxy`: the proxy's entry, an http server at a loopback `/mcp` holding a
 *   local token. `agent` is the agent the token names, and `port` the proxy's.
 * - `bridge`: AI Gateway Local's stdio bridge (`<…>/ai-gateway-local mcp --agent <id>`), for clients that take
 *   only programs. `command` is the program, `agent` the agent it runs as.
 * - `desktop-1`: Vercel Desktop 1.0's stdio bridge (`… mcp --agent <id> …`).
 * - `other`: an entry of that name that is neither.
 * - `none`: no entry the app loads.
 * - `unreadable`: a config file that can't be read or parsed.
 * Nothing here holds the token, or any other value from the file.
 */
export type ProxyMcpStatus =
  | {
      status: 'proxy';
      clientId: string;
      path: string;
      port: number;
      agent: string;
      /** The entry is turned off (`enabled = false`, or OpenCode 2's `disabled: true`): the client doesn't connect to it. */
      disabled?: true;
    }
  | {
      status: 'bridge';
      clientId: string;
      path: string;
      /** The program the entry runs: AI Gateway Local's, `<state dir>/bin/ai-gateway-local` when setup wrote it. */
      command: string;
      agent: string;
      disabled?: true;
    }
  | { status: 'desktop-1'; clientId: string; path: string; disabled?: true }
  | { status: 'other'; clientId: string; path: string; disabled?: true }
  | { status: 'none'; clientId: string }
  | { status: 'unreadable'; clientId: string; path: string; message: string }
  | { status: 'unknown-client'; clientId: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The local token in an entry's headers (`headers`, or Codex's `http_headers`), however the header's name is cased. */
function headerToken(entry: Record<string, unknown>): string | undefined {
  for (const key of ['headers', 'http_headers']) {
    const headers = entry[key];
    if (!isRecord(headers)) continue;
    for (const [name, value] of Object.entries(headers)) {
      if (typeof value !== 'string') continue;
      const lower = name.toLowerCase();
      if (lower === 'x-api-key') return value;
      if (lower === 'authorization') {
        const match = /^Bearer\s+(\S+)$/i.exec(value.trim());
        if (match) return match[1];
      }
    }
  }
  return undefined;
}

type EntryKind =
  | { kind: 'proxy'; port: number; agent: string }
  | { kind: 'bridge'; command: string; agent: string }
  | { kind: 'desktop-1' }
  | { kind: 'other' };

function entryKind(entry: Record<string, unknown>): EntryKind {
  if (typeof entry.url === 'string') {
    let url: URL;
    try {
      url = new URL(entry.url);
    } catch {
      return { kind: 'other' };
    }
    const loopback = ['127.0.0.1', 'localhost'].includes(url.hostname);
    const path = url.pathname.replace(/\/$/, '');
    const token = headerToken(entry);
    const match = token ? LOCAL_TOKEN.exec(token) : null;
    if (
      url.protocol === 'http:' &&
      loopback &&
      path === PROXY_MCP_PATH &&
      match
    ) {
      return { kind: 'proxy', port: Number(url.port || 80), agent: match[1] };
    }
    return { kind: 'other' };
  }
  const line = commandLine(entry);
  const bridge = bridgeOf(line);
  if (bridge) return { kind: 'bridge', ...bridge };
  // Desktop 1.0 ran Kit's CLI as `<launcher> mcp --agent <id> --url <kit> [--gateway]`.
  const at = line ? line.indexOf('mcp', 1) : -1;
  if (line && at !== -1 && line[at + 1] === '--agent' && line[at + 2]) {
    return { kind: 'desktop-1' };
  }
  return { kind: 'other' };
}

/**
 * Reads what one client's `kit` entry is, for a host's status: the proxy's,
 * Desktop 1.0's bridge, another one, or none. Reads files; writes nothing.
 * OpenCode's two files are read as OpenCode does (`.jsonc` wins), fx's key
 * as fx reads it.
 */
export async function proxyMcpStatus(
  clientId: string,
  input: { home: string; name?: string; overrides?: Record<string, string> }
): Promise<ProxyMcpStatus> {
  const client = getMcpClientById(clientId);
  if (!client?.readServer) return { status: 'unknown-client', clientId };
  const found = await client.readServer(
    { home: input.home, overrides: input.overrides },
    input.name ?? PROXY_MCP_SERVER_NAME
  );
  if (!found) return { status: 'none', clientId };
  if ('error' in found) {
    return {
      status: 'unreadable',
      clientId,
      path: found.path,
      message: found.error,
    };
  }
  const kind = entryKind(found.entry);
  // Turned off, the client skips the entry; writing the entry again turns it on, as it drops the flag.
  const off =
    found.entry.enabled === false || found.entry.disabled === true
      ? { disabled: true as const }
      : {};
  if (kind.kind === 'proxy') {
    return {
      status: 'proxy',
      clientId,
      path: found.path,
      port: kind.port,
      agent: kind.agent,
      ...off,
    };
  }
  if (kind.kind === 'bridge') {
    return {
      status: 'bridge',
      clientId,
      path: found.path,
      command: kind.command,
      agent: kind.agent,
      ...off,
    };
  }
  return { status: kind.kind, clientId, path: found.path, ...off };
}
