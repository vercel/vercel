import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Org } from '@vercel-internals/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type Client from '../../../../src/util/client';
import { connectTunnel } from '../../../../src/util/dev/tunnel/client';
import { TunnelError } from '../../../../src/util/dev/tunnel/errors';
import {
  PublicAliasError,
  proxyDeployer,
} from '../../../../src/util/dev/tunnel/proxy';
import { rememberProxy } from '../../../../src/util/dev/tunnel/reuse';
import { startTunnel } from '../../../../src/util/dev/tunnel/start';

vi.mock('../../../../src/util/dev/tunnel/client', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../src/util/dev/tunnel/client')
  >()),
  connectTunnel: vi.fn(),
}));
vi.mock('../../../../src/util/dev/tunnel/proxy', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../src/util/dev/tunnel/proxy')
  >()),
  proxyDeployer: vi.fn(),
}));
vi.mock('../../../../src/util/get-user', () => ({
  default: vi.fn(async () => ({ id: 'user_1', username: 'eddie' })),
}));

const org = { id: 'team_1', slug: 'team', type: 'team' } as Org;
const LABEL = 'tun-team-project-k3j9x2m8q4w7';

let reservation: Record<string, string>;
let client: Client;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(connectTunnel).mockReturnValue({
    ready: Promise.resolve(),
    done: new Promise(() => {}),
    close: vi.fn(),
  });
  vi.mocked(proxyDeployer).mockReturnValue(
    Object.assign(
      vi.fn(async () => 'https://proxy.vercel.app'),
      {
        beforeConnect: vi.fn(async () => {}),
        release: vi.fn(async () => {}),
      }
    )
  );
  reservation = {
    relayUrl: 'https://tunnel-sfo1.vercel-infra-staging.com',
    clientToken: 'client',
    serverToken: 'server',
    aliasLabel: LABEL,
  };
  client = { fetch: vi.fn(async () => reservation) } as unknown as Client;
});

const start = (aliasLabel?: string) =>
  startTunnel({
    client,
    org,
    projectId: 'prj_1',
    projectName: 'project',
    target: 'http://127.0.0.1:3000',
    aliasLabel,
  });

describe('startTunnel', () => {
  it('deploys the proxy under the label api-dev-tunnel names the URL', async () => {
    await start();

    expect(client.fetch).toHaveBeenCalledWith('/v1/dev-tunnel', {
      method: 'POST',
      accountId: org.id,
      body: { projectId: 'prj_1' },
    });
    expect(vi.mocked(proxyDeployer).mock.calls[0][0].alias).toEqual({
      label: LABEL,
      chosen: false,
      resumed: undefined,
      userId: 'user_1',
    });
  });

  it("asks for --tunnel's name, which is leased", async () => {
    reservation.aliasLabel = 'demo-k3j9x2m8q4w7';

    await start('demo');

    expect(client.fetch).toHaveBeenCalledWith(
      '/v1/dev-tunnel',
      expect.objectContaining({ body: { projectId: 'prj_1', alias: 'demo' } })
    );
    expect(vi.mocked(proxyDeployer).mock.calls[0][0].alias).toMatchObject({
      label: 'demo-k3j9x2m8q4w7',
      chosen: true,
    });
  });

  it("keeps the proxy's own URL when the service names none", async () => {
    delete reservation.aliasLabel;

    await start();

    expect(vi.mocked(proxyDeployer).mock.calls[0][0].alias).toBeUndefined();
  });

  it('rejects a public alias before connecting the relay', async () => {
    vi.mocked(proxyDeployer).mockReturnValue(
      Object.assign(
        vi.fn(async () => 'https://proxy.vercel.app'),
        {
          beforeConnect: vi.fn(async () => {
            throw new Error('public alias');
          }),
          release: vi.fn(async () => {}),
        }
      )
    );

    await expect(start()).rejects.toThrow('public alias');
    expect(connectTunnel).not.toHaveBeenCalled();
  });

  it('stops the tunnel when new routes find a public alias', async () => {
    const publicAlias = new PublicAliasError('public alias');
    const proxyFor = vi.fn(async () => 'https://proxy.vercel.app');
    vi.mocked(proxyDeployer).mockReturnValue(
      Object.assign(proxyFor, {
        beforeConnect: vi.fn(async () => {}),
        release: vi.fn(async () => {}),
      })
    );
    const tunnel = await start();
    proxyFor.mockRejectedValueOnce(publicAlias);

    await expect(tunnel.setRoutes([{ src: '/a', dest: '/b' }])).rejects.toBe(
      publicAlias
    );
    await expect(tunnel.done).rejects.toBe(publicAlias);
    expect(
      vi.mocked(connectTunnel).mock.results[0].value.close
    ).toHaveBeenCalled();
  });

  it('keeps the tunnel when new routes fail to deploy', async () => {
    const proxyFor = vi.fn(async () => 'https://proxy.vercel.app');
    vi.mocked(proxyDeployer).mockReturnValue(
      Object.assign(proxyFor, {
        beforeConnect: vi.fn(async () => {}),
        release: vi.fn(async () => {}),
      })
    );
    const tunnel = await start();
    proxyFor.mockRejectedValueOnce(
      new TunnelError('Failed to deploy the tunnel proxy.')
    );

    await expect(tunnel.setRoutes([{ src: '/a', dest: '/b' }])).rejects.toThrow(
      'Failed to deploy the tunnel proxy.'
    );
    expect(
      vi.mocked(connectTunnel).mock.results[0].value.close
    ).not.toHaveBeenCalled();
  });

  it('deletes remembered proxies with a Deployment Protection Exception before connecting the relay', async () => {
    delete reservation.aliasLabel;
    const dir = await mkdtemp(join(tmpdir(), 'tunnel-start-'));
    const record = join(dir, 'proxy.json');
    await rememberProxy(record, {
      key: 'key',
      id: 'dpl_1',
      url: 'https://dpl_1.vercel.app',
      replaces: ['dpl_0'],
    });
    const { proxyDeployer: realProxyDeployer } = await vi.importActual<
      typeof import('../../../../src/util/dev/tunnel/proxy')
    >('../../../../src/util/dev/tunnel/proxy');
    vi.mocked(proxyDeployer).mockImplementation(options =>
      realProxyDeployer({ ...options, record })
    );
    const calls: string[] = [];
    client = {
      fetch: vi.fn(async (url: string, init?: { method?: string }) => {
        if (url === '/v1/dev-tunnel') return reservation;
        if (url === '/v1/projects/prj_1/deployment-protection-exceptions') {
          return {
            exceptions: ['dpl_0', 'dpl_1'].map(id => ({
              id,
              alias: `${id}.vercel.app`,
              protectionBypass: {
                '*': {
                  createdAt: 1,
                  createdBy: 'user_1',
                  scope: 'alias-protection-override',
                },
              },
              target: 'preview',
            })),
          };
        }
        if (init?.method === 'DELETE') {
          calls.push(`delete ${url.split('/').pop()}`);
          return {};
        }
        return { readyState: 'READY', createdAt: Date.now() };
      }),
    } as unknown as Client;
    vi.mocked(connectTunnel).mockImplementation(() => {
      calls.push('connect');
      return {
        ready: Promise.reject(new Error('relay closed')),
        done: new Promise(() => {}),
        close: vi.fn(),
      };
    });

    try {
      await expect(start()).rejects.toThrow('relay closed');
      expect(calls).toEqual(['delete dpl_1', 'delete dpl_0', 'connect']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
