import { join } from 'node:path';
import type { CodingAgent, SetupContext } from '../types';
import type { Model } from '../models';
import { mergeJson, pathExists } from '../config-files';
import { atGatewayOrProxy } from '../local-proxy';
import {
  GATEWAY_CODING_AGENT_BASE_URL,
  GATEWAY_DEFAULT_MODEL,
  codingAgentDocsUrl,
} from '../gateway';

function persistenceDir(home: string): string {
  const dir = process.env.OPENHANDS_PERSISTENCE_DIR;
  return dir && dir.trim() ? dir : join(home, '.openhands');
}

type LlmSettings = { base_url?: unknown; api_key?: unknown };

function llmSettings(current: string | null): {
  llm?: LlmSettings;
  condenser?: { llm?: LlmSettings };
} {
  try {
    return current?.trim() ? (JSON.parse(current) ?? {}) : {};
  } catch {
    // The config editor reports parse errors.
    return {};
  }
}

function costPerToken(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

function modelPricing(
  models: Model[] | undefined,
  id: string
): Record<string, number> {
  const model = models?.find(m => m.id === id);
  const input = costPerToken(model?.pricing?.input);
  const output = costPerToken(model?.pricing?.output);
  return input === undefined || output === undefined
    ? {}
    : { input_cost_per_token: input, output_cost_per_token: output };
}

function configureGateway(
  current: string | null,
  ctx: SetupContext,
  updateCondenser: boolean
): string {
  const pinned = ctx.topModels?.[0]?.id ?? GATEWAY_DEFAULT_MODEL;
  const llm = {
    model: `openai/${pinned}`,
    api_key: ctx.apiKey,
    base_url: ctx.baseUrlOverride ?? GATEWAY_CODING_AGENT_BASE_URL,
    ...modelPricing(ctx.gatewayModels, pinned),
  };
  return mergeJson(current, {
    llm: { ...llm, usage_id: 'agent' },
    ...(updateCondenser ? { condenser: { llm } } : {}),
  });
}

// OpenHands reads ~/.openhands/agent_settings.json (OPENHANDS_PERSISTENCE_DIR
// honored); a minimal llm block validates, the `openai/` LiteLLM prefix routes
// gateway ids, and an existing condenser LLM is repointed too. The per-config
// cost fields describe the pinned model only, so bad price parses are dropped.
export const openhands: CodingAgent = {
  id: 'openhands',
  displayName: 'OpenHands',
  docsUrl: codingAgentDocsUrl('openhands'),
  needsModelCatalogue: true,
  needsTopModels: true,

  async detect(home) {
    return pathExists(persistenceDir(home));
  },

  configPath(ctx) {
    return (
      ctx.overrides?.['openhands'] ??
      join(persistenceDir(ctx.home), 'agent_settings.json')
    );
  },

  // Key mode's file with the proxy's base URL and the token. When its LLM is on AI Gateway or a proxy already,
  // only the base URL and key change (the condenser's too), so the person's model stays.
  proxy: {
    kind: 'files',
    route: '/coding-agent/v1',
    files: home => [join(home, '.openhands', 'agent_settings.json')],
    relocatedBy: [
      {
        env: 'OPENHANDS_PERSISTENCE_DIR',
        dir: home => join(home, '.openhands'),
      },
    ],
    plan({ home, baseUrl, token, topModels, gatewayModels }) {
      const path = join(home, '.openhands', 'agent_settings.json');
      const base = `${baseUrl}/coding-agent/v1`;
      const ctx = {
        apiKey: token,
        home,
        baseUrlOverride: base,
        topModels,
        gatewayModels,
        overrides: { openhands: path },
      };
      const [fresh] = openhands.buildPlan(ctx).fileChanges;
      return [
        {
          ...fresh,
          transform: current => {
            const { llm, condenser } = llmSettings(current);
            const gateway = (entry: LlmSettings | undefined) =>
              atGatewayOrProxy(entry?.base_url, { key: entry?.api_key });
            const primaryIsGateway = atGatewayOrProxy(llm?.base_url, {
              origin: baseUrl,
              key: llm?.api_key,
            });
            const condenserIsGateway = gateway(condenser?.llm);
            const configured = primaryIsGateway
              ? current
              : configureGateway(current, ctx, false);
            const repoint = { api_key: token, base_url: base };
            return mergeJson(configured, {
              ...(primaryIsGateway ? { llm: repoint } : {}),
              ...(condenserIsGateway ? { condenser: { llm: repoint } } : {}),
            });
          },
        },
      ];
    },
    endpoint(docs) {
      const url = (docs[0] as { llm?: { base_url?: unknown } } | undefined)?.llm
        ?.base_url;
      return typeof url === 'string' ? url : undefined;
    },
  },

  buildPlan(ctx) {
    const path = this.configPath(ctx);
    const pinned = ctx.topModels?.[0]?.id ?? GATEWAY_DEFAULT_MODEL;
    const model = `openai/${pinned}`;
    return {
      fileChanges: [
        {
          path,
          label: 'OpenHands agent settings',
          format: 'json',
          mode: 0o600,
          transform: current =>
            configureGateway(
              current,
              ctx,
              Boolean(llmSettings(current).condenser?.llm)
            ),
        },
      ],
      envExports: [],
      notes: [
        `OpenHands will use the gateway with ${model}; switch models in /settings with openai/<gateway-model-id>.`,
        'Headless runs pick this up automatically — no --override-with-envs needed.',
      ],
    };
  },
};
