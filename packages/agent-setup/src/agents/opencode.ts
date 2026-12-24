import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { CodingAgent, EnvExport, FileChange } from '../types';
import {
  mergeJsonc,
  parseJsonc,
  pathExists,
  removeJsoncPaths,
} from '../config-files';
import { GATEWAY_API_KEY_ENV, codingAgentDocsUrl } from '../gateway';
import { LOCAL_TOKEN, atGatewayOrProxy } from '../local-proxy';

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

/** The two config files in `home` alone, as OpenCode reads them with no XDG_CONFIG_HOME. */
function opencodeHomeConfigPaths(home: string): [string, string] {
  const dir = join(home, '.config', 'opencode');
  return [join(dir, 'opencode.json'), join(dir, 'opencode.jsonc')];
}

/** The `vercel` provider's two settings in each shape: V2 `providers.vercel.settings`, V1 `provider.vercel.options`. */
const V2_SETTINGS = ['providers', 'vercel', 'settings'];
const V1_OPTIONS = ['provider', 'vercel', 'options'];
const SETTINGS = ['baseURL', 'apiKey'];

const at = (doc: unknown, path: string[]): unknown => {
  let node = doc;
  for (const key of path) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) {
      return undefined;
    }
    node = (node as Record<string, unknown>)[key];
  }
  return node;
};

const isEntry = (value: unknown) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * What a move onto AI Gateway Local left in the `vercel` provider, in either shape: the local token as its
 * `apiKey`, and the proxy's `baseURL` beside it. Key mode takes them out, or OpenCode would keep sending the key
 * to the proxy, which refuses it. A loopback `baseURL` without a local token is the person's own, and stays.
 */
function proxyLeftovers(doc: unknown): string[][] {
  const paths: string[][] = [];
  for (const shape of [V2_SETTINGS, V1_OPTIONS]) {
    const key = at(doc, [...shape, 'apiKey']);
    if (typeof key !== 'string' || !LOCAL_TOKEN.test(key)) continue;
    paths.push([...shape, 'apiKey']);
    const url = at(doc, [...shape, 'baseURL']);
    if (typeof url === 'string' && atGatewayOrProxy(url, { key })) {
      paths.push([...shape, 'baseURL']);
    }
  }
  return paths;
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
  docsUrl: codingAgentDocsUrl('opencode'),

  async detect(home) {
    return pathExists(opencodeConfigPath(home));
  },

  configPath(ctx) {
    return ctx.overrides?.['opencode'] ?? opencodeConfigPath(ctx.home);
  },

  // The built-in `vercel` provider repointed at <root>/v1 with the token as its key. OpenCode 2 talks to AI
  // Gateway in each model's own protocol under that base (`/v1/messages`, `/v1/responses`), its default being
  // https://ai-gateway.vercel.sh/v1. An OpenCode 1 build, whose gateway SDK posts to `<base>/language-model`
  // under /v4/ai or /v3/ai, would need another base. Written in the shape the file uses: V2's `providers.vercel.settings` when
  // the file has that entry, V1's `provider.vercel.options` (which V2 still reads) otherwise. The other config
  // file loses the two settings in either shape, since `.jsonc` wins a key both set.
  proxy: {
    kind: 'files',
    route: '/v1',
    files: home => opencodeHomeConfigPaths(home),
    relocatedBy: [
      { env: 'XDG_CONFIG_HOME', dir: home => join(home, '.config') },
    ],
    plan({ home, baseUrl, token }) {
      const [json, jsonc] = opencodeHomeConfigPaths(home);
      const target = !existsSync(json) && existsSync(jsonc) ? jsonc : json;
      const other = target === json ? jsonc : json;
      const values = { baseURL: `${baseUrl}/v1`, apiKey: token };
      const remove = (shape: string[]) => SETTINGS.map(key => [...shape, key]);
      return [
        {
          path: target,
          label: 'OpenCode config',
          format: 'json',
          mode: 0o600,
          transform: current => {
            const doc = parsed(current);
            const v2 = isEntry(at(doc, ['providers', 'vercel']));
            const merged = mergeJsonc(
              current,
              v2
                ? { providers: { vercel: { settings: values } } }
                : { provider: { vercel: { options: values } } }
            );
            return v2
              ? (removeJsoncPaths(merged, remove(V1_OPTIONS)) ?? merged)
              : merged;
          },
          notes: () => [
            'OpenCode reaches the proxy at /v1, as OpenCode 2 reaches AI Gateway. An OpenCode 1 build would need updating first.',
            // Checked against OpenCode 2.2.5: the variable wins over the file's apiKey; a key saved in the old
            // auth.json does not.
            `${GATEWAY_API_KEY_ENV} in OpenCode's environment outranks this key, so where it is set OpenCode keeps sending that key, which the proxy refuses. Unset it where OpenCode runs.`,
          ],
        },
        {
          path: other,
          label: 'OpenCode config',
          format: 'json',
          transform: current =>
            current === null
              ? null
              : removeJsoncPaths(current, [
                  ...remove(V2_SETTINGS),
                  ...remove(V1_OPTIONS),
                ]),
        },
      ];
    },
    endpoint(docs) {
      const [json, jsonc] = docs;
      for (const shape of [V2_SETTINGS, V1_OPTIONS]) {
        for (const doc of [jsonc, json]) {
          const url = at(doc, [...shape, 'baseURL']);
          if (typeof url === 'string') return url;
        }
      }
      return undefined;
    },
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
    // OpenCode loads both files, and `.jsonc` wins a key both set: a key left in the other
    // file (an earlier setup wrote there while it was the only one) would outrank or outlive
    // this one. It comes out; the file is never created for it.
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
