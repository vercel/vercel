import { parse as tomlParse } from 'smol-toml';
import { parseJsonc } from '../config-files';
import {
  planChanges,
  withChangeNotes,
  type AgentNotes,
  type OwnedFileChange,
  type PlannedChange,
  type SetupPlan,
} from '../apply';
import {
  claudeCodeMcp,
  claudeDesktopMcp,
  codexMcp,
  cursorMcp,
  fxMcp,
  opencodeMcp,
  piMcp,
  vscodeMcp,
} from './clients';
import type { McpClient, McpContext } from './types';

export type {
  McpClient,
  McpContext,
  McpHttpServer,
  McpServer,
  McpStdioServer,
} from './types';
export { removeJsonEntry, setJsonEntry } from './entries';
export * from './proxy';

/** Every client setup can write MCP servers for. Ids match the coding agents' where it's the same app. */
export const MCP_CLIENTS: McpClient[] = [
  claudeCodeMcp,
  claudeDesktopMcp,
  codexMcp,
  cursorMcp,
  fxMcp,
  opencodeMcp,
  piMcp,
  vscodeMcp,
];

export function getMcpClientById(id: string): McpClient | undefined {
  return MCP_CLIENTS.find(client => client.id === id);
}

export async function detectMcpClients(home: string): Promise<McpClient[]> {
  const found: McpClient[] = [];
  for (const client of MCP_CLIENTS) {
    if (await client.detect(home)) found.push(client);
  }
  return found;
}

/**
 * The file changes that add or remove `ctx.servers` / `ctx.remove` in each
 * client, ready to fold into a gateway plan (`buildSetupPlan`'s
 * `extraChanges`) or to plan on their own (`buildMcpPlan`).
 */
export function mcpFileChanges(
  clients: McpClient[],
  ctx: McpContext
): { changes: OwnedFileChange[]; notes: AgentNotes[] } {
  const changes: OwnedFileChange[] = [];
  const notes: AgentNotes[] = [];
  for (const client of clients) {
    const plan = client.buildPlan(ctx);
    for (const change of plan.fileChanges) {
      changes.push({
        ...change,
        kind: 'mcp',
        owner: client.displayName,
        ownerIds: [client.id],
        credentialRoot: ctx.home,
      });
    }
    if (plan.notes.length) {
      notes.push({
        id: client.id,
        displayName: client.displayName,
        notes: plan.notes,
        actionRequired: plan.actionRequired ?? false,
      });
    }
  }
  return { changes, notes };
}

const SECRET_KEYS = new Set(['env', 'environment', 'headers', 'http_headers']);

/**
 * Values to pass as `secrets` when previewing a plan's MCP changes: every env
 * and header value in those files, before and after. They usually carry
 * tokens the generic masking can't spot. Any other JSON change's
 * `managedMcpServers` too, where a Claude Desktop profile keeps its
 * connectors: a move copies that profile, connectors and all.
 */
export function mcpSecrets(changes: PlannedChange[]): string[] {
  const found = new Set<string>();
  const walk = (node: unknown, inside: boolean): void => {
    // Short values ("1", "true") would mask unrelated text.
    if (typeof node === 'string' && inside && node.length >= 8) {
      // Files hold quotes, backslashes and newlines escaped (TOML also escapes DEL).
      const escaped = JSON.stringify(node).slice(1, -1);
      found.add(node).add(escaped).add(escaped.replace(/\x7f/g, '\\u007f'));
    }
    if (node && typeof node === 'object') {
      for (const [key, value] of Object.entries(node)) {
        walk(value, inside || SECRET_KEYS.has(key));
      }
    }
  };
  for (const change of changes) {
    const mcp = change.kinds.includes('mcp');
    if (!mcp && change.format !== 'json') continue;
    for (const text of [change.current, change.next]) {
      try {
        if (text?.trim()) {
          const doc =
            change.format === 'toml' ? tomlParse(text) : parseJsonc(text);
          if (mcp) walk(doc, false);
          else if (doc && typeof doc === 'object') {
            walk((doc as Record<string, unknown>).managedMcpServers, false);
          }
        }
      } catch {
        // unparseable files plan as errors and show no diff
      }
    }
  }
  return [...found];
}

/** A plan that only writes MCP servers; apply it with `applySetupPlan` like any other. */
export async function buildMcpPlan(
  clients: McpClient[],
  ctx: McpContext
): Promise<SetupPlan> {
  const { changes, notes } = mcpFileChanges(clients, ctx);
  const planned = await planChanges(changes);
  return {
    changes: planned,
    notes: withChangeNotes(notes, planned, changes),
    envExports: [],
    migrations: [],
  };
}
