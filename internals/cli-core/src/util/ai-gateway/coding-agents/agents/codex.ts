import { basename, dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import type { CodingAgent, WarningContext } from '../types';
import { mergeToml, pathExists, readFileOrNull } from '../config-files';
import {
  GATEWAY_CODEX_BASE_URL,
  GATEWAY_API_KEY_ENV,
  resolveGatewayBaseUrl,
} from '../gateway';
import { isLocalToken } from '../local-proxy';
import { planCodexSessionMigration } from '../migrations/codex-sessions';

/**
 * Codex reads `~/.codex/config.toml`. We add a `vercel` model provider pointing
 * at the gateway's OpenAI-compatible base URL and make it the default provider
 * via the top-level `model_provider` (the top-level `profile = "..."` key is
 * rejected by current Codex). We deliberately do NOT pin a `model` — the user
 * keeps choosing their own. `wire_api` MUST be `responses` — Codex removed Chat
 * Completions support, and the gateway serves the Responses API at
 * `/v1/responses`. The key itself never lands in the TOML; `env_key` names an env
 * var Codex reads at runtime, so we also export it via the shell rc.
 *
 * Docs: https://vercel.com/docs/ai-gateway/coding-agents/openai-codex
 */
/** Config dir: `$CODEX_HOME` (Codex's own override) or `~/.codex`. */
export function codexDir(home: string): string {
  const dir = process.env.CODEX_HOME;
  return dir && dir.trim() ? dir : join(home, '.codex');
}

/** The file, in Codex's config directory, where a Desktop 2.0 move stores the local token. */
export const PROXY_TOKEN_FILE = 'ai-gateway-local-token';

/** Codex rejects env_key beside auth. Only remove credentials installed by Desktop's proxy mode. */
function removeDesktopProxyAuth(current: string | null): string | null {
  if (!current?.trim()) return current;
  let config: {
    model_providers?: Record<
      string,
      {
        auth?: { command?: unknown; args?: unknown };
        experimental_bearer_token?: unknown;
      }
    >;
  };
  try {
    config = parseToml(current) as typeof config;
  } catch {
    // A parse error may include the old token (inline in older Desktop builds).
    throw new Error('existing file is not valid TOML');
  }
  const provider = config.model_providers?.vercel;
  if (!provider) return current;
  const { command, args } = provider.auth ?? {};
  const arg = Array.isArray(args) && args.length === 1 ? args[0] : undefined;
  const removeAuth =
    (command === '/bin/cat' &&
      typeof arg === 'string' &&
      basename(arg) === PROXY_TOKEN_FILE) ||
    (command === '/bin/echo' && isLocalToken(arg, 'codex'));
  const removeBearer = isLocalToken(
    provider.experimental_bearer_token,
    'codex'
  );
  if (!removeAuth && !removeBearer) return current;
  if (removeAuth) delete provider.auth;
  if (removeBearer) delete provider.experimental_bearer_token;

  // The Desktop writer emits ordinary TOML tables. Keep unrelated comments
  // and line endings, but verify the edit against the parsed result before
  // using it (e.g. a manually edited inline or quoted table needs a rewrite).
  let section = '';
  const updated = current
    .split('\n')
    .filter(line => {
      const header = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(?:#.*)?$/.exec(
        line.trimEnd()
      );
      if (header) section = header[1];
      if (
        removeAuth &&
        (section === 'model_providers.vercel.auth' ||
          section.startsWith('model_providers.vercel.auth.'))
      ) {
        return !header && /^\s*(?:#.*)?$/.test(line);
      }
      return !(
        removeBearer &&
        section === 'model_providers.vercel' &&
        /^\s*experimental_bearer_token\s*=/.test(line)
      );
    })
    .join('\n');
  try {
    if (isDeepStrictEqual(parseToml(updated), config)) return updated;
  } catch {
    // Render the parsed document if the file doesn't use standalone tables.
  }
  return `${stringifyToml(config)}\n`;
}

function codexConfigPath(ctx: WarningContext): string {
  return ctx.overrides?.['codex'] ?? join(codexDir(ctx.home), 'config.toml');
}

export const codex: CodingAgent = {
  id: 'codex',
  displayName: 'Codex',
  sessionMigration: { plan: ({ home }) => planCodexSessionMigration(home) },

  async detect(home) {
    return pathExists(codexDir(home));
  },

  configPath: codexConfigPath,

  async warnings(ctx) {
    const path = codexConfigPath(ctx);
    try {
      const current = await readFileOrNull(path);
      const provider = current && parseToml(current).model_provider;
      // The presence of auth.json is enough. Never read sign-in credentials.
      if (
        provider === 'vercel' ||
        (!provider && !(await pathExists(join(dirname(path), 'auth.json'))))
      ) {
        return [];
      }
    } catch {
      // Leave unreadable or malformed files to the normal planning errors.
      return [];
    }
    return [
      {
        code: 'codex-existing-provider',
        impact: 'Setup will switch Codex to Vercel AI Gateway.',
        why: [
          'Codex already has a provider or sign-in file. Requests may be billed through the gateway instead of your current provider.',
        ],
        undo: 'restore the previous model_provider in your Codex config or remove it if it was unset',
        confirm: 'Switch Codex to Vercel AI Gateway?',
      },
    ];
  },

  buildPlan(ctx) {
    const path = this.configPath(ctx);
    return {
      fileChanges: [
        {
          path,
          label: 'Codex config',
          format: 'toml',
          transform: current =>
            mergeToml(removeDesktopProxyAuth(current), {
              model_provider: 'vercel',
              model_providers: {
                vercel: {
                  name: 'Vercel AI Gateway',
                  base_url: resolveGatewayBaseUrl(
                    ctx.baseUrlOverride,
                    GATEWAY_CODEX_BASE_URL
                  ),
                  env_key: GATEWAY_API_KEY_ENV,
                  wire_api: 'responses',
                },
              },
            }),
        },
        // A move's token file, emptied: a plan can't delete a file, and the
        // token has no use once the move's auth command is gone. One that isn't
        // there stays that way.
        {
          path: join(dirname(path), PROXY_TOKEN_FILE),
          label: 'Codex local token',
          format: 'text',
          mode: 0o600,
          transform: current => (current?.trim() ? '' : current),
        },
      ],
      envExports: [{ name: GATEWAY_API_KEY_ENV, value: ctx.apiKey }],
      notes: [
        'Codex now defaults to the Vercel AI Gateway; pick a model with --model or in config.',
        `Open a new terminal so ${GATEWAY_API_KEY_ENV} is loaded, or run: export ${GATEWAY_API_KEY_ENV}=<key>`,
      ],
    };
  },
};
