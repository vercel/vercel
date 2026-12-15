import { describe, beforeEach, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import get from '../../../../src/commands/blob/get';
import * as blobModule from '@vercel/blob';
import type { GetBlobResult } from '@vercel/blob';
import type { BlobRWToken } from '../../../../src/util/blob/token';
import output from '../../../../src/output-manager';
import { Readable, Writable } from 'node:stream';
import { ReadableStream as WebReadableStream } from 'node:stream/web';
import * as fs from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import * as streamPromises from 'node:stream/promises';

// Mock the external dependencies
vi.mock('@vercel/blob');
vi.mock('../../../../src/output-manager');
vi.mock('node:fs', async () => {
  const actual = await vi.importActual('node:fs');
  return {
    ...actual,
    createWriteStream: vi.fn(),
  };
});
vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual('node:fs/promises');
  return {
    ...actual,
    lstat: vi.fn(),
    rename: vi.fn(),
    rm: vi.fn(),
    stat: vi.fn(),
  };
});
vi.mock('node:stream/promises', async () => {
  const actual = await vi.importActual('node:stream/promises');
  return {
    ...actual,
    pipeline: vi.fn().mockResolvedValue(undefined),
  };
});

const mockedBlob = vi.mocked(blobModule);
const mockedOutput = vi.mocked(output);
const mockedCreateWriteStream = vi.mocked(fs.createWriteStream);
const mockedLstat = vi.mocked(fsPromises.lstat);
const mockedRename = vi.mocked(fsPromises.rename);
const mockedRm = vi.mocked(fsPromises.rm);
const mockedStat = vi.mocked(fsPromises.stat);
const mockedPipeline = vi.mocked(streamPromises.pipeline);

function createMockGetResult(body?: string) {
  const content = body ?? 'file content here';
  const stream = new WebReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(content));
      controller.close();
    },
  });

  return {
    statusCode: 200 as const,
    stream,
    headers: new Headers(),
    blob: {
      url: 'https://example.com/test-file.txt',
      downloadUrl: 'https://example.com/test-file.txt',
      pathname: 'test-file.txt',
      contentType: 'text/plain',
      contentDisposition: 'attachment; filename="test-file.txt"',
      cacheControl: 'public, max-age=2592000',
      uploadedAt: new Date(),
      etag: 'test-etag',
      size: content.length,
    },
  } as unknown as GetBlobResult;
}

describe('blob get', () => {
  const testToken = 'vercel_blob_rw_test_token_123';
  const testAuth: BlobRWToken = {
    success: true,
    kind: 'rw',
    token: testToken,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    client.reset();

    mockedBlob.get.mockResolvedValue(createMockGetResult());
    mockedPipeline.mockResolvedValue(undefined);
    mockedStat.mockResolvedValue({
      isDirectory: () => true,
    } as unknown as fs.Stats);
    mockedLstat.mockRejectedValue(
      Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    );
    mockedRename.mockResolvedValue(undefined);
    mockedRm.mockResolvedValue(undefined);
  });

  describe('successful download', () => {
    it('should stream blob content to stdout by default', async () => {
      client.setArgv('blob', 'get', '--access', 'public', 'test-file.txt');

      const exitCode = await get(
        client,
        ['--access', 'public', 'test-file.txt'],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(mockedBlob.get).toHaveBeenCalledWith('test-file.txt', {
        token: testToken,
        access: 'public',
        ifNoneMatch: undefined,
      });
      expect(mockedPipeline).toHaveBeenCalledWith(
        expect.any(Readable),
        client.stdout,
        { end: false }
      );

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'argument:urlOrPathname',
          value: '[REDACTED]',
        },
        {
          key: 'option:access',
          value: 'public',
        },
      ]);
    });

    it('should save blob content to file with --output', async () => {
      const mockWriteStream = {} as fs.WriteStream;
      mockedCreateWriteStream.mockReturnValue(mockWriteStream);

      client.setArgv(
        'blob',
        'get',
        '--access',
        'public',
        'test-file.txt',
        '--output',
        './local.txt'
      );

      const exitCode = await get(
        client,
        ['--access', 'public', 'test-file.txt', '--output', './local.txt'],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(mockedBlob.get).toHaveBeenCalledWith('test-file.txt', {
        token: testToken,
        access: 'public',
        ifNoneMatch: undefined,
      });
      const tempPath = expect.stringMatching(
        /^\.local\.txt\.[0-9a-f]{12}\.tmp$/
      );
      expect(mockedCreateWriteStream).toHaveBeenCalledWith(tempPath, {
        flags: 'wx',
        mode: undefined,
      });
      expect(mockedPipeline).toHaveBeenCalledWith(
        expect.any(Readable),
        mockWriteStream
      );
      expect(mockedRename).toHaveBeenCalledWith(tempPath, './local.txt');
      expect(mockedOutput.stopSpinner).toHaveBeenCalled();
      expect(mockedOutput.success).toHaveBeenCalledWith(
        'Saved to ./local.txt (17B), text/plain'
      );

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'argument:urlOrPathname',
          value: '[REDACTED]',
        },
        {
          key: 'option:access',
          value: 'public',
        },
        {
          key: 'option:output',
          value: '[REDACTED]',
        },
      ]);
    });

    it('should use --access private', async () => {
      client.setArgv('blob', 'get', 'private-file.txt', '--access', 'private');

      const exitCode = await get(
        client,
        ['private-file.txt', '--access', 'private'],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(mockedBlob.get).toHaveBeenCalledWith('private-file.txt', {
        token: testToken,
        access: 'private',
        ifNoneMatch: undefined,
      });

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'argument:urlOrPathname',
          value: '[REDACTED]',
        },
        {
          key: 'option:access',
          value: 'private',
        },
      ]);
    });

    it('should handle URL as argument', async () => {
      const blobUrl = 'https://example.com/my-blob.txt';
      client.setArgv('blob', 'get', '--access', 'public', blobUrl);

      const exitCode = await get(
        client,
        ['--access', 'public', blobUrl],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(mockedBlob.get).toHaveBeenCalledWith(blobUrl, {
        token: testToken,
        access: 'public',
        ifNoneMatch: undefined,
      });
    });

    it('should show spinner only when --output is used', async () => {
      // Without --output: no spinner
      client.setArgv('blob', 'get', '--access', 'public', 'test-file.txt');
      await get(client, ['--access', 'public', 'test-file.txt'], testAuth);
      expect(mockedOutput.spinner).not.toHaveBeenCalled();

      vi.clearAllMocks();
      mockedBlob.get.mockResolvedValue(createMockGetResult());
      mockedPipeline.mockResolvedValue(undefined);
      const mockWriteStream = {} as fs.WriteStream;
      mockedCreateWriteStream.mockReturnValue(mockWriteStream);

      // With --output: show spinner
      client.setArgv(
        'blob',
        'get',
        '--access',
        'public',
        'test-file.txt',
        '--output',
        'out.txt'
      );
      await get(
        client,
        ['--access', 'public', 'test-file.txt', '--output', 'out.txt'],
        testAuth
      );
      expect(mockedOutput.spinner).toHaveBeenCalledWith('Downloading blob');
    });
  });

  describe('--if-none-match option', () => {
    it('should pass --if-none-match to blob.get', async () => {
      client.setArgv(
        'blob',
        'get',
        '--access',
        'public',
        'test-file.txt',
        '--if-none-match',
        '"some-etag"'
      );

      const exitCode = await get(
        client,
        [
          '--access',
          'public',
          'test-file.txt',
          '--if-none-match',
          '"some-etag"',
        ],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(mockedBlob.get).toHaveBeenCalledWith('test-file.txt', {
        token: testToken,
        access: 'public',
        ifNoneMatch: '"some-etag"',
      });
    });

    it('should handle 304 Not Modified response', async () => {
      mockedBlob.get.mockResolvedValue({
        statusCode: 304,
        stream: null,
        headers: new Headers(),
        blob: null,
      } as unknown as GetBlobResult);

      client.setArgv(
        'blob',
        'get',
        '--access',
        'public',
        'test-file.txt',
        '--if-none-match',
        '"some-etag"'
      );

      const exitCode = await get(
        client,
        [
          '--access',
          'public',
          'test-file.txt',
          '--if-none-match',
          '"some-etag"',
        ],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(mockedOutput.log).toHaveBeenCalledWith('Not modified (304)');
      expect(mockedPipeline).not.toHaveBeenCalled();
    });

    it('should track --if-none-match telemetry', async () => {
      const exitCode = await get(
        client,
        [
          '--access',
          'public',
          'test-file.txt',
          '--if-none-match',
          '"etag-value"',
        ],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'argument:urlOrPathname',
          value: '[REDACTED]',
        },
        {
          key: 'option:access',
          value: 'public',
        },
        {
          key: 'option:if-none-match',
          value: '[REDACTED]',
        },
      ]);
    });
  });

  describe('error cases', () => {
    it('should return 1 when --access flag is missing', async () => {
      const exitCode = await get(client, ['test-file.txt'], testAuth);

      expect(exitCode).toBe(1);
      expect(mockedOutput.error).toHaveBeenCalledWith(
        "Missing required --access option. Must be 'public' or 'private'."
      );
      expect(mockedBlob.get).not.toHaveBeenCalled();
    });

    it('should return 1 when no arguments are provided', async () => {
      const exitCode = await get(client, ['--access', 'public'], testAuth);

      expect(exitCode).toBe(2);
      expect(mockedOutput.error).toHaveBeenCalledWith(
        expect.stringContaining('Missing required argument')
      );
      expect(mockedBlob.get).not.toHaveBeenCalled();
    });

    it('should return 1 when blob is not found', async () => {
      mockedBlob.get.mockResolvedValue(null);

      const exitCode = await get(
        client,
        ['--access', 'public', 'nonexistent.txt'],
        testAuth
      );

      expect(exitCode).toBe(1);
      expect(mockedOutput.error).toHaveBeenCalledWith(
        'Blob not found: nonexistent.txt'
      );
    });

    it('should return 1 when blob.get fails', async () => {
      mockedBlob.get.mockRejectedValue(new Error('Download failed'));

      const exitCode = await get(
        client,
        ['--access', 'public', 'test-file.txt'],
        testAuth
      );

      expect(exitCode).toBe(1);
    });

    it('should return 1 with invalid --access value', async () => {
      const exitCode = await get(
        client,
        ['test-file.txt', '--access', 'invalid'],
        testAuth
      );

      expect(exitCode).toBe(1);
      expect(mockedOutput.error).toHaveBeenCalledWith(
        "Invalid access value: 'invalid'. Must be 'public' or 'private'."
      );
      expect(mockedBlob.get).not.toHaveBeenCalled();
    });

    it('should return 1 when argument parsing fails', async () => {
      const exitCode = await get(client, ['--invalid-flag'], testAuth);
      expect(exitCode).toBe(2);
    });
  });

  describe('--output safety', () => {
    async function download(outputPath: string) {
      const mockWriteStream = {} as fs.WriteStream;
      mockedCreateWriteStream.mockReturnValue(mockWriteStream);
      return get(
        client,
        ['--access', 'public', 'test-file.txt', '--output', outputPath],
        testAuth
      );
    }

    it('refuses a symbolic link at the destination', async () => {
      mockedLstat.mockResolvedValue({
        isSymbolicLink: () => true,
        isFile: () => false,
      } as unknown as fs.Stats);

      const exitCode = await download('out.txt');

      expect(exitCode).toBe(1);
      expect(mockedCreateWriteStream).not.toHaveBeenCalled();
      expect(mockedRename).not.toHaveBeenCalled();
      expect(mockedOutput.prettyError).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringContaining('symbolic link'),
        })
      );
    });

    it('refuses a destination that is not a regular file', async () => {
      mockedLstat.mockResolvedValue({
        isSymbolicLink: () => false,
        isFile: () => false,
      } as unknown as fs.Stats);

      expect(await download('out.txt')).toBe(1);
      expect(mockedCreateWriteStream).not.toHaveBeenCalled();
      expect(mockedOutput.prettyError).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Output path is not a regular file: out.txt',
        })
      );
    });

    it('refuses a destination directory that is missing', async () => {
      mockedStat.mockRejectedValue(
        Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      );

      expect(await download('missing/out.txt')).toBe(1);
      expect(mockedCreateWriteStream).not.toHaveBeenCalled();
      expect(mockedOutput.prettyError).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Output directory does not exist: missing',
        })
      );
    });

    it('removes a failed transfer, not the destination', async () => {
      mockedPipeline.mockRejectedValue(new Error('connection reset'));

      const exitCode = await download('out.txt');

      expect(exitCode).toBe(1);
      expect(mockedRename).not.toHaveBeenCalled();
      expect(mockedRm).toHaveBeenCalledWith(
        expect.stringMatching(/^\.out\.txt\.[0-9a-f]{12}\.tmp$/),
        { force: true }
      );
    });

    it('keeps the permissions of an existing destination', async () => {
      mockedLstat.mockResolvedValue({
        isSymbolicLink: () => false,
        isFile: () => true,
        mode: 0o100600,
      } as unknown as fs.Stats);

      expect(await download('out.txt')).toBe(0);
      expect(mockedCreateWriteStream).toHaveBeenCalledWith(
        expect.stringMatching(/^\.out\.txt\.[0-9a-f]{12}\.tmp$/),
        { flags: 'wx', mode: 0o600 }
      );
      expect(mockedRename).toHaveBeenCalledWith(
        expect.stringMatching(/^\.out\.txt\.[0-9a-f]{12}\.tmp$/),
        'out.txt'
      );
    });

    it('reports a mid-validation stream failure', async () => {
      const streamError = new Error('connection reset');
      let failStream: () => void = () => {};
      const webStream = new WebReadableStream<Uint8Array>({
        start(controller) {
          failStream = () => controller.error(streamError);
        },
      });
      mockedBlob.get.mockResolvedValue({
        ...createMockGetResult(),
        stream: webStream,
      } as unknown as GetBlobResult);

      let resolveStat: (value: fs.Stats) => void = () => {};
      mockedStat.mockReturnValue(
        new Promise<fs.Stats>(resolve => {
          resolveStat = resolve;
        })
      );
      const actualStream = await vi.importActual<
        typeof import('node:stream/promises')
      >('node:stream/promises');
      mockedPipeline.mockImplementation(actualStream.pipeline);
      mockedCreateWriteStream.mockReturnValue(
        new Writable({
          write(_chunk, _encoding, callback) {
            callback();
          },
        }) as unknown as fs.WriteStream
      );

      const pending = get(
        client,
        ['--access', 'public', 'test-file.txt', '--output', 'out.txt'],
        testAuth
      );
      await new Promise(resolve => setImmediate(resolve));
      failStream();
      await new Promise(resolve => setImmediate(resolve));
      resolveStat({ isDirectory: () => true } as unknown as fs.Stats);

      expect(await pending).toBe(1);
      expect(mockedRename).not.toHaveBeenCalled();
      expect(mockedOutput.prettyError).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'connection reset' })
      );
    });
  });

  describe('telemetry tracking', () => {
    it('should track all provided options', async () => {
      const mockWriteStream = {} as fs.WriteStream;
      mockedCreateWriteStream.mockReturnValue(mockWriteStream);

      const exitCode = await get(
        client,
        ['--access', 'private', 'test-file.txt', '--output', 'out.txt'],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'argument:urlOrPathname',
          value: '[REDACTED]',
        },
        {
          key: 'option:access',
          value: 'private',
        },
        {
          key: 'option:output',
          value: '[REDACTED]',
        },
      ]);
    });

    it('should not track optional flags when not provided', async () => {
      const exitCode = await get(
        client,
        ['--access', 'public', 'test-file.txt'],
        testAuth
      );

      expect(exitCode).toBe(0);
      expect(client.telemetryEventStore).not.toHaveTelemetryEvents([
        {
          key: 'option:access',
          value: expect.any(String),
        },
      ]);
      expect(client.telemetryEventStore).not.toHaveTelemetryEvents([
        {
          key: 'option:output',
          value: expect.any(String),
        },
      ]);
    });
  });
});
