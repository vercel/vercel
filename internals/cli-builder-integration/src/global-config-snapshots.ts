import {
  GLOBAL_CONFIG_SNAPSHOT_FILE_REGEX,
  pathExists,
  writeSnapshots,
} from './snapshot-files';

const GLOBAL_CONFIG_HOST = 'https://global-config.vercel.com';
const GLOBAL_CONFIG_HOSTS = [
  'edge-config.vercel.com',
  'global-config.vercel.com',
];
const GLOBAL_CONFIG_ID_REGEX = /^ecfg_[a-zA-Z0-9]+$/;
const GLOBAL_CONFIG_TOKEN_REGEX = /^[A-Za-z0-9_-]+$/;
const REQUEST_TIMEOUT_MS = 10_000;

interface Output {
  debug(message: string): void;
}

interface GlobalConfigConnection {
  id: string;
  token: string;
}

interface GlobalConfigConnections {
  id: string;
  tokens: string[];
}

export type GlobalConfigSnapshotOutcome = 'written' | 'skipped';

export interface GlobalConfigSnapshotResult {
  id: string;
  outcome: GlobalConfigSnapshotOutcome;
}

/**
 * Fetches every Global Config connected through `env` with its connection
 * tokens, trying each token in turn when one can't read it, and
 * writes it to `<snapshotsDir>/<id>.json` in the same format as the Lambda
 * Layer, so build tools can embed it into the deployment's functions. A
 * Global Config that can't be read, for example because its token was
 * revoked, is skipped and its previous snapshot removed. Nothing is written
 * when `snapshotsDir` is not inside `root` or a path between them is a
 * symlink.
 */
export async function prepareGlobalConfigSnapshots(options: {
  env: Record<string, string | undefined>;
  snapshotsDir: string;
  root: string;
  userAgent?: string;
  fetch?: typeof globalThis.fetch;
  output?: Output;
}): Promise<GlobalConfigSnapshotResult[]> {
  const { env, snapshotsDir, root, userAgent, output } = options;
  const fetchFn = options.fetch ?? globalThis.fetch;

  const connections = findGlobalConfigConnections(env);
  const snapshots = await Promise.all(
    connections.map(async ({ id, tokens }) => {
      for (const token of tokens) {
        const content = await fetchSnapshot(
          { id, token },
          fetchFn,
          userAgent,
          output
        );
        if (content !== undefined) {
          return { id, content };
        }
      }
      return { id, content: undefined };
    })
  );

  const results: GlobalConfigSnapshotResult[] = snapshots.map(snapshot => ({
    id: snapshot.id,
    outcome: snapshot.content === undefined ? 'skipped' : 'written',
  }));
  const files = new Map<string, string>();
  for (const snapshot of snapshots) {
    if (snapshot.content !== undefined) {
      files.set(`${snapshot.id}.json`, snapshot.content);
    }
  }
  if (files.size === 0 && !(await pathExists(snapshotsDir))) {
    return results;
  }

  if (
    !(await writeSnapshots(
      snapshotsDir,
      root,
      files,
      GLOBAL_CONFIG_SNAPSHOT_FILE_REGEX
    ))
  ) {
    output?.debug(
      `global-config: skipping snapshots, ${snapshotsDir} is not a directory inside ${root}`
    );
    return results.map(result => ({ ...result, outcome: 'skipped' }));
  }
  output?.debug(
    `global-config: wrote ${files.size} snapshots to ${snapshotsDir}`
  );

  return results;
}

async function fetchSnapshot(
  connection: GlobalConfigConnection,
  fetchFn: typeof globalThis.fetch,
  userAgent: string | undefined,
  output: Output | undefined
): Promise<string | undefined> {
  try {
    const res = await fetchFn(`${GLOBAL_CONFIG_HOST}/${connection.id}`, {
      headers: {
        authorization: `Bearer ${connection.token}`,
        ...(userAgent ? { 'user-agent': userAgent } : {}),
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) {
      output?.debug(
        `global-config: skipping ${connection.id} (status ${res.status})`
      );
      return undefined;
    }

    const body: unknown = await res.json();
    if (!isEmbeddedGlobalConfig(body)) {
      output?.debug(`global-config: skipping ${connection.id} (invalid body)`);
      return undefined;
    }

    const { purpose, digest, updatedAt, items } = body;
    return JSON.stringify({ purpose, version: 1, digest, updatedAt, items });
  } catch (error) {
    output?.debug(
      `global-config: skipping ${connection.id} (${error instanceof Error ? error.name : 'request failed'})`
    );
    return undefined;
  }
}

function isEmbeddedGlobalConfig(body: unknown): body is {
  purpose?: string;
  digest: string;
  updatedAt: number;
  items: Record<string, unknown>;
} {
  if (typeof body !== 'object' || body === null) {
    return false;
  }
  const { purpose, digest, updatedAt, items } = body as Record<string, unknown>;
  return (
    (purpose === undefined || typeof purpose === 'string') &&
    typeof digest === 'string' &&
    typeof updatedAt === 'number' &&
    typeof items === 'object' &&
    items !== null &&
    !Array.isArray(items)
  );
}

function findGlobalConfigConnections(
  env: Record<string, string | undefined>
): GlobalConfigConnections[] {
  const connections = new Map<string, GlobalConfigConnections>();
  for (const value of Object.values(env)) {
    if (!value) {
      continue;
    }
    const connection = parseGlobalConfigConnection(value);
    if (!connection) {
      continue;
    }
    const existing = connections.get(connection.id);
    if (!existing) {
      connections.set(connection.id, {
        id: connection.id,
        tokens: [connection.token],
      });
    } else if (!existing.tokens.includes(connection.token)) {
      existing.tokens.push(connection.token);
    }
  }
  return [...connections.values()];
}

/**
 * Parses the connection string formats the Vercel API accepts:
 * `https://{edge,global}-config.vercel.com/<id>?token=<token>`,
 * `edge-config:id=<id>&token=<token>` and
 * `flags:edgeConfigId=<id>&edgeConfigToken=<token>`.
 */
function parseGlobalConfigConnection(
  value: string
): GlobalConfigConnection | null {
  let id: string | null = null;
  let token: string | null = null;

  try {
    if (value.startsWith('flags:')) {
      const params = new URLSearchParams(value.slice('flags:'.length));
      id = params.get('edgeConfigId');
      token = params.get('edgeConfigToken');
    } else if (value.startsWith('edge-config:')) {
      const params = new URLSearchParams(value.slice('edge-config:'.length));
      id = params.get('id');
      token = params.get('token');
    } else if (
      GLOBAL_CONFIG_HOSTS.some(host => value.startsWith(`https://${host}/`))
    ) {
      const url = new URL(value);
      id = url.pathname.split('/')[1] ?? null;
      token = url.searchParams.get('token');
    }
  } catch {
    return null;
  }

  if (
    !id ||
    !token ||
    !GLOBAL_CONFIG_ID_REGEX.test(id) ||
    !GLOBAL_CONFIG_TOKEN_REGEX.test(token)
  ) {
    return null;
  }
  return { id, token };
}
