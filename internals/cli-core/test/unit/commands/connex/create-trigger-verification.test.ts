import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import open from 'open';
import stripAnsi from 'strip-ansi';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import {
  mockConnexCreate,
  mockConnexManagedCreate,
  useConnexServices,
  slackServiceInfo,
  githubServiceInfo,
  notionServiceInfo,
  fakeConnexClient,
} from '../../../mocks/connex';
import type { ConnexServiceInfo } from '../../../../src/util/connex/connection-methods';
import connect from '../../../../src/commands/connex';
import { completeTriggerSetup } from '../../../../src/util/connex/trigger-setup';
import output from '../../../../src/output-manager';

vi.mock('open', () => ({ default: vi.fn(() => Promise.resolve()) }));
vi.mock('../../../../src/util/sleep', () => ({
  default: vi.fn(() => Promise.resolve()),
}));
vi.setConfig({ testTimeout: 15000 });

const schema = {
  type: 'object',
  required: ['authToken'],
  additionalProperties: false,
  properties: {
    authToken: {
      type: 'string',
      minLength: 3,
      title: 'Auth Token',
      description: 'Find it in the [provider console](https://example.com).',
      encrypted: true,
    },
    optionalValue: { type: 'string' },
    generatedValue: { type: 'string', readOnly: true },
  },
};

function setup(
  verificationSchema: object | undefined,
  triggerOptions: Record<string, unknown> = {}
) {
  const type = {
    type: 'oauth',
    triggerVerificationInputSchema: verificationSchema,
    ...triggerOptions,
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

const manualInstructions =
  '1. Open the [provider console](https://example.com/settings).\n\n2. Paste the trigger URL and save your changes.';
const manualTriggerOptions = {
  supportsTriggers: true,
  triggerRegistrationSupported: false,
  triggerRegistrationInputSchema: { type: 'object', properties: {} },
};

const postCreationSchema = {
  type: 'object',
  properties: {
    verificationToken: {
      type: 'string',
      minLength: 1,
      maxLength: 4096,
      readOnly: true,
      encrypted: true,
      title: 'Verification Token',
      description: 'Copy this token into the Notion Verify form.',
    },
  },
};

// Legacy app types configure triggers as part of app creation, not through
// the trigger registry. Their API response has no trigger-input schemas.
const legacyTriggerServices: Record<string, ConnexServiceInfo> = {
  slack: slackServiceInfo,
  github: githubServiceInfo,
  linear: {
    name: 'Linear',
    types: [{ type: 'linear', supportsTriggers: true }],
    connectionMethods: [
      {
        connectionMethod: 'oauth-app',
        label: 'OAuth application',
        type: { type: 'linear', supportsTriggers: true },
        create: { managed: true, manual: true },
      },
    ],
  },
};

function setupLegacyService(service: string, registrationSupported?: boolean) {
  const info = legacyTriggerServices[service];
  useConnexServices(client, {
    [service]: {
      ...info,
      types: info.types?.map(type => ({
        ...type,
        triggerRegistrationSupported: registrationSupported,
      })),
      connectionMethods: info.connectionMethods?.map(method => ({
        ...method,
        type: {
          ...method.type,
          triggerRegistrationSupported: registrationSupported,
        },
      })),
    },
  });
}

function argv(...extra: string[]) {
  client.setArgv(
    'connect',
    'create',
    'provider',
    '--name',
    'events',
    '--connection-method',
    'oauth',
    '--triggers',
    '--yes',
    ...extra
  );
}

describe('connector creation trigger verification', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    client.reset();
    useUser();
    client.config.currentTeam = useTeam().id;
    vi.mocked(open).mockClear();
    vi.stubEnv('CI', '');
  });

  describe.each(
    Object.keys(legacyTriggerServices)
  )('%s legacy triggers', service => {
    it.each([
      [undefined, false],
      [undefined, true],
      [false, false],
      [false, true],
    ])('creates without manual setup (registration supported: %s, JSON: %s)', async (registrationSupported, json) => {
      setupLegacyService(service, registrationSupported);
      const created = mockConnexManagedCreate(client, {
        service,
        type: service,
      });
      const confirm = vi
        .spyOn(client.input, 'confirm')
        .mockResolvedValue(false);
      const text = vi.spyOn(client.input, 'text');
      client.setArgv(
        'connect',
        'create',
        service,
        '--name',
        'legacy-triggers',
        '--triggers',
        '--yes',
        ...(json ? ['--json'] : [])
      );

      expect(await connect(client)).toBe(0);
      expect(created.body.triggers).toEqual({ enabled: true });
      expect(created.body.triggerVerificationInput).toBeUndefined();
      expect(confirm).not.toHaveBeenCalled();
      expect(text).not.toHaveBeenCalled();
      expect(client.stderr.getFullOutput()).not.toContain(
        'Trigger setup is still required'
      );
      if (json) {
        expect(JSON.parse(client.stdout.getFullOutput()).id).toBeDefined();
      }
    });

    it.each([
      undefined,
      '{}',
      '{"verification":{}}',
    ])('preserves browser app registration without a manual trigger confirmation (trigger input: %s)', async triggerInput => {
      setupLegacyService(service, false);
      client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
        res.status(422).json({
          error: {
            code: 'registration_required',
            message: 'Registration required',
            registerUrl: `https://vercel.com/test/~/connex/register?type=${service}`,
          },
        });
      });
      client.scenario.get('/v1/connect/result/:code', (_req, res) => {
        res.json({ status: 'success', data: { clientId: 'scl_legacy' } });
      });
      client.scenario.get('/v1/connect/connectors/scl_legacy', (_req, res) => {
        res.json(
          fakeConnexClient({ id: 'scl_legacy', service, type: service })
        );
      });
      const confirm = vi
        .spyOn(client.input, 'confirm')
        .mockResolvedValue(false);
      client.setArgv(
        'connect',
        'create',
        service,
        '--name',
        'legacy-triggers',
        '--triggers',
        '--yes',
        ...(triggerInput === undefined ? [] : ['--trigger-input', triggerInput])
      );
      expect(await connect(client)).toBe(0);
      expect(open).toHaveBeenCalledOnce();
      expect(confirm).not.toHaveBeenCalled();
      expect(client.stderr.getFullOutput()).not.toContain(
        'Trigger setup is still required'
      );
    });
  });

  it.each([
    'managed',
    'manual',
    'data-only',
  ])('collects verification separately from credentials on the %s path', async path => {
    setup(schema);
    const created =
      path === 'managed'
        ? mockConnexManagedCreate(client)
        : mockConnexCreate(client);
    const prompt = vi.spyOn(client.input, 'text');
    argv(
      ...(path === 'managed'
        ? []
        : ['--data', '{"clientId":"client-id","clientSecret":"oauth-secret"}'])
    );
    if (path === 'data-only') {
      client.setArgv(
        'connect',
        'create',
        'provider',
        '--name',
        'events',
        '--triggers',
        '--data',
        '{"clientId":"client-id","clientSecret":"oauth-secret"}'
      );
    }
    const result = connect(client);
    await expect(client.stderr).toOutput('Auth Token:');
    expect(stripAnsi(client.stderr.getFullOutput())).toMatch(
      /\n {0,2}Trigger Setup\n {0,2}Find it in the provider console \(https:\/\/example\.com\)\.\n/
    );
    client.stdin.write('verification-secret\n');
    expect(await result).toBe(0);
    expect(prompt).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Auth Token:',
        transformer: expect.any(Function),
      })
    );
    expect(created.body.triggerVerificationInput).toEqual({
      authToken: 'verification-secret',
    });
    expect(created.body.triggerRegistrationInput).toBeUndefined();
    if (path !== 'managed') {
      expect(created.body.data).toEqual({
        clientId: 'client-id',
        clientSecret: 'oauth-secret',
      });
    }
    expect(
      client.stdout.getFullOutput() + client.stderr.getFullOutput()
    ).not.toContain('verification-secret');
    expect(client.stderr.getFullOutput()).not.toContain('optionalValue');
    expect(client.stderr.getFullOutput()).not.toContain('generatedValue');
  });

  it('separates each field description and prompt with a blank line', async () => {
    setup({
      ...schema,
      required: ['authToken', 'region'],
      properties: {
        ...schema.properties,
        region: {
          type: 'string',
          title: 'Region',
          description: 'Enter your account region.',
        },
      },
    });
    const created = mockConnexManagedCreate(client);
    argv();
    const result = connect(client);
    await expect(client.stderr).toOutput('Auth Token:');
    client.stdin.write('verification-secret\n');
    await expect(client.stderr).toOutput('Region:');
    const transcript = stripAnsi(client.stderr.getFullOutput());
    expect(transcript).toMatch(
      /\n\n {0,2}Enter your account region\.\n\? Region:/
    );
    expect(transcript.match(/Trigger Setup/g)).toHaveLength(1);
    client.stdin.write('us\n');
    expect(await result).toBe(0);
    expect(created.body.triggerVerificationInput).toEqual({
      authToken: 'verification-secret',
      region: 'us',
    });
  });

  it('separates pasted secret input from the colon without changing the token', async () => {
    setup(schema);
    const created = mockConnexManagedCreate(client);
    argv();
    const result = connect(client);
    await expect(client.stderr).toOutput('Auth Token:');
    // The renderer trims trailing blanks from text, then positions the cursor
    // at column 15: one space beyond the 13-character "? Auth Token:" label.
    expect(client.stderr.getFullOutput()).toContain('\u001b[15G');
    client.stdin.write('pasted-token');
    await expect(client.stderr).toOutput('Auth Token: ************');
    expect(client.stderr.getFullOutput()).toContain('\u001b[27G');
    expect(stripAnsi(client.stderr.getFullOutput())).not.toContain(
      'Auth Token:  '
    );
    client.stdin.write('\n');
    expect(await result).toBe(0);
    expect(created.body.triggerVerificationInput).toEqual({
      authToken: 'pasted-token',
    });
    expect(
      client.stdout.getFullOutput() + client.stderr.getFullOutput()
    ).not.toContain('pasted-token');
  });

  it('validates required input before submitting and allows redirected stdout', async () => {
    setup(schema);
    const created = mockConnexManagedCreate(client);
    client.stdout.isTTY = false;
    argv();
    const result = connect(client);
    await expect(client.stderr).toOutput('Auth Token');
    client.stdin.write('x\n');
    await expect(client.stderr).toOutput(
      'Enter a value matching the required field format.'
    );
    expect(created.body).toBeUndefined();
    client.stdin.write('valid-secret\n');
    expect(await result).toBe(0);
  });

  it.each([
    'json',
    'format',
    'non-interactive',
    'ci',
    'stdin',
    'stderr',
    'agent',
  ])('fails before creation when required input cannot be collected (%s)', async mode => {
    setup(schema);
    const created = mockConnexManagedCreate(client);
    const prompt = vi.spyOn(client.input, 'text');
    argv(
      ...(mode === 'json'
        ? ['--json']
        : mode === 'format'
          ? ['--format=json']
          : [])
    );
    if (mode === 'non-interactive' || mode === 'agent')
      client.nonInteractive = true;
    if (mode === 'agent') client.isAgent = true;
    if (mode === 'ci') vi.stubEnv('CI', '1');
    if (mode === 'stdin') client.stdin.isTTY = false;
    if (mode === 'stderr') client.stderr.isTTY = false;
    expect(await connect(client)).toBe(2);
    expect(prompt).not.toHaveBeenCalled();
    expect(created.body).toBeUndefined();
    expect(client.stderr.getFullOutput()).toContain(
      'Trigger verification requires interactive input'
    );
    expect(client.stdout.getFullOutput()).toBe('');
    expect(client.stderr.getFullOutput()).not.toContain('Trigger setup');
    if (mode === 'json' || mode === 'format') {
      expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'invalid_arguments',
      });
    }
  });

  it.each([
    undefined,
    { type: 'object', properties: {} },
    { type: 'object', properties: schema.properties },
  ])('skips prompts when no verification values are required (%j)', async verificationSchema => {
    setup(verificationSchema);
    const created = mockConnexManagedCreate(client);
    const prompt = vi.spyOn(client.input, 'text');
    argv('--json');
    expect(await connect(client)).toBe(0);
    expect(prompt).not.toHaveBeenCalled();
    expect(created.body.triggerVerificationInput).toBeUndefined();
    expect(client.stderr.getFullOutput()).not.toContain('Trigger setup');
  });

  it('does not collect verification without --triggers', async () => {
    setup(schema);
    const created = mockConnexManagedCreate(client);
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
    expect(created.body.triggerVerificationInput).toBeUndefined();
  });

  it.each([
    false,
    true,
  ])('keeps discovery fallback separate from trigger setup (triggers: %s)', async triggers => {
    client.scenario.get('/v1/connect/services/:service', (_req, res) => {
      res.status(403).json({ error: { message: 'Metadata unavailable' } });
    });
    const created = mockConnexManagedCreate(client);
    client.setArgv(
      'connect',
      'create',
      'provider',
      '--name',
      'events',
      '--yes',
      ...(triggers ? ['--triggers'] : [])
    );

    expect(await connect(client)).toBe(triggers ? 1 : 0);
    if (triggers) {
      expect(created.body).toBeUndefined();
      expect(client.stderr.getFullOutput()).toContain(
        'Could not load trigger verification requirements.'
      );
    } else {
      expect(created.body).toBeDefined();
    }
  });

  it.each([
    400, 500,
  ])('uses shared retries without exposing verification input from an API error (%s)', async status => {
    setup(schema);
    let attempts = 0;
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
      attempts++;
      res
        .status(status)
        .json({ error: { message: 'Invalid verification-secret' } });
    });
    // The mock client disables retries by default. Allow one retry here to
    // exercise the shared HTTP status policy without a long backoff.
    const fetch = client.fetch.bind(client);
    const fetchSpy = vi
      .spyOn(client, 'fetch')
      .mockImplementation((url, opts) =>
        fetch(url, { ...opts, retry: opts?.retry ?? { retries: 1 } })
      );
    try {
      argv();
      const result = connect(client);
      await expect(client.stderr).toOutput('Auth Token');
      client.stdin.write('verification-secret\n');
      expect(await result).toBe(1);
      expect(attempts).toBe(status === 500 ? 2 : 1);
      expect(client.stderr.getFullOutput()).toContain(
        status === 400
          ? 'The API rejected the request.'
          : 'Trigger setup failed.'
      );
      expect(client.stderr.getFullOutput()).not.toContain(
        'Inspect the connector before retrying'
      );
      expect(
        client.stdout.getFullOutput() + client.stderr.getFullOutput()
      ).not.toContain('verification-secret');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it.each([
    'managed',
    'manual',
    'data-only',
  ])('preserves safe conflict diagnostics on the %s creation path', async path => {
    setup(schema);
    const endpoint =
      path === 'managed'
        ? '/v1/connect/connectors/managed'
        : '/v1/connect/connectors';
    client.scenario.post(endpoint, (_req, res) => {
      res.status(409).json({
        error: {
          code: 'conflict',
          message: 'verification-secret',
        },
      });
    });
    const data = '{"clientId":"test","clientSecret":"oauth-secret"}';
    argv(...(path === 'managed' ? [] : ['--data', data]));
    if (path === 'data-only') {
      client.setArgv(
        'connect',
        'create',
        'provider',
        '--name',
        'events',
        '--triggers',
        '--data',
        data
      );
    }
    const result = connect(client);
    await expect(client.stderr).toOutput('Auth Token');
    client.stdin.write('verification-secret\n');
    expect(await result).toBe(1);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      'The request conflicts with an existing connector or trigger setup.'
    );
    expect(stderr).toContain('HTTP Status: 409');
    expect(stderr).toContain('API Code: conflict');
    expect(stderr).not.toContain('verification-secret');
    expect(stderr).not.toContain('oauth-secret');
    expect(stderr).not.toContain('Trigger setup failed.');
  });

  it('cancels verification without creating a connector', async () => {
    setup(schema);
    const created = mockConnexManagedCreate(client);
    argv();
    const result = connect(client);
    await expect(client.stderr).toOutput('Auth Token');
    client.stdin.emit('keypress', '', { name: 'escape' });
    expect(await result).toBe(130);
    expect(created.body).toBeUndefined();
  });

  it('does not collect verification from stdin used for connector credentials', async () => {
    setup(schema);
    const created = mockConnexCreate(client);
    const prompt = vi.spyOn(client.input, 'text');
    client.stdin.isTTY = false;
    argv('--data', '@-');
    const result = connect(client);
    client.stdin.end('{"clientId":"id","clientSecret":"oauth-secret"}');
    expect(await result).toBe(2);
    expect(prompt).not.toHaveBeenCalled();
    expect(created.body).toBeUndefined();
  });

  it('does not lose verification input in a browser fallback', async () => {
    setup(schema);
    client.scenario.post('/v1/connect/connectors/managed', (_req, res) => {
      res
        .status(422)
        .json({ error: { registerUrl: 'https://example.com/register' } });
    });
    argv();
    const result = connect(client);
    await expect(client.stderr).toOutput('Auth Token');
    client.stdin.write('verification-secret\n');
    expect(await result).toBe(1);
    expect(open).not.toHaveBeenCalled();
    expect(client.stderr.getFullOutput()).toContain(
      'Complete connector setup in the dashboard'
    );
  });
  it.each([
    'managed',
    'manual',
    'data-only',
  ])('waits for manual webhook configuration after %s creation, even with --yes', async path => {
    setup(
      { ...schema, triggerUrlInstructions: manualInstructions },
      manualTriggerOptions
    );
    const created =
      path === 'managed'
        ? mockConnexManagedCreate(client, { id: 'scl_created' })
        : mockConnexCreate(client, { id: 'scl_created' });
    const confirm = vi.spyOn(client.input, 'confirm');
    argv(
      ...(path === 'managed'
        ? []
        : ['--data', '{"clientId":"id","clientSecret":"secret"}'])
    );
    if (path === 'data-only') {
      client.setArgv(
        'connect',
        'create',
        'provider',
        '--name',
        'events',
        '--triggers',
        '--yes',
        '--data',
        '{"clientId":"id","clientSecret":"secret"}'
      );
    }
    const result = connect(client);
    await expect(client.stderr).toOutput('Auth Token:');
    expect(created.body).toBeUndefined();
    client.stdin.write('verification-secret\n');
    await expect(client.stderr).toOutput(
      'Have you set up triggers in your Provider settings?'
    );
    expect(created.body).toBeDefined();
    const transcript = stripAnsi(client.stderr.getFullOutput());
    expect(transcript).toContain('Connector scl_created has been created');
    expect(transcript).not.toContain('> Connector scl_created');
    expect(transcript).not.toContain('Configure webhooks');
    expect(transcript).not.toContain('Trigger URL\n');
    expect(transcript).toContain(
      '1. Open the provider console (https://example.com/settings).'
    );
    expect(transcript).toContain(
      '2. Paste the trigger URL and save your changes.'
    );
    expect(transcript).not.toContain('\\n');
    expect(transcript).toContain(
      '\n  https://connect.vercel.com/trigger/scl_created\n\n'
    );
    expect(transcript).not.toContain('Success!');
    expect(confirm).toHaveBeenCalledWith(
      'Have you set up triggers in your Provider settings?',
      false
    );
    client.stdin.write('y\n');
    expect(await result).toBe(0);
    expect(client.stderr.getFullOutput()).toContain('connector created');
    expect(client.stderr.getFullOutput()).toContain('Success!');
    expect(client.stderr.getFullOutput()).not.toContain('verification-secret');
    expect(created.body.triggerRegistrationInput).toBeUndefined();
  });

  it.each([
    'decline',
    'escape',
  ])('preserves the connector when users %s manual setup', async action => {
    setup(
      {
        type: 'object',
        properties: {},
        triggerUrlInstructions: manualInstructions,
      },
      manualTriggerOptions
    );
    const created = mockConnexManagedCreate(client);
    argv();
    const result = connect(client);
    await expect(client.stderr).toOutput('Have you set up triggers');
    if (action === 'escape') {
      client.stdin.emit('keypress', '', { name: 'escape' });
    } else {
      client.stdin.write('n\n');
    }
    expect(await result).toBe(action === 'escape' ? 130 : 0);
    expect(created.body).toBeDefined();
    const transcript = client.stderr.getFullOutput();
    if (action === 'escape') {
      expect(transcript).toContain('Connector scl_test123 still exists');
      expect(transcript).toContain('trigger setup is not confirmed');
      expect(transcript).not.toContain('Success!');
    } else {
      expect(transcript).toContain('Trigger setup is incomplete.');
      expect(transcript.replace(/\s+/g, ' ')).toContain(
        'continue setup from the connector in the dashboard'
      );
      expect(transcript).toContain('Success!');
      expect(transcript).toContain('connector created');
    }
  });

  it.each([
    'json',
    'format',
    'ci',
    'agent',
    'non-interactive',
    'stdin',
    'stderr',
  ])('rejects manual setup before creating a connector in %s mode', async mode => {
    setup({ type: 'object', properties: {} }, manualTriggerOptions);
    const created = mockConnexManagedCreate(client);
    const confirm = vi.spyOn(client.input, 'confirm');
    argv(
      ...(mode === 'json'
        ? ['--json']
        : mode === 'format'
          ? ['--format=json']
          : [])
    );
    if (mode === 'ci') vi.stubEnv('CI', '1');
    if (mode === 'agent' || mode === 'non-interactive')
      client.nonInteractive = true;
    if (mode === 'agent') client.isAgent = true;
    if (mode === 'stdin') client.stdin.isTTY = false;
    if (mode === 'stderr') client.stderr.isTTY = false;
    expect(await connect(client)).toBe(2);
    expect(created.body).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
    expect(client.stdout.getFullOutput()).toBe('');
    expect(client.stderr.getFullOutput()).toContain(
      'Manual webhook setup requires an interactive terminal'
    );
    if (mode === 'json' || mode === 'format') {
      expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'invalid_arguments',
      });
    }
  });

  it.each([
    { triggerRegistrationSupported: true, triggerRegistrationRequired: true },
    { triggerRegistrationSupported: undefined },
    { supportsTriggers: false },
    {
      triggerRegistrationInputSchema: {
        properties: { events: { type: 'array' } },
      },
    },
  ])('does not infer manual setup from an empty registration schema (%j)', async overrides => {
    setup(
      {
        type: 'object',
        properties: {},
      },
      { ...manualTriggerOptions, ...overrides }
    );
    const created = mockConnexManagedCreate(client);
    const confirm = vi.spyOn(client.input, 'confirm');
    argv();
    expect(await connect(client)).toBe(0);
    expect(created.body).toBeDefined();
    expect(confirm).not.toHaveBeenCalled();
    expect(client.stderr.getFullOutput()).not.toContain('Configure webhooks');
  });

  it('shows explicit instructions without a registration schema', async () => {
    setup({
      type: 'object',
      properties: {},
      triggerUrlInstructions: manualInstructions,
    });
    mockConnexManagedCreate(client);
    const confirm = vi.spyOn(client.input, 'confirm').mockResolvedValue(true);
    argv();
    expect(await connect(client)).toBe(0);
    expect(confirm).toHaveBeenCalled();
    expect(client.stderr.getFullOutput()).toContain('provider console');
  });

  it('retrieves Notion post-creation tokens before confirming API-key setup', async () => {
    const triggerType = {
      supportsTriggers: true,
      triggerRegistrationSupported: false,
      triggerPostCreationInputSchema: postCreationSchema,
      triggerVerificationInputSchema: {
        type: 'object',
        properties: {},
        triggerUrlInstructions: manualInstructions,
      },
    };
    useConnexServices(client, {
      notion: {
        ...notionServiceInfo,
        connectionMethods: notionServiceInfo.connectionMethods.map(method => ({
          ...method,
          type: { ...method.type, ...triggerType },
        })),
      },
    });
    mockConnexCreate(client, { id: 'scl_created' });
    let polls = 0;
    client.scenario.get(
      '/v1/connect/connectors/scl_created/trigger-post-creation',
      (req, res) => {
        expect(req.query.teamId).toBe(client.config.currentTeam);
        polls++;
        res.json({
          fields: [
            {
              name: 'verificationToken',
              status: polls === 1 ? 'pending' : 'available',
              ...(polls > 1 ? { value: 'notion-secret' } : {}),
            },
            { name: 'undeclared', status: 'available', value: 'hidden-secret' },
          ],
        });
      }
    );
    client.setArgv(
      'connect',
      'create',
      'notion',
      '--name',
      'notion-test',
      '--connection-method',
      'api-key',
      '--data',
      '{"values":[{"value":"api-secret"}]}',
      '--triggers'
    );
    const result = connect(client);
    await expect(client.stderr).toOutput(
      'Have you set up triggers in your Notion settings?'
    );
    expect(polls).toBe(2);
    expect(stripAnsi(client.stdout.getFullOutput())).toBe(
      '  Verification Token: notion-secret\n'
    );
    const transcript = client.stderr.getFullOutput();
    expect(transcript).not.toContain('notion-secret');
    expect(transcript).not.toContain('hidden-secret');
    expect(transcript).not.toContain('api-secret');
    expect(transcript).not.toContain('Success!');
    client.stdin.write('y\n');
    expect(await result).toBe(0);
    expect(client.stderr.getFullOutput()).toContain('Success!');
  });

  it.each([
    'json',
    'ci',
  ])('rejects post-creation token setup before mutation in %s mode', async mode => {
    setup(
      { type: 'object', properties: {} },
      { triggerPostCreationInputSchema: postCreationSchema }
    );
    const created = mockConnexManagedCreate(client);
    argv(...(mode === 'json' ? ['--json'] : []));
    if (mode === 'ci') vi.stubEnv('CI', '1');
    expect(await connect(client)).toBe(2);
    expect(created.body).toBeUndefined();
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('keeps the token unformatted when stdout is redirected', async () => {
    client.stdout.isTTY = false;
    vi.spyOn(client, 'fetch').mockResolvedValue({
      fields: [
        { name: 'verificationToken', status: 'available', value: 'copy-token' },
      ],
    });
    vi.spyOn(client.input, 'confirm').mockResolvedValue(true);
    try {
      expect(
        await completeTriggerSetup(
          client,
          'scl_created',
          manualInstructions,
          'Notion',
          postCreationSchema
        )
      ).toBe(0);
      expect(client.stdout.getFullOutput()).toBe('copy-token\n');
      expect(client.stderr.getFullOutput()).not.toContain('copy-token');
    } finally {
      client.stdout.isTTY = true;
    }
  });

  it.each([
    {
      fields: [
        {
          name: 'verificationToken',
          status: 'available',
          value: '\u001b[31msecret',
        },
      ],
    },
    { fields: [{ name: 'verificationToken', status: 'available', value: 42 }] },
    { invalid: 'secret' },
    new Error('secret'),
  ])('does not reveal invalid values or response errors: %j', async response => {
    const fetch = vi.spyOn(client, 'fetch');
    if (response instanceof Error) fetch.mockRejectedValue(response);
    else fetch.mockResolvedValue(response);
    const confirm = vi.spyOn(client.input, 'confirm');
    expect(
      await completeTriggerSetup(
        client,
        'scl_created',
        manualInstructions,
        'Notion',
        postCreationSchema
      )
    ).toBe(1);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(client.stderr.getFullOutput()).not.toContain('secret');
    expect(client.stderr.getFullOutput()).toContain('still exists');
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each([
    'SIGINT',
    'SIGTERM',
    'SIGHUP',
  ] as const)('stops polling and removes handlers on %s', async signal => {
    const listeners = process.listenerCount(signal);
    vi.spyOn(client, 'fetch').mockImplementation(async () => {
      process.emit(signal);
      return { fields: [{ name: 'verificationToken', status: 'pending' }] };
    });
    expect(
      await completeTriggerSetup(
        client,
        'scl_created',
        manualInstructions,
        'Notion',
        postCreationSchema
      )
    ).toBe({ SIGINT: 130, SIGTERM: 143, SIGHUP: 129 }[signal]);
    expect(process.listenerCount(signal)).toBe(listeners);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(client.stderr.getFullOutput()).toContain('still exists');
  });

  it('times out without deleting the connector or confirming setup', async () => {
    vi.useFakeTimers();
    vi.spyOn(client, 'fetch').mockResolvedValue({
      fields: [{ name: 'verificationToken', status: 'pending' }],
    });
    const confirm = vi.spyOn(client.input, 'confirm');
    const result = completeTriggerSetup(
      client,
      'scl_created',
      manualInstructions,
      'Notion',
      postCreationSchema
    );
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(await result).toBe(1);
    expect(client.stderr.getFullOutput()).toContain('Timed out');
    expect(client.stderr.getFullOutput()).toContain('still exists');
    expect(confirm).not.toHaveBeenCalled();
  });

  it('shows generic instructions when provider instructions are absent', async () => {
    setup({ type: 'object', properties: {} }, manualTriggerOptions);
    mockConnexManagedCreate(client);
    argv();
    const result = connect(client);
    await expect(client.stderr).toOutput('Have you set up triggers');
    expect(client.stderr.getFullOutput()).toContain(
      'Set the trigger URL below as the webhook endpoint in your Provider settings.'
    );
    client.stdin.write('y\n');
    expect(await result).toBe(0);
  });

  it.each([
    ['\u001b[2JTwilio\u001b[31m', 'Twilio'],
    ['\u001b]52;c;c2VjcmV0\u0007Twilio', 'Twilio'],
    ['Twi\u202elio\u200b\u0007', 'Twilio'],
    ['Twilio\nInjected', 'Twilio\\nInjected'],
  ])('sanitizes remote service names in manual setup: %j', async (serviceName, safeName) => {
    const confirm = vi.spyOn(client.input, 'confirm').mockResolvedValue(false);
    const print = vi.spyOn(output, 'print');
    expect(
      await completeTriggerSetup(
        client,
        'scl_created',
        'Configure the URL.',
        serviceName
      )
    ).toBe(0);
    // Inspect raw output: stripping ANSI here would conceal the vulnerability.
    const transcript = print.mock.calls.map(([text]) => text).join('');
    expect(transcript).not.toMatch(/[\u001b\u0007\u202e\u200b]/);
    const prose = transcript.replace(/\s+/g, ' ');
    expect(prose).toContain(`Trigger setup is still required in ${safeName}.`);
    expect(prose).toContain(`enable triggers in your ${safeName} settings.`);
    expect(confirm).toHaveBeenCalledWith(
      `Have you set up triggers in your ${safeName} settings?`,
      false
    );
  });

  it.each([
    40, 80, 120,
  ])('wraps manual setup prose at %s columns with hanging indents and an intact URL', async columns => {
    vi.spyOn(client.stderr, 'columns', 'get').mockReturnValue(columns);
    vi.spyOn(client.input, 'confirm').mockResolvedValue(true);
    const print = vi.spyOn(output, 'print');
    const instructions =
      'Configure the webhook in your Twilio settings. For messaging and voice, follow these steps:\n\n1. Open Messaging configuration for messages, or Voice and emergency address for voice calls.';
    expect(
      await completeTriggerSetup(client, 'scl_created', instructions, 'Twilio')
    ).toBe(0);
    const transcript = stripAnsi(
      print.mock.calls.map(([text]) => text).join('')
    );
    const triggerUrl = 'https://connect.vercel.com/trigger/scl_created';
    expect(transcript).toContain(`\n\n  ${triggerUrl}\n\n`);
    expect(transcript).toContain('steps:\n  1. Open');
    expect(transcript.replace(/\s+/g, ' ')).toContain(
      instructions.replace(/\s+/g, ' ')
    );
    let inStep = false;
    for (const line of transcript.split('\n')) {
      if (!line) {
        inStep = false;
        continue;
      }
      const startsStep = line.startsWith('  1. ');
      expect(line.startsWith(inStep && !startsStep ? '     ' : '  ')).toBe(
        true
      );
      if (startsStep) inStep = true;
      if (line.trim() !== triggerUrl)
        expect(line.length).toBeLessThanOrEqual(columns);
    }
  });
});
