import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Client from '../../../../src/util/client';
import {
  completeConnectorSetup,
  configureConnectors,
  prepareConnectors,
  settlePendingConnectorCreation,
  type PreparedConnector,
} from '../../../../src/commands/templates/connectors';
import { deploymentConfigSchema } from '../../../../src/commands/templates/config';
import { RunJournal } from '../../../../src/commands/templates/journal';
import { template } from './fixture';
import { trackCreatedId } from '../../../../src/util/telemetry/created-id';

vi.mock('../../../../src/util/telemetry/created-id', () => ({
  trackCreatedId: vi.fn(),
}));

vi.mock('open', () => ({ default: vi.fn(async () => {}) }));
vi.mock('../../../../src/util/sleep', () => ({ default: async () => {} }));

let directory: string;
beforeEach(async () => {
  vi.mocked(trackCreatedId).mockClear();
  directory = await mkdtemp(join(tmpdir(), 'template-connectors-'));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

const requirement: PreparedConnector = {
  key: 'events',
  type: 'slack',
  env: 'CONNECTOR_ID',
  triggers: true,
  triggerPath: '/api/events',
  id: 'scl_created',
  uid: 'test-connector',
};
const state = {
  teamId: 'team',
  repo: 'acme/site',
  public: false,
  production: true,
  template,
  sourceUrl: 'https://github.com/acme/source/tree/abc',
  sourceSha: 'abc',
  configHash: 'hash',
};
const destination = { projectId: 'prj_test', path: '/api/events' };

function connector() {
  return {
    id: requirement.id,
    uid: requirement.uid,
    ownerId: 'team',
    type: 'slack',
    triggers: { enabled: true },
    triggerDestinations: [] as Array<{ projectId: string; path?: string }>,
  };
}

function mockClient(fetch: ReturnType<typeof vi.fn>) {
  return {
    fetch,
    stdin: { isTTY: false },
    nonInteractive: true,
    authConfig: { userId: 'user' },
  } as unknown as Client;
}

describe('Connect trigger recovery', () => {
  it.each([
    'disabled',
    'capacity',
  ] as const)('resumes after correcting %s triggers without repeating attachment or trigger writes', async condition => {
    const current = connector();
    if (condition === 'disabled') current.triggers.enabled = false;
    else
      current.triggerDestinations = [0, 1, 2].map(index => ({
        projectId: `prj_other_${index}`,
      }));
    const attachmentPath = `/v1/connect/connectors/${current.id}/projects/prj_test`;
    let attachmentWrites = 0;
    let triggerWrites = 0;
    const fetch = vi.fn(
      async (
        url: string,
        options?: {
          method?: string;
          body?: { destinations: typeof current.triggerDestinations };
        }
      ) => {
        if (url === attachmentPath) {
          if (options?.method === 'POST') attachmentWrites++;
          return { enabledEnvironments: ['production'] };
        }
        if (url.endsWith('/trigger-destinations')) {
          triggerWrites++;
          current.triggerDestinations = options!.body!.destinations;
          return {};
        }
        if (url === `/v1/connect/connectors/${current.id}`) return current;
        throw new Error(`Unexpected request: ${url}`);
      }
    );
    const client = mockClient(fetch);
    const journal = await RunJournal.create(directory, state);
    await expect(
      configureConnectors(
        client,
        journal,
        [requirement],
        { starter: 'prj_test' },
        true
      )
    ).rejects.toMatchObject({
      reason:
        condition === 'disabled'
          ? 'connect_setup_required'
          : 'connect_trigger_limit',
    });
    expect(attachmentWrites).toBe(1);
    expect(triggerWrites).toBe(0);
    const resumed = await RunJournal.load(directory, journal.state.id);
    expect(resumed.state.pending).toBeUndefined();
    current.triggers.enabled = true;
    current.triggerDestinations = [];
    await configureConnectors(
      client,
      resumed,
      [requirement],
      { starter: 'prj_test' },
      true
    );
    expect(attachmentWrites).toBe(1);
    expect(triggerWrites).toBe(1);
    expect(current.triggerDestinations).toEqual([destination]);
    expect(
      (await RunJournal.load(directory, journal.state.id)).state.receipts[
        'trigger:events:starter'
      ]
    ).toEqual({ id: current.id });
  });

  it('does not repeat a trigger patch when the response is lost after the remote write', async () => {
    const current = connector();
    let triggerWrites = 0;
    const fetch = vi.fn(async (url: string, options?: { method?: string }) => {
      if (url.endsWith('/projects/prj_test'))
        return { enabledEnvironments: ['production'] };
      if (
        url.endsWith('/trigger-destinations') &&
        options?.method === 'PATCH'
      ) {
        triggerWrites++;
        current.triggerDestinations = [destination];
        throw new Error('Connection lost after write');
      }
      return current;
    });
    const client = mockClient(fetch);
    const journal = await RunJournal.create(directory, state);
    await expect(
      configureConnectors(
        client,
        journal,
        [requirement],
        { starter: 'prj_test' },
        true
      )
    ).rejects.toThrow('Connection lost');
    const resumed = await RunJournal.load(directory, journal.state.id);
    await expect(
      configureConnectors(
        client,
        resumed,
        [requirement],
        { starter: 'prj_test' },
        true
      )
    ).rejects.toMatchObject({ reason: 'unknown_outcome' });
    expect(triggerWrites).toBe(1);
  });
});

describe('browser connector creation recovery', () => {
  it('records a partial browser-created connector before authorization, and reuses it on resume', async () => {
    let authorized = false;
    let creations = 0;
    const current = connector();
    const fetch = vi.fn(async (url: string, options?: { method?: string }) => {
      if (
        url.startsWith('/v1/connect/connectors/managed') &&
        options?.method === 'POST'
      ) {
        creations++;
        throw { status: 422, registerUrl: 'https://vercel.com/connect/setup' };
      }
      if (url.startsWith('/v1/connect/result/'))
        return { status: 'partial', data: { clientId: current.id } };
      if (url.startsWith('/v1/connect/token-info/')) {
        if (!authorized) throw { status: 401 };
        return { token: { expiresAt: Date.now() + 60_000 } };
      }
      if (url === `/v1/connect/connectors/${current.id}`) return current;
      throw new Error(`Unexpected request: ${url}`);
    });
    const client = mockClient(fetch);
    const journal = await RunJournal.create(directory, state);
    const plan = {
      ...requirement,
      id: undefined,
      uid: undefined,
      create: { body: { service: 'slack' }, managed: true },
    };
    await expect(
      completeConnectorSetup(client, journal, [plan], {
        id: 'team',
        slug: 'team',
      })
    ).rejects.toMatchObject({ reason: 'connect_setup_required' });
    const resumed = await RunJournal.load(directory, journal.state.id);
    expect(resumed.state.receipts['connect-create:events']).toEqual({
      id: current.id,
    });
    expect(resumed.state.pending).toBeUndefined();
    authorized = true;
    await expect(
      completeConnectorSetup(client, resumed, [plan], {
        id: 'team',
        slug: 'team',
      })
    ).resolves.toEqual([expect.objectContaining({ id: current.id })]);
    expect(creations).toBe(1);
    expect(trackCreatedId).toHaveBeenCalledExactlyOnceWith(
      client,
      'connector',
      current.id
    );
  });

  it('keeps the pending marker after a browser cancel and records the setup verifier before starting', async () => {
    let creations = 0;
    let requestCode: string | undefined;
    let polledVerifier: string | undefined;
    const fetch = vi.fn(
      async (
        url: string,
        options?: { method?: string; body?: { request_code?: string } }
      ) => {
        if (
          url.startsWith('/v1/connect/connectors/managed') &&
          options?.method === 'POST'
        ) {
          creations++;
          requestCode = options.body?.request_code;
          // The verifier is already on disk with the pending marker.
          const saved = await RunJournal.load(directory, journal.state.id);
          expect(saved.state.pending).toBe('connect-create:events');
          expect(saved.state.connectorSetups?.events?.verifier).toEqual(
            expect.any(String)
          );
          throw {
            status: 422,
            registerUrl: 'https://vercel.com/connect/setup',
          };
        }
        if (url.startsWith('/v1/connect/result/')) {
          polledVerifier = decodeURIComponent(url.split('/').pop()!);
          return { status: 'canceled' };
        }
        throw new Error(`Unexpected request: ${url}`);
      }
    );
    const client = mockClient(fetch);
    const journal = await RunJournal.create(directory, state);
    const plan = {
      ...requirement,
      id: undefined,
      uid: undefined,
      create: {
        body: { service: 'slack', name: 'site-events' },
        managed: true,
      },
    };
    await expect(
      completeConnectorSetup(client, journal, [plan], {
        id: 'team',
        slug: 'team',
      })
    ).rejects.toMatchObject({
      reason: 'connect_setup_incomplete',
      message: expect.stringContaining('may have created the connector'),
    });
    const resumed = await RunJournal.load(directory, journal.state.id);
    expect(resumed.state.pending).toBe('connect-create:events');
    const setup = resumed.state.connectorSetups?.events;
    expect(setup).toMatchObject({
      startedAt: expect.any(Number),
      name: 'site-events',
    });
    expect(polledVerifier).toBe(setup?.verifier);
    expect(requestCode).toBe(
      createHash('sha256').update(setup!.verifier!).digest('base64url')
    );
    expect(creations).toBe(1);
  });

  it('keeps the pending marker when browser setup succeeds without a connector id', async () => {
    const fetch = vi.fn(async (url: string) => {
      if (url.startsWith('/v1/connect/connectors/managed'))
        throw { status: 422, registerUrl: 'https://vercel.com/connect/setup' };
      if (url.startsWith('/v1/connect/result/'))
        return { status: 'success', data: {} };
      throw new Error(`Unexpected request: ${url}`);
    });
    const client = mockClient(fetch);
    const journal = await RunJournal.create(directory, state);
    const plan = {
      ...requirement,
      id: undefined,
      uid: undefined,
      create: { body: { service: 'slack' }, managed: true },
    };
    await expect(
      completeConnectorSetup(client, journal, [plan], {
        id: 'team',
        slug: 'team',
      })
    ).rejects.toMatchObject({ reason: 'connect_setup_incomplete' });
    const resumed = await RunJournal.load(directory, journal.state.id);
    expect(resumed.state.pending).toBe('connect-create:events');
    await expect(
      completeConnectorSetup(client, resumed, [plan], {
        id: 'team',
        slug: 'team',
      })
    ).rejects.toMatchObject({ reason: 'unknown_outcome' });
  });
});

describe('new connector names', () => {
  const manifest = {
    ...template.manifest,
    connectors: [{ key: 'events', type: 'slack', env: 'CONNECTOR_ID' }],
  };
  function interactiveClient() {
    return {
      fetch: vi.fn(async (url: string) => {
        if (url.startsWith('/v1/connect/connectors?')) return { clients: [] };
        if (url.startsWith('/v1/connect/services/')) return { name: 'Slack' };
        throw new Error(`Unexpected request: ${url}`);
      }),
      stdin: { isTTY: true },
      nonInteractive: false,
      jsonMode: true,
      authConfig: { userId: 'user' },
    } as unknown as Client;
  }

  it('prefixes the default name with the chosen project name', async () => {
    const [plan] = await prepareConnectors(
      interactiveClient(),
      'team',
      manifest,
      deploymentConfigSchema.parse({}),
      true,
      undefined,
      {},
      'my-site'
    );
    expect(plan.create?.body.name).toBe('my-site-events');
  });

  it('falls back to the template project name without a chosen prefix', async () => {
    const [plan] = await prepareConnectors(
      interactiveClient(),
      'team',
      manifest,
      deploymentConfigSchema.parse({}),
      true
    );
    expect(plan.create?.body.name).toBe('starter-events');
  });

  it('keeps an explicit connector name over the chosen prefix', async () => {
    const [plan] = await prepareConnectors(
      interactiveClient(),
      'team',
      manifest,
      deploymentConfigSchema.parse({
        connectors: { events: { name: 'custom' } },
      }),
      true,
      undefined,
      {},
      'my-site'
    );
    expect(plan.create?.body.name).toBe('custom');
  });
});

describe('pending connector creation recovery', () => {
  const startedAt = Date.parse('2026-11-07T10:00:00Z');
  const connectorTemplate = {
    ...template,
    manifest: {
      ...template.manifest,
      connectors: [
        {
          key: 'events',
          type: 'slack',
          env: 'CONNECTOR_ID',
          triggers: true,
          triggerPath: '/api/events',
        },
      ],
    },
  };
  const listed = (id: string, createdAt: number, type = 'slack') => ({
    id,
    uid: `${id}-uid`,
    name: `${id}-name`,
    ownerId: 'team',
    type,
    createdAt,
  });

  async function pendingJournal(setup?: { verifier?: string }) {
    const journal = await RunJournal.create(directory, {
      ...state,
      template: connectorTemplate,
    });
    journal.state.pending = 'connect-create:events';
    if (setup)
      journal.state.connectorSetups = {
        events: { ...setup, startedAt, name: 'site-events' },
      };
    await journal.save();
    return journal;
  }

  function recoveryClient(
    result: () => unknown,
    clients: () => unknown[] = () => []
  ) {
    return mockClient(
      vi.fn(async (url: string, options?: { method?: string }) => {
        if (options?.method && options.method !== 'GET')
          throw new Error(`Recovery must not write: ${url}`);
        if (url.startsWith('/v1/connect/result/')) return result();
        if (url.startsWith('/v1/connect/connectors?'))
          return { clients: clients() };
        if (url.startsWith('/v1/connect/connectors/'))
          return {
            ...listed(decodeURIComponent(url.split('/').pop()!), startedAt),
            ownerId: owner,
          };
        throw new Error(`Unexpected request: ${url}`);
      })
    );
  }
  let owner = 'team';
  beforeEach(() => {
    owner = 'team';
  });

  it.each([
    'canceled',
    'success',
    'partial',
  ])('adopts the connector the setup result names (status %s)', async status => {
    const journal = await pendingJournal({ verifier: 'verifier-1' });
    const client = recoveryClient(() => ({
      status,
      data: { clientId: 'scl_created' },
    }));
    await expect(
      settlePendingConnectorCreation(client, journal)
    ).resolves.toEqual({
      operation: 'connect-create:events',
      receipt: { id: 'scl_created' },
    });
    expect(vi.mocked(client.fetch)).toHaveBeenCalledWith(
      '/v1/connect/result/verifier-1',
      expect.objectContaining({ redactUrl: true })
    );
  });

  it('lists only recent matching connectors as candidates when the result expired', async () => {
    const journal = await pendingJournal({ verifier: 'verifier-1' });
    const client = recoveryClient(
      () => {
        throw { status: 404 };
      },
      () => [
        listed('scl_old', startedAt - 60 * 60_000),
        listed('scl_recent', startedAt + 1_000),
        listed('scl_newest', startedAt + 5_000),
        listed('scl_github', startedAt + 2_000, 'github'),
      ]
    );
    await expect(
      settlePendingConnectorCreation(client, journal)
    ).rejects.toMatchObject({
      reason: 'unknown_outcome',
      data: {
        operation: 'connect-create:events',
        candidates: [
          expect.objectContaining({ id: 'scl_newest' }),
          expect.objectContaining({ id: 'scl_recent' }),
        ],
      },
    });
    const saved = await RunJournal.load(directory, journal.state.id);
    expect(saved.state.pending).toBe('connect-create:events');
  });

  it('keeps the creation pending when no connector is listed yet', async () => {
    const journal = await pendingJournal({ verifier: 'verifier-1' });
    const client = recoveryClient(() => ({ status: 'canceled', data: null }));
    await expect(
      settlePendingConnectorCreation(client, journal)
    ).rejects.toMatchObject({
      reason: 'unknown_outcome',
      data: { candidates: [] },
    });
  });

  it('reports a setup that is still running instead of guessing', async () => {
    const journal = await pendingJournal({ verifier: 'verifier-1' });
    const client = recoveryClient(() => ({ status: 'pending' }));
    await expect(
      settlePendingConnectorCreation(client, journal)
    ).rejects.toMatchObject({
      reason: 'unknown_outcome',
      message: expect.stringContaining('still in progress'),
    });
    expect(vi.mocked(client.fetch)).not.toHaveBeenCalledWith(
      expect.stringMatching(/^\/v1\/connect\/connectors\?/),
      expect.anything()
    );
  });

  it('lists candidates without a result lookup for runs recorded before setups were saved', async () => {
    const journal = await pendingJournal();
    const client = recoveryClient(
      () => {
        throw new Error('No verifier was recorded');
      },
      () => [listed('scl_any', startedAt - 60 * 60_000)]
    );
    await expect(
      settlePendingConnectorCreation(client, journal)
    ).rejects.toMatchObject({
      data: { candidates: [expect.objectContaining({ id: 'scl_any' })] },
    });
    expect(
      vi
        .mocked(client.fetch)
        .mock.calls.some(([url]) =>
          String(url).startsWith('/v1/connect/result/')
        )
    ).toBe(false);
  });

  it('adopts a connector created after an earlier empty lookup', async () => {
    const journal = await pendingJournal({ verifier: 'verifier-1' });
    let finished = false;
    const client = recoveryClient(() =>
      finished
        ? { status: 'success', data: { clientId: 'scl_late' } }
        : { status: 'canceled' }
    );
    await expect(
      settlePendingConnectorCreation(client, journal)
    ).rejects.toMatchObject({ reason: 'unknown_outcome' });
    finished = true;
    await expect(
      settlePendingConnectorCreation(client, journal)
    ).resolves.toMatchObject({ receipt: { id: 'scl_late' } });
  });

  it('records the recovered receipt through verified reconciliation without creating again', async () => {
    const journal = await pendingJournal({ verifier: 'verifier-1' });
    const current = connector();
    let creations = 0;
    const client = mockClient(
      vi.fn(async (url: string, options?: { method?: string }) => {
        if (url.startsWith('/v1/connect/connectors/managed')) creations++;
        if (url.startsWith('/v1/connect/result/'))
          return { status: 'canceled', data: { clientId: current.id } };
        if (url.startsWith('/v1/connect/token-info/'))
          return { token: { expiresAt: Date.now() + 60_000 } };
        if (url === `/v1/connect/connectors/${current.id}`) return current;
        throw new Error(`Unexpected request: ${url} ${options?.method}`);
      })
    );
    journal.reconciliation = await settlePendingConnectorCreation(
      client,
      journal
    );
    await expect(
      completeConnectorSetup(
        client,
        journal,
        [{ ...requirement, id: current.id, uid: undefined }],
        { id: 'team', slug: 'team' }
      )
    ).resolves.toEqual([expect.objectContaining({ id: current.id })]);
    const saved = await RunJournal.load(directory, journal.state.id);
    expect(saved.state.pending).toBeUndefined();
    expect(saved.state.receipts['connect-create:events']).toEqual({
      id: current.id,
    });
    expect(saved.state.connectorSetups?.events).toBeUndefined();
    expect(creations).toBe(0);
  });

  it('retries creation only after the user confirms nothing was created', async () => {
    const journal = await pendingJournal({ verifier: 'old-verifier' });
    const current = connector();
    let creations = 0;
    const client = mockClient(
      vi.fn(async (url: string, options?: { method?: string }) => {
        if (
          url.startsWith('/v1/connect/connectors/managed') &&
          options?.method === 'POST'
        ) {
          creations++;
          throw {
            status: 422,
            registerUrl: 'https://vercel.com/connect/setup',
          };
        }
        // The old attempt shows no connector; the retried one creates it.
        if (url === '/v1/connect/result/old-verifier')
          return { status: 'canceled', data: null };
        if (url.startsWith('/v1/connect/result/'))
          return { status: 'partial', data: { clientId: current.id } };
        if (url.startsWith('/v1/connect/token-info/'))
          return { token: { expiresAt: Date.now() + 60_000 } };
        if (url === `/v1/connect/connectors/${current.id}`) return current;
        throw new Error(`Unexpected request: ${url}`);
      })
    );
    journal.reconciliation = {
      operation: 'connect-create:events',
      nothingCreated: true,
      startedAt,
    };
    await expect(
      completeConnectorSetup(
        client,
        journal,
        [
          {
            ...requirement,
            id: undefined,
            uid: undefined,
            create: { body: { service: 'slack' }, managed: true },
          },
        ],
        { id: 'team', slug: 'team' }
      )
    ).resolves.toEqual([expect.objectContaining({ id: current.id })]);
    expect(creations).toBe(1);
    const saved = await RunJournal.load(directory, journal.state.id);
    expect(saved.state.receipts['connect-create:events']).toEqual({
      id: current.id,
    });
    expect(saved.state.connectorSetups?.events).toBeUndefined();
  });

  it('keeps a recovered connector ID so an expired result still adopts it', async () => {
    const journal = await pendingJournal({ verifier: 'verifier-1' });
    let expired = false;
    const client = recoveryClient(() => {
      if (expired) throw { status: 404 };
      return { status: 'partial', data: { clientId: 'scl_kept' } };
    });
    await settlePendingConnectorCreation(client, journal);
    expect(
      (await RunJournal.load(directory, journal.state.id)).state.connectorSetups
        ?.events?.clientId
    ).toBe('scl_kept');
    expired = true;
    const reloaded = await RunJournal.load(directory, journal.state.id);
    await expect(
      settlePendingConnectorCreation(client, reloaded)
    ).resolves.toMatchObject({ receipt: { id: 'scl_kept' } });
  });

  it('tells a failed candidate listing apart from an empty one', async () => {
    const journal = await pendingJournal({ verifier: 'verifier-1' });
    const client = recoveryClient(
      () => {
        throw { status: 404 };
      },
      () => {
        throw { status: 500 };
      }
    );
    const failure = await settlePendingConnectorCreation(client, journal).catch(
      error => error
    );
    expect(failure).toMatchObject({
      reason: 'unknown_outcome',
      message: expect.stringContaining("couldn't list connectors"),
      data: { candidatesUnavailable: true, remote: 'unknown', startedAt },
    });
    expect(failure.data.candidates).toBeUndefined();
  });

  it('keeps candidates that have no creation time', async () => {
    const journal = await pendingJournal({ verifier: 'verifier-1' });
    const { createdAt: _createdAt, ...undated } = listed('scl_undated', 0);
    const client = recoveryClient(
      () => {
        throw { status: 404 };
      },
      () => [undated, listed('scl_recent', startedAt + 1_000)]
    );
    await expect(
      settlePendingConnectorCreation(client, journal)
    ).rejects.toMatchObject({
      data: {
        candidates: [
          expect.objectContaining({ id: 'scl_recent' }),
          expect.objectContaining({ id: 'scl_undated' }),
        ],
      },
    });
  });

  it.each([
    [
      'an earlier attempt',
      { startedAt: startedAt - 1 },
      () => ({ status: 'canceled' }),
      'must name the setup attempt',
    ],
    [
      'a connector the result names',
      { startedAt },
      () => ({ status: 'canceled', data: { clientId: 'scl_real' } }),
      'Connect created a connector',
    ],
    [
      'a setup still running',
      { startedAt },
      () => ({ status: 'pending' }),
      'still in progress',
    ],
  ])('refuses nothingCreated for %s', async (_case, reconcile, result, message) => {
    const journal = await pendingJournal({ verifier: 'verifier-1' });
    await expect(
      settlePendingConnectorCreation(client(result), journal, {
        operation: 'connect-create:events',
        nothingCreated: true,
        ...reconcile,
      })
    ).rejects.toMatchObject({
      reason: 'unknown_outcome',
      message: expect.stringContaining(message),
    });
    function client(read: () => unknown) {
      return recoveryClient(read);
    }
  });

  it('accepts nothingCreated for the recorded attempt when the result shows no connector', async () => {
    const journal = await pendingJournal({ verifier: 'verifier-1' });
    await expect(
      settlePendingConnectorCreation(
        recoveryClient(() => ({ status: 'canceled', data: null })),
        journal,
        { operation: 'connect-create:events', nothingCreated: true, startedAt }
      )
    ).resolves.toBeUndefined();
  });

  it('refuses a stale nothingCreated inside the run lock as well', async () => {
    const journal = await pendingJournal({ verifier: 'verifier-1' });
    let creations = 0;
    const client = mockClient(
      vi.fn(async (url: string) => {
        if (url.startsWith('/v1/connect/connectors/managed')) creations++;
        throw new Error(`Unexpected request: ${url}`);
      })
    );
    journal.reconciliation = {
      operation: 'connect-create:events',
      nothingCreated: true,
      startedAt: startedAt - 1,
    };
    await expect(
      completeConnectorSetup(
        client,
        journal,
        [
          {
            ...requirement,
            id: undefined,
            uid: undefined,
            create: { body: { service: 'slack' }, managed: true },
          },
        ],
        { id: 'team', slug: 'team' }
      )
    ).rejects.toMatchObject({ reason: 'unknown_outcome' });
    expect(creations).toBe(0);
    expect(
      (await RunJournal.load(directory, journal.state.id)).state.pending
    ).toBe('connect-create:events');
  });

  it('drops the setup record when Connect rejects the creation', async () => {
    const journal = await RunJournal.create(directory, {
      ...state,
      template: connectorTemplate,
    });
    const client = mockClient(
      vi.fn(async (url: string) => {
        if (url.startsWith('/v1/connect/connectors/managed'))
          throw { status: 400, code: 'bad_request' };
        throw new Error(`Unexpected request: ${url}`);
      })
    );
    await expect(
      completeConnectorSetup(
        client,
        journal,
        [
          {
            ...requirement,
            id: undefined,
            uid: undefined,
            create: { body: { service: 'slack' }, managed: true },
          },
        ],
        { id: 'team', slug: 'team' }
      )
    ).rejects.toMatchObject({ status: 400 });
    const saved = await RunJournal.load(directory, journal.state.id);
    expect(saved.state.pending).toBeUndefined();
    expect(saved.state.connectorSetups?.events).toBeUndefined();
  });

  it('does not keep a connector from another team that the result names', async () => {
    const journal = await pendingJournal({ verifier: 'verifier-1' });
    owner = 'other-team';
    await expect(
      settlePendingConnectorCreation(
        recoveryClient(() => ({
          status: 'success',
          data: { clientId: 'scl_foreign' },
        })),
        journal
      )
    ).rejects.toMatchObject({ reason: 'connector_mismatch' });
    expect(
      (await RunJournal.load(directory, journal.state.id)).state.connectorSetups
        ?.events?.clientId
    ).toBeUndefined();
  });

  describe('nothingCreated races with another resume', () => {
    const managedPlan = () => ({
      ...requirement,
      id: undefined,
      uid: undefined,
      create: { body: { service: 'slack' }, managed: true },
    });
    const nothingCreated = {
      operation: 'connect-create:events',
      nothingCreated: true as const,
      startedAt,
    };
    function creationClient(result: () => unknown, counter: { count: number }) {
      return mockClient(
        vi.fn(async (url: string) => {
          if (url.startsWith('/v1/connect/connectors/managed')) {
            counter.count++;
            throw {
              status: 422,
              registerUrl: 'https://vercel.com/connect/setup',
            };
          }
          if (url.startsWith('/v1/connect/result/')) return result();
          if (url.startsWith('/v1/connect/connectors/'))
            return listed(decodeURIComponent(url.split('/').pop()!), startedAt);
          throw new Error(`Unexpected request: ${url}`);
        })
      );
    }

    it('refuses the retry when another resume saved a connector ID during preflight', async () => {
      const journal = await pendingJournal({ verifier: 'verifier-1' });
      const created = { count: 0 };
      // A's check before preflight sees no connector.
      await expect(
        settlePendingConnectorCreation(
          recoveryClient(() => ({ status: 'canceled', data: null })),
          journal,
          nothingCreated
        )
      ).resolves.toBeUndefined();
      // B resumes meanwhile and finds the connector the setup created late.
      const other = await RunJournal.load(directory, journal.state.id);
      await settlePendingConnectorCreation(
        recoveryClient(() => ({
          status: 'success',
          data: { clientId: 'scl_late' },
        })),
        other
      );
      // A takes the main lock and reloads the journal.
      journal.state = (
        await RunJournal.load(directory, journal.state.id)
      ).state;
      journal.reconciliation = nothingCreated;
      await expect(
        completeConnectorSetup(
          creationClient(() => ({ status: 'canceled', data: null }), created),
          journal,
          [managedPlan()],
          { id: 'team', slug: 'team' }
        )
      ).rejects.toMatchObject({
        reason: 'unknown_outcome',
        data: { connectorId: 'scl_late' },
      });
      expect(created.count).toBe(0);
      const saved = await RunJournal.load(directory, journal.state.id);
      expect(saved.state.pending).toBe('connect-create:events');
      expect(saved.state.connectorSetups?.events?.clientId).toBe('scl_late');
    });

    it('refuses the retry when the setup result names a connector by the time the lock is taken', async () => {
      const journal = await pendingJournal({ verifier: 'verifier-1' });
      const created = { count: 0 };
      let late = false;
      const result = () =>
        late
          ? { status: 'success', data: { clientId: 'scl_late' } }
          : { status: 'canceled', data: null };
      await settlePendingConnectorCreation(
        recoveryClient(result),
        journal,
        nothingCreated
      );
      late = true;
      journal.reconciliation = nothingCreated;
      await expect(
        completeConnectorSetup(
          creationClient(result, created),
          journal,
          [managedPlan()],
          { id: 'team', slug: 'team' }
        )
      ).rejects.toMatchObject({
        reason: 'unknown_outcome',
        data: { connectorId: 'scl_late' },
      });
      expect(created.count).toBe(0);
      expect(
        (await RunJournal.load(directory, journal.state.id)).state
          .connectorSetups?.events?.clientId
      ).toBe('scl_late');
    });
  });
});
