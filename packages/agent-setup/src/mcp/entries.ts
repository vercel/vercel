import { readFile } from 'node:fs/promises';
import { sameValue } from '../equal';
import { findNodeAtLocation, parseTree } from 'jsonc-parser';
import {
  mergeJson,
  mergeJsonc,
  parseJsonc,
  parseJsonObjectOrNull,
  removeJsonPaths,
  removeJsoncPaths,
  type JsonObject,
} from '../config-files';
import type { FileChange } from '../types';
import type { McpClient, McpContext, McpEntryRead, McpServer } from './types';

const SERVER_NAME = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/;

export function checkServerNames(ctx: McpContext): void {
  for (const name of [
    ...(ctx.servers ?? []).map(server => server.name),
    ...(ctx.remove ?? []),
  ]) {
    // `__proto__` would set a prototype instead of a key when merged.
    if (!SERVER_NAME.test(name) || name === '__proto__') {
      throw new Error(
        `"${name}" can't be an MCP server name: use letters, digits, ".", "_" and "-".`
      );
    }
  }
}

/** Env vars and headers usually carry tokens: a file holding them is kept owner-only. */
export function carriesSecrets(servers: McpServer[]): boolean {
  return servers.some(server =>
    server.transport === 'stdio'
      ? Object.keys(server.env ?? {}).length > 0
      : Object.keys(server.headers ?? {}).length > 0
  );
}

export function entryAt(doc: JsonObject | null, path: string[]): unknown {
  let node: unknown = doc;
  for (const key of path) {
    node =
      node && typeof node === 'object' && !Array.isArray(node)
        ? (node as JsonObject)[key]
        : undefined;
  }
  return node;
}

/**
 * Sets `container.name` to exactly `entry`: an existing entry is replaced
 * whole (a server that moved from stdio to HTTP keeps no stale `command`),
 * and an entry that already matches leaves the file byte-for-byte.
 */
export function setJsonEntry(
  current: string | null,
  container: string[],
  name: string,
  entry: JsonObject,
  jsonc = false
): string {
  const doc = parseJsonObjectOrNull(current, jsonc ? parseJsonc : JSON.parse);
  if (
    current !== null &&
    sameValue(entryAt(doc, [...container, name]), entry)
  ) {
    return current;
  }
  const cleared = (jsonc ? removeJsoncPaths : removeJsonPaths)(current, [
    [...container, name],
  ]);
  const patch = container.reduceRight<JsonObject>(
    (inner, key) => ({ [key]: inner }),
    { [name]: entry }
  );
  return (jsonc ? mergeJsonc : mergeJson)(cleared, patch);
}

export interface FileClientSpec {
  id: string;
  displayName: string;
  transports: Array<McpServer['transport']>;
  label: string;
  /** What the person does for the change to take effect. */
  restart: string;
  format: FileChange['format'];
  detect(home: string): Promise<boolean>;
  defaultPath(home: string): string;
  /** The file with `server` set, or replaced if present. `names` are all the servers this change sets or removes. */
  set(current: string | null, server: McpServer, names: string[]): string;
  /** The file without `name`; a file without it comes back unchanged. */
  remove(current: string | null, name: string, names: string[]): string | null;
  /** Client-specific caveats for a server it takes. */
  caveats?(server: McpServer): string[];
  /** Notes that depend on what the file holds now, given the servers being set or removed. Only asked for when the file changes. */
  notes?(current: string | null, names: string[]): string[];
  /** The entry called `name` that the app loads from this file's text, if any. Throws when the file doesn't parse. */
  read?(current: string, name: string): unknown;
}

const isEntry = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The file's text, or null when there is no file. */
async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** An MCP client whose servers live in one config file. */
export function fileClient(spec: FileClientSpec): McpClient {
  const { read } = spec;
  return {
    id: spec.id,
    displayName: spec.displayName,
    transports: spec.transports,
    detect: spec.detect,
    configPath(ctx) {
      return ctx.overrides?.[spec.id] ?? spec.defaultPath(ctx.home);
    },
    ...(read
      ? {
          async readServer(ctx, name): Promise<McpEntryRead | null> {
            const path = this.configPath(ctx as McpContext);
            let text: string | null;
            try {
              text = await readText(path);
            } catch {
              return { path, error: `${spec.label} can't be read.` };
            }
            if (text === null || !text.trim()) return null;
            let entry: unknown;
            try {
              entry = read(text, name);
            } catch {
              // A parser's message can quote the file, which holds tokens.
              return {
                path,
                error: `${spec.label} isn't valid ${spec.format === 'toml' ? 'TOML' : 'JSON'}.`,
              };
            }
            return isEntry(entry) ? { path, entry } : null;
          },
        }
      : {}),
    buildPlan(ctx) {
      checkServerNames(ctx);
      const servers = ctx.servers ?? [];
      const supported = servers.filter(server =>
        spec.transports.includes(server.transport)
      );
      const notes = servers
        .filter(server => !spec.transports.includes(server.transport))
        .map(
          server =>
            `${spec.displayName} can't load "${server.name}" from its config file: it only takes ${spec.transports.join(' and ')} servers there.`
        );
      for (const server of supported) {
        notes.push(...(spec.caveats?.(server) ?? []));
      }
      const remove = ctx.remove ?? [];
      const names = [...remove, ...supported.map(server => server.name)];
      const fileChanges: FileChange[] = [];
      if (supported.length || remove.length) {
        const transform = (current: string | null) => {
          let next = current;
          for (const name of remove) {
            next = spec.remove(next, name, names);
          }
          for (const server of supported) {
            next = spec.set(next, server, names);
          }
          return next;
        };
        fileChanges.push({
          path: this.configPath(ctx),
          label: spec.label,
          format: spec.format,
          kind: 'mcp',
          ...(carriesSecrets(supported) ? { mode: 0o600 } : {}),
          ...(spec.notes
            ? {
                // A note about the file only matters when the file changes.
                notes: (current: string | null) =>
                  transform(current) === current
                    ? []
                    : (spec.notes?.(current, names) ?? []),
              }
            : {}),
          transform,
        });
        if (supported.length) notes.push(spec.restart);
      }
      return {
        fileChanges,
        envExports: [],
        notes,
        actionRequired: supported.length < servers.length,
      };
    },
  };
}

/** A fileClient for servers kept under one key of a JSON (or JSONC) file. */
export function jsonClient(
  spec: Omit<FileClientSpec, 'set' | 'remove' | 'format'> & {
    container: string[];
    jsonc?: boolean;
    entry(server: McpServer): JsonObject;
  }
): McpClient {
  return fileClient({
    ...spec,
    format: 'json',
    set: (current, server) =>
      setJsonEntry(
        current,
        spec.container,
        server.name,
        spec.entry(server),
        spec.jsonc
      ),
    remove: (current, name) =>
      removeJsonEntry(current, spec.container, name, spec.jsonc),
    read: (current, name) =>
      entryAt(
        parseJsonObjectOrNull(current, spec.jsonc ? parseJsonc : JSON.parse),
        [...spec.container, name]
      ),
  });
}

/** Whether the object at `path` has nothing in it but whitespace: no keys, and no comments. */
function blankObject(text: string, path: string[]): boolean {
  const node = findNodeAtLocation(
    parseTree(text, [], { allowTrailingComma: true }) ?? {
      type: 'null',
      offset: 0,
      length: 0,
    },
    path
  );
  return (
    node?.type === 'object' &&
    !node.children?.length &&
    text.slice(node.offset + 1, node.offset + node.length - 1).trim() === ''
  );
}

/**
 * The file without `container.name`. A container this removal leaves with
 * nothing in it goes too, as removeTomlTable drops an emptied parent table,
 * so adding a server to a file without one and removing it again gives back
 * the file. One that still holds a comment stays.
 */
export function removeJsonEntry(
  current: string | null,
  container: string[],
  name: string,
  jsonc = false,
  keep: (container: string[]) => boolean = () => false
): string | null {
  const remove = jsonc ? removeJsoncPaths : removeJsonPaths;
  let next = remove(current, [[...container, name]]);
  if (next === current || next === null) return next;
  for (let depth = container.length; depth > 0; depth--) {
    const path = container.slice(0, depth);
    if (!blankObject(next, path) || keep(path)) break;
    next = remove(next, [path]) ?? next;
  }
  return next;
}

/** Where a server goes in one file, and the entry it gets there. */
export interface JsonLayout {
  container: string[];
  entry(server: McpServer): JsonObject;
}

/**
 * A fileClient for a JSON file that can keep its servers in more than one
 * place. Each write follows the file: `layout` picks where the server goes
 * from what the file holds, and a server of the same name anywhere else in
 * `containers` is taken out, so a name is never there twice. `drop` names
 * whole keys to take out first, decided over every server in the change.
 */
export function layoutJsonClient(
  spec: Omit<FileClientSpec, 'set' | 'remove' | 'format' | 'notes' | 'read'> & {
    jsonc?: boolean;
    layout(doc: JsonObject | null): JsonLayout;
    /** Every place a server called `name` can be, in this file. */
    containers(doc: JsonObject | null, name: string): string[][];
    /** The containers the app loads servers from, first match wins. Defaults to `containers`. */
    reads?(doc: JsonObject | null, name: string): string[][];
    drop?(doc: JsonObject | null, names: string[]): string[][];
    /** An emptied container to keep, because the file needs it. */
    keep?(doc: JsonObject | null, container: string[]): boolean;
    notes?(doc: JsonObject | null, names: string[]): string[];
    /** Why no server can be written into this file as it is, or undefined when one can. The change is then an error. */
    refuse?(doc: JsonObject | null): string | undefined;
  }
): McpClient {
  const { layout, containers, drop, keep, notes, jsonc, refuse } = spec;
  const parse = (current: string | null) =>
    parseJsonObjectOrNull(current, jsonc ? parseJsonc : JSON.parse);
  const dropped = (current: string | null, names: string[]) => {
    const paths = drop?.(parse(current), names) ?? [];
    return paths.length
      ? (jsonc ? removeJsoncPaths : removeJsonPaths)(current, paths)
      : current;
  };
  const without = (current: string | null, name: string, skip?: string[]) => {
    const doc = parse(current);
    let next = current;
    for (const container of containers(doc, name)) {
      if (skip && sameValue(container, skip)) continue;
      next = removeJsonEntry(
        next,
        container,
        name,
        jsonc,
        path => keep?.(doc, path) ?? false
      );
    }
    return next;
  };
  return fileClient({
    id: spec.id,
    displayName: spec.displayName,
    transports: spec.transports,
    label: spec.label,
    restart: spec.restart,
    detect: spec.detect,
    defaultPath: spec.defaultPath,
    caveats: spec.caveats,
    format: 'json',
    set: (current, server, names) => {
      const refusal = refuse?.(parse(current));
      if (refusal) throw new Error(refusal);
      const base = dropped(current, names);
      const { container, entry } = layout(parse(base));
      return setJsonEntry(
        without(base, server.name, container),
        container,
        server.name,
        entry(server),
        jsonc
      );
    },
    remove: (current, name, names) => {
      const doc = parse(current);
      // A removal of a missing server is a no-op, not an opportunity to
      // migrate containers (which can change which other servers run).
      if (
        !containers(doc, name).some(container => {
          const entries = entryAt(doc, container);
          return (
            isEntry(entries) &&
            Object.prototype.hasOwnProperty.call(entries, name)
          );
        })
      )
        return current;
      return without(dropped(current, names), name);
    },
    read: (current, name) => {
      const doc = parse(current);
      for (const container of (spec.reads ?? containers)(doc, name)) {
        const entry = entryAt(doc, [...container, name]);
        if (entry !== undefined) return entry;
      }
      return undefined;
    },
    ...(notes
      ? {
          notes: (current: string | null, names: string[]) => {
            try {
              return notes(parse(current), names);
            } catch {
              // an unparseable file plans as an error of its own
              return [];
            }
          },
        }
      : {}),
  });
}

/** An entry's command line, in either shape: `command` and `args`, or one `command` array (fx's and OpenCode's `local`). */
export function commandLine(
  entry: Record<string, unknown>
): string[] | undefined {
  const { command, args } = entry;
  if (Array.isArray(command)) {
    return command.every(part => typeof part === 'string')
      ? command
      : undefined;
  }
  if (typeof command !== 'string') return undefined;
  const rest = Array.isArray(args) ? args : [];
  return rest.every(part => typeof part === 'string')
    ? [command, ...rest]
    : undefined;
}

/**
 * AI Gateway Local's stdio bridge, exactly as setup writes it (its program, then `mcp --agent <id>`): the program and
 * the agent, or undefined for any other command line.
 */
export function bridgeOf(
  line: string[] | undefined
): { command: string; agent: string } | undefined {
  if (!line || line.length !== 4) return undefined;
  const [command, mcp, flag, agent] = line as [string, string, string, string];
  const program = command.split(/[\\/]/).pop() ?? '';
  return /^ai-gateway-local(\.exe)?$/.test(program) &&
    mcp === 'mcp' &&
    flag === '--agent' &&
    agent
    ? { command, agent }
    : undefined;
}
