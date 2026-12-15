import stripAnsi from 'strip-ansi';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import aiGateway from '../../../../src/commands/ai-gateway';
import chars from '../../../../src/util/output/chars';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';

const model = (privateModelSlug: string, privateProviderSlug = 'vllm') => ({
  privateModelSlug,
  privateProviderSlug,
});
const inUse = [model('llama'), model('other', 'ollama'), model('qwen')];

/** Serves `vllm`, one model list per read, and records deletes in order. */
function useProvider(
  lists: Array<ReturnType<typeof model>[] | null>,
  fail: Record<string, [number, string]> = {}
) {
  const deleted: string[] = [];
  client.scenario.get('/ai-gateway/private-providers/get', (req, res) => {
    if (req.query.providerSlug === 'vllm') {
      res.json({ providerSlug: 'vllm' });
    } else {
      res.status(404).json({
        error: { code: 'private_provider_not_found', message: 'Not found' },
      });
    }
  });
  client.scenario.get('/ai-gateway/private-models', (_req, res) => {
    const privateModels = lists.length > 1 ? lists.shift() : lists[0];
    if (privateModels) {
      res.json({ privateModels });
    } else {
      res.status(403).json({ error: { code: 'forbidden', message: 'No' } });
    }
  });
  const remove = (slug: string, res: any) => {
    deleted.push(slug);
    const [status, code] = fail[slug] ?? [204];
    if (status === 204) {
      res.status(204).end();
    } else {
      res.status(status).json({ error: { code, message: 'Remote text' } });
    }
  };
  client.scenario.delete('/ai-gateway/private-models', (req, res) =>
    remove(`model:${req.query.privateModelSlug}`, res)
  );
  client.scenario.delete('/ai-gateway/private-providers', (req, res) =>
    remove(`provider:${req.query.providerSlug}`, res)
  );
  return deleted;
}

const stderr = () => stripAnsi(client.stderr.getFullOutput());

function run(...args: string[]) {
  client.setArgv('ai-gateway', 'private-inference', 'providers', ...args);
  return aiGateway(client);
}

const stderrJson = () => JSON.parse(stderr());
const approved = ['vllm', '--with-models', '--confirm-name', 'vllm'];

describe('ai-gateway private-inference providers delete', () => {
  beforeEach(() => {
    useUser();
    const team = useTeam('team_acme');
    team.slug = 'acme';
    client.config.currentTeam = team.id;
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('previews an unused provider and deletes it once a person confirms', async () => {
    const deleted = useProvider([[model('other', 'ollama')]]);
    const confirm = vi.spyOn(client.input, 'confirm').mockResolvedValue(true);

    expect(await run('delete', 'vllm')).toBe(0);
    expect(confirm).toHaveBeenCalledWith(
      'Delete private provider vllm?',
      false
    );
    expect(deleted).toEqual(['provider:vllm']);
    expect(stderr()).toContain(
      '  Private Provider acme/vllm\n\n' +
        '  Deletes the private provider vllm.\n' +
        '  This cannot be undone.\n'
    );
    expect(stderr()).toContain('✓ Deleted         vllm\n\n');
  });

  describe('a provider that models use', () => {
    it('fails before any delete, naming the models and the next commands', async () => {
      const deleted = useProvider([inUse]);

      expect(await run('delete', 'vllm', '--confirm-name', 'vllm')).toBe(1);
      expect(deleted).toEqual([]);
      expect(stderr()).toContain(
        `${chars.fatal} Can't delete private provider vllm. 2 private models use it.\n` +
          '  Models          llama, qwen\n\n' +
          '  Delete the provider and its 2 private models, once a person approves:\n' +
          '    vercel ai-gateway private-inference providers delete vllm --with-models\n\n' +
          '  Or list the models, to delete or move each one first:\n' +
          '    vercel ai-gateway private-inference models list --provider vllm\n'
      );
      expect(stderr()).not.toContain('--with-models --confirm-name');
    });

    it('tells an agent with --json that a person must approve it', async () => {
      useProvider([inUse]);
      client.isAgent = true;

      expect(await run('delete', 'vllm', '--json')).toBe(1);
      expect(stderrJson()).toMatchObject({
        status: 'action_required',
        reason: 'conflict',
        userActionRequired: true,
        data: {
          providerSlug: 'vllm',
          privateModels: [
            { privateModelSlug: 'llama' },
            { privateModelSlug: 'qwen' },
          ],
        },
        next: [
          {
            command:
              'vercel ai-gateway private-inference providers delete vllm --with-models --json',
            when: 'Delete the provider and its 2 private models, once a person approves',
          },
          {
            command:
              'vercel ai-gateway private-inference models list --provider vllm',
          },
        ],
      });
    });

    it('sends the suggested rerun through the approval preview', async () => {
      const deleted = useProvider([inUse]);
      client.isAgent = true;

      expect(await run('delete', 'vllm', '--json')).toBe(1);
      const [{ argv }] = stderrJson().next;

      expect(await run(...argv.slice(4))).toBe(2);
      expect(deleted).toEqual([]);
      const last = stderr().trim().split('\n').pop() ?? '';
      expect(JSON.parse(last)).toMatchObject({
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          effects: expect.arrayContaining([
            'Deletes the private model llama (private/llama).',
            'Requests to those models will fail.',
            'This cannot be undone.',
          ]),
        },
      });
    });

    it('fails the same way when a model is created after the check', async () => {
      const deleted = useProvider([[], [model('late')]], {
        'provider:vllm': [409, 'private_provider_in_use'],
      });

      expect(await run('delete', 'vllm', '--confirm-name', 'vllm')).toBe(1);
      expect(deleted).toEqual(['provider:vllm']);
      expect(stderr()).toContain(
        `${chars.fatal} Can't delete private provider vllm. 1 private model uses it.\n` +
          '  Models          late\n'
      );
    });

    it('still reports the conflict when the models can no longer be listed', async () => {
      const deleted = useProvider([[], null], {
        'provider:vllm': [409, 'private_provider_in_use'],
      });

      expect(await run('delete', 'vllm', '--confirm-name', 'vllm')).toBe(1);
      expect(deleted).toEqual(['provider:vllm']);
      expect(stderr()).toContain(
        `${chars.fatal} Can't delete private provider vllm. Private models use it.\n\n` +
          '  Delete the provider and its private models, once a person approves:\n' +
          '    vercel ai-gateway private-inference providers delete vllm --with-models\n'
      );
    });
  });

  describe('--with-models', () => {
    it('lists every model in the preview an agent gets', async () => {
      useProvider([inUse]);
      client.isAgent = true;
      client.nonInteractive = true;

      expect(await run('delete', 'vllm', '--with-models', '--yes')).toBe(2);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        reason: 'confirmation_required',
        hint: expect.stringContaining("--yes doesn't approve this command."),
        data: {
          target: 'vllm',
          effects: [
            'Deletes the private provider vllm.',
            'Deletes the private model llama (private/llama).',
            'Deletes the private model qwen (private/qwen).',
            'Requests to those models will fail.',
            'This cannot be undone.',
          ],
        },
        next: [
          {
            command:
              'vercel ai-gateway private-inference providers delete vllm --with-models --confirm-name vllm',
          },
        ],
      });
    });

    it('deletes the models in order, then the provider', async () => {
      const deleted = useProvider([inUse]);

      expect(await run('rm', ...approved, '--json')).toBe(0);
      expect(deleted).toEqual(['model:llama', 'model:qwen', 'provider:vllm']);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        outcome: 'deleted',
        privateProvider: { providerSlug: 'vllm' },
        privateModels: [
          { privateModelSlug: 'llama' },
          { privateModelSlug: 'qwen' },
        ],
        next: [
          { command: 'vercel ai-gateway private-inference providers list' },
        ],
      });
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:private-inference', value: 'private-inference' },
        { key: 'subcommand:providers', value: 'providers' },
        { key: 'subcommand:delete', value: 'rm' },
        { key: 'argument:slug', value: '[REDACTED]' },
        { key: 'flag:with-models', value: 'TRUE' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'flag:json', value: 'TRUE' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });

    it('stops at a failed model, keeps the provider, and reports each outcome', async () => {
      const deleted = useProvider([[...inUse, model('mixtral')]], {
        'model:qwen': [403, 'forbidden'],
      });

      expect(await run('delete', ...approved, '--json')).toBe(1);
      expect(deleted).toEqual(['model:llama', 'model:qwen']);
      expect(client.stdout.getFullOutput()).toBe('');
      const error = {
        reason: 'permission_denied',
        message: "Your role on acme can't delete private models.",
      };
      expect(stderrJson()).toMatchObject({
        status: 'error',
        reason: 'partial_failure',
        message:
          "Deleted 1 of 3 private models. 1 failed. Private provider vllm wasn't deleted.",
        data: {
          privateProvider: { providerSlug: 'vllm', outcome: 'skipped' },
          privateModels: [
            { privateModelSlug: 'llama', outcome: 'deleted' },
            { privateModelSlug: 'qwen', outcome: 'failed', error },
            { privateModelSlug: 'mixtral', outcome: 'skipped' },
          ],
        },
        next: [
          {
            command: `vercel ai-gateway private-inference providers delete ${approved.join(' ')} --json`,
          },
        ],
      });
    });

    it('tells a person what was deleted and what is left', async () => {
      useProvider([[...inUse, model('mixtral')]], {
        'model:qwen': [403, 'forbidden'],
      });

      expect(await run('delete', ...approved)).toBe(1);
      expect(stderr()).toContain(
        `${chars.fatal} Deleted 1 of 3 private models. 1 failed. Private provider vllm wasn't deleted.\n` +
          '  Deleted         llama\n' +
          '  Failed          qwen\n' +
          '  Not Deleted     mixtral\n' +
          "  Cause           Your role on acme can't delete private models.\n"
      );
    });

    it('reports the deleted models when the provider conflicts and the models can no longer be listed', async () => {
      const deleted = useProvider([inUse, null], {
        'provider:vllm': [409, 'private_provider_in_use'],
      });

      expect(await run('delete', ...approved, '--json')).toBe(1);
      expect(deleted).toEqual(['model:llama', 'model:qwen', 'provider:vllm']);
      expect(stderrJson()).toMatchObject({
        reason: 'partial_failure',
        message:
          "Deleted 2 of 2 private models. Private provider vllm wasn't deleted.",
        data: {
          privateProvider: {
            providerSlug: 'vllm',
            outcome: 'failed',
            error: {
              reason: 'conflict',
              message:
                "Can't delete private provider vllm. Private models use it.",
            },
          },
          privateModels: [
            { privateModelSlug: 'llama', outcome: 'deleted' },
            { privateModelSlug: 'qwen', outcome: 'deleted' },
          ],
        },
      });
    });

    it('says when the provider may not have been deleted, without retrying', async () => {
      const deleted = useProvider([inUse], {
        'provider:vllm': [500, 'internal_error'],
      });

      expect(await run('delete', ...approved)).toBe(1);
      expect(deleted).toEqual(['model:llama', 'model:qwen', 'provider:vllm']);
      expect(stderr()).toContain(
        `${chars.fatal} Deleted 2 of 2 private models. Can't confirm whether private provider vllm was deleted.\n` +
          '  Deleted         llama, qwen\n\n' +
          '  Check whether it still exists:\n' +
          '    vercel ai-gateway private-inference providers inspect vllm\n'
      );
    });
  });

  it('reports a missing provider and deletes nothing', async () => {
    const deleted = useProvider([[]]);

    expect(
      await run('delete', 'gone', '--confirm-name', 'gone', '--json')
    ).toBe(1);
    expect(deleted).toEqual([]);
    expect(stderrJson()).toMatchObject({
      reason: 'not_found',
      message: "Couldn't find private provider gone in acme.",
      next: [{ command: 'vercel ai-gateway private-inference providers list' }],
    });
  });
});
