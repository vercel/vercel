import { randomUUID } from 'crypto';
import { describe, beforeEach, test, vi, expect } from 'vitest';
import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';

vi.mock('@vercel/cli-config', () => ({
  getGlobalPathConfig: vi.fn(),
  getLikelyEffectiveCredStorage: vi.fn(() => 'file'),
}));
vi.mock('@vercel/cli-exec', () => ({
  execVercelCli: vi.fn(),
  VercelCliError: class VercelCliError extends Error {
    stderr?: string;

    constructor(options: { message: string; stderr?: string }) {
      super(options.message);
      this.name = 'VercelCliError';
      this.stderr = options.stderr;
    }
  },
}));
vi.mock('./token-io');

import {
  getGlobalPathConfig,
  getLikelyEffectiveCredStorage,
} from '@vercel/cli-config';
import { execVercelCli, VercelCliError } from '@vercel/cli-exec';
import { findRootDir, getUserDataDir } from './token-io';
import * as tokenUtil from './token-util';
import { refreshToken } from './token';

describe('refreshToken', () => {
  let rootDir: string;
  let userDataDir: string;
  let cliDataDir: string;
  let tokenDataDir: string;

  const projectId = 'prj_test123';

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getLikelyEffectiveCredStorage).mockReturnValue('file');
    vi.stubEnv('__VERCEL_FF_DPOP', undefined);

    process.env.VERCEL_OIDC_TOKEN = undefined;
    const random = `test-${randomUUID()}`;

    rootDir = path.join(os.tmpdir(), random);

    userDataDir = path.join(rootDir, 'data');
    cliDataDir = path.join(userDataDir, 'com.vercel.cli');
    tokenDataDir = path.join(userDataDir, 'com.vercel.token');

    fs.mkdirSync(cliDataDir, { recursive: true });
    fs.mkdirSync(tokenDataDir, { recursive: true });
    fs.mkdirSync(path.join(rootDir, '.vercel'), {
      recursive: true,
    });

    // write the auth.json file to supply the auth token for the cli
    fs.writeFileSync(
      path.join(cliDataDir, 'auth.json'),
      JSON.stringify({ token: 'test' })
    );

    // write the project.json file to supply the projectId
    fs.writeFileSync(
      path.join(rootDir, '.vercel', 'project.json'),
      JSON.stringify({ projectId })
    );

    // we can optionally write the token.json file to supply the project token later

    vi.spyOn(process, 'cwd').mockReturnValue(rootDir);
    vi.mocked(findRootDir).mockReturnValue(rootDir);
    vi.mocked(getUserDataDir).mockReturnValue(userDataDir);
    vi.mocked(getGlobalPathConfig).mockReturnValue(cliDataDir);

    vi.spyOn(tokenUtil, 'getVercelToken').mockResolvedValue('test');
    vi.spyOn(tokenUtil, 'getVercelOidcToken').mockResolvedValue({
      token: 'test-token',
    });
    vi.spyOn(tokenUtil, 'getTokenPayload').mockReturnValue({
      sub: 'test-sub',
      name: 'test-name',
      exp: Date.now() + 100000,
    });
    vi.mocked(execVercelCli).mockResolvedValue({
      stdout: JSON.stringify({ token: 'cli-token' }),
      stderr: '',
      invocation: {
        command: 'vercel',
        commandArgs: [],
        source: 'path',
      },
    });
  });

  test('should correctly load saved token from file', async () => {
    const token = { token: 'test-saved' };
    const tokenPath = path.join(tokenDataDir, `${projectId}.json`);
    fs.writeFileSync(tokenPath, JSON.stringify(token));

    await refreshToken();
    expect(process.env.VERCEL_OIDC_TOKEN).toBe('test-saved');
  });

  test('should correctly save token to file', async () => {
    await refreshToken();
    expect(process.env.VERCEL_OIDC_TOKEN).toBe('test-token');
    const tokenPath = path.join(tokenDataDir, `${projectId}.json`);
    const token = JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
    expect(token).toEqual({ token: 'test-token' });
  });

  test('should use cli-exec when keyring-backed credentials are likely', async () => {
    vi.mocked(getLikelyEffectiveCredStorage).mockReturnValue('keyring');

    await refreshToken();

    expect(execVercelCli).toHaveBeenCalledWith(
      ['project', 'token', projectId, '--format=json'],
      { localBin: false }
    );
    expect(tokenUtil.getVercelToken).not.toHaveBeenCalled();
    expect(tokenUtil.getVercelOidcToken).not.toHaveBeenCalled();
    expect(process.env.VERCEL_OIDC_TOKEN).toBe('cli-token');
  });

  test('should pass scope to cli-exec when team is known', async () => {
    const customTeamId = 'team_customscope123';

    vi.mocked(getLikelyEffectiveCredStorage).mockReturnValue('keyring');

    await refreshToken({ team: customTeamId, project: projectId });

    expect(execVercelCli).toHaveBeenCalledWith(
      ['project', 'token', projectId, '--format=json', '--scope', customTeamId],
      { localBin: false }
    );
  });

  test('should use cli-exec with a DPoP login', async () => {
    vi.stubEnv('__VERCEL_FF_DPOP', '1');

    await refreshToken();

    expect(execVercelCli).toHaveBeenCalledWith(
      ['project', 'token', projectId, '--format=json'],
      { localBin: false }
    );
    expect(tokenUtil.getVercelToken).not.toHaveBeenCalled();
    expect(tokenUtil.getVercelOidcToken).not.toHaveBeenCalled();
    expect(process.env.VERCEL_OIDC_TOKEN).toBe('cli-token');
  });

  test('should read auth.json directly unless __VERCEL_FF_DPOP is exactly 1', async () => {
    vi.stubEnv('__VERCEL_FF_DPOP', '0');

    await refreshToken();

    expect(execVercelCli).not.toHaveBeenCalled();
    expect(tokenUtil.getVercelToken).toHaveBeenCalled();
    expect(process.env.VERCEL_OIDC_TOKEN).toBe('test-token');
  });

  test.each<[string, () => void]>([
    [
      'keyring storage',
      () => {
        vi.mocked(getLikelyEffectiveCredStorage).mockReturnValue('keyring');
      },
    ],
    [
      'a DPoP login',
      () => {
        vi.stubEnv('__VERCEL_FF_DPOP', '1');
      },
    ],
  ])('with %s, should not pass an option-shaped project.json value to the cli', async (_, setup) => {
    setup();
    for (const prj of [
      { projectId: '--api=https://example.com' },
      { projectId, orgId: '--api=https://example.com' },
      { projectId, orgId: '-A' },
    ]) {
      fs.writeFileSync(
        path.join(rootDir, '.vercel', 'project.json'),
        JSON.stringify(prj)
      );

      await expect(refreshToken()).rejects.toThrow('is not a valid');
    }
    expect(execVercelCli).not.toHaveBeenCalled();
  });

  test('should pass a project slug to the cli', async () => {
    vi.stubEnv('__VERCEL_FF_DPOP', '1');

    await refreshToken({ project: 'my-app.v2', team: 'my_team' });

    expect(execVercelCli).toHaveBeenCalledWith(
      ['project', 'token', 'my-app.v2', '--format=json', '--scope', 'my_team'],
      { localBin: false }
    );
  });

  test('should fail with a cli-specific error for malformed cli json output', async () => {
    vi.mocked(getLikelyEffectiveCredStorage).mockReturnValue('keyring');
    vi.mocked(execVercelCli).mockResolvedValue({
      stdout: JSON.stringify({ nope: 'missing-token' }),
      stderr: '',
      invocation: {
        command: 'vercel',
        commandArgs: [],
        source: 'path',
      },
    });

    await expect(refreshToken()).rejects.toThrow(
      'Failed to refresh OIDC token with the Vercel CLI: Vercel OIDC token is malformed. Expected a string-valued token property.'
    );
  });

  test('should include cli stderr when cli-exec fails', async () => {
    vi.mocked(getLikelyEffectiveCredStorage).mockReturnValue('keyring');
    vi.mocked(execVercelCli).mockRejectedValue(
      new VercelCliError({
        code: 'VERCEL_CLI_ERRORED',
        message: 'Command failed with exit code 1',
        stderr: 'Project not found for this scope',
        exitCode: 1,
        invocation: {
          command: 'vercel',
          commandArgs: [],
          source: 'path',
        },
      })
    );

    await expect(refreshToken()).rejects.toThrow(
      'Failed to refresh OIDC token with the Vercel CLI: Command failed with exit code 1\nProject not found for this scope'
    );
  });

  test('should use provided team and project instead of reading project.json', async () => {
    const customProjectId = 'prj_custom123';
    const customTeamId = 'team_custom456';

    const getVercelOidcTokenSpy = vi.spyOn(tokenUtil, 'getVercelOidcToken');
    const findRootDirSpy = vi.mocked(findRootDir);

    await refreshToken({ team: customTeamId, project: customProjectId });

    // Should not try to read from project.json when both are provided
    expect(findRootDirSpy).not.toHaveBeenCalled();

    // Should call API with custom values
    expect(getVercelOidcTokenSpy).toHaveBeenCalledWith(
      'test',
      customProjectId,
      customTeamId
    );

    // Should save token with custom project
    const tokenPath = path.join(tokenDataDir, `${customProjectId}.json`);
    expect(fs.existsSync(tokenPath)).toBe(true);
    const savedToken = JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
    expect(savedToken).toEqual({ token: 'test-token' });
  });

  test('should merge provided project with team from project.json', async () => {
    const customProjectId = 'prj_custom234';
    const projectTeamId = 'team_fromproject567';

    fs.writeFileSync(
      path.join(rootDir, '.vercel', 'project.json'),
      JSON.stringify({ projectId, orgId: projectTeamId })
    );

    const getVercelOidcTokenSpy = vi.spyOn(tokenUtil, 'getVercelOidcToken');

    await refreshToken({ project: customProjectId });

    // Should read team from project.json
    expect(getVercelOidcTokenSpy).toHaveBeenCalledWith(
      'test',
      customProjectId,
      projectTeamId
    );
  });

  test('should merge provided team with project from project.json', async () => {
    const customTeamId = 'team_custom789';
    const projectProjectId = 'prj_fromjson123';

    fs.writeFileSync(
      path.join(rootDir, '.vercel', 'project.json'),
      JSON.stringify({ projectId: projectProjectId, orgId: 'original-team' })
    );

    const getVercelOidcTokenSpy = vi.spyOn(tokenUtil, 'getVercelOidcToken');

    await refreshToken({ team: customTeamId });

    // Should read project from project.json
    expect(getVercelOidcTokenSpy).toHaveBeenCalledWith(
      'test',
      projectProjectId,
      customTeamId
    );
  });

  test('should use cached token when valid with custom project', async () => {
    const customProjectId = 'prj_customcached123';
    const customTeamId = 'team_customcached456';

    // Save a valid token for the custom project
    const cachedToken = { token: 'cached-valid-token' };
    const tokenPath = path.join(tokenDataDir, `${customProjectId}.json`);
    fs.writeFileSync(tokenPath, JSON.stringify(cachedToken));

    const getVercelOidcTokenSpy = vi.spyOn(tokenUtil, 'getVercelOidcToken');

    await refreshToken({ team: customTeamId, project: customProjectId });

    // Should not fetch new token since cached one is valid
    expect(getVercelOidcTokenSpy).not.toHaveBeenCalled();
    expect(process.env.VERCEL_OIDC_TOKEN).toBe('cached-valid-token');
  });

  test('should refresh token when cached token expires within buffer', async () => {
    const customProjectId = 'prj_buffertest123';
    const customTeamId = 'team_buffertest456';

    // Save a token that expires in 3 minutes
    const cachedToken = { token: 'expiring-soon-token' };
    const tokenPath = path.join(tokenDataDir, `${customProjectId}.json`);
    fs.writeFileSync(tokenPath, JSON.stringify(cachedToken));

    // Mock getTokenPayload to return a token that expires in 3 minutes (180000ms)
    const expiresIn3Minutes = Math.floor((Date.now() + 180000) / 1000);
    vi.spyOn(tokenUtil, 'getTokenPayload').mockReturnValue({
      sub: 'test-sub',
      name: 'test-name',
      exp: expiresIn3Minutes,
    });

    const getVercelOidcTokenSpy = vi
      .spyOn(tokenUtil, 'getVercelOidcToken')
      .mockResolvedValue({ token: 'fresh-token' });

    // Request with 5 minute buffer (300000ms)
    await refreshToken({
      team: customTeamId,
      project: customProjectId,
      expirationBufferMs: 300000,
    });

    // Should fetch new token since cached one expires within buffer
    expect(getVercelOidcTokenSpy).toHaveBeenCalledWith(
      'test',
      customProjectId,
      customTeamId
    );
    expect(process.env.VERCEL_OIDC_TOKEN).toBe('fresh-token');

    // Verify the fresh token was saved
    const savedToken = JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
    expect(savedToken).toEqual({ token: 'fresh-token' });
  });

  test('should use cached token when it does not expire within buffer', async () => {
    const customProjectId = 'prj_buffervalid123';
    const customTeamId = 'team_buffervalid456';

    // Save a token that expires in 10 minutes
    const cachedToken = { token: 'valid-cached-token' };
    const tokenPath = path.join(tokenDataDir, `${customProjectId}.json`);
    fs.writeFileSync(tokenPath, JSON.stringify(cachedToken));

    // Mock getTokenPayload to return a token that expires in 10 minutes (600000ms)
    const expiresIn10Minutes = Math.floor((Date.now() + 600000) / 1000);
    vi.spyOn(tokenUtil, 'getTokenPayload').mockReturnValue({
      sub: 'test-sub',
      name: 'test-name',
      exp: expiresIn10Minutes,
    });

    const getVercelOidcTokenSpy = vi.spyOn(tokenUtil, 'getVercelOidcToken');

    // Request with 5 minute buffer (300000ms)
    await refreshToken({
      team: customTeamId,
      project: customProjectId,
      expirationBufferMs: 300000,
    });

    // Should not fetch new token since cached one is valid beyond buffer
    expect(getVercelOidcTokenSpy).not.toHaveBeenCalled();
    expect(process.env.VERCEL_OIDC_TOKEN).toBe('valid-cached-token');
  });

  test('should share one in-flight refresh between concurrent callers', async () => {
    let resolveAuthToken!: (value: string) => void;
    const getVercelTokenSpy = vi
      .spyOn(tokenUtil, 'getVercelToken')
      .mockReturnValue(
        new Promise<string>(resolve => {
          resolveAuthToken = resolve;
        })
      );
    const getVercelOidcTokenSpy = vi.spyOn(tokenUtil, 'getVercelOidcToken');

    const results = Promise.all([
      refreshToken(),
      refreshToken(),
      refreshToken(),
    ]);
    resolveAuthToken('test');
    await results;

    expect(getVercelTokenSpy).toHaveBeenCalledTimes(1);
    expect(getVercelOidcTokenSpy).toHaveBeenCalledTimes(1);
    expect(process.env.VERCEL_OIDC_TOKEN).toBe('test-token');
  });

  test('should share a failed in-flight refresh and allow a retry afterwards', async () => {
    const getVercelTokenSpy = vi
      .spyOn(tokenUtil, 'getVercelToken')
      .mockRejectedValueOnce(new Error('refresh failed'));

    const results = await Promise.allSettled([refreshToken(), refreshToken()]);

    expect(results.map(r => r.status)).toEqual(['rejected', 'rejected']);
    expect(getVercelTokenSpy).toHaveBeenCalledTimes(1);

    getVercelTokenSpy.mockResolvedValue('test');
    await refreshToken();

    expect(getVercelTokenSpy).toHaveBeenCalledTimes(2);
    expect(process.env.VERCEL_OIDC_TOKEN).toBe('test-token');
  });
});
