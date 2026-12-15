import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as tomlParse } from 'smol-toml';
import { CODING_AGENTS, getAgentById } from './agents';
import { buildSetupPlan, type OwnedFileChange, type SetupPlan } from './apply';
import { parseJsonc, UnsafeConfigPathError } from './config-files';
import { localProxyRoot, localTokenProblem } from './local-proxy';
import type { Model, TopModel } from './models';
import type { CodingAgent, ProxyFilesSupport } from './types';

export {
  LOCAL_PROXY_PORTS,
  LOCAL_TOKEN,
  ProxyRefusalError,
  localProxyRoot,
  localTokenProblem,
  type LocalProxyProblem,
} from './local-proxy';

/** The agents a move onto AI Gateway Local can set up with their settings files alone. */
export function proxyAgents(): CodingAgent[] {
  return CODING_AGENTS.filter(
    agent => agent.proxy?.kind === 'files' && !agent.proxy.unavailableReason?.()
  );
}

/** Every file a proxy plan for the agent may create or change, in `home`. Empty for an agent with no file plan. */
export function proxyFiles(agentId: string, home: string): string[] {
  const proxy = getAgentById(agentId)?.proxy;
  return proxy?.kind === 'files' ? proxy.files(home) : [];
}

export type ProxyPlanResult =
  | { status: 'planned'; agentId: string; plan: SetupPlan; files: string[] }
  | { status: 'refused'; agentId: string; code: string; message: string };

export interface PlanProxyInput {
  home: string;
  /** The proxy's root, `http://127.0.0.1:<port>`, with no route: each agent's route is added here. */
  baseUrl: string;
  /** The agent's local token, `vgl_<agentId>_…`. */
  token: string;
  topModels?: TopModel[];
  gatewayModels?: Model[];
  /** More changes for the same write (the `kit` MCP entry, say). Their files must be in the host's allowlist too. */
  extraChanges?: OwnedFileChange[];
  /** AI Gateway Local's installed program, for agents whose settings run it (Claude Desktop). See `ProxyPlanInput`. */
  binary?: string;
}

/**
 * The plan that points one agent at AI Gateway Local with its local token, in its settings files only: no shell
 * file, no Keychain, no setup history. A setup the move would not take effect in, a base URL that is not the
 * proxy's root or a token that is not the agent's is refused, in words that quote no value. Reads files; writes
 * nothing. Apply it with the host's own writer (or `applySetupPlan`).
 */
export async function planProxy(
  agentId: string,
  input: PlanProxyInput
): Promise<ProxyPlanResult> {
  const refused = (code: string, message: string): ProxyPlanResult => ({
    status: 'refused',
    agentId,
    code,
    message,
  });
  const agent = getAgentById(agentId);
  const proxy = agent?.proxy;
  if (!agent || !proxy || proxy.kind !== 'files') {
    return refused(
      'not-supported',
      `Setup can't move ${agent?.displayName ?? 'that agent'} onto AI Gateway Local with its settings files.`
    );
  }
  const unavailable = proxy.unavailableReason?.();
  if (unavailable) return refused('platform-unsupported', unavailable);
  const root = localProxyRoot(input.baseUrl);
  if ('reason' in root) return refused(root.reason, root.message);
  const bad = localTokenProblem(input.token, agentId);
  if (bad) return refused(bad.reason, bad.message);

  const { home, token } = input;
  const files = proxy.files(home);
  const allowed = new Set(files.map(file => resolve(file)));
  const own: OwnedFileChange[] = proxy
    .plan({
      home,
      baseUrl: root.origin,
      token,
      topModels: input.topModels,
      gatewayModels: input.gatewayModels,
      ...(input.binary !== undefined ? { binary: input.binary } : {}),
    })
    .map(change => ({
      ...change,
      owner: agent.displayName,
      ownerIds: [agent.id],
      proxy: true,
    }));
  for (const change of own) {
    if (!allowed.has(resolve(change.path))) {
      throw new Error(
        `${agent.displayName}'s proxy plan names a file outside its list.`
      );
    }
  }
  let plan: SetupPlan;
  try {
    plan = await buildSetupPlan(
      [],
      { apiKey: token, home, useKeychain: false },
      [],
      { extraChanges: [...own, ...(input.extraChanges ?? [])] }
    );
  } catch (error) {
    if (error instanceof UnsafeConfigPathError)
      return refused('unsafe-write-path', error.message);
    throw error;
  }
  plan.verifyUnchanged = true;
  // A coded refusal first (it says what to change), then any other error: a plan with a file it can't write
  // would still write the others, and the token could land while the base URL stays where it was.
  const refusal =
    plan.changes.find(change => change.errorCode) ??
    plan.changes.find(change => change.status === 'error');
  if (refusal) {
    return refused(
      refusal.errorCode ?? 'unwritable',
      refusal.error ?? `${refusal.label} can't be changed.`
    );
  }
  checkGuarantees(agent, plan, allowed, token);
  checkEndpoint(agent, proxy, plan, files, `${root.origin}${proxy.route}`);
  return { status: 'planned', agentId, plan, files };
}

/** A file's text as the plan leaves it: its planned `next`, or the file as it is when the plan doesn't change it. */
function planned(plan: SetupPlan, path: string): string | null {
  const change = plan.changes.find(c => resolve(c.path) === resolve(path));
  if (change) return change.next;
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/**
 * The plan's files, read back the way the agent reads them, point model calls at the proxy's route. Every agent's
 * transforms are written to make this so; a plan that doesn't is a bug here, and a host must not write it.
 */
function checkEndpoint(
  agent: CodingAgent,
  proxy: ProxyFilesSupport,
  plan: SetupPlan,
  files: string[],
  expected: string
): void {
  const docs = files.map(path => {
    const text = planned(plan, path);
    if (!text?.trim()) return undefined;
    try {
      return path.endsWith('.toml') ? tomlParse(text) : parseJsonc(text);
    } catch {
      return undefined;
    }
  });
  const endpoint = proxy.endpoint(docs)?.replace(/\/$/, '');
  if (endpoint !== expected.replace(/\/$/, '')) {
    throw new Error(
      `${agent.displayName}'s proxy plan does not point it at the proxy.`
    );
  }
}

/** What every proxy plan promises its host. A violation is a bug in this package, not in the person's files. */
function checkGuarantees(
  agent: CodingAgent,
  plan: SetupPlan,
  allowed: Set<string>,
  token: string
): void {
  const bug = (what: string) => {
    throw new Error(`${agent.displayName}'s proxy plan ${what}.`);
  };
  if (plan.envExports.length || plan.shellRcPath !== undefined) {
    bug('would write the shell environment');
  }
  for (const change of plan.changes) {
    if (!allowed.has(resolve(change.path))) continue;
    if (change.next?.includes(token) && change.mode !== 0o600) {
      bug('writes the token to a file that is not owner-only');
    }
    if (change.error?.includes(token)) bug('quotes the token in an error');
  }
  for (const entry of plan.notes) {
    if (entry.notes.some(note => note.includes(token))) {
      bug('quotes the token in a note');
    }
  }
}
