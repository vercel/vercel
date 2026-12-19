import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthConfig } from '@vercel/cli-config';
import { getGlobalPathConfig, writeAuthConfig } from '@vercel/cli-config';
import Client from '../../../../src/util/client';
import {
  getSavedLoginFilePath,
  getSavedLoginLockPath,
} from '../../../../src/util/config/files';
import _fetch from '../../../../src/util/fetch';
import { Request, Response } from '../../../../src/util/fetch-primitives';
import { performDeviceCodeFlow } from '../../../../src/commands/login/future';
import getUser from '../../../../src/util/get-user';
import { LoginRefreshError } from '../../../../src/util/login/refresh-error';
import sleep from '../../../../src/util/sleep';
import { client } from '../../../mocks/client';

// CI runs skip the login flow, so pretend this isn't one.
vi.mock('ci-info', () => ({ default: { isCI: false } }));

const fetch = vi.mocked(_fetch);
vi.mock('../../../../src/util/fetch', async () => ({
  ...(await vi.importActual('../../../../src/util/fetch')),
  default: vi.fn(),
}));
vi.mock('../../../../src/commands/login/future', () => ({
  performDeviceCodeFlow: vi.fn(),
}));

const TOKEN_ENDPOINT = 'https://token/';
const DISCOVERY = {
  issuer: 'https://vercel.com/',
  device_authorization_endpoint: 'https://device/',
  token_endpoint: TOKEN_ENDPOINT,
  revocation_endpoint: 'https://revoke/',
  jwks_uri: 'https://jwks/',
  introspection_endpoint: 'https://introspection/',
};

const configDir = getGlobalPathConfig();
const authPath = join(configDir, 'auth.json');
const configPath = join(configDir, 'config.json');
const lockPath = `${authPath}.lock`;

const inOneHour = () => Math.floor(Date.now() / 1000) + 3600;
/** Expiry times in the past: a login with the later one is the newer login. */
const EXPIRED = 1000;
const EXPIRED_LATER = 2000;

function json(body: unknown, init?: ResponseInit) {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      headers: { 'Content-Type': 'application/json' },
      ...init,
    })
  );
}

/**
 * The token endpoint, without the grace period of the real one: a refresh
 * token works one time, and a second use gets `invalid_grant`.
 */
function createTokenServer() {
  const live = new Set<string>();
  const used: string[] = [];
  let issued = 0;

  const issue = () => {
    issued++;
    const pair = {
      access_token: `vca_${issued}`,
      refresh_token: `vcr_${issued}`,
    };
    live.add(pair.refresh_token);
    return pair;
  };

  return {
    /** The refresh tokens that requests sent, in order. */
    used,
    /** Create a login, as `vercel login` does. */
    logIn: (overrides: Partial<AuthConfig> = {}): AuthConfig => {
      const pair = issue();
      return {
        token: pair.access_token,
        refreshToken: pair.refresh_token,
        expiresAt: EXPIRED,
        ...overrides,
      };
    },
    /** Exchange a refresh token. Returns `undefined` for one that was used. */
    exchange: (refreshToken: string) => {
      used.push(refreshToken);
      if (!live.delete(refreshToken)) {
        return undefined;
      }
      return issue();
    },
  };
}

type TokenServer = ReturnType<typeof createTokenServer>;

function tokenResponse(server: TokenServer, refreshToken: string) {
  const pair = server.exchange(refreshToken);
  if (!pair) {
    return json(
      {
        error: 'invalid_grant',
        error_description: 'Refresh token is invalid.',
      },
      { status: 400 }
    );
  }
  return json({ ...pair, token_type: 'Bearer', expires_in: 3600 });
}

/** The user of each access token that the introspection endpoint knows. */
const tokenUsers = new Map<string, string>();
/** The access tokens that requests asked the introspection endpoint about. */
const introspected: string[] = [];
/** What happens while the introspection endpoint works on its answer. */
let duringIntrospection: (() => void) | undefined;

/**
 * Answer discovery and introspection, and send token requests to
 * `onTokenRequest`.
 */
function mockFetch(
  onTokenRequest: (refreshToken: string) => Promise<Response>
) {
  fetch.mockImplementation((input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    if (url.endsWith('.well-known/openid-configuration')) {
      return json(DISCOVERY);
    }
    const body = new URLSearchParams(String(init?.body));
    if (url === TOKEN_ENDPOINT) {
      return onTokenRequest(body.get('refresh_token') ?? '');
    }
    if (url === DISCOVERY.introspection_endpoint) {
      const token = body.get('token') ?? '';
      introspected.push(token);
      duringIntrospection?.();
      const sub = tokenUsers.get(token);
      return json(sub ? { active: true, sub } : { active: false });
    }
    if (url.endsWith('/v2/user')) {
      return json({
        user: { id: 'user_a', username: 'user-a', email: 'a@example.com' },
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  });
}

/**
 * Run against the production API origin. The CLI asks the server whose a
 * saved token is only there. Every request still goes to the `fetch` mock.
 */
function useProductionApi() {
  client.apiUrl = 'https://api.vercel.com';
}

function saveLogin(authConfig: AuthConfig) {
  writeAuthConfig(configDir, authConfig);
}

function savedLogin(): AuthConfig | undefined {
  return existsSync(authPath)
    ? JSON.parse(readFileSync(authPath, 'utf8'))
    : undefined;
}

/**
 * What another process does when it refreshes the saved login. A second CLI
 * command keeps the user id of the login. `@vercel/oidc` saves only the
 * tokens and the expiry: pass no `userId` for it.
 */
function refreshInAnotherProcess(
  server: TokenServer,
  overrides: Partial<AuthConfig> = {}
): AuthConfig {
  const pair = server.exchange(savedLogin()?.refreshToken ?? '');
  if (!pair) {
    throw new Error('The saved refresh token was used before');
  }
  const next = {
    token: pair.access_token,
    refreshToken: pair.refresh_token,
    expiresAt: inOneHour(),
    ...overrides,
  };
  saveLogin(next);
  return next;
}

/** A second CLI process: its own `Client`, with the login it read at startup. */
function startSecondProcess(authConfig: AuthConfig): Client {
  return new Client({
    apiUrl: client.apiUrl,
    argv: [],
    authConfig: { ...authConfig },
    config: {},
    stdin: client.stdin,
    stdout: client.stdout,
    stderr: client.stderr,
    telemetryEventStore: client.telemetryEventStore,
  });
}

let server: TokenServer;
let mockApiUrl: string;

beforeEach(() => {
  mockApiUrl = client.apiUrl;
  tokenUsers.clear();
  introspected.length = 0;
  duringIntrospection = undefined;
  vi.mocked(performDeviceCodeFlow).mockReset();
  rmSync(authPath, { force: true });
  rmSync(configPath, { force: true });
  rmSync(lockPath, { force: true });
  server = createTokenServer();
  mockFetch(refreshToken => tokenResponse(server, refreshToken));
  // An agent or a script: the CLI can't ask a person to log in again.
  client.nonInteractive = true;
});

afterEach(() => {
  client.apiUrl = mockApiUrl;
  vi.restoreAllMocks();
  rmSync(authPath, { force: true });
  rmSync(configPath, { force: true });
  rmSync(lockPath, { force: true });
});

describe('refresh of a saved login that other processes share', () => {
  it('uses the login that another CLI process refreshed, and sends no request', async () => {
    const login = server.logIn({ userId: 'user_a' });
    saveLogin(login);
    client.authConfig = { ...login };

    const refreshed = refreshInAnotherProcess(server, { userId: 'user_a' });
    server.used.length = 0;

    await client.ensureAuthorized();

    expect(server.used).toEqual([]);
    expect(client.authConfig.token).toBe(refreshed.token);
    expect(client.authConfig.refreshToken).toBe(refreshed.refreshToken);
    expect(savedLogin()).toMatchObject(refreshed);
  });

  it('refreshes with the refresh token that another CLI process saved', async () => {
    const login = server.logIn({ userId: 'user_a' });
    saveLogin(login);
    client.authConfig = { ...login };

    // The other process refreshed long ago, so its access token expired too.
    const refreshed = refreshInAnotherProcess(server, {
      userId: 'user_a',
      expiresAt: EXPIRED_LATER,
    });
    server.used.length = 0;

    await client.ensureAuthorized();

    expect(server.used).toEqual([refreshed.refreshToken]);
    expect(client.authConfig.token).toBe('vca_3');
    expect(savedLogin()).toMatchObject({
      token: 'vca_3',
      refreshToken: 'vcr_3',
      userId: 'user_a',
    });
  });

  it('uses the login that a library refreshed when the server says it is the same user', async () => {
    useProductionApi();
    const login = server.logIn({ userId: 'user_a' });
    saveLogin(login);
    client.authConfig = { ...login };

    // `@vercel/oidc` saves the tokens without the user id.
    const refreshed = refreshInAnotherProcess(server);
    tokenUsers.set(refreshed.token!, 'user_a');
    server.used.length = 0;

    await client.ensureAuthorized();

    expect(introspected).toEqual([refreshed.token]);
    expect(server.used).toEqual([]);
    expect(client.authConfig.token).toBe(refreshed.token);
    expect(savedLogin()).toMatchObject(refreshed);
  });

  it('keeps its user id through two refreshes by a library', async () => {
    useProductionApi();
    const login = server.logIn({ userId: 'user_a' });
    saveLogin(login);
    client.authConfig = { ...login };

    // `@vercel/oidc` saves the tokens without the user id, two times.
    const first = refreshInAnotherProcess(server);
    tokenUsers.set(first.token!, 'user_a');
    await client.ensureAuthorized();
    expect(client.authConfig.token).toBe(first.token);
    expect(client.authConfig.userId).toBe('user_a');

    const second = refreshInAnotherProcess(server);
    tokenUsers.set(second.token!, 'user_a');
    client.authConfig = { ...client.authConfig, expiresAt: EXPIRED_LATER };
    server.used.length = 0;

    await client.ensureAuthorized();

    expect(server.used).toEqual([]);
    expect(client.authConfig.token).toBe(second.token);
    expect(client.authConfig.userId).toBe('user_a');
  });

  it('does not write the global config, so a team that another process chose stays', async () => {
    const login = server.logIn({ userId: 'user_a' });
    saveLogin(login);
    client.authConfig = { ...login };
    client.config = { currentTeam: 'team_at_start' };
    client.savedTeam = 'team_at_start';
    // `vercel teams switch` in another terminal.
    writeFileSync(configPath, JSON.stringify({ currentTeam: 'team_chosen' }));

    await client.ensureAuthorized();

    expect(savedLogin()).toMatchObject({ token: 'vca_2' });
    expect(JSON.parse(readFileSync(configPath, 'utf8')).currentTeam).toBe(
      'team_chosen'
    );
  });

  it('keeps the login that another process saved when the server refuses the refresh token', async () => {
    const login = server.logIn({ userId: 'user_a' });
    saveLogin(login);
    client.authConfig = { ...login };

    // The other process uses the refresh token after this process read the
    // saved login, and before the request of this process arrives.
    let refreshed: AuthConfig | undefined;
    mockFetch(refreshToken => {
      refreshed ??= refreshInAnotherProcess(server, { userId: 'user_a' });
      return tokenResponse(server, refreshToken);
    });

    await client.ensureAuthorized();

    expect(savedLogin()).toMatchObject(refreshed!);
    expect(client.authConfig.token).toBe(refreshed!.token);
    expect(performDeviceCodeFlow).not.toHaveBeenCalled();
  });

  it('refreshes one more time when the login that another process saved is expired', async () => {
    const login = server.logIn({ userId: 'user_a' });
    saveLogin(login);
    client.authConfig = { ...login };

    let raced = false;
    mockFetch(refreshToken => {
      if (!raced) {
        raced = true;
        refreshInAnotherProcess(server, {
          userId: 'user_a',
          expiresAt: EXPIRED_LATER,
        });
      }
      return tokenResponse(server, refreshToken);
    });

    await client.ensureAuthorized();

    // `vcr_1` twice: the other process, then the refused request.
    expect(server.used).toEqual(['vcr_1', 'vcr_1', 'vcr_2']);
    expect(client.authConfig.token).toBe('vca_3');
    expect(savedLogin()).toMatchObject({
      token: 'vca_3',
      refreshToken: 'vcr_3',
    });
  });

  it('lets one of two processes refresh, and the other use the result', async () => {
    const login = server.logIn({ userId: 'user_a' });
    saveLogin(login);
    client.authConfig = { ...login };
    const second = startSecondProcess(login);

    // The first request is in flight when the second process starts.
    mockFetch(async refreshToken => {
      await sleep(100);
      return tokenResponse(server, refreshToken);
    });

    await Promise.all([client.ensureAuthorized(), second.ensureAuthorized()]);

    expect(server.used).toEqual(['vcr_1']);
    expect(client.authConfig.token).toBe('vca_2');
    expect(second.authConfig.token).toBe('vca_2');
    expect(savedLogin()).toMatchObject({
      token: 'vca_2',
      refreshToken: 'vcr_2',
    });
    expect(existsSync(lockPath)).toBe(false);
  });

  it('sends one refresh request for requests that start together', async () => {
    const login = server.logIn();
    saveLogin(login);
    client.authConfig = { ...login };

    await Promise.all([
      client.ensureAuthorized(),
      client.ensureAuthorized(),
      client.ensureAuthorized(),
    ]);

    expect(server.used).toEqual(['vcr_1']);
    expect(client.authConfig.token).toBe('vca_2');
  });

  it('sends its own refresh token when the saved login is older, and saves the result', async () => {
    const first = server.logIn({ userId: 'user_a' });
    saveLogin(first);
    // This process refreshed the login, and its save did not reach the file.
    const pair = server.exchange(first.refreshToken!)!;
    client.authConfig = {
      token: pair.access_token,
      refreshToken: pair.refresh_token,
      expiresAt: EXPIRED_LATER,
      userId: 'user_a',
    };
    server.used.length = 0;

    await client.ensureAuthorized();

    expect(server.used).toEqual(['vcr_2']);
    expect(client.authConfig.token).toBe('vca_3');
    expect(savedLogin()).toMatchObject({
      token: 'vca_3',
      refreshToken: 'vcr_3',
    });
  });

  it('does not save over an older saved login of an unknown user', async () => {
    const older = {
      token: 'vca_older',
      refreshToken: 'vcr_older',
      expiresAt: EXPIRED,
    };
    saveLogin(older);
    const login = server.logIn({ expiresAt: EXPIRED_LATER, userId: 'user_a' });
    client.authConfig = { ...login };

    await client.ensureAuthorized();

    expect(client.authConfig.token).toBe('vca_2');
    expect(savedLogin()).toMatchObject(older);
  });

  it('stops after three refresh requests when the saved login changes each time', async () => {
    const login = server.logIn({ userId: 'user_a' });
    saveLogin(login);
    client.authConfig = { ...login };

    // Before each request arrives, another process saves a new expired login
    // that the server refuses too.
    let requests = 0;
    mockFetch(() => {
      requests++;
      saveLogin({
        token: `vca_other_${requests}`,
        refreshToken: `vcr_other_${requests}`,
        expiresAt: EXPIRED_LATER + requests,
        userId: 'user_a',
      });
      return tokenResponse(server, 'vcr_used_before');
    });

    const error = await client.ensureAuthorized().catch(err => err);

    expect(error).toBeInstanceOf(LoginRefreshError);
    expect(error.message).toContain('Another process changed the saved login.');
    expect(requests).toBe(3);
    expect(savedLogin()).toMatchObject({ refreshToken: 'vcr_other_3' });
  });
});

describe('a saved login that can be another account', () => {
  const otherAccount = {
    token: 'vca_other',
    refreshToken: 'vcr_other',
    expiresAt: 0,
    userId: 'user_b',
  };

  it("does not use another user's saved login, and does not save over it", async () => {
    const login = server.logIn({ userId: 'user_a' });
    client.authConfig = { ...login };
    // A person logged in to another account while this command ran.
    saveLogin({ ...otherAccount, expiresAt: inOneHour() });

    await client.ensureAuthorized();

    expect(client.authConfig).toMatchObject({
      token: 'vca_2',
      userId: 'user_a',
    });
    expect(savedLogin()).toMatchObject({ token: 'vca_other' });
  });

  it('does not use a saved login without a user id while its own login works', async () => {
    const login = server.logIn({ userId: 'user_a' });
    client.authConfig = { ...login };
    // `vercel login` saves the tokens of the new account before its user id.
    const saved = {
      token: 'vca_other',
      refreshToken: 'vcr_other',
      expiresAt: inOneHour(),
    };
    saveLogin(saved);

    await client.ensureAuthorized();

    expect(server.used).toEqual(['vcr_1']);
    expect(client.authConfig).toMatchObject({
      token: 'vca_2',
      userId: 'user_a',
    });
    expect(savedLogin()).toMatchObject(saved);
    expect(savedLogin()?.userId).toBeUndefined();
  });

  it("does not write the team of this run over the other login's team", async () => {
    const login = server.logIn({ userId: 'user_a' });
    client.authConfig = { ...login };
    client.config = { currentTeam: 'team_of_user_a' };
    client.savedTeam = 'team_of_user_a';
    saveLogin({ ...otherAccount, expiresAt: inOneHour() });
    writeFileSync(
      configPath,
      JSON.stringify({ currentTeam: 'team_of_user_b' })
    );

    await client.ensureAuthorized();

    expect(JSON.parse(readFileSync(configPath, 'utf8')).currentTeam).toBe(
      'team_of_user_b'
    );
  });

  it('does not save over a login that a person saved while the request was in flight', async () => {
    const login = server.logIn({ userId: 'user_a' });
    saveLogin(login);
    client.authConfig = { ...login };
    const saved = { ...otherAccount, expiresAt: inOneHour() };
    mockFetch(refreshToken => {
      saveLogin(saved);
      return tokenResponse(server, refreshToken);
    });

    await client.ensureAuthorized();

    expect(client.authConfig).toMatchObject({
      token: 'vca_2',
      userId: 'user_a',
    });
    expect(savedLogin()).toMatchObject(saved);
  });

  it("leaves another user's saved login when the server refuses its own", async () => {
    client.authConfig = {
      token: 'vca_gone',
      refreshToken: 'vcr_gone',
      expiresAt: EXPIRED,
      userId: 'user_a',
    };
    const saved = { ...otherAccount, expiresAt: inOneHour() };
    saveLogin(saved);

    await client.ensureAuthorized();

    expect(client.authConfig.token).toBeUndefined();
    expect(savedLogin()).toMatchObject(saved);
  });

  it('does not use a saved login without a user id that the server says is another user', async () => {
    useProductionApi();
    client.authConfig = {
      token: 'vca_gone',
      refreshToken: 'vcr_gone',
      expiresAt: EXPIRED,
      userId: 'user_a',
    };
    const saved = {
      token: 'vca_other',
      refreshToken: 'vcr_other',
      expiresAt: inOneHour(),
    };
    saveLogin(saved);
    tokenUsers.set('vca_other', 'user_b');

    await client.ensureAuthorized();

    expect(client.authConfig.token).toBeUndefined();
    expect(savedLogin()).toMatchObject(saved);
  });

  it('does not use a saved login that changed while the server was asked whose it is', async () => {
    useProductionApi();
    const login = server.logIn({ userId: 'user_a' });
    saveLogin(login);
    client.authConfig = { ...login };

    // A library refreshed the login of this user. Then, before the server
    // answers whose that login is, a person logs in to another account.
    const refreshed = refreshInAnotherProcess(server);
    tokenUsers.set(refreshed.token!, 'user_a');
    const saved = { ...otherAccount, expiresAt: inOneHour() };
    duringIntrospection = () => saveLogin(saved);

    await client.ensureAuthorized();

    expect(client.authConfig.token).not.toBe(refreshed.token);
    expect(client.authConfig.token).not.toBe('vca_other');
    expect(savedLogin()).toMatchObject(saved);
  });

  it.each([
    [
      'the server cannot say whose the saved login is',
      { userId: 'user_a' },
      { expiresAt: inOneHour() },
    ],
    [
      'the saved login is expired and has no user id',
      { userId: 'user_a' },
      { expiresAt: EXPIRED_LATER },
    ],
    ['this run does not know its user', {}, { userId: 'user_b' }],
  ])('stops and leaves the saved login when the server refuses its own and %s', async (_name, own, other) => {
    client.authConfig = {
      token: 'vca_gone',
      refreshToken: 'vcr_gone',
      expiresAt: EXPIRED,
      ...own,
    };
    const saved = {
      token: 'vca_other',
      refreshToken: 'vcr_other',
      expiresAt: inOneHour(),
      ...other,
    };
    saveLogin(saved);

    const error = await client.ensureAuthorized().catch(err => err);

    expect(error).toBeInstanceOf(LoginRefreshError);
    expect(error.message).toBe(
      "Couldn't refresh your login. Another login was saved while this command ran. Run the command again to use it."
    );
    expect(client.authConfig.token).toBe('vca_gone');
    expect(savedLogin()).toMatchObject(saved);
    expect(performDeviceCodeFlow).not.toHaveBeenCalled();
  });
});

describe('refresh that the server refuses', () => {
  const gone = {
    token: 'vca_gone',
    refreshToken: 'vcr_gone',
    expiresAt: EXPIRED,
    userId: 'user_a',
  };

  beforeEach(() => {
    saveLogin(gone);
    client.authConfig = { ...gone };
  });

  it('removes the login when no process replaced it', async () => {
    await client.ensureAuthorized();

    expect(client.authConfig.token).toBeUndefined();
    expect(client.authConfig.refreshToken).toBeUndefined();
    expect(savedLogin()).toBeUndefined();
    expect(existsSync(lockPath)).toBe(false);
  });

  it('starts a new login in a terminal, without the lock, and saves it', async () => {
    client.nonInteractive = false;
    let lockHeldDuringLogin: boolean | undefined;
    vi.mocked(performDeviceCodeFlow).mockImplementationOnce(async () => {
      lockHeldDuringLogin = existsSync(lockPath);
      return {
        access_token: 'vca_recovered',
        expires_in: 3600,
        refresh_token: 'vcr_recovered',
      } as Awaited<ReturnType<typeof performDeviceCodeFlow>>;
    });

    await client.ensureAuthorized();

    expect(lockHeldDuringLogin).toBe(false);
    await expect(client.stderr).toOutput(
      "Couldn't refresh the saved login. Starting a new login."
    );
    expect(savedLogin()).toMatchObject({
      token: 'vca_recovered',
      refreshToken: 'vcr_recovered',
    });
  });

  it('removes the login when the new login in the terminal is canceled', async () => {
    client.nonInteractive = false;
    vi.mocked(performDeviceCodeFlow).mockResolvedValueOnce(null);

    await client.ensureAuthorized();

    expect(client.authConfig.token).toBeUndefined();
    expect(savedLogin()).toBeUndefined();
    expect(existsSync(lockPath)).toBe(false);
  });

  it('keeps a login that a person saved from another terminal while the new login waited', async () => {
    client.nonInteractive = false;
    const elsewhere = {
      token: 'vca_elsewhere',
      refreshToken: 'vcr_elsewhere',
      expiresAt: inOneHour(),
      userId: 'user_a',
    };
    // The login in this terminal is canceled. The other one succeeds.
    vi.mocked(performDeviceCodeFlow).mockImplementationOnce(async () => {
      saveLogin(elsewhere);
      return null;
    });

    await client.ensureAuthorized();

    expect(savedLogin()).toMatchObject(elsewhere);
    expect(client.authConfig.token).toBe('vca_elsewhere');
  });

  it('leaves a login of an unknown user that was saved while the new login waited', async () => {
    client.nonInteractive = false;
    const elsewhere = {
      token: 'vca_elsewhere',
      refreshToken: 'vcr_elsewhere',
      expiresAt: inOneHour(),
    };
    vi.mocked(performDeviceCodeFlow).mockImplementationOnce(async () => {
      saveLogin(elsewhere);
      return null;
    });

    const error = await client.ensureAuthorized().catch(err => err);

    expect(error).toBeInstanceOf(LoginRefreshError);
    expect(error.message).toContain('Another login was saved');
    expect(savedLogin()).toMatchObject(elsewhere);
    expect(client.authConfig.token).toBe('vca_gone');
  });

  it('refreshes an expired login that another process saved while the new login waited', async () => {
    client.nonInteractive = false;
    vi.mocked(performDeviceCodeFlow).mockImplementationOnce(async () => {
      saveLogin(server.logIn({ expiresAt: EXPIRED_LATER, userId: 'user_a' }));
      return null;
    });

    await client.ensureAuthorized();

    expect(server.used).toEqual(['vcr_gone', 'vcr_1']);
    expect(client.authConfig.token).toBe('vca_2');
    expect(savedLogin()).toMatchObject({
      token: 'vca_2',
      refreshToken: 'vcr_2',
    });
  });
});

describe('refresh whose answer is lost after the server saved the new tokens', () => {
  /**
   * The real token endpoint: inside its grace period, the same refresh token
   * gets the same new tokens again.
   */
  function serverWithGracePeriod(lostAnswer: () => Promise<Response>) {
    const sent: string[] = [];
    let pair: ReturnType<TokenServer['exchange']>;
    mockFetch(refreshToken => {
      sent.push(refreshToken);
      if (sent.length === 1) {
        // The server saves the new tokens. The answer does not arrive.
        pair = server.exchange(refreshToken);
        return lostAnswer();
      }
      return json({ ...pair, token_type: 'Bearer', expires_in: 3600 });
    });
    return sent;
  }

  it.each([
    [
      'a gateway error page',
      () =>
        Promise.resolve(
          new Response('<html><body>504 Gateway Timeout</body></html>', {
            status: 504,
            headers: { 'Content-Type': 'text/html' },
          })
        ),
    ],
    ['a server error', () => json({ error: 'server_error' }, { status: 500 })],
  ])('sends the same refresh token one more time after %s, and saves the tokens', async (_name, lostAnswer) => {
    const login = server.logIn({ userId: 'user_a' });
    saveLogin(login);
    client.authConfig = { ...login };
    const sent = serverWithGracePeriod(lostAnswer);

    await client.ensureAuthorized();

    expect(sent).toEqual(['vcr_1', 'vcr_1']);
    expect(client.authConfig.token).toBe('vca_2');
    expect(savedLogin()).toMatchObject({
      token: 'vca_2',
      refreshToken: 'vcr_2',
      userId: 'user_a',
    });
  });
});

describe('refresh that fails for a reason other than the login', () => {
  const login = {
    token: 'vca_kept',
    refreshToken: 'vcr_kept',
    expiresAt: EXPIRED,
    userId: 'user_a',
  };

  beforeEach(() => {
    saveLogin(login);
    client.authConfig = { ...login };
  });

  function expectLoginKept() {
    expect(savedLogin()).toMatchObject(login);
    expect(client.authConfig).toMatchObject(login);
    expect(performDeviceCodeFlow).not.toHaveBeenCalled();
    expect(existsSync(lockPath)).toBe(false);
  }

  it('keeps the login when the token endpoint limits the rate', async () => {
    mockFetch(() =>
      json(
        { error: { code: 'rate_limited', message: 'Too many requests' } },
        {
          status: 429,
          headers: { 'Content-Type': 'application/json', 'Retry-After': '42' },
        }
      )
    );

    const error = await client.ensureAuthorized().catch(err => err);

    expect(error).toBeInstanceOf(LoginRefreshError);
    expect(error.message).toBe(
      "Couldn't refresh your login. Too many requests to the Vercel API. Your login was kept. Try again in 42 seconds."
    );
    expect(error.code).toBe('RATE_LIMITED');
    expectLoginKept();
  });

  it.each([
    ['a delay of two hours in seconds', () => '7200', 'Try again in 2 hours.'],
    [
      'a date two hours from now',
      () => new Date(Date.now() + 2 * 60 * 60 * 1000).toUTCString(),
      'Try again in 2 hours.',
    ],
    ['a delay of zero', () => '0', 'Run the command again.'],
    ['no delay', () => undefined, 'Wait a minute, then run the command again.'],
  ])('reports the delay of the rate limit for %s', async (_name, retryAfter, recovery) => {
    const header = retryAfter();
    mockFetch(() =>
      json(
        { error: { code: 'rate_limited', message: 'Too many requests' } },
        {
          status: 429,
          headers: {
            'Content-Type': 'application/json',
            ...(header ? { 'Retry-After': header } : {}),
          },
        }
      )
    );

    const error = await client.ensureAuthorized().catch(err => err);

    expect(error).toBeInstanceOf(LoginRefreshError);
    expect(error.message).toBe(
      `Couldn't refresh your login. Too many requests to the Vercel API. Your login was kept. ${recovery}`
    );
    expectLoginKept();
  });

  it('keeps the login when the token endpoint returns a server error', async () => {
    mockFetch(() =>
      json(
        { error: 'server_error', error_description: 'remote text' },
        { status: 500 }
      )
    );

    const error = await client.ensureAuthorized().catch(err => err);

    expect(error).toBeInstanceOf(LoginRefreshError);
    expect(error.message).toBe(
      "Couldn't refresh your login. The Vercel API returned an error. Your login was kept. Run the command again. If it fails again, run `vercel login`."
    );
    expect(error.code).toBe('LOGIN_REFRESH_FAILED');
    expectLoginKept();
  });

  it('keeps the login when the answer is a page that is not JSON, and does not quote it', async () => {
    let requests = 0;
    mockFetch(() => {
      requests++;
      return Promise.resolve(
        new Response('<html><body>502 Bad Gateway</body></html>', {
          status: 502,
          headers: { 'Content-Type': 'text/html' },
        })
      );
    });

    const error = await client
      .fetch('/v2/user', { retry: { retries: 3, minTimeout: 0 } })
      .catch(err => err);

    expect(error).toBeInstanceOf(LoginRefreshError);
    expect(error.message).not.toContain('html');
    // One more request at once, then no more: `fetch` does not retry.
    expect(requests).toBe(2);
    expectLoginKept();
  });

  it('keeps the login when the token response has no tokens', async () => {
    mockFetch(() => json({}));

    await expect(client.ensureAuthorized()).rejects.toBeInstanceOf(
      LoginRefreshError
    );
    expectLoginKept();
  });

  it('keeps the login when the saved login cannot be read after a refusal', async () => {
    mockFetch(refreshToken => {
      // A program wrote half of the file.
      writeFileSync(authPath, '{"token": "vca_');
      return tokenResponse(server, refreshToken);
    });

    const error = await client.ensureAuthorized().catch(err => err);

    expect(error).toBeInstanceOf(LoginRefreshError);
    expect(error.message).toMatch(
      /The saved login in .*auth\.json can't be read\. Your login was kept\./
    );
    expect(error.message).not.toContain('vca_');
    expect(readFileSync(authPath, 'utf8')).toBe('{"token": "vca_');
    expect(client.authConfig).toMatchObject(login);
  });

  it('does not use its refresh token when the saved login cannot be read', async () => {
    const live = server.logIn();
    client.authConfig = { ...live };
    // The new tokens could not be saved over a file that cannot be read.
    writeFileSync(authPath, '{"token": "vca_');

    const error = await client.ensureAuthorized().catch(err => err);

    expect(error).toBeInstanceOf(LoginRefreshError);
    expect(error.message).toContain("can't be read.");
    expect(server.used).toEqual([]);
    expect(client.authConfig).toMatchObject(live);
    expect(readFileSync(authPath, 'utf8')).toBe('{"token": "vca_');
  });

  it('sends the refresh request two times for a server error, then stops when `fetch` has retries left', async () => {
    let requests = 0;
    mockFetch(() => {
      requests++;
      return json({ error: 'server_error' }, { status: 503 });
    });

    await expect(
      client.fetch('/v2/user', { retry: { retries: 3, minTimeout: 0 } })
    ).rejects.toBeInstanceOf(LoginRefreshError);

    expect(requests).toBe(2);
    expectLoginKept();
  });

  it('does not send the refresh request again after a rate limit', async () => {
    let requests = 0;
    mockFetch(() => {
      requests++;
      return json({ error: { code: 'rate_limited' } }, { status: 429 });
    });

    await expect(client.ensureAuthorized()).rejects.toBeInstanceOf(
      LoginRefreshError
    );

    expect(requests).toBe(1);
    expectLoginKept();
  });
});

describe('a login that other processes do not share', () => {
  it('does not use or remove a saved login in a run that started without one', async () => {
    // A person logged in from another terminal after this command started.
    const saved = {
      token: 'vca_saved',
      refreshToken: 'vcr_saved',
      expiresAt: inOneHour(),
    };
    saveLogin(saved);
    client.authConfig = {};

    await client.ensureAuthorized();

    expect(client.authConfig.token).toBeUndefined();
    expect(server.used).toEqual([]);
    expect(savedLogin()).toMatchObject(saved);
  });

  it('does not read the saved login for a token that is not saved', async () => {
    const saved = {
      token: 'vca_saved',
      refreshToken: 'vcr_saved',
      expiresAt: inOneHour(),
    };
    saveLogin(saved);
    const login = server.logIn();
    client.authConfig = { ...login, skipWrite: true };

    await client.ensureAuthorized();

    expect(client.authConfig.token).toBe('vca_2');
    expect(savedLogin()).toMatchObject(saved);
    expect(existsSync(lockPath)).toBe(false);
  });
});

describe('getSavedLoginLockPath()', () => {
  it('locks the file that the login is saved in', () => {
    expect(getSavedLoginLockPath({ token: 'vca_1' })).toBe(lockPath);

    const dpopLogin = {
      token: 'vca_1',
      dpop: { key: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y', d: 'd' } },
    } satisfies AuthConfig;
    expect(getSavedLoginFilePath(dpopLogin)).toBe(
      join(configDir, 'credentials.json')
    );
    expect(getSavedLoginLockPath(dpopLogin)).toBe(
      join(configDir, 'credentials.json.lock')
    );
  });
});

describe('a logout in another terminal', () => {
  it('does not save the login of the run again after the saved login was removed', async () => {
    // The run holds a login that still works. A person logged out of the
    // login that replaced it, so no login is saved.
    const login = server.logIn({ userId: 'user_a' });
    client.authConfig = { ...login };

    await client.ensureAuthorized();

    expect(client.authConfig.token).toBe('vca_2');
    expect(savedLogin()).toBeUndefined();
    expect(existsSync(configPath)).toBe(false);
  });

  it('does not save the login of the run when the logout happens while the server is asked whose the saved login is', async () => {
    useProductionApi();
    const login = server.logIn({ userId: 'user_a' });
    client.authConfig = { ...login };
    // Another account is logged in, then logged out during the request.
    saveLogin({
      token: 'vca_other',
      refreshToken: 'vcr_other',
      expiresAt: inOneHour(),
    });
    tokenUsers.set('vca_other', 'user_b');
    duringIntrospection = () => rmSync(authPath, { force: true });

    await client.ensureAuthorized();

    expect(client.authConfig.token).toBe('vca_2');
    expect(savedLogin()).toBeUndefined();
  });
});

describe('persistLoginDetails()', () => {
  it('saves the user id when the saved login is the login of the run', async () => {
    const login = server.logIn({ expiresAt: inOneHour() });
    saveLogin(login);
    client.authConfig = { ...login };

    await getUser(client);

    expect(savedLogin()).toMatchObject({
      token: login.token,
      refreshToken: login.refreshToken,
      userId: 'user_a',
      cachedUser: { id: 'user_a', username: 'user-a' },
    });
  });

  it('does not save the login of the run over a login that another process saved', async () => {
    const login = server.logIn({ expiresAt: inOneHour() });
    client.authConfig = { ...login };
    // A person logged in to another account while this command ran.
    const saved = {
      token: 'vca_other',
      refreshToken: 'vcr_other',
      expiresAt: inOneHour(),
      userId: 'user_b',
    };
    saveLogin(saved);

    await getUser(client);

    expect(client.authConfig.userId).toBe('user_a');
    expect(savedLogin()).toMatchObject(saved);
    expect(savedLogin()?.token).toBe('vca_other');
  });

  it('does not save the login of the run after another process removed the saved login', async () => {
    const login = server.logIn({ expiresAt: inOneHour() });
    client.authConfig = { ...login };

    await getUser(client);

    expect(savedLogin()).toBeUndefined();
  });
});

describe('mid-command reload when another terminal revokes the active session', () => {
  it('reloads a newer saved login for the same user on 403 invalidToken, even with retries: 0', async () => {
    useProductionApi();
    const oldLogin = server.logIn({
      expiresAt: inOneHour(),
      userId: 'user_a',
    });
    const newLogin = server.logIn({
      expiresAt: inOneHour() + 60,
      userId: 'user_a',
    });
    client.authConfig = { ...oldLogin };
    saveLogin(newLogin);
    tokenUsers.set(newLogin.token!, 'user_a');

    const sentAuthHeaders: string[] = [];
    const baseImpl = fetch.getMockImplementation()!;
    fetch.mockImplementation((input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.endsWith('/v9/projects')) {
        const auth =
          init?.headers instanceof Headers
            ? init.headers.get('authorization')
            : (init?.headers as Record<string, string> | undefined)
                ?.authorization;
        sentAuthHeaders.push(auth ?? '');
        if (auth === `Bearer ${oldLogin.token}`) {
          return json(
            {
              error: {
                code: 'forbidden',
                message: 'The specified token is not valid.',
                invalidToken: true,
              },
            },
            { status: 403 }
          );
        }
        return json({ projects: [{ id: 'prj_1' }] });
      }
      return baseImpl(input, init);
    });

    const data = await client.fetch('/v9/projects', {
      retry: { retries: 0 },
      useCurrentTeam: false,
    });

    expect(data).toEqual({ projects: [{ id: 'prj_1' }] });
    expect(sentAuthHeaders).toEqual([
      `Bearer ${oldLogin.token}`,
      `Bearer ${newLogin.token}`,
    ]);
    expect(client.authConfig.token).toBe(newLogin.token);
  });

  it('does not adopt a saved login belonging to another user on 403 invalidToken', async () => {
    useProductionApi();
    const oldLogin = server.logIn({
      expiresAt: inOneHour(),
      userId: 'user_a',
    });
    const otherLogin = server.logIn({
      expiresAt: inOneHour() + 60,
      userId: 'user_b',
    });
    client.authConfig = { ...oldLogin };
    saveLogin(otherLogin);
    tokenUsers.set(otherLogin.token!, 'user_b');

    const sentAuthHeaders: string[] = [];
    const baseImpl = fetch.getMockImplementation()!;
    fetch.mockImplementation((input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.endsWith('/v9/projects')) {
        const auth =
          init?.headers instanceof Headers
            ? init.headers.get('authorization')
            : (init?.headers as Record<string, string> | undefined)
                ?.authorization;
        sentAuthHeaders.push(auth ?? '');
        return json(
          {
            error: {
              code: 'forbidden',
              message: 'The specified token is not valid.',
              invalidToken: true,
            },
          },
          { status: 403 }
        );
      }
      return baseImpl(input, init);
    });

    await expect(
      client.fetch('/v9/projects', {
        retry: { retries: 0 },
        useCurrentTeam: false,
      })
    ).rejects.toMatchObject({ status: 403, invalidToken: true });

    expect(sentAuthHeaders).toEqual([`Bearer ${oldLogin.token}`]);
    expect(client.authConfig.token).toBe(oldLogin.token);
  });

  it('does not reload from disk when an explicit --token or VERCEL_TOKEN is rejected', async () => {
    useProductionApi();
    const saved = server.logIn({ expiresAt: inOneHour(), userId: 'user_a' });
    saveLogin(saved);
    client.authConfig = {
      token: 'explicit_bad_token',
      tokenSource: 'flag',
      userId: 'user_a',
    };

    const sentAuthHeaders: string[] = [];
    const baseImpl = fetch.getMockImplementation()!;
    fetch.mockImplementation((input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.endsWith('/v9/projects')) {
        const auth =
          init?.headers instanceof Headers
            ? init.headers.get('authorization')
            : (init?.headers as Record<string, string> | undefined)
                ?.authorization;
        sentAuthHeaders.push(auth ?? '');
        return json(
          {
            error: {
              code: 'forbidden',
              message: 'The specified token is not valid.',
              invalidToken: true,
            },
          },
          { status: 403 }
        );
      }
      return baseImpl(input, init);
    });

    await expect(
      client.fetch('/v9/projects', {
        retry: { retries: 0 },
        useCurrentTeam: false,
      })
    ).rejects.toMatchObject({ status: 403, invalidToken: true });

    expect(sentAuthHeaders).toEqual(['Bearer explicit_bad_token']);
  });

  it('retries every concurrent in-flight request when old-session 403s arrive at different times', async () => {
    useProductionApi();
    const oldLogin = server.logIn({
      expiresAt: inOneHour(),
      userId: 'user_a',
    });
    const newLogin = server.logIn({
      expiresAt: inOneHour() + 60,
      userId: 'user_a',
    });
    client.authConfig = { ...oldLogin };
    saveLogin(newLogin);
    tokenUsers.set(newLogin.token!, 'user_a');

    let releaseSecondRejection!: () => void;
    const secondRejectionGate = new Promise<void>(resolve => {
      releaseSecondRejection = resolve;
    });
    let firstRetried = false;

    const baseImpl = fetch.getMockImplementation()!;
    fetch.mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const auth =
        init?.headers instanceof Headers
          ? init.headers.get('authorization')
          : (init?.headers as Record<string, string> | undefined)
              ?.authorization;
      if (url.endsWith('/v9/projects/first')) {
        if (auth === `Bearer ${oldLogin.token}`) {
          return json(
            {
              error: {
                code: 'forbidden',
                message: 'The specified token is not valid.',
                invalidToken: true,
              },
            },
            { status: 403 }
          );
        }
        firstRetried = true;
        releaseSecondRejection();
        return json({ id: 'first' });
      }
      if (url.endsWith('/v9/projects/second')) {
        if (auth === `Bearer ${oldLogin.token}`) {
          // Reject after the first request has already adopted `newLogin`.
          await secondRejectionGate;
          return json(
            {
              error: {
                code: 'forbidden',
                message: 'The specified token is not valid.',
                invalidToken: true,
              },
            },
            { status: 403 }
          );
        }
        return json({ id: 'second' });
      }
      return baseImpl(input, init);
    });

    const [first, second] = await Promise.all([
      client.fetch('/v9/projects/first', {
        retry: { retries: 0 },
        useCurrentTeam: false,
      }),
      client.fetch('/v9/projects/second', {
        retry: { retries: 0 },
        useCurrentTeam: false,
      }),
    ]);

    expect(firstRetried).toBe(true);
    expect(first).toEqual({ id: 'first' });
    expect(second).toEqual({ id: 'second' });
    expect(client.authConfig.token).toBe(newLogin.token);
  });

  it('reloads via getAuthHeaders.onAuthError for deployment requests', async () => {
    useProductionApi();
    const oldLogin = server.logIn({
      expiresAt: inOneHour(),
      userId: 'user_a',
    });
    const newLogin = server.logIn({
      expiresAt: inOneHour() + 60,
      userId: 'user_a',
    });
    client.authConfig = { ...oldLogin };
    saveLogin(newLogin);
    tokenUsers.set(newLogin.token!, 'user_a');

    const rejectedRes = new Response(
      JSON.stringify({
        error: {
          code: 'forbidden',
          message: 'The specified token is not valid.',
          invalidToken: true,
        },
      }),
      { status: 403, headers: { 'Content-Type': 'application/json' } }
    );

    const firstReload = await client.getAuthHeaders.onAuthError(
      rejectedRes,
      `Bearer ${oldLogin.token}`
    );
    const secondReload = await client.getAuthHeaders.onAuthError(
      rejectedRes,
      `Bearer ${oldLogin.token}`
    );

    expect(firstReload).toBe(true);
    expect(secondReload).toBe(true);
    expect(client.authConfig.token).toBe(newLogin.token);
  });

  it('reloads from disk when ensureAuthorized refreshed right before the sent token was revoked', async () => {
    useProductionApi();
    // Start with an expired token so `_fetch` -> `ensureAuthorized` refreshes it
    // before the API call goes out.
    const expiredLogin = server.logIn({
      expiresAt: 0,
      userId: 'user_a',
    });
    const otherTerminalLogin = server.logIn({
      expiresAt: inOneHour() + 120,
      userId: 'user_a',
    });
    client.authConfig = { ...expiredLogin };
    saveLogin(expiredLogin);
    tokenUsers.set(otherTerminalLogin.token!, 'user_a');

    const baseImpl = fetch.getMockImplementation()!;
    let refreshedTokenSent: string | undefined;
    let calls = 0;
    fetch.mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.endsWith('/v9/projects/pre-refresh-race')) {
        calls++;
        const auth =
          init?.headers instanceof Headers
            ? init.headers.get('authorization')
            : (init?.headers as Record<string, string> | undefined)
                ?.authorization;
        if (calls === 1) {
          refreshedTokenSent = auth?.replace(/^Bearer\s+/i, '');
          // Another terminal logged in right after our refresh and revoked
          // the token we just sent.
          saveLogin(otherTerminalLogin);
          return json(
            {
              error: {
                code: 'forbidden',
                message: 'The specified token is not valid.',
                invalidToken: true,
              },
            },
            { status: 403 }
          );
        }
        expect(auth).toBe(`Bearer ${otherTerminalLogin.token}`);
        return json({ ok: true });
      }
      return baseImpl(input, init);
    });

    const result = await client.fetch('/v9/projects/pre-refresh-race', {
      retry: { retries: 0 },
      useCurrentTeam: false,
    });

    expect(refreshedTokenSent).toBeDefined();
    expect(refreshedTokenSent).not.toBe(expiredLogin.token);
    expect(refreshedTokenSent).not.toBe(otherTerminalLogin.token);
    expect(calls).toBe(2);
    expect(result).toEqual({ ok: true });
    expect(client.authConfig.token).toBe(otherTerminalLogin.token);
  });
});
