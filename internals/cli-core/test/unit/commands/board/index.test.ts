import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { outputFile } from 'fs-extra';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, type Failure } from '@vercel/board/cli';
import { client } from '../../../mocks/client';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { createTeam, useTeam } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import board from '../../../../src/commands/board';
import { TEAM_NOT_CHOSEN } from '../../../../src/util/client';
import {
  clearDpopStateForTesting,
  createDpopKey,
} from '../../../../src/util/dpop';
import chars from '../../../../src/util/output/chars';
import pkg from '../../../../src/util/pkg';

// The board CLI itself is board's to test: here, what this CLI does with it.
vi.mock('@vercel/board/cli', async importOriginal => ({
  ...(await importOriginal<typeof import('@vercel/board/cli')>()),
  createApp: vi.fn(),
}));

/** A board CLI that fails with `failure`, as its run would, and answers `code`. */
function failing(failure: Failure, mode: { json: boolean }, code: number) {
  vi.mocked(createApp).mockImplementation(options => ({
    run: async () => {
      options.onError?.(failure, mode);
      return code;
    },
  }));
}

const MISSING: Failure = {
  class: 'not_found',
  reason: 'channel_not_found',
  message: "Couldn't find channel dve. Did you mean dev?",
  data: {
    error: { code: 'not_found', message: 'no channel dve', status: 404 },
  },
  next: [
    {
      instruction: 'See its channels',
      argv: ['vercel', 'board', 'channels'],
    },
  ],
};

/**
 * What `run` saw: its arguments, the working directory, the tokens it could
 * read, and the login and team board would ask for.
 */
function runSpy(code: number) {
  const seen: {
    args?: string[];
    cwd?: string;
    authToken?: string;
    token?: string;
    login?: () => Promise<string>;
    team?: () => Promise<string | null>;
    fetch?: typeof globalThis.fetch;
  } = {};
  const run = vi.fn(async (args: string[]) => {
    Object.assign(seen, {
      args,
      cwd: process.cwd(),
      authToken: process.env.VERCEL_AUTH_TOKEN,
      token: process.env.VERCEL_TOKEN,
    });
    return code;
  });
  vi.mocked(createApp).mockImplementation(options => {
    Object.assign(seen, {
      login: options.login,
      team: options.team,
      fetch: options.fetch,
    });
    return { run };
  });
  return { run, seen };
}

describe('board', () => {
  beforeEach(() => {
    vi.stubEnv('VERCEL_AUTH_TOKEN', undefined);
    vi.stubEnv('VERCEL_TOKEN', undefined);
  });

  afterEach(() => {
    vi.mocked(createApp).mockReset();
    vi.unstubAllEnvs();
    // A login a test made fail to refresh is that test's alone.
    vi.restoreAllMocks();
  });

  it('runs the board CLI as `vercel board` on what follows it, and answers its exit code', async () => {
    const { seen } = runSpy(2);
    client.setArgv('board', 'read', 'dev', '--label', 'kind=bug');

    expect(await board(client)).toBe(2);
    expect(createApp).toHaveBeenCalledWith(
      expect.objectContaining({ appName: 'vercel board' })
    );
    expect(seen.args).toEqual(['read', 'dev', '--label', 'kind=bug']);
  });

  it('hands it the team this CLI resolved for `--scope`, before or after `board`', async () => {
    const { seen } = runSpy(0);
    // As startup resolves `--scope` to the team it names.
    client.config.currentTeam = 'team_acme';
    client.setArgv('--scope', 'acme', 'board', 'read', 'dev');
    expect(await board(client)).toBe(0);
    expect(seen.args).toEqual(['read', 'dev']);
    expect(await seen.team?.()).toBe('team_acme');

    client.config.currentTeam = 'team_123';
    client.setArgv('board', 'whoami', '--team=team_123');
    expect(await board(client)).toBe(0);
    expect(seen.args).toEqual(['whoami']);
    expect(await seen.team?.()).toBe('team_123');
  });

  it("hands it the team every command uses without --scope: VERCEL_ORG_ID's, or the one `vercel switch` saved", async () => {
    const { seen } = runSpy(0);
    vi.stubEnv('VERCEL_ORG_ID', 'team_pinned');
    client.setArgv('board', 'read', 'dev');
    expect(await board(client)).toBe(0);
    expect(await seen.team?.()).toBe('team_pinned');

    vi.stubEnv('VERCEL_ORG_ID', undefined);
    useUser();
    const team = useTeam();
    client.config.currentTeam = team.id;
    expect(await board(client)).toBe(0);
    expect(await seen.team?.()).toBe(team.id);
  });

  it('gives an agent the team it can tell, never the saved one, or stops with missing_scope', async () => {
    const { seen } = runSpy(0);
    useUser({ version: 'northstar', defaultTeamId: 'team_other' });
    useTeam('team_first');
    createTeam('team_other');
    client.isAgent = true;
    client.nonInteractive = true;
    client.ignoresSavedTeam = true;
    client.config.currentTeam = TEAM_NOT_CHOSEN;
    client.setArgv('board', 'read', 'dev');

    // Linked to one of its teams: that one.
    const linked = setupTmpDir();
    await outputFile(
      join(linked, '.vercel', 'project.json'),
      JSON.stringify({ orgId: 'team_first', projectId: 'prj_board' })
    );
    client.cwd = linked;
    expect(await board(client)).toBe(0);
    expect(await seen.team?.()).toBe('team_first');

    // Linked nowhere, with two teams: it stops for the agent to pick one.
    client.cwd = setupTmpDir();
    client.config.currentTeam = TEAM_NOT_CHOSEN;
    const exit = vi.spyOn(process, 'exit').mockImplementation(code => {
      throw new Error(`process.exit(${code})`);
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(await board(client)).toBe(0);
      await expect(seen.team?.()).rejects.toThrow('process.exit(1)');
      expect(JSON.parse(log.mock.calls[0][0])).toMatchObject({
        reason: 'missing_scope',
      });
    } finally {
      exit.mockRestore();
      log.mockRestore();
    }
  });

  it('hands board no login, team, or fetch without a login, and looks nothing up, so board uses what it finds itself', async () => {
    const { run, seen } = runSpy(0);
    const user = vi.fn();
    client.scenario.get('/v2/user', (_req, res) => {
      user();
      res.status(403).json({ error: { code: 'forbidden' } });
    });
    client.authConfig = {};
    client.config.currentTeam = 'team_saved';
    client.setArgv('board', 'whoami');
    expect(await board(client)).toBe(0);
    expect(run).toHaveBeenCalledWith(['whoami']);
    expect(seen).toMatchObject({
      login: undefined,
      team: undefined,
      fetch: undefined,
    });
    expect(user).not.toHaveBeenCalled();
  });

  it("hands board --scope's team ID as it is without a login, before or after `board`", async () => {
    const { run, seen } = runSpy(0);
    const user = vi.fn();
    client.scenario.get('/v2/user', (_req, res) => {
      user();
      res.status(403).json({ error: { code: 'forbidden' } });
    });
    client.authConfig = {};
    client.config.currentTeam = 'team_saved';
    for (const args of [
      ['--scope', 'team_ci', 'board', 'read', 'dev'],
      ['board', 'read', 'dev', '-S', 'team_ci'],
      ['board', 'read', 'dev', '--team=team_ci'],
    ]) {
      client.setArgv(...args);
      expect(await board(client)).toBe(0);
      expect(run).toHaveBeenLastCalledWith(['read', 'dev']);
      expect(seen).toMatchObject({ login: undefined, fetch: undefined });
      expect(await seen.team?.()).toBe('team_ci');
    }
    // The same team VERCEL_ORG_ID names.
    vi.stubEnv('VERCEL_ORG_ID', 'team_ci');
    client.setArgv('board', 'read', 'dev', '--scope', 'team_ci');
    expect(await board(client)).toBe(0);
    expect(await seen.team?.()).toBe('team_ci');
    expect(user).not.toHaveBeenCalled();
  });

  it("fails as misuse when --scope names a team by its slug without a login, which can't be looked up, and runs nothing", async () => {
    const { run } = runSpy(0);
    client.authConfig = {};
    client.setArgv('--scope', 'acme', 'board', 'read', 'dev');

    expect(await board(client)).toBe(2);
    expect(run).not.toHaveBeenCalled();
    expect(client.stderr.getFullOutput()).toContain(
      [
        `${chars.fatal} Can't look up team acme from --scope without a login.`,
        '',
        "  Pass the team's ID in --scope instead, or set VERCEL_ORG_ID to it and drop --scope.",
      ].join('\n')
    );
    expect(client.stderr.getFullOutput()).not.toContain('login_required');

    client.reset();
    client.authConfig = {};
    client.setArgv('board', 'read', 'dev', '--scope', 'acme', '--json');
    expect(await board(client)).toBe(2);
    expect(run).not.toHaveBeenCalled();
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'error',
      reason: 'invalid_arguments',
      message: "Can't look up team acme from --scope without a login.",
      hint: "Pass the team's ID in --scope instead, or set VERCEL_ORG_ID to it and drop --scope.",
    });
  });

  it("hands board vercel.json's team ID without a login, over the linked project's team, but not over VERCEL_ORG_ID or --scope", async () => {
    const { seen } = runSpy(0);
    client.authConfig = {};
    const linked = setupTmpDir();
    await outputFile(
      join(linked, '.vercel', 'project.json'),
      JSON.stringify({ orgId: 'team_link', projectId: 'prj_board' })
    );
    client.cwd = linked;
    client.localConfig = { scope: 'team_json' };
    client.setArgv('board', 'read', 'dev');
    expect(await board(client)).toBe(0);
    expect(await seen.team?.()).toBe('team_json');

    client.setArgv('board', 'read', 'dev', '--scope', 'team_flag');
    expect(await board(client)).toBe(0);
    expect(await seen.team?.()).toBe('team_flag');

    // As with a login, VERCEL_ORG_ID comes before vercel.json's: board reads it.
    vi.stubEnv('VERCEL_ORG_ID', 'team_pinned');
    client.setArgv('board', 'read', 'dev');
    expect(await board(client)).toBe(0);
    expect(seen.team).toBeUndefined();
  });

  it('fails as misuse when vercel.json names a team by its slug without a login, and runs nothing, unless --scope or VERCEL_ORG_ID names the team', async () => {
    const { run, seen } = runSpy(0);
    client.authConfig = {};
    client.localConfig = { scope: 'acme' };
    client.setArgv('board', 'read', 'dev');

    expect(await board(client)).toBe(2);
    expect(run).not.toHaveBeenCalled();
    expect(client.stderr.getFullOutput()).toContain(
      [
        `${chars.fatal} Can't look up team acme from vercel.json without a login.`,
        '',
        "  Set scope in vercel.json to the team's ID, or set VERCEL_ORG_ID to it.",
      ].join('\n')
    );

    client.setArgv('board', 'read', 'dev', '--scope', 'team_flag');
    expect(await board(client)).toBe(0);
    expect(await seen.team?.()).toBe('team_flag');

    vi.stubEnv('VERCEL_ORG_ID', 'team_pinned');
    client.setArgv('board', 'read', 'dev');
    expect(await board(client)).toBe(0);
    expect(seen.team).toBeUndefined();
  });

  it("names no scope that isn't a slug in its error without a login, so a checkout's vercel.json can't print terminal controls, and prints the version all the same", async () => {
    const { run } = runSpy(0);
    const forged =
      '\u001b]8;;https://example.com\u0007acme\u001b]8;;\u0007\u001b[2K\r✓ Ready';
    client.authConfig = {};
    client.localConfig = { scope: forged };
    client.setArgv('board', 'read', 'dev');
    expect(await board(client)).toBe(2);
    expect(run).not.toHaveBeenCalled();
    expect(client.stderr.getFullOutput()).toContain(
      `${chars.fatal} Can't look up the team from vercel.json without a login.`
    );
    expect(client.stderr.getFullOutput()).not.toMatch(
      /[\u0000-\u0009\u000b-\u001f]|Ready/
    );

    client.reset();
    client.authConfig = {};
    client.setArgv('board', 'read', 'dev', '--scope', forged, '--json');
    expect(await board(client)).toBe(2);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      reason: 'invalid_arguments',
      message: "Can't look up the team from --scope without a login.",
    });
    expect(client.stdout.getFullOutput()).not.toContain('Ready');

    client.reset();
    client.authConfig = {};
    client.localConfig = { scope: forged };
    client.setArgv('board', '--version');
    expect(await board(client)).toBe(0);
    expect(client.stdout.getFullOutput()).toBe(`${pkg.version}\n`);
    expect(run).not.toHaveBeenCalled();
  });

  it('fails as misuse when --scope names another team than VERCEL_ORG_ID, with a login or without, and runs nothing', async () => {
    const { run } = runSpy(0);
    vi.stubEnv('VERCEL_ORG_ID', 'team_pinned');
    client.config.currentTeam = 'team_acme';
    client.setArgv('--scope', 'acme', 'board', 'read', 'dev');

    expect(await board(client)).toBe(2);
    expect(run).not.toHaveBeenCalled();
    expect(client.stderr.getFullOutput()).toContain(
      "Can't use --scope with VERCEL_ORG_ID. They name different teams."
    );

    client.reset();
    client.authConfig = {};
    client.setArgv('--scope', 'team_acme', 'board', 'read', 'dev');
    expect(await board(client)).toBe(2);
    expect(run).not.toHaveBeenCalled();
    expect(client.stderr.getFullOutput()).toContain(
      "Can't use --scope with VERCEL_ORG_ID. They name different teams."
    );
  });

  it("prints this CLI's version for --version, at any depth, and runs nothing", async () => {
    const { run } = runSpy(0);
    for (const args of [['--version'], ['read', '-v']]) {
      client.reset();
      client.setArgv('board', ...args);
      expect(await board(client)).toBe(0);
      expect(client.stdout.getFullOutput()).toBe(`${pkg.version}\n`);
    }
    expect(run).not.toHaveBeenCalled();
    // After `--`, it's text.
    client.setArgv('board', 'post', 'dev', '--', '-v');
    expect(await board(client)).toBe(0);
    expect(run).toHaveBeenCalledWith(['post', 'dev', '--', '-v']);
  });

  it("keeps the Vercel CLI's global options after `board` from its parser", async () => {
    const { seen } = runSpy(0);
    client.setArgv(
      'board',
      'read',
      'dev',
      '--cwd',
      '/tmp',
      '--debug',
      '--no-color',
      '--non-interactive',
      '-S',
      'acme',
      '--token=token_after',
      '--label',
      'kind=bug'
    );

    expect(await board(client)).toBe(0);
    expect(seen).toMatchObject({
      args: ['read', 'dev', '--label', 'kind=bug'],
      authToken: 'token_after',
    });

    client.setArgv(
      '--scope',
      'before',
      'board',
      '--team',
      'after',
      'read',
      '--help'
    );
    expect(await board(client)).toBe(0);
    expect(seen.args).toEqual(['read', '--help']);
  });

  it('passes everything after `--` to the board CLI as it is, never as a scope or token', async () => {
    const { seen } = runSpy(0);
    client.authConfig.token = 'token_from_login';
    client.config.currentTeam = 'team_acme';
    client.setArgv(
      'board',
      'post',
      'dev',
      '-S',
      'acme',
      '--',
      '--scope=otherteam',
      '--token',
      'example'
    );

    expect(await board(client)).toBe(0);
    expect(seen).toMatchObject({
      args: ['post', 'dev', '--', '--scope=otherteam', '--token', 'example'],
      token: undefined,
    });
    expect(await seen.team?.()).toBe('team_acme');
    expect(await seen.login?.()).toBe('token_from_login');
  });

  it("runs in the client's directory, and puts it back after", async () => {
    const { seen } = runSpy(0);
    const before = process.cwd();
    const project = realpathSync(mkdtempSync(join(tmpdir(), 'board-')));
    // The client's directory as `--cwd` sets it: the process is still where it was.
    Object.defineProperty(client, 'cwd', {
      value: project,
      configurable: true,
    });
    client.setArgv('board', 'whoami');

    try {
      expect(await board(client)).toBe(0);
      expect(seen.cwd).toBe(project);
      expect(process.cwd()).toBe(before);
    } finally {
      delete (client as { cwd?: string }).cwd;
    }
  });

  it('hands board its login to ask for when a request needs it, refreshed then, and not before', async () => {
    const { seen } = runSpy(0);
    client.authConfig.token = 'token_expired';
    // As the client refreshes a login past its life.
    const refresh = vi
      .spyOn(client, 'ensureAuthorized')
      .mockImplementation(async () => {
        client.authConfig.token = 'token_refreshed';
      });
    client.setArgv('board', 'whoami');

    expect(await board(client)).toBe(0);
    // A board that made no request asked for nothing: help or a typo never refreshes.
    expect(refresh).not.toHaveBeenCalled();
    expect(seen.authToken).toBeUndefined();
    expect(await seen.login?.()).toBe('token_refreshed');
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("answers board's request for a login that can't be refreshed with the failure, and runs board anyway", async () => {
    const { run, seen } = runSpy(0);
    client.authConfig.token = 'token_expired';
    vi.spyOn(client, 'ensureAuthorized').mockRejectedValue(
      new Error('getaddrinfo ENOTFOUND api.vercel.com')
    );
    client.setArgv('board', 'read', '--help');

    expect(await board(client)).toBe(0);
    expect(run).toHaveBeenCalledWith(['read', '--help']);
    await expect(seen.login?.()).rejects.toThrow('ENOTFOUND');
  });

  it('runs as `--token` when one is given, over `VERCEL_TOKEN` too, and leaves it for the commands board starts', async () => {
    const { seen } = runSpy(0);
    vi.stubEnv('VERCEL_TOKEN', 'token_from_env');
    // As startup applies `--token` to the login.
    client.authConfig = { token: 'token_from_flag' };
    client.setArgv('--token', 'token_from_flag', 'board', 'whoami');

    expect(await board(client)).toBe(0);
    expect(await seen.login?.()).toBe('token_from_flag');
    // While it runs, for a command `board tasks run` starts, and not after.
    expect(seen).toMatchObject({
      authToken: 'token_from_flag',
      token: 'token_from_flag',
    });
    expect(process.env.VERCEL_TOKEN).toBe('token_from_env');
    expect(process.env.VERCEL_AUTH_TOKEN).toBeUndefined();
  });

  it("reaches Vercel's API as this CLI's login on a deployment with `BOARD_TOKEN` set, on that login's team, and as what board finds itself when there's no login", async () => {
    // Board's own CLI, not a stand-in: what it sends is what's checked.
    const real =
      await vi.importActual<typeof import('@vercel/board/cli')>(
        '@vercel/board/cli'
      );
    vi.mocked(createApp).mockImplementation(real.createApp);
    for (const name of [
      'BOARD_URL',
      'BOARD_NAME',
      'BOARD_PROFILE',
      'VERCEL_ORG_ID',
    ]) {
      vi.stubEnv(name, undefined);
    }
    // A deployment of another team's project: its OIDC token is a JWT that
    // names its team, as Vercel's does.
    const part = (value: object) =>
      Buffer.from(JSON.stringify(value)).toString('base64url');
    const oidc = `${part({ alg: 'none' })}.${part({
      owner_id: 'team_deployment',
      exp: Math.floor(Date.now() / 1000) + 3600,
    })}.`;
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('VERCEL_OIDC_TOKEN', oidc);
    vi.stubEnv('BOARD_TOKEN', 'token_for_board');
    const sent: string[] = [];
    const toThisApi = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const request = new Request(input, init);
        // The login's user and teams, which this CLI looks up itself.
        if (request.url.startsWith(client.apiUrl))
          return toThisApi(input, init);
        const team = new URL(request.url).searchParams.get('teamId');
        sent.push(`${request.headers.get('authorization')} on ${team}`);
        return Response.json(
          { error: { code: 'forbidden', message: 'not on this board' } },
          { status: 403 }
        );
      }
    );
    try {
      useUser();
      client.config.currentTeam = useTeam('team_of_login').id;
      // As startup applies `--token` to the login.
      client.authConfig = { token: 'token_from_flag' };
      client.setArgv('--token', 'token_from_flag', 'board', 'read', 'dev');
      expect(await board(client)).toBe(1);
      expect(new Set(sent)).toEqual(
        new Set(['Bearer token_from_flag on team_of_login'])
      );

      // A `vercel board` that `board tasks run` started: no flag, and the
      // token its parent left it, which startup reads as its login.
      sent.length = 0;
      vi.stubEnv('VERCEL_TOKEN', 'token_from_flag');
      vi.stubEnv('VERCEL_AUTH_TOKEN', 'token_from_flag');
      client.setArgv('board', 'read', 'dev');
      expect(await board(client)).toBe(1);
      expect(new Set(sent)).toEqual(
        new Set(['Bearer token_from_flag on team_of_login'])
      );

      // With no login, board sends the deployment's own token, on its team.
      sent.length = 0;
      vi.stubEnv('VERCEL_TOKEN', undefined);
      vi.stubEnv('VERCEL_AUTH_TOKEN', undefined);
      client.authConfig = {};
      expect(await board(client)).toBe(1);
      expect(new Set(sent)).toEqual(
        new Set([`Bearer ${oidc} on team_deployment`])
      );

      // Off a deployment, as in a CI job, `BOARD_TOKEN`, on `--scope`'s team.
      sent.length = 0;
      vi.stubEnv('VERCEL', undefined);
      vi.stubEnv('VERCEL_OIDC_TOKEN', undefined);
      client.setArgv('board', 'read', 'dev', '--scope', 'team_ci');
      expect(await board(client)).toBe(1);
      expect(new Set(sent)).toEqual(
        new Set(['Bearer token_for_board on team_ci'])
      );

      // vercel.json's team, over the link's.
      sent.length = 0;
      const linked = setupTmpDir();
      await outputFile(
        join(linked, '.vercel', 'project.json'),
        JSON.stringify({ orgId: 'team_link', projectId: 'prj_board' })
      );
      client.cwd = linked;
      client.localConfig = { scope: 'team_json' };
      client.setArgv('board', 'read', 'dev');
      expect(await board(client)).toBe(1);
      expect(new Set(sent)).toEqual(
        new Set(['Bearer token_for_board on team_json'])
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("hands board a fetch that sends its requests as this CLI's login: a DPoP proof for each, and a new one when asked", async () => {
    const { seen } = runSpy(0);
    clearDpopStateForTesting();
    const key = createDpopKey();
    client.authConfig = { token: 'vca_token', dpop: { key } };
    const sent: { authorization?: string; dpop?: string }[] = [];
    client.scenario.post(
      '/v1/messageboard/boards/:board/messages',
      (req, res) => {
        sent.push({
          authorization: req.headers.authorization,
          dpop: req.headers.dpop as string | undefined,
        });
        if (sent.length === 1) {
          res.setHeader(
            'www-authenticate',
            'DPoP error="use_dpop_nonce", error_description="Resource server requires nonce in DPoP proof"'
          );
          res.setHeader('dpop-nonce', 'n1');
          return res.status(401).json({ error: { code: 'unauthorized' } });
        }
        res.status(201).json({ message: { id: 'msg_1' } });
      }
    );
    client.setArgv('board', 'post', 'dev', 'hi');
    expect(await board(client)).toBe(0);

    const url = `${client.apiUrl}/v1/messageboard/boards/brd_1/messages?teamId=team_1`;
    const response = await seen.fetch!(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"text":"hi"}',
    });
    expect(response.status).toBe(201);
    // The server asked for a nonce, so it went once more, with a new proof that has it.
    const proofs = sent.map(({ authorization, dpop }) => {
      expect(authorization).toBe('DPoP vca_token');
      const [header, payload, signature] = (dpop ?? '').split('.');
      const parse = (part: string) =>
        JSON.parse(Buffer.from(part, 'base64url').toString());
      expect(
        verify(
          'sha256',
          new TextEncoder().encode(`${header}.${payload}`),
          {
            key: createPublicKey({ key: parse(header).jwk, format: 'jwk' }),
            dsaEncoding: 'ieee-p1363',
          },
          new Uint8Array(Buffer.from(signature, 'base64url'))
        )
      ).toBe(true);
      return parse(payload);
    });
    expect(proofs).toMatchObject([
      {
        htm: 'POST',
        htu: url.split('?')[0],
        ath: createHash('sha256').update('vca_token').digest('base64url'),
      },
      { htm: 'POST', htu: url.split('?')[0], nonce: 'n1' },
    ]);
    expect(proofs[0].nonce).toBeUndefined();
  });

  it("shows the board CLI's failures as this CLI shows its own, with its exit code", async () => {
    failing(
      {
        class: 'permission',
        reason: 'permission_denied',
        message: "You can't post to dev.",
        details: ["this token can't post in dev"],
        context: [['Board', 'https://board.example/api/board']],
        next: [
          { instruction: 'Log in again', argv: ['vercel', 'login'] },
          { instruction: 'Or ask for access to the board.' },
        ],
      },
      { json: false },
      1
    );
    client.setArgv('board', 'post', 'dev', 'hi');

    expect(await board(client)).toBe(1);
    expect(
      client.stderr.getFullOutput().replace(/\u001b\[\d+m/g, '')
    ).toContain(
      [
        `${chars.fatal} You can't post to dev.`,
        "  this token can't post in dev",
        '  Board           https://board.example/api/board',
        '',
        '  Log in again:',
        '    vercel login',
        '  Or ask for access to the board.',
        '',
      ].join('\n')
    );
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('gives it as the agent payload with --json, or in non-interactive mode', async () => {
    for (const [json, nonInteractive] of [
      [true, false],
      [false, true],
    ]) {
      client.reset();
      client.nonInteractive = nonInteractive;
      failing(MISSING, { json }, 1);
      client.setArgv('board', 'read', 'dve');

      expect(await board(client)).toBe(1);
      // With --json, stdout holds only results: a script reading it never takes the error for one.
      const document = json
        ? client.stderr.getFullOutput()
        : client.stdout.getFullOutput();
      if (json) {
        expect(client.stdout.getFullOutput()).toBe('');
        expect(document.trim().split('\n')).toHaveLength(1);
      }
      expect(JSON.parse(document)).toMatchObject({
        status: 'error',
        reason: 'channel_not_found',
        message: "Couldn't find channel dve. Did you mean dev?",
        next: [{ command: 'vercel board channels', when: 'See its channels' }],
        // Why, in the board's own words.
        data: { error: { message: 'no channel dve' } },
      });
      if (!json) {
        expect(client.stderr.getFullOutput()).not.toContain(chars.fatal);
      }
    }
    // Blocked before it did anything, until it's given what it needs.
    client.reset();
    failing(
      {
        class: 'missing_input',
        reason: 'missing_scope',
        actionRequired: true,
        message: 'No board to use.',
        next: [
          {
            instruction: "Use a team's board",
            argv: ['vercel', 'board', 'read', '--scope', '<TEAM>'],
          },
        ],
      },
      { json: true },
      2
    );
    client.setArgv('board', 'read');
    expect(await board(client)).toBe(2);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      status: 'action_required',
      reason: 'missing_scope',
      next: [{ command: 'vercel board read --scope <TEAM>' }],
    });
  });

  it("shows the board CLI's warnings as this CLI's", async () => {
    vi.mocked(createApp).mockImplementation(options => ({
      run: async () => {
        options.onWarning?.({
          reason: 'unknown_mention',
          message: '@tk matches no one on the board.',
        });
        return 0;
      },
    }));
    client.setArgv('board', 'post', 'dev', 'ping @tk');

    expect(await board(client)).toBe(0);
    expect(client.stderr.getFullOutput()).toContain(
      '! @tk matches no one on the board.\n'
    );
  });

  it('prints what the board CLI throws, and answers 1', async () => {
    vi.mocked(createApp).mockReturnValue({
      run: vi.fn(async () => {
        throw new Error('the board CLI broke');
      }),
    });
    client.setArgv('board', 'read', 'dev');

    expect(await board(client)).toBe(1);
    await expect(client.stderr).toOutput('the board CLI broke');
  });

  it('re-authenticates and replays board API requests on a SAML 403', async () => {
    const { seen } = runSpy(0);
    let attempts = 0;
    client.scenario.get('/v1/board/channels', (_req, res) => {
      attempts++;
      if (attempts === 1) {
        res.status(403).json({
          error: {
            code: 'forbidden',
            message: 'SAML required',
            saml: true,
            enforced: true,
            teamId: 'team_labs',
            scope: 'vercel-labs',
          },
        });
        return;
      }
      res.json({ channels: ['dev'] });
    });
    const reauthSpy = vi
      .spyOn(client, 'reauthenticate')
      .mockResolvedValue(undefined);

    client.setArgv('board', 'channels');
    expect(await board(client)).toBe(0);

    const response = await seen.fetch?.(`${client.apiUrl}/v1/board/channels`);
    expect(response?.status).toBe(200);
    expect(await response?.json()).toEqual({ channels: ['dev'] });
    expect(reauthSpy).toHaveBeenCalledTimes(1);
    expect(attempts).toBe(2);
  });

  it('rejects SAML 403 without browser auth when board runs with --json outside CI', async () => {
    const { seen } = runSpy(0);
    client.scenario.get('/v1/board/channels', (_req, res) => {
      res.status(403).json({
        error: {
          code: 'forbidden',
          message: 'SAML required',
          saml: true,
          enforced: true,
          teamId: 'team_labs',
          scope: 'vercel-labs',
        },
      });
    });

    client.setArgv('board', 'channels', '--json');
    expect(await board(client)).toBe(0);

    await expect(
      seen.fetch?.(`${client.apiUrl}/v1/board/channels`)
    ).rejects.toThrow('current environment is non-interactive');
  });
});
