import { registerSerializationClass } from '@workflow/core/class-serialization';
import {
  dehydrateStepReturnValue,
  hydrateStepReturnValue,
} from '@workflow/core/serialization';
import { beforeAll, describe, expect, it, vi } from 'vitest';

// Undici 8 requires Node.js >=22.19.0 and fails to load on Node.js 20.
const isNode20 = process.versions.node.startsWith('20.');

const SNAPSHOT = 'drive_snap_abc123';

const stat = {
  path: '/data/report.csv',
  type: 'file',
  size: 11,
  mode: 0o644,
  mtime: 1700000000000,
};

const jsonResponse = (body: unknown, init?: ResponseInit) =>
  new Response(JSON.stringify(body), {
    status: 200,
    ...init,
    headers: { 'content-type': 'application/json', ...init?.headers },
  });

const errorResponse = (
  status: number,
  error: Record<string, unknown>,
  headers?: Record<string, string>
) =>
  jsonResponse(
    { error: { message: `${error.code} message`, ...error } },
    { status, headers }
  );

describe.skipIf(isNode20)('DriveFs', () => {
  let DriveFs: typeof import('../../src/drive-fs.js').DriveFs;
  let DriveFsError: typeof import('../../src/api-client/drive-fs-error.js').DriveFsError;
  let APIClient: typeof import('../../src/api-client/api-client.js').APIClient;

  beforeAll(async () => {
    ({ DriveFs } = await import('../../src/drive-fs.js'));
    ({ DriveFsError } = await import('../../src/api-client/drive-fs-error.js'));
    ({ APIClient } = await import('../../src/api-client/api-client.js'));
  });

  function getFs(
    handler: (url: URL, init?: RequestInit) => Response | Promise<Response>
  ) {
    const mockFetch = vi.fn<typeof fetch>(async (input, init) =>
      handler(new URL(String(input)), init)
    );
    const client = new APIClient({
      teamId: 'team_123',
      token: 'test-token',
      fetch: mockFetch,
    });
    const fs = new DriveFs({
      client,
      projectId: 'proj_123',
      driveName: 'workspace',
    });
    const call = (index = 0) => {
      const [input, init] = mockFetch.mock.calls[index];
      return { url: new URL(String(input)), init };
    };
    const body = (index = 0) => JSON.parse(String(call(index).init?.body));
    return { fs, mockFetch, call, body };
  }

  it('gets capabilities at a ref', async () => {
    const { fs, call } = getFs(() =>
      jsonResponse({ capabilities: { writable: false, maxFileSize: 1024 } })
    );

    await expect(fs.capabilities({ ref: SNAPSHOT })).resolves.toEqual({
      writable: false,
      maxFileSize: 1024,
    });

    const { url, init } = call();
    expect(url.pathname).toBe('/v1/drives/workspace/fs/capabilities');
    expect(url.searchParams.get('teamId')).toBe('team_123');
    expect(url.searchParams.get('projectId')).toBe('proj_123');
    expect(url.searchParams.get('ref')).toBe(SNAPSHOT);
    expect(new Headers(init?.headers).get('authorization')).toBe(
      'Bearer test-token'
    );
    expect(init?.method).toBe('GET');
  });

  it('stats a path and leaves ref to the server by default', async () => {
    const { fs, call } = getFs(() => jsonResponse({ stat }));

    await expect(fs.stat('/data/report.csv')).resolves.toEqual(stat);

    const { url } = call();
    expect(url.pathname).toBe('/v1/drives/workspace/fs/stat');
    expect(url.searchParams.get('path')).toBe('/data/report.csv');
    expect(url.searchParams.has('ref')).toBe(false);
  });

  it('reads a directory across pages', async () => {
    const { fs, call } = getFs(url =>
      url.searchParams.get('cursor') === 'page-2'
        ? jsonResponse({
            entries: [{ ...stat, path: '/data/b' }],
            pagination: { count: 1, next: null },
          })
        : jsonResponse({
            entries: [{ ...stat, path: '/data/a' }],
            pagination: { count: 1, next: 'page-2' },
          })
    );

    const page = await fs.readdir('/data', { recursive: true, ref: SNAPSHOT });
    const paths = (await page.toArray()).map(entry => entry.path);

    expect(paths).toEqual(['/data/a', '/data/b']);
    expect(call(0).url.searchParams.get('recursive')).toBe('true');
    expect(call(0).url.searchParams.has('cursor')).toBe(false);
    expect(call(1).url.searchParams.get('cursor')).toBe('page-2');
    expect(call(1).url.searchParams.get('path')).toBe('/data');
    expect(call(1).url.searchParams.get('ref')).toBe(SNAPSHOT);
  });

  it('reads the root when no path is given', async () => {
    const { fs, call } = getFs(() =>
      jsonResponse({ entries: [], pagination: { count: 0, next: null } })
    );

    await fs.readdir();

    expect(call().url.searchParams.has('path')).toBe(false);
    expect(call().url.searchParams.has('recursive')).toBe(false);
  });

  it('reads a file as bytes or as text', async () => {
    const { fs, call } = getFs(() => new Response('héllo'));

    const bytes = await fs.readFile('/data/report.csv');
    const text = await fs.readFile('/data/report.csv', { encoding: 'utf8' });

    expect(bytes.constructor).toBe(Uint8Array);
    expect(new TextDecoder().decode(bytes)).toBe('héllo');
    expect(text).toBe('héllo');
    expect(call().url.pathname).toBe('/v1/drives/workspace/fs/read');
    expect(new Headers(call().init?.headers).has('range')).toBe(false);
  });

  it('streams a byte range as a web stream', async () => {
    const { fs, call } = getFs(
      () =>
        new Response('ell', {
          status: 206,
          headers: { 'content-range': 'bytes 1-3/5' },
        })
    );

    const stream = await fs.createReadStream('/a.txt', { start: 1, end: 3 });

    expect(stream).toBeInstanceOf(ReadableStream);
    expect(await new Response(stream).text()).toBe('ell');
    expect(new Headers(call().init?.headers).get('range')).toBe('bytes=1-3');
  });

  it('streams from start to the end of the file', async () => {
    const { fs, call } = getFs(() => new Response('llo', { status: 206 }));

    await fs.createReadStream('/a.txt', { start: 2 });

    expect(new Headers(call().init?.headers).get('range')).toBe('bytes=2-');
  });

  it('rejects an invalid range before any request', async () => {
    const { fs, mockFetch } = getFs(() => new Response('x'));

    await expect(
      fs.createReadStream('/a.txt', { start: 3, end: 1 })
    ).rejects.toThrow(RangeError);
    await expect(fs.createReadStream('/a.txt', { start: -1 })).rejects.toThrow(
      RangeError
    );
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('throws a DriveFsError with the code of a missing file', async () => {
    const { fs } = getFs(() => errorResponse(404, { code: 'ENOENT' }));

    const error = await fs.createReadStream('/missing').catch(e => e);

    expect(error).toBeInstanceOf(DriveFsError);
    expect(error).toMatchObject({ code: 'ENOENT', status: 404 });
    expect(error.message).toContain('ENOENT message');
  });

  it('gives an unknown code for an error without a JSON body', async () => {
    const { fs } = getFs(() => new Response('oops', { status: 400 }));

    await expect(fs.stat('/a')).rejects.toMatchObject({
      code: 'unknown',
      status: 400,
    });
  });

  it('still retries a 500 from a read', async () => {
    let calls = 0;
    const { fs, mockFetch } = getFs(() =>
      calls++ === 0
        ? errorResponse(500, { code: 'internal_server_error' })
        : jsonResponse({ stat })
    );

    await expect(fs.stat('/data/report.csv')).resolves.toEqual(stat);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('reads a whole file without a range when start is 0', async () => {
    const { fs, call } = getFs(() => new Response(''));

    await fs.createReadStream('/empty', { start: 0 });

    expect(new Headers(call().init?.headers).has('range')).toBe(false);
  });

  it('throws not_ready with retryAfter without retrying', async () => {
    const { fs, mockFetch } = getFs(() =>
      errorResponse(503, { code: 'not_ready' }, { 'retry-after': '5' })
    );

    await expect(fs.stat('/a')).rejects.toMatchObject({
      code: 'not_ready',
      retryAfter: 5,
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  describe('writes', () => {
    it('writes bytes as the raw body and leaves mode and ifRevision out', async () => {
      const { fs, call } = getFs(() => jsonResponse({}));
      const data = new Uint8Array([0, 255, 10]);

      await fs.writeFile('/bin/blob', data);

      const { url, init } = call();
      expect(url.pathname).toBe('/v1/drives/workspace/fs/write');
      expect(init?.method).toBe('POST');
      expect(url.searchParams.get('path')).toBe('/bin/blob');
      expect(url.searchParams.has('mode')).toBe(false);
      expect(url.searchParams.has('ifRevision')).toBe(false);
      expect(new Headers(init?.headers).get('content-type')).toBe(
        'application/octet-stream'
      );
      expect(init?.body).toBe(data);
    });

    it('writes a string with an octal mode and ifRevision', async () => {
      const { fs, call } = getFs(() => jsonResponse({}));

      await fs.writeFile('/bin/run.sh', 'echo hi', {
        mode: 0o755,
        ifRevision: 'rev_1',
      });

      const { url, init } = call();
      expect(url.searchParams.get('mode')).toBe('755');
      expect(url.searchParams.get('ifRevision')).toBe('rev_1');
      expect(init?.body).toBe('echo hi');
    });

    it('rejects an out-of-range mode before any request', async () => {
      const { fs, mockFetch } = getFs(() => jsonResponse({}));

      await expect(fs.writeFile('/a', 'x', { mode: 0o1000 })).rejects.toThrow(
        RangeError
      );
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('sets pending on a revision_conflict', async () => {
      const { fs } = getFs(() =>
        errorResponse(409, { code: 'revision_conflict', pending: true })
      );

      await expect(
        fs.writeFile('/a', 'x', { ifRevision: 'rev_1' })
      ).rejects.toMatchObject({ code: 'revision_conflict', pending: true });
    });

    it('removes a path and leaves recursive and ifRevision out', async () => {
      const { fs, call, body } = getFs(() => jsonResponse({}));

      await fs.rm('/tmp');

      expect(call().url.pathname).toBe('/v1/drives/workspace/fs/rm');
      expect(body()).toEqual({ path: '/tmp' });
    });

    it('removes a directory recursively at a revision', async () => {
      const { fs, body } = getFs(() => jsonResponse({}));

      await fs.rm('/tmp', { recursive: true, ifRevision: 'rev_1' });

      expect(body()).toEqual({
        path: '/tmp',
        recursive: true,
        ifRevision: 'rev_1',
      });
    });

    it('renames a path', async () => {
      const { fs, call, body } = getFs(() => jsonResponse({}));

      await fs.rename('/a', '/b');

      expect(call().url.pathname).toBe('/v1/drives/workspace/fs/rename');
      expect(body()).toEqual({ from: '/a', to: '/b' });
    });

    it('makes a directory through a batch of one', async () => {
      const { fs, call, body } = getFs(() => jsonResponse({}));

      await fs.mkdir('/a/b', { recursive: true, mode: 0o700 });

      expect(call().url.pathname).toBe('/v1/drives/workspace/fs/batch');
      expect(body()).toEqual({
        ops: [{ op: 'mkdir', path: '/a/b', parents: true, mode: '700' }],
      });
    });

    it('flushes and resolves with the revision', async () => {
      const { fs, call } = getFs(() => jsonResponse({ revision: 'rev_2' }));

      await expect(fs.flush()).resolves.toEqual({ revision: 'rev_2' });
      expect(call().url.pathname).toBe('/v1/drives/workspace/fs/flush');
      expect(call().init?.method).toBe('POST');
    });

    it('does not retry a 500 from a write', async () => {
      const { fs, mockFetch } = getFs(() =>
        errorResponse(500, { code: 'internal_server_error' })
      );

      await expect(fs.writeFile('/a', 'x')).rejects.toBeInstanceOf(
        DriveFsError
      );
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('does not retry a dropped connection from a write', async () => {
      const { fs, mockFetch } = getFs(() => {
        throw new TypeError('fetch failed');
      });

      await expect(fs.rename('/a', '/b')).rejects.toThrow('fetch failed');
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it.each([
      [
        'writeFile',
        (fs: InstanceType<typeof DriveFs>) => fs.writeFile('/a', 'x'),
      ],
      ['mkdir', (fs: InstanceType<typeof DriveFs>) => fs.mkdir('/a')],
      ['rm', (fs: InstanceType<typeof DriveFs>) => fs.rm('/a')],
      ['rename', (fs: InstanceType<typeof DriveFs>) => fs.rename('/a', '/b')],
      [
        'batch',
        (fs: InstanceType<typeof DriveFs>) =>
          fs.batch([{ op: 'rm', path: '/a' }]),
      ],
      [
        'import',
        (fs: InstanceType<typeof DriveFs>) => fs.import(new Uint8Array([1])),
      ],
    ])('does not retry a 429 from %s', async (_name, change) => {
      const { fs, mockFetch } = getFs(() =>
        errorResponse(
          429,
          { code: 'rate_limit_exceeded' },
          { 'retry-after': '0' }
        )
      );

      await expect(change(fs)).rejects.toMatchObject({
        code: 'rate_limit_exceeded',
        status: 429,
      });
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('still retries a 429 from flush', async () => {
      let calls = 0;
      const { fs, mockFetch } = getFs(() =>
        calls++ === 0
          ? errorResponse(
              429,
              { code: 'rate_limit_exceeded' },
              { 'retry-after': '0' }
            )
          : jsonResponse({ revision: 'rev_2' })
      );

      await expect(fs.flush()).resolves.toEqual({ revision: 'rev_2' });
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('retries a dropped connection from flush', async () => {
      let calls = 0;
      const { fs, mockFetch } = getFs(() => {
        if (calls++ === 0) throw new TypeError('fetch failed');
        return jsonResponse({ revision: null });
      });

      await expect(fs.flush()).resolves.toEqual({ revision: null });
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });
  });

  describe('batch', () => {
    it('sends each op with only its own fields', async () => {
      const { fs, body } = getFs(() => jsonResponse({}));

      await expect(
        fs.batch([
          { op: 'writeFile', path: '/a', data: 'hi', mode: 0o600 },
          { op: 'writeFile', path: '/b', data: new Uint8Array([0, 255]) },
          { op: 'mkdir', path: '/c' },
          { op: 'rm', path: '/d', recursive: true },
          { op: 'rename', oldPath: '/e', newPath: '/f' },
        ])
      ).resolves.toBeUndefined();

      expect(body()).toEqual({
        ops: [
          { op: 'write', path: '/a', content: 'aGk=', mode: '600' },
          { op: 'write', path: '/b', content: 'AP8=' },
          { op: 'mkdir', path: '/c' },
          { op: 'rm', path: '/d', recursive: true },
          { op: 'rename', from: '/e', to: '/f' },
        ],
      });
    });

    it('encodes content larger than one chunk', async () => {
      const { fs, body } = getFs(() => jsonResponse({}));
      const data = new Uint8Array(100_000).map((_, i) => i % 256);

      await fs.batch([{ op: 'writeFile', path: '/big', data }]);

      expect(body().ops[0].content).toBe(Buffer.from(data).toString('base64'));
    });

    it('flushes at a revision and resolves with the new one', async () => {
      const { fs, body } = getFs(() => jsonResponse({ revision: 'rev_2' }));

      await expect(
        fs.batch([{ op: 'rm', path: '/a' }], {
          flush: true,
          ifRevision: 'rev_1',
        })
      ).resolves.toEqual({ revision: 'rev_2' });
      expect(body()).toMatchObject({ flush: true, ifRevision: 'rev_1' });
    });

    it('sets opIndex, appliedOps and revision on a failed op', async () => {
      const { fs } = getFs(() =>
        errorResponse(404, {
          code: 'ENOENT',
          opIndex: 1,
          appliedOps: 1,
          revision: 'rev_2',
        })
      );

      await expect(
        fs.batch([
          { op: 'rm', path: '/a' },
          { op: 'rm', path: '/b' },
        ])
      ).rejects.toMatchObject({
        code: 'ENOENT',
        opIndex: 1,
        appliedOps: 1,
        revision: 'rev_2',
      });
    });
  });

  describe('export', () => {
    it('streams a tar archive with the new snapshot ID', async () => {
      const { fs, call } = getFs(
        () =>
          new Response('tar bytes', {
            headers: { 'drive-snapshot': SNAPSHOT },
          })
      );

      const result = await fs.export({ path: '/data', since: 'drive_snap_1' });

      expect(result.snapshotId).toBe(SNAPSHOT);
      expect(await new Response(result.stream).text()).toBe('tar bytes');
      const { url } = call();
      expect(url.pathname).toBe('/v1/drives/workspace/fs/export');
      expect(url.searchParams.get('path')).toBe('/data');
      expect(url.searchParams.get('since')).toBe('drive_snap_1');
      expect(url.searchParams.get('format')).toBe('tar');
    });

    it('throws snapshot_deleted for a 410', async () => {
      const { fs } = getFs(() =>
        errorResponse(410, { code: 'snapshot_deleted' })
      );

      await expect(fs.export({ since: 'drive_snap_1' })).rejects.toMatchObject({
        code: 'snapshot_deleted',
      });
    });

    it('throws when the response has no Drive-Snapshot', async () => {
      const { fs } = getFs(() => new Response('tar bytes'));

      await expect(fs.export()).rejects.toThrow('no Drive-Snapshot header');
    });

    it.each([
      ['a 500', () => errorResponse(500, { code: 'internal_server_error' })],
      [
        'a 429',
        () =>
          errorResponse(
            429,
            { code: 'rate_limit_exceeded' },
            { 'retry-after': '0' }
          ),
      ],
    ])('does not retry %s', async (_name, response) => {
      const { fs, mockFetch } = getFs(response);

      await expect(fs.export()).rejects.toBeInstanceOf(DriveFsError);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('does not retry a dropped connection', async () => {
      const { fs, mockFetch } = getFs(() => {
        throw new TypeError('fetch failed');
      });

      await expect(fs.export()).rejects.toThrow('fetch failed');
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  describe('import', () => {
    it('streams a tar archive and resolves with the revision', async () => {
      const { fs, call } = getFs(async (_url, init) => {
        await new Response(init?.body).arrayBuffer();
        return jsonResponse({ revision: 'rev_3' });
      });
      const archive = new Blob(['tar bytes']).stream();

      await expect(
        fs.import(archive, { path: '/repo', ifRevision: 'rev_2' })
      ).resolves.toEqual({ revision: 'rev_3' });

      const { url, init } = call();
      expect(url.pathname).toBe('/v1/drives/workspace/fs/import');
      expect(init?.method).toBe('POST');
      expect(url.searchParams.get('path')).toBe('/repo');
      expect(url.searchParams.get('ifRevision')).toBe('rev_2');
      expect(new Headers(init?.headers).get('content-type')).toBe(
        'application/x-tar'
      );
      expect(init?.body).toBe(archive);
      expect(init).toMatchObject({ duplex: 'half' });
    });

    it('leaves path and ifRevision out', async () => {
      const { fs, call } = getFs(() => jsonResponse({ revision: null }));

      await fs.import(Buffer.from([1, 2, 3]));

      const { url, init } = call();
      expect(url.searchParams.has('path')).toBe(false);
      expect(url.searchParams.has('ifRevision')).toBe(false);
      expect(init).not.toHaveProperty('duplex');
    });

    it('does not retry a streamed archive on a 429', async () => {
      const { fs, mockFetch } = getFs(() =>
        errorResponse(
          429,
          { code: 'rate_limit_exceeded' },
          { 'retry-after': '0' }
        )
      );

      await expect(
        fs.import(new Blob(['tar bytes']).stream())
      ).rejects.toMatchObject({ code: 'rate_limit_exceeded' });
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('sets entriesApplied on a failed import', async () => {
      const { fs } = getFs(() =>
        errorResponse(507, { code: 'ENOSPC', entriesApplied: 12 })
      );

      await expect(fs.import(new Uint8Array([1]))).rejects.toMatchObject({
        code: 'ENOSPC',
        entriesApplied: 12,
      });
    });
  });

  describe('workflow steps', () => {
    const roundTrip = async <T>(value: T): Promise<T> =>
      hydrateStepReturnValue(
        await dehydrateStepReturnValue(value, 'run_123', undefined),
        'run_123',
        undefined
      );

    it('disables step retries for changes', () => {
      for (const change of [
        DriveFs.prototype.writeFile,
        DriveFs.prototype.rm,
        DriveFs.prototype.rename,
        DriveFs.prototype.batch,
      ]) {
        expect((change as { maxRetries?: number }).maxRetries).toBe(0);
      }
    });

    it('keeps step retries for reads and flush', () => {
      for (const method of [
        DriveFs.prototype.stat,
        DriveFs.prototype.readFile,
        DriveFs.prototype.flush,
      ]) {
        expect((method as { maxRetries?: number }).maxRetries).toBeUndefined();
      }
    });

    it('returns the same bytes from readFile after a step boundary', async () => {
      const { fs } = getFs(() => new Response('hello world'));

      const bytes = await roundTrip(await fs.readFile('/a'));

      expect(bytes.constructor).toBe(Uint8Array);
      expect(new TextDecoder().decode(bytes)).toBe('hello world');
    });

    it('survives a step boundary without credentials', async () => {
      registerSerializationClass('DriveFs', DriveFs);
      const fs = new DriveFs({
        projectId: 'proj_other',
        driveName: 'workspace',
      });

      const dehydrated = await dehydrateStepReturnValue(
        fs,
        'run_123',
        undefined
      );
      const rehydrated = await hydrateStepReturnValue(
        dehydrated,
        'run_123',
        undefined
      );

      expect(rehydrated).toBeInstanceOf(DriveFs);
      expect(rehydrated).toMatchObject({
        projectId: 'proj_other',
        driveName: 'workspace',
      });
      expect(JSON.stringify(dehydrated)).not.toContain('token');
    });
  });
});
