import { dirname, join } from 'node:path';
import { dump, load } from 'js-yaml';
import type { CodingAgent, SetupContext, WarningContext } from '../types';
import { mergeJson, pathExists, readFileOrNull } from '../config-files';
import {
  GATEWAY_API_KEY_ENV,
  GATEWAY_CODING_AGENT_BASE_URL,
  GATEWAY_DEFAULT_MODEL,
} from '../gateway';
import { agenticModels, defaultFirst } from '../catalogue';

const PROVIDER_ID = 'vercel_ai_gateway';

function contextLimits(
  ctx: SetupContext
): { name: string; context_limit: number }[] {
  return defaultFirst(agenticModels(ctx, { requireContextWindow: true })).map(
    m => ({
      name: m.id,
      context_limit: m.context_window as number,
    })
  );
}

type YamlObject = Record<string, unknown>;

function asObject(value: unknown): YamlObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as YamlObject)
    : {};
}

function gooseConfigDir(home: string): string {
  const xdg = process.env.XDG_CONFIG_HOME;
  const base = xdg && xdg.startsWith('/') ? xdg : join(home, '.config');
  return join(base, 'goose');
}

function gooseConfigPath(ctx: WarningContext): string {
  return (
    ctx.overrides?.['goose'] ?? join(gooseConfigDir(ctx.home), 'config.yaml')
  );
}

// Goose reads ~/.config/goose/config.yaml plus provider JSONs in custom_providers/;
// ours shadows the built-in vercel_ai_gateway definition to repoint it, key resolved
// from AI_GATEWAY_API_KEY. The models array only supplies context sizes. Goose
// refreshes its model picker from /models only when `dynamic_models` is true;
// unset, the picker is frozen to exactly this array. `catalog_provider_id`
// points enrichment (context, reasoning) at models.dev's `vercel` catalog;
// without it Goose looks gateway ids up in the `openai` catalog.
export const goose: CodingAgent = {
  id: 'goose',
  needsTopModels: true,
  displayName: 'Goose',
  needsModelCatalogue: true,

  async detect(home) {
    return pathExists(gooseConfigDir(home));
  },

  configPath: gooseConfigPath,

  async warnings(ctx) {
    try {
      const current = await readFileOrNull(gooseConfigPath(ctx));
      const provider = current && asObject(load(current)).GOOSE_PROVIDER;
      if (!provider || provider === PROVIDER_ID) return [];
    } catch {
      // Leave unreadable or malformed files to the normal planning errors.
      return [];
    }
    return [
      {
        code: 'goose-existing-provider',
        impact:
          'Setup will switch the Goose provider and model to Vercel AI Gateway.',
        why: [
          'Requests will go to the gateway and may incur charges, even if your current model runs locally.',
        ],
        undo: 'restore GOOSE_PROVIDER and GOOSE_MODEL from the backup of your Goose config',
        confirm: 'Switch Goose to Vercel AI Gateway?',
      },
    ];
  },

  buildPlan(ctx) {
    const defaultModel = ctx.topModels?.[0]?.id ?? GATEWAY_DEFAULT_MODEL;
    const configPath = this.configPath(ctx);
    const base = ctx.baseUrlOverride ?? GATEWAY_CODING_AGENT_BASE_URL;
    const models = contextLimits(ctx);
    return {
      fileChanges: [
        {
          path: configPath,
          label: 'Goose config',
          format: 'yaml',
          transform: current => {
            const config = asObject(load(current ?? '') ?? {});
            config.GOOSE_PROVIDER = PROVIDER_ID;
            config.GOOSE_MODEL = defaultModel;
            return dump(config, { lineWidth: 120 });
          },
        },
        {
          path: join(
            dirname(configPath),
            'custom_providers',
            `${PROVIDER_ID}.json`
          ),
          label: 'Goose provider',
          format: 'json',
          transform: current =>
            mergeJson(current, {
              name: PROVIDER_ID,
              engine: 'openai',
              display_name: 'Vercel AI Gateway',
              api_key_env: GATEWAY_API_KEY_ENV,
              base_url: `${base}/chat/completions`,
              catalog_provider_id: 'vercel',
              dynamic_models: true,
              ...(models.length ? { models } : {}),
            }),
        },
      ],
      envExports: [{ name: GATEWAY_API_KEY_ENV, value: ctx.apiKey }],
      notes: [
        `Goose will use the gateway with ${defaultModel}; switch models with GOOSE_MODEL in config.yaml or \`goose configure\` (the picker fills from the gateway catalog).`,
        ...(models.length
          ? [
              `Context limits for ${models.length} gateway models are recorded in custom_providers/${PROVIDER_ID}.json; without them Goose sizes most models at 128k. Re-run setup to refresh.`,
            ]
          : []),
        `Open a new terminal first so ${GATEWAY_API_KEY_ENV} is loaded.`,
      ],
    };
  },
};
