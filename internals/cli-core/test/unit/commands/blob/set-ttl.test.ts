import { describe, beforeEach, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import setTtl from '../../../../src/commands/blob/set-ttl';
import * as blobModule from '@vercel/blob';
import type { BlobRWToken } from '../../../../src/util/blob/token';
import output from '../../../../src/output-manager';

vi.mock('@vercel/blob');
vi.mock('../../../../src/output-manager');

const mockedBlob = vi.mocked(blobModule);
const mockedOutput = vi.mocked(output);

describe('blob set-ttl', () => {
  const testToken = 'vercel_blob_rw_test_token_123';
  const testAuth: BlobRWToken = {
    success: true,
    kind: 'rw',
    token: testToken,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    client.reset();
    client.stdin.isTTY = false;
    mockedBlob.setTtl.mockResolvedValue({
      url: 'https://example.com/file.txt',
      pathname: 'file.txt',
      ttlDays: 7,
    } as never);
  });

  it('sets the TTL and tracks telemetry', async () => {
    const exitCode = await setTtl(
      client,
      ['--ttl-days', '7', '--yes', 'file.txt'],
      testAuth
    );

    expect(exitCode).toBe(0);
    expect(mockedBlob.setTtl).toHaveBeenCalledWith('file.txt', {
      token: testToken,
      ttlDays: 7,
    });
    expect(mockedOutput.success).toHaveBeenCalledWith(
      'https://example.com/file.txt will be deleted 7 days after upload'
    );
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'argument:urlsOrPathnames', value: '[REDACTED]' },
      { key: 'option:ttl-days', value: '7' },
      { key: 'flag:yes', value: 'TRUE' },
    ]);
  });

  it('clears the TTL with --clear-ttl without asking', async () => {
    mockedBlob.setTtl.mockResolvedValue({
      url: 'https://example.com/file.txt',
      pathname: 'file.txt',
      ttlDays: null,
    } as never);
    client.input.confirm = vi.fn();

    const exitCode = await setTtl(
      client,
      ['--clear-ttl', 'https://example.com/file.txt'],
      testAuth
    );

    expect(exitCode).toBe(0);
    expect(client.input.confirm).not.toHaveBeenCalled();
    expect(mockedBlob.setTtl).toHaveBeenCalledWith(
      'https://example.com/file.txt',
      { token: testToken, ttlDays: null }
    );
    expect(mockedOutput.success).toHaveBeenCalledWith(
      'TTL removed from https://example.com/file.txt'
    );
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'argument:urlsOrPathnames', value: '[REDACTED]' },
      { key: 'flag:clear-ttl', value: 'TRUE' },
    ]);
  });

  it('sets the TTL of several blobs in one call and reports each', async () => {
    mockedBlob.setTtl.mockResolvedValue([
      { url: 'https://example.com/a.txt', pathname: 'a.txt', ttlDays: 3 },
      {
        url: 'https://example.com/missing.txt',
        pathname: 'missing.txt',
        error: { code: 'not_found', message: 'Not found' },
      },
    ] as never);

    const exitCode = await setTtl(
      client,
      ['--ttl-days', '3', '--yes', 'a.txt', 'missing.txt'],
      testAuth
    );

    expect(exitCode).toBe(1);
    expect(mockedBlob.setTtl).toHaveBeenCalledWith(['a.txt', 'missing.txt'], {
      token: testToken,
      ttlDays: 3,
    });
    expect(mockedOutput.success).toHaveBeenCalledWith(
      'https://example.com/a.txt will be deleted 3 days after upload'
    );
    expect(mockedOutput.error).toHaveBeenCalledWith(
      'https://example.com/missing.txt: Not found'
    );
    expect(mockedOutput.error).toHaveBeenCalledWith(
      'Set the TTL on 1 of 2 blobs. 1 failed.'
    );
  });

  it('prints bulk results and a summary as JSON with --json', async () => {
    mockedBlob.setTtl.mockResolvedValue([
      { url: 'https://example.com/a.txt', pathname: 'a.txt', ttlDays: 7 },
      {
        url: 'https://example.com/missing.txt',
        pathname: 'missing.txt',
        error: { code: 'not_found', message: 'Not found' },
      },
    ] as never);

    const exitCode = await setTtl(
      client,
      ['--ttl-days', '7', '--json', '--yes', 'a.txt', 'missing.txt'],
      testAuth
    );

    expect(exitCode).toBe(1);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      results: [
        {
          url: 'https://example.com/a.txt',
          pathname: 'a.txt',
          ttlDays: 7,
          outcome: 'updated',
        },
        {
          url: 'https://example.com/missing.txt',
          pathname: 'missing.txt',
          outcome: 'failed',
          error: { code: 'not_found', message: 'Not found' },
        },
      ],
      summary: { succeeded: 1, failed: 1, skipped: 0, unknown: 0 },
    });
    expect(mockedOutput.success).not.toHaveBeenCalled();
    expect(mockedOutput.error).not.toHaveBeenCalled();
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'argument:urlsOrPathnames', value: '[REDACTED]' },
      { key: 'option:ttl-days', value: '7' },
      { key: 'flag:json', value: 'TRUE' },
      { key: 'flag:yes', value: 'TRUE' },
    ]);
  });

  it('reports a cleared TTL as "cleared" in JSON', async () => {
    mockedBlob.setTtl.mockResolvedValue({
      url: 'https://example.com/file.txt',
      pathname: 'file.txt',
      ttlDays: null,
    } as never);

    const exitCode = await setTtl(
      client,
      ['--clear-ttl', '--json', 'file.txt'],
      testAuth
    );

    expect(exitCode).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      results: [
        {
          url: 'https://example.com/file.txt',
          pathname: 'file.txt',
          ttlDays: null,
          outcome: 'cleared',
        },
      ],
      summary: { succeeded: 1, failed: 0, skipped: 0, unknown: 0 },
    });
  });

  it('fails without a url or pathname', async () => {
    const exitCode = await setTtl(client, ['--ttl-days', '7'], testAuth);

    expect(exitCode).toBe(2);
    expect(mockedBlob.setTtl).not.toHaveBeenCalled();
  });

  it.each([
    ['neither', ['file.txt']],
    ['both', ['--ttl-days', '7', '--clear-ttl', 'file.txt']],
  ])('fails when %s of --ttl-days and --clear-ttl is passed', async (_, argv) => {
    const exitCode = await setTtl(client, argv, testAuth);

    expect(exitCode).toBe(2);
    expect(mockedBlob.setTtl).not.toHaveBeenCalled();
  });

  it.each([
    '0',
    '-5',
    '1.5',
    '731',
    'abc',
  ])('rejects --ttl-days %s before calling the API', async value => {
    const exitCode = await setTtl(
      client,
      ['--ttl-days', value, '--yes', 'file.txt'],
      testAuth
    );

    expect(exitCode).toBe(2);
    expect(mockedBlob.setTtl).not.toHaveBeenCalled();
  });

  it('returns 1 when the SDK call fails', async () => {
    mockedBlob.setTtl.mockRejectedValue(new Error('Not found'));

    const exitCode = await setTtl(
      client,
      ['--ttl-days', '7', '--yes', 'missing.txt'],
      testAuth
    );

    expect(exitCode).toBe(1);
    expect(mockedOutput.stopSpinner).not.toHaveBeenCalled();
  });

  describe('confirmation', () => {
    beforeEach(() => {
      client.stdin.isTTY = true;
    });

    it('asks before setting the TTL of one blob', async () => {
      client.input.confirm = vi.fn().mockResolvedValue(true);

      expect(
        await setTtl(client, ['--ttl-days', '7', 'file.txt'], testAuth)
      ).toBe(0);
      expect(client.input.confirm).toHaveBeenCalledWith(
        'Delete file.txt 7 days after upload? Blobs already older than that are deleted within a day. This cannot be undone.',
        false
      );
      expect(mockedBlob.setTtl).toHaveBeenCalled();
    });

    it('lists the blobs before setting the TTL of several', async () => {
      client.input.confirm = vi.fn().mockResolvedValue(true);
      mockedBlob.setTtl.mockResolvedValue([] as never);
      const files = Array.from({ length: 7 }, (_, i) => `file${i}.txt`);

      expect(
        await setTtl(client, ['--ttl-days', '1', ...files], testAuth)
      ).toBe(0);
      expect(mockedOutput.print).toHaveBeenCalledWith('  file0.txt\n');
      expect(mockedOutput.print).toHaveBeenCalledWith('  file4.txt\n');
      expect(mockedOutput.print).not.toHaveBeenCalledWith('  file5.txt\n');
      expect(mockedOutput.print).toHaveBeenCalledWith('  and 2 more\n');
      expect(client.input.confirm).toHaveBeenCalledWith(
        'Delete 7 blobs 1 day after upload? Blobs already older than that are deleted within a day. This cannot be undone.',
        false
      );
    });

    it('changes nothing when the prompt is declined', async () => {
      client.input.confirm = vi.fn().mockResolvedValue(false);

      expect(
        await setTtl(client, ['--ttl-days', '7', 'file.txt'], testAuth)
      ).toBe(130);
      expect(mockedOutput.log).toHaveBeenCalledWith(
        'Canceled. Nothing was changed.'
      );
      expect(mockedBlob.setTtl).not.toHaveBeenCalled();
    });

    it('skips the prompt with --yes', async () => {
      client.input.confirm = vi.fn();

      expect(
        await setTtl(client, ['--ttl-days', '7', '--yes', 'file.txt'], testAuth)
      ).toBe(0);
      expect(client.input.confirm).not.toHaveBeenCalled();
      expect(mockedBlob.setTtl).toHaveBeenCalled();
    });

    it('requires --yes without a terminal', async () => {
      client.stdin.isTTY = false;
      client.input.confirm = vi.fn();

      expect(
        await setTtl(client, ['--ttl-days', '7', 'file.txt'], testAuth)
      ).toBe(1);
      expect(client.input.confirm).not.toHaveBeenCalled();
      expect(mockedOutput.error).toHaveBeenCalledWith(
        "Can't set the TTL on file.txt without --yes in non-interactive mode. Setting a TTL can delete blobs that are already older than it."
      );
      expect(mockedBlob.setTtl).not.toHaveBeenCalled();
    });

    it('never prompts with --json and asks for --yes instead', async () => {
      client.input.confirm = vi.fn();

      expect(
        await setTtl(
          client,
          ['--ttl-days', '7', '--json', 'file.txt'],
          testAuth
        )
      ).toBe(1);
      expect(client.input.confirm).not.toHaveBeenCalled();
      const errorDocument = JSON.parse(client.stdout.getFullOutput());
      expect(errorDocument.status).toBe('error');
      expect(errorDocument.reason).toBe('confirmation_required');
      expect(errorDocument.message).toContain('without --yes with --json');
      expect(mockedOutput.error).not.toHaveBeenCalled();
      expect(mockedBlob.setTtl).not.toHaveBeenCalled();
    });
  });
});
