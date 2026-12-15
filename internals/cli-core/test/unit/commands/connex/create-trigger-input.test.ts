import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import {
  mockConnexCreate,
  mockConnexManagedCreate,
  useConnexServices,
} from '../../../mocks/connex';
import connect from '../../../../src/commands/connex';
import { TelemetryEventStore } from '../../../../src/util/telemetry';
import { ConnexTelemetryClient } from '../../../../src/util/telemetry/commands/connex';
import {
  describeTriggerInput,
  readTriggerInput,
  validateTriggerInput,
  MAX_TRIGGER_INPUT_BYTES,
  TRIGGER_INPUT_TIMEOUT_MS,
} from '../../../../src/util/connex/trigger-input';

const type = {
  type: 'oauth',
  supportsTriggers: true,
  triggerRegistrationSupported: true,
  triggerRegistrationRequired: true,
  triggerVerificationInputSchema: {
    type: 'object',
    required: ['authToken'],
    additionalProperties: false,
    properties: {
      authToken: {
        type: 'string',
        minLength: 3,
        encrypted: true,
        description: 'Find your auth token in the service console.',
      },
    },
  },
  triggerRegistrationInputSchema: {
    type: 'object',
    required: ['events'],
    additionalProperties: false,
    properties: {
      events: {
        type: 'array',
        minItems: 1,
        items: { type: 'string' },
        options: [{ value: 'email.received', label: 'Email received' }],
      },
      description: { type: 'string' },
    },
  },
};
const input = {
  verification: { authToken: 'private-token' },
  registration: { events: ['email.received'] },
};

function setup(overrides: Record<string, unknown> = {}) {
  const resolved = { ...type, ...overrides };
  return useConnexServices(client, {
    provider: {
      name: 'Provider',
      types: [resolved],
      connectionMethods: [
        {
          connectionMethod: 'oauth',
          label: 'OAuth',
          type: resolved,
          create: { managed: true, manual: true },
        },
        {
          connectionMethod: 'other',
          label: 'Other',
          type: { type: 'oauth', supportsTriggers: false },
          create: { managed: true, manual: true },
        },
      ],
    },
  });
}

function argv(value: string, ...extra: string[]) {
  client.setArgv(
    'connect',
    'create',
    'provider',
    '--connection-method',
    'oauth',
    '--name',
    'test',
    '--triggers',
    '--trigger-input',
    value,
    ...extra
  );
}

describe('trigger input discovery and validation', () => {
  beforeEach(() => {
    client.reset();
    useUser();
    client.config.currentTeam = useTeam().id;
    vi.stubEnv('CI', '');
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('explains required and optional fields, choices, and a secret-safe example', async () => {
    setup({ triggerRegistrationRequired: false });
    client.setArgv(
      'connect',
      'create',
      'provider',
      '--connection-method',
      'oauth',
      '--help'
    );
    expect(await connect(client)).toBe(0);
    const out = client.stdout.getFullOutput();
    expect(out).toContain('verification.authToken: string, required, secret');
    expect(out).toContain('registration: object, optional');
    expect(out).toContain('registration.events: array, required');
    expect(out).toContain('registration.description: string, optional');
    expect(out).toContain('email.received');
    expect(out).toContain('"authToken": "<SECRET>"');
    expect(out).toContain('--trigger-input @triggers.json');
    expect(out).toContain('Omit registration for manual setup');
    expect(out).not.toContain('other  Other');
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it.each([
    40, 80, 120,
  ])('unwraps trigger description metadata in human help at %i columns', async columns => {
    vi.spyOn(client.stdout, 'columns', 'get').mockReturnValue(columns);
    const instructions =
      'Connect automatically creates and removes the Resend webhook. Your Resend API key must have "Full access" permissions. "Sending access" is insufficient.';
    setup({
      triggerVerificationInputSchema: {
        ...type.triggerVerificationInputSchema,
        description: JSON.stringify({
          triggerUrlInstructions: `\u001b[31m${instructions}\u001b[0m`,
        }),
        properties: {
          authToken: {
            ...type.triggerVerificationInputSchema.properties.authToken,
            description: JSON.stringify({
              description: 'Find your **auth token** in the service console.',
              encrypted: true,
            }),
          },
        },
      },
    });
    client.setArgv('connect', 'create', 'provider', '--help');
    expect(await connect(client)).toBe(0);
    const out = client.stdout.getFullOutput();
    expect(out.replace(/\s+/g, ' ')).toContain(instructions);
    expect(out.replace(/\s+/g, ' ')).toContain(
      'Find your auth token in the service console.'
    );
    expect(out).not.toContain('triggerUrlInstructions');
    expect(out).not.toContain('\\"Full access\\"');
    expect(out).not.toContain('"encrypted"');
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it('preserves description metadata in JSON help', async () => {
    const description = JSON.stringify({
      triggerUrlInstructions: 'Use "Full access" permissions.',
    });
    setup({
      triggerVerificationInputSchema: {
        ...type.triggerVerificationInputSchema,
        description,
      },
    });
    client.setArgv('connect', 'create', 'provider', '--help', '--json');
    expect(await connect(client)).toBe(0);
    const doc = JSON.parse(client.stdout.getFullOutput());
    expect(
      doc.connectionMethods[0].triggerInput.schema.properties.verification
        .description
    ).toBe(description);
  });

  it.each([
    '--json',
    '--format=json',
  ])('exposes the same schema as validation in %s help', async format => {
    setup();
    client.setArgv(
      'connect',
      'create',
      'provider',
      '--connection-method',
      'oauth',
      '--help',
      format,
      '--trigger-input',
      '@does-not-exist'
    );
    const prompt = vi.spyOn(client.input, 'text');
    expect(await connect(client)).toBe(0);
    const doc = JSON.parse(client.stdout.getFullOutput());
    expect(doc.connectionMethods).toHaveLength(1);
    expect(doc.connectionMethods[0].triggerInput).toEqual(
      describeTriggerInput(type)
    );
    expect(doc.options).toContainEqual(
      expect.objectContaining({ name: 'trigger-input' })
    );
    expect(prompt).not.toHaveBeenCalled();
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it.each([
    false,
    true,
  ])('retains offline help with an explicit schema-unavailable result (json: %s)', async json => {
    vi.spyOn(client, 'fetch').mockRejectedValue(
      new Error('private-remote-error')
    );
    client.setArgv(
      'connect',
      'create',
      'provider',
      '--help',
      ...(json ? ['--json'] : [])
    );
    expect(await connect(client)).toBe(0);
    const out = client.stdout.getFullOutput();
    if (json) {
      expect(JSON.parse(out)).toMatchObject({
        serviceSchemaStatus: 'unavailable',
        connectionMethods: [],
      });
    } else expect(out).toContain('Create a new connector');
    expect(out).toContain('schema is unavailable');
    expect(out + client.stderr.getFullOutput()).not.toContain(
      'private-remote-error'
    );
  });

  it('prints static JSON help without making requests', async () => {
    const fetch = vi.spyOn(client, 'fetch');
    client.setArgv('connect', 'create', '--help', '--json');
    expect(await connect(client)).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      service: null,
      triggerInputConstraints: {
        manualSetupRequiresInteractiveTerminal: true,
        manualSetupUnavailableWith: expect.arrayContaining([
          '--json',
          'piped stdin',
        ]),
      },
      connectionMethods: [],
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('loads service help without selecting a team in agent mode', async () => {
    setup();
    client.config.currentTeam = undefined;
    client.nonInteractive = true;
    client.isAgent = true;
    const fetch = vi.spyOn(client, 'fetch');
    const chooseTeam = vi.spyOn(client, 'chooseTeam');
    client.setArgv('connect', 'create', 'provider', '--help', '--json');
    expect(await connect(client)).toBe(0);
    expect(chooseTeam).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining('/services/provider'),
      expect.objectContaining({
        useCurrentTeam: false,
        retry: { retries: 0 },
        signal: expect.any(AbortSignal),
      })
    );
    expect(JSON.parse(client.stdout.getFullOutput()).serviceSchemaStatus).toBe(
      'available'
    );
  });

  it.each([
    'managed',
    'manual',
    'data-only',
  ])('sends separately validated payloads on the %s path without prompts', async path => {
    setup();
    client.nonInteractive = true;
    const created =
      path === 'managed'
        ? mockConnexManagedCreate(client)
        : mockConnexCreate(client);
    const prompt = vi.spyOn(client.input, 'text');
    const select = vi.spyOn(client.input, 'select');
    argv(
      JSON.stringify(input),
      '--json',
      ...(path === 'managed' ? [] : ['--data', '{"clientId":"id"}'])
    );
    if (path === 'data-only')
      client.setArgv(
        'connect',
        'create',
        'provider',
        '--name',
        'test',
        '--data',
        '{"clientId":"id"}',
        '--connector-type',
        'oauth',
        '--triggers',
        '--trigger-input',
        JSON.stringify(input),
        '--json'
      );
    expect(await connect(client)).toBe(0);
    expect(created.body.triggerVerificationInput).toEqual(input.verification);
    expect(created.body.triggerRegistrationInput).toEqual(input.registration);
    expect(prompt).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
    expect(
      client.stdout.getFullOutput() + client.stderr.getFullOutput()
    ).not.toContain('private-token');
    expect(JSON.parse(client.stdout.getFullOutput()).id).toBeDefined();
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it.each([
    [{ registration: input.registration }, 'verification'],
    [
      { verification: {}, registration: input.registration },
      'verification.authToken',
    ],
    [
      { verification: { authToken: 123 }, registration: input.registration },
      'verification.authToken',
    ],
    [{ verification: input.verification }, 'registration'],
    [{ ...input, registration: { events: [] } }, 'registration.events'],
    [
      { ...input, registration: { events: ['private-wrong-event'] } },
      'registration.events',
    ],
    [{ ...input, private_unknown_key: 'private-value' }, 'trigger-input'],
  ])('rejects invalid fields before creation without echoing secrets: %j', async (value, field) => {
    setup();
    const created = mockConnexManagedCreate(client);
    argv(JSON.stringify(value), '--json');
    expect(await connect(client)).toBe(2);
    expect(created.body).toBeUndefined();
    const stderr = client.stderr.getFullOutput();
    expect(stderr).not.toContain('private');
    const error = JSON.parse(stderr);
    expect(error.data.issues).toContainEqual(
      expect.objectContaining({ field })
    );
    expect(error.message).toContain('vercel connect create provider --help');
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('keeps human validation errors actionable without printing secret values or unknown keys', async () => {
    setup();
    argv(
      JSON.stringify({
        verification: { authToken: false, secret_unknown_key: 'private' },
        registration: {},
      })
    );
    expect(await connect(client)).toBe(2);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('verification.authToken: invalid_value');
    expect(stderr).toContain('registration.events: required');
    expect(stderr).not.toContain('secret_unknown_key');
    expect(stderr).not.toContain('private');
  });

  it.each([
    '@-',
    '-',
  ])('reads piped input from %s without prompts', async source => {
    setup();
    const created = mockConnexManagedCreate(client);
    client.stdin.isTTY = false;
    client.stdin.end(JSON.stringify(input));
    argv(source, '--json');
    expect(await connect(client)).toBe(0);
    expect(created.body.triggerRegistrationInput).toEqual(input.registration);
  });

  it('reads a file relative to cwd', async () => {
    setup();
    mockConnexManagedCreate(client);
    client.cwd = setupTmpDir();
    await writeFile(join(client.cwd, 'trigger.json'), JSON.stringify(input));
    argv('@trigger.json', '--json');
    expect(await connect(client)).toBe(0);
  });

  it('does not expose stream errors while reading secret input', async () => {
    client.stdin.isTTY = false;
    const result = readTriggerInput(client, '@-');
    client.stdin.destroy(new Error('private-stream-error'));
    await expect(result).rejects.toThrow(
      'Could not read --trigger-input from stdin.'
    );
  });

  it.each([
    '{private-invalid-json',
    'null',
    '[]',
    '@',
    '@missing-input-file',
  ])('rejects invalid local input without requests or leaked text', async value => {
    const fetch = vi.spyOn(client, 'fetch');
    argv(value, '--json');
    expect(await connect(client)).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(JSON.parse(client.stderr.getFullOutput()).reason).toBe(
      'invalid_arguments'
    );
    if (value !== '@')
      expect(client.stderr.getFullOutput()).not.toContain(value);
  });

  it('rejects two stdin consumers before reading or requesting', async () => {
    const fetch = vi.spyOn(client, 'fetch');
    argv('@-', '--data', '@-', '--json');
    expect(await connect(client)).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(JSON.parse(client.stderr.getFullOutput()).message).toContain(
      'cannot both read stdin'
    );
  });

  it('rejects input without --triggers', async () => {
    const fetch = vi.spyOn(client, 'fetch');
    client.setArgv(
      'connect',
      'create',
      'provider',
      '--trigger-input',
      '{}',
      '--json'
    );
    expect(await connect(client)).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('allows optional registration to be explicitly requested without a choice prompt', async () => {
    setup({ triggerRegistrationRequired: false });
    const created = mockConnexManagedCreate(client);
    argv(JSON.stringify(input), '--json');
    expect(await connect(client)).toBe(0);
    expect(created.body.triggerRegistrationInput).toEqual(input.registration);
  });

  it('does not treat missing optional registration as automatic registration', async () => {
    setup({ triggerRegistrationRequired: false });
    const created = mockConnexManagedCreate(client);
    argv(JSON.stringify({ verification: input.verification }), '--json');
    expect(await connect(client)).toBe(2);
    expect(created.body).toBeUndefined();
    expect(client.stderr.getFullOutput()).toContain(
      'Manual webhook setup requires'
    );
  });

  it('uses the same schema for offline validation as for discovery', () => {
    const contract = describeTriggerInput(type);
    expect(contract.status).toBe('available');
    if (contract.status !== 'available') throw new Error('Missing test schema');
    expect(validateTriggerInput(input, contract.schema)).toEqual([]);
    expect(contract.schema.required).toEqual(['verification', 'registration']);
  });

  it('rejects unknown event choices from API options before creating a connector', async () => {
    setup();
    const created = mockConnexManagedCreate(client);
    argv(
      JSON.stringify({
        ...input,
        registration: { events: ['private-invalid-event'] },
      }),
      '--json'
    );
    expect(await connect(client)).toBe(2);
    expect(created.body).toBeUndefined();
    const stderr = client.stderr.getFullOutput();
    expect(stderr).not.toContain('private-invalid-event');
    expect(JSON.parse(stderr).data.issues).toContainEqual({
      field: 'registration.events',
      reason: 'invalid_value',
    });
  });

  it('redacts trigger input in telemetry', () => {
    const store = new TelemetryEventStore({
      isDebug: true,
      config: { enabled: true },
    });
    new ConnexTelemetryClient({ opts: { store } }).trackCliOptionTriggerInput(
      JSON.stringify(input)
    );
    expect(JSON.stringify(store.readonlyEvents)).not.toContain('private-token');
    expect(store.readonlyEvents).toContainEqual(
      expect.objectContaining({ value: '[REDACTED]' })
    );
  });

  it('does not read a TTY as credential stdin', async () => {
    const fetch = vi.spyOn(client, 'fetch');
    client.stdin.isTTY = true;
    argv('@-', '--json');
    expect(await connect(client)).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(JSON.parse(client.stderr.getFullOutput()).message).toContain(
      'Pipe JSON'
    );
  });

  it.each([
    'inline',
    'file',
    'stdin',
  ])('rejects oversized %s input without exposing it', async source => {
    const raw = JSON.stringify({ secret: 'x'.repeat(MAX_TRIGGER_INPUT_BYTES) });
    let argument = raw;
    if (source === 'file') {
      client.cwd = await setupTmpDir();
      await writeFile(join(client.cwd, 'large-trigger.json'), raw);
      argument = '@large-trigger.json';
    } else if (source === 'stdin') {
      client.stdin.isTTY = false;
      client.stdin.end(raw);
      argument = '@-';
    }
    await expect(readTriggerInput(client, argument)).rejects.toThrow(
      '--trigger-input must not exceed 1 MiB.'
    );
  });

  it('times out stdin that never closes and releases the stream', async () => {
    vi.useFakeTimers();
    const stdin = new PassThrough();
    const inputClient = Object.assign(Object.create(client), { stdin });
    const result = readTriggerInput(inputClient, '@-');
    const rejected = expect(result).rejects.toThrow(
      'Timed out reading --trigger-input after 30 seconds.'
    );
    stdin.write('{"secret":"private"}');
    await vi.advanceTimersByTimeAsync(TRIGGER_INPUT_TIMEOUT_MS);
    await rejected;
    expect(stdin.destroyed).toBe(true);
  });

  it.each([
    'interactive',
    'ci',
    'agent',
    'non-interactive',
    'json',
  ])('does not prompt for fully supplied trigger input in %s mode', async mode => {
    setup();
    mockConnexManagedCreate(client);
    if (mode === 'ci') vi.stubEnv('CI', 'true');
    client.isAgent = mode === 'agent';
    client.nonInteractive = mode === 'non-interactive';
    const prompt = vi.spyOn(client.input, 'text');
    const select = vi.spyOn(client.input, 'select');
    argv(JSON.stringify(input), ...(mode === 'json' ? ['--json'] : []));
    expect(await connect(client)).toBe(0);
    expect(prompt).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
    expect(client.stderr.getFullOutput()).not.toContain('private-token');
  });

  it('accepts required zero-field registration explicitly', async () => {
    setup({
      triggerVerificationInputSchema: { type: 'object', properties: {} },
      triggerRegistrationInputSchema: { type: 'object', properties: {} },
    });
    const created = mockConnexManagedCreate(client);
    argv('{"registration":{}}', '--json');
    expect(await connect(client)).toBe(0);
    expect(created.body.triggerRegistrationInput).toEqual({});
  });

  it('omits optional registration and retains manual confirmation in a terminal', async () => {
    setup({ triggerRegistrationRequired: false });
    const created = mockConnexManagedCreate(client);
    const confirm = vi.spyOn(client.input, 'confirm').mockResolvedValue(true);
    const choice = vi.spyOn(client.input, 'select');
    argv(JSON.stringify({ verification: input.verification }));
    expect(await connect(client)).toBe(0);
    expect(created.body.triggerRegistrationInput).toBeUndefined();
    expect(confirm).toHaveBeenCalled();
    expect(choice).not.toHaveBeenCalled();
  });

  it.each([
    { supportsTriggers: false },
    { supportsTriggers: undefined },
    { triggerRegistrationInputSchema: { type: 'invalid-type' } },
    { triggerRegistrationInputSchema: undefined },
  ])('fails closed when the input schema is unavailable or unsupported (%j)', async overrides => {
    setup(overrides);
    const created = mockConnexManagedCreate(client);
    argv(JSON.stringify(input), '--json');
    expect(await connect(client)).not.toBe(0);
    expect(created.body).toBeUndefined();
    expect(JSON.parse(client.stderr.getFullOutput()).message).toContain(
      '--help'
    );
  });

  it('omits read-only fields from requirements and rejects attempts to supply them', () => {
    const contract = describeTriggerInput({
      ...type,
      triggerVerificationInputSchema: {
        type: 'object',
        required: ['generated'],
        properties: { generated: { type: 'string', readOnly: true } },
      },
    });
    if (contract.status !== 'available') throw new Error('Missing test schema');
    expect(contract.example.verification).toEqual({});
    expect(
      validateTriggerInput(
        { registration: input.registration },
        contract.schema
      )
    ).toEqual([]);
    expect(
      validateTriggerInput(
        {
          verification: { generated: 'private' },
          registration: input.registration,
        },
        contract.schema
      )
    ).toContainEqual({
      field: 'verification.generated',
      reason: 'invalid_value',
    });
  });
});
