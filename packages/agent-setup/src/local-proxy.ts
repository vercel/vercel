/**
 * The checks every write for AI Gateway Local shares: its root URL and an agent's local token. The MCP entry
 * (`mcp/proxy.ts`) and proxy mode (`proxy.ts`) both use them. No message quotes the value it refuses: they reach
 * logs and screens.
 */

/** `vgl_<agent>_<MAC>`, as AI Gateway Local mints them. The MAC is 32 base64url characters today; a longer one still passes. */
export const LOCAL_TOKEN = /^vgl_([a-z0-9][a-z0-9-]{0,63})_[A-Za-z0-9_-]{32,}$/;

/**
 * The ports AI Gateway Local's profiles listen on by default (7384 release, 7385 alpha, 7386 dev).
 * A port alone does not establish that an existing endpoint is managed by setup.
 */
export const LOCAL_PROXY_PORTS: readonly number[] = [7384, 7385, 7386];

/** Why an input was refused, in words that hold no value. */
export interface LocalProxyProblem {
  reason: 'bad-token' | 'bad-base-url';
  message: string;
}

/** The proxy's origin (`http://127.0.0.1:<port>`) for its root, or why it is not one. Only loopback http. */
export function localProxyRoot(
  baseUrl: string
): { origin: string } | LocalProxyProblem {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return {
      reason: 'bad-base-url',
      message: 'The proxy base URL is not a URL.',
    };
  }
  // The proxy answers only these hosts.
  const loopback = ['127.0.0.1', 'localhost'].includes(url.hostname);
  if (url.protocol !== 'http:' || !loopback) {
    return {
      reason: 'bad-base-url',
      message:
        'The proxy base URL must be http on this machine (127.0.0.1 or localhost).',
    };
  }
  if (
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    return {
      reason: 'bad-base-url',
      message:
        "Pass the proxy's root (http://127.0.0.1:<port>), not a route under it, and no query, fragment or credentials.",
    };
  }
  return { origin: url.origin };
}

/** Why `token` is not a local token for `agent`, or undefined when it is one. */
export function localTokenProblem(
  token: string,
  agent: string
): LocalProxyProblem | undefined {
  const match = LOCAL_TOKEN.exec(token);
  if (!match) {
    return {
      reason: 'bad-token',
      message: 'The token is not an AI Gateway Local token (vgl_<agent>_…).',
    };
  }
  if (match[1] !== agent) {
    return {
      reason: 'bad-token',
      message: `The token is for another agent, not "${agent}".`,
    };
  }
  return undefined;
}

/**
 * Why `path` is not AI Gateway Local's installed program (`<state dir>/bin/ai-gateway-local`), or undefined when it
 * could be: an absolute path to a file of that name, with nothing an agent's config could misread. Agents that run
 * it (Claude Desktop's credential helper and its stdio Kit bridge) get it from the host, never from the environment.
 */
export function aiGatewayLocalBinaryProblem(
  path: string
): { message: string } | undefined {
  const absolute = path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path);
  const name = path.split(/[\\/]/).pop() ?? '';
  if (
    !absolute ||
    /[\u0000-\u001f\u007f]/.test(path) ||
    !/^ai-gateway-local(\.exe)?$/.test(name)
  ) {
    return {
      message:
        "AI Gateway Local's program path must be the absolute path of its installed ai-gateway-local.",
    };
  }
  return undefined;
}

/**
 * A setup a move onto the proxy would not take effect in (Claude Code on Bedrock, a Codex profile with its own
 * provider). Thrown from a proxy plan's transform; `planProxy` returns it as a refusal. The message names settings,
 * never their values.
 */
export class ProxyRefusalError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ProxyRefusalError';
    this.code = code;
  }
}

/**
 * Whether a base URL is AI Gateway's or this proxy's: an agent's provider entry at either is the gateway entry a
 * move repoints, keeping the person's model choice, rather than one it replaces. A loopback URL is the proxy's only
 * on the proxy's own port (`origin`), or when the entry holds a local token (`key`), which only a move onto a proxy
 * writes. Anything else on this machine (LM Studio, Ollama) is the person's own, and stays as it is.
 */
export function atGatewayOrProxy(
  value: unknown,
  proxy: { origin?: string; key?: unknown } = {}
): boolean {
  if (typeof value !== 'string') return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.hostname === 'ai-gateway.vercel.sh') return true;
  if (
    url.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost'].includes(url.hostname)
  ) {
    return false;
  }
  if (typeof proxy.key === 'string' && LOCAL_TOKEN.test(proxy.key)) return true;
  if (!proxy.origin) return false;
  try {
    return new URL(proxy.origin).port === url.port;
  } catch {
    return false;
  }
}
