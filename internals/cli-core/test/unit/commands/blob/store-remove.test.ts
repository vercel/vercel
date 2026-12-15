import { describe, beforeEach, expect, it, vi } from 'vitest';
import { resolve } from 'path';
import { client } from '../../../mocks/client';
import removeStore from '../../../../src/commands/blob/store-remove';
import * as linkModule from '../../../../src/util/projects/link';
import * as envPullModule from '../../../../src/commands/env/pull';
import { APIError, EnvFileSymlinkError } from '../../../../src/util/errors-ts';
import humanizePath from '../../../../src/util/humanize-path';
import output from '../../../../src/output-manager';
import type { BlobRWToken } from '../../../../src/util/blob/token';

// Mock the external dependencies
vi.mock('../../../../src/util/projects/link');
vi.mock('../../../../src/util/blob/token', async () => {
  const actual = await vi.importActual<
    typeof import('../../../../src/util/blob/token')
  >('../../../../src/util/blob/token');
  return { ...actual, getBlobRWToken: vi.fn() };
});
vi.mock('../../../../src/output-manager');
vi.mock('../../../../src/commands/env/pull');

const mockedGetLinkedProject = vi.mocked(linkModule.getLinkedProject);
const mockedEnvPullCommandLogic = vi.mocked(envPullModule.envPullCommandLogic);
const mockedOutput = vi.mocked(output);

function mockFetchForRemove(
  storeData: { id: string; name: string },
  connections: { project: { id?: string; name: string } }[] = []
) {
  return vi
    .fn()
    .mockResolvedValueOnce({ store: storeData }) // GET store
    .mockResolvedValueOnce({ connections }) // GET connections
    .mockResolvedValueOnce({}) // DELETE connections
    .mockResolvedValueOnce({}); // DELETE store
}

describe('blob store remove', () => {
  const textInputMock = vi.fn().mockResolvedValue('store_1234567890123456');
  const confirmInputMock = vi.fn().mockResolvedValue(true);

  const noToken: BlobRWToken = { success: false, error: 'No token' };

  beforeEach(() => {
    vi.clearAllMocks();
    client.reset();

    client.fetch = mockFetchForRemove({
      id: 'store_1234567890123456',
      name: 'Test Store',
    });

    client.input.text = textInputMock;
    client.input.confirm = confirmInputMock;

    mockedEnvPullCommandLogic.mockResolvedValue(undefined);

    // Default linked project mock
    mockedGetLinkedProject.mockResolvedValue({
      status: 'linked',
      project: {
        id: 'proj_123',
        name: 'my-project',
        accountId: 'org_123',
        updatedAt: Date.now(),
        createdAt: Date.now(),
      },
      org: { id: 'org_123', slug: 'my-org', type: 'user' },
    });
  });

  describe('successful store deletion', () => {
    it('should delete store with provided ID', async () => {
      const storeId = 'store_abcd1234567890efgh';
      client.setArgv('blob', 'store', 'remove', storeId);

      const exitCode = await removeStore(client, [storeId], noToken);

      expect(exitCode).toBe(0);
      expect(mockedGetLinkedProject).toHaveBeenCalledWith(client, {
        allowOwnerLookupFallback: true,
      });

      // Should fetch store details and connections
      expect(client.fetch).toHaveBeenNthCalledWith(
        1,
        `/v1/storage/stores/${storeId}`,
        { method: 'GET', accountId: 'org_123' }
      );
      expect(client.fetch).toHaveBeenNthCalledWith(
        2,
        `/v1/storage/stores/${storeId}/connections`,
        { method: 'GET', accountId: 'org_123' }
      );

      // Should show confirmation prompt
      expect(confirmInputMock).toHaveBeenCalledWith(
        'Are you sure you want to remove Test Store (store_1234567890123456)? This action cannot be undone.',
        false
      );

      // Should remove connections first, then delete store
      expect(client.fetch).toHaveBeenNthCalledWith(
        3,
        `/v1/storage/stores/${storeId}/connections`,
        { method: 'DELETE', accountId: 'org_123' }
      );
      expect(client.fetch).toHaveBeenNthCalledWith(
        4,
        `/v1/storage/stores/blob/${storeId}`,
        { method: 'DELETE', accountId: 'org_123' }
      );

      expect(mockedOutput.debug).toHaveBeenCalledWith('Deleting blob store');
      expect(mockedOutput.spinner).toHaveBeenCalledWith('Deleting blob store');
      expect(mockedOutput.stopSpinner).toHaveBeenCalled();
      expect(mockedOutput.success).toHaveBeenCalledWith('Blob store deleted');

      // No pull: the linked project was not connected to the store
      expect(mockedEnvPullCommandLogic).not.toHaveBeenCalled();
    });

    it('should refresh the environment when the linked project used the store', async () => {
      client.fetch = mockFetchForRemove(
        { id: 'store_1234567890123456', name: 'Test Store' },
        [{ project: { name: 'my-project' } }]
      );

      const storeId = 'store_abcd1234567890efgh';
      const exitCode = await removeStore(client, [storeId], noToken);

      expect(exitCode).toBe(0);
      expect(mockedEnvPullCommandLogic).toHaveBeenCalledWith(
        client,
        '.env.local',
        true,
        'development',
        expect.objectContaining({ status: 'linked' }),
        undefined,
        client.cwd,
        'vercel-cli:blob:store-remove'
      );
    });

    it('should not refresh the environment when only another project used the store', async () => {
      client.fetch = mockFetchForRemove(
        { id: 'store_1234567890123456', name: 'Test Store' },
        [{ project: { id: 'proj_other', name: 'other-project' } }]
      );

      const storeId = 'store_abcd1234567890efgh';
      const exitCode = await removeStore(client, [storeId], noToken);

      expect(exitCode).toBe(0);
      expect(mockedEnvPullCommandLogic).not.toHaveBeenCalled();
    });

    it('should warn and succeed when .env.local is a symbolic link', async () => {
      client.fetch = mockFetchForRemove(
        { id: 'store_1234567890123456', name: 'Test Store' },
        [{ project: { name: 'my-project' } }]
      );
      const envFile = resolve('project', '.env.local');
      const storeId = 'store_abcd1234567890efgh';
      client.setArgv('blob', 'store', 'remove', storeId);
      mockedEnvPullCommandLogic.mockRejectedValueOnce(
        new EnvFileSymlinkError('.env.local', envFile)
      );

      const exitCode = await removeStore(client, [storeId], noToken);

      expect(exitCode).toBe(0);
      expect(mockedOutput.success).toHaveBeenCalledWith('Blob store deleted');
      expect(mockedOutput.warning).toHaveBeenCalledTimes(1);
      expect(mockedOutput.warning).toHaveBeenCalledWith(
        `Can't write ${humanizePath(envFile)}. It's a symbolic link. Replace it with a regular file, then run \`vercel env pull\`.`
      );
      expect(mockedOutput.error).not.toHaveBeenCalled();
    });

    it('should not hide other env pull errors', async () => {
      client.fetch = mockFetchForRemove(
        { id: 'store_1234567890123456', name: 'Test Store' },
        [{ project: { name: 'my-project' } }]
      );
      const storeId = 'store_abcd1234567890efgh';
      client.setArgv('blob', 'store', 'remove', storeId);
      mockedEnvPullCommandLogic.mockRejectedValueOnce(new Error('pull failed'));

      await expect(removeStore(client, [storeId], noToken)).rejects.toThrow(
        'pull failed'
      );
      expect(mockedOutput.warning).not.toHaveBeenCalled();
    });

    it('should show connected projects in confirmation message', async () => {
      client.fetch = mockFetchForRemove(
        { id: 'store_1234567890123456', name: 'Test Store' },
        [{ project: { name: 'my-app' } }, { project: { name: 'my-site' } }]
      );

      const storeId = 'store_abcd1234567890efgh';
      const exitCode = await removeStore(client, [storeId], noToken);

      expect(exitCode).toBe(0);
      expect(confirmInputMock).toHaveBeenCalledWith(
        'Are you sure you want to remove Test Store (store_1234567890123456)? This store is connected to my-app, my-site. This action cannot be undone.',
        false
      );
    });

    it('should show remaining project count when more than 2 connections', async () => {
      client.fetch = mockFetchForRemove(
        { id: 'store_1234567890123456', name: 'Test Store' },
        [
          { project: { name: 'app1' } },
          { project: { name: 'app2' } },
          { project: { name: 'app3' } },
          { project: { name: 'app4' } },
        ]
      );

      const storeId = 'store_abcd1234567890efgh';
      const exitCode = await removeStore(client, [storeId], noToken);

      expect(exitCode).toBe(0);
      expect(confirmInputMock).toHaveBeenCalledWith(
        'Are you sure you want to remove Test Store (store_1234567890123456)? This store is connected to app1, app2 and 2 other projects. This action cannot be undone.',
        false
      );
    });

    it('should prompt for store ID when not provided', async () => {
      client.setArgv('blob', 'store', 'remove');

      const exitCode = await removeStore(client, [], noToken);

      expect(exitCode).toBe(0);
      expect(textInputMock).toHaveBeenCalledWith({
        message: 'Enter the ID of the blob store you want to remove',
        validate: expect.any(Function),
      });

      expect(client.fetch).toHaveBeenNthCalledWith(
        1,
        '/v1/storage/stores/store_1234567890123456',
        { method: 'GET', accountId: 'org_123' }
      );
      expect(client.fetch).toHaveBeenNthCalledWith(
        3,
        '/v1/storage/stores/store_1234567890123456/connections',
        { method: 'DELETE', accountId: 'org_123' }
      );
      expect(client.fetch).toHaveBeenNthCalledWith(
        4,
        '/v1/storage/stores/blob/store_1234567890123456',
        { method: 'DELETE', accountId: 'org_123' }
      );
    });

    it('should not include accountId when project is not linked', async () => {
      mockedGetLinkedProject.mockResolvedValue({
        org: null,
        project: null,
        status: 'not_linked',
      });

      const storeId = 'store_unlinked123456789';
      const exitCode = await removeStore(client, [storeId], noToken);

      expect(exitCode).toBe(0);

      expect(client.fetch).toHaveBeenNthCalledWith(
        1,
        `/v1/storage/stores/${storeId}`,
        { method: 'GET', accountId: undefined }
      );
      expect(client.fetch).toHaveBeenNthCalledWith(
        2,
        `/v1/storage/stores/${storeId}/connections`,
        { method: 'GET', accountId: undefined }
      );
      expect(client.fetch).toHaveBeenNthCalledWith(
        3,
        `/v1/storage/stores/${storeId}/connections`,
        { method: 'DELETE', accountId: undefined }
      );
      expect(client.fetch).toHaveBeenNthCalledWith(
        4,
        `/v1/storage/stores/blob/${storeId}`,
        { method: 'DELETE', accountId: undefined }
      );

      // Should NOT auto-pull env vars since project is not linked
      expect(mockedEnvPullCommandLogic).not.toHaveBeenCalled();
    });

    it('should not delete store when user declines confirmation', async () => {
      confirmInputMock.mockResolvedValueOnce(false);
      const storeId = 'store_declined_test_123';

      const exitCode = await removeStore(client, [storeId], noToken);

      expect(exitCode).toBe(0);

      // Should fetch store details and connections
      expect(client.fetch).toHaveBeenNthCalledWith(
        1,
        `/v1/storage/stores/${storeId}`,
        { method: 'GET', accountId: 'org_123' }
      );

      // Should show confirmation prompt
      expect(confirmInputMock).toHaveBeenCalledWith(
        'Are you sure you want to remove Test Store (store_1234567890123456)? This action cannot be undone.',
        false
      );

      // Should NOT make delete requests (only 2 GETs)
      expect(client.fetch).toHaveBeenCalledTimes(2);

      expect(mockedOutput.success).toHaveBeenCalledWith(
        'Blob store not removed'
      );
    });

    it('should derive store ID from token when no ID provided and token is available', async () => {
      client.setArgv('blob', 'store', 'remove');

      const exitCode = await removeStore(client, [], {
        success: true,
        kind: 'rw',
        token: 'blob_rw_token_xyz789_additional_data',
      });

      expect(exitCode).toBe(0);

      // Should NOT prompt for store ID since it's derived from token
      expect(textInputMock).not.toHaveBeenCalled();

      // Should use derived store ID
      expect(client.fetch).toHaveBeenNthCalledWith(
        1,
        '/v1/storage/stores/store_xyz789',
        { method: 'GET', accountId: 'org_123' }
      );
    });
  });

  describe('error cases', () => {
    it('should return 1 when argument parsing fails', async () => {
      const parseError = new Error('Invalid argument');
      vi.doMock('../../../../src/util/get-args', () => ({
        parseArguments: vi.fn().mockImplementation(() => {
          throw parseError;
        }),
      }));

      const exitCode = await removeStore(client, ['--invalid-flag'], noToken);
      expect(exitCode).toBe(2);
    });

    it('should handle API errors gracefully', async () => {
      const apiError = new Error('Network error');
      client.fetch = vi.fn().mockRejectedValue(apiError);

      const exitCode = await removeStore(
        client,
        ['store_network_error_test'],
        noToken
      );

      expect(exitCode).toBe(1);
      expect(mockedOutput.success).not.toHaveBeenCalled();
    });

    it('should return 1 when deletion fails after successful fetch', async () => {
      client.fetch = vi
        .fn()
        .mockResolvedValueOnce({
          store: { id: 'store_123', name: 'Test Store' },
        }) // GET store
        .mockResolvedValueOnce({ connections: [] }) // GET connections
        .mockResolvedValueOnce({}) // DELETE connections succeeds
        .mockRejectedValueOnce(new Error('Delete failed')); // DELETE store fails

      const exitCode = await removeStore(
        client,
        ['store_delete_fail_123'],
        noToken
      );

      expect(exitCode).toBe(1);
      expect(mockedOutput.success).not.toHaveBeenCalled();
      expect(client.fetch).toHaveBeenCalledTimes(4);
    });

    describe('when the store still has blobs', () => {
      const notEmpty = () =>
        new APIError(
          'Blob store not empty',
          new Response(null, { status: 409 }),
          {
            code: 'not_empty',
          }
        );

      it('should say how to empty the store', async () => {
        client.fetch = vi
          .fn()
          .mockResolvedValueOnce({
            store: { id: 'store_1234567890123456', name: 'Test Store' },
          }) // GET store
          .mockResolvedValueOnce({ connections: [] }) // GET connections
          .mockResolvedValueOnce({}) // DELETE connections succeeds
          .mockRejectedValueOnce(notEmpty()); // DELETE store is refused
        client.setArgv(
          'blob',
          'delete-store',
          'store_1234567890123456',
          '--scope',
          'acme'
        );

        const exitCode = await removeStore(
          client,
          ['store_1234567890123456'],
          noToken
        );

        expect(exitCode).toBe(1);
        expect(mockedOutput.fatal).toHaveBeenCalledWith(
          "Can't delete Blob store store_1234567890123456. It still has blobs."
        );
        expect(mockedOutput.print).toHaveBeenCalledWith(
          "\n  Delete its blobs with the store's read-write token, then delete the store again:\n    vercel blob empty-store --rw-token BLOB_READ_WRITE_TOKEN --scope acme\n"
        );
        // The API's own message and status stay out of the output.
        expect(mockedOutput.error).not.toHaveBeenCalled();
        expect(mockedOutput.prettyError).not.toHaveBeenCalled();
        expect(mockedOutput.success).not.toHaveBeenCalled();
        expect(mockedEnvPullCommandLogic).not.toHaveBeenCalled();
      });

      it('should say that the store was already disconnected from its projects', async () => {
        client.fetch = vi
          .fn()
          .mockResolvedValueOnce({
            store: { id: 'store_1234567890123456', name: 'Test Store' },
          }) // GET store
          .mockResolvedValueOnce({
            connections: [
              { project: { name: 'web' } },
              { project: { name: 'api' } },
            ],
          }) // GET connections
          .mockResolvedValueOnce({}) // DELETE connections succeeds
          .mockRejectedValueOnce(notEmpty()); // DELETE store is refused

        const exitCode = await removeStore(
          client,
          ['store_1234567890123456'],
          noToken
        );

        expect(exitCode).toBe(1);
        expect(mockedOutput.fatal).toHaveBeenCalledWith(
          "Can't delete Blob store store_1234567890123456. It still has blobs.\nIt was disconnected from 2 projects."
        );
      });

      it('should keep the generic error for other conflicts', async () => {
        client.fetch = vi
          .fn()
          .mockResolvedValueOnce({
            store: { id: 'store_1234567890123456', name: 'Test Store' },
          }) // GET store
          .mockResolvedValueOnce({ connections: [] }) // GET connections
          .mockResolvedValueOnce({}) // DELETE connections succeeds
          .mockRejectedValueOnce(
            new APIError('Conflict', new Response(null, { status: 409 }), {
              code: 'conflict',
            })
          );

        const exitCode = await removeStore(
          client,
          ['store_1234567890123456'],
          noToken
        );

        expect(exitCode).toBe(1);
        expect(mockedOutput.fatal).not.toHaveBeenCalled();
      });
    });
  });

  describe('API call behavior', () => {
    it('should handle different organization IDs', async () => {
      mockedGetLinkedProject.mockResolvedValue({
        status: 'linked',
        project: {
          id: 'proj_456',
          name: 'different-project',
          accountId: 'org_different_456',
          updatedAt: Date.now(),
          createdAt: Date.now(),
        },
        org: { id: 'org_different_456', slug: 'different-org', type: 'team' },
      });

      const storeId = 'store_different_org_test';
      const exitCode = await removeStore(client, [storeId], noToken);

      expect(exitCode).toBe(0);

      expect(client.fetch).toHaveBeenNthCalledWith(
        1,
        `/v1/storage/stores/${storeId}`,
        { method: 'GET', accountId: 'org_different_456' }
      );
      expect(client.fetch).toHaveBeenNthCalledWith(
        2,
        `/v1/storage/stores/${storeId}/connections`,
        { method: 'GET', accountId: 'org_different_456' }
      );
      expect(client.fetch).toHaveBeenNthCalledWith(
        3,
        `/v1/storage/stores/${storeId}/connections`,
        { method: 'DELETE', accountId: 'org_different_456' }
      );
      expect(client.fetch).toHaveBeenNthCalledWith(
        4,
        `/v1/storage/stores/blob/${storeId}`,
        { method: 'DELETE', accountId: 'org_different_456' }
      );
    });

    it('should handle various store ID formats', async () => {
      const storeIdFormats = [
        'store_1234567890123456', // standard format
        'blob_abcdefghijklmnop', // different prefix
        '1234567890123456789012', // no prefix
        'STORE_UPPERCASE_TEST12', // uppercase
        'mixed_Case_StOrE_Id123', // mixed case
      ];

      for (const storeId of storeIdFormats) {
        client.fetch = mockFetchForRemove({
          id: storeId,
          name: 'Test Store',
        });

        const exitCode = await removeStore(client, [storeId], noToken);
        expect(exitCode).toBe(0);

        expect(client.fetch).toHaveBeenNthCalledWith(
          1,
          `/v1/storage/stores/${storeId}`,
          { method: 'GET', accountId: 'org_123' }
        );
        expect(client.fetch).toHaveBeenNthCalledWith(
          3,
          `/v1/storage/stores/${storeId}/connections`,
          { method: 'DELETE', accountId: 'org_123' }
        );
        expect(client.fetch).toHaveBeenNthCalledWith(
          4,
          `/v1/storage/stores/blob/${storeId}`,
          { method: 'DELETE', accountId: 'org_123' }
        );
      }
    });
  });

  describe('confirmation is always required', () => {
    it('should reject --yes as an unknown option', async () => {
      const exitCode = await removeStore(
        client,
        ['store_1234567890123456', '--yes'],
        noToken
      );

      expect(exitCode).toBe(2);
      expect(confirmInputMock).not.toHaveBeenCalled();
      expect(client.fetch).not.toHaveBeenCalled();
      expect(mockedOutput.success).not.toHaveBeenCalled();
    });

    it('should always prompt for confirmation', async () => {
      const exitCode = await removeStore(
        client,
        ['store_1234567890123456'],
        noToken
      );

      expect(exitCode).toBe(0);
      expect(confirmInputMock).toHaveBeenCalled();
    });

    it('should error in non-TTY environments', async () => {
      (client.stdin as any).isTTY = false;

      const exitCode = await removeStore(
        client,
        ['store_1234567890123456'],
        noToken
      );

      expect(exitCode).toBe(1);
      expect(mockedOutput.error).toHaveBeenCalledWith(
        'Deleting a blob store requires interactive confirmation. Run this command in an interactive terminal.'
      );
      expect(confirmInputMock).not.toHaveBeenCalled();
      expect(client.fetch).not.toHaveBeenCalled();
    });
  });

  describe('interactive prompt behavior', () => {
    it('should use prompted store ID in API call', async () => {
      const promptedStoreId = 'store_prompted_test_123';
      textInputMock.mockResolvedValueOnce(promptedStoreId);

      const exitCode = await removeStore(client, [], noToken);

      expect(exitCode).toBe(0);

      expect(client.fetch).toHaveBeenNthCalledWith(
        1,
        `/v1/storage/stores/${promptedStoreId}`,
        { method: 'GET', accountId: 'org_123' }
      );
      expect(client.fetch).toHaveBeenNthCalledWith(
        3,
        `/v1/storage/stores/${promptedStoreId}/connections`,
        { method: 'DELETE', accountId: 'org_123' }
      );
      expect(client.fetch).toHaveBeenNthCalledWith(
        4,
        `/v1/storage/stores/blob/${promptedStoreId}`,
        { method: 'DELETE', accountId: 'org_123' }
      );
    });
  });

  describe('project linking scenarios', () => {
    it('should work with team organizations', async () => {
      mockedGetLinkedProject.mockResolvedValue({
        status: 'linked',
        project: {
          id: 'proj_team',
          name: 'team-project',
          accountId: 'team_123',
          updatedAt: Date.now(),
          createdAt: Date.now(),
        },
        org: { id: 'team_123', slug: 'my-team', type: 'team' },
      });

      const exitCode = await removeStore(
        client,
        ['store_team_test_123456'],
        noToken
      );

      expect(exitCode).toBe(0);

      expect(client.fetch).toHaveBeenNthCalledWith(
        1,
        '/v1/storage/stores/store_team_test_123456',
        { method: 'GET', accountId: 'team_123' }
      );
      expect(client.fetch).toHaveBeenNthCalledWith(
        2,
        '/v1/storage/stores/store_team_test_123456/connections',
        { method: 'GET', accountId: 'team_123' }
      );
      expect(client.fetch).toHaveBeenNthCalledWith(
        3,
        '/v1/storage/stores/store_team_test_123456/connections',
        { method: 'DELETE', accountId: 'team_123' }
      );
      expect(client.fetch).toHaveBeenNthCalledWith(
        4,
        '/v1/storage/stores/blob/store_team_test_123456',
        { method: 'DELETE', accountId: 'team_123' }
      );
    });

    it('should work with personal accounts', async () => {
      mockedGetLinkedProject.mockResolvedValue({
        status: 'linked',
        project: {
          id: 'proj_personal',
          name: 'personal-project',
          accountId: 'user_123',
          updatedAt: Date.now(),
          createdAt: Date.now(),
        },
        org: { id: 'user_123', slug: 'my-user', type: 'user' },
      });

      const exitCode = await removeStore(
        client,
        ['store_personal_test123'],
        noToken
      );

      expect(exitCode).toBe(0);

      expect(client.fetch).toHaveBeenNthCalledWith(
        1,
        '/v1/storage/stores/store_personal_test123',
        { method: 'GET', accountId: 'user_123' }
      );
      expect(client.fetch).toHaveBeenNthCalledWith(
        2,
        '/v1/storage/stores/store_personal_test123/connections',
        { method: 'GET', accountId: 'user_123' }
      );
      expect(client.fetch).toHaveBeenNthCalledWith(
        3,
        '/v1/storage/stores/store_personal_test123/connections',
        { method: 'DELETE', accountId: 'user_123' }
      );
      expect(client.fetch).toHaveBeenNthCalledWith(
        4,
        '/v1/storage/stores/blob/store_personal_test123',
        { method: 'DELETE', accountId: 'user_123' }
      );
    });
  });

  describe('non-interactive mode (agents)', () => {
    beforeEach(() => {
      client.nonInteractive = true;
      // The mock throws to simulate process.exit terminating; the command's
      // try/catch may swallow it, so we assert on the spy, not a rejection.
      vi.spyOn(process, 'exit').mockImplementation(((_code?: number) => {
        throw new Error('exit');
      }) as () => never);
    });

    it('emits dangerous_operation_requires_user instead of prompting', async () => {
      await removeStore(client, ['store_1234567890123456'], noToken).catch(
        () => {}
      );

      expect(vi.mocked(process.exit)).toHaveBeenCalledWith(1);
      expect(confirmInputMock).not.toHaveBeenCalled();
      expect(client.fetch).not.toHaveBeenCalled();
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'dangerous_operation_requires_user',
        message: expect.stringContaining('interactively'),
        next: expect.arrayContaining([
          expect.objectContaining({
            when: 'user runs this command interactively',
          }),
        ]),
      });
      expect(client.stdout.getFullOutput()).not.toContain('--yes');
    });

    it('emits dangerous_operation_requires_user even when no store id is given', async () => {
      await removeStore(client, [], noToken).catch(() => {});

      expect(vi.mocked(process.exit)).toHaveBeenCalledWith(1);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'dangerous_operation_requires_user',
      });
    });

    it('does not delete when --yes is passed', async () => {
      const exitCode = await removeStore(
        client,
        ['store_1234567890123456', '--yes'],
        noToken
      ).catch(() => 1);

      expect(exitCode).toBe(2);
      expect(confirmInputMock).not.toHaveBeenCalled();
      expect(mockedOutput.success).not.toHaveBeenCalled();
      expect(client.fetch).not.toHaveBeenCalled();
    });
  });
});
