import { dirname, join } from 'node:path';
import { parse as tomlParse, stringify as tomlStringify } from 'smol-toml';
import type { CodingAgent } from '../types';
import { pathExists } from '../config-files';
import { atGatewayOrProxy } from '../local-proxy';
import {
  GATEWAY_API_KEY_ENV,
  GATEWAY_CODING_AGENT_BASE_URL,
  GATEWAY_DEFAULT_MODEL,
  codingAgentDocsUrl,
} from '../gateway';

const PROVIDER_ID = 'vercel-ai-gateway';

type AnyObject = Record<string, unknown>;

function asObject(value: unknown): AnyObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as AnyObject)
    : {};
}

function upsertById(
  list: unknown[],
  merge: (existing: AnyObject) => AnyObject
): unknown[] {
  const index = list.findIndex(item => asObject(item).id === PROVIDER_ID);
  const merged = { id: PROVIDER_ID, ...merge(asObject(list[index])) };
  return index === -1
    ? [...list, merged]
    : list.map((item, i) => (i === index ? merged : item));
}

// ForgeCode reads ~/.forge/.forge.toml — a [[providers]] entry plus [session]
// defaults. Forge 2.13+ resolves keys only from the sibling .credentials.json
// (0600), never env; api_key_vars kept for older releases.
export const forge: CodingAgent = {
  id: 'forge',
  needsTopModels: true,
  displayName: 'ForgeCode',
  docsUrl: codingAgentDocsUrl('forge'),

  async detect(home) {
    return pathExists(join(home, '.forge'));
  },

  configPath(ctx) {
    return ctx.overrides?.['forge'] ?? join(ctx.home, '.forge', '.forge.toml');
  },

  // Key mode's two files with the proxy's base URL and the token, and no shell export: the key comes from
  // .credentials.json alone, so `api_key_vars` goes. When the session is on the gateway provider already, its
  // model stays.
  proxy: {
    kind: 'files',
    route: '/coding-agent/v1',
    files: home => [
      join(home, '.forge', '.forge.toml'),
      join(home, '.forge', '.credentials.json'),
    ],
    plan({ home, baseUrl, token, topModels, gatewayModels }) {
      const path = join(home, '.forge', '.forge.toml');
      const base = `${baseUrl}/coding-agent/v1`;
      const [config, credentials] = forge.buildPlan({
        apiKey: token,
        home,
        baseUrlOverride: base,
        topModels,
        gatewayModels,
        overrides: { forge: path },
      }).fileChanges;
      return [
        {
          ...config,
          transform: current => {
            const before = current?.trim()
              ? (tomlParse(current) as AnyObject)
              : {};
            const existing = (
              Array.isArray(before.providers) ? before.providers : []
            ).find(item => asObject(item).id === PROVIDER_ID);
            const fresh = config.transform(current) ?? '';
            const after = tomlParse(fresh) as AnyObject;
            after.providers = (after.providers as unknown[]).map(item => {
              if (asObject(item).id !== PROVIDER_ID) return item;
              const { api_key_vars: _env, ...rest } = asObject(item);
              return rest;
            });
            // Kept only when the session is on the gateway provider: otherwise the move would not take effect.
            if (
              existing &&
              atGatewayOrProxy(asObject(existing).url, { origin: baseUrl }) &&
              asObject(before.session).provider_id === PROVIDER_ID
            ) {
              after.session = before.session;
            }
            return `${tomlStringify(after)}\n`;
          },
          notes: () => [
            'ForgeCode before 2.13 reads its key from AI_GATEWAY_API_KEY, not .credentials.json: update it first.',
          ],
        },
        credentials,
      ];
    },
    endpoint(docs) {
      const config = asObject(docs[0]);
      const session = asObject(config.session).provider_id;
      const entry = (
        Array.isArray(config.providers) ? config.providers : []
      ).find(item => asObject(item).id === session);
      const url = asObject(entry).url;
      return typeof url === 'string'
        ? url.replace(/\/chat\/completions$/, '')
        : undefined;
    },
  },

  buildPlan(ctx) {
    const defaultModel = ctx.topModels?.[0]?.id ?? GATEWAY_DEFAULT_MODEL;
    const configPath = this.configPath(ctx);
    const base = ctx.baseUrlOverride ?? GATEWAY_CODING_AGENT_BASE_URL;
    return {
      fileChanges: [
        {
          path: configPath,
          label: 'ForgeCode config',
          format: 'toml',
          transform: current => {
            const config = current?.trim()
              ? (tomlParse(current) as AnyObject)
              : {};
            const providers = Array.isArray(config.providers)
              ? config.providers
              : [];
            config.providers = upsertById(providers, existing => ({
              ...existing,
              url: `${base}/chat/completions`,
              models: `${base}/models`,
              api_key_vars: GATEWAY_API_KEY_ENV,
              response_type: 'OpenAI',
              auth_methods: ['api_key'],
            }));
            config.session = {
              ...asObject(config.session),
              provider_id: PROVIDER_ID,
              model_id: defaultModel,
            };
            return `${tomlStringify(config)}\n`;
          },
        },
        {
          path: join(dirname(configPath), '.credentials.json'),
          label: 'ForgeCode credentials',
          format: 'json',
          mode: 0o600,
          transform: current => {
            const parsed: unknown = current?.trim() ? JSON.parse(current) : [];
            if (!Array.isArray(parsed)) {
              throw new Error('existing file is not a JSON array');
            }
            return JSON.stringify(
              upsertById(parsed, existing => ({
                ...existing,
                auth_details: {
                  ...asObject(existing.auth_details),
                  api_key: ctx.apiKey,
                },
              }))
            );
          },
        },
      ],
      envExports: [{ name: GATEWAY_API_KEY_ENV, value: ctx.apiKey }],
      notes: [
        `ForgeCode will use the gateway with ${defaultModel}; switch models in-session with :config-model (the picker fills from the gateway catalog).`,
        'Current ForgeCode reads the key from ~/.forge/.credentials.json (0600), not the environment, so the key is stored there.',
      ],
    };
  },
};
