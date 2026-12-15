import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import stripAnsi from 'strip-ansi';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import aiGateway from '../../../../src/commands/ai-gateway';

vi.hoisted(() => {
  process.env.__VERCEL_FF_AI_GATEWAY_ROUTERS = '1';
});

function customRouter(slug: string, overrides = {}) {
  return {
    virtualModelSlug: slug,
    kind: 'router',
    selector: 'cost',
    models: ['openai/gpt-6.1-sol', 'router/fallback'],
    status: 'active',
    createdAt: Date.parse('2026-12-01T10:00:00Z'),
    updatedAt: Date.parse('2026-12-02T10:00:00Z'),
    ...overrides,
  };
}

const configs: Record<string, unknown> = {
  'production-chat': customRouter('production-chat', {
    displayName: 'Production chat',
    selector: null,
  }),
  rated: customRouter('rated', {
    selector: 'intelligence',
    models: [
      { slug: 'openai/gpt-6.1-sol', intelligence: 0.8, effort: 'high' },
      { slug: 'deepseek/deepseek-v4.1-flash', intelligence: 0.3 },
    ],
  }),
  effortful: customRouter('effortful', {
    models: [
      { slug: 'openai/gpt-6.1-sol', effort: 'high' },
      'deepseek/deepseek-v4.1-flash',
    ],
  }),
  support: customRouter('support', {
    selector: 'intelligence',
    autoRouterDefaultVersion: 1,
  }),
  'my-alias': { virtualModelSlug: 'my-alias', kind: 'alias' },
};

function useApi() {
  client.scenario.get('/ai-gateway/routers', (_req, res) => {
    res.json({
      routers: [
        customRouter('zeta', { deleted: true }),
        customRouter('fast', { selector: 'ttft' }),
      ],
    });
  });
  client.scenario.get('/ai-gateway/virtual-model-configs/:slug', (req, res) => {
    const config = configs[req.params.slug];
    if (config) {
      res.json(config);
    } else {
      res.status(404).json({ error: { code: 'vmc_not_found' } });
    }
  });
}

function run(...args: string[]) {
  client.setArgv('ai-gateway', 'routers', 'custom', ...args);
  return aiGateway(client);
}

const stderr = () => stripAnsi(client.stderr.getFullOutput());

describe('ai-gateway routers custom', () => {
  beforeEach(() => {
    useUser();
    const team = useTeam('team_acme');
    team.slug = 'acme';
    client.config.currentTeam = team.id;
    client.stdout.isTTY = false;
    useApi();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('lists custom routers by name, archived ones included', async () => {
    expect(await run()).toBe(0);

    expect(client.stdout.getFullOutput()).toBe(
      'Model ID\tSelector\tMembers\tStatus\tUpdated\n' +
        'router/fast\tTime to first token\t2\tActive\t2026-12-02T10:00:00.000Z\n' +
        'router/zeta\tCost\t2\tArchived\t2026-12-02T10:00:00.000Z\n'
    );
  });

  it('lists them with Model IDs and the limit with --json', async () => {
    expect(await run('ls', '--json')).toBe(0);

    const result = JSON.parse(client.stdout.getFullOutput());
    expect(result.limit).toBe(50);
    expect(
      result.customRouters.map((r: { modelId: string }) => r.modelId)
    ).toEqual(['router/fast', 'router/zeta']);
    expect(result.pagination).toEqual({ next: null });
  });

  it('pages custom routers by name with --limit and --next', async () => {
    expect(await run('list', '--limit', '1', '--json')).toBe(0);

    const result = JSON.parse(client.stdout.getFullOutput());
    expect(
      result.customRouters.map((r: { modelId: string }) => r.modelId)
    ).toEqual(['router/fast']);
    expect(result.pagination).toEqual({ next: 'fast' });
  });

  it('continues after the cursor and prints no next page at the end', async () => {
    expect(await run('list', '--limit', '1', '--next', 'fast')).toBe(0);

    expect(client.stdout.getFullOutput()).toBe(
      'Model ID\tSelector\tMembers\tStatus\tUpdated\n' +
        'router/zeta\tCost\t2\tArchived\t2026-12-02T10:00:00.000Z\n'
    );
    expect(stderr()).not.toContain('Next page');
  });

  it('prints the next page command when more custom routers exist', async () => {
    expect(await run('list', '--limit', '1')).toBe(0);

    expect(stderr()).toContain(
      'ai-gateway routers custom list --limit 1 --next=fast'
    );
  });

  it('shows a custom router and its members', async () => {
    expect(await run('inspect', 'router/production-chat')).toBe(0);

    const stdout = client.stdout.getFullOutput();
    expect(stdout).toContain('  Model ID        router/production-chat\n');
    expect(stdout).toContain('  Name            Production chat\n');
    expect(stdout).toContain('  Selector        Declared order\n');
    expect(stdout).toContain(
      '\n\nMember\nopenai/gpt-6.1-sol\nrouter/fallback\n'
    );
  });

  it('shows intelligence and effort when members have them', async () => {
    expect(await run('inspect', 'rated')).toBe(0);

    expect(client.stdout.getFullOutput()).toContain(
      'Member\tIntelligence\tEffort\nopenai/gpt-6.1-sol\t80/100\thigh\ndeepseek/deepseek-v4.1-flash\t30/100\t-\n'
    );
  });

  it('shows effort when members set it without intelligence', async () => {
    expect(await run('inspect', 'effortful')).toBe(0);

    expect(client.stdout.getFullOutput()).toContain(
      'Member\tEffort\nopenai/gpt-6.1-sol\thigh\ndeepseek/deepseek-v4.1-flash\t-\n'
    );
  });

  it('keeps the router name out of --debug request logs', async () => {
    const fetch = vi.spyOn(client, 'fetch');

    expect(await run('inspect', 'rated')).toBe(0);

    expect(fetch).toHaveBeenCalledWith(
      '/ai-gateway/virtual-model-configs/rated',
      expect.objectContaining({ redactUrl: true })
    );
  });

  it('rejects . and .. before any request', async () => {
    expect(await run('inspect', '..')).toBe(2);
    expect(await run('inspect', 'router/.')).toBe(2);
  });

  it('points an auto router or virtual model to its own command', async () => {
    vi.stubEnv('__VERCEL_FF_AI_GATEWAY_NAMED_AUTO_ROUTERS', '1');
    expect(await run('inspect', 'support')).toBe(1);
    expect(stderr()).toContain('router/support is an auto router');
    expect(stderr()).toContain('ai-gateway routers auto inspect support');

    expect(await run('inspect', 'my-alias')).toBe(1);
    expect(stderr()).toContain('my-alias is a virtual model');
  });

  it('names an auto router without pointing to hidden commands while they are off', async () => {
    expect(await run('inspect', 'support')).toBe(1);

    expect(stderr()).toContain(
      'router/support is an auto router, not a custom router.'
    );
    expect(stderr()).not.toContain('routers auto inspect');
  });

  it('reports a missing custom router', async () => {
    expect(await run('inspect', 'nope', '--json')).toBe(1);

    const failure = JSON.parse(stderr().trim().split('\n').pop()!);
    expect(failure.reason).toBe('not_found');
    expect(failure.message).toBe(
      "Couldn't find custom router router/nope in acme."
    );
  });
});
