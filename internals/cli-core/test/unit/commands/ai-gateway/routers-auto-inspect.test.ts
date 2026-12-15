import { beforeEach, describe, expect, it, vi } from 'vitest';
import stripAnsi from 'strip-ansi';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import aiGateway from '../../../../src/commands/ai-gateway';
import { autoRouter, defaultRouter } from './routers-auto-fixtures';

vi.hoisted(() => {
  process.env.__VERCEL_FF_AI_GATEWAY_ROUTERS = '1';
  process.env.__VERCEL_FF_AI_GATEWAY_NAMED_AUTO_ROUTERS = '1';
});

function useApi() {
  client.scenario.get('/ai-gateway/auto-router', (_req, res) => {
    res.json({ default: defaultRouter });
  });
  client.scenario.get('/ai-gateway/auto-router/routers/:slug', (req, res) => {
    if (req.params.slug === 'support') {
      res.json(autoRouter('support'));
    } else if (req.params.slug === 'described') {
      res.json(
        autoRouter('described', {
          tierDescriptions: [
            'Lookups',
            'Edits',
            'Refactors',
            'Design',
            'Extra',
          ],
        })
      );
    } else if (req.params.slug === 'locked') {
      res
        .status(403)
        .json({ error: { code: 'forbidden', message: 'Not authorized' } });
    } else {
      res.status(404).json({ error: { code: 'not_found' } });
    }
  });
}

function run(...args: string[]) {
  client.setArgv('ai-gateway', 'routers', 'auto', 'inspect', ...args);
  return aiGateway(client);
}

describe('ai-gateway routers auto inspect', () => {
  beforeEach(() => {
    useUser();
    const team = useTeam('team_acme');
    team.slug = 'acme';
    client.config.currentTeam = team.id;
    client.stdout.isTTY = false;
    useApi();
  });

  it('shows vercel/auto with one entry per provider and its target models', async () => {
    expect(await run('vercel/auto')).toBe(0);

    const stdout = client.stdout.getFullOutput();
    expect(stdout).toContain('  Model ID          vercel/auto\n');
    expect(stdout).toContain('  Managed By        Vercel\n');
    expect(stdout).toContain(
      '  Providers         anthropic, bedrock, vertex\n'
    );
    expect(stdout).toContain(
      'Target Model\tTier\tIntelligence\tEffort\nanthropic/claude-fable-5.2\tFrontier\t95/100\t-\ndeepseek/deepseek-v4.1-flash\tLight\t30/100\t-\n'
    );
    expect(stdout).not.toContain('Started From');
  });

  it('shows a team auto router by name or Model ID', async () => {
    for (const arg of ['support', 'router/support']) {
      client.reset();
      useUser();
      const team = useTeam('team_acme');
      team.slug = 'acme';
      client.config.currentTeam = team.id;
      client.stdout.isTTY = false;
      useApi();

      expect(await run(arg)).toBe(0);

      const stdout = client.stdout.getFullOutput();
      expect(stdout).toContain('  Model ID          router/support\n');
      expect(stdout).toContain(
        '  Started From      Vercel default, version 1\n'
      );
      expect(stdout).toContain('  Preference        Cost\n');
      expect(stdout).toContain('openai/gpt-6.1-sol\tAdvanced\t80/100\thigh\n');
      expect(stdout).not.toContain('Managed By');
    }
  });

  it('writes the auto router with its Model ID with --json', async () => {
    expect(await run('support', '--json')).toBe(0);

    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      autoRouter: { modelId: 'router/support', ...autoRouter('support') },
    });
  });

  it('names a missing auto router and the list command', async () => {
    expect(await run('missing')).toBe(1);

    expect(stripAnsi(client.stderr.getFullOutput())).toContain(
      "Couldn't find auto router router/missing in acme.\n\n  List auto routers:\n    vercel ai-gateway routers auto list\n"
    );
  });

  it('labels each tier description, numbering any past the four tiers', async () => {
    expect(await run('described')).toBe(0);

    expect(client.stdout.getFullOutput()).toMatch(
      /Tier Descriptions +Light: Lookups\n +Standard: Edits\n +Advanced: Refactors\n +Frontier: Design\n +Tier 5: Extra\n/
    );
  });

  it('names the role when the team can’t read the auto router', async () => {
    expect(await run('locked')).toBe(1);

    expect(stripAnsi(client.stderr.getFullOutput())).toContain(
      "Your role on acme can't read auto routers."
    );
  });

  it('keeps the router name out of --debug request logs', async () => {
    const fetch = vi.spyOn(client, 'fetch');

    expect(await run('support')).toBe(0);

    expect(fetch).toHaveBeenCalledWith(
      '/ai-gateway/auto-router/routers/support',
      expect.objectContaining({ redactUrl: true })
    );
  });

  it('rejects extra arguments before any request', async () => {
    expect(await run('support', 'triage')).toBe(2);

    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('rejects a missing or invalid name before any request', async () => {
    expect(await run()).toBe(2);
    expect(await run('not a name')).toBe(2);
    expect(await run('..')).toBe(2);
    expect(await run('router/.')).toBe(2);

    expect(stripAnsi(client.stderr.getFullOutput())).toContain(
      'takes one auto router: vercel/auto, a name, or router/<name>.'
    );
  });
});
