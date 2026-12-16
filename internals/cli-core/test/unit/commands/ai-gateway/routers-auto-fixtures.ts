export const defaultRouter = {
  version: 1,
  models: [
    { slug: 'anthropic/claude-fable-5.2', intelligence: 0.95 },
    { slug: 'deepseek/deepseek-v4.1-flash', intelligence: 0.3 },
  ],
  decisionModel: 'openai/gpt-6-luna-decisions',
  preference: 'balanced',
  tierDescriptions: null,
  providerOnly: ['anthropic', 'bedrock', 'bedrockMantle', 'vertexAnthropic'],
};

export function autoRouter(slug: string, overrides = {}) {
  return {
    slug,
    models: [
      { slug: 'openai/gpt-6.1-sol', intelligence: 0.8, effort: 'high' },
      { slug: 'deepseek/deepseek-v4.1-flash', intelligence: 0.3 },
    ],
    decisionModel: 'openai/gpt-6-luna-decisions',
    preference: 'cost',
    tierDescriptions: null,
    defaultVersion: 1,
    createdAt: Date.parse('2026-12-01T10:00:00Z'),
    updatedAt: Date.parse('2026-12-02T10:00:00Z'),
    createdBy: 'user_me',
    updatedBy: 'user_me',
    ...overrides,
  };
}
