import { accessSync, constants } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import type { CodingAgent, EnvExport } from '../types';
import { mergeToml, pathExists, removeTomlPaths } from '../config-files';
import {
  GATEWAY_CODEX_BASE_URL,
  GATEWAY_API_KEY_ENV,
  resolveGatewayBaseUrl,
  codingAgentDocsUrl,
} from '../gateway';
import {
  DEFAULT_KEYCHAIN_ITEM,
  keychainAuthCommand,
  keychainItemOfCommand,
  type KeychainItem,
} from '../keychain';
import { ProxyRefusalError } from '../local-proxy';
import {
  CODEX_SESSIONS_LABEL,
  planCodexSessionMigration,
} from '../migrations/codex-sessions';

/**
 * Codex reads `~/.codex/config.toml`. We add a `vercel` model provider pointing
 * at the gateway's OpenAI-compatible base URL and make it the default provider
 * via the top-level `model_provider` (the top-level `profile = "..."` key is
 * rejected by current Codex). We deliberately do NOT pin a `model` — the user
 * keeps choosing their own. `wire_api` MUST be `responses` — Codex removed Chat
 * Completions support, and the gateway serves the Responses API at
 * `/v1/responses`. The key itself never lands in the TOML; `env_key` names an env
 * var Codex reads at runtime, so we also export it via the shell rc. With
 * Keychain and `keychainCommands`, the provider's `auth` command reads the key
 * instead, so it works however Codex is started (the Codex app from the Dock
 * too). Codex refuses a provider with both, so whichever this setup didn't write
 * goes; an `auth` command the person wrote stays, with its own login.
 *
 * Docs: https://vercel.com/docs/ai-gateway/coding-agents/openai-codex
 */
/** Config dir: `$CODEX_HOME` (Codex's own override) or `~/.codex`. */
export function codexDir(home: string): string {
  const dir = process.env.CODEX_HOME;
  return dir && dir.trim() ? dir : join(home, '.codex');
}

const PROVIDER = 'vercel';

/**
 * On the proxy, Codex gets the agent's local token from an `auth` command that prints it. Codex fetches a
 * custom provider's model catalog (`<base_url>/models`) only when the provider has an `auth` command: with
 * `experimental_bearer_token` or `env_key` its picker shows only its bundled OpenAI models. The command reads
 * the token from an owner-only file beside the config (PROXY_TOKEN_FILE), so the token is never in a process's
 * arguments, where other accounts on the machine could read it.
 */
export const PROXY_TOKEN_COMMAND = '/bin/cat';

/** The file, in Codex's config directory, that a move keeps the local token in for PROXY_TOKEN_COMMAND. */
export const PROXY_TOKEN_FILE = 'ai-gateway-local-token';

/** 0.2.0-proxy.4 and .5 put the token itself in the command's arguments: still a move's, for key mode and a new move. */
const OLD_TOKEN_COMMAND = '/bin/echo';

/** The `auth` table a move writes: a command that prints the token file. */
function proxyAuth(file: string): { command: string; args: string[] } {
  return { command: PROXY_TOKEN_COMMAND, args: [file] };
}

/** Whether an `auth` table is one a move writes: the token file's, or an older move's echo of a local token. */
function isProxyAuth(auth: unknown): boolean {
  if (typeof auth !== 'object' || auth === null) return false;
  const { command, args } = auth as { command?: unknown; args?: unknown };
  if (!Array.isArray(args) || args.length !== 1 || typeof args[0] !== 'string')
    return false;
  if (command === PROXY_TOKEN_COMMAND)
    return basename(args[0]) === PROXY_TOKEN_FILE;
  return command === OLD_TOKEN_COMMAND && args[0].startsWith('vgl_');
}

type Provider = { auth?: { command?: unknown; args?: unknown } };

function existingProvider(current: string | null): Provider | undefined {
  if (!current?.trim()) return undefined;
  try {
    const parsed = parseToml(current) as {
      model_providers?: Record<string, Provider>;
    };
    const found = parsed.model_providers?.[PROVIDER];
    return typeof found === 'object' && found !== null ? found : undefined;
  } catch {
    // mergeToml reports a file it can't parse.
    return undefined;
  }
}

type Parsed = {
  profile?: unknown;
  profiles?: Record<string, { model_provider?: unknown } | undefined>;
  model_provider?: unknown;
  model_providers?: Record<string, { base_url?: unknown } | undefined>;
};

/** The provider Codex uses: its profile's, or else the top-level one. */
function selectedProvider(config: Parsed | undefined): unknown {
  const profile = config?.profile;
  const picks =
    typeof profile === 'string'
      ? config?.profiles?.[profile]?.model_provider
      : undefined;
  return picks ?? config?.model_provider;
}

export const codex: CodingAgent = {
  id: 'codex',
  displayName: 'Codex',
  docsUrl: codingAgentDocsUrl('openai-codex'),
  sessionMigration: {
    label: CODEX_SESSIONS_LABEL,
    plan: ({ home }) => planCodexSessionMigration(home),
  },

  async detect(home) {
    return pathExists(codexDir(home));
  },

  // Key mode's provider reads the key from a shell variable or the Keychain. On the proxy the provider's `auth`
  // command prints the token (see PROXY_TOKEN_COMMAND); `env_key`, any other `auth` and an older move's
  // `experimental_bearer_token` go.
  proxy: {
    kind: 'files',
    unavailableReason() {
      if (process.platform === 'win32') {
        return 'Codex proxy setup is not available on native Windows. Use AI Gateway with an API key instead.';
      }
      try {
        accessSync(PROXY_TOKEN_COMMAND, constants.X_OK);
      } catch {
        return 'Codex proxy setup needs an executable /bin/cat to read its token file.';
      }
      return undefined;
    },
    route: '/codex/v1',
    files: home => [
      join(home, '.codex', 'config.toml'),
      join(home, '.codex', PROXY_TOKEN_FILE),
    ],
    relocatedBy: [{ env: 'CODEX_HOME', dir: home => join(home, '.codex') }],
    plan({ home, baseUrl, token }) {
      const tokenFile = join(home, '.codex', PROXY_TOKEN_FILE);
      return [
        {
          path: join(home, '.codex', 'config.toml'),
          label: 'Codex config',
          format: 'toml',
          // It holds a token now.
          mode: 0o600,
          transform: current => {
            let parsed: Parsed | undefined;
            try {
              parsed = current?.trim()
                ? (parseToml(current) as Parsed)
                : undefined;
            } catch {
              throw new ProxyRefusalError(
                'unreadable',
                "Codex's config could not be read, so nothing would change. Fix the file, then preview again."
              );
            }
            // A profile that picks its own provider outranks the default one a move sets.
            const profile = parsed?.profile;
            const picks =
              typeof profile === 'string'
                ? parsed?.profiles?.[profile]?.model_provider
                : undefined;
            if (picks !== undefined && picks !== PROVIDER) {
              throw new ProxyRefusalError(
                'profile-provider',
                "Codex's profile picks its own provider, so a move would not take effect. Change the profile, then preview again."
              );
            }
            // Codex refuses `auth` alongside either of these. Any other `auth` goes whole first, so none of its
            // keys (a timeout, a refresh interval) stay with the new command; this move's own stays as written.
            const auth = existingProvider(current)?.auth;
            const same =
              typeof auth === 'object' &&
              auth !== null &&
              Object.keys(auth).length === 2 &&
              auth.command === PROXY_TOKEN_COMMAND &&
              Array.isArray(auth.args) &&
              auth.args.length === 1 &&
              auth.args[0] === tokenFile;
            // Codex also refuses `auth` beside `requires_openai_auth`.
            const stale = [
              ['model_providers', PROVIDER, 'env_key'],
              ['model_providers', PROVIDER, 'experimental_bearer_token'],
              ['model_providers', PROVIDER, 'requires_openai_auth'],
              ...(same ? [] : [['model_providers', PROVIDER, 'auth']]),
            ];
            const cleaned = removeTomlPaths(current, stale) ?? current;
            return mergeToml(cleaned, {
              model_provider: PROVIDER,
              model_providers: {
                [PROVIDER]: {
                  name: 'Vercel AI Gateway',
                  base_url: `${baseUrl}/codex/v1`,
                  wire_api: 'responses',
                  auth: proxyAuth(tokenFile),
                },
              },
            });
          },
        },
        {
          path: tokenFile,
          label: 'Codex local token',
          format: 'text',
          mode: 0o600,
          transform: () => `${token}\n`,
        },
      ];
    },
    endpoint(docs) {
      const config = docs[0] as Parsed | undefined;
      const selected = selectedProvider(config);
      const url =
        typeof selected === 'string'
          ? config?.model_providers?.[selected]?.base_url
          : undefined;
      return typeof url === 'string' ? url : undefined;
    },
  },

  configPath(ctx) {
    return ctx.overrides?.['codex'] ?? join(codexDir(ctx.home), 'config.toml');
  },

  buildPlan(ctx) {
    const path = this.configPath(ctx);
    const items: KeychainItem[] = [
      DEFAULT_KEYCHAIN_ITEM,
      ...(ctx.keychain ? [ctx.keychain] : []),
    ];
    const keychain = Boolean(ctx.useKeychain && ctx.keychainCommands);
    const provider = (current: string | null) => {
      const found = existingProvider(current)?.auth;
      // A move's `auth` prints the local token: key mode takes it out, as it was never the person's.
      const moved = isProxyAuth(found);
      const auth = moved ? undefined : found;
      const ours =
        typeof auth === 'object' &&
        auth !== null &&
        keychainItemOfCommand(auth.command, auth.args, items) !== undefined;
      const theirs = auth !== undefined && !ours;
      const table: Record<string, unknown> = {
        name: 'Vercel AI Gateway',
        base_url: resolveGatewayBaseUrl(
          ctx.baseUrlOverride,
          GATEWAY_CODEX_BASE_URL
        ),
        ...(theirs || keychain ? {} : { env_key: GATEWAY_API_KEY_ENV }),
        wire_api: 'responses',
        ...(keychain && !theirs
          ? {
              auth: keychainAuthCommand(ctx.keychain),
            }
          : {}),
      };
      const stale = [
        ...(theirs || keychain
          ? [
              ['model_providers', PROVIDER, 'env_key'],
              // Codex refuses an `auth` command beside it.
              ...(keychain && !theirs
                ? [['model_providers', PROVIDER, 'requires_openai_auth']]
                : []),
            ]
          : ours
            ? [['model_providers', PROVIDER, 'auth']]
            : []),
        // Only a move onto AI Gateway Local writes it (older versions), with the agent's local token, and Codex
        // sends it over the key: left after a move, AI Gateway would get the token and refuse it.
        ['model_providers', PROVIDER, 'experimental_bearer_token'],
      ];
      return { table, stale, moved };
    };
    const envExports: EnvExport[] = keychain
      ? []
      : [{ name: GATEWAY_API_KEY_ENV, value: ctx.apiKey }];
    return {
      fileChanges: [
        {
          path,
          label: 'Codex config',
          format: 'toml',
          transform: current => {
            const { table, stale, moved } = provider(current);
            // The move's command goes whole before the merge, so the Keychain's `auth` doesn't inherit its args.
            const base = moved
              ? (removeTomlPaths(current, [
                  ['model_providers', PROVIDER, 'auth'],
                ]) ?? current)
              : current;
            const merged = mergeToml(base, {
              model_provider: PROVIDER,
              model_providers: { [PROVIDER]: table },
            });
            return removeTomlPaths(merged, stale) ?? merged;
          },
        },
        // A move's token file, emptied: a plan can't delete a file, and the token has no use once the move's
        // command is gone. One that isn't there stays that way.
        {
          path: join(dirname(path), PROXY_TOKEN_FILE),
          label: 'Codex local token',
          format: 'text',
          mode: 0o600,
          transform: current => (current?.trim() ? '' : current),
        },
      ],
      envExports,
      notes: [
        'Codex now defaults to the Vercel AI Gateway; pick a model with --model or in config.',
        keychain
          ? "Codex reads the key from the Keychain with its provider's auth command."
          : `Open a new terminal so ${GATEWAY_API_KEY_ENV} is loaded, or run: export ${GATEWAY_API_KEY_ENV}=<key>`,
      ],
    };
  },
};
