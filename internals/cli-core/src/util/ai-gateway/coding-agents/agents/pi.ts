import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { applyEdits, modify } from 'jsonc-parser';
import type { CodingAgent } from '../types';
import { mergeJson, pathExists, removeJsonPaths } from '../config-files';
import { isLocalToken, isLoopbackHttpUrl } from '../local-proxy';

/**
 * Pi (the open-source terminal coding agent, `@earendil-works/pi-coding-agent`)
 * has a first-class `vercel-ai-gateway` provider — it already knows the gateway
 * base URL and model catalog. We only supply the credential in its auth file,
 * `auth.json`, under the `vercel-ai-gateway` key. Pi creates that file `0600`,
 * so we do the same. Its agent dir is `$PI_CODING_AGENT_DIR` (Pi's own override)
 * or `~/.pi/agent`.
 *
 * Docs: https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/providers.md
 */
function piAgentDir(home: string): string {
  const dir = process.env.PI_CODING_AGENT_DIR;
  return dir && dir.trim() ? dir : join(home, '.pi', 'agent');
}

const PROVIDER = 'vercel-ai-gateway';
const GATEWAY_ORIGIN = 'https://ai-gateway.vercel.sh';

/** `url` at `origin`, with its own path and query. */
function withOrigin(url: string, origin: string): string {
  const parsed = new URL(url);
  const path = parsed.pathname === '/' ? '' : parsed.pathname;
  return `${origin}${path}${parsed.search}`;
}

/**
 * The file with each of the provider's own models whose `baseUrl` `swap` gives
 * a new one for set to it, edited in place. Pi applies the provider's `baseUrl`
 * only to models without one of their own, so those need it too.
 */
function repointModels(
  text: string | null,
  swap: (url: string) => string | undefined
): string | null {
  if (!text?.trim()) return text;
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return text;
  }
  const models = (
    doc as { providers?: Record<string, { models?: unknown } | undefined> }
  )?.providers?.[PROVIDER]?.models;
  if (!Array.isArray(models)) return text;
  let next = text;
  models.forEach((model, index) => {
    const url =
      model && typeof model === 'object'
        ? (model as { baseUrl?: unknown }).baseUrl
        : undefined;
    const to = typeof url === 'string' ? swap(url) : undefined;
    if (to === undefined || to === url) return;
    next = applyEdits(
      next,
      modify(next, ['providers', PROVIDER, 'models', index, 'baseUrl'], to, {
        formattingOptions: { insertSpaces: true, tabSize: 2 },
      })
    );
  });
  return next;
}

/** A model URL alone doesn't show who configured it. A Desktop 2.0 move also installed a Pi local token. */
function hasLocalPiToken(auth: string): boolean {
  try {
    const entry = JSON.parse(readFileSync(auth, 'utf8'))?.[PROVIDER];
    return entry?.type === 'api_key' && isLocalToken(entry.key, 'pi');
  } catch {
    return false;
  }
}

export const pi: CodingAgent = {
  id: 'pi',
  displayName: 'Pi',

  async detect(home) {
    const dir = process.env.PI_CODING_AGENT_DIR;
    return pathExists(dir && dir.trim() ? dir : join(home, '.pi'));
  },

  configPath(ctx) {
    return ctx.overrides?.['pi'] ?? join(piAgentDir(ctx.home), 'auth.json');
  },

  buildPlan(ctx) {
    const path = this.configPath(ctx);
    const models = join(dirname(path), 'models.json');
    return {
      fileChanges: [
        // models.json goes first: whether it is cleaned up is decided by the
        // move's local token in auth.json, which the auth change below
        // replaces. Written in this order, a run that stops partway (or a
        // caller that writes each change as it plans it) leaves that token for
        // the next run to see, so cleanup is never skipped.
        // After a move onto AI Gateway Local, the provider and its models point
        // at the proxy, which refuses a key: put them back on AI Gateway, Pi's
        // own default for the provider. A file that isn't there stays that way.
        {
          path: models,
          label: 'Pi models',
          format: 'json',
          transform: current => {
            if (current === null) return null;
            let doc: unknown;
            try {
              doc = current.trim() ? JSON.parse(current) : undefined;
            } catch {
              return current;
            }
            const url = (
              doc as {
                providers?: Record<string, { baseUrl?: unknown } | undefined>;
              }
            )?.providers?.[PROVIDER]?.baseUrl;
            if (
              typeof url !== 'string' ||
              !isLoopbackHttpUrl(url) ||
              !hasLocalPiToken(path)
            ) {
              return current;
            }
            const proxy = new URL(url);
            // Moves write a bare loopback root, not an arbitrary route on a matching port.
            if (
              proxy.pathname !== '/' ||
              proxy.search ||
              proxy.hash ||
              proxy.username ||
              proxy.password
            ) {
              return current;
            }
            const base =
              removeJsonPaths(current, [['providers', PROVIDER, 'baseUrl']]) ??
              current;
            return (
              repointModels(base, model =>
                isLoopbackHttpUrl(model) &&
                new URL(model).origin === proxy.origin
                  ? withOrigin(model, GATEWAY_ORIGIN)
                  : undefined
              ) ?? base
            );
          },
        },
        {
          path,
          label: 'Pi auth',
          format: 'json',
          mode: 0o600,
          transform: current =>
            mergeJson(current, {
              [PROVIDER]: { type: 'api_key', key: ctx.apiKey },
            }),
        },
      ],
      envExports: [],
      notes: ctx.tokenPass
        ? []
        : [
            'Pi will use the Vercel AI Gateway provider; pick a model with /model or --model.',
          ],
    };
  },
};
