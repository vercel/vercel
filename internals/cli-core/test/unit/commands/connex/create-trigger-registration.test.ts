import { join } from 'node:path';
import { outputJSON } from 'fs-extra';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { defaultProject, useProject } from '../../../mocks/project';
import * as consent from '../../../../src/util/connex/trigger-authorization';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import open from 'open';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import {
  mockConnexCreate,
  mockConnexManagedCreate,
  useConnexServices,
} from '../../../mocks/connex';
import connect from '../../../../src/commands/connex';
import output from '../../../../src/output-manager';
import { printTriggerSetupError } from '../../../../src/util/connex/trigger-setup';

vi.mock('open', () => ({ default: vi.fn(() => Promise.resolve()) }));
vi.mock('../../../../src/util/sleep', () => ({
  default: vi.fn(() => Promise.resolve()),
}));
vi.setConfig({ testTimeout: 15000 });

const emptySchema = {
  type: 'object',
  properties: {},
  additionalProperties: false,
};
const verificationSchema = {
  type: 'object',
  required: ['authToken'],
  additionalProperties: false,
  properties: {
    authToken: {
      type: 'string',
      minLength: 1,
      title: 'Auth Token',
      encrypted: true,
    },
  },
};
// Resend exposes event choices as options, not as a JSON Schema enum.
const registrationSchema = {
  type: 'object',
  required: ['events'],
  additionalProperties: false,
  properties: {
    events: {
      type: 'array',
      minItems: 1,
      items: { type: 'string', minLength: 1 },
      title: 'Events',
      options: [
        { value: 'email.received', label: 'Email received' },
        { value: 'email.delivered', label: 'Email delivered' },
      ],
    },
    optionalValue: { type: 'string' },
  },
};

function setup(overrides: Record<string, unknown> = {}) {
  const type = {
    type: 'oauth',
    supportsTriggers: true,
    triggerRegistrationSupported: true,
    triggerRegistrationRequired: true,
    triggerVerificationInputSchema: emptySchema,
    triggerRegistrationInputSchema: registrationSchema,
    ...overrides,
  };
  useConnexServices(client, {
    provider: {
      name: 'Provider',
      types: [type],
      connectionMethods: [
        {
          connectionMethod: 'oauth',
          label: 'OAuth',
          type,
          create: { managed: true, manual: true },
        },
      ],
    },
  });
}

function argv(path = 'managed', ...extra: string[]) {
  client.setArgv(
    'connect',
    'create',
    'provider',
    '--name',
    'events',
    '--triggers',
    '--yes',
    ...(path === 'data-only' ? [] : ['--connection-method', 'oauth']),
    ...(path === 'managed'
      ? []
      : ['--data', '{"clientId":"id","clientSecret":"oauth-secret"}']),
    ...extra
  );
}

describe('connector creation trigger registration', () => {
  it.each([
    false,
    true,
  ])('skips informational instructions after required automatic registration (json: %s)', async json => {
    setup({
      triggerVerificationInputSchema: {
        ...emptySchema,
        triggerUrlInstructions: 'Informational registration instructions',
      },
      triggerRegistrationInputSchema: emptySchema,
    });
    const created = mockConnexManagedCreate(client);
    const confirm = vi.spyOn(client.input, 'confirm');
    argv('managed', ...(json ? ['--json'] : []));
    expect(await connect(client)).toBe(0);
    expect(created.body.triggerRegistrationInput).toEqual({});
    expect(confirm).not.toHaveBeenCalled();
    expect(client.stderr.getFullOutput()).not.toContain(
      'Informational registration instructions'
    );
    expect(client.stderr.getFullOutput()).not.toContain(
      'Trigger setup is still required'
    );
  });
  it.each([
    { authorized: true, wrapped: false },
    { authorized: true, wrapped: true },
    { authorized: false, wrapped: false },
  ])('requires completed user consent before registration (authorized: $authorized, wrapped: $wrapped)', async ({
    authorized,
    wrapped,
  }) => {
    const scopes = ['read:events', 'manage:webhooks'];
    const settings = {
      triggerRegistrationAuthorization: { subject: 'user', scopes },
      triggerRegistrationInputSchema: emptySchema,
    };
    setup(settings);
    const created = mockConnexCreate(client, { id: 'scl_test' });
    const mutations: unknown[] = [];
    client.scenario.patch('/v1/connect/connectors/scl_test', (req, res) => {
      mutations.push(req.body);
      const connector = { id: 'scl_test', triggers: { enabled: true } };
      res.json(wrapped ? { client: connector } : connector);
    });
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
    argv('manual', '--trigger-input', '{"registration":{}}', '--json');
    expect(await connect(client)).toBe(authorized ? 0 : 1);
    expect(requested).toEqual({ scopes });
    expect(mutations).toHaveLength(authorized ? 1 : 0);
    if (authorized)
      expect(mutations[0]).toMatchObject({
        triggers: { enabled: true },
        triggerRegistrationInput: {},
      });
    expect(created.body.triggers).toEqual({ enabled: false });
    expect(created.body.triggerRegistrationInput).toBeUndefined();
    expect(created.body.data.userAuthorization).toEqual({
      enabled: true,
      scopes,
    });
  });
  it.each([
    'linked',
    'explicit',
    'route failure',
  ])('preserves the %s destination through consent', async mode => {
    setup({
      triggerRegistrationAuthorization: {
        subject: 'user',
        scopes: ['manage:webhooks'],
      },
      triggerRegistrationInputSchema: emptySchema,
    });
    client.cwd = setupTmpDir();
    await outputJSON(join(client.cwd, '.vercel', 'project.json'), {
      orgId: client.config.currentTeam,
      projectId: 'proj_linked',
    });
    useProject({
      ...defaultProject,
      id: 'proj_linked',
      name: 'linked-project',
      accountId: client.config.currentTeam,
    });
    useProject({
      ...defaultProject,
      id: 'proj_destination',
      name: 'destination-project',
      accountId: client.config.currentTeam,
    });
    const created = mockConnexCreate(client, { id: 'scl_test' });
    const steps: string[] = [];
    vi.spyOn(consent, 'authorizeTriggerRegistration').mockImplementation(
      async () => {
        steps.push('consent');
      }
    );
    const existing = { projectId: 'proj_other', path: '/existing' };
    client.scenario.get('/v1/connect/connectors/scl_test', (_req, res) =>
      res.json({ triggerDestinations: [existing] })
    );
    let routes: unknown;
    client.scenario.patch(
      '/v1/connect/connectors/scl_test/trigger-destinations',
      (req, res) => {
        steps.push('route');
        routes = req.body.destinations;
        res.status(mode === 'route failure' ? 400 : 200).json({});
      }
    );
    client.scenario.patch('/v1/connect/connectors/scl_test', (_req, res) => {
      steps.push('enable');
      res.json({ triggers: { enabled: true } });
    });
    const flags =
      mode === 'explicit'
        ? [
            '--trigger-project',
            'proj_destination',
            '--trigger-path',
            '/events',
            '--git-branch',
            'staging',
          ]
        : [];
    argv(
      'manual',
      '--trigger-input',
      '{"registration":{}}',
      '--json',
      ...flags
    );
    expect(await connect(client)).toBe(mode === 'route failure' ? 1 : 0);
    expect(created.body).toMatchObject({
      projectId: 'proj_linked',
      triggers: { enabled: false },
    });
    expect(created.body.triggerDestination).toBeUndefined();
    expect(routes).toEqual([
      existing,
      mode === 'explicit'
        ? { projectId: 'proj_destination', path: '/events', branch: 'staging' }
        : { projectId: 'proj_linked' },
    ]);
    expect(steps).toEqual(
      mode === 'route failure'
        ? ['consent', 'route']
        : ['consent', 'route', 'enable']
    );
  });

  beforeEach(() => {
    client.reset();
    useUser();
    client.config.currentTeam = useTeam('team_test').id;
    vi.mocked(open).mockClear();
    vi.stubEnv('CI', '');
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it.each([
    'managed',
    'manual',
    'data-only',
  ])('collects both schemas in one section on the %s path', async path => {
    setup({ triggerVerificationInputSchema: verificationSchema });
    const created =
      path === 'managed'
        ? mockConnexManagedCreate(client)
        : mockConnexCreate(client);
    const print = vi.spyOn(output, 'print');
    const confirm = vi.spyOn(client.input, 'confirm');
    argv(path, '--trigger-event', 'forwarded-event');
    const result = connect(client);
    await expect(client.stderr).toOutput('Auth Token:');
    client.stdin.write('verification-secret\n');
    await expect(client.stderr).toOutput('Events:');
    expect(created.body).toBeUndefined();
    // Empty selection is invalid; the required array cannot be skipped.
    client.stdin.write('\n');
    await expect(client.stderr).toOutput(
      'Select values matching the required field format.'
    );
    client.stdin.write(' \n');
    expect(await result).toBe(0);
    expect(created.body.triggerVerificationInput).toEqual({
      authToken: 'verification-secret',
    });
    expect(created.body.triggerRegistrationInput).toEqual({
      events: ['email.received'],
    });
    expect(created.body.events).toEqual(['forwarded-event']);
    expect(created.body.triggers).toEqual({ enabled: true });
    expect(created.body.data ?? {}).not.toHaveProperty('events');
    expect(
      print.mock.calls.filter(([text]) => text.includes('Trigger Setup'))
    ).toHaveLength(1);
    expect(confirm).not.toHaveBeenCalled();
    expect(client.stderr.getFullOutput()).not.toContain(
      'Have you set up the trigger URL'
    );
    expect(client.stderr.getFullOutput()).not.toContain('verification-secret');
    expect(client.stderr.getFullOutput()).not.toContain(
      'Triggers will be registered automatically'
    );
    expect(client.stderr.getFullOutput()).toContain('Success!');
  });

  it.each([
    false,
    true,
  ])('registers without an empty setup section or announcement (non-interactive: %s)', async nonInteractive => {
    setup({ triggerRegistrationInputSchema: emptySchema });
    const created = mockConnexManagedCreate(client);
    const prompt = vi.spyOn(client.input, 'text');
    const choice = vi.spyOn(client.input, 'select');
    client.nonInteractive = nonInteractive;
    argv();
    expect(await connect(client)).toBe(0);
    expect(created.body.triggerRegistrationInput).toEqual({});
    expect(created.body.triggerVerificationInput).toBeUndefined();
    expect(prompt).not.toHaveBeenCalled();
    expect(choice).not.toHaveBeenCalled();
    expect(client.stderr.getFullOutput()).not.toContain('Trigger Setup');
    expect(client.stderr.getFullOutput()).not.toContain(
      'Triggers will be registered automatically'
    );
    expect(client.stderr.getFullOutput()).toContain('Success!');
  });

  it('keeps identically named verification and registration fields separate', async () => {
    setup({
      triggerVerificationInputSchema: verificationSchema,
      triggerRegistrationInputSchema: verificationSchema,
    });
    const created = mockConnexManagedCreate(client);
    const prompt = vi
      .spyOn(client.input, 'text')
      .mockResolvedValueOnce('verification-value')
      .mockResolvedValueOnce('registration-value');
    argv();
    expect(await connect(client)).toBe(0);
    expect(created.body.triggerVerificationInput).toEqual({
      authToken: 'verification-value',
    });
    expect(created.body.triggerRegistrationInput).toEqual({
      authToken: 'registration-value',
    });
    expect(prompt).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ transformer: expect.any(Function) })
    );
  });

  it('validates typed registration fields without requiring optional fields', async () => {
    setup({
      triggerRegistrationInputSchema: {
        type: 'object',
        required: ['enabled', 'count', 'events'],
        additionalProperties: false,
        properties: {
          enabled: { type: 'boolean' },
          count: { type: 'integer', minimum: 1 },
          events: { type: 'array', items: { type: 'string' }, minItems: 1 },
          optional: { type: 'string' },
        },
      },
    });
    const created = mockConnexManagedCreate(client);
    const prompt = vi
      .spyOn(client.input, 'text')
      .mockResolvedValueOnce('true')
      .mockResolvedValueOnce('2')
      .mockResolvedValueOnce('["email.received"]');
    argv();
    expect(await connect(client)).toBe(0);
    expect(created.body.triggerRegistrationInput).toEqual({
      enabled: true,
      count: 2,
      events: ['email.received'],
    });
    const validate = prompt.mock.calls[1][0].validate!;
    expect(await validate('0')).not.toBe(true);
    expect(await validate('1.5')).not.toBe(true);
    expect(await validate('2')).toBe(true);
  });

  it('masks secret registration input without changing its value', async () => {
    setup({ triggerRegistrationInputSchema: verificationSchema });
    const created = mockConnexManagedCreate(client);
    argv();
    const result = connect(client);
    await expect(client.stderr).toOutput('Auth Token:');
    client.stdin.write('registration-secret\n');
    expect(await result).toBe(0);
    expect(created.body.triggerRegistrationInput).toEqual({
      authToken: 'registration-secret',
    });
    expect(client.stderr.getFullOutput()).toContain('****');
    expect(
      client.stderr.getFullOutput() + client.stdout.getFullOutput()
    ).not.toContain('registration-secret');
  });

  it.each([
    false,
    undefined,
  ])('does not infer registration support from a schema (%s)', async supported => {
    setup({
      triggerRegistrationSupported: supported,
      triggerRegistrationRequired: false,
    });
    const created = mockConnexManagedCreate(client);
    const fields = vi.spyOn(client.input, 'checkbox');
    const choice = vi.spyOn(client.input, 'select');
    argv();
    expect(await connect(client)).toBe(0);
    expect(created.body.triggerRegistrationInput).toBeUndefined();
    expect(fields).not.toHaveBeenCalled();
    expect(choice).not.toHaveBeenCalled();
  });

  it.each([
    true,
    false,
  ])('offers optional registration even with --yes (automatic: %s)', async automatic => {
    setup({
      triggerRegistrationRequired: false,
      triggerVerificationInputSchema: {
        ...emptySchema,
        triggerUrlInstructions:
          'Configure the trigger URL in the service settings.',
      },
    });
    const created = mockConnexManagedCreate(client);
    const choice = vi
      .spyOn(client.input, 'select')
      .mockResolvedValue(automatic);
    const fields = vi
      .spyOn(client.input, 'checkbox')
      .mockResolvedValue(['email.delivered']);
    const confirm = vi.spyOn(client.input, 'confirm').mockResolvedValue(true);
    argv();
    expect(await connect(client)).toBe(0);
    expect(choice).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'How should triggers be set up in Provider?',
      })
    );
    if (automatic) {
      expect(created.body.triggerRegistrationInput).toEqual({
        events: ['email.delivered'],
      });
      expect(confirm).not.toHaveBeenCalled();
    } else {
      expect(created.body.triggerRegistrationInput).toBeUndefined();
      expect(fields).not.toHaveBeenCalled();
      expect(confirm).toHaveBeenCalledWith(
        'Have you set up triggers in your Provider settings?',
        false
      );
      expect(client.stderr.getFullOutput()).toContain(
        'https://connect.vercel.com/trigger/'
      );
    }
  });

  it('sends an explicit empty object when optional registration has no fields', async () => {
    setup({
      triggerRegistrationRequired: false,
      triggerRegistrationInputSchema: emptySchema,
    });
    const created = mockConnexManagedCreate(client);
    vi.spyOn(client.input, 'select').mockResolvedValue(true);
    argv();
    expect(await connect(client)).toBe(0);
    expect(created.body.triggerRegistrationInput).toEqual({});
  });

  it.each([
    'fields',
    'choice',
  ])('cancels the registration %s prompt before creation', async phase => {
    setup({ triggerRegistrationRequired: phase === 'fields' });
    const created = mockConnexManagedCreate(client);
    argv();
    const result = connect(client);
    await expect(client.stderr).toOutput(
      phase === 'fields' ? 'Events:' : 'How should triggers be set up'
    );
    client.stdin.emit('keypress', '', { name: 'escape' });
    expect(await result).toBe(130);
    expect(created.body).toBeUndefined();
  });

  it.each([
    'json',
    'format',
    'non-interactive',
    'ci',
    'agent',
    'stdin',
    'stderr',
  ])('does not collect registration in %s mode', async mode => {
    setup();
    const created = mockConnexManagedCreate(client);
    const fields = vi.spyOn(client.input, 'checkbox');
    argv(
      'managed',
      ...(mode === 'json'
        ? ['--json']
        : mode === 'format'
          ? ['--format=json']
          : [])
    );
    if (mode === 'ci') vi.stubEnv('CI', '1');
    if (mode === 'non-interactive' || mode === 'agent')
      client.nonInteractive = true;
    if (mode === 'agent') client.isAgent = true;
    if (mode === 'stdin') client.stdin.isTTY = false;
    if (mode === 'stderr') client.stderr.isTTY = false;
    expect(await connect(client)).toBe(2);
    expect(created.body).toBeUndefined();
    expect(fields).not.toHaveBeenCalled();
    expect(client.stdout.getFullOutput()).toBe('');
    if (mode === 'json' || mode === 'format') {
      expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'invalid_arguments',
      });
    }
  });

  it('does not collect registration from stdin used for connector credentials', async () => {
    setup();
    const created = mockConnexCreate(client);
    client.setArgv(
      'connect',
      'create',
      'provider',
      '--name',
      'events',
      '--connection-method',
      'oauth',
      '--triggers',
      '--data',
      '@-'
    );
    client.stdin.isTTY = false;
    const result = connect(client);
    client.stdin.end('{"clientId":"id","clientSecret":"secret"}');
    expect(await result).toBe(2);
    expect(created.body).toBeUndefined();
  });

  it('does not infer optional registration from --yes without a terminal', async () => {
    setup({
      triggerRegistrationRequired: false,
      triggerRegistrationInputSchema: emptySchema,
    });
    const created = mockConnexManagedCreate(client);
    client.nonInteractive = true;
    argv();
    expect(await connect(client)).toBe(2);
    expect(created.body).toBeUndefined();
  });

  it.each([
    { triggerRegistrationSupported: false },
    { triggerRegistrationSupported: undefined },
    { triggerRegistrationInputSchema: undefined },
    { triggerRegistrationInputSchema: { type: 'invalid' } },
  ])('fails before creation with inconsistent registration metadata (%j)', async overrides => {
    setup(overrides);
    const created = mockConnexManagedCreate(client);
    argv();
    expect(await connect(client)).not.toBe(0);
    expect(created.body).toBeUndefined();
  });

  it('does not collect registration when triggers are not requested', async () => {
    setup();
    const created = mockConnexManagedCreate(client);
    const fields = vi.spyOn(client.input, 'checkbox');
    client.setArgv(
      'connect',
      'create',
      'provider',
      '--name',
      'events',
      '--connection-method',
      'oauth',
      '--yes'
    );
    expect(await connect(client)).toBe(0);
    expect(fields).not.toHaveBeenCalled();
    expect(created.body.triggerRegistrationInput).toBeUndefined();
  });

  it.each([
    ['managed', 400],
    ['managed', 500],
    ['manual', 400],
    ['manual', 500],
    ['data-only', 400],
    ['data-only', 500],
  ] as const)('uses controlled registration API errors on the %s path (%s)', async (path, status) => {
    setup({ triggerRegistrationInputSchema: emptySchema });
    let attempts = 0;
    client.scenario.post(
      path === 'managed'
        ? '/v1/connect/connectors/managed'
        : '/v1/connect/connectors',
      (_req, res) => {
        attempts++;
        res.status(status).json({
          error: {
            code: status === 400 ? 'bad_request' : 'internal_error',
            message: 'The API key must have Full access permissions.',
          },
        });
      }
    );
    argv(path);
    expect(await connect(client)).toBe(1);
    expect(attempts).toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      'Could not create the connector.'
    );
    expect(client.stderr.getFullOutput()).toContain(`HTTP Status: ${status}`);
    expect(client.stderr.getFullOutput()).toContain(
      `API Code: ${status === 400 ? 'bad_request' : 'internal_error'}`
    );
    expect(client.stderr.getFullOutput()).not.toContain('registration-secret');
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('reports registration failures as JSON without a success receipt', async () => {
    setup({ triggerRegistrationInputSchema: emptySchema });
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) =>
      res.status(400).json({
        error: { code: 'bad_request', message: 'Choose at least one event.' },
      })
    );
    argv('managed', '--json');
    expect(await connect(client)).toBe(1);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      status: 'error',
      reason: 'api_error',
      message:
        'Could not create the connector. The connector or trigger input is invalid.',
      data: { status: 400, code: 'bad_request' },
    });
    expect(client.stderr.getFullOutput()).not.toContain('registration-secret');
  });

  it.each([
    'managed',
    'manual',
    'data-only',
  ])('keeps production retries without exposing API errors in debug output on the %s path', async path => {
    setup({ triggerRegistrationInputSchema: emptySchema });
    let attempts = 0;
    const secret = 'private-"credential\\value';
    const endpoint =
      path === 'managed'
        ? '/v1/connect/connectors/managed'
        : '/v1/connect/connectors';
    client.scenario.post(endpoint, (_req, res) => {
      attempts++;
      res.status(500).json({
        error: {
          code: 'internal_error',
          message: `Rejected ${JSON.stringify(secret)}`,
        },
      });
    });
    const fetch = client.fetch.bind(client);
    vi.spyOn(client, 'fetch').mockImplementation((url, opts) =>
      fetch(url, {
        ...opts,
        // Bypass MockClient's zero-retry default. Keep the production retry
        // count and callback, shortening only the backoff for this test.
        retry: { ...opts?.retry, maxTimeout: 1_000 },
      })
    );
    argv(path, '--debug');
    expect(await connect(client)).toBe(1);
    expect(attempts).toBe(4);
    const transcript =
      client.stdout.getFullOutput() + client.stderr.getFullOutput();
    expect(transcript).toContain('Retrying request…');
    expect(transcript).not.toContain('Rejected');
    expect(transcript).not.toContain(secret);
    expect(transcript).not.toContain(JSON.stringify(secret));
  });

  it.each([
    false,
    true,
  ])('omits unrecognized API codes (json: %s)', async json => {
    setup({ triggerRegistrationInputSchema: emptySchema });
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) =>
      res.status(400).json({
        error: {
          code: 'registration_secret',
          message: 'Choose at least one event.',
          token: 'registration-secret',
        },
      })
    );
    argv('managed', ...(json ? ['--json'] : []));
    expect(await connect(client)).toBe(1);
    expect(client.stdout.getFullOutput()).toBe('');
    const stderr = client.stderr.getFullOutput();
    expect(stderr).not.toContain('registration_secret');
    expect(stderr).not.toContain('registration-secret');
    if (json) {
      expect(JSON.parse(stderr).data).toEqual({ status: 400 });
    } else {
      expect(stderr).toContain('HTTP Status: 400');
      expect(stderr).not.toContain('API Code:');
    }
  });

  it.each([
    undefined,
    null,
    'secret',
    new Error('secret'),
    { status: 'secret', code: 'secret' },
    { status: 200 },
    { status: 600 },
    { status: 400.5 },
    { status: Number.NaN },
    { status: Number.POSITIVE_INFINITY },
    { code: 'bad_request\nsecret' },
    { code: '\u001b[31mbad_request' },
  ])('omits missing or unsafe diagnostics: %j', error => {
    printTriggerSetupError(client, error, true);
    expect(JSON.parse(client.stderr.getFullOutput()).data).toEqual({});
  });

  it.each([
    undefined,
    '{"registration":{}}',
  ])('does not lose zero-field registration in a browser fallback (trigger input: %s)', async triggerInput => {
    setup({ triggerRegistrationInputSchema: emptySchema });
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) =>
      res
        .status(422)
        .json({ error: { registerUrl: 'https://example.com/register' } })
    );
    argv(
      'managed',
      ...(triggerInput === undefined ? [] : ['--trigger-input', triggerInput])
    );
    expect(await connect(client)).toBe(1);
    expect(open).not.toHaveBeenCalled();
    expect(client.stderr.getFullOutput()).toContain(
      'Complete connector setup in the dashboard'
    );
  });

  it.each([
    false,
    true,
  ])('does not lose verification input in a browser fallback (with registration: %s)', async registration => {
    setup({
      triggerVerificationInputSchema: verificationSchema,
      triggerRegistrationSupported: registration,
      triggerRegistrationRequired: registration,
      triggerRegistrationInputSchema: registration ? emptySchema : undefined,
    });
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) =>
      res
        .status(422)
        .json({ error: { registerUrl: 'https://example.com/register' } })
    );
    argv(
      'managed',
      '--trigger-input',
      JSON.stringify({
        verification: { authToken: 'private-token' },
        ...(registration ? { registration: {} } : {}),
      })
    );
    expect(await connect(client)).toBe(1);
    expect(open).not.toHaveBeenCalled();
    expect(client.stderr.getFullOutput()).toContain(
      'Complete connector setup in the dashboard'
    );
    expect(client.stderr.getFullOutput()).not.toContain('private-token');
  });
});
