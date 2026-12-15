import { beforeEach, describe, expect, it } from 'vitest';
import { client } from '../../../mocks/client';
import { APIError } from '../../../../src/util/errors-ts';
import {
  emptyBlobStoreCommand,
  isBlobStoreNotEmptyError,
} from '../../../../src/util/blob/store-not-empty';

function apiError(status: number, code: string) {
  return new APIError('Blob store not empty', new Response(null, { status }), {
    code,
  });
}

describe('isBlobStoreNotEmptyError', () => {
  it('matches the 409 the API returns for a store that still has blobs', () => {
    expect(isBlobStoreNotEmptyError(apiError(409, 'not_empty'))).toBe(true);
  });

  it('does not match other failures', () => {
    expect(isBlobStoreNotEmptyError(apiError(409, 'conflict'))).toBe(false);
    expect(isBlobStoreNotEmptyError(apiError(404, 'not_empty'))).toBe(false);
    expect(isBlobStoreNotEmptyError(new Error('Blob store not empty'))).toBe(
      false
    );
  });
});

describe('emptyBlobStoreCommand', () => {
  beforeEach(() => {
    client.reset();
  });

  it('names the read-write token and keeps the team', () => {
    client.setArgv('blob', 'delete-store', 'store_abc', '--scope', 'acme');

    expect(emptyBlobStoreCommand(client)).toBe(
      'vercel blob empty-store --rw-token BLOB_READ_WRITE_TOKEN --scope acme'
    );
  });

  it('never repeats a credential from the command line', () => {
    client.setArgv(
      'blob',
      'delete-store',
      'store_abc',
      '--rw-token',
      'vercel_blob_rw_abc_secret',
      '--token',
      'login-secret'
    );

    expect(emptyBlobStoreCommand(client)).toBe(
      'vercel blob empty-store --rw-token BLOB_READ_WRITE_TOKEN'
    );
  });
});
