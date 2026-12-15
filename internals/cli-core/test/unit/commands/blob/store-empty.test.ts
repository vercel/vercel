import { describe, beforeEach, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import emptyStore from '../../../../src/commands/blob/store-empty';
import * as blobModule from '@vercel/blob';
import * as linkModule from '../../../../src/util/projects/link';
import output from '../../../../src/output-manager';
import type { BlobRWToken } from '../../../../src/util/blob/token';

vi.mock('@vercel/blob');
vi.mock('../../../../src/util/projects/link');
vi.mock('../../../../src/output-manager');

const mockedBlob = vi.mocked(blobModule);
const mockedGetLinkedProject = vi.mocked(linkModule.getLinkedProject);
const mockedOutput = vi.mocked(output);

describe('blob empty-store', () => {
  const testToken = 'vercel_blob_rw_abc123_additional_data';
  const fullToken: BlobRWToken = {
    success: true,
    kind: 'rw',
    token: testToken,
  };
  const storeId = 'store_abc123';

  const confirmInputMock = vi.fn().mockResolvedValue(true);

  /** Everything the preview printed, as one string. */
  const printed = () =>
    mockedOutput.print.mock.calls.map(([text]) => text).join('');

  beforeEach(() => {
    vi.clearAllMocks();
    client.reset();

    client.input.confirm = confirmInputMock;
    (client.stdin as any).isTTY = true;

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

    // Default: store info, no connections
    client.fetch = vi
      .fn()
      .mockResolvedValueOnce({
        store: { name: 'my-store' },
      })
      .mockResolvedValueOnce({
        connections: [],
      });

    // Default: initial list check returns blobs (not empty),
    // then deletion loop: one page of blobs, then empty
    mockedBlob.list
      .mockResolvedValueOnce({
        blobs: [{ url: 'https://example.com/a.txt' }],
        cursor: '',
        hasMore: false,
      } as any)
      .mockResolvedValueOnce({
        blobs: [
          { url: 'https://example.com/a.txt' },
          { url: 'https://example.com/b.txt' },
        ],
        cursor: '',
        hasMore: false,
      } as any)
      .mockResolvedValueOnce({
        blobs: [],
        cursor: '',
        hasMore: false,
      } as any);

    mockedBlob.del.mockResolvedValue(undefined as any);
  });

  describe('successful empty', () => {
    it('should confirm and empty store (single page)', async () => {
      const exitCode = await emptyStore(client, [], fullToken);

      expect(exitCode).toBe(0);

      // Should fetch store info and connections with accountId
      expect(client.fetch).toHaveBeenCalledWith(
        `/v1/storage/stores/${storeId}`,
        { method: 'GET', accountId: 'org_123' }
      );
      expect(client.fetch).toHaveBeenCalledWith(
        `/v1/storage/stores/${storeId}/connections`,
        { method: 'GET', accountId: 'org_123' }
      );

      // Initial emptiness check via blob.list with limit 1
      expect(mockedBlob.list).toHaveBeenNthCalledWith(1, {
        token: testToken,
        limit: 1,
      });

      // Should show what it deletes, then ask
      expect(printed()).toContain(
        `  Deletes every blob in my-store (${storeId}). The store itself stays.\n  This cannot be undone.\n`
      );
      expect(confirmInputMock).toHaveBeenCalledWith(
        `Empty Blob store ${storeId}?`,
        false
      );

      // Deletion loop lists with limit 1000
      expect(mockedBlob.list).toHaveBeenNthCalledWith(2, {
        token: testToken,
        limit: 1000,
      });
      expect(mockedBlob.del).toHaveBeenCalledWith(
        ['https://example.com/a.txt', 'https://example.com/b.txt'],
        { token: testToken }
      );

      expect(mockedOutput.stopSpinner).toHaveBeenCalled();
      expect(mockedOutput.success).toHaveBeenCalledWith(
        'All blobs deleted (2 total)'
      );
    });

    it('should confirm and empty store (multiple pages with pagination)', async () => {
      mockedBlob.list.mockReset();
      mockedBlob.list
        // Initial emptiness check
        .mockResolvedValueOnce({
          blobs: [{ url: 'https://example.com/1.txt' }],
          cursor: '',
          hasMore: false,
        } as any)
        // Deletion loop page 1
        .mockResolvedValueOnce({
          blobs: [
            { url: 'https://example.com/1.txt' },
            { url: 'https://example.com/2.txt' },
          ],
          cursor: 'cursor1',
          hasMore: true,
        } as any)
        // Deletion loop page 2
        .mockResolvedValueOnce({
          blobs: [{ url: 'https://example.com/3.txt' }],
          cursor: '',
          hasMore: false,
        } as any)
        // Deletion loop: no more blobs
        .mockResolvedValueOnce({
          blobs: [],
          cursor: '',
          hasMore: false,
        } as any);

      const exitCode = await emptyStore(client, [], fullToken);

      expect(exitCode).toBe(0);
      // 1 initial check + 3 deletion loop calls
      expect(mockedBlob.list).toHaveBeenCalledTimes(4);
      expect(mockedBlob.del).toHaveBeenCalledTimes(2);
      expect(mockedOutput.success).toHaveBeenCalledWith(
        'All blobs deleted (3 total)'
      );
    });

    it('should skip confirmation with --yes', async () => {
      const exitCode = await emptyStore(client, ['--yes'], fullToken);

      expect(exitCode).toBe(0);
      expect(confirmInputMock).not.toHaveBeenCalled();
      expect(mockedBlob.del).toHaveBeenCalled();
    });

    it('should show connected projects in confirmation message', async () => {
      client.fetch = vi
        .fn()
        .mockResolvedValueOnce({
          store: { name: 'my-store' },
        })
        .mockResolvedValueOnce({
          connections: [
            { project: { name: 'project1' } },
            { project: { name: 'project2' } },
          ],
        });

      await emptyStore(client, [], fullToken);

      expect(printed()).toContain(
        '  This store is connected to project1, project2.\n  This cannot be undone.\n'
      );
    });

    it('should show remaining project count when more than 2 connections', async () => {
      client.fetch = vi
        .fn()
        .mockResolvedValueOnce({
          store: { name: 'my-store' },
        })
        .mockResolvedValueOnce({
          connections: [
            { project: { name: 'project1' } },
            { project: { name: 'project2' } },
            { project: { name: 'project3' } },
            { project: { name: 'project4' } },
            { project: { name: 'project5' } },
          ],
        });

      await emptyStore(client, [], fullToken);

      expect(printed()).toContain(
        '  This store is connected to project1, project2 and 3 other projects.\n'
      );
    });

    it('should work without accountId when project is not linked', async () => {
      mockedGetLinkedProject.mockResolvedValue({
        org: null,
        project: null,
        status: 'not_linked',
      });

      const exitCode = await emptyStore(client, [], fullToken);

      expect(exitCode).toBe(0);
      expect(client.fetch).toHaveBeenCalledWith(
        `/v1/storage/stores/${storeId}`,
        { method: 'GET', accountId: undefined }
      );
    });
  });

  describe('empty store handling', () => {
    it('should handle empty store gracefully', async () => {
      mockedBlob.list.mockReset();
      // Initial emptiness check returns no blobs
      mockedBlob.list.mockResolvedValueOnce({
        blobs: [],
        cursor: '',
        hasMore: false,
      } as any);

      const exitCode = await emptyStore(client, [], fullToken);

      expect(exitCode).toBe(0);
      expect(confirmInputMock).not.toHaveBeenCalled();
      // Only the initial check, no deletion loop
      expect(mockedBlob.list).toHaveBeenCalledTimes(1);
      expect(mockedBlob.list).toHaveBeenCalledWith({
        token: testToken,
        limit: 1,
      });
      expect(mockedBlob.del).not.toHaveBeenCalled();
      expect(mockedOutput.log).toHaveBeenCalledWith('Store is already empty');
    });
  });

  describe('cancellation', () => {
    it('should cancel when user declines', async () => {
      confirmInputMock.mockResolvedValueOnce(false);

      const exitCode = await emptyStore(client, [], fullToken);

      expect(exitCode).toBe(0);
      // Initial check happened but no deletion
      expect(mockedBlob.list).toHaveBeenCalledTimes(1);
      expect(mockedBlob.del).not.toHaveBeenCalled();
      expect(mockedOutput.log).toHaveBeenCalledWith(
        'Canceled. Nothing was changed.'
      );
    });
  });

  describe('non-TTY behavior', () => {
    it('should error in non-TTY without approval', async () => {
      (client.stdin as any).isTTY = false;

      const exitCode = await emptyStore(client, [], fullToken);

      // Exit 1, as before. The error now names the store and the approval.
      expect(exitCode).toBe(1);
      expect(mockedOutput.error).toHaveBeenCalledWith(
        `Can't empty Blob store ${storeId} without approval.`
      );
      expect(printed()).toContain(`--confirm-name ${storeId}`);
      // Initial check happened but no deletion
      expect(mockedBlob.list).toHaveBeenCalledTimes(1);
      expect(mockedBlob.del).not.toHaveBeenCalled();
    });

    it('should work in non-TTY with --yes', async () => {
      (client.stdin as any).isTTY = false;

      // Reset blob mocks for this test since beforeEach mocks may be consumed
      mockedBlob.list.mockReset();
      mockedBlob.list
        .mockResolvedValueOnce({
          blobs: [{ url: 'https://example.com/a.txt' }],
          cursor: '',
          hasMore: false,
        } as any)
        .mockResolvedValueOnce({
          blobs: [{ url: 'https://example.com/a.txt' }],
          cursor: '',
          hasMore: false,
        } as any)
        .mockResolvedValueOnce({
          blobs: [],
          cursor: '',
          hasMore: false,
        } as any);

      // Also reset fetch mocks
      client.fetch = vi
        .fn()
        .mockResolvedValueOnce({ store: { name: 'my-store' } })
        .mockResolvedValueOnce({ connections: [] });

      const exitCode = await emptyStore(client, ['--yes'], fullToken);

      expect(exitCode).toBe(0);
      expect(mockedBlob.del).toHaveBeenCalled();
    });
  });

  describe('error cases', () => {
    it('should return 1 when argument parsing fails', async () => {
      const exitCode = await emptyStore(client, ['--invalid-flag'], fullToken);

      expect(exitCode).toBe(2);
    });

    it('should return 1 when token is not available', async () => {
      const failedToken: BlobRWToken = {
        success: false,
        error: 'No token',
      };

      const exitCode = await emptyStore(client, [], failedToken);

      expect(exitCode).toBe(1);
    });

    it('should handle API errors during store fetch', async () => {
      client.fetch = vi.fn().mockRejectedValue(new Error('Network error'));

      const exitCode = await emptyStore(client, [], fullToken);

      expect(exitCode).toBe(1);
    });

    it('should handle API errors during blob list', async () => {
      mockedBlob.list.mockReset();
      mockedBlob.list.mockRejectedValue(new Error('List failed'));

      const exitCode = await emptyStore(client, ['--yes'], fullToken);

      expect(exitCode).toBe(1);
    });

    it('should handle API errors during blob delete', async () => {
      mockedBlob.list.mockReset();
      // Initial check returns blobs
      mockedBlob.list.mockResolvedValueOnce({
        blobs: [{ url: 'https://example.com/a.txt' }],
        cursor: '',
        hasMore: false,
      } as any);
      // Deletion loop returns blobs
      mockedBlob.list.mockResolvedValueOnce({
        blobs: [{ url: 'https://example.com/a.txt' }],
        cursor: '',
        hasMore: false,
      } as any);
      mockedBlob.del.mockRejectedValue(new Error('Delete failed'));

      const exitCode = await emptyStore(client, ['--yes'], fullToken);

      expect(exitCode).toBe(1);
    });
  });

  describe('telemetry', () => {
    it('should track --yes flag', async () => {
      await emptyStore(client, ['--yes'], fullToken);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:yes',
          value: 'TRUE',
        },
        { key: 'approval', value: 'destructive:yes' },
      ]);
    });
  });

  describe('approval', () => {
    /** The JSON a non-interactive run gets on stdout when it's stopped. */
    const stopped = () => JSON.parse(client.stdout.getFullOutput());

    beforeEach(() => {
      // Pages left queued by an earlier test would answer this one's calls.
      mockedBlob.list.mockReset();
      mockedBlob.list
        .mockResolvedValueOnce({
          blobs: [{ url: 'https://example.com/a.txt' }],
          cursor: '',
          hasMore: false,
        } as any)
        .mockResolvedValueOnce({
          blobs: [
            { url: 'https://example.com/a.txt' },
            { url: 'https://example.com/b.txt' },
          ],
          cursor: '',
          hasMore: false,
        } as any)
        .mockResolvedValueOnce({
          blobs: [],
          cursor: '',
          hasMore: false,
        } as any);
    });

    describe('scripts', () => {
      beforeEach(() => {
        (client.stdin as any).isTTY = false;
      });

      it('keeps --yes working, with a deprecation warning', async () => {
        expect(await emptyStore(client, ['--yes'], fullToken)).toBe(0);
        expect(mockedBlob.del).toHaveBeenCalled();
        expect(mockedOutput.warning).toHaveBeenCalledWith(
          `--yes is deprecated for this command. Use --confirm-name ${storeId}.`
        );
      });

      it('empties with --confirm-name, without a warning', async () => {
        expect(
          await emptyStore(client, ['--confirm-name', storeId], fullToken)
        ).toBe(0);
        expect(mockedBlob.del).toHaveBeenCalled();
        expect(mockedOutput.warning).not.toHaveBeenCalled();
      });

      it('keeps the `error` document and exit 1 in non-interactive mode', async () => {
        client.nonInteractive = true;
        client.setArgv('blob', 'empty-store', '--non-interactive');

        expect(await emptyStore(client, [], fullToken)).toBe(1);
        expect(confirmInputMock).not.toHaveBeenCalled();
        expect(mockedBlob.del).not.toHaveBeenCalled();
        expect(stopped()).toMatchObject({
          status: 'error',
          reason: 'confirmation_required',
          next: [
            {
              command: `vercel blob empty-store --non-interactive --confirm-name ${storeId}`,
            },
          ],
        });
        expect(stopped().next[0].command).not.toContain('--yes');
      });
    });

    describe('agents', () => {
      beforeEach(() => {
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv('blob', 'empty-store');
      });

      it.each([
        [[]],
        [['--yes']],
      ])('are stopped passing %j, with the command to run', async flags => {
        client.fetch = vi
          .fn()
          .mockResolvedValueOnce({ store: { name: 'my-store' } })
          .mockResolvedValueOnce({
            connections: [{ project: { name: 'project1' } }],
          });

        expect(await emptyStore(client, flags, fullToken)).toBe(2);
        expect(confirmInputMock).not.toHaveBeenCalled();
        expect(mockedBlob.del).not.toHaveBeenCalled();
        expect(stopped()).toMatchObject({
          status: 'action_required',
          reason: 'confirmation_required',
          userActionRequired: true,
          data: {
            consequence: 'destructive',
            kind: 'empty',
            noun: 'Blob store',
            target: storeId,
            effects: [
              `Deletes every blob in my-store (${storeId}). The store itself stays.`,
              'This store is connected to project1.',
              'This cannot be undone.',
            ],
          },
          next: [
            {
              command: `vercel blob empty-store --confirm-name ${storeId}`,
            },
          ],
        });
      });

      it("are told --yes doesn't approve", async () => {
        expect(await emptyStore(client, ['--yes'], fullToken)).toBe(2);
        expect(stopped().hint).toContain("--yes doesn't approve this command.");
      });

      it('empty the store with --confirm-name', async () => {
        expect(
          await emptyStore(client, ['--confirm-name', storeId], fullToken)
        ).toBe(0);
        expect(mockedBlob.del).toHaveBeenCalledWith(
          ['https://example.com/a.txt', 'https://example.com/b.txt'],
          { token: testToken }
        );
      });

      it('delete nothing when the approval names another store', async () => {
        // The same command, run with credentials for a different store.
        expect(
          await emptyStore(
            client,
            ['--confirm-name', 'store_another'],
            fullToken
          )
        ).toBe(2);
        expect(mockedBlob.del).not.toHaveBeenCalled();
        expect(stopped()).toMatchObject({
          reason: 'invalid_arguments',
          message: `Can't empty Blob store ${storeId}. --confirm-name is "store_another", not the Blob store ID "${storeId}". Nothing was changed.`,
        });
      });

      it("don't take the store's name as the approval", async () => {
        expect(
          await emptyStore(client, ['--confirm-name', 'my-store'], fullToken)
        ).toBe(2);
        expect(mockedBlob.del).not.toHaveBeenCalled();
      });

      it('are not asked to approve an empty store', async () => {
        mockedBlob.list.mockReset();
        mockedBlob.list.mockResolvedValueOnce({
          blobs: [],
          cursor: '',
          hasMore: false,
        } as any);

        expect(await emptyStore(client, [], fullToken)).toBe(0);
        expect(mockedOutput.log).toHaveBeenCalledWith('Store is already empty');
      });
    });
  });
});
