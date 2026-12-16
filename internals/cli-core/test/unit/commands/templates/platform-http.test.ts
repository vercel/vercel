import { autoProvisionResource } from '../../../../src/util/integration/auto-provision-resource';
import { connectResourceToProject } from '../../../../src/util/integration-resource/connect-resource-to-project';
import { createDpopKey } from '../../../../src/util/dpop';
import {
  beginManagedConnector,
  createConnector,
} from '../../../../src/util/connex/create-connector';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import retry from 'async-retry';
import Client from '../../../../src/util/client';
import { client } from '../../../mocks/client';
import { createGithubRepository } from '../../../../src/commands/templates/platform';
import output from '../../../../src/output-manager';
import { createBlobStore } from '../../../../src/util/blob/create-store';
import { attachConnectorProject } from '../../../../src/util/connex/attach-project';
import { templateMutationOptions } from '../../../../src/commands/templates/platform';
import { prepareConnectors } from '../../../../src/commands/templates/connectors';
import { deploymentConfigSchema } from '../../../../src/commands/templates/config';
import { template } from './fixture';

// Keep HTTP retries real: MockClient otherwise masks missing mutation policies.
beforeEach(() => {
  vi.spyOn(client, 'fetch').mockImplementation(
    Client.prototype.fetch.bind(client)
  );
  vi.spyOn(client, 'retry').mockImplementation((fn, options) =>
    retry(fn, { retries: options?.retries ?? 3, minTimeout: 1, factor: 1 })
  );
});
afterEach(() => vi.restoreAllMocks());

it.each([
  'app',
  'user',
])('checks connector authorization with a complete %s subject', async type => {
  client.config.currentTeam = 'team_templates';
  client.authConfig.token = 'templates-test-token';
  client.authConfig.userId = 'user_templates';
  client.nonInteractive = true;
  client.scenario.get('/v1/connect/connectors/scl_template', (_req, res) => {
    res.json({
      id: 'scl_template',
      uid: 'notion/template',
      ownerId: 'team_templates',
      type: 'oauth',
      service: 'notion',
      supportedSubjectTypes: type === 'app' ? ['user', 'app'] : ['user'],
    });
  });
  let requestBody: unknown;
  client.scenario.post('/v1/connect/token-info/scl_template', (req, res) => {
    expect(req.headers.authorization).toBe('Bearer templates-test-token');
    expect(req.query.teamId).toBe('team_templates');
    requestBody = req.body;
    if (type === 'user' && req.body.subject?.id !== 'user_templates') {
      res.status(400).json({ error: { code: 'bad_request' } });
      return;
    }
    res.json({ token: { expiresAt: Date.now() + 60_000 } });
  });
  const requirement = {
    key: 'connect-0',
    type: 'oauth',
    service: 'notion',
    env: 'SERVICE_CONNECTOR',
  };
  await expect(
    prepareConnectors(
      client,
      'team_templates',
      { ...template.manifest, connectors: [requirement] },
      deploymentConfigSchema.parse({
        connectors: { 'connect-0': { id: 'scl_template' } },
      }),
      true
    )
  ).resolves.toEqual([
    { ...requirement, id: 'scl_template', uid: 'notion/template' },
  ]);
  expect(requestBody).toEqual({
    subject:
      type === 'app' ? { type: 'app' } : { type: 'user', id: 'user_templates' },
  });
});

it('does not check a user-only connector with an incomplete identity', async () => {
  client.config.currentTeam = 'team_templates';
  client.authConfig.token = 'templates-test-token';
  client.authConfig.userId = undefined;
  client.nonInteractive = true;
  client.scenario.get('/v1/connect/connectors/scl_template', (_req, res) => {
    res.json({
      id: 'scl_template',
      uid: 'notion/template',
      ownerId: 'team_templates',
      type: 'oauth',
      service: 'notion',
      supportedSubjectTypes: ['user'],
    });
  });
  let tokenChecks = 0;
  client.scenario.post('/v1/connect/token-info/scl_template', (_req, res) => {
    tokenChecks++;
    res.json({ token: { expiresAt: Date.now() + 60_000 } });
  });
  await expect(
    prepareConnectors(
      client,
      'team_templates',
      {
        ...template.manifest,
        connectors: [
          {
            key: 'connect-0',
            type: 'oauth',
            service: 'notion',
            env: 'SERVICE_CONNECTOR',
          },
        ],
      },
      deploymentConfigSchema.parse({
        connectors: { 'connect-0': { id: 'scl_template' } },
      }),
      true
    )
  ).rejects.toMatchObject({ reason: 'connect_setup_required' });
  expect(tokenChecks).toBe(0);
});

it('uses the authenticated Blob and Connect contracts for the selected team', async () => {
  client.config.currentTeam = 'team_templates';
  client.authConfig.token = 'templates-test-token';
  client.scenario.post('/v1/storage/stores/blob', (req, res) => {
    expect(req.headers.authorization).toBe('Bearer templates-test-token');
    expect(req.query.teamId).toBe('team_templates');
    expect(req.body).toEqual({
      name: 'eve-memory',
      region: 'iad1',
      access: 'private',
    });
    res.json({
      store: { id: 'store_blob', region: 'iad1', credentials: 'never-return' },
    });
  });
  client.scenario.post(
    '/v1/connect/connectors/scl_slack/projects/prj_eve',
    (req, res) => {
      expect(req.headers.authorization).toBe('Bearer templates-test-token');
      expect(req.query.teamId).toBe('team_templates');
      expect(req.body).toEqual({ environments: ['production'] });
      res.json({});
    }
  );
  const scoped = client;
  await expect(
    createBlobStore(
      scoped,
      { name: 'eve-memory', region: 'iad1', access: 'private' },
      'team_templates',
      templateMutationOptions()
    )
  ).resolves.toEqual({ id: 'store_blob', region: 'iad1' });
  await attachConnectorProject(scoped, 'scl_slack', 'prj_eve', ['production']);
});

it('does not retry ambiguous Blob creation failures', async () => {
  let requests = 0;
  client.scenario.post('/v1/storage/stores/blob', (_req, res) => {
    requests++;
    res
      .status(503)
      .json({ error: { code: 'unavailable', message: 'Unavailable' } });
  });
  await expect(
    createBlobStore(
      client,
      {
        name: 'eve-memory',
        region: 'iad1',
        access: 'private',
      },
      undefined,
      templateMutationOptions()
    )
  ).rejects.toBeDefined();
  expect(requests).toBe(1);
});

it('sends the authenticated GitHub creation contract with the selected team', async () => {
  client.config.currentTeam = 'team_templates';
  client.authConfig.token = 'templates-test-token';
  client.scenario.post('/v1/integrations/github-create-repo', (req, res) => {
    expect(req.headers.authorization).toBe('Bearer templates-test-token');
    expect(req.query.teamId).toBe('team_templates');
    expect(req.body).toEqual({ name: 'acme/site', private: true });
    res.json({ id: 42, full_name: 'acme/site', private: true });
  });
  await expect(
    createGithubRepository(client, 'acme/site', false)
  ).resolves.toEqual({ id: '42', repo: 'acme/site' });
});

it('does not retry repository creation after an ambiguous server failure', async () => {
  let requests = 0;
  client.scenario.post('/v1/integrations/github-create-repo', (_req, res) => {
    requests++;
    res
      .status(503)
      .json({ error: { code: 'unavailable', message: 'Unavailable' } });
  });
  await expect(
    createGithubRepository(client, 'acme/site', false)
  ).rejects.toBeDefined();
  expect(requests).toBe(1);
});

it('omits sensitive metadata from HTTP debug output', async () => {
  output.initialize({ debug: true });
  client.scenario.get('/test-plans', (req, res) => {
    expect(req.query.metadata).toBe('sensitive-test-value');
    res.json({ plans: [] });
  });
  try {
    await client.fetch('/test-plans?metadata=sensitive-test-value', {
      redactQuery: true,
    });
    expect(client.stderr.getFullOutput()).not.toContain('sensitive-test-value');
    expect(client.stderr.getFullOutput()).toContain('/test-plans');
  } finally {
    output.initialize({ debug: false });
  }
});

it('redacts Connect result verifiers from HTTP debug output', async () => {
  output.initialize({ debug: true });
  client.scenario.get('/v1/connect/result/secret-verifier', (_req, res) =>
    res.json({ status: 'success' })
  );
  try {
    await client.fetch('/v1/connect/result/secret-verifier', {
      redactUrl: true,
    });
    expect(client.stderr.getFullOutput()).not.toContain('secret-verifier');
    expect(client.stderr.getFullOutput()).toContain('<redacted>');
  } finally {
    output.initialize({ debug: false });
  }
});

it('shares the authenticated Connect creation contracts across providers', async () => {
  client.config.currentTeam = 'team_templates';
  client.authConfig.token = 'templates-test-token';
  client.scenario.post('/v1/connect/connectors/managed', (req, res) => {
    expect(req.headers.authorization).toBe('Bearer templates-test-token');
    expect(req.query).toMatchObject({
      teamId: 'team_templates',
      autoinstall: 'true',
    });
    expect(req.body).toMatchObject({
      service: 'notion',
      connectionMethod: 'oauth',
      request_code: expect.any(String),
    });
    res.json({ id: 'scl_oauth', uid: 'notion/app', type: 'oauth' });
  });
  client.scenario.post('/v1/connect/connectors', (req, res) => {
    expect(req.headers.authorization).toBe('Bearer templates-test-token');
    expect(req.query.teamId).toBe('team_templates');
    expect(req.body).toMatchObject({
      service: 'resend',
      connectionMethod: 'api-key',
      data: { values: [{ value: 'example-credential' }] },
    });
    res.json({ id: 'scl_key', uid: 'resend/app', type: 'api-key' });
  });
  const scoped = client;
  const managed = await beginManagedConnector(scoped, {
    service: 'notion',
    connectionMethod: 'oauth',
    name: 'template',
  });
  expect(managed.connector?.id).toBe('scl_oauth');
  expect(managed.verifier).toBeTruthy();
  expect(
    (
      await createConnector(scoped, {
        service: 'resend',
        connectionMethod: 'api-key',
        name: 'template',
        data: { values: [{ value: 'example-credential' }] },
      })
    ).id
  ).toBe('scl_key');
});

it('preserves DPoP authentication when creating a template repository', async () => {
  client.config.currentTeam = 'team_templates';
  client.authConfig = {
    token: 'templates-dpop-token',
    dpop: { key: createDpopKey() },
  };
  client.scenario.post('/v1/integrations/github-create-repo', (req, res) => {
    expect(req.headers.authorization).toBe('DPoP templates-dpop-token');
    const proof = String(req.headers.dpop).split('.')[1];
    expect(
      JSON.parse(Buffer.from(proof, 'base64url').toString())
    ).toMatchObject({
      htm: 'POST',
      htu: expect.stringContaining('/v1/integrations/github-create-repo'),
    });
    expect(req.query.teamId).toBe('team_templates');
    res.json({ id: 42, full_name: 'acme/site', private: true });
  });
  await expect(
    createGithubRepository(client, 'acme/site', false)
  ).resolves.toEqual({ id: '42', repo: 'acme/site' });
});

it.each([
  'provision',
  'connect',
])('does not retry an ambiguous Marketplace %s request', async operation => {
  const path =
    operation === 'provision'
      ? '/v1/integrations/integration/neon/marketplace/auto-provision/neon'
      : '/v1/storage/stores/store_template/connections';
  let requests = 0;
  client.scenario.post(path, (_req, res) => {
    requests++;
    res.status(503).json({ error: { code: 'unavailable' } });
  });
  const request =
    operation === 'provision'
      ? autoProvisionResource(
          client,
          'neon',
          'neon',
          'template-db',
          {},
          {},
          'free',
          'installation',
          undefined,
          templateMutationOptions()
        )
      : connectResourceToProject(
          client,
          'prj_template',
          'store_template',
          ['production'],
          templateMutationOptions()
        );
  await expect(request).rejects.toBeDefined();
  expect(requests).toBe(1);
});
