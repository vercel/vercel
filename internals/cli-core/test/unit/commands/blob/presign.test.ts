import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as blobModule from '@vercel/blob';
import presign from '../../../../src/commands/blob/presign';
import output from '../../../../src/output-manager';
import { PRESIGN_UPLOAD_ONLY_FLAGS_ERROR } from '../../../../src/util/blob/operations';
import { client } from '../../../mocks/client';
import type { BlobRWToken } from '../../../../src/util/blob/token';

vi.mock('@vercel/blob');
vi.mock('../../../../src/output-manager');

const mockedBlob = vi.mocked(blobModule);
const mockedOutput = vi.mocked(output);

describe('blob presign', () => {
  const testAuth: BlobRWToken = {
    success: true,
    kind: 'rw',
    token: 'vercel_blob_rw_test_token_123',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    client.reset();

    mockedBlob.issueSignedToken.mockResolvedValue({
      delegationToken: 'delegation-token',
      clientSigningToken: 'client-signing-token',
      validUntil: 1761938400000,
    });
    mockedBlob.presignUrl.mockResolvedValue({
      presignedUrl: 'https://blob.vercel-storage.com/presigned-url',
    });
  });

  it('should generate a presigned get URL by default', async () => {
    const exitCode = await presign(
      client,
      ['my-file.txt', '--access', 'public'],
      testAuth
    );

    expect(exitCode).toBe(0);
    expect(mockedBlob.issueSignedToken).toHaveBeenCalledWith({
      token: 'vercel_blob_rw_test_token_123',
      pathname: 'my-file.txt',
      operations: ['get'],
      validUntil: undefined,
    });
    expect(mockedBlob.presignUrl).toHaveBeenCalledWith(
      {
        delegationToken: 'delegation-token',
        clientSigningToken: 'client-signing-token',
      },
      {
        operation: 'get',
        pathname: 'my-file.txt',
        access: 'public',
        validUntil: undefined,
      }
    );
    expect(client.stdout.getFullOutput()).toBe(
      'https://blob.vercel-storage.com/presigned-url\n'
    );
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'argument:pathname', value: '[REDACTED]' },
      { key: 'option:access', value: 'public' },
    ]);
  });

  it('should generate a presigned put URL with constraints', async () => {
    const exitCode = await presign(
      client,
      [
        'uploads/image.jpg',
        '--access',
        'private',
        '--operation',
        'put',
        '--valid-until',
        '1761938300000',
        '--allowed-content-type',
        'image/*',
        '--maximum-size-in-bytes',
        '1048576',
        '--allow-overwrite',
        '--add-random-suffix',
        '--cache-control-max-age',
        '3600',
        '--if-match',
        '"etag"',
        '--json',
      ],
      testAuth
    );

    expect(exitCode).toBe(0);
    expect(mockedBlob.issueSignedToken).toHaveBeenCalledWith({
      token: 'vercel_blob_rw_test_token_123',
      pathname: 'uploads/image.jpg',
      operations: ['put'],
      validUntil: 1761938300000,
      allowedContentTypes: ['image/*'],
      maximumSizeInBytes: 1048576,
    });
    expect(mockedBlob.presignUrl).toHaveBeenCalledWith(
      {
        delegationToken: 'delegation-token',
        clientSigningToken: 'client-signing-token',
      },
      {
        operation: 'put',
        pathname: 'uploads/image.jpg',
        access: 'private',
        validUntil: 1761938300000,
        allowedContentTypes: ['image/*'],
        maximumSizeInBytes: 1048576,
        allowOverwrite: true,
        addRandomSuffix: true,
        cacheControlMaxAge: 3600,
        ttlDays: undefined,
        ifMatch: '"etag"',
      }
    );
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      operation: 'put',
      presignedUrl: 'https://blob.vercel-storage.com/presigned-url',
      validUntil: 1761938400000,
    });
  });

  it('should convert --valid-for to validUntil', async () => {
    const now = 1761930000000;
    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(now);

    const exitCode = await presign(
      client,
      [
        'my-file.txt',
        '--access',
        'public',
        '--operation',
        'get',
        '--valid-for',
        '30m',
      ],
      testAuth
    );

    dateNowSpy.mockRestore();

    expect(exitCode).toBe(0);
    expect(mockedBlob.issueSignedToken).toHaveBeenCalledWith({
      token: 'vercel_blob_rw_test_token_123',
      pathname: 'my-file.txt',
      operations: ['get'],
      validUntil: now + 30 * 60 * 1000,
    });
    expect(mockedBlob.presignUrl).toHaveBeenCalledWith(
      {
        delegationToken: 'delegation-token',
        clientSigningToken: 'client-signing-token',
      },
      {
        operation: 'get',
        pathname: 'my-file.txt',
        access: 'public',
        validUntil: now + 30 * 60 * 1000,
      }
    );
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'argument:pathname', value: '[REDACTED]' },
      { key: 'option:access', value: 'public' },
      { key: 'option:operation', value: 'get' },
      { key: 'option:valid-for', value: '30m' },
    ]);
  });

  it('should use provided signed-token values when both are passed', async () => {
    const exitCode = await presign(
      client,
      [
        'uploads/image.jpg',
        '--access',
        'private',
        '--operation',
        'put',
        '--delegation-token',
        'provided-delegation-token',
        '--client-signing-token',
        'provided-client-signing-token',
        '--json',
      ],
      testAuth
    );

    expect(exitCode).toBe(0);
    expect(mockedBlob.issueSignedToken).not.toHaveBeenCalled();
    expect(mockedBlob.presignUrl).toHaveBeenCalledWith(
      {
        delegationToken: 'provided-delegation-token',
        clientSigningToken: 'provided-client-signing-token',
      },
      {
        operation: 'put',
        pathname: 'uploads/image.jpg',
        access: 'private',
        validUntil: undefined,
        allowedContentTypes: undefined,
        maximumSizeInBytes: undefined,
        allowOverwrite: undefined,
        addRandomSuffix: undefined,
        cacheControlMaxAge: undefined,
        ifMatch: undefined,
      }
    );
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      operation: 'put',
      presignedUrl: 'https://blob.vercel-storage.com/presigned-url',
    });
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'argument:pathname', value: '[REDACTED]' },
      { key: 'option:access', value: 'private' },
      { key: 'option:operation', value: 'put' },
      { key: 'option:delegation-token', value: '[REDACTED]' },
      { key: 'option:client-signing-token', value: '[REDACTED]' },
      { key: 'flag:json', value: 'TRUE' },
    ]);
  });

  it('should include validUntil in JSON output when provided tokens and --valid-until are passed', async () => {
    const exitCode = await presign(
      client,
      [
        'uploads/image.jpg',
        '--access',
        'private',
        '--operation',
        'put',
        '--delegation-token',
        'provided-delegation-token',
        '--client-signing-token',
        'provided-client-signing-token',
        '--valid-until',
        '1761938300000',
        '--json',
      ],
      testAuth
    );

    expect(exitCode).toBe(0);
    expect(mockedBlob.issueSignedToken).not.toHaveBeenCalled();
    expect(mockedBlob.presignUrl).toHaveBeenCalledWith(
      {
        delegationToken: 'provided-delegation-token',
        clientSigningToken: 'provided-client-signing-token',
      },
      expect.objectContaining({
        validUntil: 1761938300000,
      })
    );
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      operation: 'put',
      presignedUrl: 'https://blob.vercel-storage.com/presigned-url',
      validUntil: 1761938300000,
    });
  });

  it('should include validUntil in JSON output when provided tokens and --valid-for are passed', async () => {
    const now = 1761930000000;
    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(now);

    const exitCode = await presign(
      client,
      [
        'uploads/image.jpg',
        '--access',
        'private',
        '--operation',
        'put',
        '--delegation-token',
        'provided-delegation-token',
        '--client-signing-token',
        'provided-client-signing-token',
        '--valid-for',
        '30m',
        '--json',
      ],
      testAuth
    );

    dateNowSpy.mockRestore();

    expect(exitCode).toBe(0);
    expect(mockedBlob.issueSignedToken).not.toHaveBeenCalled();
    expect(mockedBlob.presignUrl).toHaveBeenCalledWith(
      {
        delegationToken: 'provided-delegation-token',
        clientSigningToken: 'provided-client-signing-token',
      },
      expect.objectContaining({
        validUntil: now + 30 * 60 * 1000,
      })
    );
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      operation: 'put',
      presignedUrl: 'https://blob.vercel-storage.com/presigned-url',
      validUntil: now + 30 * 60 * 1000,
    });
  });

  it('should generate a presigned delete URL with if-match', async () => {
    const exitCode = await presign(
      client,
      [
        'uploads/image.jpg',
        '--access',
        'private',
        '--operation',
        'delete',
        '--if-match',
        '"etag"',
        '--json',
      ],
      testAuth
    );

    expect(exitCode).toBe(0);
    expect(mockedBlob.issueSignedToken).toHaveBeenCalledWith({
      token: 'vercel_blob_rw_test_token_123',
      pathname: 'uploads/image.jpg',
      operations: ['delete'],
      validUntil: undefined,
    });
    expect(mockedBlob.presignUrl).toHaveBeenCalledWith(
      {
        delegationToken: 'delegation-token',
        clientSigningToken: 'client-signing-token',
      },
      {
        operation: 'delete',
        pathname: 'uploads/image.jpg',
        access: 'private',
        validUntil: undefined,
        ifMatch: '"etag"',
      }
    );
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      operation: 'delete',
      presignedUrl: 'https://blob.vercel-storage.com/presigned-url',
      validUntil: 1761938400000,
    });
  });

  it('should reject upload-only flags on read operations', async () => {
    const exitCode = await presign(
      client,
      [
        'my-file.txt',
        '--access',
        'public',
        '--operation',
        'get',
        '--maximum-size-in-bytes',
        '1024',
      ],
      testAuth
    );

    expect(exitCode).toBe(1);
    expect(mockedBlob.issueSignedToken).not.toHaveBeenCalled();
    expect(mockedOutput.error).toHaveBeenCalledWith(
      PRESIGN_UPLOAD_ONLY_FLAGS_ERROR
    );
  });

  it('signs --ttl-days into a put URL', async () => {
    const exitCode = await presign(
      client,
      [
        'uploads/report.csv',
        '--access',
        'private',
        '--operation',
        'put',
        '--ttl-days',
        '7',
      ],
      testAuth
    );

    expect(exitCode).toBe(0);
    expect(mockedBlob.presignUrl).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ operation: 'put', ttlDays: 7 })
    );
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'argument:pathname', value: '[REDACTED]' },
      { key: 'option:access', value: 'private' },
      { key: 'option:operation', value: 'put' },
      { key: 'option:ttl-days', value: '7' },
    ]);
  });

  it.each([
    '0',
    '731',
    'abc',
  ])('rejects --ttl-days %s before signing', async value => {
    const exitCode = await presign(
      client,
      [
        'uploads/report.csv',
        '--access',
        'private',
        '--operation',
        'put',
        '--ttl-days',
        value,
      ],
      testAuth
    );

    expect(exitCode).toBe(2);
    expect(mockedBlob.presignUrl).not.toHaveBeenCalled();
  });

  it('rejects --ttl-days for non-put operations', async () => {
    const exitCode = await presign(
      client,
      [
        'my-file.txt',
        '--access',
        'public',
        '--operation',
        'get',
        '--ttl-days',
        '7',
      ],
      testAuth
    );

    expect(exitCode).toBe(1);
    expect(mockedBlob.issueSignedToken).not.toHaveBeenCalled();
    expect(mockedOutput.error).toHaveBeenCalledWith(
      PRESIGN_UPLOAD_ONLY_FLAGS_ERROR
    );
  });

  it('should reject invalid --valid-for values', async () => {
    const exitCode = await presign(
      client,
      ['my-file.txt', '--access', 'public', '--valid-for', 'bogus'],
      testAuth
    );

    expect(exitCode).toBe(1);
    expect(mockedBlob.issueSignedToken).not.toHaveBeenCalled();
    expect(mockedBlob.presignUrl).not.toHaveBeenCalled();
    expect(mockedOutput.error).toHaveBeenCalledWith(
      'Invalid --valid-for value "bogus". Use values like "15m", "1h", or "7d".'
    );
  });

  it('should reject if-match for get/head operations', async () => {
    const exitCode = await presign(
      client,
      [
        'my-file.txt',
        '--access',
        'public',
        '--operation',
        'head',
        '--if-match',
        '"etag"',
      ],
      testAuth
    );

    expect(exitCode).toBe(1);
    expect(mockedBlob.issueSignedToken).not.toHaveBeenCalled();
    expect(mockedOutput.error).toHaveBeenCalledWith(
      'The --if-match option can only be used with --operation put or --operation delete.'
    );
  });

  it('should require pathname argument', async () => {
    const exitCode = await presign(client, ['--access', 'public'], testAuth);

    expect(exitCode).toBe(2);
    expect(mockedOutput.error).toHaveBeenCalledWith(
      'Missing required argument: pathname'
    );
  });

  it('should reject --valid-until with --valid-for', async () => {
    const exitCode = await presign(
      client,
      [
        'my-file.txt',
        '--access',
        'public',
        '--valid-until',
        '1761938400000',
        '--valid-for',
        '1h',
      ],
      testAuth
    );

    expect(exitCode).toBe(1);
    expect(mockedBlob.issueSignedToken).not.toHaveBeenCalled();
    expect(mockedBlob.presignUrl).not.toHaveBeenCalled();
    expect(mockedOutput.error).toHaveBeenCalledWith(
      'The --valid-until and --valid-for options are mutually exclusive. Pass only one.'
    );
  });

  it('should require both token flags together', async () => {
    const exitCode = await presign(
      client,
      [
        'my-file.txt',
        '--access',
        'public',
        '--delegation-token',
        'provided-delegation-token',
      ],
      testAuth
    );

    expect(exitCode).toBe(1);
    expect(mockedBlob.issueSignedToken).not.toHaveBeenCalled();
    expect(mockedBlob.presignUrl).not.toHaveBeenCalled();
    expect(mockedOutput.error).toHaveBeenCalledWith(
      'The --delegation-token and --client-signing-token options must be passed together. Pass both, or pass neither to issue a token automatically.'
    );
  });

  it('should return 1 when SDK call fails', async () => {
    mockedBlob.presignUrl.mockRejectedValue(new Error('Presign failed'));

    const exitCode = await presign(
      client,
      ['my-file.txt', '--access', 'public'],
      testAuth
    );

    expect(exitCode).toBe(1);
    expect(mockedOutput.stopSpinner).toHaveBeenCalled();
  });
});
