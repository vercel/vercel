import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Org, Project } from '@vercel-internals/types';

// The real check for Deployment Protection runs here. Only the network and
// the read of the secret are replaced.
vi.mock('../../../../src/util/fetch', () => ({ default: vi.fn() }));
vi.mock('../../../../src/util/projects/get-project-by-id-or-name', () => ({
  default: vi.fn(),
}));
vi.mock('../../../../src/commands/curl/bypass-token', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../src/commands/curl/bypass-token')
  >()),
  getOrCreateDeploymentProtectionToken: vi.fn(),
}));

import fetch from '../../../../src/util/fetch';
import getProjectByIdOrName from '../../../../src/util/projects/get-project-by-id-or-name';
import { getOrCreateDeploymentProtectionToken } from '../../../../src/commands/curl/bypass-token';
import { verifyDeployment } from '../../../../src/util/deploy/verify-deployment';

const client = {} as any;
const deploymentUrl = 'https://report-abc123-acme.vercel.app';
const project = { id: 'prj_1', accountId: 'team_1' };
const org: Org = { type: 'team', id: 'team_1', slug: 'acme' };

/** The page that the proxy sends for Password Protection. */
function passwordPage() {
  return new Response('<title>Password required</title>', {
    status: 401,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

/** What the proxy sends when the request has `Accept: application/json`. */
function protectionResponse() {
  return new Response(
    JSON.stringify({ error: { code: '401', message: 'Protected deployment' } }),
    { status: 401, headers: { 'content-type': 'application/json' } }
  );
}

/** What the proxy sends for Vercel Authentication to a request with no login. */
function loginRedirect() {
  return new Response(null, {
    status: 302,
    headers: {
      location: `https://vercel.com/sso-api?url=${encodeURIComponent(deploymentUrl)}`,
    },
  });
}

function requests() {
  return vi.mocked(fetch).mock.calls.map(([input, init]) => ({
    url: String(input),
    headers: init?.headers,
  }));
}

describe('verifyDeployment() with the check for Deployment Protection', () => {
  beforeEach(() => {
    vi.mocked(fetch).mockReset();
    vi.mocked(getProjectByIdOrName).mockReset();
    vi.mocked(getProjectByIdOrName).mockResolvedValue({
      id: 'prj_1',
    } as Project);
    vi.mocked(getOrCreateDeploymentProtectionToken).mockReset();
    vi.mocked(getOrCreateDeploymentProtectionToken).mockResolvedValue(
      'bypass-secret'
    );
  });

  it('uses the secret after the proxy confirms Password Protection', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(passwordPage() as any)
      .mockResolvedValueOnce(protectionResponse() as any)
      .mockResolvedValueOnce(
        new Response('<title>Report</title>', {
          headers: { 'content-type': 'text/html' },
        }) as any
      );

    const result = await verifyDeployment(client, deploymentUrl, {
      project,
      org,
      protectionEnabled: true,
      deploymentUrl,
    });

    expect(requests()).toEqual([
      { url: deploymentUrl, headers: {} },
      { url: `${deploymentUrl}/`, headers: { accept: 'application/json' } },
      {
        url: deploymentUrl,
        headers: { 'x-vercel-protection-bypass': 'bypass-secret' },
      },
    ]);
    expect(result).toMatchObject({
      ok: true,
      statusCode: 200,
      title: 'Report',
    });
  });

  it('reads the secret after the proxy confirms Vercel Authentication behind a login redirect', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(loginRedirect() as any)
      .mockResolvedValueOnce(protectionResponse() as any)
      .mockResolvedValueOnce(
        new Response('<title>Report</title>', {
          headers: { 'content-type': 'text/html' },
        }) as any
      );

    const result = await verifyDeployment(client, deploymentUrl, {
      project,
      org,
      protectionEnabled: true,
      deploymentUrl,
    });

    expect(requests()).toEqual([
      { url: deploymentUrl, headers: {} },
      { url: `${deploymentUrl}/`, headers: { accept: 'application/json' } },
      {
        url: deploymentUrl,
        headers: { 'x-vercel-protection-bypass': 'bypass-secret' },
      },
    ]);
    expect(
      vi.mocked(getOrCreateDeploymentProtectionToken).mock.calls[0][2]
    ).toEqual({ createIfMissing: false });
    expect(result).toMatchObject({
      ok: true,
      statusCode: 200,
      title: 'Report',
      error: null,
    });
  });

  it('uses no secret when the proxy does not confirm the login redirect', async () => {
    // The app sent the redirect. The proxy has no protection response.
    vi.mocked(fetch)
      .mockResolvedValueOnce(loginRedirect() as any)
      .mockResolvedValueOnce(
        new Response('{}', {
          headers: { 'content-type': 'application/json' },
        }) as any
      );

    const result = await verifyDeployment(client, deploymentUrl, {
      project,
      org,
      protectionEnabled: true,
      deploymentUrl,
    });

    expect(getOrCreateDeploymentProtectionToken).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({
      ok: false,
      statusCode: 302,
      error: 'The URL redirects to the Vercel login page.',
    });
  });

  it('uses no secret for the 401 of Vercel Passport', async () => {
    // What the proxy sends to the CLI for Vercel Passport. The check for
    // Deployment Protection does not count it, so nothing creates a secret.
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        new Response('You must sign in\n\nUNAUTHORIZED\n', {
          status: 401,
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        }) as any
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: { code: '401', message: 'You must sign in' },
          }),
          { status: 401, headers: { 'content-type': 'application/json' } }
        ) as any
      );

    const result = await verifyDeployment(client, deploymentUrl, {
      project,
      org,
      protectionEnabled: true,
      deploymentUrl,
    });

    expect(getOrCreateDeploymentProtectionToken).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ ok: false, statusCode: 401, error: null });
  });

  it('uses no secret when the app returns its own 401', async () => {
    const appUnauthorized = () =>
      new Response(JSON.stringify({ error: 'unauthorized' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });
    vi.mocked(fetch).mockImplementation(async () => appUnauthorized() as any);

    const result = await verifyDeployment(client, deploymentUrl, {
      project,
      org,
      protectionEnabled: true,
      deploymentUrl,
    });

    expect(requests()).toEqual([
      { url: deploymentUrl, headers: {} },
      { url: `${deploymentUrl}/`, headers: { accept: 'application/json' } },
    ]);
    expect(getOrCreateDeploymentProtectionToken).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, statusCode: 401 });
  });
});
