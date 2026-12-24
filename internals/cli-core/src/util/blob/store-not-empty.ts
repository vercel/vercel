import type Client from '../client';
import { withGlobalFlags } from '../agent-output';
import { isAPIError } from '../errors-ts';

/** The API refuses to delete a Blob store that still has blobs. */
export function isBlobStoreNotEmptyError(error: unknown): boolean {
  return (
    isAPIError(error) && error.status === 409 && error.code === 'not_empty'
  );
}

export function blobStoreNotEmptyMessage(storeId: string): string {
  return `Can't delete Blob store ${storeId}. It still has blobs.`;
}

export const EMPTY_BLOB_STORE_INSTRUCTION =
  "Delete its blobs with the store's read-write token, then delete the store again";

/**
 * The command that deletes the store's blobs. `empty-store` acts on the store
 * its credentials belong to, so the suggestion names the read-write token
 * instead of running with whatever credentials are in the environment.
 */
export function emptyBlobStoreCommand(client: Client): string {
  return withGlobalFlags(
    client,
    'blob empty-store --rw-token BLOB_READ_WRITE_TOKEN'
  );
}
