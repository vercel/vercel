import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Request } from 'express';
import { describe, expect, it, vi } from 'vitest';
import drives from '../../../../src/commands/drives';
import { client } from '../../../mocks/client';
import {
  REVISION,
  entry,
  fsError,
  jsonError,
  run,
  stderr,
  stdout,
  useDriveFsSetup,
} from './fs-fixture';
import { archive, entries, file, globalHeader, header } from './tar-fixture';

const hashing = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../../../../src/commands/drives/import-pieces', async original => {
  const actual =
    await original<
      typeof import('../../../../src/commands/drives/import-pieces')
    >();
  return {
    ...actual,
    hashFilePieces: (...args: Parameters<typeof actual.hashFilePieces>) => {
      hashing.calls++;
      return actual.hashFilePieces(...args);
    },
  };
});

const sleeps = vi.hoisted(() => [] as number[]);
vi.mock('../../../../src/util/sleep', () => ({
  default: async (ms: number) => {
    sleeps.push(ms);
  },
}));

const ARCHIVE = archive(
  file('data/report.csv', Buffer.from([0x00, 0xff, 0x1b, 0x0a]))
);
/** Another archive of the same size. */
const OTHER = archive(
  file('data/report.csv', Buffer.from([0x0a, 0x1b, 0xff, 0x00]))
);

interface Import {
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

function useDrive() {
  client.scenario.get('/v1/drives/cache', (_req, res) => {
    res.json({
      drive: {
        id: 'drv_cache',
        name: 'cache',
        projectId: 'prj_drives',
        region: 'iad1',
        maxSizeBytes: 1024 ** 4,
        createdAt: 0,
        updatedAt: 0,
      },
    });
  });
}

type Contents = 'empty' | 'occupied' | 'missing' | 'unsupported' | 'file';

function useContents(contents: Contents = 'empty') {
  const lists: Record<string, unknown>[] = [];
  client.scenario.get('/v1/drives/:name/fs/list', (req, res) => {
    lists.push(req.query);
    if (contents === 'empty' || contents === 'occupied') {
      res.json({
        entries: contents === 'occupied' ? [entry('/data/old.csv')] : [],
        pagination: { next: null },
      });
      return;
    }
    const { status, body } =
      contents === 'missing'
        ? fsError(404, 'ENOENT')
        : contents === 'file'
          ? fsError(400, 'ENOTDIR')
          : fsError(400, 'ENOTSUP');
    res.status(status).json(body);
  });
  return lists;
}

function useImport(
  respond: (attempt: number) => { status: number; body: unknown } = () => ({
    status: 200,
    body: { revision: REVISION },
  })
) {
  const imports: Import[] = [];
  client.scenario.post('/v1/drives/:name/fs/import', async (req, res) => {
    expect(req.params.name).toBe('cache');
    const body = await readBody(req);
    imports.push({
      query: req.query,
      contentType: req.headers['content-type'],
      body,
    });
    const { status, body: response } = respond(imports.length);
    if (status === 429) res.set('retry-after', '0');
    if (status === 503) res.set('retry-after', '2');
    res.status(status).json(response);
  });
  return imports;
}

function useFlushCheck() {
  const flushes: unknown[] = [];
  client.scenario.post('/v1/drives/:name/fs/flush', (req, res) => {
    flushes.push(req.query);
    res.json({ revision: 'flush_other' });
  });
  return flushes;
}

function localFile(content: Buffer = ARCHIVE, name = 'data.tar') {
  writeFileSync(join(client.cwd, name), new Uint8Array(content));
  return name;
}

function importArchive(...args: string[]) {
  return run('import', 'cache', ...args);
}

const APPROVED = ['--confirm-name', '/data', '--scope', 'team_dummy'];

describe('drives import', () => {
  useDriveFsSetup();

  it('streams a local archive into a new directory without an approval and returns the revision as JSON', async () => {
    useDrive();
    const lists = useContents('missing');
    const imports = useImport();
    const flushes = useFlushCheck();
    const file = localFile();

    expect(
      await importArchive(
        'data',
        '--file',
        file,
        '--if-revision',
        'flush_previous',
        '--json'
      )
    ).toBe(0);
    expect(JSON.parse(stdout())).toEqual({
      import: {
        drive: 'cache',
        path: '/data',
        size: ARCHIVE.length,
        pieces: [{ number: 1, size: ARCHIVE.length, revision: REVISION }],
      },
      input: join(client.cwd, file),
      flushed: true,
      revision: REVISION,
      outcome: 'imported',
    });
    expect(lists).toEqual([
      expect.objectContaining({ path: '/data', limit: '1' }),
    ]);
    expect(imports).toEqual([
      {
        query: {
          teamId: 'team_dummy',
          projectId: 'prj_drives',
          path: '/data',
          ifRevision: 'flush_previous',
        },
        contentType: 'application/x-tar',
        body: ARCHIVE,
      },
    ]);
    expect(flushes).toEqual([]);
  });

  it('imports into the root of an empty drive, with the receipt on stderr and the revision on a redirected stdout', async () => {
    client.stdout.isTTY = false;
    useDrive();
    useContents('empty');
    const imports = useImport();

    expect(await importArchive('--file', localFile())).toBe(0);
    expect(imports[0].query).toMatchObject({ path: '/' });
    expect(stdout()).toBe(`${REVISION}\n`);
    expect(stderr()).toMatch(/Imported\s+\//);
    expect(stderr()).toMatch(/Drive\s+cache/);
    expect(stderr()).toMatch(/Archive\s+data\.tar/);
    expect(stderr()).toMatch(/Size\s+2KB \(2048 bytes\)/);
    expect(stderr()).not.toContain('Pieces');
    expect(stderr()).toMatch(new RegExp(`Revision\\s+${REVISION}`));
  });

  it('streams stdin', async () => {
    useDrive();
    useContents('empty');
    const imports = useImport();
    client.stdin.isTTY = false;
    client.stdin.end(ARCHIVE);

    expect(await importArchive('/data', '--file', '-', '--json')).toBe(0);
    expect(imports[0].body).toEqual(ARCHIVE);
    expect(JSON.parse(stdout())).toMatchObject({
      import: { size: 1024 },
      input: null,
    });
  });

  it('imports an archive larger than one upload takes', async () => {
    useDrive();
    useContents('empty');
    const imports = useImport();
    const large = Buffer.alloc(8 * 1024 * 1024, 1);

    expect(
      await importArchive('--file', localFile(large, 'large.tar'), '--json')
    ).toBe(0);
    expect(imports[0].body.equals(new Uint8Array(large))).toBe(true);
    expect(JSON.parse(stdout()).import.size).toBe(large.length);
  });

  it.each([
    [[], 'Pass the tar archive to import with --file <PATH>'],
    [['/a/../b', '--file', 'data.tar'], 'without . or .. segments'],
    [['/a', '--file', 'data.tar', '--if-revision', 'a b'], '--if-revision'],
    [['/a', '--file', '-'], "Can't read the archive from a terminal"],
    [['/a', '/b', '--file', 'data.tar'], 'Specify the drive name'],
  ])('rejects %j before any request', async (args, message) => {
    localFile();
    const fetch = vi.spyOn(client, 'fetch');

    expect(await importArchive(...args, '--json')).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(jsonError()).toMatchObject({ reason: 'invalid_arguments' });
    expect(jsonError().message).toContain(message);
  });

  it.each([
    ['a missing file', 'missing.tar', 'file_not_found', "Couldn't find"],
    ['a directory', 'dir', 'invalid_arguments', "It's a directory."],
    ['a gzip archive', 'data.tar.gz', 'invalid_arguments', 'gunzip -c'],
  ])('refuses %s before any request', async (_case, file, reason, message) => {
    mkdirSync(join(client.cwd, 'dir'));
    localFile(Buffer.from([0x1f, 0x8b, 0x08, 0x00]), 'data.tar.gz');
    const fetch = vi.spyOn(client, 'fetch');

    expect(await importArchive('--file', file, '--json')).toBe(1);
    expect(fetch).not.toHaveBeenCalled();
    expect(jsonError().reason).toBe(reason);
    expect(jsonError().message).toContain(message);
  });

  describe('checking the archive it approved', () => {
    it('reads the archive only to send it when no approval is needed', async () => {
      hashing.calls = 0;
      useDrive();
      useContents('empty');
      const imports = useImport();

      expect(
        await importArchive('/data', '--file', localFile(), '--json')
      ).toBe(0);
      expect(hashing.calls).toBe(0);
      expect(imports[0].body).toEqual(ARCHIVE);
    });

    it('refuses an approval for a file that changed after the preview', async () => {
      hashing.calls = 0;
      useDrive();
      useContents('occupied');
      const imports = useImport();
      const file = localFile();

      expect(await importArchive('/data', '--file', file, '--json')).toBe(2);
      const { effectsDigest } = jsonError().data;
      expect(effectsDigest).toEqual(expect.any(String));
      expect(OTHER.length).toBe(ARCHIVE.length);
      localFile(OTHER);
      const before = stderr().length;

      client.setArgv(
        'drives',
        'import',
        'cache',
        '/data',
        '--file',
        file,
        ...APPROVED,
        '--effects-digest',
        effectsDigest,
        '--project',
        'app',
        '--json'
      );
      expect(await drives(client)).toBe(1);
      expect(JSON.parse(stderr().slice(before)).reason).toBe('effects_changed');
      expect(imports).toEqual([]);
      expect(hashing.calls).toBe(2);
    });

    // Windows doesn't let a file be renamed over one that's open.
    it.skipIf(process.platform === 'win32')(
      'sends the file it checked when another file is renamed over the path',
      async () => {
        useDrive();
        useContents('occupied');
        const imports = useImport();
        const file = localFile();
        vi.spyOn(client.input, 'confirm').mockImplementation(async () => {
          localFile(OTHER, 'other.tar');
          renameSync(join(client.cwd, 'other.tar'), join(client.cwd, file));
          return true;
        });

        expect(await importArchive('/data', '--file', file)).toBe(0);
        expect(imports).toHaveLength(1);
        expect(imports[0].body).toEqual(ARCHIVE);
      }
    );

    it('stops when the file is rewritten in place after the approval', async () => {
      useDrive();
      useContents('occupied');
      const bodies: Buffer[] = [];
      client.scenario.post('/v1/drives/:name/fs/import', (req, res) => {
        const chunks: Uint8Array[] = [];
        req.on('data', (chunk: Uint8Array) => chunks.push(chunk));
        let finished = false;
        const done = () => {
          if (finished) return;
          finished = true;
          bodies.push(Buffer.concat(chunks));
          if (!res.headersSent) {
            res.status(400).json({
              error: { code: 'bad_request', message: 'cut off' },
            });
          }
        };
        req.on('end', done);
        req.on('aborted', done);
        req.on('close', done);
        req.on('error', () => {});
      });
      const file = localFile();
      vi.spyOn(client.input, 'confirm').mockImplementation(async () => {
        writeFileSync(join(client.cwd, file), new Uint8Array(OTHER));
        return true;
      });

      expect(await importArchive('/data', '--file', file)).toBe(1);
      expect(stderr()).toContain(
        "Can't import data.tar into /data in drive cache. data.tar changed after it was checked, so the import stopped before the end of the archive."
      );
      expect(bodies.length).toBeLessThanOrEqual(1);
      for (const body of bodies) {
        expect(body.length).toBeLessThan(OTHER.length);
      }
    });

    it('stops before the end of the body when the file is rewritten during the send', async () => {
      useDrive();
      useContents('occupied');
      const big = archive(file('data/big.bin', Buffer.alloc(400 * 1024, 1)));
      const name = localFile(big, 'big.tar');
      const changed = Buffer.from(new Uint8Array(big));
      changed[big.length - 2048] ^= 0xff;
      const bodies: Buffer[] = [];
      client.scenario.post('/v1/drives/:name/fs/import', (req, res) => {
        const chunks: Uint8Array[] = [];
        req.on('data', (chunk: Uint8Array) => {
          if (!chunks.length) {
            writeFileSync(join(client.cwd, name), new Uint8Array(changed));
          }
          chunks.push(chunk);
        });
        let finished = false;
        const done = () => {
          if (finished) return;
          finished = true;
          bodies.push(Buffer.concat(chunks));
          if (!res.headersSent) {
            res.status(400).json({
              error: { code: 'bad_request', message: 'cut off' },
            });
          }
        };
        req.on('end', done);
        req.on('aborted', done);
        req.on('close', done);
        req.on('error', () => {});
      });

      expect(
        await importArchive('/data', '--file', name, ...APPROVED, '--json')
      ).toBe(1);
      const error = jsonError();
      expect(error.reason).toBe('effects_changed');
      expect(error.next[0].argv).not.toContain('--from-piece');
      // The server sees the request close after the CLI has given up on it.
      await vi.waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0].length).toBeGreaterThan(0);
      expect(bodies[0].length).toBeLessThanOrEqual(big.length - 64 * 1024);
    });

    it("doesn't count an answer before a checked piece's body ends as imported", async () => {
      useDrive();
      useContents('occupied');
      const big = archive(file('data/big.bin', Buffer.alloc(400 * 1024, 1)));
      const name = localFile(big, 'big.tar');
      let answered = 0;
      client.scenario.post('/v1/drives/:name/fs/import', (req, res) => {
        req.on('error', () => {});
        req.once('data', () => {
          answered++;
          res.json({ revision: REVISION });
        });
      });

      expect(
        await importArchive('/data', '--file', name, ...APPROVED, '--json')
      ).toBe(1);
      expect(answered).toBe(1);
      expect(stdout()).toBe('');
      const error = jsonError();
      expect(error).toMatchObject({
        reason: 'unknown_outcome',
        data: { entriesApplied: null, remote: 'unknown' },
      });
      expect(error.message).toContain(
        'The Vercel API answered before all of it was sent and checked, so the file may have changed during the send.'
      );
      expect(error.next[0].argv).not.toContain('--from-piece');
    });

    it('keeps a checked file that fits in one piece as one piece', async () => {
      useDrive();
      useContents('occupied');
      const imports = useImport();
      // Exactly the piece size, without the end of the archive.
      const entriesOnly = Buffer.concat([
        new Uint8Array(file('a', Buffer.alloc(1024, 1))),
        new Uint8Array(file('b', Buffer.alloc(2048, 2))),
      ]);
      expect(entriesOnly.length).toBe(4096);
      const name = localFile(entriesOnly, 'exact.tar');

      expect(
        await importArchive(
          '/data',
          '--file',
          name,
          '--piece-size',
          '4096',
          ...APPROVED,
          '--json'
        )
      ).toBe(0);
      expect(imports).toHaveLength(1);
      expect(imports[0].body).toEqual(
        Buffer.concat([new Uint8Array(entriesOnly), new Uint8Array(1024)])
      );
      expect(JSON.parse(stdout()).import.pieces).toHaveLength(1);
    });

    it('adds the end of the archive to a checked file that has none', async () => {
      useDrive();
      useContents('occupied');
      const imports = useImport();
      const entriesOnly = file('data/a.bin', Buffer.alloc(3000, 1));
      const name = localFile(entriesOnly, 'noend.tar');

      expect(
        await importArchive('/data', '--file', name, ...APPROVED, '--json')
      ).toBe(0);
      expect(imports[0].body).toEqual(archive(entriesOnly));
    });

    it('refuses a damaged small archive in a checked import before any request', async () => {
      useDrive();
      useContents('occupied');
      const imports = useImport();
      const damaged = Buffer.from(new Uint8Array(ARCHIVE));
      damaged[0] ^= 0xff;
      const name = localFile(damaged, 'damaged.tar');

      expect(
        await importArchive('/data', '--file', name, ...APPROVED, '--json')
      ).toBe(1);
      expect(imports).toEqual([]);
      expect(jsonError()).toMatchObject({ reason: 'invalid_arguments' });
      expect(jsonError().message).toContain('The header at byte 0 is damaged.');
    });

    it('imports a checked archive with more than 64 KiB of padding after its end', async () => {
      useDrive();
      useContents('occupied');
      // As tar -b 256 writes it: the end of the archive, padded to 128 KiB.
      const entriesOnly = file('data/a.bin', Buffer.alloc(10 * 1024, 1));
      const padded = Buffer.concat([
        new Uint8Array(entriesOnly),
        new Uint8Array(128 * 1024),
      ]);
      const name = localFile(padded, 'padded.tar');
      const expected = archive(entriesOnly);
      const bodies: Buffer[] = [];
      client.scenario.post('/v1/drives/:name/fs/import', (req, res) => {
        const chunks: Uint8Array[] = [];
        let received = 0;
        req.on('error', () => {});
        // Answers as soon as it has the entries and the end of the archive.
        req.on('data', (chunk: Uint8Array) => {
          chunks.push(chunk);
          received += chunk.length;
          if (received >= expected.length && !res.headersSent) {
            bodies.push(Buffer.concat(chunks));
            res.json({ revision: REVISION });
          }
        });
      });

      expect(
        await importArchive('/data', '--file', name, ...APPROVED, '--json')
      ).toBe(0);
      expect(bodies).toEqual([expected]);
      expect(JSON.parse(stdout())).toMatchObject({
        revision: REVISION,
        import: { size: entriesOnly.length },
      });
    });

    it('stops an agent importing stdin into a directory with files, even with an approval', async () => {
      useDrive();
      useContents('occupied');
      const imports = useImport();
      client.isAgent = true;
      client.stdin.isTTY = false;
      client.stdin.end(ARCHIVE);

      expect(
        await importArchive(
          '/data',
          '--file',
          '-',
          ...APPROVED,
          '--effects-digest',
          'abc',
          '--json'
        )
      ).toBe(2);
      expect(imports).toEqual([]);
      const error = jsonError();
      expect(error.reason).toBe('confirmation_required');
      expect(error.message).toContain(
        'Write the archive to a file and import it with --file <PATH>.'
      );
      expect(error.next[0].command).toContain('--file <FILE>');
    });

    it('lets an agent import stdin into an empty directory', async () => {
      useDrive();
      useContents('empty');
      const imports = useImport();
      client.isAgent = true;
      client.stdin.isTTY = false;
      client.stdin.end(ARCHIVE);

      expect(await importArchive('/data', '--file', '-', '--json')).toBe(0);
      expect(imports[0].body).toEqual(ARCHIVE);
    });
  });

  describe('into a directory with files in it', () => {
    it.each([
      'non-interactive',
      'piped stdin',
      'agent',
      'JSON on a terminal',
    ])('requires approval without prompts in %s mode', async mode => {
      useDrive();
      useContents('occupied');
      const imports = useImport();
      const confirm = vi.spyOn(client.input, 'confirm');
      if (mode === 'non-interactive') client.nonInteractive = true;
      if (mode === 'piped stdin') {
        client.stdin.isTTY = false;
        client.stdin.end(ARCHIVE);
      }
      if (mode === 'agent') client.isAgent = true;

      expect(
        await importArchive(
          '/data',
          '--file',
          mode === 'piped stdin' ? '-' : localFile(),
          ...(mode.startsWith('JSON') ? ['--json'] : [])
        )
      ).toBe(2);
      expect(imports).toEqual([]);
      expect(confirm).not.toHaveBeenCalled();
    });

    it('names the directory, the team, the project, and the flush in the approval', async () => {
      Object.assign(client.config, {
        cachedTeamSlugs: { team_dummy: { slug: 'acme', savedAt: Date.now() } },
      });
      useDrive();
      useContents('occupied');
      useImport();

      expect(
        await importArchive('/data', '--file', localFile(), '--json')
      ).toBe(2);
      const error = jsonError();
      expect(error).toMatchObject({
        reason: 'confirmation_required',
        data: {
          noun: 'directory',
          target: '/data',
          effects: [
            'Team: acme (team_dummy).',
            'Project: app (prj_drives).',
            'Unpacks data.tar into /data in drive cache, which already has files in it.',
            'Replaces any file or symbolic link at a path the archive also has. Directories are merged, not replaced.',
            "Flushes the drive, which commits every change that isn't flushed yet.",
            'Some effects cannot be undone.',
          ],
        },
      });
      expect(error.next[0].argv).toEqual(
        expect.arrayContaining(['--confirm-name', '/data', '--project'])
      );
      expect(error.next[0].argv).toContain('prj_drives');
    });

    it.each([
      ['--file', 'data.tar'],
      ['--file=data.tar'],
    ])('names the archive by its full path in the approval when --cwd is dropped, given %j', async (...fileArgs) => {
      useDrive();
      useContents('occupied');
      const imports = useImport();
      localFile();
      client.setArgv(
        'drives',
        'import',
        'cache',
        '/data',
        ...fileArgs,
        '--cwd',
        client.cwd,
        '--project',
        'app',
        '--json'
      );

      expect(await drives(client)).toBe(2);
      expect(imports).toEqual([]);
      const { argv } = jsonError().next[0];
      expect(argv).not.toContain('--cwd');
      expect(argv).not.toContain('data.tar');
      expect(argv).not.toContain('--file=data.tar');
      expect(argv.join(' ')).toContain(join(client.cwd, 'data.tar'));
    });

    it('asks on a terminal and imports once approved', async () => {
      useDrive();
      useContents('occupied');
      const imports = useImport();
      const confirm = vi.spyOn(client.input, 'confirm').mockResolvedValue(true);

      expect(await importArchive('/data', '--file', localFile())).toBe(0);
      expect(confirm).toHaveBeenCalledWith(
        'Import an archive for directory /data?',
        false
      );
      expect(imports).toHaveLength(1);
      expect(stderr()).toContain('Some effects cannot be undone.');
      expect(stderr()).toMatch(/Imported\s+\/data/);
    });

    it('imports nothing when the prompt is declined', async () => {
      useDrive();
      useContents('occupied');
      const imports = useImport();
      vi.spyOn(client.input, 'confirm').mockResolvedValue(false);

      expect(await importArchive('/data', '--file', localFile())).toBe(130);
      expect(imports).toEqual([]);
    });

    it('imports with --confirm-name and an explicit team', async () => {
      useDrive();
      useContents('occupied');
      const imports = useImport();

      expect(
        await importArchive(
          '/data',
          '--file',
          localFile(),
          ...APPROVED,
          '--json'
        )
      ).toBe(0);
      expect(imports).toHaveLength(1);
    });

    it('imports stdin with --confirm-name', async () => {
      useDrive();
      useContents('occupied');
      const imports = useImport();
      client.stdin.isTTY = false;
      client.stdin.end(ARCHIVE);

      expect(
        await importArchive('/data', '--file', '-', ...APPROVED, '--json')
      ).toBe(0);
      expect(imports[0].body).toEqual(ARCHIVE);
    });

    it('requires approval when live reads cannot check the directory', async () => {
      useDrive();
      useContents('unsupported');
      const imports = useImport();

      expect(
        await importArchive('/data', '--file', localFile(), '--json')
      ).toBe(2);
      expect(imports).toEqual([]);
      expect(jsonError().data.effects[2]).toBe(
        "Unpacks data.tar into /data in drive cache. Live reads aren't available for the drive yet, so what's in /data wasn't checked."
      );
    });
  });

  it('refuses a path that is a file before importing', async () => {
    useDrive();
    useContents('file');
    const imports = useImport();

    expect(await importArchive('/data', '--file', localFile(), '--json')).toBe(
      1
    );
    expect(imports).toEqual([]);
    expect(jsonError().message).toBe(
      "Can't import into /data in drive cache. Part of the path is a file, not a directory."
    );
  });

  it('reports a missing drive before reading the archive', async () => {
    client.scenario.get('/v1/drives/cache', (_req, res) => {
      res.status(404).json({ error: { code: 'not_found', message: 'nope' } });
    });
    const imports = useImport();

    expect(await importArchive('--file', localFile(), '--json')).toBe(1);
    expect(imports).toEqual([]);
    expect(jsonError().reason).toBe('not_found');
  });

  it.each([
    ['a local archive', false],
    ['stdin', true],
  ])('does not send %s again after a 429, and says how long to wait', async (_case, stdin) => {
    sleeps.length = 0;
    useDrive();
    useContents('empty');
    let imports = 0;
    client.scenario.post('/v1/drives/:name/fs/import', async (req, res) => {
      imports++;
      await readBody(req);
      res.set('retry-after', '12');
      res.status(429).json({
        error: {
          code: 'rate_limited',
          message: 'slow down',
          entriesApplied: 2,
        },
      });
    });
    if (stdin) {
      client.stdin.isTTY = false;
      client.stdin.end(ARCHIVE);
    }
    const file = stdin ? '-' : localFile();

    expect(
      await importArchive(
        '/data',
        '--file',
        file,
        '--if-revision',
        'flush_a',
        '--json'
      )
    ).toBe(1);
    expect(imports).toBe(1);
    expect(sleeps).toEqual([]);
    const error = jsonError();
    expect(error).toMatchObject({
      reason: 'rate_limited',
      message: `Can't import ${stdin ? 'the archive on stdin' : 'data.tar'} into /data in drive cache. Too many requests to the Vercel API. 2 entries landed in drive cache before it stopped. Try again in 12 seconds.`,
      data: { httpStatus: 429, entriesApplied: 2, retryAfter: 12 },
    });
    expect(error.next[0].when).toBe('Import the archive again');
    expect(error.next[0].argv).not.toContain('--if-revision');
    expect(error.next[0].argv).toEqual(
      expect.arrayContaining([
        'import',
        'cache',
        '/data',
        '--file',
        stdin ? '<FILE>' : join(client.cwd, file),
      ])
    );
  });

  it('says part may have landed after a 429 without a count or a wait', async () => {
    useDrive();
    useContents('empty');
    const imports = useImport(() => fsError(429, 'rate_limited'));

    expect(await importArchive('--file', localFile(), '--json')).toBe(1);
    expect(imports).toHaveLength(1);
    expect(jsonError()).toMatchObject({
      reason: 'rate_limited',
      message:
        "Can't import data.tar into / in drive cache. Too many requests to the Vercel API. Part of it may already be in drive cache. Try again in a few seconds.",
      data: { entriesApplied: null },
    });
  });

  it('reports the API error when it answers before reading the whole archive', async () => {
    useDrive();
    useContents('empty');
    let imports = 0;
    client.scenario.post('/v1/drives/:name/fs/import', (_req, res) => {
      imports++;
      res.status(409).json({ error: { code: 'drive_busy', message: 'busy' } });
    });
    client.stdin.isTTY = false;
    client.stdin.write(ARCHIVE);

    expect(
      await importArchive('--file', '-', '--if-revision', 'flush_a', '--json')
    ).toBe(1);
    expect(imports).toBe(1);
    const error = jsonError();
    expect(error.reason).toBe('conflict');
    expect(error.message).toContain('Another change to the drive is running');
    expect(error.next[0].argv).toEqual(
      expect.arrayContaining(['--if-revision', 'flush_a'])
    );
  });

  it('reports stdin that fails before its end', async () => {
    useDrive();
    useContents('empty');
    client.scenario.post('/v1/drives/:name/fs/import', (req, res) => {
      req.on('error', () => {});
      req.on('aborted', () => res.end());
      req.once('data', () => {
        client.stdin.destroy(new Error('read failed'));
      });
      req.resume();
    });
    client.stdin.isTTY = false;
    client.stdin.write(ARCHIVE.subarray(0, 514));

    expect(await importArchive('/data', '--file', '-', '--json')).toBe(1);
    const error = jsonError();
    expect(error).toMatchObject({
      reason: 'stdin_error',
      message:
        "Couldn't read the archive on stdin to the end. Part of it may already be in drive cache. Import it again.",
    });
    expect(error.next[0].command).toContain('--file <FILE>');
  });

  it('reports a drive that is not ready', async () => {
    useDrive();
    useContents('empty');
    useImport(() => fsError(503, 'not_ready'));

    expect(await importArchive('--file', localFile(), '--json')).toBe(1);
    expect(jsonError()).toMatchObject({ reason: 'api_error' });
    expect(jsonError().message).toBe(
      "Couldn't import into / in drive cache. The drive isn't ready. Try again in 2 seconds."
    );
  });

  it('reports a bad archive with the entries that landed', async () => {
    useDrive();
    useContents('empty');
    useImport(() => ({
      status: 400,
      body: {
        error: {
          code: 'bad_request',
          message: 'The archive is not a valid tar archive.',
          entriesApplied: 3,
        },
      },
    }));

    expect(await importArchive('--file', localFile(), '--json')).toBe(1);
    expect(jsonError()).toMatchObject({
      reason: 'partial_failure',
      message:
        "Can't import data.tar into / in drive cache. It isn't a valid tar archive, has an entry that an import doesn't take, or is past the limits of an import. 3 entries landed in drive cache before it stopped.",
      data: {
        httpStatus: 400,
        entriesApplied: 3,
        remoteMessage: 'The archive is not a valid tar archive.',
      },
    });
  });

  it('reports a bad archive that changed nothing as invalid', async () => {
    useDrive();
    useContents('empty');
    useImport(() => fsError(400, 'bad_request'));

    expect(await importArchive('--file', localFile(), '--json')).toBe(1);
    expect(jsonError()).toMatchObject({
      reason: 'invalid_arguments',
      data: { entriesApplied: null },
    });
  });

  it('suggests importing again after a timeout, naming the archive by its full path', async () => {
    useDrive();
    useContents('empty');
    useImport(() => ({
      status: 408,
      body: {
        error: {
          code: 'request_timeout',
          message: 'timeout',
          entriesApplied: 1,
        },
      },
    }));
    const file = localFile();

    expect(
      await importArchive(
        '/data',
        '--file',
        file,
        '--if-revision',
        'flush_a',
        '--json'
      )
    ).toBe(1);
    const error = jsonError();
    expect(error).toMatchObject({
      reason: 'partial_failure',
      message:
        'The import into /data in drive cache timed out. The archive sent no data for 30 seconds, or the import ran for more than 60 minutes. 1 entry landed in drive cache before it stopped. Import it again.',
    });
    expect(error.next[0].argv).toEqual(
      expect.arrayContaining([
        'import',
        'cache',
        '/data',
        '--file',
        join(client.cwd, file),
        '--project',
        'prj_drives',
      ])
    );
    expect(error.next[0].argv).not.toContain('--if-revision');
  });

  it('does not send the import again after a 500', async () => {
    useDrive();
    useContents('empty');
    const imports = useImport(() => fsError(500, 'internal_error'));

    expect(await importArchive('--file', localFile(), '--json')).toBe(1);
    expect(imports).toHaveLength(1);
    expect(jsonError()).toMatchObject({
      reason: 'unknown_outcome',
      message:
        'The import into / in drive cache stopped before it finished. Part of it may already be in drive cache. Import it again.',
      data: { remote: 'unknown', entriesApplied: null },
    });
  });

  it('reports an archive the Vercel API refuses as too large', async () => {
    useDrive();
    useContents('empty');
    useImport(() => ({ status: 413, body: {} }));

    expect(await importArchive('--file', localFile(), '--json')).toBe(1);
    expect(jsonError()).toMatchObject({ reason: 'invalid_arguments' });
    expect(jsonError().message).toContain(
      'Import it in smaller pieces with --piece-size.'
    );
  });

  it.each([
    [
      true,
      "The drive has changes that aren't flushed. Flush it, then pass its revision as --if-revision.",
    ],
    [false, 'The drive is no longer at the revision passed as --if-revision.'],
  ])('reports a revision conflict with pending %s', async (pending, cause) => {
    useDrive();
    useContents('empty');
    useImport(() => ({
      status: 409,
      body: {
        error: { code: 'revision_conflict', message: 'conflict', pending },
      },
    }));

    expect(
      await importArchive(
        '--file',
        localFile(),
        '--if-revision',
        'flush_old',
        '--json'
      )
    ).toBe(1);
    expect(jsonError()).toMatchObject({
      reason: 'conflict',
      message: `Can't import into / in drive cache. ${cause}`,
      data: { pending, httpStatus: 409 },
    });
  });

  it('reports a busy drive with a step to import again', async () => {
    useDrive();
    useContents('empty');
    useImport(() => fsError(409, 'drive_busy'));

    expect(await importArchive('--file', localFile(), '--json')).toBe(1);
    const error = jsonError();
    expect(error.reason).toBe('conflict');
    expect(error.message).toContain('Another change to the drive is running');
    expect(error.next[0].when).toBe('Import the archive again');
  });

  describe('in pieces', () => {
    const KIB = Buffer.alloc(1024, 7);
    // Two 1 KiB files and the end of the archive fill a 4 KiB piece exactly.
    const SPLIT = archive(file('a', KIB), file('b', KIB), file('c', KIB));
    const PIECE = ['--piece-size', '4096'];
    const SIZE_RANGE =
      '--piece-size must be a size from 2KB to 2GB, such as 512MB.';
    const revisions = (attempt: number) => ({
      status: 200,
      body: { revision: `flush_${attempt}` },
    });

    it('refuses an approval for --from-piece 2 when a global header before it changed', async () => {
      useDrive();
      useContents('occupied');
      const imports = useImport(revisions);
      const withGlobal = (comment: string) =>
        archive(
          globalHeader({ comment }),
          file('a', KIB),
          file('b', KIB),
          file('c', KIB)
        );
      const path = localFile(withGlobal('aaaa'));
      const args = ['/data', '--file', path, '--piece-size', '5120'];

      expect(await importArchive(...args, '--from-piece', '2', '--json')).toBe(
        2
      );
      expect(jsonError().reason).toBe('confirmation_required');
      const { effectsDigest } = jsonError().data;
      expect(withGlobal('bbbb').length).toBe(withGlobal('aaaa').length);
      localFile(withGlobal('bbbb'));
      const before = stderr().length;

      expect(
        await importArchive(
          ...args,
          '--from-piece',
          '2',
          ...APPROVED,
          '--effects-digest',
          effectsDigest,
          '--json'
        )
      ).toBe(1);
      expect(JSON.parse(stderr().slice(before)).reason).toBe('effects_changed');
      expect(imports).toEqual([]);
    });

    it('refuses an archive with one empty block before more entries before any request', async () => {
      useDrive();
      useContents('empty');
      const imports = useImport();
      const damaged = Buffer.concat([
        new Uint8Array(file('a', KIB)),
        new Uint8Array(512),
        new Uint8Array(SPLIT),
      ]);
      const path = localFile(damaged);

      expect(
        await importArchive('/data', '--file', path, ...PIECE, '--json')
      ).toBe(1);
      expect(imports).toEqual([]);
      expect(jsonError()).toMatchObject({ reason: 'invalid_arguments' });
      expect(jsonError().message).toContain(
        'The empty block at byte 1536 is followed by more data'
      );
    });

    it('fails a piece of a file that got shorter after it was planned', async () => {
      useDrive();
      const bodies: Buffer[] = [];
      const path = localFile(SPLIT);
      client.scenario.get('/v1/drives/:name/fs/list', (_req, res) => {
        // Cut in the middle of the second entry, in the first piece.
        writeFileSync(
          join(client.cwd, path),
          new Uint8Array(SPLIT.subarray(0, 2000))
        );
        res.json({ entries: [], pagination: { next: null } });
      });
      let answered = 0;
      let started = 0;
      client.scenario.post('/v1/drives/:name/fs/import', (req, res) => {
        started++;
        const chunks: Uint8Array[] = [];
        let finished = false;
        const done = () => {
          if (finished) return;
          finished = true;
          bodies.push(Buffer.concat(chunks));
          if (!res.headersSent) {
            answered++;
            res.status(400).json({
              error: { code: 'bad_request', message: 'cut off' },
            });
          }
        };
        req.on('data', (chunk: Uint8Array) => chunks.push(chunk));
        req.on('end', done);
        req.on('aborted', done);
        req.on('close', done);
        req.on('error', () => {});
      });

      expect(
        await importArchive('/data', '--file', path, ...PIECE, '--json')
      ).toBe(1);
      const error = jsonError();
      expect(error.reason).toBe('partial_failure');
      expect(error.message).toContain(
        'The file got shorter after the import started.'
      );
      expect(error.next[0].argv).not.toContain('--from-piece');
      expect(error.next[0].when).toBe('Import the archive again');
      await vi.waitFor(() => expect(bodies).toHaveLength(started));
      expect(bodies.length).toBeLessThanOrEqual(1);
      for (const body of bodies) expect(body.length).toBeLessThanOrEqual(2000);
      expect(answered).toBeLessThanOrEqual(1);
    });

    it('imports each piece in turn, passing the revision of the one before', async () => {
      useDrive();
      useContents('empty');
      const imports = useImport(revisions);
      const path = localFile(SPLIT);

      expect(
        await importArchive(
          '/data',
          '--file',
          path,
          ...PIECE,
          '--if-revision',
          'flush_user',
          '--json'
        )
      ).toBe(0);
      expect(imports.map(({ query }) => query.ifRevision)).toEqual([
        'flush_user',
        'flush_1',
      ]);
      expect(imports.map(({ body }) => entries(body))).toEqual([
        ['0:a', '0:b'],
        ['0:c'],
      ]);
      expect(JSON.parse(stdout())).toMatchObject({
        import: {
          size: 3 * 1536,
          pieces: [
            { number: 1, size: 2 * 1536, revision: 'flush_1' },
            { number: 2, size: 1536, revision: 'flush_2' },
          ],
        },
        revision: 'flush_2',
        flushed: true,
      });
    });

    it('says which pieces landed as it goes', async () => {
      useDrive();
      useContents('empty');
      useImport(revisions);

      expect(await importArchive('--file', localFile(SPLIT), ...PIECE)).toBe(0);
      expect(stderr()).toContain('Importing piece 1 of 2');
      expect(stderr()).toContain('Imported piece 1 of 2. Revision flush_1.');
      expect(stderr()).toMatch(/Pieces\s+2\n/);
      expect(stderr()).toMatch(/Revision\s+flush_2/);
    });

    it('splits stdin as it reads it', async () => {
      useDrive();
      useContents('empty');
      const imports = useImport(revisions);
      client.stdin.isTTY = false;
      client.stdin.end(SPLIT);

      expect(await importArchive('--file', '-', ...PIECE, '--json')).toBe(0);
      expect(imports.map(({ body }) => entries(body))).toEqual([
        ['0:a', '0:b'],
        ['0:c'],
      ]);
      expect(imports.map(({ query }) => query.ifRevision)).toEqual([
        undefined,
        undefined,
      ]);
      expect(JSON.parse(stdout()).revision).toBe('flush_2');
    });

    it('names the pieces in the approval and binds it to them', async () => {
      useDrive();
      useContents('occupied');
      useImport();
      const path = localFile(SPLIT);

      expect(
        await importArchive('/data', '--file', path, ...PIECE, '--json')
      ).toBe(2);
      const first = jsonError();
      expect(first.data.effects[4]).toBe(
        "Imports it in 2 pieces of up to 4KB, one after another, and flushes the drive after each one, which commits every change that isn't flushed yet. A failed piece leaves the pieces before it in the drive."
      );
    });

    it('stops at a failed piece, says which landed, and resumes from it', async () => {
      useDrive();
      useContents('empty');
      const imports = useImport(attempt =>
        attempt === 1 ? revisions(1) : fsError(500, 'internal_error')
      );
      const path = localFile(SPLIT);

      expect(
        await importArchive('/data', '--file', path, ...PIECE, '--json')
      ).toBe(1);
      expect(imports).toHaveLength(2);
      const error = jsonError();
      expect(error).toMatchObject({
        reason: 'unknown_outcome',
        message:
          'The import of piece 2 of 2 into /data in drive cache stopped before it finished. Piece 1 landed in drive cache. Part of it may already be in drive cache. Import the rest of it.',
        data: {
          pieces: [{ number: 1, size: 2 * 1536, revision: 'flush_1' }],
          failedPiece: 2,
          entriesApplied: null,
        },
      });
      expect(error.next[0].when).toBe('Import the rest of the archive');
      expect(error.next[0].argv).toEqual(
        expect.arrayContaining([
          '--file',
          join(client.cwd, path),
          '--from-piece',
          '2',
          '--piece-size',
          '4096',
        ])
      );
      expect(error.next[0].argv).not.toContain('--if-revision');
    });

    it('resumes with the revision of the last piece when the failed one changed nothing', async () => {
      useDrive();
      useContents('empty');
      useImport(attempt =>
        attempt === 1 ? revisions(1) : fsError(409, 'drive_busy')
      );

      expect(
        await importArchive(
          '--file',
          localFile(SPLIT),
          ...PIECE,
          '--if-revision',
          'flush_user',
          '--json'
        )
      ).toBe(1);
      const error = jsonError();
      expect(error.reason).toBe('conflict');
      expect(error.next[0].argv).toEqual(
        expect.arrayContaining([
          '--from-piece',
          '2',
          '--if-revision',
          'flush_1',
        ])
      );
    });

    it('does not send the next piece after a 429, and resumes from it', async () => {
      sleeps.length = 0;
      useDrive();
      useContents('empty');
      const imports = useImport(attempt =>
        attempt === 1 ? revisions(1) : fsError(429, 'rate_limited')
      );

      expect(
        await importArchive('--file', localFile(SPLIT), ...PIECE, '--json')
      ).toBe(1);
      expect(imports).toHaveLength(2);
      expect(sleeps).toEqual([]);
      const error = jsonError();
      expect(error.reason).toBe('rate_limited');
      expect(error.message).toContain('Piece 1 landed in drive cache.');
      expect(error.next[0].argv).toEqual(
        expect.arrayContaining(['--from-piece', '2'])
      );
      expect(error.next[0].argv).not.toContain('--if-revision');
    });

    it('stops when a piece comes back without a revision', async () => {
      useDrive();
      useContents('empty');
      const imports = useImport(() => ({ status: 200, body: {} }));

      expect(
        await importArchive(
          '--file',
          localFile(SPLIT),
          ...PIECE,
          '--if-revision',
          'flush_user',
          '--json'
        )
      ).toBe(1);
      expect(imports).toHaveLength(1);
      expect(jsonError()).toMatchObject({
        reason: 'api_error',
        message:
          "Can't import piece 2 of data.tar into / in drive cache. The Vercel API didn't return a revision for piece 1, so piece 2 can't be checked against it. Piece 1 landed in drive cache.",
        data: { failedPiece: 2 },
      });
    });

    it('sends every piece unchecked without --if-revision, even with no revision back', async () => {
      useDrive();
      useContents('empty');
      const imports = useImport(() => ({ status: 200, body: {} }));

      expect(
        await importArchive('--file', localFile(SPLIT), ...PIECE, '--json')
      ).toBe(0);
      expect(imports.map(({ query }) => query.ifRevision)).toEqual([
        undefined,
        undefined,
      ]);
    });

    it('reports stdin that ends between entries without the end of the archive', async () => {
      useDrive();
      useContents('empty');
      const imports = useImport(revisions);
      client.stdin.isTTY = false;
      client.stdin.end(SPLIT.subarray(0, 3 * 1536));

      expect(
        await importArchive('--file', '-', '--piece-size', '1MB', '--json')
      ).toBe(1);
      expect(imports.map(({ body }) => entries(body))).toEqual([
        ['0:a', '0:b', '0:c'],
      ]);
      expect(jsonError()).toMatchObject({
        reason: 'partial_failure',
        message:
          "Can't import the archive on stdin into / in drive cache. The archive looks cut off. It stops after the entry that ends at byte 4608, without the empty blocks that end a tar archive. Piece 1 landed in drive cache, up to byte 4608 of the archive.",
        data: { failedPiece: null, archiveBytesImported: 4608 },
      });
    });

    it('reports a conflict on a later piece without --if-revision as the API sent it', async () => {
      useDrive();
      useContents('empty');
      const imports = useImport(attempt =>
        attempt === 1 ? revisions(1) : fsError(409, 'drive_busy')
      );

      expect(
        await importArchive('--file', localFile(SPLIT), ...PIECE, '--json')
      ).toBe(1);
      expect(imports[1].query.ifRevision).toBeUndefined();
      const error = jsonError();
      expect(error.reason).toBe('conflict');
      expect(error.next[0].argv).not.toContain('--if-revision');
    });

    it('reports the archive bytes of each stdin piece', async () => {
      useDrive();
      useContents('empty');
      useImport(revisions);
      client.stdin.isTTY = false;
      client.stdin.end(SPLIT);

      expect(await importArchive('--file', '-', ...PIECE, '--json')).toBe(0);
      expect(JSON.parse(stdout()).import).toMatchObject({
        size: 3 * 1536,
        pieces: [
          { number: 1, size: 2 * 1536 },
          { number: 2, size: 1536 },
        ],
      });
    });

    it('labels the size of the pieces a resumed import covered', async () => {
      useDrive();
      useContents('empty');
      useImport(revisions);
      const tar = archive(
        file('a', KIB),
        file('b', KIB),
        file('c', KIB),
        file('d', KIB),
        file('e', KIB)
      );

      expect(
        await importArchive(
          '--file',
          localFile(tar),
          ...PIECE,
          '--from-piece',
          '2'
        )
      ).toBe(0);
      expect(stderr()).toMatch(/Size of pieces 2 to 3\s+4.5KB \(4608 bytes\)/);
      expect(stderr()).toMatch(/Pieces\s+2 to 3 of 3\n/);
    });

    it('names the piece size when it suggests importing again from a file', async () => {
      useDrive();
      useContents('empty');
      useImport(() => fsError(500, 'internal_error'));
      client.stdin.isTTY = false;
      client.stdin.end(SPLIT);

      expect(await importArchive('--file', '-', '--json')).toBe(1);
      const step = jsonError().next[0];
      expect(step.when).toBe('Import the archive again');
      expect(step.argv).toEqual(
        expect.arrayContaining([
          '--file',
          '<FILE>',
          '--piece-size',
          '1073741824',
        ])
      );
      expect(step.argv).not.toContain('--from-piece');
    });

    it('always names the piece size in the step to finish', async () => {
      useDrive();
      useContents('empty');
      useImport(attempt =>
        attempt === 1 ? revisions(1) : fsError(500, 'internal_error')
      );
      const big = Buffer.alloc(1024 ** 2, 1);
      const tar = archive(file('a', big), file('b', big));

      expect(
        await importArchive(
          '--file',
          localFile(tar),
          '--piece-size',
          `${1024 ** 2 + 2048}`,
          '--json'
        )
      ).toBe(1);
      expect(jsonError().next[0].argv).toEqual(
        expect.arrayContaining(['--from-piece', '2', '--piece-size', '1050624'])
      );
    });

    it('says why when stdin ends in the middle of an entry', async () => {
      useDrive();
      useContents('empty');
      client.scenario.post('/v1/drives/:name/fs/import', (req, res) => {
        req.on('error', () => {});
        req.on('aborted', () => res.end());
        req.resume();
      });
      client.stdin.isTTY = false;
      client.stdin.end(SPLIT.subarray(0, 700));

      expect(await importArchive('--file', '-', '--json')).toBe(1);
      expect(jsonError()).toMatchObject({
        reason: 'partial_failure',
        message:
          "Can't import the archive on stdin into / in drive cache. It ends in the middle of the entry a. Part of it may already be in drive cache.",
      });
    });

    it('stops when the drive changes between pieces', async () => {
      useDrive();
      useContents('empty');
      useImport(attempt =>
        attempt === 1
          ? revisions(1)
          : {
              status: 409,
              body: {
                error: {
                  code: 'revision_conflict',
                  message: 'x',
                  pending: false,
                },
              },
            }
      );

      expect(
        await importArchive(
          '--file',
          localFile(SPLIT),
          ...PIECE,
          '--if-revision',
          'flush_user',
          '--json'
        )
      ).toBe(1);
      const error = jsonError();
      expect(error).toMatchObject({
        reason: 'conflict',
        message:
          "Can't import piece 2 of 2 of data.tar into / in drive cache. The drive changed after piece 1 landed, so the rest of the archive wasn't imported. Piece 1 landed in drive cache.",
        data: { pending: false, failedPiece: 2 },
      });
      expect(error.next[0].argv).toEqual(
        expect.arrayContaining(['--from-piece', '2'])
      );
      expect(error.next[0].argv).not.toContain('--if-revision');
    });

    it('imports only the pieces from --from-piece', async () => {
      useDrive();
      useContents('empty');
      const imports = useImport();

      expect(
        await importArchive(
          '--file',
          localFile(SPLIT),
          ...PIECE,
          '--from-piece',
          '2',
          '--if-revision',
          'flush_1'
        )
      ).toBe(0);
      expect(imports).toHaveLength(1);
      expect(entries(imports[0].body)).toEqual(['0:c']);
      expect(imports[0].query.ifRevision).toBe('flush_1');
      expect(stderr()).toMatch(/Pieces\s+2 of 2\n/);
      expect(stderr()).toMatch(/Size of piece 2\s+1\.5KB \(1536 bytes\)/);
    });

    it('reports stdin that breaks after a piece landed, and how far it got', async () => {
      useDrive();
      useContents('empty');
      const imports = useImport(revisions);
      const broken = Buffer.from(new Uint8Array(SPLIT));
      broken[2 * 1536] ^= 0xff;
      client.stdin.isTTY = false;
      client.stdin.end(broken);

      expect(
        await importArchive('--file', '-', '--piece-size', '1MiB', '--json')
      ).toBe(1);
      expect(imports.map(({ body }) => entries(body))).toEqual([
        ['0:a', '0:b'],
      ]);
      expect(jsonError()).toMatchObject({
        reason: 'partial_failure',
        message:
          "Can't import the archive on stdin into / in drive cache. It isn't a valid tar archive. The header at byte 3072 is damaged. Piece 1 landed in drive cache, up to byte 3072 of the archive.",
        data: {
          pieces: [{ number: 1, size: 3072, revision: 'flush_1' }],
          archiveBytesImported: 3072,
        },
      });
    });

    it('refuses an entry larger than one import takes before any request', async () => {
      const tar = archive(
        file('a', KIB),
        file('b', KIB),
        header('huge.bin', 3 * 1024 ** 3)
      );
      const fetch = vi.spyOn(client, 'fetch');

      expect(
        await importArchive('--file', localFile(tar), ...PIECE, '--json')
      ).toBe(1);
      expect(fetch).not.toHaveBeenCalled();
      expect(jsonError()).toMatchObject({
        reason: 'invalid_arguments',
        message:
          "Can't import data.tar. The entry huge.bin is 3GB, and an entry can't be split, so it has to fit in one import of at most 2GB.",
      });
    });

    it.each([
      [['--piece-size', '1KiB'], SIZE_RANGE],
      [['--piece-size', '3GiB'], SIZE_RANGE],
      [['--piece-size', 'big'], SIZE_RANGE],
      [['--from-piece', '0'], '--from-piece must be a whole number from 1.'],
      [['--from-piece', '1.5'], '--from-piece must be a whole number from 1.'],
      [
        [...PIECE, '--from-piece', '3'],
        '--from-piece is past the end of data.tar, which is 2 pieces of up to 4KB.',
      ],
    ])('rejects %j before any request', async (args, message) => {
      localFile(SPLIT);
      const fetch = vi.spyOn(client, 'fetch');

      expect(await importArchive('--file', 'data.tar', ...args, '--json')).toBe(
        2
      );
      expect(fetch).not.toHaveBeenCalled();
      expect(jsonError().message).toBe(message);
    });

    it('rejects --from-piece with stdin', async () => {
      client.stdin.isTTY = false;
      client.stdin.end(SPLIT);

      expect(
        await importArchive('--file', '-', '--from-piece', '2', '--json')
      ).toBe(2);
      expect(jsonError().message).toContain("stdin can't be read again");
    });
  });
});
