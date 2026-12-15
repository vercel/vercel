import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

const { getVercelOidcToken } = vi.hoisted(() => ({
  getVercelOidcToken: vi.fn<(...args: unknown[]) => Promise<string>>(),
}));
vi.mock('@vercel/oidc', () => ({ getVercelOidcToken }));

import { version } from '../../package.json';
import type { RequestParams } from '../../src/api-client/base-client.js';
import {
  getCredentials,
  type ResolvedCredentials,
} from '../../src/utils/get-credentials.js';

function jwt(claims: Record<string, unknown>): string {
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none' })}.${encode({ project_id: 'prj_test', ...claims })}.signature`;
}

const nowSeconds = () => Math.floor(Date.now() / 1000);
// Undici 8 requires Node.js >=22.19.0 and fails to load on Node.js 20.
const isNode20 = process.versions.node.startsWith('20.');

describe.skipIf(isNode20)('APIClient OIDC token refresh', () => {
  let APIClient: typeof import('../../src/api-client/api-client.js').APIClient;
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

  beforeAll(async () => {
    ({ APIClient } = await import('../../src/api-client/api-client.js'));
  });

  beforeEach(() => {
    getVercelOidcToken.mockReset();
    fetchMock = vi.fn<typeof fetch>(async () => new Response('{}'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const authHeader = (call: number) =>
    new Headers(fetchMock.mock.calls[call][1]?.headers).get('authorization');

  const client = (credentials: ResolvedCredentials) => {
    class TestClient extends APIClient {
      send(path = '/v1/drives', params?: RequestParams) {
        return this.request(path, params);
      }
    }

    return new TestClient({
      ...credentials,
      fetch: fetchMock,
    });
  };

  const oidcClient = async (token: string) => {
    getVercelOidcToken.mockResolvedValueOnce(token);
    const credentials = await getCredentials();
    getVercelOidcToken.mockClear();
    return client(credentials);
  };

  it('includes the package version in the SDK user agent', async () => {
    const token = jwt({ owner_id: 'team_1', exp: nowSeconds() + 3600 });
    const apiClient = await oidcClient(token);

    await apiClient.send();

    const headers = new Headers(fetchMock.mock.calls[0][1]?.headers);
    expect(headers.get('user-agent')).toContain(`vercel/drives/${version} `);
  });

  it('does not consult @vercel/oidc while the token is far from expiring', async () => {
    const token = jwt({ owner_id: 'team_1', exp: nowSeconds() + 3600 });
    const apiClient = await oidcClient(token);

    await apiClient.send();
    await apiClient.send();
    await apiClient.send();

    expect(getVercelOidcToken).not.toHaveBeenCalled();
    expect(authHeader(2)).toBe(`Bearer ${token}`);
  });

  it('refreshes once the token is within the refresh buffer, then reuses the new token', async () => {
    const stale = jwt({ owner_id: 'team_1', exp: nowSeconds() + 60 });
    const fresh = jwt({ owner_id: 'team_1', exp: nowSeconds() + 3600 });
    getVercelOidcToken.mockResolvedValue(fresh);
    const apiClient = await oidcClient(stale);

    await apiClient.send();
    await apiClient.send();

    expect(getVercelOidcToken).toHaveBeenCalledTimes(1);
    expect(getVercelOidcToken).toHaveBeenCalledWith({
      expirationBufferMs: 5 * 60 * 1000,
      team: 'team_1',
      project: 'prj_test',
    });
    expect(authHeader(0)).toBe(`Bearer ${fresh}`);
    expect(authHeader(1)).toBe(`Bearer ${fresh}`);
    const url = new URL(String(fetchMock.mock.calls[1][0]));
    expect(url.searchParams.get('teamId')).toBe('team_1');
  });

  it.each([
    { owner_id: 'team_2' },
    { owner_id: 'team_1', project_id: 'prj_other' },
  ])('keeps the current token when the refreshed scope differs %j', async claims => {
    const current = jwt({ owner_id: 'team_1', exp: nowSeconds() + 60 });
    getVercelOidcToken.mockResolvedValue(
      jwt({ ...claims, exp: nowSeconds() + 3600 })
    );
    const apiClient = await oidcClient(current);

    await apiClient.send();

    expect(getVercelOidcToken).toHaveBeenCalledTimes(1);
    expect(authHeader(0)).toBe(`Bearer ${current}`);
  });

  it('refreshes when a cached token approaches expiry over time', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const first = jwt({ owner_id: 'team_1', exp: nowSeconds() + 3600 });
    const second = jwt({ owner_id: 'team_1', exp: nowSeconds() + 7200 });
    getVercelOidcToken.mockResolvedValue(second);
    const apiClient = await oidcClient(first);

    await apiClient.send();
    expect(getVercelOidcToken).not.toHaveBeenCalled();

    // 56 minutes later the token has 4 minutes left: inside the 5 minute buffer.
    vi.setSystemTime(new Date('2026-01-01T00:56:00Z'));
    await apiClient.send();
    expect(getVercelOidcToken).toHaveBeenCalledTimes(1);
    expect(authHeader(1)).toBe(`Bearer ${second}`);
  });

  it('shares one refresh between concurrent requests', async () => {
    const stale = jwt({ owner_id: 'team_1', exp: nowSeconds() + 60 });
    const fresh = jwt({ owner_id: 'team_1', exp: nowSeconds() + 3600 });
    let resolveRefresh!: (token: string) => void;
    getVercelOidcToken.mockReturnValue(
      new Promise(resolve => (resolveRefresh = resolve))
    );
    const apiClient = await oidcClient(stale);

    const requests = Promise.all([
      apiClient.send(),
      apiClient.send(),
      apiClient.send(),
    ]);
    resolveRefresh(fresh);
    await requests;

    expect(getVercelOidcToken).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 3; i++) {
      expect(authHeader(i)).toBe(`Bearer ${fresh}`);
    }
  });

  it('keeps the current token and retries the refresh next time if it fails', async () => {
    const stale = jwt({ owner_id: 'team_1', exp: nowSeconds() + 60 });
    getVercelOidcToken.mockRejectedValue(new Error('no oidc context'));
    const apiClient = await oidcClient(stale);

    await apiClient.send();
    await apiClient.send();

    expect(getVercelOidcToken).toHaveBeenCalledTimes(2);
    expect(authHeader(1)).toBe(`Bearer ${stale}`);
  });

  it('checks on every request when the token has no exp claim', async () => {
    const token = jwt({ owner_id: 'team_1' });
    getVercelOidcToken.mockResolvedValue(token);
    const apiClient = await oidcClient(token);

    await apiClient.send();
    await apiClient.send();

    expect(getVercelOidcToken).toHaveBeenCalledTimes(2);
  });

  it.each([
    'opaque',
    'JWT',
  ])('keeps the supplied %s token and team', async format => {
    const token =
      format === 'opaque'
        ? 'personal-access-token'
        : jwt({ owner_id: 'team_other', exp: nowSeconds() + 3600 });
    const credentials = await getCredentials({
      token,
      teamId: 'team_explicit',
      projectId: 'prj_test',
    });
    const apiClient = client(credentials);

    await apiClient.send();
    await apiClient.send();

    expect(getVercelOidcToken).not.toHaveBeenCalled();
    expect(authHeader(0)).toBe(`Bearer ${token}`);
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.searchParams.get('teamId')).toBe('team_explicit');
  });
});
