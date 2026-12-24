import { getVercelOidcToken } from '@vercel/oidc';
import type {
  ConnectionPrincipal,
  InteractiveAuthorizationDefinition,
} from 'eve/connections';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  connect,
  type EveConnectionAuthorizationContext,
  type VercelConnectMetadata,
} from '../../src/eve/index.js';

vi.mock('@vercel/oidc', () => ({
  getVercelOidcToken: vi.fn(),
}));

const PRINCIPAL: ConnectionPrincipal = {
  type: 'user',
  id: 'user_evict',
  issuer: 'https://oidc.vercel.com',
};

const CONNECTION: EveConnectionAuthorizationContext = {
  url: 'https://mcp.example.com/sse',
};

describe('connect() adapter provisioning', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  it('keeps connector-only metadata type-compatible', () => {
    const metadata: VercelConnectMetadata = { connector: 'oauth/linear' };

    expect(metadata).toEqual({ connector: 'oauth/linear' });
    expect(connect('oauth/linear').vercelConnect).toMatchObject(metadata);
  });

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(getVercelOidcToken).mockResolvedValue('oidc_token');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('uses an existing project link without provisioning', async () => {
    const connector = 'mcp.example.com/already-linked';
    fetchMock.mockResolvedValueOnce(
      jsonTokenResponse('tok_existing', connector)
    );

    const definition = connect({
      connector,
      autoProvision: true,
      service: 'example',
    });

    expect(definition.vercelConnect).toMatchObject({
      connector,
      requirement: {
        reference: `connector:${connector}`,
        service: 'example',
        subjectTypes: ['user'],
      },
    });

    const result = await definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });

    expect(result.token).toBe('tok_existing');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [tokenUrl] = fetchMock.mock.calls[0];
    expect(tokenUrl).toBe(
      'https://api.vercel.com/v1/connect/token/mcp.example.com%2Falready-linked'
    );
  });

  it('links an unlinked connector and retries the token request once', async () => {
    const connector = 'mcp.example.com/unlinked';
    fetchMock
      .mockResolvedValueOnce(jsonUnlinkedResponse())
      .mockResolvedValueOnce(jsonProvisionResponse(connector))
      .mockResolvedValueOnce(jsonTokenResponse('tok_first', connector))
      .mockResolvedValueOnce(jsonTokenResponse('tok_second', connector));

    const definition = connect({
      connector,
      validate: true,
      autoProvision: true,
    }) as InteractiveAuthorizationDefinition;

    const first = await definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });
    const second = await definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });

    expect(first.token).toBe('tok_first');
    expect(second.token).toBe('tok_second');
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://api.vercel.com/v1/connect/token/mcp.example.com%2Funlinked',
      'https://api.vercel.com/v1/connect/connectors/managed/oauth',
      'https://api.vercel.com/v1/connect/token/scl_provisioned',
      'https://api.vercel.com/v1/connect/token/scl_provisioned',
    ]);
    expect(JSON.parse(fetchMock.mock.calls[1][1]?.body as string)).toEqual({
      serverUrl: CONNECTION.url,
      projectUid: connector,
    });
    expect(
      fetchMock.mock.calls.filter(
        ([url]) =>
          url === 'https://api.vercel.com/v1/connect/connectors/managed/oauth'
      )
    ).toHaveLength(1);
  });

  it('keeps provision cache entries scoped to the Vercel token', async () => {
    const connector = 'mcp.example.com/token-scoped-cache';
    fetchMock
      .mockResolvedValueOnce(jsonMissingConnectorResponse())
      .mockResolvedValueOnce(jsonProvisionResponse(connector))
      .mockResolvedValueOnce(jsonTokenResponse('tok_project_a', connector))
      .mockResolvedValueOnce(jsonMissingConnectorResponse())
      .mockResolvedValueOnce(jsonProvisionResponse(connector))
      .mockResolvedValueOnce(jsonTokenResponse('tok_project_b', connector));

    const projectA = connect({
      connector,
      validate: true,
      autoProvision: true,
      connectOptions: { vercelToken: 'oidc_project_a' },
    }) as InteractiveAuthorizationDefinition;
    const projectB = connect({
      connector,
      validate: true,
      autoProvision: true,
      connectOptions: { vercelToken: 'oidc_project_b' },
    }) as InteractiveAuthorizationDefinition;

    const first = await projectA.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });
    const second = await projectB.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });

    expect(first.token).toBe('tok_project_a');
    expect(second.token).toBe('tok_project_b');
    expect(fetchMock).toHaveBeenCalledTimes(6);
    expect(fetchMock.mock.calls[1][1]?.headers).toMatchObject({
      Authorization: 'Bearer oidc_project_a',
    });
    expect(fetchMock.mock.calls[4][1]?.headers).toMatchObject({
      Authorization: 'Bearer oidc_project_b',
    });
  });

  it('keeps provision cache entries scoped to each credential of a header function', async () => {
    const connector = 'mcp.example.com/header-function-scoped-cache';
    fetchMock
      .mockResolvedValueOnce(jsonMissingConnectorResponse())
      .mockResolvedValueOnce(jsonProvisionResponse(connector))
      .mockResolvedValueOnce(jsonTokenResponse('tok_tenant_a', connector))
      .mockResolvedValueOnce(jsonMissingConnectorResponse())
      .mockResolvedValueOnce(jsonProvisionResponse(connector))
      .mockResolvedValueOnce(jsonTokenResponse('tok_tenant_b', connector));

    // One function for 2 credentials, such as a function that reads the
    // credential of the current tenant.
    let tenant = 'a';
    const definition = connect({
      connector,
      validate: true,
      autoProvision: true,
      connectOptions: {
        getAuthHeaders: async () => ({
          authorization: `Bearer vca_tenant_${tenant}`,
        }),
      },
    }) as InteractiveAuthorizationDefinition;

    const first = await definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });
    tenant = 'b';
    const second = await definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });

    // Tenant B does not get the connector id that tenant A provisioned.
    expect(first.token).toBe('tok_tenant_a');
    expect(second.token).toBe('tok_tenant_b');
    expect(fetchMock).toHaveBeenCalledTimes(6);
    expect(String(fetchMock.mock.calls[3][0])).toContain(
      encodeURIComponent(connector)
    );
    expect(fetchMock.mock.calls[1][1]?.headers).toMatchObject({
      authorization: 'Bearer vca_tenant_a',
    });
    expect(fetchMock.mock.calls[4][1]?.headers).toMatchObject({
      authorization: 'Bearer vca_tenant_b',
    });
  });

  it('reuses the headers built for the provision scope on the provisioning POST', async () => {
    const connector = 'mcp.example.com/reuse-provision-headers';
    fetchMock
      .mockResolvedValueOnce(jsonMissingConnectorResponse())
      .mockResolvedValueOnce(jsonProvisionResponse(connector, 'scl_reused'))
      .mockResolvedValueOnce(jsonTokenResponse('tok_reused', 'scl_reused'));

    let proofCount = 0;
    const getAuthHeaders = vi.fn(async (_method: string, _url: string) => {
      proofCount += 1;
      return {
        authorization: 'DPoP vca_dpop',
        dpop: `proof_${proofCount}`,
      };
    });

    const definition = connect({
      connector,
      validate: true,
      autoProvision: true,
      connectOptions: { getAuthHeaders },
    }) as InteractiveAuthorizationDefinition;

    const result = await definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });

    expect(result.token).toBe('tok_reused');
    expect(
      getAuthHeaders.mock.calls.filter(
        ([method, url]) =>
          method === 'POST' &&
          url === 'https://api.vercel.com/v1/connect/connectors/managed/oauth'
      )
    ).toHaveLength(1);
    expect(fetchMock.mock.calls[1][1]?.headers).toMatchObject({
      authorization: 'DPoP vca_dpop',
      dpop: 'proof_1',
    });
  });

  it('builds fresh headers for the team-UID provisioning fallback POST', async () => {
    const connector = 'mcp.example.com/fallback-provision-headers';
    fetchMock
      .mockResolvedValueOnce(jsonMissingConnectorResponse())
      .mockResolvedValueOnce(jsonProjectUidNoProjectResponse())
      .mockResolvedValueOnce(jsonProvisionResponse(connector, 'scl_team_uid'))
      .mockResolvedValueOnce(jsonTokenResponse('tok_team_uid', 'scl_team_uid'));

    let proofCount = 0;
    const getAuthHeaders = vi.fn(async (_method: string, _url: string) => {
      proofCount += 1;
      return {
        authorization: 'DPoP vca_dpop',
        dpop: `proof_${proofCount}`,
      };
    });

    const definition = connect({
      connector,
      validate: true,
      autoProvision: true,
      connectOptions: { getAuthHeaders },
    }) as InteractiveAuthorizationDefinition;

    const result = await definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });

    expect(result.token).toBe('tok_team_uid');
    expect(
      getAuthHeaders.mock.calls.filter(
        ([method, url]) =>
          method === 'POST' &&
          url === 'https://api.vercel.com/v1/connect/connectors/managed/oauth'
      )
    ).toHaveLength(2);
    expect(fetchMock.mock.calls[1][1]?.headers).toMatchObject({
      authorization: 'DPoP vca_dpop',
      dpop: 'proof_1',
    });
    expect(fetchMock.mock.calls[2][1]?.headers).toMatchObject({
      authorization: 'DPoP vca_dpop',
      dpop: 'proof_3',
    });
  });

  it('uses an existing project link when starting authorization', async () => {
    const connector = 'mcp.example.com/start-authorization';
    fetchMock.mockResolvedValueOnce(jsonAuthorizationResponse('req_1'));

    const definition = connect({
      connector,
      autoProvision: true,
    }) as InteractiveAuthorizationDefinition;

    const { challenge } = await definition.startAuthorization({
      principal: PRINCIPAL,
      connection: CONNECTION,
      callbackUrl: 'https://example.com/callback',
    });

    expect(challenge.url).toBe('https://connect.vercel.com/authorize/req_1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://api.vercel.com/v1/connect/authorize/mcp.example.com%2Fstart-authorization'
    );
  });

  it('starts authorization with the headers of a header function', async () => {
    const connector = 'mcp.example.com/start-authorization-function';
    fetchMock.mockResolvedValueOnce(jsonAuthorizationResponse('req_3'));

    const definition = connect({
      connector,
      connectOptions: {
        getAuthHeaders: async () => ({ authorization: 'Bearer vca_function' }),
      },
    }) as InteractiveAuthorizationDefinition;

    await definition.startAuthorization({
      principal: PRINCIPAL,
      connection: CONNECTION,
      callbackUrl: 'https://example.com/callback',
    });

    expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({
      authorization: 'Bearer vca_function',
    });
  });

  it('provisions and retries when starting authorization without a project link', async () => {
    const connector = 'mcp.example.com/start-authorization-unlinked';
    fetchMock
      .mockResolvedValueOnce(jsonUnlinkedResponse())
      .mockResolvedValueOnce(jsonProvisionResponse(connector))
      .mockResolvedValueOnce(jsonAuthorizationResponse('req_2'));

    const definition = connect({
      connector,
      autoProvision: true,
    }) as InteractiveAuthorizationDefinition;

    const { challenge } = await definition.startAuthorization({
      principal: PRINCIPAL,
      connection: CONNECTION,
      callbackUrl: 'https://example.com/callback',
    });

    expect(challenge.url).toBe('https://connect.vercel.com/authorize/req_2');
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://api.vercel.com/v1/connect/authorize/mcp.example.com%2Fstart-authorization-unlinked',
      'https://api.vercel.com/v1/connect/connectors/managed/oauth',
      'https://api.vercel.com/v1/connect/authorize/scl_provisioned',
    ]);
  });

  it('uses the provisioned connector id for authorization and completion', async () => {
    const connector = 'linear';
    const connection = { url: 'https://mcp.example.com/resolved-lifecycle' };
    fetchMock
      .mockResolvedValueOnce(jsonMissingConnectorResponse())
      .mockResolvedValueOnce(jsonProvisionResponse(connector, 'scl_linear'))
      .mockResolvedValueOnce(jsonUserAuthorizationRequiredResponse())
      .mockResolvedValueOnce(jsonAuthorizationResponse('req_linear'))
      .mockResolvedValueOnce(jsonTokenResponse('tok_linear', connector));

    const definition = connect({
      connector,
      autoProvision: true,
    }) as InteractiveAuthorizationDefinition;

    await expect(
      definition.getToken({ principal: PRINCIPAL, connection })
    ).rejects.toMatchObject({ name: 'ConnectionAuthorizationRequiredError' });
    await definition.startAuthorization({
      principal: PRINCIPAL,
      connection,
      callbackUrl: 'https://example.com/callback',
    });
    const result = await definition.completeAuthorization({
      principal: PRINCIPAL,
      connection,
    });

    expect(result.token).toBe('tok_linear');
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://api.vercel.com/v1/connect/token/linear',
      'https://api.vercel.com/v1/connect/connectors/managed/oauth',
      'https://api.vercel.com/v1/connect/token/scl_linear',
      'https://api.vercel.com/v1/connect/authorize/scl_linear',
      'https://api.vercel.com/v1/connect/token/scl_linear',
    ]);
  });

  it('re-provisions when a provisioned connector is no longer linked', async () => {
    const connector = 'mcp.example.com/detached';
    fetchMock
      .mockResolvedValueOnce(jsonMissingConnectorResponse())
      .mockResolvedValueOnce(jsonProvisionResponse(connector, 'scl_old'))
      .mockResolvedValueOnce(jsonTokenResponse('tok_old', connector))
      .mockResolvedValueOnce(jsonUnlinkedResponse())
      .mockResolvedValueOnce(jsonProvisionResponse(connector, 'scl_new'))
      .mockResolvedValueOnce(jsonTokenResponse('tok_new', connector));

    const definition = connect({
      connector,
      validate: true,
      autoProvision: true,
    }) as InteractiveAuthorizationDefinition;

    const first = await definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });
    const second = await definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });

    expect(first.token).toBe('tok_old');
    expect(second.token).toBe('tok_new');
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://api.vercel.com/v1/connect/token/mcp.example.com%2Fdetached',
      'https://api.vercel.com/v1/connect/connectors/managed/oauth',
      'https://api.vercel.com/v1/connect/token/scl_old',
      'https://api.vercel.com/v1/connect/token/scl_old',
      'https://api.vercel.com/v1/connect/connectors/managed/oauth',
      'https://api.vercel.com/v1/connect/token/scl_new',
    ]);
  });

  it.each([
    ['unavailable', 'scl_team_flag', jsonProjectUidUnavailableResponse],
    ['rejected', 'scl_team_legacy', jsonProjectUidForbiddenResponse],
    [
      'rejected for API tokens',
      'scl_team_api_token',
      jsonProjectUidNoProjectResponse,
    ],
  ])('provisions by team UID when project UIDs are %s', async (_label, id, projectUidResponse) => {
    const connector = `mcp.example.com/${id}`;
    fetchMock
      .mockResolvedValueOnce(jsonMissingConnectorResponse())
      .mockResolvedValueOnce(projectUidResponse())
      .mockResolvedValueOnce(jsonProvisionResponse(connector, id))
      .mockResolvedValueOnce(jsonTokenResponse('tok_team', connector));

    const definition = connect({
      connector,
      autoProvision: true,
    }) as InteractiveAuthorizationDefinition;

    const result = await definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });

    expect(result.token).toBe('tok_team');
    expect(JSON.parse(fetchMock.mock.calls[1][1]?.body as string)).toEqual({
      serverUrl: CONNECTION.url,
      projectUid: connector,
    });
    expect(JSON.parse(fetchMock.mock.calls[2][1]?.body as string)).toEqual({
      serverUrl: CONNECTION.url,
      uid: connector,
    });
    expect(fetchMock.mock.calls[3][0]).toBe(
      `https://api.vercel.com/v1/connect/token/${id}`
    );
  });

  it('does not fall back to team UIDs for an unrelated not found', async () => {
    const connector = 'mcp.example.com/project-missing';
    fetchMock
      .mockResolvedValueOnce(jsonMissingConnectorResponse())
      .mockResolvedValueOnce(jsonMissingConnectorResponse());

    const definition = connect({
      connector,
      autoProvision: true,
    }) as InteractiveAuthorizationDefinition;

    await expect(
      definition.getToken({ principal: PRINCIPAL, connection: CONNECTION })
    ).rejects.toThrow('Connector not found');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reports connector setup as a terminal failure and retries provisioning later', async () => {
    const connector = 'mcp.example.com/setup-required';
    // The second getToken gets the cached unlinked error for the UID
    // without a request, and then provisions again.
    fetchMock
      .mockResolvedValueOnce(jsonUnlinkedResponse())
      .mockResolvedValueOnce(jsonSetupRequiredResponse('attachment_required'))
      .mockResolvedValueOnce(jsonProvisionResponse(connector, 'scl_attached'))
      .mockResolvedValueOnce(jsonTokenResponse('tok_attached', connector));

    const definition = connect({
      connector,
      autoProvision: true,
    }) as InteractiveAuthorizationDefinition;

    await expect(
      definition.getToken({ principal: PRINCIPAL, connection: CONNECTION })
    ).rejects.toMatchObject({
      name: 'ConnectionAuthorizationFailedError',
      reason: 'connector_setup_required',
      retryable: false,
      message:
        'This connector is not enabled for this project environment. Enable it in the project settings.',
    });
    const result = await definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });

    expect(result.token).toBe('tok_attached');
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://api.vercel.com/v1/connect/token/mcp.example.com%2Fsetup-required',
      'https://api.vercel.com/v1/connect/connectors/managed/oauth',
      'https://api.vercel.com/v1/connect/connectors/managed/oauth',
      'https://api.vercel.com/v1/connect/token/scl_attached',
    ]);
  });

  it('exposes the setup reason to onError', async () => {
    const connector = 'mcp.example.com/setup-reason';
    fetchMock
      .mockResolvedValueOnce(jsonMissingConnectorResponse())
      .mockResolvedValueOnce(jsonSetupRequiredResponse('ambiguous'));
    const onError = vi.fn(() => undefined);

    const definition = connect({
      connector,
      autoProvision: true,
      onError,
    }) as InteractiveAuthorizationDefinition;

    await expect(
      definition.getToken({ principal: PRINCIPAL, connection: CONNECTION })
    ).rejects.toMatchObject({ reason: 'connector_setup_required' });
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'ConnectorSetupRequiredError',
        reason: 'ambiguous',
        status: 409,
      }),
      'getToken'
    );
  });

  it('exposes the connector a removal applies to onError', async () => {
    const connector = 'mcp.example.com/removed';
    fetchMock
      .mockResolvedValueOnce(jsonMissingConnectorResponse())
      .mockResolvedValueOnce(
        jsonSetupRequiredResponse('attachment_removed', 'scl_removed')
      );
    const onError = vi.fn(() => undefined);

    const definition = connect({
      connector,
      autoProvision: true,
      onError,
    }) as InteractiveAuthorizationDefinition;

    await expect(
      definition.getToken({ principal: PRINCIPAL, connection: CONNECTION })
    ).rejects.toMatchObject({
      reason: 'connector_setup_required',
      retryable: false,
    });
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'ConnectorSetupRequiredError',
        reason: 'attachment_removed',
        connectorId: 'scl_removed',
      }),
      'getToken'
    );
  });

  it('reports in-progress provisioning as a retryable failure', async () => {
    const connector = 'mcp.example.com/in-progress';
    fetchMock
      .mockResolvedValueOnce(jsonMissingConnectorResponse())
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              code: 'connector_provisioning_in_progress',
              message:
                'Connector provisioning is in progress. Retry the request.',
              retryable: true,
            },
          }),
          { status: 503, headers: { 'Content-Type': 'application/json' } }
        )
      );

    const definition = connect({
      connector,
      autoProvision: true,
    }) as InteractiveAuthorizationDefinition;

    await expect(
      definition.getToken({ principal: PRINCIPAL, connection: CONNECTION })
    ).rejects.toMatchObject({
      name: 'ConnectionAuthorizationFailedError',
      reason: 'connector_provisioning_in_progress',
      retryable: true,
    });
  });

  it('serves cached tokens without an OIDC lookup after provisioning', async () => {
    const connector = 'mcp.example.com/hot-path';
    fetchMock
      .mockResolvedValueOnce(jsonMissingConnectorResponse())
      .mockResolvedValueOnce(jsonProvisionResponse(connector, 'scl_hot_path'))
      .mockResolvedValueOnce(jsonTokenResponse('tok_hot', connector));

    const definition = connect({
      connector,
      autoProvision: true,
    }) as InteractiveAuthorizationDefinition;

    await definition.getToken({ principal: PRINCIPAL, connection: CONNECTION });
    const oidcCalls = vi.mocked(getVercelOidcToken).mock.calls.length;
    const cached = await definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });

    expect(cached.token).toBe('tok_hot');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(vi.mocked(getVercelOidcToken).mock.calls).toHaveLength(oidcCalls);
  });

  it('shares one provisioning request between concurrent misses', async () => {
    const connector = 'mcp.example.com/concurrent';
    const provision = deferredResponse();
    let issued = 0;
    fetchMock.mockImplementation(async (url: string) => {
      if (url === MANAGED_OAUTH_URL) {
        return provision.promise;
      }
      if (url.endsWith('/scl_concurrent')) {
        issued += 1;
        return jsonTokenResponse(`tok_${issued}`, connector);
      }
      return jsonMissingConnectorResponse();
    });

    const definition = connect({
      connector,
      validate: true,
      autoProvision: true,
    }) as InteractiveAuthorizationDefinition;

    const pending = Promise.all([
      definition.getToken({ principal: PRINCIPAL, connection: CONNECTION }),
      definition.getToken({ principal: PRINCIPAL, connection: CONNECTION }),
    ]);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    provision.resolve(jsonProvisionResponse(connector, 'scl_concurrent'));
    const results = await pending;

    expect(results.map(result => result.token).sort()).toEqual([
      'tok_1',
      'tok_2',
    ]);
    expect(provisionCalls(fetchMock)).toBe(1);
  });

  it('reuses a replacement another caller provisioned for a rejected id', async () => {
    const connector = 'mcp.example.com/replaced';
    fetchMock
      .mockResolvedValueOnce(jsonMissingConnectorResponse())
      .mockResolvedValueOnce(jsonProvisionResponse(connector, 'scl_stale'))
      .mockResolvedValueOnce(jsonTokenResponse('tok_stale', connector));

    const definition = connect({
      connector,
      validate: true,
      autoProvision: true,
    }) as InteractiveAuthorizationDefinition;
    await definition.getToken({ principal: PRINCIPAL, connection: CONNECTION });

    // Both callers try the stale id. The first rejection arrives at once and
    // its caller provisions a replacement; the second arrives only after
    // that, so its caller must reuse the replacement instead of
    // provisioning again.
    const lateRejection = deferredResponse();
    let staleAttempts = 0;
    fetchMock.mockImplementation(async (url: string) => {
      if (url === MANAGED_OAUTH_URL) {
        return jsonProvisionResponse(connector, 'scl_fresh');
      }
      if (url.endsWith('/scl_fresh')) {
        return jsonTokenResponse('tok_fresh', connector);
      }
      staleAttempts += 1;
      return staleAttempts === 1
        ? jsonUnlinkedResponse()
        : lateRejection.promise;
    });

    const early = definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });
    const late = definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });
    await expect(early).resolves.toMatchObject({ token: 'tok_fresh' });
    lateRejection.resolve(jsonUnlinkedResponse());
    await expect(late).resolves.toMatchObject({ token: 'tok_fresh' });

    // One provisioning request for the initial miss and one replacement.
    expect(provisionCalls(fetchMock)).toBe(2);
  });

  it('returns to the UID once the provisioned id expires', async () => {
    const connector = 'mcp.example.com/expiring';
    fetchMock
      .mockResolvedValueOnce(jsonMissingConnectorResponse())
      .mockResolvedValueOnce(jsonProvisionResponse(connector, 'scl_expiring'))
      .mockResolvedValueOnce(jsonTokenResponse('tok_by_id', connector))
      .mockResolvedValueOnce(jsonTokenResponse('tok_by_uid', connector));
    vi.useFakeTimers({ toFake: ['Date'] });

    try {
      const definition = connect({
        connector,
        validate: true,
        autoProvision: true,
      }) as InteractiveAuthorizationDefinition;

      const first = await definition.getToken({
        principal: PRINCIPAL,
        connection: CONNECTION,
      });
      vi.setSystemTime(Date.now() + 6 * 60 * 1000);
      const second = await definition.getToken({
        principal: PRINCIPAL,
        connection: CONNECTION,
      });

      expect(first.token).toBe('tok_by_id');
      expect(second.token).toBe('tok_by_uid');
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        'https://api.vercel.com/v1/connect/token/mcp.example.com%2Fexpiring',
        MANAGED_OAUTH_URL,
        'https://api.vercel.com/v1/connect/token/scl_expiring',
        'https://api.vercel.com/v1/connect/token/mcp.example.com%2Fexpiring',
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips provisioning for opaque connector ids', async () => {
    fetchMock.mockResolvedValueOnce(jsonTokenResponse('tok_opaque'));

    const definition = connect({
      connector: 'scl_existing',
      autoProvision: true,
    }) as InteractiveAuthorizationDefinition;

    const result = await definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });

    expect(result.token).toBe('tok_opaque');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://api.vercel.com/v1/connect/token/scl_existing'
    );
  });

  it('does not provision for unrelated token errors', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: 'forbidden',
            message: 'Connector is not enabled for this environment',
          },
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const definition = connect({
      connector: 'linear-not-enabled',
      autoProvision: true,
    }) as InteractiveAuthorizationDefinition;

    await expect(
      definition.getToken({
        principal: PRINCIPAL,
        connection: CONNECTION,
      })
    ).rejects.toThrow('Connector is not enabled for this environment');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://api.vercel.com/v1/connect/token/linear-not-enabled'
    );
  });

  it('does not provision by default', async () => {
    const connector = 'mcp.example.com/manual-link';
    fetchMock.mockResolvedValueOnce(jsonUnlinkedResponse());

    const definition = connect(connector) as InteractiveAuthorizationDefinition;

    await expect(
      definition.getToken({
        principal: PRINCIPAL,
        connection: CONNECTION,
      })
    ).rejects.toThrow('Connector is not linked to this project');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://api.vercel.com/v1/connect/token/mcp.example.com%2Fmanual-link'
    );
  });

  it('does not create a missing connector by default', async () => {
    const connector = 'mcp.example.com/missing';
    fetchMock.mockResolvedValueOnce(jsonMissingConnectorResponse());

    const definition = connect(connector) as InteractiveAuthorizationDefinition;

    await expect(
      definition.getToken({
        principal: PRINCIPAL,
        connection: CONNECTION,
      })
    ).rejects.toThrow('Connector not found');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://api.vercel.com/v1/connect/token/mcp.example.com%2Fmissing'
    );
  });
});

describe('connect() adapter evict', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(getVercelOidcToken).mockResolvedValue('oidc_token');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('keeps tokens for different Vercel credentials apart and evicts only its own', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonTokenResponse('tok_team_a'))
      .mockResolvedValueOnce(jsonTokenResponse('tok_team_b'))
      .mockResolvedValueOnce(jsonTokenResponse('tok_team_a_fresh'));
    type EvictableDefinition = InteractiveAuthorizationDefinition & {
      readonly evict: (opts: {
        readonly principal: ConnectionPrincipal;
        readonly connection?: EveConnectionAuthorizationContext;
      }) => Promise<void>;
    };
    const teamA = connect({
      connector: 'oauth/connection-auth-evict-teams',
      autoProvision: false,
      connectOptions: { vercelToken: 'team_a_oidc' },
    }) as EvictableDefinition;
    const teamB = connect({
      connector: 'oauth/connection-auth-evict-teams',
      autoProvision: false,
      connectOptions: { vercelToken: 'team_b_oidc' },
    }) as EvictableDefinition;
    const args = { principal: PRINCIPAL, connection: CONNECTION };

    expect((await teamA.getToken(args)).token).toBe('tok_team_a');
    expect((await teamB.getToken(args)).token).toBe('tok_team_b');

    await teamA.evict(args);

    expect((await teamA.getToken(args)).token).toBe('tok_team_a_fresh');
    expect((await teamB.getToken(args)).token).toBe('tok_team_b');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('purges the connector token cache so the next getToken re-fetches', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonTokenResponse('tok_stale'))
      .mockResolvedValueOnce(jsonTokenResponse('tok_fresh'));

    const definition = connect({
      connector: 'oauth/connection-auth-evict',
      autoProvision: false,
    }) as InteractiveAuthorizationDefinition & {
      readonly evict: (opts: {
        readonly principal: ConnectionPrincipal;
        readonly connection?: EveConnectionAuthorizationContext;
      }) => Promise<void>;
    };

    const first = await definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });
    // Without eviction this would serve `tok_stale` from the cache.
    const cached = await definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });

    await definition.evict({ principal: PRINCIPAL, connection: CONNECTION });
    const refetched = await definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });

    expect(first.token).toBe('tok_stale');
    expect(cached.token).toBe('tok_stale');
    expect(refetched.token).toBe('tok_fresh');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('evicts and revokes the provisioned connector id', async () => {
    const connector = 'mcp.example.com/evict-provisioned';
    fetchMock
      .mockResolvedValueOnce(jsonMissingConnectorResponse())
      .mockResolvedValueOnce(jsonProvisionResponse(connector, 'scl_evict_me'))
      .mockResolvedValueOnce(jsonTokenResponse('tok_stale', connector))
      .mockResolvedValueOnce(jsonTokenResponse('tok_fresh', connector))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));

    const definition = connect({
      connector,
      autoProvision: true,
    }) as InteractiveAuthorizationDefinition & {
      readonly evict: (opts: {
        readonly principal: ConnectionPrincipal;
        readonly connection?: EveConnectionAuthorizationContext;
        readonly revoke?: boolean;
      }) => Promise<void>;
    };

    const first = await definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });
    await definition.evict({ principal: PRINCIPAL, connection: CONNECTION });
    const refetched = await definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });
    await definition.evict({
      principal: PRINCIPAL,
      connection: CONNECTION,
      revoke: true,
    });

    expect(first.token).toBe('tok_stale');
    expect(refetched.token).toBe('tok_fresh');
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://api.vercel.com/v1/connect/token/mcp.example.com%2Fevict-provisioned',
      'https://api.vercel.com/v1/connect/connectors/managed/oauth',
      'https://api.vercel.com/v1/connect/token/scl_evict_me',
      'https://api.vercel.com/v1/connect/token/scl_evict_me',
      'https://api.vercel.com/v1/connect/connectors/scl_evict_me/tokens',
    ]);
  });

  it('evicts a provisioned token from a separate definition', async () => {
    const connector = 'mcp.example.com/evict-elsewhere';
    fetchMock
      .mockResolvedValueOnce(jsonMissingConnectorResponse())
      .mockResolvedValueOnce(jsonProvisionResponse(connector, 'scl_elsewhere'))
      .mockResolvedValueOnce(jsonTokenResponse('tok_stale', connector))
      .mockResolvedValueOnce(jsonTokenResponse('tok_fresh', connector));

    const provisioner = connect({
      connector,
      autoProvision: true,
    }) as InteractiveAuthorizationDefinition;
    const evictor = connect({ connector, autoProvision: true });

    const first = await provisioner.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });
    await evictor.evict({ principal: PRINCIPAL });
    const refetched = await provisioner.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });

    expect(first.token).toBe('tok_stale');
    expect(refetched.token).toBe('tok_fresh');
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://api.vercel.com/v1/connect/token/mcp.example.com%2Fevict-elsewhere',
      MANAGED_OAUTH_URL,
      'https://api.vercel.com/v1/connect/token/scl_elsewhere',
      'https://api.vercel.com/v1/connect/token/scl_elsewhere',
    ]);
  });

  it('revokes the provisioned connector id without a connection', async () => {
    const connector = 'mcp.example.com/revoke-without-connection';
    fetchMock
      .mockResolvedValueOnce(jsonMissingConnectorResponse())
      .mockResolvedValueOnce(
        jsonProvisionResponse(connector, 'scl_revoke_no_connection')
      )
      .mockResolvedValueOnce(jsonTokenResponse('tok_provisioned', connector))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));

    const definition = connect({
      connector,
      autoProvision: true,
    }) as InteractiveAuthorizationDefinition & {
      readonly evict: (opts: {
        readonly principal: ConnectionPrincipal;
        readonly revoke?: boolean;
      }) => Promise<void>;
    };

    await definition.getToken({ principal: PRINCIPAL, connection: CONNECTION });
    await definition.evict({ principal: PRINCIPAL, revoke: true });

    expect(fetchMock.mock.calls[3][0]).toBe(
      'https://api.vercel.com/v1/connect/connectors/scl_revoke_no_connection/tokens'
    );
  });

  it('revokes by UID without a connection when provisioned ids are ambiguous', async () => {
    const connector = 'mcp.example.com/revoke-ambiguous';
    const otherConnection = { url: 'https://mcp.example.com/other' };
    fetchMock
      .mockResolvedValueOnce(jsonMissingConnectorResponse())
      .mockResolvedValueOnce(
        jsonProvisionResponse(connector, 'scl_ambiguous_a')
      )
      .mockResolvedValueOnce(jsonTokenResponse('tok_a', connector))
      .mockResolvedValueOnce(jsonMissingConnectorResponse())
      .mockResolvedValueOnce(
        jsonProvisionResponse(connector, 'scl_ambiguous_b')
      )
      .mockResolvedValueOnce(jsonTokenResponse('tok_b', connector))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));

    const definition = connect({
      connector,
      validate: true,
      autoProvision: true,
    }) as InteractiveAuthorizationDefinition & {
      readonly evict: (opts: {
        readonly principal: ConnectionPrincipal;
        readonly revoke?: boolean;
      }) => Promise<void>;
    };

    await definition.getToken({ principal: PRINCIPAL, connection: CONNECTION });
    await definition.getToken({
      principal: PRINCIPAL,
      connection: otherConnection,
    });
    await definition.evict({ principal: PRINCIPAL, revoke: true });

    expect(fetchMock.mock.calls[6][0]).toBe(
      'https://api.vercel.com/v1/connect/connectors/mcp.example.com%2Frevoke-ambiguous/tokens'
    );
  });

  it('revokes by UID when autoProvision is off even if another definition provisioned', async () => {
    const connector = 'mcp.example.com/revoke-opted-out';
    fetchMock
      .mockResolvedValueOnce(jsonMissingConnectorResponse())
      .mockResolvedValueOnce(jsonProvisionResponse(connector, 'scl_other_def'))
      .mockResolvedValueOnce(jsonTokenResponse('tok_other', connector))
      .mockResolvedValueOnce(jsonTokenResponse('tok_opted_out', connector))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));

    const provisioner = connect({
      connector,
      autoProvision: true,
    }) as InteractiveAuthorizationDefinition;
    const optedOut = connect({
      connector,
      validate: true,
      autoProvision: false,
    }) as InteractiveAuthorizationDefinition & {
      readonly evict: (opts: {
        readonly principal: ConnectionPrincipal;
        readonly connection?: EveConnectionAuthorizationContext;
        readonly revoke?: boolean;
      }) => Promise<void>;
    };

    await provisioner.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });
    await optedOut.getToken({ principal: PRINCIPAL, connection: CONNECTION });
    await optedOut.evict({
      principal: PRINCIPAL,
      connection: CONNECTION,
      revoke: true,
    });

    expect(fetchMock.mock.calls.map(([url]) => url).slice(3)).toEqual([
      'https://api.vercel.com/v1/connect/token/mcp.example.com%2Frevoke-opted-out',
      'https://api.vercel.com/v1/connect/connectors/mcp.example.com%2Frevoke-opted-out/tokens',
    ]);
  });

  it('tears the grant down at Connect when called with revoke:true', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonTokenResponse('tok_initial'))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(jsonTokenResponse('tok_reauthorized'));

    const definition = connect({
      connector: 'oauth/connection-auth-revoke',
      autoProvision: false,
    }) as InteractiveAuthorizationDefinition & {
      readonly evict: (opts: {
        readonly principal: ConnectionPrincipal;
        readonly connection?: EveConnectionAuthorizationContext;
        readonly revoke?: boolean;
      }) => Promise<void>;
    };

    const first = await definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });
    await definition.evict({
      principal: PRINCIPAL,
      connection: CONNECTION,
      revoke: true,
    });
    const refetched = await definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });

    expect(first.token).toBe('tok_initial');
    expect(refetched.token).toBe('tok_reauthorized');

    const [revokeUrl, revokeInit] = fetchMock.mock.calls[1];
    expect(revokeUrl).toBe(
      'https://api.vercel.com/v1/connect/connectors/oauth%2Fconnection-auth-revoke/tokens'
    );
    expect(revokeInit).toMatchObject({ method: 'DELETE' });
    expect(JSON.parse(revokeInit.body as string)).toMatchObject({
      subject: { type: 'user', id: PRINCIPAL.id },
    });
  });

  it('falls back to a local cache drop when the revoke request fails', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonTokenResponse('tok_before'))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code: 'server_error' } }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      .mockResolvedValueOnce(jsonTokenResponse('tok_after'));

    const definition = connect({
      connector: 'oauth/connection-auth-revoke-fallback',
      autoProvision: false,
    }) as InteractiveAuthorizationDefinition & {
      readonly evict: (opts: {
        readonly principal: ConnectionPrincipal;
        readonly connection?: EveConnectionAuthorizationContext;
        readonly revoke?: boolean;
      }) => Promise<void>;
    };

    const before = await definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });
    // A failed revoke must not throw out of evict.
    await expect(
      definition.evict({
        principal: PRINCIPAL,
        connection: CONNECTION,
        revoke: true,
      })
    ).resolves.toBeUndefined();
    const after = await definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });

    expect(before.token).toBe('tok_before');
    expect(after.token).toBe('tok_after');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe('connect() adapter cached token errors', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(getVercelOidcToken).mockResolvedValue('oidc_token');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('completeAuthorization asks Connect again instead of serving an error cached before the consent', async () => {
    const connector = 'oauth/complete-after-cached-error';
    fetchMock
      .mockResolvedValueOnce(jsonUserAuthorizationRequiredResponse())
      .mockResolvedValueOnce(jsonTokenResponse('tok_after_consent', connector));

    const definition = connect(connector) as InteractiveAuthorizationDefinition;

    await expect(
      definition.getToken({ principal: PRINCIPAL, connection: CONNECTION })
    ).rejects.toMatchObject({ name: 'ConnectionAuthorizationRequiredError' });
    // A second getToken in the consent window gets the cached error.
    await expect(
      definition.getToken({ principal: PRINCIPAL, connection: CONNECTION })
    ).rejects.toMatchObject({ name: 'ConnectionAuthorizationRequiredError' });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const result = await definition.completeAuthorization({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });

    expect(result.token).toBe('tok_after_consent');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('completeAuthorization asks Connect again during the wait after HTTP 429', async () => {
    const connector = 'oauth/complete-after-rate-limit';
    fetchMock
      .mockResolvedValueOnce(jsonRateLimitedResponse())
      .mockResolvedValueOnce(
        jsonTokenResponse('tok_after_rate_limit', connector)
      );

    const definition = connect(connector) as InteractiveAuthorizationDefinition;

    await expect(
      definition.getToken({ principal: PRINCIPAL, connection: CONNECTION })
    ).rejects.toMatchObject({ status: 429, code: 'rate_limited' });
    // A second getToken in the wait gets the cached error.
    await expect(
      definition.getToken({ principal: PRINCIPAL, connection: CONNECTION })
    ).rejects.toMatchObject({ status: 429, code: 'rate_limited' });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const result = await definition.completeAuthorization({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });

    expect(result.token).toBe('tok_after_rate_limit');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('validate: true asks Connect on each getToken, also during the wait after HTTP 429', async () => {
    const connector = 'oauth/validate-during-rate-limit';
    fetchMock
      .mockResolvedValueOnce(jsonRateLimitedResponse())
      .mockResolvedValueOnce(jsonTokenResponse('tok_validated', connector));

    const definition = connect({
      connector,
      validate: true,
    }) as InteractiveAuthorizationDefinition;

    await expect(
      definition.getToken({ principal: PRINCIPAL, connection: CONNECTION })
    ).rejects.toMatchObject({ status: 429, code: 'rate_limited' });
    const result = await definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });

    expect(result.token).toBe('tok_validated');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('connect() adapter subject mapping', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(getVercelOidcToken).mockResolvedValue('oidc_token');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('passes the principal and connection context to createSubject and sends its return as the token subject', async () => {
    fetchMock.mockResolvedValueOnce(jsonTokenResponse('tok_create_subject'));

    const createSubject = vi.fn(
      (
        principal: ConnectionPrincipal,
        ctx: EveConnectionAuthorizationContext
      ) => ({
        type: 'jwt-bearer' as const,
        sub: principal.type === 'user' ? principal.id : 'app',
        aud: ctx.url,
      })
    );

    const definition = connect({
      connector: 'oauth/subject-create',
      autoProvision: false,
      createSubject,
    }) as InteractiveAuthorizationDefinition;

    const result = await definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });

    expect(result.token).toBe('tok_create_subject');
    expect(createSubject).toHaveBeenCalledTimes(1);
    expect(createSubject).toHaveBeenCalledWith(PRINCIPAL, CONNECTION);

    const [tokenUrl, tokenInit] = fetchMock.mock.calls[0];
    expect(tokenUrl).toBe(
      'https://api.vercel.com/v1/connect/token/oauth%2Fsubject-create'
    );
    expect(JSON.parse(tokenInit.body as string)).toMatchObject({
      subject: {
        type: 'jwt-bearer',
        sub: PRINCIPAL.type === 'user' ? PRINCIPAL.id : 'app',
        aud: CONNECTION.url,
      },
    });
  });

  it('threads the connection context into startAuthorization subjects', async () => {
    fetchMock.mockResolvedValueOnce(jsonAuthorizationResponse('req_1'));

    const createSubject = vi.fn(
      (
        _principal: ConnectionPrincipal,
        ctx: EveConnectionAuthorizationContext
      ) => ({
        type: 'jwt-bearer' as const,
        sub: 'user_evict',
        additionalClaims: { server_url: ctx.url },
      })
    );

    const definition = connect({
      connector: 'oauth/subject-start-auth',
      autoProvision: false,
      createSubject,
    }) as InteractiveAuthorizationDefinition;

    const { challenge } = await definition.startAuthorization({
      principal: PRINCIPAL,
      connection: CONNECTION,
      callbackUrl: 'https://example.com/callback',
    });

    expect(challenge.url).toBe('https://connect.vercel.com/authorize/req_1');
    expect(createSubject).toHaveBeenCalledWith(PRINCIPAL, CONNECTION);

    const [authorizeUrl, authorizeInit] = fetchMock.mock.calls[0];
    expect(authorizeUrl).toBe(
      'https://api.vercel.com/v1/connect/authorize/oauth%2Fsubject-start-auth'
    );
    expect(JSON.parse(authorizeInit.body as string)).toMatchObject({
      subject: {
        type: 'jwt-bearer',
        sub: 'user_evict',
        additionalClaims: { server_url: CONNECTION.url },
      },
      returnUrl: 'https://example.com/callback',
    });
  });

  it('passes an HTTPS eve webhook as both browser callback and Connect completion webhook', async () => {
    fetchMock.mockResolvedValueOnce(jsonAuthorizationResponse('req_webhook'));

    const definition = connect({
      connector: 'oauth/eve-webhook',
      autoProvision: false,
    }) as InteractiveAuthorizationDefinition;

    await definition.startAuthorization({
      principal: PRINCIPAL,
      connection: CONNECTION,
      webhook: 'https://eve.example.com/hooks/authorization-complete',
    });

    const [authorizeUrl, authorizeInit] = fetchMock.mock.calls[0];
    expect(authorizeUrl).toBe(
      'https://api.vercel.com/v1/connect/authorize/oauth%2Feve-webhook'
    );
    expect(JSON.parse(authorizeInit.body as string)).toMatchObject({
      returnUrl: 'https://eve.example.com/hooks/authorization-complete',
      webhook: 'https://eve.example.com/hooks/authorization-complete',
      deviceCode: true,
    });
  });

  it('uses a localhost eve webhook only as the browser callback for local development', async () => {
    fetchMock.mockResolvedValueOnce(jsonAuthorizationResponse('req_localhost'));

    const definition = connect({
      connector: 'oauth/eve-webhook-localhost',
      autoProvision: false,
    }) as InteractiveAuthorizationDefinition;

    await definition.startAuthorization({
      principal: PRINCIPAL,
      connection: CONNECTION,
      webhook: 'http://localhost:3000/hooks/authorization-complete',
    });

    const [, authorizeInit] = fetchMock.mock.calls[0];
    const body = JSON.parse(authorizeInit.body as string);
    expect(body).toMatchObject({
      returnUrl: 'http://localhost:3000/hooks/authorization-complete',
      deviceCode: true,
    });
    expect(body).not.toHaveProperty('webhook');
  });

  it('prefers createSubject over principalToSubject when both are set', async () => {
    fetchMock.mockResolvedValueOnce(jsonTokenResponse('tok_precedence'));

    const createSubject = vi.fn(() => ({
      type: 'jwt-bearer' as const,
      sub: 'from_create_subject',
    }));
    const principalToSubject = vi.fn(() => ({
      type: 'user' as const,
      id: 'from_principal_to_subject',
    }));

    const definition = connect({
      connector: 'oauth/subject-precedence',
      autoProvision: false,
      createSubject,
      principalToSubject,
    }) as InteractiveAuthorizationDefinition;

    await definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });

    expect(createSubject).toHaveBeenCalledWith(PRINCIPAL, CONNECTION);
    expect(principalToSubject).not.toHaveBeenCalled();

    const [, tokenInit] = fetchMock.mock.calls[0];
    expect(JSON.parse(tokenInit.body as string)).toMatchObject({
      subject: { type: 'jwt-bearer', sub: 'from_create_subject' },
    });
  });

  it('still honors the deprecated principalToSubject when createSubject is unset', async () => {
    fetchMock.mockResolvedValueOnce(jsonTokenResponse('tok_legacy_hook'));

    const principalToSubject = vi.fn(() => ({
      type: 'user' as const,
      id: 'legacy_mapped_id',
      issuer: 'https://legacy.example.com',
    }));

    const definition = connect({
      connector: 'oauth/subject-legacy',
      autoProvision: false,
      principalToSubject,
    }) as InteractiveAuthorizationDefinition;

    await definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });

    expect(principalToSubject).toHaveBeenCalledWith(PRINCIPAL);

    const [, tokenInit] = fetchMock.mock.calls[0];
    expect(JSON.parse(tokenInit.body as string)).toMatchObject({
      subject: {
        type: 'user',
        id: 'legacy_mapped_id',
        issuer: 'https://legacy.example.com',
      },
    });
  });

  it('falls back to the default principal mapping when neither hook is set', async () => {
    fetchMock.mockResolvedValueOnce(jsonTokenResponse('tok_default'));

    const definition = connect({
      connector: 'oauth/subject-default',
      autoProvision: false,
    }) as InteractiveAuthorizationDefinition;

    await definition.getToken({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });

    const [, tokenInit] = fetchMock.mock.calls[0];
    expect(JSON.parse(tokenInit.body as string)).toMatchObject({
      subject: {
        type: 'user',
        id: 'user_evict',
        issuer: 'https://oidc.vercel.com',
      },
    });
  });
});

describe('connect() adapter authorization display name', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(getVercelOidcToken).mockResolvedValue('oidc_token');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('threads the service display name reported by Connect onto the challenge as displayName', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonAuthorizeResponse({ connector: SALESFORCE_CONNECTOR })
    );

    const definition = connect({
      connector: 'oauth/connection-auth-display-name',
      autoProvision: false,
    });
    const { challenge } = await definition.startAuthorization({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });

    // The service name ("Sign in with Salesforce"), not the connector's
    // own name — the consent screen identifies the specific app.
    expect(challenge).toMatchObject({
      url: 'https://connect.vercel.com/authorize/abc',
      displayName: 'Salesforce',
    });
  });

  it('falls back to the connector name when the service has no display name', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonAuthorizeResponse({
        connector: { ...SALESFORCE_CONNECTOR, serviceName: undefined },
      })
    );

    const definition = connect({
      connector: 'oauth/connection-auth-unknown-service',
      autoProvision: false,
    });
    const { challenge } = await definition.startAuthorization({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });

    expect(challenge).toMatchObject({ displayName: 'Acme GTM Bot' });
  });

  it('prefers the author-provided displayName over the server-reported names', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonAuthorizeResponse({ connector: SALESFORCE_CONNECTOR })
    );

    const definition = connect({
      connector: 'oauth/connection-auth-display-name-override',
      autoProvision: false,
      displayName: 'Sales Cloud',
    });
    const { challenge } = await definition.startAuthorization({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });

    expect(challenge).toMatchObject({ displayName: 'Sales Cloud' });
  });

  it('omits displayName when neither the author nor Connect provide one', async () => {
    fetchMock.mockResolvedValueOnce(jsonAuthorizeResponse());

    const definition = connect({
      connector: 'oauth/connection-auth-no-display-name',
      autoProvision: false,
    });
    const { challenge } = await definition.startAuthorization({
      principal: PRINCIPAL,
      connection: CONNECTION,
    });

    expect(challenge).not.toHaveProperty('displayName');
  });
});

const SALESFORCE_CONNECTOR = {
  id: 'scl_salesforce',
  uid: 'oauth/connection-auth-salesforce',
  type: 'oauth',
  service: 'salesforce',
  serviceName: 'Salesforce' as string | undefined,
  name: 'Acme GTM Bot',
};

function jsonAuthorizeResponse(extra?: {
  connector?: typeof SALESFORCE_CONNECTOR;
}): Response {
  return new Response(
    JSON.stringify({
      request: 'req_1',
      verifier: 'ver_1',
      url: 'https://connect.vercel.com/authorize/abc',
      deviceCode: 'ABCD-1234',
      ...extra,
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

function jsonAuthorizationResponse(request: string): Response {
  return new Response(
    JSON.stringify({
      request,
      verifier: `verifier_${request}`,
      url: `https://connect.vercel.com/authorize/${request}`,
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

function jsonTokenResponse(
  token: string,
  uid = 'oauth/connection-auth-evict'
): Response {
  return new Response(
    JSON.stringify({
      token,
      expiresAt: Date.now() + 60 * 60 * 1000,
      connector: {
        id: 'scl_evict',
        uid,
        method: 'oauth',
      },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

const MANAGED_OAUTH_URL =
  'https://api.vercel.com/v1/connect/connectors/managed/oauth';

function provisionCalls(fetchMock: ReturnType<typeof vi.fn>): number {
  return fetchMock.mock.calls.filter(([url]) => url === MANAGED_OAUTH_URL)
    .length;
}

function deferredResponse(): {
  readonly promise: Promise<Response>;
  readonly resolve: (response: Response) => void;
} {
  let resolve: (response: Response) => void = () => {};
  const promise = new Promise<Response>(settle => {
    resolve = settle;
  });
  return { promise, resolve };
}

function jsonProvisionResponse(uid: string, id = 'scl_provisioned'): Response {
  return new Response(
    JSON.stringify({
      id,
      uid,
      type: 'oauth',
    }),
    { status: 201, headers: { 'Content-Type': 'application/json' } }
  );
}

function jsonProjectUidUnavailableResponse(): Response {
  return new Response(
    JSON.stringify({
      error: {
        code: 'project_uid_unavailable',
        message: 'Project-local connector UIDs are not available.',
      },
    }),
    { status: 404, headers: { 'Content-Type': 'application/json' } }
  );
}

function jsonProjectUidForbiddenResponse(): Response {
  return new Response(
    JSON.stringify({
      error: {
        code: 'forbidden',
        message: '"projectUid" is not allowed for OIDC deployment tokens.',
      },
    }),
    { status: 403, headers: { 'Content-Type': 'application/json' } }
  );
}

function jsonProjectUidNoProjectResponse(): Response {
  return new Response(
    JSON.stringify({
      error: {
        code: 'bad_request',
        message: '"projectUid" requires "projectId".',
      },
    }),
    { status: 400, headers: { 'Content-Type': 'application/json' } }
  );
}

function jsonSetupRequiredResponse(
  reason: string,
  connectorId?: string
): Response {
  return new Response(
    JSON.stringify({
      error: {
        code: 'connector_setup_required',
        message:
          'This connector is not enabled for this project environment. Enable it in the project settings.',
        reason,
        retryable: false,
        ...(connectorId ? { connectorId } : {}),
      },
    }),
    { status: 409, headers: { 'Content-Type': 'application/json' } }
  );
}

function jsonRateLimitedResponse(): Response {
  return new Response(
    JSON.stringify({
      error: { code: 'rate_limited', message: 'Too many requests' },
    }),
    {
      status: 429,
      headers: { 'Content-Type': 'application/json', 'Retry-After': '60' },
    }
  );
}

function jsonUserAuthorizationRequiredResponse(): Response {
  return new Response(
    JSON.stringify({
      error: {
        code: 'user_authorization_required',
        message: 'User authorization is required',
      },
    }),
    { status: 403, headers: { 'Content-Type': 'application/json' } }
  );
}

function jsonMissingConnectorResponse(): Response {
  return new Response(
    JSON.stringify({
      error: { code: 'not_found', message: 'Connector not found' },
    }),
    { status: 404, headers: { 'Content-Type': 'application/json' } }
  );
}

function jsonUnlinkedResponse(): Response {
  return new Response(
    JSON.stringify({
      error: {
        code: 'forbidden',
        message: 'Connector is not linked to this project',
      },
    }),
    { status: 403, headers: { 'Content-Type': 'application/json' } }
  );
}
