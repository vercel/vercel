import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

let requests: Array<Record<string, unknown>>;
let defaultReads: number;
let error: { status: number; code: string; message: string } | undefined;
let taken: Set<string>;
let lookups: string[];
let lookupStatus: number | undefined;
let deleted: Set<string>;
let builtIn: string[] | undefined;
let defaultTiers: string[] | null;

function useApi() {
  requests = [];
  defaultReads = 0;
  error = undefined;
  taken = new Set();
  lookups = [];
  lookupStatus = undefined;
  deleted = new Set();
  builtIn = undefined;
  defaultTiers = null;
  client.scenario.get(
    '/ai-gateway/virtual-model-configs/:slug',
    (req, res, next) => {
      if (req.params.slug === 'list') return next?.();
      lookups.push(req.params.slug);
      if (lookupStatus) {
        res.status(lookupStatus).json({ error: { code: 'forbidden' } });
      } else if (taken.has(req.params.slug)) {
        res.json({ virtualModelSlug: req.params.slug, kind: 'router' });
      } else {
        res.status(404).json({ error: { code: 'vmc_not_found' } });
      }
    }
  );
  client.scenario.get('/ai-gateway/auto-router', (_req, res) => {
    defaultReads++;
    res.json({
      default: { ...defaultRouter, tierDescriptions: defaultTiers },
      ...(builtIn && { builtInTierDescriptions: builtIn }),
    });
  });
  client.scenario.post('/ai-gateway/auto-router/routers', (req, res) => {
    requests.push(req.body);
    if (deleted.has(req.body.slug)) {
      res.status(409).json({ error: CONFLICT });
      return;
    }
    if (error) {
      res.status(error.status).json({ error });
      return;
    }
    const { slug, ...fields } = req.body;
    res.status(201).json(autoRouter(slug, fields));
  });
}

function run(...args: string[]) {
  client.setArgv('ai-gateway', 'routers', 'auto', 'create', ...args);
  return aiGateway(client);
}

async function tiersFile(content: string) {
  const file = join(
    await mkdtemp(join(tmpdir(), 'auto-router-')),
    'tiers.json'
  );
  await writeFile(file, content);
  return file;
}

const stderr = () => stripAnsi(client.stderr.getFullOutput());

describe('ai-gateway routers auto create', () => {
  beforeEach(() => {
    useUser();
    const team = useTeam('team_acme');
    team.slug = 'acme';
    client.config.currentTeam = team.id;
    client.stdout.isTTY = false;
    useApi();
  });

  it('copies vercel/auto when no settings are given', async () => {
    expect(await run('support')).toBe(0);

    expect(requests).toEqual([
      {
        slug: 'support',
        models: defaultRouter.models,
        decisionModel: defaultRouter.decisionModel,
        preference: defaultRouter.preference,
      },
    ]);
    expect(stderr()).toContain('Created         router/support');
    expect(stderr()).toContain('ai-gateway routers auto inspect support');
    expect(client.stdout.getFullOutput()).toBe('router/support\n');
  });

  it('sends the target models, decision model, and preference it is given', async () => {
    expect(
      await run(
        'router/support',
        '--model',
        'openai/gpt-6.1-sol=80:high',
        '--model',
        'deepseek/deepseek-v4.1-flash=30',
        '--decision-model',
        'openai/gpt-6-luna-decisions',
        '--preference',
        'cost',
        '--json'
      )
    ).toBe(0);

    expect(defaultReads).toBe(0);
    expect(requests).toEqual([
      {
        slug: 'support',
        models: [
          { slug: 'openai/gpt-6.1-sol', intelligence: 0.8, effort: 'high' },
          { slug: 'deepseek/deepseek-v4.1-flash', intelligence: 0.3 },
        ],
        decisionModel: 'openai/gpt-6-luna-decisions',
        preference: 'cost',
      },
    ]);
    const result = JSON.parse(client.stdout.getFullOutput());
    expect(result.outcome).toBe('created');
    expect(result.autoRouter.modelId).toBe('router/support');
    expect(result.next[0].command).toContain(
      'ai-gateway routers auto inspect support'
    );
  });

  it('reads tier descriptions from a JSON file', async () => {
    const file = await tiersFile(JSON.stringify(['a', 'b', 'c', 'd']));
    expect(await run('support', '--tier-descriptions', file)).toBe(0);

    expect(requests[0].tierDescriptions).toEqual(['a', 'b', 'c', 'd']);
  });

  it('refuses tier descriptions that are not a JSON array of strings', async () => {
    const file = await tiersFile('{"light": "a"}');
    expect(await run('support', '--tier-descriptions', file)).toBe(2);

    expect(requests).toEqual([]);
    expect(stderr()).toContain("Can't read --tier-descriptions.");
  });

  it.each([
    'openai/gpt-6.1-sol',
    'openai/gpt-6.1-sol=101',
    'openai/gpt-6.1-sol=high',
  ])('refuses --model %s before any request', async value => {
    expect(await run('support', '--model', value)).toBe(2);

    expect(requests).toEqual([]);
    expect(stderr()).toContain(`Can't read --model ${value}.`);
    expect(stderr()).toContain('Use MODEL=SCORE');
  });

  it('refuses to create vercel/auto', async () => {
    expect(await run('vercel/auto')).toBe(2);

    expect(requests).toEqual([]);
    expect(stderr()).toContain("Can't create vercel/auto. Vercel manages it.");
  });

  it('names the conflict when the name is taken', async () => {
    error = {
      status: 409,
      code: 'virtual_model_config_exists',
      message: 'support is a virtual model',
    };

    expect(await run('support')).toBe(1);

    expect(stderr()).toContain(
      "Can't create router/support. Another router or virtual model in acme uses the name support."
    );
  });

  it('stops before any other request when the name is taken', async () => {
    taken.add('hi');

    expect(await run('hi')).toBe(1);

    expect(lookups).toEqual(['hi']);
    expect(defaultReads).toBe(0);
    expect(requests).toEqual([]);
    expect(stderr()).toContain(
      "Can't create router/hi. Another router or virtual model in acme uses the name hi."
    );
  });

  it('reports a taken name as a conflict in JSON', async () => {
    taken.add('hi');

    expect(await run('hi', '--json')).toBe(1);

    expect(requests).toEqual([]);
    const failure = JSON.parse(stderr().trim().split('\n').pop()!);
    expect(failure.reason).toBe('conflict');
  });

  it('creates the router when the name lookup fails', async () => {
    lookupStatus = 403;

    expect(await run('support')).toBe(0);

    expect(lookups).toEqual(['support']);
    expect(requests[0].slug).toBe('support');
  });

  it('reports the team limit', async () => {
    error = {
      status: 429,
      code: 'auto_router_limit_reached',
      message: 'The maximum is 350.',
    };

    expect(await run('support', '--json')).toBe(1);

    const failure = JSON.parse(stderr().trim().split('\n').pop()!);
    expect(failure.reason).toBe('plan_limit');
  });

  it('shows the API reason when it rejects the settings', async () => {
    error = {
      status: 400,
      code: 'invalid_request',
      message: 'models must have 2 to 4 members',
    };

    expect(
      await run(
        'support',
        '--model',
        'openai/gpt-6.1-sol=80',
        '--model',
        'deepseek/deepseek-v4.1-flash=30'
      )
    ).toBe(2);

    expect(stderr()).toContain(
      "Can't create router/support. The API rejected its settings."
    );
    expect(stderr()).toContain('models must have 2 to 4 members (400)');
  });

  it('reports every invalid setting before sending a request', async () => {
    const file = await tiersFile('["light", "standard", "advanced"]');

    expect(
      await run(
        'support',
        '--model',
        'openai/gpt-6.1-sol=80',
        '--preference',
        'fastest',
        '--tier-descriptions',
        file,
        '--json'
      )
    ).toBe(2);

    expect(requests).toEqual([]);
    const failure = JSON.parse(stderr().trim().split('\n').pop()!);
    expect(failure.reason).toBe('invalid_arguments');
    expect(failure.message).toBe(
      "Can't create router/support. 3 settings are invalid."
    );
    expect(
      failure.data.issues.map((issue: { field: string }) => issue.field)
    ).toEqual(['model', 'preference', 'tier-descriptions']);
  });

  it('refuses a target model listed twice at the same effort', async () => {
    expect(
      await run(
        'support',
        '--model',
        'openai/gpt-6.1-sol=80:high',
        '--model',
        'openai/gpt-6.1-sol=70:high'
      )
    ).toBe(2);

    expect(requests).toEqual([]);
    expect(stderr()).toContain(
      'openai/gpt-6.1-sol at high effort is listed more than once.'
    );
  });

  it('refuses an effort the API does not take', async () => {
    expect(
      await run(
        'support',
        '--model',
        'openai/gpt-6.1-sol=80:turbo',
        '--model',
        'deepseek/deepseek-v4.1-flash=30'
      )
    ).toBe(2);

    expect(requests).toEqual([]);
    expect(stderr()).toContain(
      "Can't read --model openai/gpt-6.1-sol=80:turbo."
    );
  });

  it('refuses an empty decision model instead of copying the default', async () => {
    expect(await run('support', '--decision-model', '')).toBe(2);

    expect(requests).toEqual([]);
    expect(stderr()).toContain(
      'Name a decision model, like openai/gpt-6-luna-decisions.'
    );
  });

  it("can't confirm the outcome when the API fails", async () => {
    error = { status: 500, code: 'internal', message: 'boom' };

    expect(await run('support', '--json')).toBe(1);

    const failure = JSON.parse(stderr().trim().split('\n').pop()!);
    expect(failure.reason).toBe('unknown_outcome');
    expect(failure.message).toBe(
      "Can't confirm whether router/support was created. The API failed to respond."
    );
  });

  it('names the role when the team can’t create auto routers', async () => {
    error = { status: 403, code: 'forbidden', message: 'Not authorized' };

    expect(await run('support')).toBe(1);

    expect(stderr()).toContain("Your role on acme can't create auto routers.");
  });

  it('asks for the name only at a terminal', async () => {
    client.nonInteractive = true;

    expect(await run()).toBe(2);
    expect(requests).toEqual([]);
    expect(stderr()).toContain(
      'vercel ai-gateway routers auto create takes one name'
    );
  });

  it('uses the built-in tier descriptions instead of copying vercel/auto’s', async () => {
    defaultTiers = ['a', 'b', 'c', 'd'];

    expect(await run('support', '--no-tier-descriptions')).toBe(0);
    expect(await run('copy')).toBe(0);

    expect(requests[0]).not.toHaveProperty('tierDescriptions');
    expect(requests[1].tierDescriptions).toEqual(['a', 'b', 'c', 'd']);
  });

  it('refuses --tier-descriptions with --no-tier-descriptions', async () => {
    const file = await tiersFile(JSON.stringify(['a', 'b', 'c', 'd']));

    expect(
      await run(
        'support',
        '--tier-descriptions',
        file,
        '--no-tier-descriptions'
      )
    ).toBe(2);
    expect(requests).toEqual([]);
  });

  it('refuses a reserved name before any request', async () => {
    expect(await run('vercel-support')).toBe(2);

    expect(requests).toEqual([]);
    expect(lookups).toEqual([]);
    expect(stderr()).toContain(
      "Can't create router/vercel-support. auto, create, vercel and names starting with vercel- are reserved."
    );
  });

  describe('at a terminal with no name', () => {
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
            ],
            cursor: null,
          });
        }
      );
    });

    afterEach(() => {
      vi.unstubAllEnvs();
      delete process.env.VERCEL_AI_GATEWAY_URL;
    });

    it('creates the same copy as before when every answer is the default', async () => {
      builtIn = BUILT_IN;
      const exitCode = run();
      await answerName('support');
      await keepEverything();

      expect(await exitCode).toBe(0);
      expect(requests).toEqual([
        {
          slug: 'support',
          models: defaultRouter.models,
          decisionModel: defaultRouter.decisionModel,
          preference: defaultRouter.preference,
        },
      ]);
      expect(requests[0]).not.toHaveProperty('builtInTierDescriptions');
      expect(stderr()).toMatch(
        /Target models +1\. anthropic\/claude-fable-5\.2 \(Frontier 95\)\n +2\. deepseek\/deepseek-v4\.1-flash \(Light 30\)/
      );
      expect(stderr()).toContain(
        'Run this again without prompts:\n    vercel ai-gateway routers auto create <NAME>\n'
      );
    });

    it('builds two target models from scratch', async () => {
      const exitCode = run();
      await answerName('support');
      await expect(client.stderr).toOutput('How do you want to start?');
      client.events.keypress('down');
      client.events.keypress('enter');

      await expect(client.stderr).toOutput('Target model 1?');
      client.stdin.write('gpt-6.1');
      await expect(client.stderr).toOutput('openai/gpt-6.1-sol');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput(
        'Intelligence for openai/gpt-6.1-sol?'
      );
      client.events.keypress('down');
      client.events.keypress('down');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput(
        'Score for openai/gpt-6.1-sol, 0 to 100?'
      );
      client.events.keypress('enter');
      await expect(client.stderr).toOutput(
        'Reasoning effort for openai/gpt-6.1-sol?'
      );
      const efforts = client.getScreen();
      expect(efforts).toContain('Extra High');
      expect(efforts).not.toContain('Minimal');
      for (let i = 0; i < 4; i++) client.events.keypress('down');
      client.events.keypress('enter');

      await expect(client.stderr).toOutput('Target model 2?');
      client.stdin.write('flash');
      await expect(client.stderr).toOutput('deepseek/deepseek-v4.1-flash');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput(
        'Intelligence for deepseek/deepseek-v4.1-flash?'
      );
      client.events.keypress('enter');
      await expect(client.stderr).toOutput(
        'Score for deepseek/deepseek-v4.1-flash, 0 to 100?'
      );
      client.stdin.write('25\n');

      await expect(client.stderr).toOutput('Change the target models?');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Decision model?');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Preference?');
      client.events.keypress('down');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Tier descriptions?');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Create router/support?');
      client.events.keypress('enter');

      expect(await exitCode).toBe(0);
      const created = {
        slug: 'support',
        models: [
          { slug: 'openai/gpt-6.1-sol', intelligence: 0.85, effort: 'high' },
          { slug: 'deepseek/deepseek-v4.1-flash', intelligence: 0.25 },
        ],
        decisionModel: defaultRouter.decisionModel,
        preference: 'cost',
      };
      expect(requests).toEqual([created]);
      expect(stderr()).not.toContain(
        'Reasoning effort for deepseek/deepseek-v4.1-flash?'
      );

      const replay = replayArgs();
      expect(replay).toEqual([
        '--model',
        'openai/gpt-6.1-sol=85:high',
        '--model',
        'deepseek/deepseek-v4.1-flash=25',
        '--preference',
        'cost',
        '--decision-model',
        'openai/gpt-6-luna-decisions',
      ]);
      client.nonInteractive = true;
      expect(await run('support', ...replay)).toBe(0);
      expect(requests[1]).toEqual(created);
    });

    it('edits, removes, and adds target models from vercel/auto', async () => {
      const exitCode = run();
      await answerName('support');
      await expect(client.stderr).toOutput('How do you want to start?');
      client.events.keypress('enter');

      await expect(client.stderr).toOutput('Change the target models?');
      client.events.keypress('down');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Target model 3?');
      client.stdin.write('gpt-6.1');
      await expect(client.stderr).toOutput('openai/gpt-6.1-sol');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput(
        'Intelligence for openai/gpt-6.1-sol?'
      );
      for (let i = 0; i < 3; i++) client.events.keypress('down');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput(
        'Score for openai/gpt-6.1-sol, 0 to 100?'
      );
      client.events.keypress('enter');
      await expect(client.stderr).toOutput(
        'Reasoning effort for openai/gpt-6.1-sol?'
      );
      client.events.keypress('enter');

      await expect(client.stderr).toOutput('Change the target models?');
      client.events.keypress('down');
      client.events.keypress('down');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Which target model?');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput(
        'Replace anthropic/claude-fable-5.2 with?'
      );
      client.events.keypress('enter');
      await expect(client.stderr).toOutput(
        'Intelligence for anthropic/claude-fable-5.2?'
      );
      client.events.keypress('up');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput(
        'Score for anthropic/claude-fable-5.2, 0 to 100?'
      );
      client.stdin.write('50\n');
      await expect(client.stderr).toOutput(
        'Reasoning effort for anthropic/claude-fable-5.2?'
      );
      const efforts = client.getScreen();
      expect(efforts).toContain('Medium');
      expect(efforts).not.toContain('Extra High');
      for (let i = 0; i < 3; i++) client.events.keypress('down');
      client.events.keypress('enter');

      await expect(client.stderr).toOutput('Change the target models?');
      for (let i = 0; i < 3; i++) client.events.keypress('down');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Which target model?');
      client.events.keypress('down');
      client.events.keypress('enter');

      await expect(client.stderr).toOutput('Change the target models?');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Decision model?');
      client.stdin.write('judge');
      await expect(client.stderr).toOutput('acme/judge-1');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Preference?');
      client.events.keypress('down');
      client.events.keypress('down');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Tier descriptions?');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Create router/support?');
      client.events.keypress('enter');

      expect(await exitCode).toBe(0);
      expect(requests).toEqual([
        {
          slug: 'support',
          models: [
            {
              slug: 'anthropic/claude-fable-5.2',
              intelligence: 0.5,
              effort: 'high',
            },
            { slug: 'openai/gpt-6.1-sol', intelligence: 1 },
          ],
          decisionModel: 'acme/judge-1',
          preference: 'quality',
        },
      ]);
      expect(stderr()).toContain(
        'anthropic/claude-fable-5.2 (Standard 50, high effort)'
      );
      expect(replayArgs()).toEqual([
        '--model',
        'anthropic/claude-fable-5.2=50:high',
        '--model',
        'openai/gpt-6.1-sol=100',
        '--preference',
        'quality',
        '--decision-model',
        'acme/judge-1',
      ]);
    });

    it('sends four tier descriptions of your own, and shows the built-in ones', async () => {
      builtIn = [
        'Built light',
        'Built standard',
        'Built advanced',
        'Built frontier',
      ];
      const exitCode = run();
      await answerName('support');
      await keepUntilTiers();
      client.events.keypress('down');
      client.events.keypress('enter');

      await expect(client.stderr).toOutput('Built-in: Built light');
      await expect(client.stderr).toOutput('Light (0–30)?');
      client.stdin.write('one\n');
      await expect(client.stderr).toOutput('Standard (30–60)?');
      client.stdin.write('\n');
      await expect(client.stderr).toOutput('Describe all four tiers');
      client.stdin.write('two\n');
      await expect(client.stderr).toOutput('Advanced (60–85)?');
      client.stdin.write('three\n');
      await expect(client.stderr).toOutput('Frontier (85–100)?');
      client.stdin.write('four\n');
      await expect(client.stderr).toOutput('Create router/support?');
      client.events.keypress('enter');

      expect(await exitCode).toBe(0);
      expect(requests[0].tierDescriptions).toEqual([
        'one',
        'two',
        'three',
        'four',
      ]);
      expect(replayArgs()).toEqual(['--tier-descriptions', '<FILE>']);
    });

    it('replays the built-in descriptions when vercel/auto has its own', async () => {
      defaultTiers = ['a', 'b', 'c', 'd'];
      const exitCode = run();
      await answerName('support');
      await keepUntilTiers();
      expect(client.getScreen()).toContain(
        "Keep vercel/auto's descriptions (default)"
      );
      client.events.keypress('down');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Create router/support?');
      client.events.keypress('enter');

      expect(await exitCode).toBe(0);
      expect(requests[0]).not.toHaveProperty('tierDescriptions');
      const replay = replayArgs();
      expect(replay).toEqual(['--no-tier-descriptions']);
      client.nonInteractive = true;
      expect(await run('support', ...replay)).toBe(0);
      expect(requests[1]).toEqual(requests[0]);
    });

    it('never sends the built-in descriptions back', async () => {
      builtIn = [
        'Built light',
        'Built standard',
        'Built advanced',
        'Built frontier',
      ];
      const exitCode = run();
      await answerName('support');
      await keepUntilTiers();
      client.events.keypress('down');
      client.events.keypress('enter');
      await writeTiers(builtIn);
      await expect(client.stderr).toOutput('Create router/support?');
      client.events.keypress('enter');

      expect(await exitCode).toBe(0);
      expect(requests[0]).not.toHaveProperty('tierDescriptions');
    });

    it('cancels without creating when the confirmation is declined', async () => {
      const exitCode = run();
      await answerName('support');
      await keepUntilTiers();
      client.events.keypress('down');
      client.events.keypress('enter');
      await writeTiers(['a', 'b', 'c', 'd']);
      await expect(client.stderr).toOutput('Create router/support?');
      client.stdin.write('n\n');
      await expect(client.stderr).toOutput('What do you want to change?');
      client.events.keypress('up');
      client.events.keypress('enter');

      expect(await exitCode).toBe(130);
      expect(requests).toEqual([]);
      expect(stderr()).not.toContain('Built-in:');
      expect(stderr()).toContain('Canceled. Nothing was changed.');
    });

    it('goes back to a setting when the confirmation is declined', async () => {
      const exitCode = run();
      await answerName('support');
      await keepUntilTiers();
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Create router/support?');
      client.stdin.write('n\n');
      await expect(client.stderr).toOutput('What do you want to change?');
      for (let i = 0; i < 3; i++) client.events.keypress('down');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Preference?');
      client.events.keypress('down');
      client.events.keypress('enter');
      await expect(client.stderr).toOutput('Create router/support?');
      client.events.keypress('enter');

      expect(await exitCode).toBe(0);
      expect(requests).toHaveLength(1);
      expect(requests[0].preference).toBe('cost');
      expect(replayArgs()).toEqual(['--preference', 'cost']);
    });

    it('refuses vercel/auto and reserved names at the prompt', async () => {
      const exitCode = run();
      await expect(client.stderr).toOutput('Name?');
      client.stdin.write('vercel/auto\n');
      await expect(client.stderr).toOutput("vercel/auto is Vercel's");
      client.stdin.write('\u0015auto\n');
      await expect(client.stderr).toOutput('are reserved');
      client.stdin.write('\u0015support\n');
      await keepEverything();

      expect(await exitCode).toBe(0);
      expect(lookups).toEqual(['support']);
      expect(requests[0].slug).toBe('support');
    });

    it('asks again when the name is taken', async () => {
      taken.add('hi');
      const exitCode = run();
      await expect(client.stderr).toOutput('Name?');
      client.stdin.write('hi\n');
      await expect(client.stderr).toOutput(
        'router/hi is already taken in acme by a router or virtual model.'
      );
      expect(stderr()).not.toContain('How do you want to start?');
      client.stdin.write('\u0015support\n');
      await keepEverything();

      expect(await exitCode).toBe(0);
      expect(lookups).toEqual(['hi', 'support']);
      expect(requests).toHaveLength(1);
      expect(requests[0].slug).toBe('support');
    });

    it('asks again when the create finds the name taken', async () => {
      deleted.add('hi');
      const exitCode = run();
      await answerName('hi');
      await keepEverything();
      await expect(client.stderr).toOutput(
        'router/hi is already taken in acme by a router or virtual model.'
      );
      await expect(client.stderr).toOutput('Name?');
      client.stdin.write('support\n');
      await expect(client.stderr).toOutput('Create router/support?');
      client.events.keypress('enter');

      expect(await exitCode).toBe(0);
      expect(requests.map(request => request.slug)).toEqual(['hi', 'support']);
      expect(stderr()).toContain('Created         router/support');
      expect(stderr()).not.toContain("Can't create router/hi");
    });

    it('continues when the name lookup fails', async () => {
      lookupStatus = 403;
      const exitCode = run();
      await answerName('support');
      await keepEverything();

      expect(await exitCode).toBe(0);
      expect(requests[0].slug).toBe('support');
    });
  });
});

async function answerName(name: string) {
  await expect(client.stderr).toOutput('Name?');
  client.stdin.write(`${name}\n`);
}

async function keepUntilTiers() {
  for (const prompt of [
    'How do you want to start?',
    'Change the target models?',
    'Decision model?',
    'Preference?',
  ]) {
    await expect(client.stderr).toOutput(prompt);
    client.events.keypress('enter');
  }
  await expect(client.stderr).toOutput('Tier descriptions?');
}

async function keepEverything() {
  await keepUntilTiers();
  client.events.keypress('enter');
  await expect(client.stderr).toOutput('Create router/');
  client.events.keypress('enter');
}

async function writeTiers(texts: readonly string[]) {
  for (const [index, label] of [
    'Light (0–30)?',
    'Standard (30–60)?',
    'Advanced (60–85)?',
    'Frontier (85–100)?',
  ].entries()) {
    await expect(client.stderr).toOutput(label);
    client.stdin.write(`${texts[index]}\n`);
  }
}

function replayArgs(): string[] {
  const prefix = 'vercel ai-gateway routers auto create <NAME>';
  const line = stderr()
    .split('\n')
    .map(text => text.trim())
    .findLast(text => text.startsWith(prefix));
  return (line?.slice(prefix.length).match(/'[^']*'|\S+/g) ?? []).map(arg =>
    arg.replace(/^'|'$/g, '')
  );
}

const CATALOG = [
  {
    id: 'anthropic/claude-fable-5.2',
    type: 'language',
    owned_by: 'anthropic',
    reasoning_options: [
      { type: 'effort', values: ['low', 'medium', 'high', 'max'] },
    ],
  },
  {
    id: 'deepseek/deepseek-v4.1-flash',
    type: 'language',
    owned_by: 'deepseek',
  },
  {
    id: 'openai/gpt-6.1-sol',
    type: 'language',
    owned_by: 'openai',
    reasoning_options: [
      { type: 'toggle' },
      { type: 'effort', values: ['none', 'low', 'medium', 'high', 'xhigh'] },
    ],
  },
  { id: 'openai/gpt-image-3', type: 'image', owned_by: 'openai' },
  {
    id: 'openai/gpt-6-luna-decisions',
    type: 'evaluation',
    owned_by: 'openai',
  },
  { id: 'acme/judge-1', type: 'decision', owned_by: 'acme' },
];

const BUILT_IN = [
  'Mechanical, single-step, fully specified.',
  'Routine engineering or writing.',
  'Non-trivial reasoning with some ambiguity.',
  'Hard, open-ended, or high-stakes.',
];

const CONFLICT = {
  code: 'virtual_model_config_exists',
  message: 'A router or virtual model with this slug already exists.',
};
