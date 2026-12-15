import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from 'sandbox';
import sandbox from '../../../../src/commands/sandbox';
import {
  clearDpopStateForTesting,
  createDpopKey,
} from '../../../../src/util/dpop';
import { useNodeVersion } from '../../../helpers/node-version';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';

vi.mock('sandbox', () => ({
  createApp: vi.fn(),
}));

type AuthHeadersProvider = Parameters<typeof createApp>[0]['getAuthHeaders'];

const SANDBOXES_URL = 'https://api.vercel.com/v2/sandboxes?teamId=team_dummy';

function proofPayload(proof: string | undefined) {
  return JSON.parse(
    Buffer.from((proof ?? '').split('.')[1], 'base64url').toString()
  );
}

describe('sandbox with a saved login', () => {
  useNodeVersion('22.19.0');

  // What sandbox got: its options, and `VERCEL_AUTH_TOKEN` while it ran.
  let getAuthHeaders: AuthHeadersProvider;
  let authTokenDuringRun: string | undefined;

  beforeEach(() => {
    vi.stubEnv('VERCEL_AUTH_TOKEN', undefined);
    vi.stubEnv('VERCEL_TOKEN', undefined);
    clearDpopStateForTesting();
    getAuthHeaders = undefined;
    authTokenDuringRun = undefined;
    vi.mocked(createApp).mockImplementation(opts => {
      getAuthHeaders = opts.getAuthHeaders;
      return {
        run: async () => {
          authTokenDuringRun = process.env.VERCEL_AUTH_TOKEN;
        },
      };
    });
    client.cwd = setupTmpDir();
    client.setArgv('sandbox', 'list');
  });

  afterEach(() => {
    vi.mocked(createApp).mockReset();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  describe('a DPoP login', () => {
    /** The headers sandbox would send with one request. */
    async function requestHeaders(method: string, url: string) {
      if (!getAuthHeaders) {
        throw new Error('sandbox got no getAuthHeaders');
      }
      return getAuthHeaders(method, url);
    }

    beforeEach(() => {
      client.authConfig = {
        token: 'vca_token',
        dpop: { key: createDpopKey() },
      };
    });

    it('signs a proof for each sandbox request and keeps the token out of the environment', async () => {
      expect(await sandbox(client)).toBe(0);

      expect(authTokenDuringRun).toBeUndefined();
      const headers = await requestHeaders('POST', SANDBOXES_URL);
      expect(headers.authorization).toBe('DPoP vca_token');
      expect(proofPayload(headers.dpop)).toMatchObject({
        htm: 'POST',
        htu: 'https://api.vercel.com/v2/sandboxes',
      });
    });

    it('puts the nonce of a response in the next proof', async () => {
      expect(await sandbox(client)).toBe(0);

      getAuthHeaders?.onResponse?.(
        SANDBOXES_URL,
        new Headers({ 'dpop-nonce': 'nonce_1' })
      );
      const headers = await requestHeaders('GET', SANDBOXES_URL);
      expect(proofPayload(headers.dpop).nonce).toBe('nonce_1');
    });

    it('refreshes an expired login when sandbox sends a request, not before', async () => {
      const ensureAuthorized = vi
        .spyOn(client, 'ensureAuthorized')
        .mockImplementation(async () => {
          await Promise.resolve();
          client.authConfig.token = 'vca_refreshed';
        });

      expect(await sandbox(client)).toBe(0);
      expect(ensureAuthorized).not.toHaveBeenCalled();

      const headers = await requestHeaders('GET', SANDBOXES_URL);
      expect(headers.authorization).toBe('DPoP vca_refreshed');
    });

    it('keeps a refresh failure and does not refresh again', async () => {
      const refreshFailure = new Error('refresh failed');
      const ensureAuthorized = vi
        .spyOn(client, 'ensureAuthorized')
        .mockRejectedValue(refreshFailure);
      expect(await sandbox(client)).toBe(0);

      await expect(requestHeaders('GET', SANDBOXES_URL)).rejects.toBe(
        refreshFailure
      );
      await expect(requestHeaders('GET', SANDBOXES_URL)).rejects.toBe(
        refreshFailure
      );
      expect(ensureAuthorized).toHaveBeenCalledTimes(1);
    });

    it('fails a request when the refresh removed the login', async () => {
      vi.spyOn(client, 'ensureAuthorized').mockImplementation(async () => {
        await Promise.resolve();
        client.authConfig = {};
      });
      expect(await sandbox(client)).toBe(0);

      await expect(requestHeaders('GET', SANDBOXES_URL)).rejects.toThrow(
        'Not logged in.'
      );
    });

    it('sends no credentials to a host outside the Vercel API', async () => {
      expect(await sandbox(client)).toBe(0);

      expect(
        await requestHeaders('GET', 'https://example.com/v2/sandboxes')
      ).toEqual({});
    });

    it('leaves a token in VERCEL_AUTH_TOKEN to sandbox', async () => {
      vi.stubEnv('VERCEL_AUTH_TOKEN', 'token_other');

      expect(await sandbox(client)).toBe(0);

      expect(authTokenDuringRun).toBe('token_other');
      expect(getAuthHeaders).toBeUndefined();
    });
  });

  describe('a login without DPoP', () => {
    it('passes the token in VERCEL_AUTH_TOKEN, as before, and removes it after the run', async () => {
      const ensureAuthorized = vi.spyOn(client, 'ensureAuthorized');

      expect(await sandbox(client)).toBe(0);

      expect(authTokenDuringRun).toBe('token_dummy');
      expect(getAuthHeaders).toBeUndefined();
      expect(ensureAuthorized).not.toHaveBeenCalled();
      expect(process.env.VERCEL_AUTH_TOKEN).toBeUndefined();
    });
  });
});
