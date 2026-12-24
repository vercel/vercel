import { beforeEach, expect, it, vi } from 'vitest';
import type Client from '../../../../src/util/client';
import { prepareResources } from '../../../../src/commands/templates/resources';
import { template } from './fixture';
import { deploymentConfigSchema } from '../../../../src/commands/templates/config';

const mocks = vi.hoisted(() => ({
  integration: vi.fn(),
  installations: vi.fn(),
  plans: vi.fn(),
  resource: vi.fn(),
}));
vi.mock('../../../../src/util/integration/fetch-integration', () => ({
  fetchIntegration: mocks.integration,
}));
vi.mock('../../../../src/util/integration/fetch-installations', () => ({
  fetchInstallations: mocks.installations,
}));
vi.mock('../../../../src/util/integration/fetch-billing-plans', () => ({
  fetchBillingPlans: mocks.plans,
}));
vi.mock('../../../../src/util/integration-resource/get-resource', () => ({
  getResource: mocks.resource,
}));
vi.mock('../../../../src/output-manager', () => ({
  default: {
    log: vi.fn(),
    print: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    spinner: vi.fn(),
    stopSpinner: vi.fn(),
  },
}));

const client = { nonInteractive: true, stdin: { isTTY: false } } as Client;
const manifest = {
  ...template.manifest,
  resources: [
    {
      key: 'database',
      integration: 'neon',
      product: 'postgres',
      optional: false,
      allowExisting: true,
    },
  ],
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.integration.mockResolvedValue({
    id: 'integration',
    slug: 'neon',
    products: [
      {
        id: 'product',
        slug: 'postgres',
        metadataSchema: {
          type: 'object',
          properties: { region: { type: 'string', 'ui:control': 'input' } },
          required: ['region'],
        },
      },
    ],
  });
  mocks.installations.mockResolvedValue([
    { id: 'installation', ownerId: 'team', installationType: 'marketplace' },
  ]);
  mocks.plans.mockResolvedValue({
    plans: [{ id: 'free', name: 'Free', disabled: false }],
  });
});
it('returns missing installation prerequisites without prompting or provisioning', async () => {
  mocks.installations.mockResolvedValue([]);
  await expect(
    prepareResources(client, 'team', manifest, deploymentConfigSchema.parse({}))
  ).rejects.toMatchObject({ reason: 'integration_setup_required' });
  expect(mocks.plans).not.toHaveBeenCalled();
});
it('requires an explicit plan and required metadata for unattended provisioning', async () => {
  await expect(
    prepareResources(client, 'team', manifest, deploymentConfigSchema.parse({}))
  ).rejects.toMatchObject({ reason: 'missing_resource_metadata' });
  await expect(
    prepareResources(
      client,
      'team',
      manifest,
      deploymentConfigSchema.parse({
        resources: { database: { metadata: { region: 'iad1' } } },
      })
    )
  ).rejects.toMatchObject({ reason: 'missing_requirements' });
  const result = await prepareResources(
    client,
    'team',
    manifest,
    deploymentConfigSchema.parse({
      resources: { database: { metadata: { region: 'iad1' }, plan: 'free' } },
    })
  );
  expect(result[0]).toMatchObject({
    installationId: 'installation',
    plan: 'free',
    metadata: { region: 'iad1' },
    projects: ['starter'],
  });
});
it('checks existing resource ownership and product before reuse', async () => {
  mocks.resource.mockResolvedValue({
    id: 'store',
    type: 'integration',
    product: { slug: 'other', integrationConfigurationId: 'installation' },
  });
  await expect(
    prepareResources(
      client,
      'team',
      manifest,
      deploymentConfigSchema.parse({
        resources: { database: { existingId: 'store' } },
      })
    )
  ).rejects.toMatchObject({ reason: 'invalid_resource' });
});
it('skips optional resources unless selected', async () => {
  expect(
    await prepareResources(
      client,
      'team',
      {
        ...manifest,
        resources: [{ ...manifest.resources[0], optional: true }],
      },
      deploymentConfigSchema.parse({})
    )
  ).toEqual([]);
  expect(mocks.integration).not.toHaveBeenCalled();
});

it('skips a disabled optional resource even when it names an existing resource', async () => {
  expect(
    await prepareResources(
      client,
      'team',
      {
        ...manifest,
        resources: [{ ...manifest.resources[0], optional: true }],
      },
      deploymentConfigSchema.parse({
        resources: { database: { enabled: false, existingId: 'store' } },
      })
    )
  ).toEqual([]);
  expect(mocks.integration).not.toHaveBeenCalled();
  expect(mocks.resource).not.toHaveBeenCalled();
});

it('uses an optional resource selected by existingId alone', async () => {
  mocks.resource.mockResolvedValue({
    id: 'store',
    type: 'integration',
    product: { slug: 'postgres', integrationConfigurationId: 'installation' },
  });
  const result = await prepareResources(
    client,
    'team',
    {
      ...manifest,
      resources: [{ ...manifest.resources[0], optional: true }],
    },
    deploymentConfigSchema.parse({
      resources: { database: { existingId: 'store' } },
    })
  );
  expect(result).toMatchObject([{ key: 'database', existingId: 'store' }]);
});

it.each([
  { enabled: false },
  { enabled: false, existingId: 'store' },
])('rejects disabling a required resource: %j', async input => {
  await expect(
    prepareResources(
      client,
      'team',
      manifest,
      deploymentConfigSchema.parse({ resources: { database: input } })
    )
  ).rejects.toMatchObject({
    reason: 'required_resource',
    data: { key: 'database' },
  });
  expect(mocks.resource).not.toHaveBeenCalled();
});

it('reuses a recorded resource without revisiting provisioning metadata or retired plans', async () => {
  mocks.plans.mockRejectedValue(new Error('retired plan'));
  mocks.resource.mockResolvedValue({
    id: 'store',
    type: 'integration',
    product: { slug: 'postgres', integrationConfigurationId: 'installation' },
  });
  const result = await prepareResources(
    client,
    'team',
    {
      ...manifest,
      resources: [{ ...manifest.resources[0], allowExisting: false }],
    },
    deploymentConfigSchema.parse({}),
    { database: 'store' }
  );
  expect(result[0]).toMatchObject({ existingId: 'store' });
  expect(mocks.plans).not.toHaveBeenCalled();
});

it('sanitizes Marketplace choices and retains only public schema selections', async () => {
  const interactive = {
    nonInteractive: false,
    isAgent: true,
    stdin: { isTTY: true },
    input: {
      text: vi
        .fn()
        .mockResolvedValueOnce('iad1')
        .mockResolvedValueOnce('private-free-text'),
      password: vi.fn().mockResolvedValue('secret-password'),
      select: vi
        .fn()
        .mockResolvedValueOnce('postgres')
        .mockResolvedValueOnce('free'),
    },
  } as unknown as Client;
  mocks.integration.mockResolvedValue({
    id: 'integration',
    slug: 'neon',
    products: [
      {
        id: 'product',
        slug: 'postgres',
        name: '\x1b[31mPostgres\x1b[0m\u202e',
        metadataSchema: {
          type: 'object',
          required: ['region', 'label', 'password'],
          properties: {
            region: { type: 'string', 'ui:control': 'vercel-region' },
            label: { type: 'string', 'ui:control': 'input' },
            password: { type: 'string', 'ui:control': 'password' },
          },
        },
      },
      { id: 'other', slug: 'other', name: 'Other' },
    ],
  });
  mocks.plans.mockResolvedValue({
    plans: [
      {
        id: 'free',
        name: '\x1b[31mFree\x1b[0m',
        description: 'Plan\n\u202e',
        disabled: false,
      },
    ],
  });
  const resources = await prepareResources(
    interactive,
    'team',
    {
      ...manifest,
      resources: [{ ...manifest.resources[0], product: undefined }],
    },
    deploymentConfigSchema.parse({})
  );
  expect(resources[0].metadata).toEqual({
    region: 'iad1',
    label: 'private-free-text',
    password: 'secret-password',
  });
  expect(resources[0].journalMetadata).toEqual({ region: 'iad1' });
  expect(interactive.input.password).toHaveBeenCalledOnce();
  const choices = vi.mocked(interactive.input.select).mock.calls;
  expect(choices[0][0].choices).toMatchObject([
    { name: 'Postgres', value: 'postgres' },
    { name: 'Other' },
  ]);
  expect(choices[1][0].choices).toMatchObject([
    { name: 'Free — Plan\\n', value: 'free' },
  ]);
});
