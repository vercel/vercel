import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Org, Project } from '@vercel-internals/types';

vi.mock('../../../../src/util/fetch', () => ({ default: vi.fn() }));
vi.mock('../../../../src/util/projects/get-project-by-id-or-name', () => ({
  default: vi.fn(),
}));
vi.mock('../../../../src/commands/curl/bypass-token', () => ({
  getOrCreateDeploymentProtectionToken: vi.fn(),
  isProtected: vi.fn(),
}));

import fetch from '../../../../src/util/fetch';
import getProjectByIdOrName from '../../../../src/util/projects/get-project-by-id-or-name';
import {
  getOrCreateDeploymentProtectionToken,
  isProtected,
} from '../../../../src/commands/curl/bypass-token';
import {
  formatVerificationFailure,
  formatVerificationSummary,
  formatVerificationsFailure,
  MAX_VERIFY_PATHS,
  parseVerifyPaths,
  verifyDeployment,
  verifyDeploymentPaths,
} from '../../../../src/util/deploy/verify-deployment';

const client = {} as any;
const url = 'https://report.vercel.app';
/** A production domain. A party other than Vercel can serve it. */
const customDomain = 'https://report.example.com';
/** The generated URL of the deployment. */
const deploymentUrl = 'https://report-abc123-acme.vercel.app';
const project = { id: 'prj_1', accountId: 'team_1' };
const org: Org = { type: 'team', id: 'team_1', slug: 'acme' };

function html(body: string, status = 200) {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

function redirect(location: string, status = 302) {
  return new Response(null, { status, headers: { location } });
}

/** Where Vercel Authentication sends a request that has no login. */
const ssoLogin =
  'https://vercel.com/sso-api?url=https%3A%2F%2Freport.vercel.app%2F&nonce=abc';
const loginRedirectError = 'The URL redirects to the Vercel login page.';

/** The URL and bypass header of every request, in order. */
function requests() {
  return vi.mocked(fetch).mock.calls.map(([input, init]) => ({
    url: String(input),
    bypass:
      (init?.headers as Record<string, string>)['x-vercel-protection-bypass'] ??
      null,
  }));
}

/** Deployment Protection blocks the generated URL, and the project has a secret. */
function useBypassSecret() {
  vi.mocked(isProtected).mockResolvedValue(true);
  vi.mocked(getProjectByIdOrName).mockResolvedValue({
    id: 'prj_1',
  } as Project);
  vi.mocked(getOrCreateDeploymentProtectionToken).mockResolvedValue(
    'bypass-secret'
  );
}

describe('verifyDeployment()', () => {
  beforeEach(() => {
    vi.mocked(fetch).mockReset();
    vi.mocked(getProjectByIdOrName).mockReset();
    vi.mocked(getOrCreateDeploymentProtectionToken).mockReset();
    vi.mocked(isProtected).mockReset();
    vi.mocked(isProtected).mockResolvedValue(false);
  });

  it('reports the status code, size, and page title', async () => {
    const body =
      '<html><head><title> Q3 &amp; Q4 report </title></head></html>';
    vi.mocked(fetch).mockResolvedValue(html(body) as any);

    const result = await verifyDeployment(client, url, {
      project,
      org,
      protectionEnabled: false,
    });

    expect(result).toEqual({
      url,
      ok: true,
      statusCode: 200,
      size: Buffer.byteLength(body),
      title: 'Q3 & Q4 report',
      error: null,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fetch).mock.calls[0][1]?.headers).toEqual({});
  });

  it('has no title for a page that is not HTML', async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response('<title>not html</title>', {
        headers: { 'content-type': 'text/plain' },
      }) as any
    );

    const result = await verifyDeployment(client, url, {
      protectionEnabled: false,
    });

    expect(result.title).toBeNull();
    expect(result.ok).toBe(true);
  });

  it('replaces control characters in the title', async () => {
    vi.mocked(fetch).mockResolvedValue(
      html('<title>a\u001b[31mred\u001b[39m\tline\u0007</title>') as any
    );

    const result = await verifyDeployment(client, url, {
      protectionEnabled: false,
    });

    expect(result.title).toBe('ared line');
  });

  it('retries a protected 401 with the project bypass secret', async () => {
    const freshProject = { id: 'prj_1', name: 'report' } as Project;
    vi.mocked(fetch)
      .mockResolvedValueOnce(html('login', 401) as any)
      .mockResolvedValueOnce(html('<title>Report</title>') as any);
    vi.mocked(isProtected).mockResolvedValue(true);
    vi.mocked(getProjectByIdOrName).mockResolvedValue(freshProject);
    vi.mocked(getOrCreateDeploymentProtectionToken).mockResolvedValue(
      'bypass-secret'
    );

    const result = await verifyDeployment(client, url, {
      project,
      org,
      protectionEnabled: true,
      deploymentUrl: url,
    });

    // The check for Deployment Protection has no secret. `url` is the
    // generated URL here, so one check covers both.
    expect(vi.mocked(isProtected).mock.calls).toEqual([
      [url, undefined, 10_000],
    ]);

    expect(getProjectByIdOrName).toHaveBeenCalledWith(
      client,
      'prj_1',
      'team_1'
    );
    // A 401 or 403 creates a missing secret, as before.
    expect(getOrCreateDeploymentProtectionToken).toHaveBeenCalledWith(
      client,
      { status: 'linked', project: freshProject, org },
      { createIfMissing: true }
    );
    expect(vi.mocked(fetch).mock.calls[1][1]?.headers).toEqual({
      'x-vercel-protection-bypass': 'bypass-secret',
    });
    expect(result).toMatchObject({
      ok: true,
      statusCode: 200,
      title: 'Report',
    });
  });

  it('sends the bypass secret to the generated URL, never to the custom domain', async () => {
    useBypassSecret();
    vi.mocked(fetch)
      .mockResolvedValueOnce(html('login', 401) as any)
      .mockResolvedValueOnce(html('<title>Report</title>') as any);

    const result = await verifyDeployment(client, customDomain, {
      project,
      org,
      protectionEnabled: true,
      deploymentUrl,
    });

    // Deployment Protection must block the custom domain and the generated URL.
    expect(vi.mocked(isProtected).mock.calls).toEqual([
      [customDomain, undefined, 10_000],
      [deploymentUrl, undefined, 10_000],
    ]);
    expect(requests()).toEqual([
      { url: customDomain, bypass: null },
      { url: deploymentUrl, bypass: 'bypass-secret' },
    ]);
    // The result names the URL that was loaded with the secret.
    expect(result).toMatchObject({
      url: deploymentUrl,
      ok: true,
      statusCode: 200,
      title: 'Report',
    });
  });

  it("gets no secret when the 401 is the app's and not Deployment Protection's", async () => {
    vi.mocked(fetch).mockResolvedValue(html('nope', 401) as any);
    vi.mocked(isProtected).mockResolvedValue(false);

    const result = await verifyDeployment(client, customDomain, {
      project,
      org,
      protectionEnabled: true,
      deploymentUrl,
    });

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(getProjectByIdOrName).not.toHaveBeenCalled();
    expect(getOrCreateDeploymentProtectionToken).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      url: customDomain,
      ok: false,
      statusCode: 401,
    });
  });

  it('reports the 401 of a custom domain when only the generated URL is protected', async () => {
    useBypassSecret();
    vi.mocked(fetch).mockResolvedValue(html('nope', 401) as any);
    vi.mocked(isProtected).mockImplementation(
      async origin => origin === deploymentUrl
    );

    const result = await verifyDeployment(client, customDomain, {
      project,
      org,
      protectionEnabled: true,
      deploymentUrl,
    });

    // A pass on the generated URL must not hide a 401 that the domain returned itself.
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(getOrCreateDeploymentProtectionToken).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      url: customDomain,
      ok: false,
      statusCode: 401,
    });
  });

  it.each([
    [
      'on a Preview Deployment Suffix domain',
      'https://report-abc123.preview.example.com',
    ],
    ['not HTTPS', 'http://report-abc123-acme.vercel.app'],
    [
      'a look-alike of a Vercel domain',
      'https://report.vercel.app.example.com',
    ],
  ])('gets no secret for a generated URL that is %s', async (_name, generatedUrl) => {
    useBypassSecret();
    vi.mocked(fetch).mockResolvedValue(html('login', 401) as any);

    const result = await verifyDeployment(client, generatedUrl, {
      project,
      org,
      protectionEnabled: true,
      deploymentUrl: generatedUrl,
    });

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(isProtected).not.toHaveBeenCalled();
    expect(getOrCreateDeploymentProtectionToken).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, statusCode: 401 });
  });

  it('gets no secret when the check for Deployment Protection fails', async () => {
    vi.mocked(fetch).mockResolvedValue(html('login', 403) as any);
    vi.mocked(isProtected).mockRejectedValue(new Error('timeout'));

    const result = await verifyDeployment(client, customDomain, {
      project,
      org,
      protectionEnabled: true,
      deploymentUrl,
    });

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(getOrCreateDeploymentProtectionToken).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, statusCode: 403 });
  });

  it('gets no secret without the generated URL of the deployment', async () => {
    useBypassSecret();
    vi.mocked(fetch).mockResolvedValue(html('login', 401) as any);

    const result = await verifyDeployment(client, customDomain, {
      project,
      org,
      protectionEnabled: true,
    });

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(isProtected).not.toHaveBeenCalled();
    expect(getOrCreateDeploymentProtectionToken).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, statusCode: 401 });
  });

  it('never sends the bypass secret to another origin a redirect points at', async () => {
    useBypassSecret();
    vi.mocked(fetch)
      .mockResolvedValueOnce(html('login', 401) as any)
      .mockResolvedValueOnce(redirect('https://attacker.example/steal') as any)
      .mockResolvedValueOnce(html('<title>Elsewhere</title>') as any);

    const result = await verifyDeployment(client, url, {
      project,
      org,
      protectionEnabled: true,
      deploymentUrl: url,
    });

    expect(requests()).toEqual([
      { url, bypass: null },
      { url, bypass: 'bypass-secret' },
      { url: 'https://attacker.example/steal', bypass: null },
    ]);
    expect(result).toMatchObject({ ok: true, statusCode: 200 });
  });

  it('drops the bypass secret when a redirect moves to http on the same host', async () => {
    useBypassSecret();
    vi.mocked(fetch)
      .mockResolvedValueOnce(html('login', 401) as any)
      .mockResolvedValueOnce(redirect('http://report.vercel.app/') as any)
      .mockResolvedValueOnce(html('plain') as any);

    await verifyDeployment(client, url, {
      project,
      org,
      protectionEnabled: true,
      deploymentUrl: url,
    });

    expect(requests()[2]).toEqual({
      url: 'http://report.vercel.app/',
      bypass: null,
    });
  });

  it('keeps the bypass secret for a redirect within the deployment', async () => {
    useBypassSecret();
    vi.mocked(fetch)
      .mockResolvedValueOnce(html('login', 401) as any)
      .mockResolvedValueOnce(redirect('/index.html', 308) as any)
      .mockResolvedValueOnce(html('<title>Report</title>') as any);

    const result = await verifyDeployment(client, url, {
      project,
      org,
      protectionEnabled: true,
      deploymentUrl: url,
    });

    expect(requests()[2]).toEqual({
      url: 'https://report.vercel.app/index.html',
      bypass: 'bypass-secret',
    });
    expect(result).toMatchObject({ ok: true, title: 'Report' });
  });

  it('does not load the login page of Vercel Authentication as the deployment', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(redirect(ssoLogin) as any);

    const result = await verifyDeployment(client, url, {
      project,
      org,
      protectionEnabled: false,
      deploymentUrl: url,
    });

    // The login page answers 200 with a sign-in form, so it gets no request.
    expect(requests()).toEqual([{ url, bypass: null }]);
    expect(isProtected).not.toHaveBeenCalled();
    expect(result).toEqual({
      url,
      ok: false,
      statusCode: 302,
      size: 0,
      title: null,
      error: loginRedirectError,
    });
  });

  it('loads the generated URL with the secret of the project after a login redirect', async () => {
    useBypassSecret();
    vi.mocked(fetch)
      .mockResolvedValueOnce(redirect(ssoLogin) as any)
      .mockResolvedValueOnce(html('<title>Report</title>') as any);

    const result = await verifyDeployment(client, url, {
      project,
      org,
      protectionEnabled: true,
      deploymentUrl,
    });

    expect(vi.mocked(isProtected).mock.calls).toEqual([
      [url, undefined, 10_000],
      [deploymentUrl, undefined, 10_000],
    ]);
    // The secret is read. It is not created.
    expect(getOrCreateDeploymentProtectionToken).toHaveBeenCalledWith(
      client,
      expect.objectContaining({ status: 'linked', org }),
      { createIfMissing: false }
    );
    expect(requests()).toEqual([
      { url, bypass: null },
      { url: deploymentUrl, bypass: 'bypass-secret' },
    ]);
    expect(result).toEqual({
      url: deploymentUrl,
      ok: true,
      statusCode: 200,
      size: Buffer.byteLength('<title>Report</title>'),
      title: 'Report',
      error: null,
    });
  });

  it('creates no secret after a login redirect', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(redirect(ssoLogin) as any);
    vi.mocked(isProtected).mockResolvedValue(true);
    vi.mocked(getProjectByIdOrName).mockResolvedValue({
      id: 'prj_1',
    } as Project);
    // The read returns null for a project that has no secret.
    vi.mocked(getOrCreateDeploymentProtectionToken).mockResolvedValue(null);

    const result = await verifyDeployment(client, url, {
      project,
      org,
      protectionEnabled: true,
      deploymentUrl: url,
    });

    expect(
      vi
        .mocked(getOrCreateDeploymentProtectionToken)
        .mock.calls.map(call => call[2])
    ).toEqual([{ createIfMissing: false }]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      url,
      ok: false,
      statusCode: 302,
      error: loginRedirectError,
    });
  });

  it('reports the login redirect when the secret does not get past it', async () => {
    useBypassSecret();
    vi.mocked(fetch).mockImplementation(async () => redirect(ssoLogin) as any);

    const result = await verifyDeployment(client, url, {
      project,
      org,
      protectionEnabled: true,
      deploymentUrl: url,
    });

    expect(requests()).toEqual([
      { url, bypass: null },
      { url, bypass: 'bypass-secret' },
    ]);
    expect(result).toMatchObject({
      ok: false,
      statusCode: 302,
      error: loginRedirectError,
    });
  });

  it('gets no secret after a login redirect when Vercel does not own the domain of the generated URL', async () => {
    useBypassSecret();
    vi.mocked(fetch).mockResolvedValueOnce(redirect(ssoLogin) as any);
    // A Preview Deployment Suffix of the team.
    const suffixUrl = 'https://report-abc123.previews.example.com';

    const result = await verifyDeployment(client, suffixUrl, {
      project,
      org,
      protectionEnabled: true,
      deploymentUrl: suffixUrl,
    });

    expect(isProtected).not.toHaveBeenCalled();
    expect(getOrCreateDeploymentProtectionToken).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      ok: false,
      statusCode: 302,
      error: loginRedirectError,
    });
  });

  it.each([
    ['another site', 'https://www.example.com/'],
    ['a page of vercel.com that is not the login', 'https://vercel.com/docs'],
    ['the login path on another host', 'https://example.com/sso-api'],
  ])('follows a redirect to %s', async (_name, location) => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(redirect(location, 301) as any)
      .mockResolvedValueOnce(html('<title>Home</title>') as any);

    const result = await verifyDeployment(client, url, {
      protectionEnabled: false,
    });

    expect(requests().map(request => request.url)).toEqual([url, location]);
    expect(result).toMatchObject({
      ok: true,
      statusCode: 200,
      title: 'Home',
      error: null,
    });
  });

  it('stops at the login page after a redirect of the app', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(redirect('/home', 308) as any)
      .mockResolvedValueOnce(redirect(ssoLogin) as any);

    const result = await verifyDeployment(client, url, {
      protectionEnabled: false,
    });

    expect(requests().map(request => request.url)).toEqual([
      url,
      'https://report.vercel.app/home',
    ]);
    expect(result).toMatchObject({
      ok: false,
      statusCode: 302,
      error: loginRedirectError,
    });
  });

  it('reports a redirect with a location that is not a URL', async () => {
    const cancel = vi.fn(async () => {});
    vi.mocked(fetch).mockResolvedValueOnce({
      status: 302,
      headers: new Headers({ location: 'http://[' }),
      body: { cancel },
    } as any);

    const result = await verifyDeployment(client, url, {
      protectionEnabled: false,
    });

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ ok: false, statusCode: null });
    expect(result.error).toContain('Invalid URL');
  });

  it('gives up after 5 redirects', async () => {
    vi.mocked(fetch).mockImplementation(async () => redirect('/loop') as any);

    const result = await verifyDeployment(client, url, {
      protectionEnabled: false,
    });

    expect(fetch).toHaveBeenCalledTimes(6);
    expect(result).toMatchObject({
      ok: false,
      statusCode: null,
      error: 'Too many redirects (more than 5)',
    });
  });

  it("leaves an app's own 401 alone when protection is off", async () => {
    vi.mocked(fetch).mockResolvedValue(html('nope', 401) as any);

    const result = await verifyDeployment(client, url, {
      project,
      org,
      protectionEnabled: false,
      deploymentUrl: url,
    });

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(isProtected).not.toHaveBeenCalled();
    expect(getOrCreateDeploymentProtectionToken).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, statusCode: 401 });
  });

  it('reports the 401 when no bypass secret can be made', async () => {
    vi.mocked(fetch).mockResolvedValue(html('login', 401) as any);
    vi.mocked(isProtected).mockResolvedValue(true);
    vi.mocked(getProjectByIdOrName).mockResolvedValue({
      id: 'prj_1',
    } as Project);
    vi.mocked(getOrCreateDeploymentProtectionToken).mockRejectedValue(
      new Error('Failed to create deployment protection bypass token')
    );

    const result = await verifyDeployment(client, url, {
      project,
      org,
      protectionEnabled: true,
      deploymentUrl: url,
    });

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ ok: false, statusCode: 401 });
  });

  it('turns a failed request into a result instead of throwing', async () => {
    vi.mocked(fetch).mockRejectedValue(
      new TypeError('fetch failed', {
        cause: new Error('getaddrinfo ENOTFOUND report.vercel.app'),
      })
    );

    const result = await verifyDeployment(client, url, {
      protectionEnabled: false,
    });

    expect(result).toEqual({
      url,
      ok: false,
      statusCode: null,
      size: null,
      title: null,
      error: 'fetch failed: getaddrinfo ENOTFOUND report.vercel.app',
    });
  });
});

describe('verifyDeploymentPaths()', () => {
  beforeEach(() => {
    vi.mocked(fetch).mockReset();
    vi.mocked(getProjectByIdOrName).mockReset();
    vi.mocked(getOrCreateDeploymentProtectionToken).mockReset();
    vi.mocked(isProtected).mockReset();
    vi.mocked(isProtected).mockResolvedValue(false);
  });

  it('loads each path in order and reports its headers without set-cookie', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        new Response('<title>Home</title>', {
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'x-vercel-cache': 'HIT',
            'set-cookie': 'session=secret; Path=/',
          },
        }) as any
      )
      .mockResolvedValueOnce(
        new Response('{"ok":true}', {
          headers: { 'content-type': 'application/json' },
        }) as any
      )
      .mockResolvedValueOnce(
        new Response('Not found', {
          status: 404,
          headers: { 'content-type': 'text/plain' },
        }) as any
      );

    const results = await verifyDeploymentPaths(
      client,
      url,
      ['/', '/api/health?full=1', '/missing'],
      { protectionEnabled: false }
    );

    expect(requests().map(request => request.url)).toEqual([
      'https://report.vercel.app/',
      'https://report.vercel.app/api/health?full=1',
      'https://report.vercel.app/missing',
    ]);
    expect(results).toEqual([
      {
        path: '/',
        url: 'https://report.vercel.app/',
        ok: true,
        statusCode: 200,
        size: Buffer.byteLength('<title>Home</title>'),
        title: 'Home',
        error: null,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'x-vercel-cache': 'HIT',
        },
      },
      {
        path: '/api/health?full=1',
        url: 'https://report.vercel.app/api/health?full=1',
        ok: true,
        statusCode: 200,
        size: Buffer.byteLength('{"ok":true}'),
        title: null,
        error: null,
        headers: { 'content-type': 'application/json' },
      },
      {
        path: '/missing',
        url: 'https://report.vercel.app/missing',
        ok: false,
        statusCode: 404,
        size: Buffer.byteLength('Not found'),
        title: null,
        error: null,
        headers: { 'content-type': 'text/plain' },
      },
    ]);
    expect(JSON.stringify(results)).not.toContain('session=secret');
  });

  it('checks Deployment Protection and reads the secret one time for all paths', async () => {
    useBypassSecret();
    vi.mocked(fetch)
      .mockResolvedValueOnce(redirect(ssoLogin) as any)
      .mockResolvedValueOnce(html('<title>A</title>') as any)
      .mockResolvedValueOnce(redirect(ssoLogin) as any)
      .mockResolvedValueOnce(html('<title>B</title>') as any);

    const results = await verifyDeploymentPaths(client, url, ['/a', '/b'], {
      project,
      org,
      protectionEnabled: true,
      deploymentUrl,
    });

    expect(requests()).toEqual([
      { url: 'https://report.vercel.app/a', bypass: null },
      { url: `${deploymentUrl}/a`, bypass: 'bypass-secret' },
      { url: 'https://report.vercel.app/b', bypass: null },
      { url: `${deploymentUrl}/b`, bypass: 'bypass-secret' },
    ]);
    // One check for each origin, and one read of the project and its secret.
    expect(vi.mocked(isProtected).mock.calls).toEqual([
      [url, undefined, 10_000],
      [deploymentUrl, undefined, 10_000],
    ]);
    expect(getProjectByIdOrName).toHaveBeenCalledTimes(1);
    expect(getOrCreateDeploymentProtectionToken).toHaveBeenCalledTimes(1);
    expect(
      results.map(result => [result.path, result.ok, result.title])
    ).toEqual([
      ['/a', true, 'A'],
      ['/b', true, 'B'],
    ]);
  });

  it('does not look for the secret again when the project has none', async () => {
    vi.mocked(fetch).mockImplementation(async () => redirect(ssoLogin) as any);
    vi.mocked(isProtected).mockResolvedValue(true);
    vi.mocked(getProjectByIdOrName).mockResolvedValue({
      id: 'prj_1',
    } as Project);
    vi.mocked(getOrCreateDeploymentProtectionToken).mockResolvedValue(null);

    const results = await verifyDeploymentPaths(client, url, ['/a', '/b'], {
      project,
      org,
      protectionEnabled: true,
      deploymentUrl: url,
    });

    expect(getOrCreateDeploymentProtectionToken).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(
      results.map(result => [result.ok, result.statusCode, result.error])
    ).toEqual([
      [false, 302, loginRedirectError],
      [false, 302, loginRedirectError],
    ]);
  });

  it('reads the secret and never creates one, also after a 401', async () => {
    useBypassSecret();
    vi.mocked(fetch)
      .mockResolvedValueOnce(html('login', 401) as any)
      .mockResolvedValueOnce(html('<title>A</title>') as any);

    await verifyDeploymentPaths(client, url, ['/a'], {
      project,
      org,
      protectionEnabled: true,
      deploymentUrl: url,
    });

    expect(
      vi
        .mocked(getOrCreateDeploymentProtectionToken)
        .mock.calls.map(call => call[2])
    ).toEqual([{ createIfMissing: false }]);
  });

  it('uses the secret for a protected path that comes after a public path', async () => {
    useBypassSecret();
    vi.mocked(fetch)
      .mockResolvedValueOnce(html('<title>Public</title>') as any)
      .mockResolvedValueOnce(redirect(ssoLogin) as any)
      .mockResolvedValueOnce(html('<title>Private</title>') as any);

    const results = await verifyDeploymentPaths(
      client,
      url,
      ['/public', '/private'],
      { project, org, protectionEnabled: true, deploymentUrl: url }
    );

    expect(requests()).toEqual([
      { url: 'https://report.vercel.app/public', bypass: null },
      { url: 'https://report.vercel.app/private', bypass: null },
      { url: 'https://report.vercel.app/private', bypass: 'bypass-secret' },
    ]);
    expect(results.map(result => result.title)).toEqual(['Public', 'Private']);
  });

  it('leaves out each cookie header and the query of the login redirect', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        new Response('ok', {
          headers: {
            'content-type': 'text/plain',
            'set-cookie': 'a=1',
            'x-middleware-set-cookie': 'b=2',
            location: 'https://example.com/next?token=keep',
          },
        }) as any
      )
      .mockResolvedValueOnce(redirect(ssoLogin) as any);

    const results = await verifyDeploymentPaths(client, url, ['/a', '/b'], {
      protectionEnabled: false,
    });

    expect(results[0].headers).toEqual({
      'content-type': 'text/plain',
      location: 'https://example.com/next?token=keep',
    });
    expect(results[1].headers).toEqual({
      location: 'https://vercel.com/sso-api',
    });
  });

  it('loads no path that names another host', async () => {
    useBypassSecret();

    const results = await verifyDeploymentPaths(
      client,
      url,
      ['//other.vercel.app/steal'],
      { project, org, protectionEnabled: true, deploymentUrl }
    );

    expect(fetch).not.toHaveBeenCalled();
    expect(results).toEqual([
      {
        path: '//other.vercel.app/steal',
        url: 'https://other.vercel.app/steal',
        ok: false,
        statusCode: null,
        size: null,
        title: null,
        error: 'The path names another host.',
        headers: null,
      },
    ]);
  });

  it('reports a failed request with no headers and loads the next path', async () => {
    vi.mocked(fetch)
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(html('<title>B</title>') as any);

    const results = await verifyDeploymentPaths(client, url, ['/a', '/b'], {
      protectionEnabled: false,
    });

    expect(results[0]).toMatchObject({
      path: '/a',
      ok: false,
      statusCode: null,
      error: 'fetch failed',
      headers: null,
    });
    expect(results[1]).toMatchObject({ path: '/b', ok: true, title: 'B' });
  });
});

describe('parseVerifyPaths()', () => {
  it('keeps the paths in order and drops a repeated path', () => {
    expect(
      parseVerifyPaths(['/', '/api/health', '/docs/?tab=a&b=1', '/'])
    ).toEqual({ paths: ['/', '/api/health', '/docs/?tab=a&b=1'] });
    expect(parseVerifyPaths([])).toEqual({ paths: [] });
  });

  it.each([
    ['a path with no slash', 'research.md'],
    ['an empty value', ''],
    ['another host', '//evil.example/steal'],
    ['another host behind a backslash', '/\\evil.example/steal'],
    ['a full URL', 'https://evil.example/'],
    ['a line break', '/a\nb'],
  ])('refuses %s', (_name, value) => {
    const result = parseVerifyPaths(['/', value]);

    expect(result).toEqual({
      error: `Can't use --verify-path ${JSON.stringify(value)}. A path starts with one "/" and names a path of the deployment, such as /api/health.`,
    });
  });

  it('refuses more paths than one deploy loads', () => {
    const many = Array.from(
      { length: MAX_VERIFY_PATHS + 1 },
      (_, index) => `/page-${index}`
    );

    expect(parseVerifyPaths(many.slice(0, MAX_VERIFY_PATHS))).toEqual({
      paths: many.slice(0, MAX_VERIFY_PATHS),
    });
    expect(parseVerifyPaths(many)).toEqual({
      error: `Can't load 21 paths with --verify-path. One deploy loads up to 20 paths.`,
    });
  });

  it.each([
    '//deployment.invalid/x',
    '/\\deployment.invalid/x',
    '//user:pass@deployment.invalid/x',
  ])('refuses %s, which names a host', value => {
    expect(parseVerifyPaths([value])).toHaveProperty('error');
  });

  it('names every value that is not a path', () => {
    expect(parseVerifyPaths(['a', '/ok', '//b.example/c'])).toEqual({
      error: `Can't use --verify-path "a", "//b.example/c". A path starts with one "/" and names a path of the deployment, such as /api/health.`,
    });
  });
});

describe('verification messages', () => {
  const result = {
    url,
    ok: true,
    statusCode: 200,
    size: 46,
    title: null,
    error: null,
  };

  it('leaves out a missing title', () => {
    expect(formatVerificationSummary(result)).toBe('200, 46 B');
  });

  it('names the status code or the request error', () => {
    expect(
      formatVerificationFailure({ ...result, ok: false, statusCode: 404 })
    ).toBe('https://report.vercel.app returned 404.');
    expect(
      formatVerificationFailure({
        ...result,
        ok: false,
        statusCode: null,
        error: 'The operation was aborted due to timeout',
      })
    ).toBe(
      "Couldn't load https://report.vercel.app: The operation was aborted due to timeout"
    );
  });

  it('counts the paths when more than one was loaded', () => {
    const failed = { ...result, ok: false, statusCode: 404 };

    expect(formatVerificationsFailure([failed])).toBe(
      'https://report.vercel.app returned 404.'
    );
    expect(formatVerificationsFailure([result, failed, failed])).toBe(
      'Verified 1 of 3 paths. 2 failed.'
    );
  });

  it('names the cause when the response is not the deployment', () => {
    expect(
      formatVerificationFailure({
        ...result,
        ok: false,
        statusCode: 302,
        error: loginRedirectError,
      })
    ).toBe(
      "Couldn't verify https://report.vercel.app. The URL redirects to the Vercel login page."
    );
  });
});
