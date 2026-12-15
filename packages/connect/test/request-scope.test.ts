import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getTokenResponse,
  revokeToken,
  deleteTokenCacheEntry,
} from '../src/token.js';
import { startAuthorization } from '../src/authorization.js';
import { experimental_startInstallation } from '../src/installation.js';
import { getConnectorMetadata } from '../src/connector.js';
import { discoverEvents, getSubscription } from '../src/mcp/events.js';
import {
  resolveProvisionScope,
  provisionEveOAuthConnector,
  findProvisionedConnector,
} from '../src/eve/provision-oauth-connector.js';
import type { ConnectOptions } from '../src/token.js';

vi.mock('@vercel/oidc', () => ({ getVercelOidcToken: vi.fn() }));
const params = { subject: { type: 'app' as const } };
const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset().mockImplementation(async () =>
    Response.json({
      token: 'access-token',
      expiresAt: Date.now() + 3600_000,
      id: 'scl_scoped',
    })
  );
});
afterEach(() => vi.unstubAllGlobals());

const requests: Record<string, (options: ConnectOptions) => Promise<unknown>> =
  {
    token: options =>
      getTokenResponse('scope-test', params, {
        ...options,
        forceRefresh: true,
      }),
    revoke: options => revokeToken('scope-test', params, options),
    authorization: options => startAuthorization('scope-test', params, options),
    installation: options =>
      experimental_startInstallation('scope-test', {}, options),
    metadata: options => getConnectorMetadata('scope-test', options),
    events: options =>
      discoverEvents('scope-test', { tokenParams: params }, options),
    subscription: options =>
      getSubscription('scope-test', { id: 'sub_test' }, options),
    provisioning: async options => {
      const scope = (await resolveProvisionScope(
        'scope-test',
        { url: 'https://example.com/mcp' },
        options
      ))!;
      await provisionEveOAuthConnector(scope, options);
      expect(await findProvisionedConnector('scope-test', options)).toBe(
        'scl_scoped'
      );
      expect(
        await findProvisionedConnector('scope-test', {
          ...options,
          teamId: 'other-team',
        })
      ).toBeUndefined();
    },
  };

describe.each(
  Object.entries(requests)
)('%s request scope', (_name, request) => {
  it.each([
    {},
    { teamId: 'team /?&' },
    { orgId: 'org /?&' },
    { teamId: 'team_both', orgId: 'org_both' },
  ])('forwards %j as query parameters', async scope => {
    await request({ vercelToken: 'vercel-token', region: 'sfo1', ...scope });
    const [endpoint, init] = fetchMock.mock.calls[0];
    const url = new URL(endpoint);
    expect(url.origin).toBe('https://api-sfo1.vercel.com');
    expect(url.searchParams.get('teamId')).toBe(scope.teamId ?? null);
    expect(url.searchParams.get('orgId')).toBe(scope.orgId ?? null);
    expect(init.headers.Authorization).toBe('Bearer vercel-token');
    if (init.body) {
      expect(JSON.parse(init.body)).not.toHaveProperty('teamId');
      expect(JSON.parse(init.body)).not.toHaveProperty('orgId');
    }
  });
});

it('isolates cached tokens and targeted eviction by team and org', async () => {
  const scopes = [
    {},
    { teamId: 'team_a' },
    { orgId: 'org_a' },
    { teamId: 'team_a', orgId: 'org_a' },
  ];
  for (const scope of scopes) {
    await getTokenResponse('cache-scope-test', params, {
      vercelToken: 'token',
      ...scope,
    });
  }
  expect(fetchMock).toHaveBeenCalledTimes(4);
  for (const scope of scopes) {
    await getTokenResponse('cache-scope-test', params, {
      vercelToken: 'token',
      ...scope,
    });
  }
  expect(fetchMock).toHaveBeenCalledTimes(4);
  deleteTokenCacheEntry('cache-scope-test', params, scopes[1]);
  for (const scope of scopes) {
    await getTokenResponse('cache-scope-test', params, {
      vercelToken: 'token',
      ...scope,
    });
  }
  expect(fetchMock).toHaveBeenCalledTimes(5);
});
