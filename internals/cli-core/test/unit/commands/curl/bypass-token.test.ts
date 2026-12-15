import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ReadableStream,
  type ReadableStreamDefaultController,
} from 'node:stream/web';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';
import curl from '../../../../src/commands/curl';
import { isProtected } from '../../../../src/commands/curl/bypass-token';
import sleep from '../../../../src/util/sleep';

const DEPLOYMENT_ORIGIN = 'https://static-project-abc123.vercel.app';
const NEW_SECRET = 'new-automation-secret';

// The checks of the new bypass secret go to the deployment. All other
// requests (the API calls of the mock client) use the real fetch.
const probe = vi.hoisted(() => ({
  responses: [] as Array<() => Response>,
  calls: [] as Array<{ url: string; init: RequestInit | undefined }>,
}));

vi.mock('../../../../src/util/fetch', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../../../../src/util/fetch')>();
  return {
    ...actual,
    default: vi.fn((input: any, init?: any) => {
      const url = String(input);
      if (url.startsWith('https://static-project-abc123.vercel.app')) {
        probe.calls.push({ url, init });
        const next =
          probe.responses.length > 1
            ? probe.responses.shift()!
            : probe.responses[0];
        return Promise.resolve(next());
      }
      return actual.default(input, init);
    }),
  };
});

vi.mock('../../../../src/util/sleep', () => ({
  default: vi.fn(() => Promise.resolve()),
}));

vi.mock('child_process', () => ({
  spawn: vi.fn(),
}));

function protectionPage() {
  return new Response(
    JSON.stringify({
      error: { code: '401', message: 'Protected deployment' },
      message: 'Protected by Vercel Authentication',
    }),
    { status: 401, headers: { 'content-type': 'application/json' } }
  );
}

function ok() {
  return new Response('<html></html>', {
    status: 200,
    headers: { 'content-type': 'text/html' },
  });
}

const WARNING =
  'The new bypass secret is not active yet, so this request can return the Deployment Protection page.';

describe('curl: new protection bypass secret', () => {
  let spawnMock: ReturnType<typeof vi.fn>;
  let patchCount: number;

  const setup = (projectSettings: object = {}) => {
    client.cwd = setupUnitFixture('commands/deploy/static');
    useUser();
    useTeams('team_dummy');
    useProject({
      id: 'static',
      name: 'static-project',
      latestDeployments: [{ url: 'static-project-abc123.vercel.app' }],
      ...projectSettings,
    });
    client.scenario.patch(
      '/v1/projects/static/protection-bypass',
      (_req, res) => {
        patchCount++;
        res.json({
          protectionBypass: {
            [NEW_SECRET]: { scope: 'automation-bypass' },
          },
        });
      }
    );
    client.setArgv(
      'curl',
      '/api/hello',
      '--',
      '-X',
      'POST',
      '-d',
      '{"hello":"world"}'
    );
  };

  beforeEach(async () => {
    patchCount = 0;
    probe.responses = [];
    probe.calls = [];
    const childProcess = await import('child_process');
    spawnMock = vi.mocked(childProcess.spawn);
    spawnMock.mockReturnValue({
      on: vi.fn((event: string, handler: Function) => {
        if (event === 'close') {
          setTimeout(() => handler(0), 0);
        }
      }),
    } as any);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  function expectCurlRanOnceWithSecret() {
    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(spawnMock).toHaveBeenCalledWith(
      'curl',
      [
        '--url',
        `${DEPLOYMENT_ORIGIN}/api/hello`,
        '--header',
        `x-vercel-protection-bypass: ${NEW_SECRET}`,
        '-X',
        'POST',
        '-d',
        '{"hello":"world"}',
        '--max-redirs',
        '0',
      ],
      expect.any(Object)
    );
  }

  it('runs curl after the first check passes', async () => {
    setup();
    probe.responses = [ok];

    await expect(curl(client)).resolves.toBe(0);

    expect(patchCount).toBe(1);
    expect(probe.calls).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
    expectCurlRanOnceWithSecret();

    // The check is a GET to the deployment root, not the request of the user.
    const [check] = probe.calls;
    expect(check.url).toBe(`${DEPLOYMENT_ORIGIN}/`);
    expect(check.init?.method).toBeUndefined();
    expect(check.init?.body).toBeUndefined();
    expect(check.init?.redirect).toBe('manual');
    expect(check.init?.headers).toEqual({
      accept: 'application/json',
      'x-vercel-protection-bypass': NEW_SECRET,
    });

    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      'Added a Protection Bypass for Automation secret to project static. It stays on the project until you revoke it.'
    );
    expect(stderr).toContain(
      'To revoke it, open Deployment Protection in the project settings, or run:'
    );
    expect(stderr).toContain(
      'vercel project protection disable static --protection-bypass --protection-bypass-secret <secret>'
    );
    expect(stderr).not.toContain('Successfully generated');
    expect(stderr).not.toContain('Generating one now');
    expect(stderr).not.toContain(NEW_SECRET);
    expect(stderr).not.toContain(WARNING);
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('checks again with a backoff until the secret works', async () => {
    setup();
    probe.responses = [protectionPage, protectionPage, protectionPage, ok];

    await expect(curl(client)).resolves.toBe(0);

    expect(patchCount).toBe(1);
    expect(probe.calls).toHaveLength(4);
    expect(vi.mocked(sleep).mock.calls).toEqual([[250], [500], [1000]]);
    expectCurlRanOnceWithSecret();
    expect(client.stderr.getFullOutput()).not.toContain(WARNING);
  });

  it('warns and still runs curl when the secret never works', async () => {
    setup();
    probe.responses = [protectionPage];

    await expect(curl(client)).resolves.toBe(0);

    expect(patchCount).toBe(1);
    expect(probe.calls).toHaveLength(9);
    const waited = vi
      .mocked(sleep)
      .mock.calls.reduce((total, [ms]) => total + ms, 0);
    expect(waited).toBe(11_750);
    expectCurlRanOnceWithSecret();

    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(WARNING);
    expect(stderr).toContain(
      'If it does, run the command again in a few seconds.'
    );
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('treats a redirect to the Vercel login as the protection response', async () => {
    setup();
    probe.responses = [
      () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://vercel.com/sso-api?url=x&nonce=y' },
        }),
      ok,
    ];

    await expect(curl(client)).resolves.toBe(0);

    expect(probe.calls).toHaveLength(2);
    expectCurlRanOnceWithSecret();
  });

  it('does not wait for a redirect that the app sends', async () => {
    setup();
    probe.responses = [
      () =>
        new Response(null, {
          status: 307,
          headers: { location: '/sso-api' },
        }),
    ];

    await expect(curl(client)).resolves.toBe(0);

    expect(probe.calls).toHaveLength(1);
    expectCurlRanOnceWithSecret();
  });

  it('does not read a large 401 body to its end', async () => {
    setup();
    let pulled = 0;
    probe.responses = [
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller: ReadableStreamDefaultController<Uint8Array>) {
              pulled++;
              if (pulled > 1000) {
                controller.close();
                return;
              }
              controller.enqueue(new Uint8Array(1024).fill(32));
            },
          }),
          { status: 401, headers: { 'content-type': 'application/json' } }
        ),
    ];

    await expect(curl(client)).resolves.toBe(0);

    expect(probe.calls).toHaveLength(1);
    expect(pulled).toBeLessThan(40);
    expectCurlRanOnceWithSecret();
    expect(client.stderr.getFullOutput()).not.toContain(WARNING);
  });

  it('does not wait for a 401 that the app sends', async () => {
    setup();
    probe.responses = [
      () =>
        new Response(JSON.stringify({ error: 'unauthorized' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        }),
    ];

    await expect(curl(client)).resolves.toBe(0);

    expect(probe.calls).toHaveLength(1);
    expectCurlRanOnceWithSecret();
    expect(client.stderr.getFullOutput()).not.toContain(WARNING);
  });

  it('stops the wait without a warning when a check fails', async () => {
    setup();
    probe.responses = [
      () => {
        throw new Error('fetch failed');
      },
    ];

    await expect(curl(client)).resolves.toBe(0);

    expect(patchCount).toBe(1);
    expect(probe.calls).toHaveLength(1);
    expectCurlRanOnceWithSecret();
    expect(client.stderr.getFullOutput()).not.toContain(WARNING);
  });

  it('does not check or create a secret that already exists', async () => {
    setup({
      protectionBypass: {
        'existing-secret': { scope: 'automation-bypass' },
      },
    });

    await expect(curl(client)).resolves.toBe(0);

    expect(patchCount).toBe(0);
    expect(probe.calls).toHaveLength(0);
    expect(sleep).not.toHaveBeenCalled();
    expect(spawnMock).toHaveBeenCalledWith(
      'curl',
      expect.arrayContaining([
        '--header',
        'x-vercel-protection-bypass: existing-secret',
      ]),
      expect.any(Object)
    );
    const stderr = client.stderr.getFullOutput();
    expect(stderr).not.toContain('Added a Protection Bypass');
    expect(stderr).not.toContain(WARNING);
  });
});

describe('isProtected() without a secret', () => {
  beforeEach(() => {
    probe.responses = [];
    probe.calls = [];
  });

  it('asks for the JSON protection response and sends no credentials', async () => {
    probe.responses = [protectionPage];

    await expect(isProtected(DEPLOYMENT_ORIGIN, undefined, 1000)).resolves.toBe(
      true
    );

    expect(probe.calls).toHaveLength(1);
    expect(probe.calls[0].url).toBe(`${DEPLOYMENT_ORIGIN}/`);
    expect(probe.calls[0].init?.headers).toEqual({
      accept: 'application/json',
    });
    expect(probe.calls[0].init?.redirect).toBe('manual');
  });

  it('counts a redirect to the Vercel login as Deployment Protection', async () => {
    probe.responses = [
      () =>
        new Response(null, {
          status: 302,
          headers: {
            location: `https://vercel.com/sso-api?url=${encodeURIComponent(DEPLOYMENT_ORIGIN)}`,
          },
        }),
    ];

    await expect(isProtected(DEPLOYMENT_ORIGIN, undefined, 1000)).resolves.toBe(
      true
    );
  });

  it.each([
    [
      'a 401 page from the app',
      () =>
        new Response('<html>Sign in</html>', {
          status: 401,
          headers: { 'content-type': 'text/html' },
        }),
    ],
    [
      'a JSON 401 from the app',
      () =>
        new Response(JSON.stringify({ error: 'unauthorized' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        }),
    ],
    [
      'a redirect to another host',
      () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://login.example.com/sso-api' },
        }),
    ],
    ['a page that loads', ok],
  ])('does not count %s as Deployment Protection', async (_name, response) => {
    probe.responses = [response];

    await expect(isProtected(DEPLOYMENT_ORIGIN, undefined, 1000)).resolves.toBe(
      false
    );
  });
});
