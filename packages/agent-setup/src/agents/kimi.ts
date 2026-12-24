import { join } from 'node:path';
import { sameValue } from '../equal';
import { parse as tomlParse, stringify as tomlStringify } from 'smol-toml';
import type { CodingAgent, SetupContext } from '../types';
import type { Model } from '../models';
import { mergeToml, parseErrorMessage, pathExists } from '../config-files';
import { atGatewayOrProxy } from '../local-proxy';
import {
  GATEWAY_CODING_AGENT_BASE_URL,
  resolveGatewayBaseUrl,
  codingAgentDocsUrl,
} from '../gateway';
import { shortlistModels } from '../catalogue';

const PROVIDER_KEY = 'vercel-ai-gateway';
const PREFERRED_MODEL = 'moonshotai/kimi-k3';

type TomlTable = Record<string, unknown>;

function isTable(value: unknown): value is TomlTable {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function kimiDir(home: string): string {
  const dir = process.env.KIMI_SHARE_DIR;
  return dir && dir.trim() ? dir : join(home, '.kimi');
}

function shortlist(ctx: SetupContext): Model[] {
  return shortlistModels(ctx, {
    creator: 'moonshotai',
    requireContextWindow: true,
  });
}

function defaultModelKey(models: Model[]): string {
  return models[0]?.id ?? PREFERRED_MODEL;
}

// Kimi CLI reads $KIMI_SHARE_DIR/config.toml (default ~/.kimi); providers need a
// literal api_key, so new files are created 0600. [models] is a sized shortlist
// (Moonshot's newest, then leaderboard leaders); default_model must name a declared key.
export const kimi: CodingAgent = {
  id: 'kimi',
  displayName: 'Kimi CLI',
  docsUrl: codingAgentDocsUrl('kimi'),
  needsModelCatalogue: true,
  needsTopModels: true,

  async detect(home) {
    return pathExists(kimiDir(home));
  },

  configPath(ctx) {
    return ctx.overrides?.['kimi'] ?? join(kimiDir(ctx.home), 'config.toml');
  },

  // Key mode's file with the proxy's base URL and the token. When the default model is on the gateway provider
  // already, only the provider's base URL and key change, so the person's models and default model stay.
  proxy: {
    kind: 'files',
    route: '/coding-agent/v1',
    files: home => [join(home, '.kimi', 'config.toml')],
    relocatedBy: [{ env: 'KIMI_SHARE_DIR', dir: home => join(home, '.kimi') }],
    plan({ home, baseUrl, token, topModels, gatewayModels }) {
      const path = join(home, '.kimi', 'config.toml');
      const base = `${baseUrl}/coding-agent/v1`;
      const [fresh] = kimi.buildPlan({
        apiKey: token,
        home,
        baseUrlOverride: base,
        topModels,
        gatewayModels,
        overrides: { kimi: path },
      }).fileChanges;
      return [
        {
          ...fresh,
          transform: current => {
            let doc: TomlTable = {};
            try {
              doc = current?.trim() ? (tomlParse(current) as TomlTable) : {};
            } catch {
              // The fresh transform says the file does not parse.
            }
            const providers = isTable(doc.providers) ? doc.providers : {};
            const ours = providers[PROVIDER_KEY];
            const models = isTable(doc.models) ? doc.models : {};
            const chosen =
              typeof doc.default_model === 'string'
                ? models[doc.default_model]
                : undefined;
            // Kept only when the default model is the gateway provider's: otherwise the move would not take effect.
            if (
              !isTable(ours) ||
              !atGatewayOrProxy(ours.base_url, {
                origin: baseUrl,
                key: ours.api_key,
              }) ||
              !isTable(chosen) ||
              chosen.provider !== PROVIDER_KEY
            ) {
              return fresh.transform(current);
            }
            return mergeToml(current, {
              providers: { [PROVIDER_KEY]: { base_url: base, api_key: token } },
            });
          },
          notes: () => [
            'Kimi CLI lets OPENAI_API_KEY and OPENAI_BASE_URL in its environment override this provider: unset them where Kimi CLI runs.',
          ],
        },
      ];
    },
    endpoint(docs) {
      const doc = isTable(docs[0]) ? docs[0] : {};
      const models = isTable(doc.models) ? doc.models : {};
      const chosen =
        typeof doc.default_model === 'string'
          ? models[doc.default_model]
          : undefined;
      const provider = isTable(chosen) ? chosen.provider : undefined;
      const providers = isTable(doc.providers) ? doc.providers : {};
      const entry =
        typeof provider === 'string' ? providers[provider] : undefined;
      const url = isTable(entry) ? entry.base_url : undefined;
      return typeof url === 'string' ? url : undefined;
    },
  },

  buildPlan(ctx) {
    const path = this.configPath(ctx);
    const baseUrl = resolveGatewayBaseUrl(
      ctx.baseUrlOverride,
      GATEWAY_CODING_AGENT_BASE_URL
    );
    const models = shortlist(ctx);
    const defaultKey = defaultModelKey(models);
    return {
      fileChanges: [
        {
          path,
          label: 'Kimi CLI config',
          format: 'toml',
          mode: 0o600,
          transform: current => {
            let doc: TomlTable = {};
            if (current && current.trim()) {
              try {
                doc = tomlParse(current) as TomlTable;
              } catch (err) {
                throw new Error(parseErrorMessage('TOML', err));
              }
            }
            const providers = isTable(doc.providers) ? doc.providers : {};
            const keptModels = Object.fromEntries(
              Object.entries(isTable(doc.models) ? doc.models : {}).filter(
                ([, value]) =>
                  !(isTable(value) && value.provider === PROVIDER_KEY)
              )
            );
            const ours: TomlTable = {};
            for (const model of models) {
              ours[model.id] = {
                provider: PROVIDER_KEY,
                model: model.id,
                max_context_size: model.context_window,
                display_name: model.name,
              };
            }
            if (!models.length) {
              ours[defaultKey] = {
                provider: PROVIDER_KEY,
                model: defaultKey,
                max_context_size: 128_000,
              };
            }
            const desired: TomlTable = {
              ...doc,
              default_model: defaultKey,
              providers: {
                ...providers,
                [PROVIDER_KEY]: {
                  ...(isTable(providers[PROVIDER_KEY])
                    ? (providers[PROVIDER_KEY] as TomlTable)
                    : {}),
                  type: 'openai_legacy',
                  base_url: baseUrl,
                  api_key: ctx.apiKey,
                },
              },
              models: { ...keptModels, ...ours },
            };
            if (current && sameValue(doc, desired)) {
              return current;
            }
            return `${tomlStringify(desired)}\n`;
          },
        },
      ],
      envExports: [],
      notes: [
        `Kimi CLI will use the gateway with ${defaultKey}; switch with /model.`,
        ...(models.length
          ? [
              `A shortlist of ${models.length} gateway models is declared in config.toml; re-run setup to refresh it.`,
            ]
          : []),
        'Kimi CLI lets OPENAI_API_KEY/OPENAI_BASE_URL env vars override this provider — unset them if requests fail with auth errors.',
      ],
    };
  },
};
