import { beforeEach, describe, expect, it, vi } from 'vitest';
import stripAnsi from 'strip-ansi';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import aiGateway from '../../../../src/commands/ai-gateway';
import { defaultRouter } from './routers-auto-fixtures';

vi.hoisted(() => {
  process.env.__VERCEL_FF_AI_GATEWAY_ROUTERS = '1';
  process.env.__VERCEL_FF_AI_GATEWAY_NAMED_AUTO_ROUTERS = '1';
});

const NOT_ENABLED = {
  code: 'auto_routers_not_enabled',
  message: 'Auto routers are not enabled for this team.',
};

function useApi() {
  const refuse = (
    _req: unknown,
    res: { status: (code: number) => { json: (body: unknown) => void } }
  ) => res.status(403).json({ error: NOT_ENABLED });
  client.scenario.get('/ai-gateway/auto-router', (_req, res) => {
    res.json({ default: defaultRouter });
  });
  client.scenario.get(
    '/ai-gateway/virtual-model-configs/:slug',
    (_req, res) => {
      res.status(404).json({ error: { code: 'vmc_not_found' } });
    }
  );
  client.scenario.get('/ai-gateway/auto-router/routers', refuse);
  client.scenario.post('/ai-gateway/auto-router/routers', refuse);
  client.scenario.get('/ai-gateway/auto-router/routers/:slug', refuse);
  client.scenario.patch('/ai-gateway/auto-router/routers/:slug', refuse);
  client.scenario.delete('/ai-gateway/auto-router/routers/:slug', refuse);
}

function run(...args: string[]) {
  client.setArgv('ai-gateway', 'routers', 'auto', ...args);
  return aiGateway(client);
}

const stderr = () => stripAnsi(client.stderr.getFullOutput());

describe('ai-gateway routers auto when the api has team auto routers off', () => {
  beforeEach(() => {
    useUser();
    const team = useTeam('team_acme');
    team.slug = 'acme';
    client.config.currentTeam = team.id;
    useApi();
  });

  it('lists only vercel/auto as JSON', async () => {
    expect(await run('list', '--json')).toBe(0);

    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      default: { modelId: 'vercel/auto', ...defaultRouter },
    });
  });

  it('lists only vercel/auto and says why', async () => {
    expect(await run('list')).toBe(0);

    expect(client.stdout.getFullOutput()).toMatch(
      /vercel\/auto\s+2\s+Balanced/
    );
    expect(stderr()).toContain(
      "Team auto routers aren't enabled for acme, so only vercel/auto is listed."
    );
    expect(stderr()).toContain('vercel/auto in acme');
    expect(stderr()).not.toContain(
      "Your role on acme can't read auto routers."
    );
  });

  it.each([
    ['inspect', ['inspect', 'router/support']],
    ['update', ['update', 'support', '--preference', 'quality']],
    ['delete', ['delete', 'support', '--confirm-name', 'support']],
    ['create', ['create', 'support']],
  ])('says team auto routers are off on %s', async (verb, args) => {
    expect(await run(...args)).toBe(1);

    expect(stderr()).toContain(
      `Can't ${verb} router/support. Team auto routers aren't enabled for acme.`
    );
    expect(stderr()).toContain(
      'vercel ai-gateway routers auto inspect vercel/auto'
    );
    expect(stderr()).not.toContain('Your role on acme');
  });

  it('gives agents the auto_routers_not_enabled reason', async () => {
    expect(await run('inspect', 'router/support', '--json')).toBe(1);

    const failure = JSON.parse(stderr().trim().split('\n').pop()!);
    expect(failure.reason).toBe('auto_routers_not_enabled');
  });
});
