import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from 'sandbox';
import sandbox, {
  isCustomSandboxApiUrl,
} from '../../../../src/commands/sandbox';
import {
  clearDpopStateForTesting,
  createDpopKey,
} from '../../../../src/util/dpop';
import { introspectToken } from '../../../../src/util/introspect-token';
import { useNodeVersion } from '../../../helpers/node-version';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { useAppToken } from '../../../mocks/app-token';
import { client } from '../../../mocks/client';

vi.mock('sandbox', () => ({
  createApp: vi.fn(),
}));
vi.mock('../../../../src/util/introspect-token', () => ({
  introspectToken: vi.fn(),
}));

type AuthHeadersProvider = Parameters<typeof createApp>[0]['getAuthHeaders'];

describe('isCustomSandboxApiUrl', () => {
  it.each([
    [undefined],
    [''],
    ['   '],
    ['https://api.vercel.com'],
    ['https://api.vercel.com/'],
    ['https://api.vercel.com:443'],
    ['https://api.vercel.com:443/'],
    ['HTTPS://API.VERCEL.COM/'],
  ])('treats %j as the default Vercel API', url => {
    expect(isCustomSandboxApiUrl(url)).toBe(false);
  });

  it.each([
    ['http://127.0.0.1:8080'],
    ['https://sandbox.example.com'],
    ['http://api.vercel.com'],
    ['https://api.vercel.com:8443'],
    ['https://api.vercel.com/custom'],
    ['https://api.vercel.com?foo=bar'],
    ['https://api.vercel.com#fragment'],
    ['https://user:pass@api.vercel.com'],
    ['https://api.vercel.com.example.com'],
    ['not-a-valid-url'],
  ])('treats %j as a custom endpoint (fail-closed)', url => {
    expect(isCustomSandboxApiUrl(url)).toBe(true);
  });
});

describe('sandbox with VERCEL_SANDBOX_API_URL', () => {
  useNodeVersion('22.19.0');

  let getAuthHeaders: AuthHeadersProvider;
  let authTokenDuringRun: string | undefined;
  let sandboxApiTokenDuringRun: string | undefined;
  let runArgs: string[] | undefined;

  beforeEach(() => {
    vi.stubEnv('VERCEL_SANDBOX_API_URL', undefined);
    vi.stubEnv('VERCEL_SANDBOX_API_TOKEN', undefined);
    vi.stubEnv('VERCEL_AUTH_TOKEN', undefined);
    vi.stubEnv('VERCEL_TOKEN', undefined);
    clearDpopStateForTesting();
    getAuthHeaders = undefined;
    authTokenDuringRun = undefined;
    sandboxApiTokenDuringRun = undefined;
    runArgs = undefined;

    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_dummy'));
    vi.mocked(createApp).mockImplementation(opts => {
      getAuthHeaders = opts.getAuthHeaders;
      return {
        run: async args => {
          runArgs = args;
          authTokenDuringRun = process.env.VERCEL_AUTH_TOKEN;
          sandboxApiTokenDuringRun = process.env.VERCEL_SANDBOX_API_TOKEN;
        },
      };
    });

    client.cwd = setupTmpDir();
    client.setArgv('sandbox', 'list');
  });

  afterEach(() => {
    vi.mocked(createApp).mockReset();
    vi.mocked(introspectToken).mockReset();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  describe.each([
    ['http://127.0.0.1:8080'],
    ['https://sandbox.example.com'],
    ['not-a-valid-url'],
  ])('custom endpoint %s', customUrl => {
    beforeEach(() => {
      vi.stubEnv('VERCEL_SANDBOX_API_URL', customUrl);
    });

    it('does not inject saved login token, VERCEL_TOKEN, or DPoP headers and skips introspectToken', async () => {
      vi.stubEnv('VERCEL_TOKEN', 'cloud_env_token');
      vi.stubEnv('VERCEL_SANDBOX_API_TOKEN', 'custom_endpoint_token');
      client.authConfig = {
        token: 'cloud_saved_token',
        tokenSource: 'env',
      };

      expect(await sandbox(client)).toBe(0);
      expect(authTokenDuringRun).toBeUndefined();
      expect(getAuthHeaders).toBeUndefined();
      expect(sandboxApiTokenDuringRun).toBe('custom_endpoint_token');
      expect(introspectToken).not.toHaveBeenCalled();
      expect(runArgs).toEqual(['list']);
    });

    it('does not attach DPoP getAuthHeaders for a DPoP login', async () => {
      client.authConfig = {
        token: 'vca_dpop_token',
        dpop: { key: createDpopKey() },
      };

      expect(await sandbox(client)).toBe(0);
      expect(authTokenDuringRun).toBeUndefined();
      expect(getAuthHeaders).toBeUndefined();
      expect(introspectToken).not.toHaveBeenCalled();
    });

    it('runs without Vercel cloud credentials when logged out', async () => {
      vi.stubEnv('VERCEL_SANDBOX_API_TOKEN', 'custom_only_token');
      client.authConfig = {};

      expect(await sandbox(client)).toBe(0);
      expect(authTokenDuringRun).toBeUndefined();
      expect(getAuthHeaders).toBeUndefined();
      expect(sandboxApiTokenDuringRun).toBe('custom_only_token');
      expect(introspectToken).not.toHaveBeenCalled();
      expect(runArgs).toEqual(['list']);
    });

    it('does not overwrite an existing VERCEL_AUTH_TOKEN with cloud credentials', async () => {
      vi.stubEnv('VERCEL_AUTH_TOKEN', 'existing_auth_token');
      vi.stubEnv('VERCEL_TOKEN', 'cloud_env_token');
      client.authConfig = { token: 'cloud_saved_token', tokenSource: 'env' };

      expect(await sandbox(client)).toBe(0);
      expect(authTokenDuringRun).toBe('existing_auth_token');
      expect(getAuthHeaders).toBeUndefined();
      expect(introspectToken).not.toHaveBeenCalled();
    });

    it('forwards explicit root --token without setting VERCEL_AUTH_TOKEN or calling introspectToken', async () => {
      client.authConfig = { token: 'explicit_tok', tokenSource: 'flag' };
      client.setArgv('--token', 'explicit_tok', 'sandbox', 'list');

      expect(await sandbox(client)).toBe(0);
      expect(authTokenDuringRun).toBeUndefined();
      expect(getAuthHeaders).toBeUndefined();
      expect(introspectToken).not.toHaveBeenCalled();
      expect(runArgs).toEqual(['--token', 'explicit_tok', 'list']);
    });

    it('forwards root -t and --scope before -- even when child command passes --token', async () => {
      client.authConfig = { token: 'root_tok', tokenSource: 'flag' };
      client.setArgv(
        '--scope',
        'team_custom',
        '-t',
        'root_tok',
        'sandbox',
        'exec',
        '-t',
        'sbx_1',
        '--',
        'cmd',
        '--token',
        'child_tok'
      );

      expect(await sandbox(client)).toBe(0);
      expect(authTokenDuringRun).toBeUndefined();
      expect(introspectToken).not.toHaveBeenCalled();
      expect(runArgs).toEqual([
        '--scope',
        'team_custom',
        '--token',
        'root_tok',
        'exec',
        '-t',
        'sbx_1',
        '--',
        'cmd',
        '--token',
        'child_tok',
      ]);
    });

    it.each([
      [['list', '--token', 'sub_tok']],
      [['list', '--token=sub_tok']],
    ])('does not duplicate root --token when sandbox args already specify it (%j)', async args => {
      client.authConfig = { token: 'root_tok', tokenSource: 'flag' };
      client.setArgv('--token', 'root_tok', 'sandbox', ...args);

      expect(await sandbox(client)).toBe(0);
      expect(authTokenDuringRun).toBeUndefined();
      expect(introspectToken).not.toHaveBeenCalled();
      expect(runArgs).toEqual(args);
    });
  });

  describe.each([
    [undefined],
    [''],
    ['https://api.vercel.com'],
    ['https://api.vercel.com:443/'],
  ])('default endpoint %j', defaultUrl => {
    beforeEach(() => {
      vi.stubEnv('VERCEL_SANDBOX_API_URL', defaultUrl);
    });

    it('preserves VERCEL_AUTH_TOKEN injection for a saved non-DPoP login', async () => {
      client.authConfig = { token: 'token_dummy' };

      expect(await sandbox(client)).toBe(0);
      expect(authTokenDuringRun).toBe('token_dummy');
      expect(getAuthHeaders).toBeUndefined();
      expect(runArgs).toEqual(['list']);
    });

    it('preserves DPoP getAuthHeaders for a DPoP login', async () => {
      client.authConfig = {
        token: 'vca_dpop_token',
        dpop: { key: createDpopKey() },
      };

      expect(await sandbox(client)).toBe(0);
      expect(authTokenDuringRun).toBeUndefined();
      expect(getAuthHeaders).toBeTypeOf('function');
      expect(runArgs).toEqual(['list']);
    });

    it('preserves VERCEL_TOKEN injection and app-token scope introspection', async () => {
      vi.stubEnv('VERCEL_TOKEN', 'app_env_token');
      client.authConfig = { token: 'app_env_token', tokenSource: 'env' };

      expect(await sandbox(client)).toBe(0);
      expect(authTokenDuringRun).toBe('app_env_token');
      expect(introspectToken).toHaveBeenCalledTimes(1);
      expect(runArgs).toEqual(['--scope', 'team_dummy', 'list']);
    });

    it('preserves root --token injection into VERCEL_AUTH_TOKEN', async () => {
      client.authConfig = { token: 'flag_token', tokenSource: 'flag' };
      client.setArgv('--token', 'flag_token', 'sandbox', 'list');

      expect(await sandbox(client)).toBe(0);
      expect(authTokenDuringRun).toBe('flag_token');
      expect(introspectToken).toHaveBeenCalledTimes(1);
      expect(runArgs).toEqual(['--scope', 'team_dummy', 'list']);
    });
  });
});
