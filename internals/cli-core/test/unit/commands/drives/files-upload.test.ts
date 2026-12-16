import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Request } from 'express';
import { outputJsonSync } from 'fs-extra';
import { afterEach, describe, expect, it, vi } from 'vitest';
import drives from '../../../../src/commands/drives';
import { client } from '../../../mocks/client';
import {
  quoteArg,
  quoteWindowsArg,
} from '../../../../src/util/flags/quote-arg';
import {
  REVISION,
  fsError,
  jsonError,
  run,
  stderr,
  stdout,
  useDestination,
  useDriveFsSetup,
  useFlush,
} from './fs-fixture';

const sleeps = vi.hoisted(() => [] as number[]);
vi.mock('../../../../src/util/sleep', () => ({
  default: async (ms: number) => {
    sleeps.push(ms);
  },
}));

const quote = (value: string) =>
  process.platform === 'win32' ? quoteWindowsArg(value) : quoteArg(value);

const CONTENT = Buffer.from([0x69, 0x64, 0x00, 0xff, 0x1b, 0x0a]);

interface Write {
  query: Record<string, unknown>;
  contentType?: string;
  body: Buffer;
}

function readBody(req: Request): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    req.on('data', (chunk: Uint8Array) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function useWrite(
  respond: (attempt: number) => { status: number; body: unknown } = () => ({
    status: 200,
    body: {},
  })
) {
  const writes: Write[] = [];
  client.scenario.post('/v1/drives/:name/fs/write', async (req, res) => {
    expect(req.params.name).toBe('cache');
    writes.push({
      query: req.query,
      contentType: req.headers['content-type'],
      body: await readBody(req),
    });
    const { status, body } = respond(writes.length);
    if (status === 429) res.set('retry-after', '0');
    if (status === 503) res.set('retry-after', '2');
    res.status(status).json(body);
  });
  return writes;
}

function localFile(content: Buffer = CONTENT, name = 'report.csv') {
  writeFileSync(join(client.cwd, name), new Uint8Array(content));
  return name;
}

function upload(...args: string[]) {
  return run('files', 'upload', 'cache', ...args);
}

describe('drives files upload', () => {
  useDriveFsSetup();
  const check = useDestination();

  it('uploads a local file, flushes the drive, and returns its revision as JSON', async () => {
    const writes = useWrite();
    const flushes = useFlush();
    const file = localFile();

    expect(
      await upload(
        'data/report.csv',
        '--file',
        file,
        '--mode',
        '0755',
        '--if-revision',
        'flush_previous',
        '--json'
      )
    ).toBe(0);
    expect(JSON.parse(stdout())).toEqual({
      file: {
        drive: 'cache',
        path: '/data/report.csv',
        size: CONTENT.length,
        mode: '0755',
      },
      replaced: false,
      flushed: true,
      revision: REVISION,
      outcome: 'uploaded',
    });
    expect(writes).toEqual([
      {
        query: {
          teamId: 'team_dummy',
          projectId: 'prj_drives',
          path: '/data/report.csv',
          mode: '0755',
          ifRevision: 'flush_previous',
        },
        contentType: 'application/octet-stream',
        body: CONTENT,
      },
    ]);
    expect(flushes).toEqual([
      { teamId: 'team_dummy', projectId: 'prj_drives' },
    ]);
  });

  it('writes the revision to a redirected stdout and the receipt to stderr', async () => {
    client.stdout.isTTY = false;
    useWrite();
    useFlush();

    expect(await upload('/data/report.csv', '--file', localFile())).toBe(0);
    expect(stdout()).toBe(`${REVISION}\n`);
    expect(stderr()).toMatch(/Uploaded\s+\/data\/report\.csv/);
    expect(stderr()).toMatch(/Size\s+6B \(6 bytes\)/);
    expect(stderr()).toMatch(new RegExp(`Revision\\s+${REVISION}`));
  });

  it('uploads stdin', async () => {
    const writes = useWrite();
    useFlush();
    client.stdin.isTTY = false;
    client.stdin.end(CONTENT);

    expect(await upload('/data/report.csv', '--file', '-', '--json')).toBe(0);
    expect(writes[0].body).toEqual(CONTENT);
    expect(writes[0].query).not.toHaveProperty('mode');
  });

  it('leaves the upload pending with --no-flush', async () => {
    useWrite();
    const flushes = useFlush();

    expect(
      await upload('/data/report.csv', '--file', localFile(), '--no-flush')
    ).toBe(0);
    expect(flushes).toEqual([]);
    expect(stdout()).toBe('');
    expect(stderr()).toMatch(/Pending\s+until the drive is flushed/);
    expect(stderr()).not.toContain('Revision');
    expect(stderr()).toContain('Flush the drive:');
    expect(stderr()).toContain('vercel drives files flush cache');
  });

  it('returns no revision as JSON with --no-flush', async () => {
    useWrite();
    useFlush();

    expect(
      await upload(
        '/data/report.csv',
        '--file',
        localFile(),
        '--no-flush',
        '--json'
      )
    ).toBe(0);
    const result = JSON.parse(stdout());
    expect(result).toMatchObject({ flushed: false, revision: null });
    expect(result.next[0].argv).toEqual(
      expect.arrayContaining(['drives', 'files', 'flush', 'cache'])
    );
  });

  it('names the resolved project in the flush suggestion', async () => {
    useWrite();
    useFlush();

    expect(
      await upload(
        '/data/report.csv',
        '--file',
        localFile(),
        '--no-flush',
        '--json'
      )
    ).toBe(0);
    const { argv } = JSON.parse(stdout()).next[0];
    expect(argv).toEqual(expect.arrayContaining(['--project', 'prj_drives']));
    expect(argv).not.toContain('app');
  });

  it.each([
    [['/data/report.csv'], 'Pass the local file to upload'],
    [['/', '--file', 'report.csv'], 'root of the drive'],
    [['/a/../b', '--file', 'report.csv'], 'without . or .. segments'],
    [['/a', '--file', 'report.csv', '--mode', '888'], '--mode must be'],
    [['/a', '--file', 'report.csv', '--mode', '0o644'], '--mode must be'],
    [['/a', '--file', 'report.csv', '--if-revision', ''], '--if-revision'],
    [['/a', '--file', 'report.csv', '--if-revision', 'a b'], '--if-revision'],
    [['/a', '--file', '-'], "Can't read the file from a terminal"],
  ])('rejects %j before any request', async (args, message) => {
    localFile();
    const fetch = vi.spyOn(client, 'fetch');

    expect(await upload(...args, '--json')).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(jsonError()).toMatchObject({ reason: 'invalid_arguments' });
    expect(jsonError().message).toContain(message);
  });

  it.each([
    ['a missing file', 'missing.csv', 'file_not_found', "Couldn't find"],
    ['a directory', 'dir', 'invalid_arguments', "It's a directory."],
    ['a file over 3.5 MiB', 'big.bin', 'invalid_arguments', 'larger than'],
  ])('refuses %s before any request', async (_case, file, reason, message) => {
    mkdirSync(join(client.cwd, 'dir'));
    localFile(Buffer.alloc(3.5 * 1024 * 1024 + 1), 'big.bin');
    const fetch = vi.spyOn(client, 'fetch');

    expect(await upload('/a', '--file', file, '--json')).toBe(1);
    expect(fetch).not.toHaveBeenCalled();
    expect(jsonError().reason).toBe(reason);
    expect(jsonError().message).toContain(message);
  });

  it('refuses stdin over 3.5 MiB before any request', async () => {
    const fetch = vi.spyOn(client, 'fetch');
    client.stdin.isTTY = false;
    client.stdin.end(Buffer.alloc(3.5 * 1024 * 1024 + 1));

    expect(await upload('/a', '--file', '-', '--json')).toBe(1);
    expect(fetch).not.toHaveBeenCalled();
    expect(jsonError().message).toBe(
      'The file on stdin is larger than 3.5 MiB, the most one upload takes.'
    );
  });

  it('uploads a file of exactly 3.5 MiB', async () => {
    const writes = useWrite();
    useFlush();

    expect(
      await upload(
        '/a',
        '--file',
        localFile(Buffer.alloc(3.5 * 1024 * 1024), 'max.bin'),
        '--json'
      )
    ).toBe(0);
    expect(writes[0].body).toHaveLength(3.5 * 1024 * 1024);
  });

  it.each([
    [
      true,
      "The drive has changes that aren't flushed. Flush it, then pass its revision as --if-revision.",
    ],
    [false, 'The drive is no longer at the revision passed as --if-revision.'],
  ])('reports a revision conflict with pending %s', async (pending, cause) => {
    useWrite(() => ({
      status: 409,
      body: {
        error: { code: 'revision_conflict', message: 'conflict', pending },
      },
    }));
    const flushes = useFlush();

    expect(
      await upload(
        '/a',
        '--file',
        localFile(),
        '--if-revision',
        'flush_old',
        '--json'
      )
    ).toBe(1);
    expect(flushes).toEqual([]);
    const error = jsonError();
    expect(error).toMatchObject({
      reason: 'conflict',
      data: { pending, httpStatus: 409 },
    });
    expect(error.message).toBe(`Can't upload to /a in drive cache. ${cause}`);
    expect(error.next.map((step: { when: string }) => step.when)).toEqual(
      pending ? ['Flush the drive'] : []
    );
  });

  it.each([
    [500, 'unknown_outcome', "Can't confirm whether the request to upload"],
    [
      503,
      'api_error',
      "Couldn't upload to /a in drive cache. The drive isn't ready. Try again in 2 seconds.",
    ],
  ])('does not send the upload again after a %d', async (status, reason, message) => {
    const writes = useWrite(() =>
      fsError(status, status === 503 ? 'not_ready' : 'internal_error')
    );

    expect(await upload('/a', '--file', localFile(), '--json')).toBe(1);
    expect(writes).toHaveLength(1);
    expect(jsonError().reason).toBe(reason);
    expect(jsonError().message).toContain(message);
  });

  it('does not send the upload again after a dropped connection', async () => {
    let writes = 0;
    client.scenario.post('/v1/drives/:name/fs/write', req => {
      writes++;
      req.socket.destroy();
    });

    expect(await upload('/a', '--file', localFile(), '--json')).toBe(1);
    expect(writes).toBe(1);
    expect(jsonError()).toMatchObject({
      reason: 'unknown_outcome',
      data: { remote: 'unknown' },
    });
  });

  it('sends the upload again after a 429', async () => {
    const writes = useWrite(attempt =>
      attempt === 1 ? fsError(429, 'rate_limited') : { status: 200, body: {} }
    );
    useFlush();

    expect(await upload('/a', '--file', localFile(), '--json')).toBe(0);
    expect(writes).toHaveLength(2);
  });

  it.each([
    ['EFBIG', 413, 'invalid_arguments', 'larger than 3.5 MiB'],
    ['EISDIR', 409, 'invalid_arguments', "It's a directory."],
    ['ENOSPC', 409, 'conflict', 'The drive is full.'],
    ['EROFS', 400, 'invalid_request', 'The drive is read-only.'],
    ['drive_busy', 409, 'conflict', 'Another change to the drive is running'],
    [
      'forbidden',
      403,
      'permission_denied',
      'denied access to drive files for this team',
    ],
  ])('reports %s', async (code, status, reason, message) => {
    useWrite(() => fsError(status, code));

    expect(await upload('/a', '--file', localFile(), '--json')).toBe(1);
    const error = jsonError();
    expect(error.reason).toBe(reason);
    expect(error.message).toContain(message);
    expect(error.message).not.toContain('server-secret');
    expect(error.data.remoteMessage).toBe('server-secret');
  });

  it('reports an upload whose flush failed as pending', async () => {
    useWrite();
    client.scenario.post('/v1/drives/:name/fs/flush', (_req, res) => {
      const { status, body } = fsError(409, 'drive_busy');
      res.status(status).json(body);
    });

    expect(await upload('/a', '--file', localFile())).toBe(1);
    expect(stdout()).toBe('');
    expect(stderr()).toMatch(/Uploaded\s+\/a/);
    expect(stderr()).toMatch(/Pending\s+until the drive is flushed/);
    expect(stderr()).toContain("Can't flush drive cache.");
  });

  it('reports a failed flush as JSON', async () => {
    useWrite();
    client.scenario.post('/v1/drives/:name/fs/flush', (_req, res) => {
      const { status, body } = fsError(409, 'drive_busy');
      res.status(status).json(body);
    });

    expect(await upload('/a', '--file', localFile(), '--json')).toBe(1);
    const error = jsonError();
    expect(error).toMatchObject({
      reason: 'conflict',
      data: { outcome: 'uploaded', flushed: false },
    });
    expect(error.next[0].argv).toEqual(
      expect.arrayContaining(['files', 'flush', 'cache'])
    );
  });

  it('writes the revision to stdout in a non-interactive run on a terminal', async () => {
    client.nonInteractive = true;
    useWrite();
    useFlush();

    expect(await upload('/a', '--file', localFile())).toBe(0);
    expect(stdout()).toBe(`${REVISION}\n`);
  });

  it.skipIf(process.platform === 'win32')(
    'refuses a file that is not a regular file before any request',
    async () => {
      const fetch = vi.spyOn(client, 'fetch');

      expect(await upload('/a', '--file', '/dev/null', '--json')).toBe(1);
      expect(fetch).not.toHaveBeenCalled();
      expect(jsonError().message).toContain("It isn't a regular file.");
    }
  );

  it.skipIf(process.platform === 'win32')(
    'refuses a named pipe without waiting for a writer',
    async () => {
      execFileSync('mkfifo', [join(client.cwd, 'pipe')]);
      const fetch = vi.spyOn(client, 'fetch');

      expect(await upload('/a', '--file', 'pipe', '--json')).toBe(1);
      expect(fetch).not.toHaveBeenCalled();
      expect(jsonError().message).toContain("It isn't a regular file.");
    }
  );

  it('points an unknown outcome to the path to check', async () => {
    useWrite(() => fsError(500, 'internal_error'));

    expect(
      await upload('/data/report.csv', '--file', localFile(), '--json')
    ).toBe(1);
    expect(jsonError().next[0].argv).toEqual(
      expect.arrayContaining(['files', 'inspect', 'cache', '/data/report.csv'])
    );
  });

  it('backs off before sending again after a 429 without a Retry-After', async () => {
    sleeps.length = 0;
    let writes = 0;
    client.scenario.post('/v1/drives/:name/fs/write', (_req, res) => {
      writes++;
      if (writes <= 3) {
        res.status(429).json({
          error: { code: 'rate_limited', message: 'slow down' },
        });
      } else res.json({});
    });
    useFlush();

    expect(await upload('/a', '--file', localFile(), '--json')).toBe(0);
    expect(writes).toBe(4);
    expect(sleeps).toEqual([1000, 2000, 4000]);
  });

  it('waits out a short Retry-After before sending again', async () => {
    sleeps.length = 0;
    let writes = 0;
    client.scenario.post('/v1/drives/:name/fs/write', (_req, res) => {
      writes++;
      if (writes === 1) {
        res
          .status(429)
          .set('retry-after', '5')
          .json({ error: { code: 'rate_limited', message: 'slow down' } });
      } else res.json({});
    });
    useFlush();

    expect(await upload('/a', '--file', localFile(), '--json')).toBe(0);
    expect(writes).toBe(2);
    expect(sleeps).toEqual([5000]);
  });

  it('fails after sending a rate-limited upload again 3 times', async () => {
    sleeps.length = 0;
    let writes = 0;
    client.scenario.post('/v1/drives/:name/fs/write', (_req, res) => {
      writes++;
      res.status(429).json({
        error: { code: 'rate_limited', message: 'slow down' },
      });
    });

    expect(await upload('/a', '--file', localFile(), '--json')).toBe(1);
    expect(writes).toBe(4);
    expect(sleeps).toEqual([1000, 2000, 4000]);
    expect(jsonError().reason).toBe('rate_limited');
  });

  it('does not wait out a long Retry-After', async () => {
    let writes = 0;
    client.scenario.post('/v1/drives/:name/fs/write', (_req, res) => {
      writes++;
      res
        .status(429)
        .set('retry-after', '60')
        .json({
          error: { code: 'rate_limited', message: 'slow down' },
        });
    });

    expect(await upload('/a', '--file', localFile(), '--json')).toBe(1);
    expect(writes).toBe(1);
    expect(jsonError().reason).toBe('rate_limited');
  });

  it('reports a flush that failed with a 5xx as unconfirmed', async () => {
    useWrite();
    client.scenario.post('/v1/drives/:name/fs/flush', (_req, res) => {
      const { status, body } = fsError(500, 'internal_error');
      res.status(status).json(body);
    });

    expect(await upload('/a', '--file', localFile(), '--json')).toBe(1);
    const error = jsonError();
    expect(error.data).toMatchObject({
      outcome: 'uploaded',
      flushed: 'unknown',
    });
    expect(error.next[0].argv).toEqual(
      expect.arrayContaining(['files', 'flush', 'cache'])
    );
  });

  it('does not report an upload as pending when its flush may have committed', async () => {
    useWrite();
    client.scenario.post('/v1/drives/:name/fs/flush', (_req, res) => {
      const { status, body } = fsError(500, 'internal_error');
      res.status(status).json(body);
    });

    expect(await upload('/a', '--file', localFile())).toBe(1);
    expect(stderr()).toMatch(/Uploaded\s+\/a/);
    expect(stderr()).not.toContain('Pending');
    expect(stderr()).toMatch(/Flushed\s+can't confirm/);
  });

  it('checks the path before the upload and refuses to replace a file', async () => {
    check.destination = 'exists';
    const writes = useWrite();

    expect(
      await upload(
        '/data/report.csv',
        '--file',
        localFile(),
        '--mode',
        '644',
        '--json'
      )
    ).toBe(1);
    expect(check.paths).toEqual(['/data/report.csv']);
    expect(writes).toEqual([]);
    const error = jsonError();
    expect(error).toMatchObject({
      reason: 'conflict',
      message:
        "Can't upload to /data/report.csv in drive cache. A file or directory already exists there.",
    });
    expect(error.next[0].argv).toEqual(
      expect.arrayContaining([
        'files',
        'upload',
        'cache',
        '/data/report.csv',
        '--file',
        join(client.cwd, 'report.csv'),
        '--mode',
        '644',
        '--force',
      ])
    );
  });

  describe('a local file name with shell text', () => {
    const platform = process.platform;
    const setPlatform = (value: string) =>
      Object.defineProperty(process, 'platform', { value });

    afterEach(() => {
      setPlatform(platform);
    });

    it('is quoted in the replace suggestion on POSIX shells', async () => {
      setPlatform('linux');
      check.destination = 'exists';
      useWrite();

      expect(
        await upload(
          '/a.csv',
          '--file',
          localFile(CONTENT, 'a&calc.csv'),
          '--json'
        )
      ).toBe(1);
      expect(jsonError().next[0]).toMatchObject({
        command: expect.stringContaining(
          `--file ${quoteArg(join(client.cwd, 'a&calc.csv'))} --force`
        ),
        when: 'Replace it',
      });
    });

    it('keeps a name with a space whole in the replace suggestion on Windows', async () => {
      setPlatform('win32');
      check.destination = 'exists';
      useWrite();

      expect(
        await upload(
          '/a.csv',
          '--file',
          localFile(CONTENT, 'a --api=x.csv'),
          '--json'
        )
      ).toBe(1);
      const [step] = jsonError().next;
      expect(step.command).toContain(
        `--file "${join(client.cwd, 'a --api=x.csv')}" --force`
      );
      expect(step.when).toBe('Replace it');
    });

    it('is a placeholder in the replace suggestion on Windows', async () => {
      setPlatform('win32');
      check.destination = 'exists';
      const writes = useWrite();

      expect(
        await upload(
          '/a.csv',
          '--file',
          localFile(CONTENT, 'a&calc.csv'),
          '--json'
        )
      ).toBe(1);
      expect(writes).toEqual([]);
      const [step] = jsonError().next;
      expect(step.command).toBe(
        'vercel drives files upload cache /a.csv --file <PATH> --force --project prj_drives --scope team_dummy'
      );
      expect(step.argv).toContain(join(client.cwd, 'a&calc.csv'));
      expect(step.when).toBe('Replace it, after filling in each <PATH>');
    });
  });

  it.each([
    [
      'the replace suggestion',
      'exists',
      () => useWrite(),
      (): string =>
        `vercel drives files upload cache /data/report.csv --file ${quote(join(client.cwd, 'report.csv'))} --force --project prj_drives --scope team_dummy`,
    ],
    [
      'the check after an unknown outcome',
      'missing',
      () => useWrite(() => fsError(500, 'internal_error')),
      (): string =>
        'vercel drives files inspect cache /data/report.csv --project prj_drives --scope team_dummy',
    ],
  ] as const)('names the project linked through --cwd in %s', async (_name, destination, respond, command) => {
    check.destination = destination;
    respond();
    outputJsonSync(join(client.cwd, '.vercel/project.json'), {
      orgId: 'team_dummy',
      projectId: 'prj_drives',
    });
    client.setArgv(
      'drives',
      'files',
      'upload',
      'cache',
      '/data/report.csv',
      '--file',
      localFile(),
      '--cwd',
      client.cwd,
      '--json'
    );

    expect(await drives(client)).toBe(1);
    expect(jsonError().next[0].command).toBe(command());
  });

  it('keeps stdin in the replace suggestion', async () => {
    check.destination = 'exists';
    useWrite();
    client.stdin.isTTY = false;
    client.stdin.end(CONTENT);

    expect(await upload('/a', '--file', '-', '--json')).toBe(1);
    expect(jsonError().next[0].argv).toEqual(
      expect.arrayContaining(['--file', '-', '--force'])
    );
  });

  it('replaces a file with --force', async () => {
    check.destination = 'exists';
    const writes = useWrite();
    useFlush();

    expect(
      await upload('/data/report.csv', '--file', localFile(), '--force')
    ).toBe(0);
    expect(writes).toHaveLength(1);
    expect(stderr()).toMatch(/Replaced\s+the existing file/);
  });

  it('returns replaced as JSON with --force', async () => {
    check.destination = 'exists';
    useWrite();
    useFlush();

    expect(await upload('/a', '--file', localFile(), '--force', '--json')).toBe(
      0
    );
    expect(JSON.parse(stdout()).replaced).toBe(true);
  });

  it('uploads without a warning when nothing is at the path', async () => {
    useWrite();
    useFlush();

    expect(await upload('/a', '--file', localFile(), '--json')).toBe(0);
    const result = JSON.parse(stdout());
    expect(result.replaced).toBe(false);
    expect(result).not.toHaveProperty('warnings');
    expect(stderr()).toBe('');
  });

  it('uploads with a warning when live reads are not available', async () => {
    check.destination = 'unsupported';
    const writes = useWrite();
    useFlush();

    expect(await upload('/a', '--file', localFile())).toBe(0);
    expect(writes).toHaveLength(1);
    expect(stderr()).toContain(
      "Couldn't check for a file at /a, since live reads aren't available for drive cache yet. A file there will be replaced."
    );
  });

  it('returns the unchecked replacement as a JSON warning', async () => {
    check.destination = 'unsupported';
    useWrite();
    useFlush();

    expect(await upload('/a', '--file', localFile(), '--json')).toBe(0);
    const result = JSON.parse(stdout());
    expect(result.replaced).toBeNull();
    expect(result.warnings).toEqual([
      expect.objectContaining({ reason: 'replace_unchecked' }),
    ]);
  });

  it.each([
    [[]],
    [['--force']],
  ])('refuses to upload over a directory with %j', async extra => {
    check.destination = 'directory';
    const writes = useWrite();

    expect(
      await upload('/data', '--file', localFile(), ...extra, '--json')
    ).toBe(1);
    expect(writes).toEqual([]);
    const error = jsonError();
    expect(error).toMatchObject({
      reason: 'invalid_arguments',
      message: "Can't upload to /data in drive cache. It's a directory.",
      next: [],
    });
  });
});
