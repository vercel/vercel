import { describe, beforeEach, afterEach, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import put from '../../../../src/commands/blob/put';
import * as blobModule from '@vercel/blob';
import * as getBlobRWTokenModule from '../../../../src/util/blob/token';
import type { BlobRWToken } from '../../../../src/util/blob/token';
import output from '../../../../src/output-manager';
import * as path from 'node:path';
import { ReadStream } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

// Mock the external dependencies
vi.mock('@vercel/blob');
vi.mock('../../../../src/util/blob/token', async () => {
  const actual = await vi.importActual<
    typeof import('../../../../src/util/blob/token')
  >('../../../../src/util/blob/token');
  return { ...actual, getBlobRWToken: vi.fn() };
});
vi.mock('../../../../src/output-manager');

const mockedBlob = vi.mocked(blobModule);
const mockedGetBlobRWToken = vi.mocked(getBlobRWTokenModule.getBlobRWToken);
const mockedOutput = vi.mocked(output);

describe('blob put', () => {
  const testToken = 'vercel_blob_rw_test_token_123';
  const testAuth: BlobRWToken = {
    success: true,
    kind: 'rw',
    token: testToken,
  };
  const fixturesPath = path.join(__dirname, 'fixtures');

  // Helper function to get fixture path
  const getFixturePath = (fileName: string) =>
    path.join(fixturesPath, fileName);

  beforeEach(() => {
    vi.clearAllMocks();
    client.reset();

    // Default successful mocks
    mockedGetBlobRWToken.mockResolvedValue({
      success: true,
      kind: 'rw',
      token: testToken,
    });
    mockedBlob.put.mockResolvedValue({
      url: 'https://example.com/uploaded-file.txt',
      downloadUrl: 'https://example.com/uploaded-file.txt',
      pathname: 'uploaded-file.txt',
      contentType: 'text/plain',
      contentDisposition: 'attachment; filename="uploaded-file.txt"',
      etag: 'test-etag',
    });
  });

  describe('successful upload', () => {
    it('should upload file successfully with default options', async () => {
      const testFile = getFixturePath('test-file.txt');
      client.setArgv('blob', 'put', '--access', 'public', testFile);

      const exitCode = await put(
        client,
        ['--access', 'public', testFile],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(mockedBlob.put).toHaveBeenCalledWith(
        'test-file.txt',
        expect.any(ReadStream),
        {
          token: testToken,
          access: 'public',
          addRandomSuffix: false,
          multipart: true,
          contentType: undefined,
          cacheControlMaxAge: undefined,
          ttlDays: undefined,
          allowOverwrite: false,
          ifMatch: undefined,
        }
      );
      expect(mockedOutput.debug).toHaveBeenCalledWith('Uploading blob');
      expect(mockedOutput.spinner).toHaveBeenCalledWith('Uploading blob');
      expect(mockedOutput.stopSpinner).toHaveBeenCalled();
      expect(mockedOutput.success).toHaveBeenCalledWith(
        'https://example.com/uploaded-file.txt'
      );

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'argument:pathToFile',
          value: '[REDACTED]',
        },
        {
          key: 'option:access',
          value: 'public',
        },
      ]);
    });

    it('should upload file with all flags and options', async () => {
      const testFile = getFixturePath('test-file.txt');
      client.setArgv(
        'blob',
        'put',
        '--access',
        'public',
        '--add-random-suffix',
        '--pathname',
        'custom-name.txt',
        '--multipart',
        '--content-type',
        'text/plain',
        '--cache-control-max-age',
        '3600',
        '--allow-overwrite',
        testFile
      );

      const exitCode = await put(
        client,
        [
          '--access',
          'public',
          '--add-random-suffix',
          '--pathname',
          'custom-name.txt',
          '--multipart',
          '--content-type',
          'text/plain',
          '--cache-control-max-age',
          '3600',
          '--allow-overwrite',
          testFile,
        ],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(mockedBlob.put).toHaveBeenCalledWith(
        'custom-name.txt',
        expect.any(ReadStream),
        {
          token: testToken,
          access: 'public',
          addRandomSuffix: true,
          multipart: true,
          contentType: 'text/plain',
          cacheControlMaxAge: 3600,
          ttlDays: undefined,
          allowOverwrite: true,
          ifMatch: undefined,
        }
      );

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'argument:pathToFile',
          value: '[REDACTED]',
        },
        {
          key: 'option:access',
          value: 'public',
        },
        {
          key: 'flag:add-random-suffix',
          value: 'TRUE',
        },
        {
          key: 'option:pathname',
          value: '[REDACTED]',
        },
        {
          key: 'flag:multipart',
          value: 'TRUE',
        },
        {
          key: 'option:content-type',
          value: 'text/plain',
        },
        {
          key: 'option:cache-control-max-age',
          value: '3600',
        },
        {
          key: 'flag:allow-overwrite',
          value: 'TRUE',
        },
      ]);
    });

    it('should use filename as pathname when no --pathname provided', async () => {
      const testFile = getFixturePath('path/to/myfile.pdf');
      const exitCode = await put(
        client,
        ['--access', 'public', testFile],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(mockedBlob.put).toHaveBeenCalledWith(
        'myfile.pdf',
        expect.any(ReadStream),
        {
          token: testToken,
          access: 'public',
          addRandomSuffix: false,
          multipart: true,
          contentType: undefined,
          cacheControlMaxAge: undefined,
          ttlDays: undefined,
          allowOverwrite: false,
          ifMatch: undefined,
        }
      );
    });

    it('should handle different file types', async () => {
      const testCases = [
        'image.jpg',
        'document.pdf',
        'data.json',
        'archive.zip',
        'video.mp4',
      ];

      for (const filename of testCases) {
        const testFile = getFixturePath(filename);
        const exitCode = await put(
          client,
          ['--access', 'public', testFile],
          testAuth
        );
        expect(exitCode).toBe(0);
      }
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

      const exitCode = await put(client, ['--invalid-flag'], testAuth);
      expect(exitCode).toBe(2);
    });

    it('should return 1 when --access flag is missing', async () => {
      const testFile = getFixturePath('test-file.txt');
      const exitCode = await put(client, [testFile], testAuth);

      expect(exitCode).toBe(1);
      expect(mockedOutput.error).toHaveBeenCalledWith(
        "Missing required --access option. Must be 'public' or 'private'."
      );
      expect(mockedBlob.put).not.toHaveBeenCalled();
    });

    it('should return 1 when no arguments are provided', async () => {
      const exitCode = await put(client, ['--access', 'public'], testAuth);

      expect(exitCode).toBe(2);
      expect(mockedBlob.put).not.toHaveBeenCalled();
      expect(mockedOutput.success).not.toHaveBeenCalled();
    });

    it('should return 1 when file does not exist', async () => {
      const exitCode = await put(
        client,
        ['--access', 'public', 'nonexistent-file.txt'],
        testAuth
      );

      expect(exitCode).toBe(1);
      expect(mockedOutput.error).toHaveBeenCalledWith(
        "File doesn't exist at 'nonexistent-file.txt'"
      );
      expect(mockedBlob.put).not.toHaveBeenCalled();
    });

    it('should return 1 when path is a directory', async () => {
      const testDir = getFixturePath('some-directory');
      const exitCode = await put(
        client,
        ['--access', 'public', testDir],
        testAuth
      );

      expect(exitCode).toBe(1);
      expect(mockedOutput.error).toHaveBeenCalledWith(
        'Path to upload is not a file'
      );
      expect(mockedBlob.put).not.toHaveBeenCalled();
    });

    it('should return 1 when blob upload fails', async () => {
      const testFile = getFixturePath('test-file.txt');
      const uploadError = new Error('Upload failed');
      mockedBlob.put.mockRejectedValue(uploadError);

      const exitCode = await put(
        client,
        ['--access', 'public', testFile],
        testAuth
      );

      expect(exitCode).toBe(1);
      expect(mockedOutput.spinner).toHaveBeenCalledWith('Uploading blob');
      expect(mockedOutput.stopSpinner).not.toHaveBeenCalled();
      expect(mockedOutput.success).not.toHaveBeenCalled();
    });
  });

  describe('flag and option handling', () => {
    it('should handle --add-random-suffix flag', async () => {
      const testFile = getFixturePath('test-file.txt');
      const exitCode = await put(
        client,
        ['--access', 'public', '--add-random-suffix', testFile],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(mockedBlob.put).toHaveBeenCalledWith(
        'test-file.txt',
        expect.any(ReadStream),
        expect.objectContaining({ addRandomSuffix: true })
      );
    });

    it('should handle --pathname option', async () => {
      const testFile = getFixturePath('test-file.txt');
      const exitCode = await put(
        client,
        ['--access', 'public', '--pathname', 'custom/path.txt', testFile],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(mockedBlob.put).toHaveBeenCalledWith(
        'custom/path.txt',
        expect.any(ReadStream),
        expect.objectContaining({})
      );
    });

    it('should handle --content-type option', async () => {
      const testFile = getFixturePath('image.jpg');
      const exitCode = await put(
        client,
        ['--access', 'public', '--content-type', 'image/jpeg', testFile],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(mockedBlob.put).toHaveBeenCalledWith(
        'image.jpg',
        expect.any(ReadStream),
        expect.objectContaining({ contentType: 'image/jpeg' })
      );
    });

    it('should handle --cache-control-max-age option', async () => {
      const testFile = getFixturePath('test-file.txt');
      const exitCode = await put(
        client,
        ['--access', 'public', '--cache-control-max-age', '86400', testFile],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(mockedBlob.put).toHaveBeenCalledWith(
        'test-file.txt',
        expect.any(ReadStream),
        expect.objectContaining({ cacheControlMaxAge: 86400 })
      );
    });

    it('should handle --ttl-days option', async () => {
      const testFile = getFixturePath('test-file.txt');
      const exitCode = await put(
        client,
        ['--access', 'public', '--ttl-days', '30', testFile],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(mockedBlob.put).toHaveBeenCalledWith(
        'test-file.txt',
        expect.any(ReadStream),
        expect.objectContaining({ ttlDays: 30 })
      );
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:pathToFile', value: '[REDACTED]' },
        { key: 'option:access', value: 'public' },
        { key: 'option:ttl-days', value: '30' },
      ]);
    });

    it.each([
      '0',
      '731',
      'abc',
    ])('rejects --ttl-days %s before uploading', async value => {
      const testFile = getFixturePath('test-file.txt');
      const exitCode = await put(
        client,
        ['--access', 'public', '--ttl-days', value, testFile],
        testAuth
      );

      expect(exitCode).toBe(2);
      expect(mockedBlob.put).not.toHaveBeenCalled();
    });

    it('should handle --access private option', async () => {
      const testFile = getFixturePath('test-file.txt');
      const exitCode = await put(
        client,
        ['--access', 'private', testFile],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(mockedBlob.put).toHaveBeenCalledWith(
        'test-file.txt',
        expect.any(ReadStream),
        expect.objectContaining({ access: 'private' })
      );

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'argument:pathToFile',
          value: '[REDACTED]',
        },
        {
          key: 'option:access',
          value: 'private',
        },
      ]);
    });

    it('should handle --allow-overwrite flag', async () => {
      const testFile = getFixturePath('test-file.txt');
      const exitCode = await put(
        client,
        ['--access', 'public', '--allow-overwrite', testFile],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(mockedBlob.put).toHaveBeenCalledWith(
        'test-file.txt',
        expect.any(ReadStream),
        expect.objectContaining({ allowOverwrite: true })
      );
    });

    it('should handle --if-match option', async () => {
      const testFile = getFixturePath('test-file.txt');
      const exitCode = await put(
        client,
        ['--access', 'public', '--if-match', '"some-etag"', testFile],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(mockedBlob.put).toHaveBeenCalledWith(
        'test-file.txt',
        expect.any(ReadStream),
        expect.objectContaining({ ifMatch: '"some-etag"' })
      );
    });

    it('should handle --multipart flag (enabled by default)', async () => {
      const testFile = getFixturePath('test-file.txt');
      const exitCode = await put(
        client,
        ['--access', 'public', '--multipart', testFile],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(mockedBlob.put).toHaveBeenCalledWith(
        'test-file.txt',
        expect.any(ReadStream),
        expect.objectContaining({ multipart: true })
      );
    });

    it('should turn multipart off with --no-multipart', async () => {
      const testFile = getFixturePath('test-file.txt');
      const exitCode = await put(
        client,
        ['--access', 'public', '--no-multipart', testFile],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(mockedBlob.put).toHaveBeenCalledWith(
        'test-file.txt',
        expect.any(ReadStream),
        expect.objectContaining({ multipart: false })
      );
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:pathToFile', value: '[REDACTED]' },
        { key: 'option:access', value: 'public' },
        { key: 'flag:no-multipart', value: 'TRUE' },
      ]);
    });

    it('should reject --multipart with --no-multipart', async () => {
      const testFile = getFixturePath('test-file.txt');
      const exitCode = await put(
        client,
        ['--access', 'public', '--multipart', '--no-multipart', testFile],
        testAuth
      );

      expect(exitCode).toBe(2);
      expect(mockedBlob.put).not.toHaveBeenCalled();
      expect(mockedOutput.error).toHaveBeenCalledWith(
        "Can't use --multipart with --no-multipart."
      );
    });
  });

  describe('telemetry tracking', () => {
    it('should track file argument', async () => {
      const testFile = getFixturePath('test-file.txt');
      const exitCode = await put(
        client,
        ['--access', 'public', testFile],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'argument:pathToFile',
          value: '[REDACTED]',
        },
        {
          key: 'option:access',
          value: 'public',
        },
      ]);
    });

    it('should not track optional flags when not provided', async () => {
      const testFile = getFixturePath('test-file.txt');
      const exitCode = await put(
        client,
        ['--access', 'public', testFile],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(client.telemetryEventStore).not.toHaveTelemetryEvents([
        {
          key: 'flag:add-random-suffix',
          value: 'TRUE',
        },
      ]);
      expect(client.telemetryEventStore).not.toHaveTelemetryEvents([
        {
          key: 'option:content-type',
          value: expect.any(String),
        },
      ]);
    });

    it('should track all provided options correctly', async () => {
      const testFile = getFixturePath('test-file.txt');
      const exitCode = await put(
        client,
        [
          '--access',
          'public',
          '--add-random-suffix',
          '--pathname',
          'custom.txt',
          '--content-type',
          'application/octet-stream',
          '--cache-control-max-age',
          '7200',
          '--allow-overwrite',
          testFile,
        ],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'argument:pathToFile',
          value: '[REDACTED]',
        },
        {
          key: 'option:access',
          value: 'public',
        },
        {
          key: 'flag:add-random-suffix',
          value: 'TRUE',
        },
        {
          key: 'option:pathname',
          value: '[REDACTED]',
        },
        {
          key: 'option:content-type',
          value: 'application/octet-stream',
        },
        {
          key: 'option:cache-control-max-age',
          value: '7200',
        },
        {
          key: 'flag:allow-overwrite',
          value: 'TRUE',
        },
      ]);
    });
  });

  describe('file system operations', () => {
    it('should read file content as Buffer', async () => {
      const testFile = getFixturePath('hello.txt');
      const exitCode = await put(
        client,
        ['--access', 'public', testFile],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(mockedBlob.put).toHaveBeenCalledWith(
        'hello.txt',
        expect.any(ReadStream),
        expect.any(Object)
      );
    });

    it('should handle various file paths', async () => {
      const filePaths = ['test-file.txt', 'folder/file.txt'];

      for (const filePath of filePaths) {
        const testFile = getFixturePath(filePath);
        const exitCode = await put(
          client,
          ['--access', 'public', testFile],
          testAuth
        );
        expect(exitCode).toBe(0);
      }
    });
  });

  describe('stdin input', () => {
    beforeEach(() => {
      // Mock stdin to not be a TTY (simulating piped input)
      client.stdin.isTTY = false;
    });

    it('should upload from stdin with pathname successfully', async () => {
      const exitCode = await put(
        client,
        ['--access', 'public', '--pathname', 'from-stdin.txt'],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(mockedBlob.put).toHaveBeenCalledWith(
        'from-stdin.txt',
        process.stdin,
        {
          token: testToken,
          access: 'public',
          addRandomSuffix: false,
          multipart: true,
          contentType: undefined,
          cacheControlMaxAge: undefined,
          ttlDays: undefined,
          allowOverwrite: false,
          ifMatch: undefined,
        }
      );
      expect(mockedOutput.success).toHaveBeenCalledWith(
        'https://example.com/uploaded-file.txt'
      );
    });

    it('should fail when reading from stdin without pathname', async () => {
      const exitCode = await put(client, ['--access', 'public'], testAuth);

      expect(exitCode).toBe(2);
      expect(mockedOutput.error).toHaveBeenCalledWith(
        'Missing pathname. When reading from stdin, you must specify --pathname. Usage: cat file.txt | vercel blob put --pathname <pathname>'
      );
      expect(mockedBlob.put).not.toHaveBeenCalled();
      expect(mockedOutput.success).not.toHaveBeenCalled();
    });

    it('should upload from stdin with all options', async () => {
      const exitCode = await put(
        client,
        [
          '--access',
          'public',
          '--pathname',
          'custom-stdin.txt',
          '--add-random-suffix',
          '--content-type',
          'text/plain',
          '--cache-control-max-age',
          '3600',
          '--allow-overwrite',
        ],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(mockedBlob.put).toHaveBeenCalledWith(
        'custom-stdin.txt',
        process.stdin,
        {
          token: testToken,
          access: 'public',
          addRandomSuffix: true,
          multipart: true,
          contentType: 'text/plain',
          cacheControlMaxAge: 3600,
          ttlDays: undefined,
          allowOverwrite: true,
          ifMatch: undefined,
        }
      );
    });
  });

  describe('--force', () => {
    async function run(...args: string[]) {
      vi.clearAllMocks();
      const testFile = getFixturePath('test-file.txt');
      const exitCode = await put(
        client,
        ['--access', 'public', ...args, testFile],
        testAuth
      );
      return {
        exitCode,
        options: mockedBlob.put.mock.calls[0]?.[2],
        warnings: mockedOutput.warning.mock.calls.map(([message]) => message),
      };
    }

    it('overwrites an existing blob with --force', async () => {
      const result = await run('--force');

      expect(result.exitCode).toBe(0);
      expect(result.options).toMatchObject({ allowOverwrite: true });
      expect(result.warnings).toEqual([]);
    });

    it('still accepts --allow-overwrite, with one warning that names --force', async () => {
      const now = await run('--force');
      const before = await run('--allow-overwrite');

      expect(before.exitCode).toBe(now.exitCode);
      expect(before.options).toEqual(now.options);
      expect(before.warnings).toEqual([
        '--allow-overwrite is deprecated. Use --force.',
      ]);
    });

    it('rejects --force with --allow-overwrite before uploading', async () => {
      const result = await run('--force', '--allow-overwrite');

      expect(result.exitCode).toBe(2);
      expect(mockedOutput.error).toHaveBeenCalledWith(
        "Can't use --force with --allow-overwrite."
      );
      expect(result.options).toBeUndefined();
    });

    it('does not overwrite without --force and --if-match', async () => {
      const result = await run();

      expect(result.exitCode).toBe(0);
      expect(result.options).toMatchObject({ allowOverwrite: false });
    });

    it('leaves the overwrite setting to the SDK with --if-match alone', async () => {
      const result = await run('--if-match', '"some-etag"');

      expect(result.exitCode).toBe(0);
      expect(result.options).toMatchObject({ ifMatch: '"some-etag"' });
      expect(result.options?.allowOverwrite).toBeUndefined();
    });

    it('overwrites with --if-match and --force', async () => {
      const result = await run('--if-match', '"some-etag"', '--force');

      expect(result.exitCode).toBe(0);
      expect(result.options).toMatchObject({
        ifMatch: '"some-etag"',
        allowOverwrite: true,
      });
    });
  });

  describe('--if-match with the real SDK', () => {
    let server: Server;
    let requests: IncomingHttpHeaders[];

    beforeEach(async () => {
      const actual =
        await vi.importActual<typeof import('@vercel/blob')>('@vercel/blob');
      mockedBlob.put.mockImplementation(actual.put);

      requests = [];
      server = createServer((req, res) => {
        requests.push(req.headers);
        req.resume();
        req.on('end', () => {
          res.setHeader('content-type', 'application/json');
          // One body that answers every step of a multipart upload.
          res.end(
            JSON.stringify({
              key: 'key',
              uploadId: 'upload-id',
              etag: 'new-etag',
              url: 'https://example.com/test-file.txt',
            })
          );
        });
      });
      await new Promise<void>(resolve => {
        server.listen(0, '127.0.0.1', resolve);
      });
      const { port } = server.address() as AddressInfo;
      vi.stubEnv('VERCEL_BLOB_API_URL', `http://127.0.0.1:${port}`);
    });

    afterEach(async () => {
      vi.unstubAllEnvs();
      server.closeAllConnections();
      await new Promise(resolve => {
        server.close(resolve);
      });
    });

    it('sends a conditional overwrite without --force', async () => {
      const exitCode = await put(
        client,
        [
          '--access',
          'public',
          '--if-match',
          '"some-etag"',
          getFixturePath('test-file.txt'),
        ],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(mockedOutput.success).toHaveBeenCalledWith(
        'https://example.com/test-file.txt'
      );
      expect(requests.map(headers => headers['x-mpu-action'])).toEqual([
        'create',
        'upload',
        'complete',
      ]);
      for (const headers of requests) {
        expect(headers).toMatchObject({
          'x-if-match': '"some-etag"',
          'x-allow-overwrite': '1',
        });
      }
    });
  });
});
