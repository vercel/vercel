import { beforeEach, describe, expect, it, vi } from 'vitest';
import stripAnsi from 'strip-ansi';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import aiGateway from '../../../../src/commands/ai-gateway';
import { autoRouter } from './routers-auto-fixtures';

vi.hoisted(() => {
  process.env.__VERCEL_FF_AI_GATEWAY_ROUTERS = '1';
  process.env.__VERCEL_FF_AI_GATEWAY_NAMED_AUTO_ROUTERS = '1';
});

let patches: Array<Record<string, unknown>>;
let error: { status: number; code: string; message: string } | undefined;
let readError: { status: number; code: string; message: string } | undefined;

function useApi() {
  patches = [];
  error = undefined;
  readError = undefined;
  client.scenario.get('/ai-gateway/auto-router/routers/:slug', (req, res) => {
    if (readError) {
      res.status(readError.status).json({ error: readError });
    } else if (req.params.slug === 'support') {
      res.json(autoRouter('support'));
    } else {
      res.status(404).json({ error: { code: 'vmc_not_found' } });
    }
  });
  client.scenario.patch('/ai-gateway/auto-router/routers/:slug', (req, res) => {
    patches.push(req.body);
    if (error) {
      res.status(error.status).json({ error });
      return;
    }
    res.json(autoRouter(req.params.slug, req.body));
  });
}

function run(...args: string[]) {
  client.setArgv('ai-gateway', 'routers', 'auto', 'update', ...args);
  return aiGateway(client);
}

const stderr = () => stripAnsi(client.stderr.getFullOutput());

describe('ai-gateway routers auto update', () => {
  beforeEach(() => {
    useUser();
    const team = useTeam('team_acme');
    team.slug = 'acme';
    client.config.currentTeam = team.id;
    client.stdout.isTTY = false;
    useApi();
  });

  it('sends only the settings it is given', async () => {
    expect(
      await run('support', '--preference', 'quality', '--no-tier-descriptions')
    ).toBe(0);

    expect(patches).toEqual([
      { preference: 'quality', tierDescriptions: null },
    ]);
    expect(stderr()).toContain('Updated         router/support');
    expect(stderr()).toContain('Preference      Quality');
    expect(client.stdout.getFullOutput()).toBe('router/support\n');
  });

  it('adds and removes target models from the current ones', async () => {
    expect(
      await run(
        'router/support',
        '--remove-model',
        'deepseek/deepseek-v4.1-flash',
        '--add-model',
        'openai/gpt-6.1-sol=90:high',
        '--add-model',
        'zai/glm-5=55',
        '--json'
      )
    ).toBe(0);

    expect(patches).toEqual([
      {
        models: [
          { slug: 'openai/gpt-6.1-sol', intelligence: 0.9, effort: 'high' },
          { slug: 'zai/glm-5', intelligence: 0.55 },
        ],
      },
    ]);
    const result = JSON.parse(client.stdout.getFullOutput());
    expect(result.outcome).toBe('updated');
    expect(result.autoRouter.modelId).toBe('router/support');
  });

  it('refuses to remove a target model the auto router does not have', async () => {
    expect(await run('support', '--remove-model', 'xai/grok-5')).toBe(2);

    expect(patches).toEqual([]);
    expect(stderr()).toContain(
      "Can't update router/support. It has no target model xai/grok-5."
    );
  });

  it.each([
    [['vercel/auto', '--preference', 'cost'], 'Vercel manages it'],
    [['support'], 'Pass a setting to change'],
    [
      ['support', '--model', 'a/b=10', '--add-model', 'c/d=20'],
      "can't be combined with --add-model",
    ],
    [
      ['support', '--tier-descriptions', '-', '--no-tier-descriptions'],
      "can't be combined",
    ],
  ])('refuses %j before any request', async (args, message) => {
    expect(await run(...args)).toBe(2);

    expect(patches).toEqual([]);
    expect(stderr()).toContain(message);
  });

  it('reports a missing auto router', async () => {
    expect(await run('nope', '--add-model', 'zai/glm-5=55')).toBe(1);

    expect(stderr()).toContain(
      "Couldn't find auto router router/nope in acme."
    );
  });

  it('names who can change it when the API refuses', async () => {
    error = { status: 403, code: 'forbidden', message: 'creator or owner' };

    expect(await run('support', '--preference', 'cost')).toBe(1);

    expect(stderr()).toContain(
      'Only the creator of router/support or a team owner can update it.'
    );
  });

  it('reports a failed read as a read, with nothing sent', async () => {
    readError = { status: 500, code: 'internal', message: 'boom' };

    expect(await run('support', '--add-model', 'zai/glm-5=55', '--json')).toBe(
      1
    );

    expect(patches).toEqual([]);
    const failure = JSON.parse(stderr().trim().split('\n').pop()!);
    expect(failure.reason).toBe('api_error');
    expect(failure.message).toBe(
      "Failed to read router/support, so it wasn't updated."
    );
    expect(failure.data.remote).toBeUndefined();
  });

  it('names the read role when the read is refused', async () => {
    readError = { status: 403, code: 'forbidden', message: 'Not authorized' };

    expect(await run('support', '--add-model', 'zai/glm-5=55')).toBe(1);

    expect(patches).toEqual([]);
    expect(stderr()).toContain("Your role on acme can't read auto routers.");
    expect(stderr()).not.toContain('Only the creator');
  });

  it("can't confirm the outcome when the update fails on the server", async () => {
    error = { status: 502, code: 'bad_gateway', message: 'upstream' };

    expect(await run('support', '--preference', 'cost', '--json')).toBe(1);

    const failure = JSON.parse(stderr().trim().split('\n').pop()!);
    expect(failure.reason).toBe('unknown_outcome');
    expect(failure.data.remote).toBe('unknown');
  });

  it.each([
    [['support', '--preference', ''], 'Use balanced, cost or quality.'],
    [
      ['support', '--decision-model', ''],
      'Name a decision model, like openai/gpt-6-luna-decisions.',
    ],
    [['support', '--preference', 'fastest'], 'Use balanced, cost or quality.'],
  ])('refuses %j before any request', async (args, message) => {
    expect(await run(...args)).toBe(2);

    expect(patches).toEqual([]);
    expect(stderr()).toContain(message);
  });

  it('refuses an edit that would leave fewer than 2 target models', async () => {
    expect(
      await run('support', '--remove-model', 'deepseek/deepseek-v4.1-flash')
    ).toBe(2);

    expect(patches).toEqual([]);
    expect(stderr()).toContain(
      'An auto router needs 2 to 4 target models, got 1.'
    );
  });
});
