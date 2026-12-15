import { beforeEach, describe, expect, it, vi } from 'vitest';
import stripAnsi from 'strip-ansi';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import aiGateway from '../../../../src/commands/ai-gateway';
import { routersAutoSubcommand } from '../../../../src/commands/ai-gateway/command';
import { autoRouter, defaultRouter } from './routers-auto-fixtures';

vi.hoisted(() => {
  process.env.__VERCEL_FF_AI_GATEWAY_ROUTERS = '1';
  delete process.env.__VERCEL_FF_AI_GATEWAY_NAMED_AUTO_ROUTERS;
});

let teamRoutersRead = false;

function useApi() {
  teamRoutersRead = false;
  client.scenario.get('/ai-gateway/auto-router', (_req, res) => {
    res.json({ default: defaultRouter });
  });
  client.scenario.get('/ai-gateway/auto-router/routers', (_req, res) => {
    teamRoutersRead = true;
    res.json({ routers: [autoRouter('support')] });
  });
}

function run(...args: string[]) {
  client.setArgv('ai-gateway', 'routers', 'auto', ...args);
  return aiGateway(client);
}

describe('ai-gateway routers auto without the named auto routers flag', () => {
  beforeEach(() => {
    useUser();
    const team = useTeam('team_acme');
    team.slug = 'acme';
    client.config.currentTeam = team.id;
    useApi();
  });

  it('leaves create, update and delete out of the command tree', () => {
    expect(
      routersAutoSubcommand.subcommands.map(command => command.name)
    ).toEqual(['list', 'inspect']);
  });

  it('lists only vercel/auto and never reads the team routers', async () => {
    expect(await run('list', '--json')).toBe(0);

    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      default: { modelId: 'vercel/auto', ...defaultRouter },
    });
    expect(teamRoutersRead).toBe(false);
  });

  it('inspects vercel/auto', async () => {
    expect(await run('inspect', 'vercel/auto', '--json')).toBe(0);

    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      autoRouter: { modelId: 'vercel/auto' },
    });
  });

  it.each([
    ['support'],
    ['router/support'],
  ])('refuses to inspect the team auto router %s', async name => {
    expect(await run('inspect', name)).toBe(2);

    expect(stripAnsi(client.stderr.getFullOutput())).toContain(
      'vercel ai-gateway routers auto inspect takes vercel/auto.'
    );
    expect(teamRoutersRead).toBe(false);
  });

  it.each([
    ['create'],
    ['update'],
    ['delete'],
  ])('answers %s as an unknown subcommand', async subcommand => {
    expect(await run(subcommand, 'support')).toBe(2);

    expect(client.stdout.getFullOutput()).toBe('');
    expect(stripAnsi(client.stderr.getFullOutput())).toContain(
      `Unknown command ${subcommand} for vercel ai-gateway routers auto.`
    );
    expect(teamRoutersRead).toBe(false);
  });

  it.each([
    [['--limit', '5']],
    [['--next', 'support']],
  ])('rejects %s on list', async args => {
    expect(await run('list', ...args)).toBe(2);

    expect(stripAnsi(client.stderr.getFullOutput())).toContain(
      `unknown or unexpected option: ${args[0]}`
    );
    expect(teamRoutersRead).toBe(false);
  });

  it('shows only vercel/auto when the group is bare', async () => {
    expect(await run()).toBe(0);

    const stdout = client.stdout.getFullOutput();
    expect(stdout).toMatch(/vercel\/auto\s+2\s+Balanced/);
    expect(stdout).not.toContain('router/');
    expect(teamRoutersRead).toBe(false);
  });

  it('prints the vercel/auto table without team auto router copy', async () => {
    expect(await run('list')).toBe(0);

    const stderr = stripAnsi(client.stderr.getFullOutput());
    expect(stderr).toContain('vercel/auto in acme');
    expect(stderr).not.toContain('auto routers in acme');
    expect(stderr).not.toContain('Fetching auto routers');
    expect(client.stdout.getFullOutput()).not.toContain('router/support');
  });
});
