import { join } from 'node:path';
import type { CodingAgent, EnvExport, FileChange } from '../types';
import { mergeJson, pathExists, removeJsonPaths } from '../config-files';
import {
  GATEWAY_CLAUDE_CODE_BASE_URL,
  resolveGatewayBaseUrl,
  codingAgentDocsUrl,
} from '../gateway';
import {
  DEFAULT_KEYCHAIN_ITEM,
  keychainCommand,
  keychainItemOfCommand,
} from '../keychain';
import { ProxyRefusalError } from '../local-proxy';
import {
  CLAUDE_DESKTOP_SESSIONS_LABEL,
  planClaudeDesktopSessionMigration,
} from '../migrations/claude-desktop-sessions';

/**
 * Claude Code reads env vars from the `env` object in `~/.claude/settings.json`.
 * It speaks the gateway's Anthropic-compatible endpoint, so the base URL has NO
 * `/v1` (the Anthropic SDK appends `/v1/messages`). `ANTHROPIC_API_KEY` must be
 * emptied because it takes precedence over `ANTHROPIC_AUTH_TOKEN`.
 *
 * Claude Code disables tool search when `ANTHROPIC_BASE_URL` is not
 * first-party, which loads every MCP tool schema into context on every turn.
 * The gateway forwards `tool_reference` blocks, so `ENABLE_TOOL_SEARCH`
 * overrides that default:
 * https://code.claude.com/docs/en/agent-sdk/tool-search#configure-tool-search
 *
 * With Keychain enabled we keep the token out of `settings.json` and export
 * `ANTHROPIC_AUTH_TOKEN` from the shell rc (resolved from the Keychain) instead,
 * so the secret never lands in the config file. With `keychainCommands` its
 * `apiKeyHelper` reads the token from the Keychain instead, so it works however
 * Claude Code is started, not only from a shell that loaded the rc.
 *
 * Docs: https://vercel.com/docs/ai-gateway/coding-agents/claude-code
 */
/** Config dir: `$CLAUDE_CONFIG_DIR` (Claude Code's own override) or `~/.claude`. */
export function claudeDir(home: string): string {
  const dir = process.env.CLAUDE_CONFIG_DIR;
  return dir && dir.trim() ? dir : join(home, '.claude');
}

/** On one of these, Claude Code sends its requests to that cloud and ignores the base URL. */
const CLOUD_PROVIDERS = [
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
];

function cloudProviderOf(current: string | null): string | undefined {
  let env: unknown;
  try {
    env = current?.trim() ? JSON.parse(current)?.env : undefined;
  } catch {
    // The merge says the file does not parse.
    return undefined;
  }
  if (!env || typeof env !== 'object' || Array.isArray(env)) return undefined;
  const values = env as Record<string, unknown>;
  return CLOUD_PROVIDERS.find(
    name =>
      values[name] !== undefined &&
      !['', '0', 'false'].includes(String(values[name]))
  );
}

export const claudeCode: CodingAgent = {
  id: 'claude-code',
  displayName: 'Claude Code',
  docsUrl: codingAgentDocsUrl('claude-code'),
  sessionMigration: {
    label: CLAUDE_DESKTOP_SESSIONS_LABEL,
    plan: ({ home }) => planClaudeDesktopSessionMigration(home),
  },

  async detect(home) {
    return pathExists(claudeDir(home));
  },

  // Key mode's file with the token in the file, at <root>/claude-code, and any apiKeyHelper taken out whoever
  // wrote it: Claude Code would ask it for a key, which the proxy refuses.
  proxy: {
    kind: 'files',
    route: '/claude-code',
    files: home => [join(home, '.claude', 'settings.json')],
    relocatedBy: [
      { env: 'CLAUDE_CONFIG_DIR', dir: home => join(home, '.claude') },
    ],
    plan({ home, baseUrl, token }) {
      const settings = join(home, '.claude', 'settings.json');
      const { fileChanges } = claudeCode.buildPlan({
        apiKey: token,
        home,
        baseUrlOverride: `${baseUrl}/claude-code`,
        useKeychain: false,
        overrides: { 'claude-code': settings },
      });
      const refuse: FileChange = {
        path: settings,
        label: 'Claude Code settings',
        format: 'json',
        transform: current => {
          const cloud = cloudProviderOf(current);
          if (cloud) {
            throw new ProxyRefusalError(
              'cloud-provider',
              `Claude Code's settings set ${cloud}, so it sends its requests to that cloud and a move would not take effect. Remove it from the settings' env, then preview again.`
            );
          }
          return current;
        },
        // Exported in the shell, as Bedrock setups usually are, they are out of the file's reach.
        notes: () => [
          `Claude Code sends its requests to a cloud provider when ${CLOUD_PROVIDERS.join(', ')} is set in its environment, whatever its settings say, and a move can't see or change the shell. Unset them where Claude Code runs.`,
        ],
      };
      return [
        refuse,
        ...fileChanges,
        {
          path: settings,
          label: 'Claude Code settings',
          format: 'json',
          transform: current => removeJsonPaths(current, [['apiKeyHelper']]),
        },
      ];
    },
    endpoint(docs) {
      const env = (docs[0] as { env?: { ANTHROPIC_BASE_URL?: unknown } })?.env;
      const url = env?.ANTHROPIC_BASE_URL;
      return typeof url === 'string' ? url : undefined;
    },
  },

  configPath(ctx) {
    return (
      ctx.overrides?.['claude-code'] ??
      join(claudeDir(ctx.home), 'settings.json')
    );
  },

  buildPlan(ctx) {
    const path = this.configPath(ctx);
    const env: Record<string, string> = {
      ANTHROPIC_BASE_URL: resolveGatewayBaseUrl(
        ctx.baseUrlOverride,
        GATEWAY_CLAUDE_CODE_BASE_URL
      ),
      ANTHROPIC_API_KEY: '',
      CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: '1',
      ENABLE_TOOL_SEARCH: 'true',
    };
    const envExports: EnvExport[] = [];
    const settings: Record<string, unknown> = { env };
    const helper = Boolean(ctx.useKeychain && ctx.keychainCommands);
    if (helper) {
      settings.apiKeyHelper = keychainCommand(ctx.keychain);
    } else if (ctx.useKeychain) {
      envExports.push({ name: 'ANTHROPIC_AUTH_TOKEN', value: ctx.apiKey });
    } else {
      env.ANTHROPIC_AUTH_TOKEN = ctx.apiKey;
    }
    // What an earlier setup left that would win over this one: a token in the file outranks the shell and the helper,
    // so with Keychain it goes; a helper setup wrote goes when this run doesn't write one. The person's own stays.
    const stale = (merged: string): string[][] => {
      const written = (JSON.parse(merged) as { apiKeyHelper?: unknown })
        .apiKeyHelper;
      const ours =
        !helper &&
        keychainItemOfCommand(written, undefined, [
          DEFAULT_KEYCHAIN_ITEM,
          ...(ctx.keychain ? [ctx.keychain] : []),
        ]);
      return [
        ...(ctx.useKeychain ? [['env', 'ANTHROPIC_AUTH_TOKEN']] : []),
        ...(ours ? [['apiKeyHelper']] : []),
      ];
    };
    return {
      fileChanges: [
        {
          path,
          label: 'Claude Code settings',
          format: 'json',
          // When the token is written into the file (non-Keychain path, e.g.
          // always on Linux) restrict the file to 0600 so the gateway secret
          // isn't world/group-readable, matching the other secret-bearing agents.
          ...(ctx.useKeychain ? {} : { mode: 0o600 }),
          transform: current => {
            const merged = mergeJson(current, settings);
            return removeJsonPaths(merged, stale(merged)) ?? merged;
          },
        },
      ],
      envExports,
      // The helper reads the token now; an export an earlier setup left in the rc would outrank it.
      ...(helper ? { retiredEnv: ['ANTHROPIC_AUTH_TOKEN'] } : {}),
      notes: [
        ...(helper
          ? [
              'Claude Code reads the token from the Keychain (apiKeyHelper).',
              'Restart Claude Code to pick up the new settings.',
            ]
          : ctx.useKeychain
            ? [
                'The Anthropic auth token is read from your shell environment (Keychain-backed).',
                'Open a new terminal so ANTHROPIC_AUTH_TOKEN is loaded, then restart Claude Code.',
              ]
            : ['Restart Claude Code to pick up the new settings.']),
        `This command does not configure the Claude Desktop app. To route it through AI Gateway, switch it yourself: in the app menu, choose Help → Troubleshooting → Enable Developer Mode…, then Developer → Configure Third-Party Inference… See ${codingAgentDocsUrl('claude-code')}#with-the-claude-desktop-app`,
        'After the Claude Desktop app has launched once on the gateway, re-run this command to copy your existing desktop sessions over.',
      ],
    };
  },
};
