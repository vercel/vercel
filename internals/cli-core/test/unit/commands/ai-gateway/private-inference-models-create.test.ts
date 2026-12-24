import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import aiGateway from '../../../../src/commands/ai-gateway';
import { privateInferenceModelsCreateSubcommand } from '../../../../src/commands/ai-gateway/command';
import { getFalseValueWarnings } from '../../../../src/util/on-off-option';

const provider = (slug: string, status = 'active') => ({
  providerSlug: slug,
  displayName: slug.toUpperCase(),
  status,
  deleted: false,
});

type Reply = number | string;
let lookups: unknown[];

/** Mocks the API. Each reply answers a create: a status, or an error code. */
function useApi(
  replies: Reply | Reply[] = 201,
  providers = [provider('acme')]
) {
  const bodies: Record<string, unknown>[] = [];
  lookups = [];
  client.scenario.get('/ai-gateway/private-providers', (_req, res) => {
    res.json({ privateProviders: providers });
  });
  client.scenario.get('/ai-gateway/private-providers/get', (req, res) => {
    const slug = req.query.providerSlug;
    lookups.push(slug);
    const found = providers.find(p => p.providerSlug === slug);
    res.status(found ? 200 : 404).json(found ?? {});
  });
  client.scenario.post('/ai-gateway/private-models', (req, res) => {
    bodies.push(req.body);
    const reply = [replies].flat()[bodies.length - 1] ?? 201;
    if (reply === 201) res.status(201).json({ status: 'active', ...req.body });
    else if (typeof reply === 'number') res.status(reply).end();
    else {
      const [status, code] = reply.split(' ');
      res.status(Number(status)).json({ error: { code, message: 'R<b>' } });
    }
  });
  return bodies;
}

/** Mocks the team's models and what the provider lists, or its error. */
function useDiscovery(
  upstream: unknown[] | string = [],
  models: unknown[] = [],
  truncated = false
) {
  client.scenario.get('/ai-gateway/private-models', (_req, res) => {
    res.json({ privateModels: models });
  });
  client.scenario.post(
    '/ai-gateway/private-providers/upstream-models',
    (_req, res) => {
      if (Array.isArray(upstream)) res.json({ models: upstream, truncated });
      else {
        const [status, code] = upstream.split(' ');
        res.status(Number(status)).json({ error: { code } });
      }
    }
  );
}

const existing = (slug: string, apiModelId: string) => ({
  privateModelSlug: slug,
  privateProviderSlug: 'acme',
  apiModelId,
});

/** Runs the command with `line` split on spaces, then `extra` as is. */
function run(line = '', ...extra: string[]) {
  const argv = [...line.split(' ').filter(Boolean), ...extra];
  client.setArgv(
    'ai-gateway',
    'private-inference',
    'models',
    'create',
    ...argv
  );
  return aiGateway(client);
}

const stderr = () => client.stderr.getFullOutput();
const stdoutJson = () => JSON.parse(client.stdout.getFullOutput());
const stderrJson = () => JSON.parse(stderr());

describe('ai-gateway private-inference models create', () => {
  beforeEach(() => {
    useUser();
    useTeam('team_acme').slug = 'acme-team';
    client.config.currentTeam = 'team_acme';
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('creates a model with every option and prints its gateway model ID', async () => {
    const bodies = useApi();
    client.stdout.isTTY = false;
    const exitCode = await run(
      '--provider acme --type embedding --description Big --context-window 128000 --max-tokens 4096 --label fast --label cheap --no-enable --api-model',
      'meta/Llama 3.1:70b'
    );

    expect(exitCode).toBe(0);
    expect(bodies).toEqual([
      {
        privateModelSlug: 'meta-Llama-3.1-70b',
        privateProviderSlug: 'acme',
        apiModelId: 'meta/Llama 3.1:70b',
        displayName: 'meta/Llama 3.1:70b',
        type: 'embedding',
        description: 'Big',
        contextWindow: 128000,
        maxTokens: 4096,
        tags: ['fast', 'cheap'],
        status: 'inactive',
      },
    ]);
    expect(stderr()).toContain('Created         private/meta-Llama-3.1-70b');
    expect(stderr()).toContain('Status          Inactive');
    expect(stderr()).toContain(
      'vercel ai-gateway private-inference models inspect meta-Llama-3.1-70b'
    );
    expect(client.stdout.getFullOutput()).toBe('meta-Llama-3.1-70b\n');
    const redacted = (option: string) => ({
      key: `option:${option}`,
      value: '[REDACTED]',
    });
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:private-inference', value: 'private-inference' },
      { key: 'subcommand:models', value: 'models' },
      { key: 'subcommand:create', value: 'create' },
      redacted('provider'),
      { key: 'option:type', value: 'embedding' },
      ...['description', 'context-window', 'max-tokens'].map(redacted),
      redacted('label'),
      { key: 'flag:no-enable', value: 'TRUE' },
      { key: 'option:api-model', value: 'ONE' },
    ]);
  });

  it('takes a private/<slug> argument and a name, and returns JSON', async () => {
    const bodies = useApi();
    const exitCode = await run(
      'private/llama --provider acme --api-model meta/llama --name Llama --json'
    );

    expect(exitCode).toBe(0);
    expect(bodies[0]).toMatchObject({
      privateModelSlug: 'llama',
      displayName: 'Llama',
    });
    expect(bodies[0]).not.toHaveProperty('ownerId');
    expect(bodies[0]).not.toHaveProperty('status');
    expect(stderr()).toBe('');
    expect(stdoutJson()).toMatchObject({
      outcome: 'created',
      privateModel: { gatewayModelId: 'private/llama' },
      next: [
        { command: 'vercel ai-gateway private-inference models inspect llama' },
      ],
    });
  });

  it.each([
    ['409 private_model_exists', 'already uses that slug', 'create <SLUG> '],
    [
      '429 private_model_limit_reached',
      'acme-team has reached its limit of private models.',
      'models list',
    ],
    ['400 invalid_private_model_type', 'language models only', 'language'],
    ['403 forbidden', "acme-team can't create", 'Member or Owner role'],
    ['400 invalid_request', 'Failed to create', 'Vercel API      R<b> (400)'],
    [500, "Can't confirm whether", 'models inspect llama'],
  ])('maps %s to its own error', async (reply, message, recovery) => {
    const bodies = useApi(reply);
    const exitCode = await run(
      'llama --provider acme --api-model m --type embedding --label x'
    );

    expect(exitCode).toBe(1);
    expect(bodies).toHaveLength(1);
    expect(stderr()).toContain(message);
    expect(stderr()).toContain(recovery);
  });

  it.each([
    [
      'missing',
      [],
      201,
      'not_found',
      "Couldn't find private provider acme in acme-team.",
      ['list', 'create acme --base-url <URL>'],
    ],
    [
      'turned off',
      [provider('acme', 'inactive')],
      201,
      'conflict',
      "Can't create a private model. Private provider acme is turned off.",
      ['update acme --enable'],
    ],
    [
      'refused',
      [provider('acme')],
      '400 invalid_private_provider',
      'conflict',
      "Can't create private model llama. Private provider acme doesn't exist or is turned off.",
      ['list', 'update acme --enable'],
    ],
  ])('fails on a %s provider', async (_, providers, reply, reason, message, steps) => {
    const bodies = useApi(reply, providers);

    expect(await run('llama --provider acme --api-model m --json')).toBe(1);
    expect(lookups).toEqual(['acme']);
    expect(bodies).toHaveLength(reply === 201 ? 0 : 1);
    expect(stderrJson()).toMatchObject({
      reason,
      message,
      next: steps.map(s => ({
        command: `vercel ai-gateway private-inference providers ${s}`,
      })),
    });
  });

  it('keeps every option in recovery commands', async () => {
    useApi('400 invalid_private_model_type');
    await run(
      'llama --provider acme --api-model m --type image --context-window 8 --max-tokens 4 --label x --no-enable --json',
      ...['--name', 'Big one', '--description', 'A\nB', '--label', '\u001b[31m']
    );

    const [next] = stderrJson().next;
    expect(next.command).toBe(
      "vercel ai-gateway private-inference models create llama --provider acme --api-model m --name 'Big one' --description <TEXT> --context-window 8 --max-tokens 4 --type language --label x --label <LABEL> --no-enable"
    );
    expect(next.argv.slice(10, 14)).toEqual([
      '--name',
      'Big one',
      '--description',
      '<TEXT>',
    ]);
  });

  it('sends any --type of the right shape and names it when the API refuses it', async () => {
    const bodies = useApi('400 invalid_request');

    expect(
      await run('llama --provider acme --api-model m --type extraction --json')
    ).toBe(2);
    expect(bodies[0]).toMatchObject({ type: 'extraction' });
    expect(stderrJson()).toMatchObject({
      status: 'error',
      reason: 'invalid_arguments',
      message: "Can't create private model llama. 1 input is invalid.",
      next: [
        {
          command:
            'vercel ai-gateway private-inference models create llama --provider acme --api-model m --type <TYPE>',
        },
      ],
      data: {
        httpStatus: 400,
        remoteMessage: 'R<b>',
        issues: [
          {
            field: 'type',
            reason: 'invalid_arguments',
            message:
              'Use a model type the API accepts, such as language, embedding, image, reranking, video, speech, transcription, realtime, evaluation, decision.',
          },
        ],
      },
    });
  });

  it('reports every invalid input before any request', async () => {
    const bodies = useApi();
    const exitCode = await run(
      '--provider acme --api-model a --type Chat --context-window 0 --no-enable=false --json',
      'bad slug'
    );

    expect(exitCode).toBe(2);
    expect(bodies).toEqual([]);
    expect(client.stdout.getFullOutput()).toBe('');
    const error = stderrJson();
    expect(error).toMatchObject({
      status: 'error',
      reason: 'invalid_arguments',
      message: "Can't create private models. 4 inputs are invalid.",
    });
    expect(error.data.issues.map((i: { field: string }) => i.field)).toEqual([
      'slug',
      'type',
      'context-window',
      'no-enable',
    ]);
    const { options } = privateInferenceModelsCreateSubcommand;
    expect(getFalseValueWarnings(['--no-enable=false'], options)).toEqual([]);
  });

  it('names --api-model and the discovery command without a terminal', async () => {
    const bodies = useApi();
    client.nonInteractive = true;

    expect(await run('--provider acme --json')).toBe(2);
    expect(bodies).toEqual([]);
    expect(stderrJson()).toMatchObject({
      status: 'action_required',
      reason: 'missing_arguments',
      message:
        "Can't create a private model without --api-model in non-interactive mode.",
      next: [
        {
          command:
            'vercel ai-gateway private-inference providers discover acme',
        },
        {
          command:
            'vercel ai-gateway private-inference models create --provider acme --api-model <MODEL>',
        },
      ],
    });
  });

  describe('in a terminal', () => {
    beforeEach(() => {
      vi.stubEnv('CI', '');
    });

    it('picks the provider from the active ones', async () => {
      const bodies = useApi(201, [
        provider('acme'),
        provider('beta'),
        provider('x', 'inactive'),
      ]);
      const select = vi
        .spyOn(client.input, 'select')
        .mockResolvedValue('beta' as never);

      expect(await run('--api-model meta/llama')).toBe(0);
      expect(select.mock.calls[0][0].choices).toEqual([
        { name: 'acme (ACME)', value: 'acme' },
        { name: 'beta (BETA)', value: 'beta' },
      ]);
      expect(bodies).toMatchObject([{ privateProviderSlug: 'beta' }]);
      expect(lookups).toEqual([]);
    });

    it('uses the only active provider, or fails when there is none', async () => {
      const providers = [provider('acme'), provider('x', 'inactive')];
      const bodies = useApi(201, providers);

      expect(await run('--api-model meta/llama')).toBe(0);
      expect(stderr()).toContain('Provider        acme');
      expect(bodies).toHaveLength(1);

      providers.shift();
      expect(await run('--api-model meta/llama')).toBe(1);
      expect(stderr()).toContain('acme-team has no active private providers.');
      expect(stderr()).toContain('private-inference providers list');
    });

    it('picks models, excluding ones already added', async () => {
      const bodies = useApi();
      useDiscovery(
        [{ id: 'meta/llama' }, { id: 'qwen', displayName: 'Qwen' }],
        [existing('llama', 'meta/llama')],
        true
      );
      const checkbox = vi
        .spyOn(client.input, 'checkbox')
        .mockResolvedValue(['qwen'] as never);

      expect(await run('--provider acme')).toBe(0);
      expect(checkbox.mock.calls[0][0].choices).toEqual([
        {
          name: 'meta/llama',
          value: 'meta/llama',
          disabled: 'already added as private/llama',
        },
        { name: 'qwen (Qwen)', value: 'qwen', disabled: false },
      ]);
      expect(bodies).toMatchObject([
        { privateModelSlug: 'qwen', displayName: 'Qwen' },
      ]);
      expect(stderr()).toContain(
        "acme lists more than 2 models, so some aren't shown."
      );
      expect(stderr()).toContain('Created         1 private model');
    });

    it('says when every listed model is already added', async () => {
      const bodies = useApi();
      useDiscovery([{ id: 'meta/llama' }], [existing('llama', 'meta/llama')]);

      expect(await run('--provider acme')).toBe(0);
      expect(bodies).toEqual([]);
      expect(stderr()).toContain(
        'Every model acme lists is already a private model.'
      );
    });

    it("explains why it can't list a provider's models", async () => {
      const bodies = useApi();
      useDiscovery('502 upstream_unauthorized');

      expect(await run('--provider acme')).toBe(1);
      expect(bodies).toEqual([]);
      expect(stderr()).toContain("Couldn't list the models acme serves.");
      expect(stderr()).toContain('Provider Error  upstream_unauthorized');
      expect(stderr()).toContain(
        'models create --provider acme --api-model <MODEL>'
      );
    });
  });

  describe('several models', () => {
    it('plans slugs and uses discovered details, one create at a time', async () => {
      const bodies = useApi();
      useDiscovery(
        [
          {
            id: 'meta/llama',
            displayName: 'Llama',
            contextWindow: 8192,
            maxTokens: 1024,
          },
          { id: 'qwen', displayName: 'Qwen\u001b[31m', contextWindow: -1 },
        ],
        [existing('llama', 'old/llama')]
      );
      const exitCode = await run(
        '--provider acme --api-model meta/llama --api-model qwen --api-model llama --label oss --json'
      );

      expect(exitCode).toBe(0);
      const shared = { privateProviderSlug: 'acme', tags: ['oss'] };
      expect(bodies).toEqual([
        {
          ...shared,
          privateModelSlug: 'meta-llama',
          apiModelId: 'meta/llama',
          displayName: 'Llama',
          contextWindow: 8192,
          maxTokens: 1024,
        },
        {
          ...shared,
          privateModelSlug: 'qwen',
          apiModelId: 'qwen',
          displayName: 'Qwen',
        },
        {
          ...shared,
          privateModelSlug: 'llama-2',
          apiModelId: 'llama',
          displayName: 'llama',
        },
      ]);
      expect(stdoutJson()).toMatchObject({
        outcome: 'created',
        privateModels: [
          { gatewayModelId: 'private/meta-llama' },
          { gatewayModelId: 'private/qwen' },
          { gatewayModelId: 'private/llama-2' },
        ],
        failed: [],
      });
      expect(client.telemetryEventStore.readonlyEvents).toContainEqual(
        expect.objectContaining({ key: 'option:api-model', value: 'MANY' })
      );
    });

    it('creates with IDs only when discovery fails, and says so', async () => {
      const bodies = useApi();
      useDiscovery('502 upstream_not_supported');
      client.stdout.isTTY = false;

      expect(await run('--provider acme --api-model a --api-model b')).toBe(0);
      expect(bodies).toMatchObject([
        { privateModelSlug: 'a', displayName: 'a' },
        { privateModelSlug: 'b', displayName: 'b' },
      ]);
      expect(stderr()).toContain(
        "! Couldn't read model details from acme. Creating the models with their IDs only."
      );
      expect(stderr()).toContain('Creating 2 private models:');
      expect(stderr()).toContain('Created         2 private models');
      expect(stderr()).toContain('models list --provider acme');
      expect(client.stdout.getFullOutput()).toBe('a\nb\n');
    });

    it('rejects options for one model', async () => {
      const bodies = useApi();
      const exitCode = await run(
        'llama --provider acme --api-model a --api-model b --name A --max-tokens 10'
      );

      expect(exitCode).toBe(2);
      expect(bodies).toEqual([]);
      expect(stderr()).toContain('3 inputs are invalid');
      expect(stderr()).toContain(
        '--max-tokens    It sets up one model. Pass a single --api-model.'
      );
    });

    it('reports a partial failure with what was created', async () => {
      const bodies = useApi([201, '409 private_model_exists', 503, 201]);
      useDiscovery();
      const exitCode = await run(
        '--provider acme --api-model a --api-model b --api-model c --api-model d --label beta'
      );

      expect(exitCode).toBe(1);
      expect(bodies).toHaveLength(4);
      expect(stderr()).toContain(
        'Created 2 of 4 private models. 1 failed. 1 unknown.'
      );
      expect(stderr()).toContain(
        'b               A private model already uses this slug.'
      );
      expect(stderr()).toContain(
        "c               The API didn't respond, so it may have been created."
      );
      expect(stderr()).toContain('private/d       Created');
      expect(stderr()).toContain(
        'vercel ai-gateway private-inference models inspect c'
      );
      expect(stderr()).toContain(
        'Or create the failed model with another slug:'
      );
      expect(stderr()).toContain(
        'vercel ai-gateway private-inference models create <SLUG> --provider acme --api-model b --label beta'
      );
      expect(client.stdout.getFullOutput()).toBe('');
    });

    it('retries one failed model with the slug the batch planned', async () => {
      useApi([201, '400 invalid_request']);
      useDiscovery([], [existing('b', 'old/b')]);

      expect(await run('--provider acme --api-model a --api-model b')).toBe(1);
      expect(stderr()).toContain('Create the failed model again:');
      expect(stderr()).toContain(
        'vercel ai-gateway private-inference models create b-2 --provider acme --api-model b'
      );
    });

    it('shows every failed model, and at most 5 created ones', async () => {
      const failures = Array(6).fill('400 invalid_request');
      useApi([201, ...failures, ...Array(6).fill(201)]);
      useDiscovery();
      const ids = 'abcdefghijklm'.split('');
      const argv = ids.map(id => `--api-model ${id}`).join(' ');

      expect(await run(`--provider acme ${argv}`)).toBe(1);
      expect(stderr()).toContain('Created 7 of 13 private models. 6 failed.');
      for (const id of ids.slice(1, 7)) {
        expect(stderr()).toContain(
          `\n  ${id.padEnd(16)}The API rejected the request.`
        );
      }
      expect(stderr()).toContain('private/a       Created');
      expect(stderr()).toContain('private/k       Created');
      expect(stderr()).not.toContain('private/l       Created');
      expect(stderr()).toContain('  and 2 more\n');
    });

    it('stops at a limit hit mid-batch and returns a partial JSON result', async () => {
      const bodies = useApi([201, '429 private_model_limit_reached']);
      useDiscovery();
      const exitCode = await run(
        '--provider acme --api-model a --api-model b --api-model c --api-model d --json'
      );

      expect(exitCode).toBe(1);
      expect(bodies).toHaveLength(2);
      expect(stderr()).toBe('');
      expect(stdoutJson()).toMatchObject({
        outcome: 'partial',
        privateModels: [{ privateModelSlug: 'a', gatewayModelId: 'private/a' }],
        failed: [
          {
            apiModelId: 'b',
            privateModelSlug: 'b',
            code: 'private_model_limit_reached',
          },
        ],
        notAttempted: [
          { apiModelId: 'c', privateModelSlug: 'c' },
          { apiModelId: 'd', privateModelSlug: 'd' },
        ],
        skipped: [],
        next: [
          { command: 'vercel ai-gateway private-inference models list' },
          {
            command:
              'vercel ai-gateway private-inference models create --provider acme --api-model b --api-model c --api-model d',
            when: 'Then create the remaining models',
          },
        ],
      });
    });

    it('reports a limit hit mid-batch without a number', async () => {
      const bodies = useApi([201, 201, '429 private_model_limit_reached']);
      useDiscovery();
      const exitCode = await run(
        '--provider acme --api-model a --api-model b --api-model c --api-model d'
      );

      expect(exitCode).toBe(1);
      expect(bodies).toHaveLength(3);
      expect(stderr()).toContain(
        'Created 2 of 4 private models. 1 failed. 1 not attempted.'
      );
      expect(stderr()).toContain(
        'c               acme-team has reached its limit of private models.'
      );
      expect(stderr()).toContain('d               Not attempted.');
      expect(stderr()).not.toContain('100');
    });

    it('skips models already added on the provider', async () => {
      const bodies = useApi();
      useDiscovery(
        [],
        [
          { ...existing('llama', 'meta/llama'), privateProviderSlug: 'ACME' },
          { ...existing('qwen', 'qwen'), privateProviderSlug: 'other' },
        ]
      );
      const exitCode = await run(
        '--provider acme --api-model meta/llama --api-model qwen --json'
      );

      expect(exitCode).toBe(0);
      expect(bodies).toMatchObject([
        { privateModelSlug: 'qwen-2', apiModelId: 'qwen' },
      ]);
      expect(stdoutJson()).toMatchObject({
        outcome: 'created',
        privateModels: [{ privateModelSlug: 'qwen-2' }],
        skipped: [{ apiModelId: 'meta/llama', privateModelSlug: 'llama' }],
      });
    });

    it('creates nothing when every model is already added', async () => {
      const bodies = useApi();
      useDiscovery([], [existing('llama', 'meta/llama'), existing('a', 'a')]);

      expect(
        await run('--provider acme --api-model meta/llama --api-model a')
      ).toBe(0);
      expect(bodies).toEqual([]);
      expect(stderr()).toContain(
        '! meta/llama is already added as private/llama. Skipping it.\n! a is already added as private/a. Skipping it.'
      );
      expect(stderr()).toContain(
        'Every model you passed is already a private model.'
      );
      expect(stderr()).toContain('models list --provider acme');
      expect(client.stdout.getFullOutput()).toBe('');
    });

    it('returns unchanged in JSON when every model is already added', async () => {
      const bodies = useApi();
      useDiscovery([], [existing('llama', 'meta/llama'), existing('a', 'a')]);
      const exitCode = await run(
        '--provider acme --api-model meta/llama --api-model a --json'
      );

      expect(exitCode).toBe(0);
      expect(bodies).toEqual([]);
      expect(stderr()).toBe('');
      expect(stdoutJson()).toMatchObject({
        outcome: 'unchanged',
        privateModels: [],
        skipped: [
          { apiModelId: 'meta/llama', privateModelSlug: 'llama' },
          { apiModelId: 'a', privateModelSlug: 'a' },
        ],
        next: [
          {
            command:
              'vercel ai-gateway private-inference models list --provider acme',
          },
        ],
      });
    });

    it.each([
      ['missing', [], 201, "Couldn't find private provider acme in acme-team."],
      [
        'turned off',
        [provider('acme', 'inactive')],
        201,
        "Can't create private models. Private provider acme is turned off.",
      ],
      [
        'refused',
        [provider('acme')],
        '400 invalid_private_provider',
        "Can't create 2 private models. Private provider acme doesn't exist or is turned off.",
      ],
    ])('fails on a %s provider', async (_, providers, reply, message) => {
      const bodies = useApi(reply, providers);
      useDiscovery();

      const argv = '--provider acme --api-model a --api-model b --json';
      expect(await run(argv)).toBe(1);
      expect(bodies).toHaveLength(reply === 201 ? 0 : 1);
      expect(stderrJson().message).toBe(message);
    });

    it('says a provider refused mid-batch may be missing or off', async () => {
      useApi([201, '400 invalid_private_provider']);
      useDiscovery();

      expect(await run('--provider acme --api-model a --api-model b')).toBe(1);
      expect(stderr()).toContain(
        "b               The provider doesn't exist or is turned off."
      );
    });

    it('stops at the first create when it fails for the whole batch', async () => {
      const bodies = useApi('403 forbidden');
      useDiscovery();
      const exitCode = await run(
        '--provider acme --api-model a --api-model b --json'
      );

      expect(exitCode).toBe(1);
      expect(bodies).toHaveLength(1);
      expect(stderrJson()).toMatchObject({
        reason: 'permission_denied',
        message: "Your role on acme-team can't create private models.",
      });
    });

    it('stops at the first create when the API refuses --type', async () => {
      const bodies = useApi('400 invalid_request');
      useDiscovery();
      const exitCode = await run(
        '--provider acme --api-model a --api-model b --type extraction --json'
      );

      expect(exitCode).toBe(2);
      expect(bodies).toHaveLength(1);
      expect(stderrJson()).toMatchObject({
        reason: 'invalid_arguments',
        message: "Can't create 2 private models. 1 input is invalid.",
        next: [
          {
            command:
              'vercel ai-gateway private-inference models create --provider acme --api-model a --api-model b --type <TYPE>',
          },
        ],
        data: { issues: [{ field: 'type' }] },
      });
    });

    it('sends deduplicated --capability values including future API capabilities', async () => {
      const bodies = useApi();
      const ok = await run(
        '--provider acme --api-model acme/llama --capability tool-use --capability future-capability --capability tool-use'
      );

      expect(ok).toBe(0);
      expect(bodies).toHaveLength(1);
      expect(bodies[0]).toMatchObject({
        capabilities: ['tool-use', 'future-capability'],
      });
    });

    it('rejects malformed --capability values before calling the API', async () => {
      const bodies = useApi();
      const bad = await run(
        '--provider acme --api-model acme/llama --capability Tool_Use --json'
      );

      expect(bad).toBe(2);
      expect(bodies).toHaveLength(0);
      expect(stderrJson()).toMatchObject({
        reason: 'invalid_arguments',
        data: { issues: [{ field: 'capability' }] },
      });
    });

    it('stops at the first create when the API refuses an unknown --capability', async () => {
      const bodies = useApi('400 invalid_request');
      useDiscovery();
      const exitCode = await run(
        '--provider acme --api-model a --api-model b --capability tool-calling --json'
      );

      expect(exitCode).toBe(2);
      expect(bodies).toHaveLength(1);
      expect(stderrJson()).toMatchObject({
        reason: 'invalid_arguments',
        message: "Can't create 2 private models. 1 input is invalid.",
        next: [
          {
            command:
              'vercel ai-gateway private-inference models create --provider acme --api-model a --api-model b --capability <CAPABILITY>',
          },
        ],
        data: { issues: [{ field: 'capability' }] },
      });
    });
  });
});
