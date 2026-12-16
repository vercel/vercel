import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

function useApi(routers: unknown[], status = 200) {
  client.scenario.get('/ai-gateway/auto-router', (_req, res) => {
    res.json({ default: defaultRouter });
  });
  client.scenario.get('/ai-gateway/auto-router/routers', (_req, res) => {
    res
      .status(status)
      .json(
        status === 200
          ? { routers }
          : { error: { code: 'forbidden', message: 'Not authorized' } }
      );
  });
}

function run(...args: string[]) {
  client.setArgv('ai-gateway', 'routers', 'auto', ...args);
  return aiGateway(client);
}

describe('ai-gateway routers auto list', () => {
  beforeEach(() => {
    useUser();
    const team = useTeam('team_acme');
    team.slug = 'acme';
    client.config.currentTeam = team.id;
  });

  it('lists vercel/auto first, then the team auto routers', async () => {
    useApi([autoRouter('support'), autoRouter('triage')]);

    expect(await run('list')).toBe(0);

    const stdout = client.stdout.getFullOutput();
    expect(stdout).toMatch(
      /Model ID\s+Target Models\s+Preference\s+Updated\n\s*vercel\/auto\s+2\s+Balanced\s+-\n\s*router\/support\s+2\s+Cost\s+\S+.*\n\s*router\/triage/
    );
    expect(client.stderr.getFullOutput()).toContain(
      'vercel/auto and 2 of 350 auto routers in acme'
    );
  });

  it('finds the team without starting Git', async () => {
    useApi([]);

    expect(await run('list')).toBe(0);

    expect(client.filesystemOnlyRepoDiscovery).toBe(true);
  });

  it('runs list when the group is bare', async () => {
    useApi([]);

    expect(await run()).toBe(0);

    expect(client.stdout.getFullOutput()).toContain('vercel/auto');
  });

  it('writes the default and auto routers with their Model IDs with --json', async () => {
    useApi([autoRouter('support')]);

    expect(await run('list', '--json')).toBe(0);

    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      default: { modelId: 'vercel/auto', ...defaultRouter },
      autoRouters: [{ modelId: 'router/support', ...autoRouter('support') }],
      limit: 350,
      pagination: { next: null },
    });
  });

  it('returns the first page by name with a cursor for the rest', async () => {
    useApi([
      autoRouter('triage'),
      autoRouter('billing'),
      autoRouter('support'),
    ]);

    expect(await run('list', '--limit', '2', '--json')).toBe(0);

    const result = JSON.parse(client.stdout.getFullOutput());
    expect(
      result.autoRouters.map((router: { slug: string }) => router.slug)
    ).toEqual(['billing', 'support']);
    expect(result.pagination).toEqual({ next: 'support' });
  });

  it('continues after the cursor with --next', async () => {
    useApi([
      autoRouter('triage'),
      autoRouter('billing'),
      autoRouter('support'),
    ]);

    expect(
      await run('list', '--limit', '2', '--next', 'support', '--json')
    ).toBe(0);

    const result = JSON.parse(client.stdout.getFullOutput());
    expect(
      result.autoRouters.map((router: { slug: string }) => router.slug)
    ).toEqual(['triage']);
    expect(result.pagination).toEqual({ next: null });
  });

  it('prints the next page command when more auto routers exist', async () => {
    useApi([autoRouter('billing'), autoRouter('support')]);

    expect(await run('list', '--limit', '1')).toBe(0);

    expect(client.stdout.getFullOutput()).toContain('vercel/auto');
    expect(stripAnsi(client.stderr.getFullOutput())).toContain(
      'ai-gateway routers auto list --limit 1 --next=billing'
    );
  });

  it('leaves vercel/auto off later pages', async () => {
    useApi([autoRouter('billing'), autoRouter('support')]);

    expect(await run('list', '--limit', '1', '--next', 'billing')).toBe(0);

    const stdout = client.stdout.getFullOutput();
    expect(stdout).toContain('router/support');
    expect(stdout).not.toContain('vercel/auto');
  });

  it('rejects a --limit outside 1 to 100', async () => {
    useApi([]);

    expect(await run('list', '--limit', '0')).toBe(2);

    expect(stripAnsi(client.stderr.getFullOutput())).toContain(
      'The --limit option must be an integer from 1 to 100.'
    );
  });

  it('rejects arguments', async () => {
    expect(await run('list', 'support')).toBe(2);

    expect(stripAnsi(client.stderr.getFullOutput())).toContain(
      'vercel ai-gateway routers auto list takes no arguments.'
    );
  });

  it('names the role when the team can’t read auto routers', async () => {
    useApi([], 403);

    expect(await run('list')).toBe(1);

    expect(stripAnsi(client.stderr.getFullOutput())).toContain(
      "Your role on acme can't read auto routers."
    );
  });

  describe('without the routers flag', () => {
    beforeEach(() => {
      delete process.env.__VERCEL_FF_AI_GATEWAY_ROUTERS;
    });

    afterEach(() => {
      process.env.__VERCEL_FF_AI_GATEWAY_ROUTERS = '1';
    });

    it('treats routers as an unknown subcommand', async () => {
      useApi([autoRouter('support')]);

      expect(await run('list')).toBe(2);

      expect(client.stdout.getFullOutput()).toBe('');
      expect(stripAnsi(client.stderr.getFullOutput())).toContain(
        'Please specify a subcommand.'
      );
    });

    it('leaves routers out of the ai-gateway help', async () => {
      client.setArgv('ai-gateway', '--help');

      expect(await aiGateway(client)).toBe(0);

      expect(stripAnsi(client.stderr.getFullOutput())).not.toContain('routers');
    });
  });
});
