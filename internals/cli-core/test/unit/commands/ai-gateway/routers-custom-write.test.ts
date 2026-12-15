import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import stripAnsi from 'strip-ansi';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import aiGateway from '../../../../src/commands/ai-gateway';

vi.hoisted(() => {
  process.env.__VERCEL_FF_AI_GATEWAY_ROUTERS = '1';
});

const router = {
  virtualModelSlug: 'production-chat',
  kind: 'router',
  selector: 'cost',
  models: ['openai/gpt-6.1-sol', 'router/fallback'],
  status: 'active',
  createdAt: Date.parse('2026-12-01T10:00:00Z'),
  updatedAt: Date.parse('2026-12-02T10:00:00Z'),
};

const configs: Record<string, Record<string, unknown>> = {
  'production-chat': router,
  support: { ...router, selector: 'intelligence', autoRouterDefaultVersion: 1 },
  legacy: {
    ...router,
    virtualModelSlug: 'legacy',
    models: ['openai/gpt-6.1-sol', 'openai/gpt-6.1-sol'],
  },
  efforts: {
    ...router,
    virtualModelSlug: 'efforts',
    models: [
      { slug: 'openai/gpt-6.1-sol', effort: 'high' },
      { slug: 'openai/gpt-6.1-sol', effort: 'low' },
      'deepseek/deepseek-v4.1-flash',
    ],
  },
};

let patches: Array<Record<string, unknown>>;
let deleted: string[];
let status: { read: number; patch: number; delete: number };

function useApi() {
  patches = [];
  deleted = [];
  status = { read: 200, patch: 200, delete: 204 };
  const path = '/ai-gateway/virtual-model-configs/:slug';
  client.scenario.get(path, (req, res) => {
    const config = configs[req.params.slug];
    if (status.read !== 200) {
      res.status(status.read).json({ error: { code: 'internal' } });
    } else if (config) {
      res.json(config);
    } else {
      res.status(404).json({ error: { code: 'vmc_not_found' } });
    }
  });
  client.scenario.patch(path, (req, res) => {
    patches.push(req.body);
    if (status.patch !== 200) {
      res.status(status.patch).json({ error: { code: 'internal' } });
      return;
    }
    res.json({ ...configs[req.params.slug], ...req.body });
  });
  client.scenario.delete(path, (req, res) => {
    if (status.delete !== 204) {
      res.status(status.delete).json({ error: { code: 'internal' } });
      return;
    }
    deleted.push(req.params.slug);
    res.status(204).end();
  });
}

function run(...args: string[]) {
  client.setArgv('ai-gateway', 'routers', 'custom', ...args);
  return aiGateway(client);
}

const stderr = () => stripAnsi(client.stderr.getFullOutput());

describe('ai-gateway routers custom update and delete', () => {
  beforeEach(() => {
    useUser();
    const team = useTeam('team_acme');
    team.slug = 'acme';
    client.config.currentTeam = team.id;
    client.stdout.isTTY = false;
    useApi();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('sends only the settings it is given, with declared order as null', async () => {
    expect(
      await run('update', 'production-chat', '--selector', 'declared')
    ).toBe(0);

    expect(patches).toEqual([{ selector: null }]);
    expect(stderr()).toContain('Updated         router/production-chat');
    expect(stderr()).toContain('Selector        Declared order');
  });

  it("clears the display name and description with ''", async () => {
    expect(
      await run(
        'update',
        'production-chat',
        '--display-name',
        '',
        '--description',
        ''
      )
    ).toBe(0);

    expect(patches).toEqual([{ displayName: '', description: '' }]);
  });

  it('changes the description without re-checking members it leaves alone', async () => {
    expect(await run('update', 'legacy', '--description', 'Chat traffic')).toBe(
      0
    );

    expect(patches).toEqual([{ description: 'Chat traffic' }]);
  });

  it('removes one effort with MODEL:EFFORT, and every effort without one', async () => {
    expect(
      await run('update', 'efforts', '--remove-model', 'openai/gpt-6.1-sol:low')
    ).toBe(0);
    expect(
      await run('update', 'efforts', '--remove-model', 'openai/gpt-6.1-sol')
    ).toBe(0);

    expect(patches).toEqual([
      {
        models: [
          { slug: 'openai/gpt-6.1-sol', effort: 'high' },
          'deepseek/deepseek-v4.1-flash',
        ],
      },
      { models: ['deepseek/deepseek-v4.1-flash'] },
    ]);
  });

  it('refuses removing every member before any write', async () => {
    expect(
      await run(
        'update',
        'production-chat',
        '--remove-model',
        'openai/gpt-6.1-sol',
        '--remove-model',
        'router/fallback'
      )
    ).toBe(2);

    expect(patches).toEqual([]);
    expect(stderr()).toContain('A custom router needs at least 1 member.');
  });

  it.each([
    ['update', ['--selector', 'cost'], 'patch'],
    ['delete', ['--confirm-name', 'production-chat'], 'delete'],
  ] as const)('names the creator and team owners when %s is refused', async (verb, flags, call) => {
    status[call] = 403;

    expect(await run(verb, 'production-chat', ...flags)).toBe(1);

    expect(stderr()).toContain(
      `Only the creator of router/production-chat or a team owner can ${verb} it.`
    );
  });

  it.each([
    ['1', true],
    [undefined, false],
  ])('refuses an auto router before asking, pointing to auto delete only with named auto routers on (%s)', async (named, pointsToAuto) => {
    vi.stubEnv('__VERCEL_FF_AI_GATEWAY_NAMED_AUTO_ROUTERS', named);
    expect(await run('delete', 'support', '--confirm-name', 'support')).toBe(1);

    expect(deleted).toEqual([]);
    expect(stderr()).toContain(
      'router/support is an auto router, not a custom router.'
    );
    expect(stderr().includes('ai-gateway routers auto delete support')).toBe(
      pointsToAuto
    );
  });

  it.each([
    ['1', true],
    [undefined, false],
  ])('refuses to update an auto router, pointing to auto update only with named auto routers on (%s)', async (named, pointsToAuto) => {
    vi.stubEnv('__VERCEL_FF_AI_GATEWAY_NAMED_AUTO_ROUTERS', named);
    expect(await run('update', 'support', '--selector', 'cost')).toBe(1);

    expect(patches).toEqual([]);
    expect(stderr()).toContain(
      'router/support is an auto router, not a custom router.'
    );
    expect(stderr().includes('ai-gateway routers auto update support')).toBe(
      pointsToAuto
    );
  });

  it('adds and removes members from the current ones', async () => {
    expect(
      await run(
        'update',
        'router/production-chat',
        '--remove-model',
        'router/fallback',
        '--add-model',
        'anthropic/claude-sonnet-5',
        '--json'
      )
    ).toBe(0);

    expect(patches).toEqual([
      { models: ['openai/gpt-6.1-sol', 'anthropic/claude-sonnet-5'] },
    ]);
    expect(JSON.parse(client.stdout.getFullOutput()).outcome).toBe('updated');
  });

  it.each([
    [['update', 'production-chat'], 'Pass a setting to change'],
    [
      ['update', 'production-chat', '--remove-model', 'xai/grok-5'],
      'It has no member xai/grok-5',
    ],
    [
      ['update', 'support', '--selector', 'cost'],
      'router/support is an auto router, not a custom router',
    ],
  ])('refuses %j without a write', async (args, message) => {
    expect(await run(...args)).not.toBe(0);

    expect(patches).toEqual([]);
    expect(stderr()).toContain(message);
  });

  it('deletes a custom router once a person confirms', async () => {
    client.stdout.isTTY = true;
    const confirm = vi.spyOn(client.input, 'confirm').mockResolvedValue(true);

    expect(await run('delete', 'production-chat')).toBe(0);

    expect(confirm).toHaveBeenCalledWith(
      'Delete custom router production-chat?',
      false
    );
    expect(deleted).toEqual(['production-chat']);
    expect(stderr()).toContain(
      'Deletes the custom router router/production-chat.'
    );
    expect(stderr()).toContain('✓ Deleted         router/production-chat\n');
    expect(stderr()).not.toContain('cannot be undone');
  });

  it('stops an agent without --confirm-name', async () => {
    client.isAgent = true;
    client.nonInteractive = true;

    expect(await run('delete', 'production-chat')).toBe(2);
    expect(deleted).toEqual([]);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      reason: 'confirmation_required',
      next: [
        {
          command:
            'vercel ai-gateway routers custom delete production-chat --confirm-name production-chat',
        },
      ],
    });
  });

  it('replaces a member it already has instead of adding it twice', async () => {
    expect(
      await run(
        'update',
        'production-chat',
        '--add-model',
        'openai/gpt-6.1-sol'
      )
    ).toBe(0);

    expect(patches).toEqual([
      { models: ['openai/gpt-6.1-sol', 'router/fallback'] },
    ]);
  });

  it('refuses an unknown selector before any request', async () => {
    expect(
      await run('update', 'production-chat', '--selector', 'fastest')
    ).toBe(2);

    expect(patches).toEqual([]);
    expect(stderr()).toContain('Use declared, cost, ttft or tps.');
  });

  it('points the intelligence selector to auto routers before any request', async () => {
    expect(
      await run('update', 'production-chat', '--selector', 'intelligence')
    ).toBe(2);

    expect(patches).toEqual([]);
    expect(stderr()).toContain(
      "Custom routers can't use the intelligence selector."
    );
  });

  it.each([
    ['update', ['--selector', 'cost']],
    ['delete', ['--confirm-name', 'production-chat']],
  ])('reports a failed read before %s as a read', async (verb, flags) => {
    status.read = 500;

    expect(await run(verb, 'production-chat', ...flags)).toBe(1);

    expect(patches).toEqual([]);
    expect(deleted).toEqual([]);
    expect(stderr()).toContain(
      `Failed to read router/production-chat, so it wasn't ${verb}d.`
    );
    expect(stderr()).not.toContain("Can't confirm");
  });

  it.each([
    ['update', ['--selector', 'cost'], 'patch'],
    ['delete', ['--confirm-name', 'production-chat'], 'delete'],
  ] as const)("can't confirm the %s when the API fails", async (verb, flags, call) => {
    status[call] = 500;

    expect(await run(verb, 'production-chat', ...flags, '--json')).toBe(1);

    const failure = JSON.parse(stderr().trim().split('\n').pop()!);
    expect(failure.reason).toBe('unknown_outcome');
  });

  it('deletes nothing when --confirm-name names a different router', async () => {
    const confirm = vi.spyOn(client.input, 'confirm');

    expect(
      await run(
        'delete',
        'production-chat',
        '--confirm-name',
        'other',
        '--json'
      )
    ).toBe(2);

    expect(confirm).not.toHaveBeenCalled();
    expect(deleted).toEqual([]);
    const failure = JSON.parse(stderr().trim().split('\n').pop()!);
    expect(failure.reason).toBe('invalid_arguments');
  });

  it('never prompts with --json on a TTY, and asks for approval', async () => {
    client.stdin.isTTY = true;
    const confirm = vi.spyOn(client.input, 'confirm');

    expect(await run('delete', 'production-chat', '--json')).toBe(2);

    expect(confirm).not.toHaveBeenCalled();
    expect(deleted).toEqual([]);
    const failure = JSON.parse(stderr().trim().split('\n').pop()!);
    expect(failure.reason).toBe('confirmation_required');
  });

  it('never prompts with --non-interactive, and asks for approval', async () => {
    client.nonInteractive = true;
    const confirm = vi.spyOn(client.input, 'confirm');

    expect(await run('delete', 'production-chat', '--non-interactive')).toBe(2);

    expect(confirm).not.toHaveBeenCalled();
    expect(deleted).toEqual([]);
  });

  it('refuses an auto or missing router before asking', async () => {
    const confirm = vi.spyOn(client.input, 'confirm');

    expect(await run('rm', 'support', '--confirm-name', 'support')).toBe(1);
    expect(await run('rm', 'gone', '--confirm-name', 'gone')).toBe(1);
    expect(stderr()).toContain(
      "Couldn't find custom router router/gone in acme."
    );
    expect(confirm).not.toHaveBeenCalled();
    expect(deleted).toEqual([]);
  });
});
