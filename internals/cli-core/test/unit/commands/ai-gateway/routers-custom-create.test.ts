import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import stripAnsi from 'strip-ansi';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import aiGateway from '../../../../src/commands/ai-gateway';

vi.hoisted(() => {
  process.env.__VERCEL_FF_AI_GATEWAY_ROUTERS = '1';
});

let requests: Array<Record<string, unknown>>;
let error: { status: number; code: string; message: string } | undefined;
let taken: Set<string>;
let lookups: string[];
let lookupStatus: number | undefined;
let deleted: Set<string>;

function useApi() {
  requests = [];
  error = undefined;
  taken = new Set();
  lookups = [];
  lookupStatus = undefined;
  deleted = new Set();
  client.scenario.get(
    '/ai-gateway/virtual-model-configs/:slug',
    (req, res, next) => {
      if (req.params.slug === 'list') return next?.();
      lookups.push(req.params.slug);
      if (lookupStatus) {
        res.status(lookupStatus).json({ error: { code: 'forbidden' } });
      } else if (taken.has(req.params.slug)) {
        res.json({ virtualModelSlug: req.params.slug, kind: 'alias' });
      } else {
        res.status(404).json({ error: { code: 'vmc_not_found' } });
      }
    }
  );
  client.scenario.post('/ai-gateway/virtual-model-configs', (req, res) => {
    requests.push(req.body);
    if (deleted.has(req.body.virtualModelSlug)) {
      res.status(409).json({ error: CONFLICT });
      return;
    }
    if (error) {
      res.status(error.status).json({ error });
      return;
    }
    res.status(201).json({
      ...req.body,
      status: 'active',
      createdAt: Date.parse('2026-12-01T10:00:00Z'),
      updatedAt: Date.parse('2026-12-01T10:00:00Z'),
    });
  });
}

function run(...args: string[]) {
  client.setArgv('ai-gateway', 'routers', 'custom', 'create', ...args);
  return aiGateway(client);
}

const stderr = () => stripAnsi(client.stderr.getFullOutput());

describe('ai-gateway routers custom create', () => {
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

  it('creates a router from its members and selector', async () => {
    expect(
      await run(
        'production-chat',
        '--model',
        'openai/gpt-6.1-sol',
        '--model',
        'router/fallback',
        '--selector',
        'cost',
        '--display-name',
        'Production chat'
      )
    ).toBe(0);

    expect(requests).toEqual([
      {
        virtualModelSlug: 'production-chat',
        kind: 'router',
        models: ['openai/gpt-6.1-sol', 'router/fallback'],
        selector: 'cost',
        displayName: 'Production chat',
      },
    ]);
    expect(stderr()).toContain('Created         router/production-chat');
    expect(stderr()).toContain('Selector        Cost');
    expect(stderr()).toContain(
      'Members         openai/gpt-6.1-sol, router/fallback'
    );
    expect(client.stdout.getFullOutput()).toBe('router/production-chat\n');
  });

  it('sends declared order as no selector, and members with effort as objects', async () => {
    expect(
      await run(
        'rated',
        '--model',
        'openai/gpt-6.1-sol:high',
        '--model',
        'deepseek/deepseek-v4.1-flash',
        '--selector',
        'declared',
        '--json'
      )
    ).toBe(0);

    expect(requests[0]).toEqual({
      virtualModelSlug: 'rated',
      kind: 'router',
      models: [
        { slug: 'openai/gpt-6.1-sol', effort: 'high' },
        'deepseek/deepseek-v4.1-flash',
      ],
    });
    const result = JSON.parse(client.stdout.getFullOutput());
    expect(result.outcome).toBe('created');
    expect(result.customRouter.modelId).toBe('router/rated');
  });

  it('asks for members before any request', async () => {
    expect(await run('production-chat', '--json')).toBe(2);

    expect(requests).toEqual([]);
    const failure = JSON.parse(stderr().trim().split('\n').pop()!);
    expect(failure.reason).toBe('missing_arguments');
    expect(failure.next[0].command).toContain(
      'routers custom create production-chat --model <MODEL>'
    );
  });

  it('stops before creating when the name is taken', async () => {
    taken.add('hi');

    expect(await run('hi', '--model', 'openai/gpt-6.1-sol')).toBe(1);

    expect(lookups).toEqual(['hi']);
    expect(requests).toEqual([]);
    expect(stderr()).toContain(
      "Can't create router/hi. Another router or virtual model in acme uses the name hi."
    );
  });

  it('creates the router when the name lookup fails', async () => {
    lookupStatus = 403;

    expect(await run('x', '--model', 'openai/gpt-6.1-sol')).toBe(0);

    expect(requests).toHaveLength(1);
  });

  it('reports the team limit of custom routers', async () => {
    error = {
      status: 429,
      code: 'router_limit_reached',
      message: 'The maximum is 50.',
    };

    expect(await run('production-chat', '--model', 'openai/gpt-6.1-sol')).toBe(
      1
    );
    expect(stderr()).toContain(
      "Can't create router/production-chat. acme has reached its limit of 50 custom routers."
    );
  });

  it('shows the API reason when it rejects the members', async () => {
    error = {
      status: 400,
      code: 'invalid_request',
      message: 'unknown model openai/gpt-0',
    };

    expect(
      await run('x', '--model', 'openai/gpt-0', '--selector', 'cost')
    ).toBe(2);
    expect(stderr()).toContain('unknown model openai/gpt-0 (400)');
  });

  it('reports every invalid setting before sending a request', async () => {
    expect(
      await run(
        'x',
        '--model',
        'openai/gpt-6.1-sol',
        '--selector',
        'fastest',
        '--display-name',
        '',
        '--json'
      )
    ).toBe(2);

    expect(requests).toEqual([]);
    const failure = JSON.parse(stderr().trim().split('\n').pop()!);
    expect(failure.message).toBe(
      "Can't create router/x. 2 settings are invalid."
    );
    expect(
      failure.data.issues.map((issue: { field: string }) => issue.field)
    ).toEqual(['selector', 'display-name']);
  });

  it.each([
    [
      '1',
      "Custom routers can't use the intelligence selector. Create an auto router with vercel ai-gateway routers auto create.",
    ],
    [
      undefined,
      "Custom routers can't use the intelligence selector. Use declared, cost, ttft or tps, or call vercel/auto.",
    ],
  ])('refuses the intelligence selector before any request (named auto routers %s)', async (named, message) => {
    vi.stubEnv('__VERCEL_FF_AI_GATEWAY_NAMED_AUTO_ROUTERS', named);
    expect(
      await run(
        'x',
        '--model',
        'openai/gpt-6.1-sol',
        '--model',
        'deepseek/deepseek-v4.1-flash',
        '--selector',
        'intelligence'
      )
    ).toBe(2);

    expect(requests).toEqual([]);
    expect(stderr()).toContain(message);
  });

  it.each([
    ['1', true],
    [undefined, false],
  ])('points scores to auto routers only with them on (named auto routers %s)', async (named, pointsToAuto) => {
    vi.stubEnv('__VERCEL_FF_AI_GATEWAY_NAMED_AUTO_ROUTERS', named);
    expect(await run('x', '--model', 'openai/gpt-6.1-sol=80')).toBe(2);

    expect(stderr()).toContain('Custom router members take no score.');
    expect(stderr().includes('routers auto create')).toBe(pointsToAuto);
  });

  it('rejects scores and empty members before any request', async () => {
    expect(await run('x', '--model', 'openai/gpt-6.1-sol=80')).toBe(2);
    expect(stderr()).toContain('Custom router members take no score.');

    expect(await run('x', '--model', '')).toBe(2);
    expect(stderr()).toContain('Give each --model a value.');

    expect(requests).toEqual([]);
  });

  it("can't confirm the outcome when the API fails", async () => {
    error = { status: 500, code: 'internal', message: 'boom' };

    expect(await run('x', '--model', 'openai/gpt-6.1-sol', '--json')).toBe(1);

    const failure = JSON.parse(stderr().trim().split('\n').pop()!);
    expect(failure.reason).toBe('unknown_outcome');
  });

  it('names the role when the team can’t create custom routers', async () => {
    error = { status: 403, code: 'forbidden', message: 'Not authorized' };

    expect(await run('x', '--model', 'openai/gpt-6.1-sol')).toBe(1);

    expect(stderr()).toContain(
      "Your role on acme can't create custom routers."
    );
  });

  it('asks for the name only at a terminal', async () => {
    client.nonInteractive = true;

    expect(await run()).toBe(2);
    expect(requests).toEqual([]);
    expect(stderr()).toContain(
      'vercel ai-gateway routers custom create takes one name'
    );
  });

  it('sends required capabilities and compliance settings', async () => {
    expect(
      await run(
        'x',
        '--model',
        'openai/gpt-6.1-sol',
        '--has',
        'vision',
        '--has',
        'tool-use',
        '--zero-data-retention',
        '--disallow-prompt-training'
      )
    ).toBe(0);

    expect(requests[0]).toEqual({
      virtualModelSlug: 'x',
      kind: 'router',
      models: ['openai/gpt-6.1-sol'],
      has: ['tool-use', 'vision'],
      zeroDataRetention: true,
      disallowPromptTraining: true,
    });
  });

  it('refuses an unknown capability before any request', async () => {
    expect(
      await run('x', '--model', 'openai/gpt-6.1-sol', '--has', 'telepathy')
    ).toBe(2);

    expect(requests).toEqual([]);
    expect(stderr()).toContain("telepathy isn't a capability.");
  });

  describe('at a terminal', () => {
    beforeEach(() => {
      vi.stubEnv('CI', '');
      process.env.VERCEL_AI_GATEWAY_URL = client.apiUrl;
      client.scenario.get('/v1/models', (_req, res) => {
        res.json({ object: 'list', data: CATALOG });
      });
      client.scenario.get(
        '/ai-gateway/virtual-model-configs/list',
        (_req, res) => {
          res.json({
            virtualModelConfigs: [
              {
                virtualModelSlug: 'chat',
                kind: 'alias',
                modelSlug: 'openai/gpt-6.1-sol',
              },
              { virtualModelSlug: 'old', kind: 'alias', status: 'archived' },
            ],
            cursor: null,
          });
        }
      );
      client.scenario.get('/ai-gateway/routers', (_req, res) => {
        res.json({
          routers: [
            {
              virtualModelSlug: 'fallback',
              kind: 'router',
              models: ['openai/gpt-6.1-sol'],
            },
          ],
        });
      });
    });

    afterEach(() => {
      vi.unstubAllEnvs();
      delete process.env.VERCEL_AI_GATEWAY_URL;
    });

    it('asks for every setting the dashboard form has', async () => {
      const exitCode = run();
      await answerName('production-chat');
      await expect(client.stderr).toOutput('Display name?');
      client.stdin.write('Production chat\n');
      await expect(client.stderr).toOutput('Description?');
      client.stdin.write('\n');

      await expect(client.stderr).toOutput('Member 1?');
      client.stdin.write('vmc/');
      await expect(client.stderr).toOutput('vmc/chat');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Change the members?');
      client.events.keypress('down');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Member 2?');
      client.stdin.write('fallback');
      await expect(client.stderr).toOutput('router/fallback');
      client.events.keypress('enter');

      await expect(client.stderr).toOutput('Change the members?');
      for (let i = 0; i < 4; i++) client.events.keypress('down');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Which member?');
      client.events.keypress('down');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Move router/fallback to?');
      client.events.keypress('up');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Change the members?');
      client.events.keypress('enter');

      await expect(client.stderr).toOutput('How should it order its members?');
      client.events.keypress('down');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Required capabilities?');
      for (let i = 0; i < 3; i++) client.events.keypress('down');
      client.events.keypress('space');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Compliance?');
      client.events.keypress('space');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Create router/production-chat?');
      client.events.keypress('enter');

      expect(await exitCode).toBe(0);
      const created = {
        virtualModelSlug: 'production-chat',
        kind: 'router',
        models: ['router/fallback', 'vmc/chat'],
        selector: 'cost',
        displayName: 'Production chat',
        has: ['tool-use'],
        zeroDataRetention: true,
      };
      expect(requests).toEqual([created]);
      expect(stderr()).not.toContain('vmc/old');
      expect(stderr()).toMatch(/Members +router\/fallback\n +vmc\/chat/);
      expect(stderr()).toContain('Capabilities    Tool use');
      expect(stderr()).toContain('Compliance      Zero data retention');

      const replay = replayArgs();
      expect(replay).toEqual([
        '--model',
        'router/fallback',
        '--model',
        'vmc/chat',
        '--selector',
        'cost',
        '--display-name',
        '<TEXT>',
        '--has',
        'tool-use',
        '--zero-data-retention',
      ]);
      client.nonInteractive = true;
      expect(
        await run(
          'production-chat',
          ...replay.map(arg => (arg === '<TEXT>' ? 'Production chat' : arg))
        )
      ).toBe(0);
      expect(requests[1]).toEqual(created);
    });

    it('edits and removes members', async () => {
      const exitCode = run();
      await answerName('x');
      await skipIdentity();
      await expect(client.stderr).toOutput('Member 1?');
      client.stdin.write('gpt-6.1');
      await expect(client.stderr).toOutput('openai/gpt-6.1-sol');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Change the members?');
      client.events.keypress('down');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Member 2?');
      client.stdin.write('flash');
      await expect(client.stderr).toOutput('deepseek/deepseek-v4.1-flash');
      client.events.keypress('enter');

      await expect(client.stderr).toOutput('Change the members?');
      client.events.keypress('down');
      client.events.keypress('down');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Which member?');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Replace openai/gpt-6.1-sol with?');
      client.stdin.write('vmc/chat');
      await expect(client.stderr).toOutput('vmc/chat');
      client.events.keypress('enter');

      await expect(client.stderr).toOutput('Change the members?');
      for (let i = 0; i < 3; i++) client.events.keypress('down');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Which member?');
      client.events.keypress('down');
      client.events.keypress('enter');
      await keepRest();

      expect(await exitCode).toBe(0);
      expect(requests[0].models).toEqual(['vmc/chat']);
    });

    it('offers only the selectors the members support', async () => {
      const exitCode = run();
      await answerName('embeddings');
      await skipIdentity();
      await expect(client.stderr).toOutput('Member 1?');
      client.stdin.write('embed');
      await expect(client.stderr).toOutput('openai/text-embed-4');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Change the members?');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('How should it order its members?');
      const selectors = client.getScreen();
      expect(selectors).toContain('Cost');
      expect(selectors).not.toContain('Tokens per second');
      client.events.keypress('down');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Required capabilities?');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Compliance?');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Create router/embeddings?');
      client.events.keypress('enter');

      expect(await exitCode).toBe(0);
      expect(requests[0]).toEqual({
        virtualModelSlug: 'embeddings',
        kind: 'router',
        models: ['openai/text-embed-4'],
        selector: 'cost',
      });
    });

    it('asks for the selector again when new members can’t use it', async () => {
      const exitCode = run();
      await answerName('x');
      await skipIdentity();
      await pickFirstMember();
      await expect(client.stderr).toOutput('Change the members?');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('How should it order its members?');
      client.events.keypress('down');
      client.events.keypress('down');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Required capabilities?');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Compliance?');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Create router/x?');
      client.stdin.write('n\n');

      await expect(client.stderr).toOutput('What do you want to change?');
      for (let i = 0; i < 3; i++) client.events.keypress('down');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Change the members?');
      client.events.keypress('down');
      client.events.keypress('down');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Which member?');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Replace openai/gpt-6.1-sol with?');
      client.stdin.write('embed');
      await expect(client.stderr).toOutput('openai/text-embed-4');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Change the members?');
      client.events.keypress('enter');

      await expect(client.stderr).toOutput(
        "Time to first token doesn't work with these members."
      );
      await expect(client.stderr).toOutput('How should it order its members?');
      const selectors = client.getScreen();
      expect(selectors).not.toContain('Time to first token');
      client.events.keypress('down');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Create router/x?');
      client.events.keypress('enter');

      expect(await exitCode).toBe(0);
      expect(requests).toEqual([
        {
          virtualModelSlug: 'x',
          kind: 'router',
          models: ['openai/text-embed-4'],
          selector: 'cost',
        },
      ]);
    });

    it('cancels without creating when the confirmation is declined', async () => {
      const exitCode = run('--model', 'openai/gpt-6.1-sol');
      await answerName('x');
      await skipIdentity();
      await expect(client.stderr).toOutput('How should it order its members?');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Required capabilities?');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Compliance?');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Create router/x?');
      client.stdin.write('n\n');
      await expect(client.stderr).toOutput('What do you want to change?');
      client.events.keypress('up');
      client.events.keypress('enter');

      expect(await exitCode).toBe(130);
      expect(requests).toEqual([]);
      expect(stderr()).toContain('Canceled. Nothing was changed.');
    });

    it('asks again when the name is taken', async () => {
      taken.add('hi');
      const exitCode = run();
      await expect(client.stderr).toOutput('Name?');
      client.stdin.write('hi\n');
      await expect(client.stderr).toOutput(
        'router/hi is already taken in acme by a router or virtual model.'
      );
      expect(stderr()).not.toContain('Display name?');
      client.stdin.write('\u0015production-chat\n');
      await skipIdentity();
      await pickFirstMember();
      await keepRest();

      expect(await exitCode).toBe(0);
      expect(lookups).toEqual(['hi', 'production-chat']);
      expect(requests).toHaveLength(1);
      expect(requests[0].virtualModelSlug).toBe('production-chat');
    });

    it('rejects a name that is not a slug without a lookup', async () => {
      const exitCode = run();
      await expect(client.stderr).toOutput('Name?');
      client.stdin.write('vercel/auto\n');
      await expect(client.stderr).toOutput(
        'Use letters, numbers, periods, underscores, or hyphens.'
      );
      client.stdin.write('\u0015production-chat\n');
      await skipIdentity();
      await pickFirstMember();
      await keepRest();

      expect(await exitCode).toBe(0);
      expect(lookups).toEqual(['production-chat']);
    });

    it('checks a given name before asking for members', async () => {
      taken.add('hi');

      expect(await run('hi')).toBe(1);

      expect(requests).toEqual([]);
      expect(stderr()).not.toContain('Member 1?');
      expect(stderr()).toContain(
        "Can't create router/hi. Another router or virtual model in acme uses the name hi."
      );
    });

    it('continues when the name lookup fails', async () => {
      lookupStatus = 403;
      const exitCode = run();
      await answerName('production-chat');
      await skipIdentity();
      await pickFirstMember();
      await keepRest();

      expect(await exitCode).toBe(0);
      expect(requests[0].virtualModelSlug).toBe('production-chat');
    });

    it('asks again when the create finds the name taken', async () => {
      deleted.add('hi');
      const exitCode = run('--model', 'openai/gpt-6.1-sol');
      await answerName('hi');
      await skipIdentity();
      await expect(client.stderr).toOutput('How should it order its members?');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Required capabilities?');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Compliance?');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Create router/hi?');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput(
        'router/hi is already taken in acme by a router or virtual model.'
      );
      await expect(client.stderr).toOutput('Name?');
      client.stdin.write('production-chat\n');
      await expect(client.stderr).toOutput('Create router/production-chat?');
      client.events.keypress('enter');

      expect(await exitCode).toBe(0);
      expect(requests.map(request => request.virtualModelSlug)).toEqual([
        'hi',
        'production-chat',
      ]);
      expect(stderr()).toContain('Created         router/production-chat');
    });

    it('reports a taken name it was given instead of asking again', async () => {
      deleted.add('hi');

      expect(await run('hi', '--model', 'openai/gpt-6.1-sol')).toBe(1);

      expect(requests).toHaveLength(1);
      expect(stderr()).toContain(
        "Can't create router/hi. Another router or virtual model in acme uses the name hi."
      );
    });

    it('refuses the intelligence selector before any prompt', async () => {
      expect(await run('rated', '--selector', 'intelligence')).toBe(2);

      expect(requests).toEqual([]);
      expect(stderr()).not.toContain('Member 1?');
      expect(stderr()).toContain(
        "Custom routers can't use the intelligence selector."
      );
    });
  });
});

async function answerName(name: string) {
  await expect(client.stderr).toOutput('Name?');
  client.stdin.write(`${name}\n`);
}

async function skipIdentity() {
  await expect(client.stderr).toOutput('Display name?');
  client.stdin.write('\n');
  await expect(client.stderr).toOutput('Description?');
  client.stdin.write('\n');
}

async function pickFirstMember() {
  await expect(client.stderr).toOutput('Member 1?');
  client.stdin.write('gpt-6.1');
  await expect(client.stderr).toOutput('openai/gpt-6.1-sol');
  client.events.keypress('enter');
}

async function keepRest() {
  for (const prompt of [
    'Change the members?',
    'How should it order its members?',
    'Required capabilities?',
    'Compliance?',
    'Create router/',
  ]) {
    await expect(client.stderr).toOutput(prompt);
    client.events.keypress('enter');
  }
}

function replayArgs(): string[] {
  const prefix = 'vercel ai-gateway routers custom create <NAME>';
  const line = stderr()
    .split('\n')
    .map(text => text.trim())
    .findLast(text => text.startsWith(prefix));
  return (line?.slice(prefix.length).match(/'[^']*'|\S+/g) ?? []).map(arg =>
    arg.replace(/^'|'$/g, '')
  );
}

const CATALOG = [
  { id: 'openai/gpt-6.1-sol', type: 'language', owned_by: 'openai' },
  {
    id: 'deepseek/deepseek-v4.1-flash',
    type: 'language',
    owned_by: 'deepseek',
  },
  { id: 'openai/text-embed-4', type: 'embedding', owned_by: 'openai' },
  { id: 'openai/gpt-image-3', type: 'image', owned_by: 'openai' },
  { id: 'openai/gpt-realtime-2', type: 'realtime', owned_by: 'openai' },
];

const CONFLICT = {
  code: 'virtual_model_config_exists',
  message: 'A router or virtual model with this slug already exists.',
};
