import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { CodingAgent, EnvExport, FileChange } from '../types';
import {
  mergeJsonc,
  parseJsonc,
  pathExists,
  removeJsoncPaths,
} from '../config-files';
import { GATEWAY_API_KEY_ENV } from '../gateway';
import { isLocalToken, isLoopbackHttpUrl } from '../local-proxy';

/** OpenCode's two global config files, `opencode.json` and `opencode.jsonc`. It loads both, and `.jsonc` wins a key both set. */
export function opencodeConfigPaths(home: string): [string, string] {
  const xdg = process.env.XDG_CONFIG_HOME;
  const base = xdg && isAbsolute(xdg) ? xdg : join(home, '.config');
  return [
    join(base, 'opencode', 'opencode.json'),
    join(base, 'opencode', 'opencode.jsonc'),
  ];
}

/** The config file setup writes: `opencode.json`, or `opencode.jsonc` when that is the only one. */
export function opencodeConfigPath(home: string): string {
  const [json, jsonc] = opencodeConfigPaths(home);
  // A second file beside the person's would hide where settings live.
  return !existsSync(json) && existsSync(jsonc) ? jsonc : json;
}

/** The `vercel` provider's two settings in each shape: V2 `providers.vercel.settings`, V1 `provider.vercel.options`. */
const V2_SETTINGS = ['providers', 'vercel', 'settings'];
const V1_OPTIONS = ['provider', 'vercel', 'options'];

function at(doc: unknown, path: string[]): unknown {
  let node = doc;
  for (const key of path) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) {
      return undefined;
    }
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}

function parsed(current: string | null): unknown {
  // A file that does not parse is reported by the merge.
  try {
    return current?.trim() ? parseJsonc(current) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What a move onto AI Gateway Local left in the `vercel` provider, in either
 * shape: the `vgl_opencode_` local token as its `apiKey`, and a loopback
 * `baseURL` beside it. Key mode takes them out, or OpenCode would keep sending
 * the key to the proxy, which refuses it. A loopback `baseURL` without a local
 * token is the user's own, and stays.
 */
function proxyLeftovers(doc: unknown): string[][] {
  const paths: string[][] = [];
  for (const shape of [V2_SETTINGS, V1_OPTIONS]) {
    const key = at(doc, [...shape, 'apiKey']);
    if (!isLocalToken(key, 'opencode')) continue;
    paths.push([...shape, 'apiKey']);
    const url = at(doc, [...shape, 'baseURL']);
    if (typeof url === 'string' && isLoopbackHttpUrl(url)) {
      paths.push([...shape, 'baseURL']);
    }
  }
  return paths;
}

/**
 * OpenCode has a first-class native `vercel` provider (`@ai-sdk/gateway`), which
 * reads the key from `provider.vercel.options.apiKey` or, like Codex, the
 * `AI_GATEWAY_API_KEY` env var. We deliberately do NOT pin a default model; the
 * user selects one (OpenCode model ids are `vercel/<creator>/<model>` since the
 * gateway's slugs already contain a slash).
 *
 * With Keychain enabled we keep the key out of the config: we declare the
 * `vercel` provider but leave the credential to `AI_GATEWAY_API_KEY`, exported
 * from the shell rc (Keychain-resolved at runtime), so the secret never lands
 * in `opencode.json`.
 *
 * Config: `~/.config/opencode/opencode.json`, or `opencode.jsonc` when that is
 * the one there (honors `$XDG_CONFIG_HOME`).
 * Docs: https://vercel.com/docs/ai-gateway/coding-agents/opencode
 */
export const opencode: CodingAgent = {
  id: 'opencode',
  displayName: 'OpenCode',

  async detect(home) {
    return pathExists(opencodeConfigPath(home));
  },

  configPath(ctx) {
    return ctx.overrides?.['opencode'] ?? opencodeConfigPath(ctx.home);
  },

  buildPlan(ctx) {
    const vercel = ctx.useKeychain ? {} : { options: { apiKey: ctx.apiKey } };
    const envExports: EnvExport[] = ctx.useKeychain
      ? [{ name: GATEWAY_API_KEY_ENV, value: ctx.apiKey }]
      : [];
    const notes = ctx.tokenPass
      ? []
      : [
          'OpenCode can now use the Vercel AI Gateway; pick a model like vercel/<creator>/<model>.',
        ];
    if (ctx.useKeychain) {
      notes.push(
        `Open a new terminal so ${GATEWAY_API_KEY_ENV} is loaded (Keychain-backed).`
      );
    }
    const main = this.configPath(ctx);
    const fileChanges: FileChange[] = [
      {
        path: main,
        label: 'OpenCode config',
        format: 'json',
        ...(ctx.useKeychain ? {} : { mode: 0o600 }),
        transform: current => {
          const leftovers = proxyLeftovers(parsed(current));
          const base = leftovers.length
            ? (removeJsoncPaths(current, leftovers) ?? current)
            : current;
          return mergeJsonc(base, { provider: { vercel } });
        },
      },
    ];
    // OpenCode loads both files, and `.jsonc` wins a key both set: a key or
    // proxy setting left in the other file would outrank or outlive this one.
    // It comes out; the file is never created for it.
    if (!ctx.overrides?.['opencode']) {
      for (const other of opencodeConfigPaths(ctx.home)) {
        if (other === main) continue;
        fileChanges.push({
          path: other,
          label: 'OpenCode config (other file)',
          format: 'json',
          transform: current =>
            removeJsoncPaths(current, [
              ['provider', 'vercel', 'options', 'apiKey'],
              ...proxyLeftovers(parsed(current)),
            ]),
        });
      }
    }
    return { fileChanges, envExports, notes };
  },
};
