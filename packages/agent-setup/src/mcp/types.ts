import type { AgentPlan } from '../types';

/** A local server the client spawns and talks to over stdin/stdout. */
export interface McpStdioServer {
  name: string;
  transport: 'stdio';
  command: string;
  args?: string[];
  env?: Record<string, string>;
}

/** A remote server reached over streamable HTTP. */
export interface McpHttpServer {
  name: string;
  transport: 'http';
  url: string;
  headers?: Record<string, string>;
  /**
   * `false`: the headers are the whole credential, so a client that would
   * otherwise look for an OAuth sign-in first is told not to (OpenCode's
   * `oauth: false`). Clients without such a setting ignore it.
   */
  oauth?: false;
}

export type McpServer = McpStdioServer | McpHttpServer;

export interface McpContext {
  home: string;
  /** Servers to add, or replace when an entry of the same name exists. */
  servers?: McpServer[];
  /** Server names to take out. */
  remove?: string[];
  /** Config path per client id, like the agents' `overrides`. */
  overrides?: Record<string, string>;
}

/**
 * One server entry read back from a client's config: the entry the app
 * loads, as the file holds it, or why the file can't be read. The error
 * quotes nothing from the file, since entries hold tokens.
 */
export type McpEntryRead =
  | { path: string; entry: Record<string, unknown> }
  | { path: string; error: string };

/** An app that reads MCP servers from a config file setup can write. */
export interface McpClient {
  id: string;
  displayName: string;
  transports: Array<McpServer['transport']>;
  detect(home: string): Promise<boolean>;
  configPath(ctx: McpContext): string;
  /** File changes are kind 'mcp'; servers the client can't take come back as notes. */
  buildPlan(ctx: McpContext): AgentPlan;
  /** The entry called `name` that the app loads, or null when it has none. Reads files; writes nothing. */
  readServer?(
    ctx: Pick<McpContext, 'home' | 'overrides'>,
    name: string
  ): Promise<McpEntryRead | null>;
}
