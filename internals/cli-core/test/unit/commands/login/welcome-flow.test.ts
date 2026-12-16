import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ciInfo from 'ci-info';
import readline from 'node:readline';
import * as open from 'open';
import {
  readGlobalConfigFile,
  writeGlobalConfigFile,
} from '@vercel/cli-config';
import login from '../../../../src/commands/login';
import { performDeviceCodeFlow } from '../../../../src/commands/login/future';
import output from '../../../../src/output-manager';
import {
  getConfigFilePath,
  readAuthConfigFile,
} from '../../../../src/util/config/files';
import _fetch, { type Response } from '../../../../src/util/fetch';
import { Headers } from '../../../../src/util/fetch-primitives';
import * as welcome from '../../../../src/util/login/welcome';
import { client } from '../../../mocks/client';

vi.mock('../../../../src/util/fetch', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../../src/util/fetch')>()),
  default: vi.fn(),
}));
vi.mock('open', () => ({ default: vi.fn() }));

const fetch = vi.mocked(_fetch);
const previousCI = ciInfo.isCI;
const authorization = {
  device_code: 'device-code-for-welcome-test',
  user_code: 'WELCOME-TEST',
  verification_uri: 'https://vercel.com/device',
  verification_uri_complete: 'https://vercel.com/device?code=WELCOME-TEST',
  expires_in: 30,
  interval: 0.005,
};
const tokens = {
  access_token: 'vca_welcome_test',
  refresh_token: 'vcr_welcome_test',
  token_type: 'Bearer',
  expires_in: 3600,
  scope: 'openid offline_access',
};

function response(data: unknown, ok = true): Response {
  return {
    ok,
    status: ok ? 200 : 400,
    headers: new Headers({ 'content-type': 'application/json; charset=utf-8' }),
    clone: () => ({ text: async () => 'mock response' }),
    json: async () => data,
  } as unknown as Response;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(ready => {
    resolve = ready;
  });
  return { promise, resolve };
}

/** Keep real OAuth processing and client persistence; replace only HTTP/browser I/O. */
function deviceFlow(userResponse?: Promise<Response>) {
  const tokenResponse = deferred<Response>();
  const polling = deferred<void>();
  fetch.mockImplementation(async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === '/.well-known/openid-configuration') {
      return response({
        issuer: 'https://vercel.com',
        device_authorization_endpoint: 'https://vercel.com/oauth/device',
        token_endpoint: 'https://vercel.com/oauth/token',
        revocation_endpoint: 'https://vercel.com/oauth/revoke',
        jwks_uri: 'https://vercel.com/oauth/keys',
        introspection_endpoint: 'https://vercel.com/oauth/introspect',
      });
    }
    if (path === '/oauth/device') return response(authorization);
    if (path === '/oauth/token') {
      expect(init?.body?.toString()).toContain(
        'device_code=device-code-for-welcome-test'
      );
      polling.resolve();
      return tokenResponse.promise;
    }
    if (path === '/v2/user') {
      if (userResponse) return userResponse;
      return response({
        user: { id: 'welcome-user', username: 'welcome', version: 'northstar' },
      });
    }
    throw new Error(`Unexpected welcome test request: ${path}`);
  });
  return { polling: polling.promise, complete: tokenResponse.resolve };
}

/** Apply the cursor operations to catch erasures that raw transcript assertions miss. */
function visibleScreen(transcript: string): string {
  const rows: string[] = [];
  let y = 0,
    x = 0;
  for (const token of transcript.matchAll(
    /\x1b\[([0-9;]*)([A-Za-z])|([^\x1b])/gu
  )) {
    if (token[2] === 'A') y -= Number(token[1] || 1);
    else if (token[2] === 'B') y += Number(token[1] || 1);
    else if (token[2] === 'G') x = Number(token[1] || 1) - 1;
    else if (token[2] === 'K') rows[y] = '';
    else if (token[3] === '\n') {
      y++;
      x = 0;
    } else if (token[3] === '\r') x = 0;
    else if (token[3]) {
      const row = rows[y] || '';
      rows[y] = row.padEnd(x, ' ').slice(0, x) + token[3] + row.slice(x + 1);
      x++;
    }
    expect(
      y,
      'cursor must remain inside output owned by this flow'
    ).toBeGreaterThanOrEqual(0);
  }
  return rows.join('\n');
}

async function waitUntilShown() {
  await vi.waitFor(() => {
    expect(client.stderr.getFullOutput()).toMatch(/\x1b\[\d+A/);
  });
  expect(
    readGlobalConfigFile(getConfigFilePath()).loginWelcomeSeen
  ).toBeUndefined();
}

async function expectStoppedWithInstructions(
  authenticated = false,
  cleared = true
) {
  const transcript = client.stderr.getFullOutput();
  if (authenticated) {
    const screen = visibleScreen(transcript);
    if (cleared)
      expect(screen).not.toContain(authorization.verification_uri_complete);
    expect(screen).not.toContain('Waiting for authentication');
    expect(screen).not.toContain('Signed in.');
    expect(screen).toContain('Logged in as welcome');
    expect(screen).toContain('    vercel ai-gateway setup');
    expect(screen).toContain('    vercel ai-gateway api-keys create');
    expect(screen).toContain('    vercel domains search <QUERY>');
    expect(screen).toContain('\n  Browse all commands:\n  vercel help');
    expect(screen).not.toMatch(
      /Token Pass|token-pass|setup plugin|Congratulations/
    );
  } else {
    expect(visibleScreen(transcript)).toContain(
      authorization.verification_uri_complete
    );
    expect(visibleScreen(transcript)).toContain(authorization.user_code);
  }
  expect(client.stdout.getFullOutput()).toBe('');
  expect(client.stderr.listenerCount('resize')).toBe(0);
  await new Promise(resolve => setTimeout(resolve, 80));
  expect(client.stderr.getFullOutput()).toBe(transcript);
}

beforeEach(() => {
  vi.stubEnv('__VERCEL_FF_DPOP', '0');
  vi.clearAllMocks();
  for (const key of [
    'CI',
    'NO_COLOR',
    'NO_MOTION',
    'REDUCE_MOTION',
    'VERCEL_ACCESSIBLE',
  ]) {
    vi.stubEnv(key, '');
  }
  vi.stubEnv('TERM', 'xterm-256color');
  vi.stubEnv('FORCE_COLOR', '1');
  Object.assign(ciInfo, { isCI: false });
  vi.mocked(open.default).mockResolvedValue({ on: vi.fn() } as never);
  client.setArgv('login');
  client.authConfig = {};
  client.config = { usedBefore: false };
  writeGlobalConfigFile(getConfigFilePath(), { usedBefore: false });
  output.initialize({
    stream: client.stderr,
    supportsHyperlink: false,
    noColor: false,
    debug: false,
    hideSpinners: false,
  });
});

afterEach(() => {
  output.stopSpinner();
  Object.assign(ciInfo, { isCI: previousCI });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('first-sign-in welcome in the device login flow', () => {
  it.each([
    true,
    false,
  ])('uses the correct cancellation code before tokens arrive (welcome: %s)', async standalone => {
    const create = vi.spyOn(readline, 'createInterface');
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation(() => undefined as never);
    const flow = deviceFlow();
    const result = standalone
      ? login(client, { shouldParseArgs: true })
      : performDeviceCodeFlow(client);
    await flow.polling;
    try {
      create.mock.results[0].value.emit('SIGINT');
      await vi.waitFor(() =>
        expect(exit).toHaveBeenCalledWith(standalone ? 130 : 0)
      );
    } finally {
      flow.complete(response({ error: 'access_denied' }, false));
      await result;
    }
  });
  it('keeps readline raw for cancellation without echoing typeahead into the banner', async () => {
    const create = vi.spyOn(readline, 'createInterface');
    const flow = deviceFlow();
    const result = login(client, { shouldParseArgs: true });
    await flow.polling;
    const write = vi.spyOn(process.stdout, 'write');
    try {
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({ terminal: true, output: undefined })
      );
      process.stdin.emit('data', Buffer.from('JUNKTYPEAHEAD\n'));
      expect(write).not.toHaveBeenCalled();
    } finally {
      write.mockRestore();
      flow.complete(response({ error: 'access_denied' }, false));
      await expect(result).resolves.toBe(1);
    }
  });
  it('shows the welcome with hidden agent progress after explicit TTY opt-in', async () => {
    client.isAgent = true;
    client.nonInteractive = false;
    client.setArgv('login', '--non-interactive=false');
    output.initialize({ hideSpinners: true });
    try {
      const flow = deviceFlow();
      const result = login(client, { shouldParseArgs: true });
      await flow.polling;
      await waitUntilShown();
      expect(output.spinnersHidden).toBe(true);
      flow.complete(response({ error: 'access_denied' }, false));
      await expect(result).resolves.toBe(1);
      await expectStoppedWithInstructions();
    } finally {
      client.isAgent = false;
      client.nonInteractive = false;
    }
  });
  it('preserves the auth instructions, stops, and marks only after saving successful auth', async () => {
    const flow = deviceFlow();
    const start = vi.spyOn(welcome, 'startSignInWelcome');
    const mark = vi.spyOn(welcome, 'markSignInWelcomeSeen');
    const persist = vi.spyOn(client, 'persistAuthConfig');
    const result = login(client, { shouldParseArgs: true });
    await flow.polling;
    await waitUntilShown();
    expect(start).toHaveBeenCalledExactlyOnceWith(
      client,
      expect.any(Function),
      undefined,
      undefined,
      expect.objectContaining({ footerRows: expect.any(Number) })
    );
    const finish = vi.spyOn(start.mock.results[0].value!, 'finish');
    expect(mark).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
    flow.complete(response(tokens));

    await expect(result).resolves.toBe(0);
    expect(readAuthConfigFile(client.config)).toMatchObject({
      token: tokens.access_token,
      refreshToken: tokens.refresh_token,
    });
    expect(mark).toHaveBeenCalledExactlyOnceWith(client);
    expect(finish).toHaveBeenCalledOnce();
    expect(persist.mock.invocationCallOrder[0]).toBeLessThan(
      finish.mock.invocationCallOrder[0]
    );
    expect(persist.mock.invocationCallOrder[0]).toBeLessThan(
      mark.mock.invocationCallOrder[0]
    );
    expect(readGlobalConfigFile(getConfigFilePath()).loginWelcomeSeen).toBe(
      true
    );
    expect(
      readGlobalConfigFile(getConfigFilePath()).loginIntroductionSeen
    ).toBe(true);
    await expectStoppedWithInstructions(true);

    // Simulate another login in the same profile, even after credentials are cleared.
    client.authConfig = {};
    const second = deviceFlow();
    const secondResult = login(client, { shouldParseArgs: true });
    await second.polling;
    expect(start).toHaveBeenCalledOnce();
    second.complete(response(tokens));
    await expect(secondResult).resolves.toBe(0);
    expect(mark).toHaveBeenCalledTimes(1);
    expect(
      (client.stderr.getFullOutput().match(/Next steps:/g) ?? []).length
    ).toBe(1);
  });

  it('does not mark an animation that never appeared during a fast login', async () => {
    const flow = deviceFlow();
    const mark = vi.spyOn(welcome, 'markSignInWelcomeSeen');
    const result = login(client, { shouldParseArgs: true });
    await flow.polling;
    flow.complete(response(tokens));
    await expect(result).resolves.toBe(0);
    expect(client.stderr.getFullOutput()).not.toContain('\x1b[9A');
    expect(mark).not.toHaveBeenCalled();
    expect(
      readGlobalConfigFile(getConfigFilePath()).loginWelcomeSeen
    ).toBeUndefined();
  });

  it('cancels the entrance before slow credential setup after fast authorization', async () => {
    const user = deferred<Response>();
    const flow = deviceFlow(user.promise);
    const result = login(client, { shouldParseArgs: true });
    await flow.polling;
    flow.complete(response(tokens));
    await vi.waitFor(() =>
      expect(
        fetch.mock.calls.some(([url]) => String(url).endsWith('/v2/user'))
      ).toBe(true)
    );
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(client.stderr.getFullOutput()).not.toMatch(/\x1b\[\d+A/);
    user.resolve(
      response({
        user: { id: 'welcome-user', username: 'welcome', version: 'northstar' },
      })
    );
    await expect(result).resolves.toBe(0);
    expect(client.stderr.getFullOutput()).not.toMatch(/\x1b\[\d+A/);
    expect(
      readGlobalConfigFile(getConfigFilePath()).loginWelcomeSeen
    ).toBeUndefined();
    expect(
      readGlobalConfigFile(getConfigFilePath()).loginIntroductionSeen
    ).toBe(true);
  });

  it('uses an interrupted exit code if Ctrl+C arrives during credential setup', async () => {
    const create = vi.spyOn(readline, 'createInterface');
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation(() => undefined as never);
    const user = deferred<Response>();
    const flow = deviceFlow(user.promise);
    const persist = vi.spyOn(client, 'persistAuthConfig');
    const result = login(client, { shouldParseArgs: true });
    await flow.polling;
    await waitUntilShown();
    flow.complete(response(tokens));
    await vi.waitFor(() =>
      expect(
        fetch.mock.calls.some(([url]) => String(url).endsWith('/v2/user'))
      ).toBe(true)
    );
    create.mock.results[0].value.emit('SIGINT');
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(130));
    expect(persist).not.toHaveBeenCalled();
    // Let the mocked process exit return so this test can cleanly release the flow.
    user.resolve(
      response({
        user: { id: 'welcome-user', username: 'welcome', version: 'northstar' },
      })
    );
    await expect(result).resolves.toBe(0);
  });

  it('stops a shown animation after OAuth denial without marking or saving auth', async () => {
    const flow = deviceFlow();
    const persist = vi.spyOn(client, 'persistAuthConfig');
    const mark = vi.spyOn(welcome, 'markSignInWelcomeSeen');
    const result = login(client, { shouldParseArgs: true });
    await flow.polling;
    await waitUntilShown();
    flow.complete(
      response(
        { error: 'access_denied', error_description: 'Sign-in declined.' },
        false
      )
    );
    await expect(result).resolves.toBe(1);
    expect(client.stderr.getFullOutput()).toContain('Sign-in declined.');
    expect(persist).not.toHaveBeenCalled();
    expect(mark).not.toHaveBeenCalled();
    expect(
      readGlobalConfigFile(getConfigFilePath()).loginWelcomeSeen
    ).toBeUndefined();
    await expectStoppedWithInstructions();
  });

  it('stops a shown animation if token response processing throws', async () => {
    const flow = deviceFlow();
    const mark = vi.spyOn(welcome, 'markSignInWelcomeSeen');
    const result = login(client, { shouldParseArgs: true });
    const rejected = expect(result).rejects.toThrow(
      'Invalid token response JSON'
    );
    await flow.polling;
    await waitUntilShown();
    flow.complete({
      ...response(null),
      json: async () => {
        throw new Error('Invalid token response JSON');
      },
    } as Response);
    await rejected;
    expect(mark).not.toHaveBeenCalled();
    expect(
      readGlobalConfigFile(getConfigFilePath()).loginWelcomeSeen
    ).toBeUndefined();
    await expectStoppedWithInstructions();
  });

  it('does not mark a shown welcome when credential persistence fails', async () => {
    const flow = deviceFlow();
    const mark = vi.spyOn(welcome, 'markSignInWelcomeSeen');
    vi.spyOn(client, 'persistAuthConfig').mockImplementation(() => {
      throw new Error('Credential persistence failed');
    });
    const result = login(client, { shouldParseArgs: true });
    const rejected = expect(result).rejects.toThrow(
      'Credential persistence failed'
    );
    await flow.polling;
    await waitUntilShown();
    flow.complete(response(tokens));
    await rejected;
    expect(mark).not.toHaveBeenCalled();
    expect(
      readGlobalConfigFile(getConfigFilePath()).loginWelcomeSeen
    ).toBeUndefined();
    await expectStoppedWithInstructions();
  });

  it('keeps saved sign-in successful if its decorative finish rejects', async () => {
    const flow = deviceFlow();
    const start = vi.spyOn(welcome, 'startSignInWelcome');
    const result = login(client, { shouldParseArgs: true });
    await flow.polling;
    await waitUntilShown();
    vi.spyOn(start.mock.results[0].value!, 'finish').mockRejectedValueOnce(
      new Error('Decorative failure')
    );
    flow.complete(response(tokens));
    await expect(result).resolves.toBe(0);
    expect(readAuthConfigFile(client.config).token).toBe(tokens.access_token);
    await expectStoppedWithInstructions(true, false);
  });

  it('leaves direct step-up device authorization on the existing spinner path', async () => {
    const flow = deviceFlow();
    const start = vi.spyOn(welcome, 'startSignInWelcome');
    const mark = vi.spyOn(welcome, 'markSignInWelcomeSeen');
    const result = performDeviceCodeFlow(client, { teamId: 'team-step-up' });
    await flow.polling;
    flow.complete(response(tokens));
    await expect(result).resolves.toEqual({
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      expires_in: tokens.expires_in,
    });
    expect(start).not.toHaveBeenCalled();
    expect(mark).not.toHaveBeenCalled();
    expect(open.default).toHaveBeenCalledWith(
      authorization.verification_uri_complete + '&team_id=team-step-up'
    );
  });

  it.each([
    'agent',
    'reduced motion',
    'machine API',
  ] as const)('keeps the fallback for %s login', async mode => {
    if (mode === 'agent') client.isAgent = true;
    else if (mode === 'machine API') client.setArgv('api', '/v2/user');
    else vi.stubEnv('NO_MOTION', '1');
    const flow = deviceFlow();
    const start = vi.spyOn(welcome, 'startSignInWelcome');
    const mark = vi.spyOn(welcome, 'markSignInWelcomeSeen');
    const result = login(client, { shouldParseArgs: mode !== 'machine API' });
    await flow.polling;
    expect(start).not.toHaveBeenCalled();
    flow.complete(response(tokens));
    await expect(result).resolves.toBe(0);
    expect(client.stderr.getFullOutput()).not.toContain('\x1b[9A');
    expect(mark).not.toHaveBeenCalled();
    expect(
      readGlobalConfigFile(getConfigFilePath()).loginWelcomeSeen
    ).toBeUndefined();
    expect(client.stderr.getFullOutput().includes('Next steps:')).toBe(
      mode === 'reduced motion'
    );
  });
});
