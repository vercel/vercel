import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from 'sandbox';
import sandbox from '../../../../src/commands/sandbox';
import { introspectToken } from '../../../../src/util/introspect-token';
import { useNodeVersion } from '../../../helpers/node-version';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { useAppToken } from '../../../mocks/app-token';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';

vi.mock('sandbox', () => ({
  createApp: vi.fn(),
}));
vi.mock('../../../../src/util/introspect-token', () => ({
  introspectToken: vi.fn(),
}));

describe('sandbox with an app token', () => {
  useNodeVersion('22.19.0');

  const run = vi.fn(async () => {});
  const originalAuthToken = process.env.VERCEL_AUTH_TOKEN;

  // `/v2/user` refuses an app token; a user's token reads it.
  let userStatus: 200 | 403;
  let userRequests: number;

  beforeEach(() => {
    delete process.env.VERCEL_AUTH_TOKEN;
    userStatus = 403;
    userRequests = 0;
    client.scenario.get('/v2/user', (_req, res) => {
      userRequests++;
      if (userStatus === 200) {
        res.json({ user: { id: 'user_dummy', username: 'dummy' } });
      } else {
        res
          .status(403)
          .json({ error: { code: 'forbidden', message: 'forbidden' } });
      }
    });
    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_dummy'));
    vi.mocked(createApp).mockImplementation(() => ({ run }));
    client.authConfig.tokenSource = 'env';
    client.cwd = setupTmpDir();
  });

  afterEach(() => {
    vi.mocked(createApp).mockReset();
    vi.mocked(introspectToken).mockReset();
    run.mockClear();
    if (typeof originalAuthToken === 'string') {
      process.env.VERCEL_AUTH_TOKEN = originalAuthToken;
    } else {
      delete process.env.VERCEL_AUTH_TOKEN;
    }
  });

  it('passes the token’s team as the scope', async () => {
    client.setArgv('sandbox', 'list');

    expect(await sandbox(client)).toBe(0);
    expect(run).toHaveBeenCalledWith(['--scope', 'team_dummy', 'list']);
    expect(userRequests).toBe(0);
  });

  it('passes the team of a team-bound token without fetching the user', async () => {
    userStatus = 200;
    vi.mocked(introspectToken).mockResolvedValue({
      active: true,
      client_id: 'cl_app',
      team: { id: 'team_dummy' },
    });
    client.authConfig.tokenSource = 'flag';
    client.setArgv('sandbox', 'list');

    expect(await sandbox(client)).toBe(0);
    expect(run).toHaveBeenCalledWith(['--scope', 'team_dummy', 'list']);
    expect(userRequests).toBe(0);
    expect(introspectToken).toHaveBeenCalledTimes(1);
  });

  it('does not look up the user or token for a saved login', async () => {
    userStatus = 200;
    client.authConfig.tokenSource = undefined;
    client.setArgv('sandbox', 'list');

    expect(await sandbox(client)).toBe(0);
    expect(run).toHaveBeenCalledWith(['list']);
    expect(userRequests).toBe(0);
    expect(introspectToken).not.toHaveBeenCalled();
  });

  it('does not pass a scope when sandbox authenticates with another token', async () => {
    process.env.VERCEL_AUTH_TOKEN = 'token_other';
    client.setArgv('sandbox', 'list');

    expect(await sandbox(client)).toBe(0);
    expect(run).toHaveBeenCalledWith(['list']);
    expect(introspectToken).not.toHaveBeenCalled();
  });

  it('does not look up the token’s team in a linked directory', async () => {
    mkdirSync(join(client.cwd, '.vercel'));
    writeFileSync(
      join(client.cwd, '.vercel', 'project.json'),
      JSON.stringify({ orgId: 'team_dummy', projectId: 'prj_sbx' })
    );
    client.setArgv('sandbox', 'list');

    expect(await sandbox(client)).toBe(0);
    expect(run).toHaveBeenCalledWith(['list']);
    expect(introspectToken).not.toHaveBeenCalled();
  });

  it.each([
    [['exec', 'sbx_1', 'ls', '-S', '/tmp']],
    [['exec', 'sbx_1', 'curl', '-T', 'file.txt', 'https://example.com']],
    [['exec', 'sbx_1', 'grep', 'constructor', 'src/index.js']],
    [['create', '--env', 'toString=1']],
  ])('forwards %j unchanged with the token’s team', async args => {
    client.setArgv('sandbox', ...args);

    expect(await sandbox(client)).toBe(0);
    expect(run).toHaveBeenCalledWith(['--scope', 'team_dummy', ...args]);
  });

  it('passes the token’s team when only the child command has a scope', async () => {
    client.setArgv(
      'sandbox',
      'exec',
      'sbx_1',
      '--',
      'deploy',
      '--scope',
      'x',
      '-S',
      'y'
    );

    expect(await sandbox(client)).toBe(0);
    expect(run).toHaveBeenCalledWith([
      '--scope',
      'team_dummy',
      'exec',
      'sbx_1',
      '--',
      'deploy',
      '--scope',
      'x',
      '-S',
      'y',
    ]);
  });

  it('keeps a scope passed to the sandbox command', async () => {
    client.setArgv('sandbox', 'list', '--scope', 'team_other');

    expect(await sandbox(client)).toBe(0);
    expect(run).toHaveBeenCalledWith(['list', '--scope', 'team_other']);
  });

  it.each([
    [['list', '--scope=x']],
    [['list', '--scope']],
    [['list', '--team', 'x']],
  ])('forwards %j without passing the token’s team', async args => {
    client.setArgv('sandbox', ...args);

    expect(await sandbox(client)).toBe(0);
    expect(run).toHaveBeenCalledWith(args);
    expect(introspectToken).not.toHaveBeenCalled();
  });
});

describe('sandbox with a user login', () => {
  useNodeVersion('22.19.0');

  const run = vi.fn(async () => {});

  beforeEach(() => {
    useUser();
    vi.mocked(createApp).mockImplementation(() => ({ run }));
    client.cwd = setupTmpDir();
  });

  afterEach(() => {
    vi.mocked(createApp).mockReset();
    vi.mocked(introspectToken).mockReset();
    run.mockClear();
  });

  it('forwards arguments after the sandbox command unchanged', async () => {
    client.setArgv('sandbox', 'exec', 'sbx_1', 'ls', '-S', '/tmp');

    expect(await sandbox(client)).toBe(0);
    expect(run).toHaveBeenCalledWith(['exec', 'sbx_1', 'ls', '-S', '/tmp']);
  });
});
