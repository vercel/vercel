import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { fakeConnexClient, useConnexServices } from '../../../mocks/connex';
import connect from '../../../../src/commands/connex';
import { slackServiceInfo } from '../../../mocks/connex';
import { PromptCanceledError } from '../../../../src/util/input/prompt-cancellation';

vi.setConfig({ testTimeout: 15000 });

const emptySchema = {
  type: 'object',
  properties: {},
  additionalProperties: false,
};
const verificationSchema = {
  ...emptySchema,
  required: ['authToken'],
  properties: {
    authToken: {
      type: 'string',
      minLength: 1,
      encrypted: true,
      title: 'Auth Token',
    },
  },
};
const registrationSchema = {
  ...emptySchema,
  required: ['events'],
  properties: {
    events: {
      type: 'array',
      minItems: 1,
      items: { type: 'string' },
      title: 'Events',
      options: [{ value: 'email.received', label: 'Email received' }],
    },
  },
};
const input = {
  verification: { authToken: 'private-token' },
  registration: { events: ['email.received'] },
};

function setup(
  typeOverrides: Record<string, unknown> = {},
  connectorOverrides: Record<string, unknown> = {},
  reply?: { status?: number; body: unknown }
) {
  const type = {
    type: 'oauth',
    supportsTriggers: true,
    triggerVerificationInputSchema: verificationSchema,
    triggerRegistrationSupported: true,
    triggerRegistrationRequired: true,
    triggerRegistrationInputSchema: registrationSchema,
    ...typeOverrides,
  };
  const connector = fakeConnexClient({
    id: 'scl_test',
    service: 'provider',
    type: 'oauth',
    connectionMethod: 'account-oauth',
    triggers: { enabled: false },
    ...connectorOverrides,
  });
  client.scenario.get('/v1/connect/connectors/:id', (_req, res) =>
    res.json(connector)
  );
  useConnexServices(client, {
    [String(connectorOverrides.service ?? 'provider')]: {
      name: 'Provider',
      types: [type],
      connectionMethods: [
        // Same connector type, different method; never use the first method.
        {
          connectionMethod: 'other',
          label: 'Other',
          type: { type: 'oauth', supportsTriggers: false },
          create: { manual: true },
        },
        {
          connectionMethod: 'account-oauth',
          label: 'Account OAuth',
          type,
          create: { manual: true },
        },
      ],
    },
  });
  const mutations: unknown[] = [];
  client.scenario.patch('/v1/connect/connectors/:id', (req, res) => {
    mutations.push(req.body);
    res
      .status(reply?.status ?? 200)
      .json(reply ? reply.body : { client: { ...connector, ...req.body } });
  });
  return mutations;
}

function argv(...args: string[]) {
  client.setArgv('connect', 'update', 'scl_test', '--triggers', ...args);
}

describe('connect update trigger enabling', () => {
  it.each([
    true,
    false,
  ])('requires completed user consent before registration (authorized: %s)', async authorized => {
    const scopes = ['read:events', 'manage:webhooks'];
    const settings = {
      triggerRegistrationAuthorization: { subject: 'user', scopes },
      triggerRegistrationInputSchema: emptySchema,
    };
    const mutations = setup(settings);
    client.stdin.isTTY = false;
    let requested: unknown;
    client.scenario.post('/v1/connect/authorize/scl_test', (req, res) => {
      requested = req.body;
      res.json({
        url: 'https://vercel.com/connect/authorize/request',
        verifier: 'test-verifier',
      });
    });
    client.scenario.get('/v1/connect/result/test-verifier', (_req, res) => {
      res.json(
        authorized
          ? { status: 'success', data: { connectorId: 'scl_test' } }
          : { status: 'canceled' }
      );
    });
    argv(
      '--trigger-input',
      JSON.stringify({ ...input, registration: {} }),
      '--json'
    );
    expect(await connect(client)).toBe(authorized ? 0 : 1);
    expect(requested).toEqual({ scopes });
    expect(mutations).toHaveLength(authorized ? 1 : 0);
    if (authorized)
      expect(mutations[0]).toMatchObject({
        triggers: { enabled: true },
        triggerRegistrationInput: {},
      });
  });
  beforeEach(() => {
    client.reset();
    useUser();
    client.config.currentTeam = useTeam().id;
    vi.stubEnv('CI', '');
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('uses the existing method schemas and patches both input objects with branding', async () => {
    const mutations = setup();
    const prompt = vi.spyOn(client.input, 'text');
    argv(
      '--trigger-input',
      JSON.stringify(input),
      '--background-color',
      '#123456',
      '--json'
    );
    expect(await connect(client)).toBe(0);
    expect(mutations).toEqual([
      {
        triggers: { enabled: true },
        triggerVerificationInput: input.verification,
        triggerRegistrationInput: input.registration,
        backgroundColor: '#123456',
      },
    ]);
    expect(prompt).not.toHaveBeenCalled();
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      id: 'scl_test',
      triggers: { enabled: true },
    });
    expect(client.stdout.getFullOutput()).not.toContain('private-token');
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it.each(['file', 'stdin'])('reads trigger input from %s', async source => {
    const mutations = setup();
    let flag = '@-';
    if (source === 'file') {
      const path = join(setupTmpDir(), 'triggers.json');
      await writeFile(path, JSON.stringify(input), { mode: 0o600 });
      flag = `@${path}`;
    } else {
      client.stdin.isTTY = false;
      client.stdin.end(JSON.stringify(input));
    }
    argv('--trigger-input', flag, '--json');
    expect(await connect(client)).toBe(0);
    expect(mutations).toHaveLength(1);
  });

  it('collects verification and registration with the shared prompts', async () => {
    const mutations = setup();
    const text = vi
      .spyOn(client.input, 'text')
      .mockResolvedValue('private-token');
    const checkbox = vi
      .spyOn(client.input, 'checkbox')
      .mockResolvedValue(['email.received']);
    argv();
    expect(await connect(client)).toBe(0);
    expect(text).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Auth Token:',
        transformer: expect.any(Function),
      })
    );
    expect(checkbox).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Events:' })
    );
    expect(mutations).toEqual([
      {
        triggers: { enabled: true },
        triggerVerificationInput: input.verification,
        triggerRegistrationInput: input.registration,
      },
    ]);
    expect(client.stderr.getFullOutput()).not.toContain('private-token');
  });

  it('patches the resolved ID when a connector was selected by UID', async () => {
    const mutations = setup();
    const fetch = vi.spyOn(client, 'fetch');
    client.setArgv(
      'connect',
      'update',
      'provider/my-connector',
      '--triggers',
      '--trigger-input',
      JSON.stringify(input),
      '--json'
    );
    expect(await connect(client)).toBe(0);
    expect(mutations).toHaveLength(1);
    expect(fetch).toHaveBeenCalledWith(
      '/v1/connect/connectors/scl_test',
      expect.objectContaining({ method: 'PATCH' })
    );
  });

  it.each([
    'slack',
    'github',
    'linear',
  ])('enables existing %s app triggers without new schema fields or prompts', async service => {
    const mutations = setup(
      {
        type: service,
        triggerVerificationInputSchema: undefined,
        triggerRegistrationSupported: false,
        triggerRegistrationRequired: false,
        triggerRegistrationInputSchema: undefined,
      },
      { service, type: service, connectionMethod: undefined }
    );
    const prompt = vi.spyOn(client.input, 'text');
    argv('--json');
    expect(await connect(client)).toBe(0);
    expect(mutations).toEqual([{ triggers: { enabled: true } }]);
    expect(prompt).not.toHaveBeenCalled();
  });

  it('sends empty required registration and skips manual instructions', async () => {
    const mutations = setup({
      triggerVerificationInputSchema: {
        ...emptySchema,
        triggerUrlInstructions: 'Do not show these instructions',
      },
      triggerRegistrationInputSchema: emptySchema,
    });
    argv('--json');
    expect(await connect(client)).toBe(0);
    expect(mutations).toEqual([
      { triggers: { enabled: true }, triggerRegistrationInput: {} },
    ]);
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it.each([
    undefined,
    'slack-app',
  ])('uses Slack registry metadata for an existing app (method: %s)', async connectionMethod => {
    client.scenario.get('/v1/connect/connectors/:id', (_req, res) =>
      res.json(
        fakeConnexClient({
          service: 'slack',
          connectionMethod,
          triggers: { enabled: false },
        })
      )
    );
    useConnexServices(client, { slack: slackServiceInfo });
    let payload: unknown;
    client.scenario.patch('/v1/connect/connectors/:id', (req, res) => {
      payload = req.body;
      res.json(fakeConnexClient({ triggers: { enabled: true } }));
    });
    argv('--trigger-input', '{}', '--json');
    expect(await connect(client)).toBe(0);
    expect(payload).toEqual({ triggers: { enabled: true } });
  });

  it('cancels verification before mutating the connector', async () => {
    const mutations = setup();
    vi.spyOn(client.input, 'text').mockRejectedValue(new PromptCanceledError());
    argv();
    expect(await connect(client)).toBe(130);
    expect(mutations).toEqual([]);
  });

  it('can enable, disable, and enable again without creating another connector', async () => {
    const connector = fakeConnexClient({
      id: 'scl_test',
      service: 'slack',
      connectionMethod: 'slack-app',
      triggers: { enabled: false },
    });
    client.scenario.get('/v1/connect/connectors/:id', (_req, res) =>
      res.json(connector)
    );
    useConnexServices(client, { slack: slackServiceInfo });
    const mutations: unknown[] = [];
    client.scenario.patch('/v1/connect/connectors/:id', (req, res) => {
      mutations.push(req.body);
      Object.assign(connector, req.body);
      res.json(connector);
    });
    argv('--json');
    expect(await connect(client)).toBe(0);
    client.setArgv('connect', 'update', 'scl_test', '--no-triggers', '--json');
    expect(await connect(client)).toBe(0);
    argv('--json');
    expect(await connect(client)).toBe(0);
    expect(mutations).toEqual([
      { triggers: { enabled: true } },
      { triggers: { enabled: false } },
      { triggers: { enabled: true } },
    ]);
  });

  it.each([
    true,
    false,
  ])('handles optional registration chosen interactively: %s', async automatic => {
    const mutations = setup({
      triggerVerificationInputSchema: emptySchema,
      triggerRegistrationRequired: false,
      triggerRegistrationInputSchema: emptySchema,
    });
    vi.spyOn(client.input, 'select').mockResolvedValue(automatic);
    const confirm = vi.spyOn(client.input, 'confirm').mockResolvedValue(true);
    argv();
    expect(await connect(client)).toBe(0);
    expect(mutations).toEqual([
      {
        triggers: { enabled: true },
        ...(automatic ? { triggerRegistrationInput: {} } : {}),
      },
    ]);
    expect(confirm).toHaveBeenCalledTimes(automatic ? 0 : 1);
    if (!automatic) {
      expect(client.stderr.getFullOutput()).toContain('has been updated.');
      expect(client.stderr.getFullOutput()).not.toContain('has been created.');
    }
  });

  it('shows manual instructions and retrieves post-creation verification on update', async () => {
    const mutations = setup({
      triggerVerificationInputSchema: {
        ...emptySchema,
        triggerUrlInstructions: 'Create the webhook subscription.',
      },
      triggerRegistrationSupported: false,
      triggerRegistrationRequired: false,
      triggerRegistrationInputSchema: emptySchema,
      triggerPostCreationInputSchema: {
        ...emptySchema,
        properties: {
          token: {
            type: 'string',
            readOnly: true,
            title: 'Verification Token',
          },
        },
      },
    });
    client.scenario.get(
      '/v1/connect/connectors/:id/trigger-post-creation',
      (_req, res) =>
        res.json({
          fields: [
            { name: 'token', status: 'available', value: 'copy-this-token' },
          ],
        })
    );
    vi.spyOn(client.input, 'confirm').mockResolvedValue(false);
    argv();
    expect(await connect(client)).toBe(0);
    expect(mutations).toHaveLength(1);
    expect(client.stdout.getFullOutput()).toContain('copy-this-token');
    const out = client.stderr.getFullOutput();
    expect(out).toContain('https://connect.vercel.com/trigger/scl_test');
    expect(out).toContain('Create the webhook subscription.');
    expect(out).toContain('Trigger setup is incomplete.');
    expect(out).not.toContain('has been created.');
  });

  it.each([
    '--json',
    '--non-interactive',
  ])('does not prompt or mutate with missing input in %s', async mode => {
    const mutations = setup();
    const prompt = vi.spyOn(client.input, 'text');
    if (mode === '--non-interactive') client.nonInteractive = true;
    argv(mode);
    expect(await connect(client)).toBe(2);
    expect(mutations).toEqual([]);
    expect(prompt).not.toHaveBeenCalled();
  });

  it('does not start manual setup with payload stdin', async () => {
    const mutations = setup({ triggerRegistrationRequired: false });
    client.stdin.isTTY = false;
    client.stdin.end(JSON.stringify({ verification: input.verification }));
    const prompt = vi.spyOn(client.input, 'confirm');
    argv('--trigger-input', '@-');
    expect(await connect(client)).toBe(2);
    expect(mutations).toEqual([]);
    expect(prompt).not.toHaveBeenCalled();
  });

  it.each([
    ['--triggers', '--no-triggers'],
    ['--trigger-input', '{}'],
    ['--triggers', '--trigger-input', '{secret-invalid-json'],
  ])('rejects invalid flags before network calls: %j', async (...flags) => {
    const fetch = vi.spyOn(client, 'fetch');
    client.setArgv('connect', 'update', 'scl_test', ...flags, '--json');
    expect(await connect(client)).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(client.stderr.getFullOutput()).not.toContain('secret-invalid-json');
  });

  it('identifies missing fields without exposing invalid or unknown values', async () => {
    const mutations = setup();
    argv(
      '--trigger-input',
      JSON.stringify({
        verification: { authToken: 123456 },
        registration: {},
        'unknown-secret': 'secret-value',
      }),
      '--json'
    );
    expect(await connect(client)).toBe(2);
    expect(mutations).toEqual([]);
    const out = client.stderr.getFullOutput();
    expect(out).not.toMatch(/123456|unknown-secret|secret-value/);
    expect(JSON.parse(out).data.issues).toContainEqual({
      field: 'registration.events',
      reason: 'required',
    });
    expect(JSON.parse(out).message).toContain(
      'vercel connect create provider --help'
    );
  });

  it.each([
    false,
    true,
  ])('does not re-register enabled triggers (new input: %s)', async withInput => {
    const mutations = setup({}, { triggers: { enabled: true } });
    argv(
      '--json',
      ...(withInput ? ['--trigger-input', JSON.stringify(input)] : [])
    );
    expect(await connect(client)).toBe(withInput ? 2 : 0);
    expect(mutations).toEqual([]);
    if (!withInput)
      expect(JSON.parse(client.stdout.getFullOutput()).outcome).toBe(
        'unchanged'
      );
    else
      expect(JSON.parse(client.stderr.getFullOutput()).message).toContain(
        '--no-triggers'
      );
  });

  it('updates branding without re-registering already enabled triggers', async () => {
    const mutations = setup({}, { triggers: { enabled: true } });
    argv('--background-color', '#123456', '--json');
    expect(await connect(client)).toBe(0);
    expect(mutations).toEqual([{ backgroundColor: '#123456' }]);
  });

  it.each([
    undefined,
    false,
  ])('rejects unavailable or unsupported trigger metadata: %s', async supportsTriggers => {
    const mutations = setup({ supportsTriggers });
    argv('--json');
    expect(await connect(client)).toBe(supportsTriggers === false ? 2 : 1);
    expect(mutations).toEqual([]);
  });

  it('does not guess another method when the saved method is unavailable', async () => {
    const mutations = setup({}, { connectionMethod: 'removed-method' });
    argv('--json');
    expect(await connect(client)).toBe(1);
    expect(mutations).toEqual([]);
  });

  it.each([
    undefined,
    { enabled: false },
  ])('does not claim enabling succeeded without a confirmed state: %j', async triggers => {
    setup({}, {}, { body: fakeConnexClient({ triggers }) });
    argv('--trigger-input', JSON.stringify(input), '--json');
    expect(await connect(client)).toBe(1);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(JSON.parse(client.stderr.getFullOutput()).message).toContain(
      'did not confirm'
    );
  });

  it.each([
    400, 403, 409, 500,
  ])('does not retry registration or expose API secrets on HTTP %s', async status => {
    const mutations = setup(
      {},
      {},
      {
        status,
        body: {
          error: { code: 'bad_request', message: 'transformed-private-token' },
        },
      }
    );
    const fetch = client.fetch.bind(client);
    vi.spyOn(client, 'fetch').mockImplementation((url, opts) =>
      fetch(url, { ...opts, retry: { maxTimeout: 1000, ...opts?.retry } })
    );
    argv('--trigger-input', JSON.stringify(input), '--json', '--debug');
    expect(await connect(client)).toBe(1);
    expect(mutations).toHaveLength(1);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(client.stderr.getFullOutput()).not.toContain('private-token');
    expect(client.stderr.getFullOutput()).toContain(
      'Could not update the connector.'
    );
    expect(client.stderr.getFullOutput()).not.toContain('Could not create');
  });
});
